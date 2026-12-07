/**
 * Canvas 2D evaluator for the shared composition graph (all three Fusion-page
 * views use it for their viewers). GPU effects of `fx` nodes run through the
 * shared WebGL FX renderer.
 */
import { getSharedFxRenderer } from '../../fx/renderer';
import { resolveParamsAtTime } from '../../fx/registry';
import type { CompBlendMode, CompNode, Composition } from './compModel';
import { createNode, evaluationOrder, getNode, paramsAt } from './compModel';
import { hasPendingCompJobs, settleCompJobs } from './compAsync';
import { depthNodeImage, gradientDepth } from './depthNode';
import { renderScene3d, type Scene3dObject } from './render3d';
import { DEFAULT_CAMERA, OBJECT_PORTS, cameraSpecAt, is3dObjectType, objectSpecAt, render3dSettingsAt } from './scene3d';
import { blank, fromRGBA8, srgbToLinear, toRGBA8, type FImg } from './nk/image';
import { runNkOp } from './nk/framework';
import { getNkOp } from './nk/registry';
import { fittedFloat, floatSourceOf } from '../../media/exr/floatSource';

export type MediaResolver = (mediaId: string, timeSeconds: number) => CanvasImageSource | null;

const BLEND: Record<CompBlendMode, GlobalCompositeOperation> = {
  normal: 'source-over',
  screen: 'screen',
  multiply: 'multiply',
  overlay: 'overlay',
  'soft-light': 'soft-light',
  add: 'lighter',
  lighten: 'lighten',
  darken: 'darken',
  difference: 'difference',
};

const sourceSize = (source: CanvasImageSource) => {
  const s = source as unknown as Record<string, number>;
  return { width: s.videoWidth || s.naturalWidth || s.width || 0, height: s.videoHeight || s.naturalHeight || s.height || 0 };
};

const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

export type CompRenderOptions = {
  /** Render size (defaults to comp size); views pass smaller sizes for proxy playback. */
  width?: number;
  height?: number;
  /** Render a specific node instead of the output (viewer "view node"). */
  nodeId?: string;
};

export function renderComposition(comp: Composition, timeSeconds: number, resolveMedia: MediaResolver, options: CompRenderOptions = {}): HTMLCanvasElement {
  return renderCompositionFloat(comp, timeSeconds, resolveMedia, options).canvas;
}

/** Float result of the rendered node: nk nodes keep scene-linear, unclamped, premultiplied pixels; other nodes are decoded from their 8-bit canvas. */
export type CompFloatResult = { canvas: HTMLCanvasElement; float(): FImg };

/**
 * Renders the graph. Canvas nodes (media, text, merge, fx …) run in 8-bit
 * Canvas2D; nk nodes run in float. Between the two worlds images are
 * converted once (sRGB 8-bit ↔ linear float) and cached per node.
 */
export function renderCompositionFloat(comp: Composition, timeSeconds: number, resolveMedia: MediaResolver, options: CompRenderOptions = {}): CompFloatResult {
  const width = Math.max(2, Math.round(options.width ?? comp.width));
  const height = Math.max(2, Math.round(options.height ?? comp.height));
  const scale = width / comp.width;
  const results = new Map<string, HTMLCanvasElement>();
  const make = () => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  };
  const input = (node: CompNode, port: string) => {
    const src = node.inputs[port];
    return src ? results.get(src) ?? null : null;
  };
  const floats = new Map<string, FImg>();
  const floatOf = (id: string | null | undefined): FImg | null => {
    if (!id) return null;
    const cached = floats.get(id);
    if (cached) return cached;
    const canvas = results.get(id);
    const c2d = canvas?.getContext('2d');
    if (!canvas || !c2d) return null;
    const img = fromRGBA8(c2d.getImageData(0, 0, width, height).data, width, height);
    floats.set(id, img);
    return img;
  };
  const putFloat = (ctx: CanvasRenderingContext2D, img: FImg) => {
    const data = ctx.createImageData(width, height);
    toRGBA8(img, data.data);
    ctx.putImageData(data, 0, 0);
  };

  const rootId = options.nodeId ?? comp.outputNodeId;
  // 3D objects that only feed Renderer3D object inputs need no 2D preview of their own.
  const needsImage = (id: string) =>
    id === rootId || comp.nodes.some((other) => Object.entries(other.inputs).some(([port, src]) => src === id && !(other.type === 'render3d' && port.startsWith('obj'))));

  for (const id of evaluationOrder(comp, rootId)) {
    const node = getNode(comp, id);
    if (!node) continue;
    const canvas = make();
    if ((is3dObjectType(node.type) || node.type === 'camera3d') && !needsImage(id)) {
      results.set(id, canvas);
      continue;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    const p = paramsAt(node, timeSeconds);
    const active =
      node.enabled &&
      (node.inPoint === undefined || timeSeconds >= node.inPoint) &&
      (node.outPoint === undefined || timeSeconds < node.outPoint);

    if (node.type === 'nk') {
      const op = getNkOp(p.op);
      const main = floatOf(node.inputs.input);
      let img: FImg | null = null;
      if (!node.enabled || !op) img = main;
      else {
        try {
          img = runNkOp(op, p, { input: main, a: floatOf(node.inputs.a), mask: floatOf(node.inputs.mask) }, { w: width, h: height, scale, time: timeSeconds, fps: comp.fps });
        } catch (error) {
          console.warn('[nuke] ' + String(p.op) + ' failed', error);
          img = main;
        }
      }
      if (img) {
        floats.set(id, img);
        putFloat(ctx, img);
      }
      results.set(id, canvas);
      continue;
    }
    if (!node.enabled && node.type !== 'media' && node.type !== 'solid' && node.type !== 'text' && node.type !== 'text3d' && node.type !== 'camera3d') {
      // Disabled processing nodes pass their main input through.
      const pass = input(node, 'input') ?? input(node, 'bg');
      if (pass) ctx.drawImage(pass, 0, 0);
      results.set(id, canvas);
      continue;
    }

    switch (node.type) {
      case 'media': {
        const source = active && node.mediaId ? resolveMedia(node.mediaId, timeSeconds - (node.inPoint ?? 0) + num(p.aeSourceOffset, 0)) : null;
        // EXR media: scene-linear float pixels (chosen layer) go straight into the float pipeline.
        const exr = source ? floatSourceOf(source) : null;
        if (exr) {
          const img = fittedFloat(exr, typeof p.exrLayer === 'string' ? p.exrLayer : undefined, width, height, num(p.opacity, 1));
          floats.set(id, img);
          putFloat(ctx, img);
        } else if (source) {
          const size = sourceSize(source);
          if (size.width && size.height) {
            const fit = Math.min(width / size.width, height / size.height);
            const w = size.width * fit;
            const h = size.height * fit;
            ctx.globalAlpha = num(p.opacity, 1);
            ctx.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
          }
        }
        break;
      }
      case 'solid':
        if (active) {
          ctx.globalAlpha = num(p.opacity, 1);
          ctx.fillStyle = String(p.color ?? '#333');
          ctx.fillRect(0, 0, width, height);
        }
        break;
      case 'text':
        if (active) {
          ctx.globalAlpha = num(p.opacity, 1);
          ctx.fillStyle = String(p.color ?? '#fff');
          ctx.font = `${num(p.size, 96) * scale}px ${String(p.font ?? 'sans-serif')}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(p.text ?? ''), width / 2, height / 2);
        }
        break;
      case 'transform': {
        const src = input(node, 'input');
        if (src) {
          ctx.globalAlpha = num(p.opacity, 1);
          ctx.translate(width / 2 + num(p.x, 0) * scale, height / 2 + num(p.y, 0) * scale);
          ctx.rotate((num(p.rotation, 0) * Math.PI) / 180);
          const s = num(p.scale, 1);
          ctx.scale(s, s);
          ctx.translate(-width / 2 - num(p.anchorX, 0) * scale, -height / 2 - num(p.anchorY, 0) * scale);
          ctx.drawImage(src, 0, 0);
        }
        break;
      }
      case 'merge': {
        const bg = input(node, 'bg');
        const fg = input(node, 'fg');
        const mask = input(node, 'mask');
        if (bg) ctx.drawImage(bg, 0, 0);
        if (fg) {
          let layer: CanvasImageSource = fg;
          if (mask) {
            const masked = make();
            const mctx = masked.getContext('2d')!;
            mctx.drawImage(fg, 0, 0);
            mctx.globalCompositeOperation = 'destination-in';
            mctx.drawImage(mask, 0, 0);
            layer = masked;
          }
          ctx.globalAlpha = num(p.opacity, 1);
          ctx.globalCompositeOperation = BLEND[(p.blend as CompBlendMode) ?? 'normal'] ?? 'source-over';
          ctx.drawImage(layer, 0, 0);
        }
        break;
      }
      case 'fx': {
        const src = input(node, 'input');
        if (!src) break;
        const stack = (node.fxStack ?? []).map((entry) => ({ ...entry, params: resolveParamsAtTime(entry, timeSeconds) }));
        const renderer = stack.length ? getSharedFxRenderer() : null;
        if (renderer) {
          try {
            ctx.drawImage(renderer.render(src, stack, { frameIndex: Math.floor(timeSeconds * comp.fps), time: timeSeconds, width, height }) as CanvasImageSource, 0, 0, width, height);
            break;
          } catch (error) {
            console.warn('[fusion] fx node skipped', error);
          }
        }
        ctx.drawImage(src, 0, 0);
        break;
      }
      case 'mask': {
        const src = input(node, 'input');
        const cx = num(p.cx, 0.5) * width;
        const cy = num(p.cy, 0.5) * height;
        const w = (num(p.w, 0.5) * width) / 2;
        const h = (num(p.h, 0.5) * height) / 2;
        const feather = Math.max(0.001, num(p.feather, 0.05)) * Math.max(width, height);
        const shape = make();
        const sctx = shape.getContext('2d')!;
        sctx.filter = `blur(${feather.toFixed(1)}px)`;
        sctx.fillStyle = '#fff';
        sctx.beginPath();
        if (p.shape === 'rectangle') sctx.rect(cx - w, cy - h, w * 2, h * 2);
        else sctx.ellipse(cx, cy, w, h, 0, 0, Math.PI * 2);
        sctx.fill();
        if (p.invert) {
          const inverted = make();
          const ictx = inverted.getContext('2d')!;
          ictx.fillStyle = '#fff';
          ictx.fillRect(0, 0, width, height);
          ictx.globalCompositeOperation = 'destination-out';
          ictx.drawImage(shape, 0, 0);
          sctx.filter = 'none';
          sctx.clearRect(0, 0, width, height);
          sctx.drawImage(inverted, 0, 0);
        }
        if (src) {
          ctx.drawImage(src, 0, 0);
          ctx.globalCompositeOperation = 'destination-in';
        }
        ctx.drawImage(shape, 0, 0);
        break;
      }
      case 'depth': {
        const src = input(node, 'input');
        const depth = depthNodeImage(comp, node, src, timeSeconds);
        const blur = num(p.blur, 0) * scale;
        if (blur > 0) ctx.filter = `blur(${blur.toFixed(1)}px)`;
        if (depth) ctx.drawImage(depth, 0, 0, width, height);
        else if (src) {
          // Still computing / model not ready: faint placeholder ramp.
          ctx.globalAlpha = 0.25;
          ctx.drawImage(gradientDepth(width, height), 0, 0);
        }
        ctx.filter = 'none';
        break;
      }
      case 'camera3d':
        break;
      case 'text3d':
      case 'card3d': {
        const spec = node.enabled ? objectSpecAt(node, timeSeconds) : null;
        if (!spec) break;
        try {
          const settings = { ...render3dSettingsAt(createNode('render3d'), 0), output: 'objects' as const };
          const image = node.type === 'card3d' ? input(node, 'input') : null;
          ctx.drawImage(renderScene3d({ width, height, camera: DEFAULT_CAMERA, plateCamera: DEFAULT_CAMERA, objects: [{ spec, image }], plate: null, depth: null, settings }), 0, 0);
        } catch (error) {
          console.warn('[fusion] 3D preview failed', error);
        }
        break;
      }
      case 'render3d': {
        const settings = render3dSettingsAt(node, timeSeconds);
        const cameraNode = getNode(comp, node.inputs.camera);
        const objects: Scene3dObject[] = [];
        for (const port of OBJECT_PORTS) {
          const objNode = getNode(comp, node.inputs[port]);
          if (!objNode || !objNode.enabled || !is3dObjectType(objNode.type)) continue;
          const spec = objectSpecAt(objNode, timeSeconds);
          if (spec) objects.push({ spec, image: objNode.type === 'card3d' && objNode.inputs.input ? results.get(objNode.inputs.input) ?? null : null });
        }
        try {
          const gl = renderScene3d({
            width,
            height,
            camera: cameraSpecAt(cameraNode, timeSeconds),
            plateCamera: cameraSpecAt(cameraNode, timeSeconds, true),
            objects,
            plate: input(node, 'bg'),
            depth: input(node, 'depth'),
            settings,
          });
          ctx.drawImage(gl, 0, 0);
        } catch (error) {
          console.warn('[fusion] Renderer3D failed', error);
          const bg = input(node, 'bg');
          if (bg) ctx.drawImage(bg, 0, 0);
        }
        break;
      }
      case 'output': {
        ctx.fillStyle = comp.background;
        ctx.fillRect(0, 0, width, height);
        const src = input(node, 'input');
        if (src) ctx.drawImage(src, 0, 0);
        // Keep float data (EXR plates, nk nodes) through the output: input over the background, in linear light.
        const upstream = node.inputs.input ? floats.get(node.inputs.input) : undefined;
        if (upstream) floats.set(id, overBackground(upstream, comp.background));
        break;
      }
    }
    results.set(id, canvas);
  }
  const root = results.get(rootId) ?? make();
  return { canvas: root, float: () => floatOf(rootId) ?? fromRGBA8(root.getContext('2d')!.getImageData(0, 0, width, height).data, width, height) };
}

/** CSS hex background (#rgb, #rrggbb, #rrggbbaa) as premultiplied linear RGBA; null when not parseable. */
function backgroundLinear(css: string): [number, number, number, number] | null {
  const hex = css.trim().replace(/^#/, '');
  if (!/^[0-9a-f]+$/i.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return null;
  const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
  const v = (i: number) => parseInt(full.slice(i, i + 2), 16) / 255;
  const a = full.length === 8 ? v(6) : 1;
  return [srgbToLinear(v(0)) * a, srgbToLinear(v(2)) * a, srgbToLinear(v(4)) * a, a];
}

function overBackground(img: FImg, css: string): FImg {
  const bg = backgroundLinear(css);
  if (!bg || bg[3] === 0) return img;
  const out = blank(img.w, img.h);
  const s = img.d;
  const d = out.d;
  for (let i = 0; i < s.length; i += 4) {
    const k = 1 - s[i + 3];
    d[i] = s[i] + bg[0] * k;
    d[i + 1] = s[i + 1] + bg[1] * k;
    d[i + 2] = s[i + 2] + bg[2] * k;
    d[i + 3] = s[i + 3] + bg[3] * k;
  }
  return out;
}

/** Float render with asynchronous node results settled (EXR export). */
export async function renderCompositionFloatSettled(comp: Composition, timeSeconds: number, resolveMedia: MediaResolver, options: CompRenderOptions = {}): Promise<FImg> {
  let result = renderCompositionFloat(comp, timeSeconds, resolveMedia, options);
  for (let pass = 0; pass < 6 && hasPendingCompJobs(); pass += 1) {
    await settleCompJobs();
    result = renderCompositionFloat(comp, timeSeconds, resolveMedia, options);
  }
  return result.float();
}

/**
 * Like renderComposition, but waits for asynchronous node results (depth
 * estimation, fonts) of this frame first — for renders and exports.
 */
export async function renderCompositionSettled(comp: Composition, timeSeconds: number, resolveMedia: MediaResolver, options: CompRenderOptions = {}): Promise<HTMLCanvasElement> {
  let canvas = renderComposition(comp, timeSeconds, resolveMedia, options);
  for (let pass = 0; pass < 6 && hasPendingCompJobs(); pass += 1) {
    await settleCompJobs();
    canvas = renderComposition(comp, timeSeconds, resolveMedia, options);
  }
  return canvas;
}
