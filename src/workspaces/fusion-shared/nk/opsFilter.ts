/** Filter nodes (blur family, edges, glows). Sizes are in pixels of the full-size comp and scale with proxy renders. */
import { blank, blur, cloneImg, convolve, dilate, luma, sampleBilinear, unpremult, type BlurFilter, type FImg } from './image.ts';
import { bool, clamp01, en, f, int, op, smoothstep } from './helpers.ts';
import type { NkContext, NkOpDef } from './types.ts';

const FILTERS: BlurFilter[] = ['gaussian', 'box', 'triangle', 'quadratic'];

export type BokehShape = { blades: number; roundness: number; rotation: number; catEye: number; swirl: number; squeeze: number };

/** Unit-disc sample offsets shaped like an iris (polygon with roundness), golden-angle spiral. */
export function bokehSamples(count: number, shape: Pick<BokehShape, 'blades' | 'roundness' | 'rotation'>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const blades = Math.round(shape.blades);
  const rot = (shape.rotation * Math.PI) / 180;
  for (let i = 0; i < count; i += 1) {
    const r = Math.sqrt((i + 0.5) / count);
    const th = i * golden;
    let k = 1;
    if (blades >= 3) {
      // Distance to a regular polygon edge at angle th, blended with the circle by roundness.
      const seg = (2 * Math.PI) / blades;
      const local = ((((th - rot) % seg) + seg) % seg) - seg / 2;
      const poly = Math.cos(seg / 2) / Math.cos(local);
      k = poly + (1 - poly) * clamp01(shape.roundness);
    }
    out.push([Math.cos(th) * r * k, Math.sin(th) * r * k]);
  }
  return out;
}

/**
 * Gather defocus with a per-pixel radius (px). Cat's eye clips the iris
 * towards the frame edge, swirl rotates samples tangentially, squeeze
 * stretches horizontally (anamorphic ovals).
 */
export function defocus(src: FImg, radiusAt: (x: number, y: number) => number, shape: BokehShape, quality = 1): FImg {
  const { w, h } = src;
  const out = blank(w, h);
  const maxR = 64;
  const sets = new Map<number, Array<[number, number]>>();
  const samplesFor = (r: number) => {
    const n = Math.max(8, Math.min(160, Math.round(r * r * 0.9 * quality + 8)));
    const key = Math.min(160, n);
    let set = sets.get(key);
    if (!set) {
      set = bokehSamples(key, shape);
      sets.set(key, set);
    }
    return set;
  };
  const px = new Float32Array(4);
  const cx = w / 2;
  const cy = h / 2;
  const diag = Math.hypot(cx, cy);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const r = Math.min(maxR, radiusAt(x + 0.5, y + 0.5));
      const i = (y * w + x) * 4;
      if (r < 0.5) {
        out.d.set(src.d.subarray(i, i + 4), i);
        continue;
      }
      const set = samplesFor(r);
      const ox = x + 0.5 - cx;
      const oy = y + 0.5 - cy;
      const radial = Math.hypot(ox, oy) / diag;
      const ux = radial > 1e-6 ? ox / (radial * diag) : 0;
      const uy = radial > 1e-6 ? oy / (radial * diag) : 0;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      let n = 0;
      for (const [sx0, sy0] of set) {
        let sx = sx0 * shape.squeeze;
        let sy = sy0;
        if (shape.catEye > 0 && radial > 0) {
          // Mechanical vignetting: a second disc offset outwards clips the iris.
          const off = shape.catEye * radial * 1.2;
          if (Math.hypot(sx0 + ux * off, sy0 + uy * off) > 1) continue;
        }
        if (shape.swirl !== 0 && radial > 0) {
          // Stretch tangentially (Petzval / swirl bokeh).
          const t = sx * -uy + sy * ux;
          const rr = sx * ux + sy * uy;
          const k = 1 + shape.swirl * radial;
          sx = rr * ux + t * k * -uy;
          sy = rr * uy + t * k * ux;
        }
        sampleBilinear(src, x + 0.5 + sx * r, y + 0.5 + sy * r, px);
        ar += px[0];
        ag += px[1];
        ab += px[2];
        aa += px[3];
        n += 1;
      }
      if (n === 0) {
        out.d.set(src.d.subarray(i, i + 4), i);
        continue;
      }
      out.d[i] = ar / n;
      out.d[i + 1] = ag / n;
      out.d[i + 2] = ab / n;
      out.d[i + 3] = aa / n;
    }
  return out;
}

/** Samples along a line/curve per pixel (directional, zoom, radial blur). */
function streakBlur(src: FImg, steps: number, offset: (x: number, y: number, t: number, out: number[]) => void): FImg {
  const out = blank(src.w, src.h);
  const pos = [0, 0];
  const px = new Float32Array(4);
  const n = Math.max(2, Math.min(96, Math.round(steps)));
  for (let y = 0; y < src.h; y += 1)
    for (let x = 0; x < src.w; x += 1) {
      const acc = [0, 0, 0, 0];
      for (let s = 0; s < n; s += 1) {
        offset(x + 0.5, y + 0.5, s / (n - 1) - 0.5, pos);
        sampleBilinear(src, pos[0], pos[1], px);
        acc[0] += px[0];
        acc[1] += px[1];
        acc[2] += px[2];
        acc[3] += px[3];
      }
      const i = (y * src.w + x) * 4;
      for (let c = 0; c < 4; c += 1) out.d[i + c] = acc[c] / n;
    }
  return out;
}

/** Highlights above a luminance tolerance, keeping colour (glow/glint source). */
export function highlights(src: FImg, tolerance: number, saturation: number): FImg {
  const out = cloneImg(src);
  const d = out.d;
  for (let i = 0; i < d.length; i += 4) {
    const l = luma(d[i], d[i + 1], d[i + 2]);
    const k = l > tolerance ? (l - tolerance) / Math.max(1e-6, l) : 0;
    for (let c = 0; c < 3; c += 1) d[i + c] = (l + (d[i + c] - l) * saturation) * k;
    d[i + 3] = Math.min(1, l * k);
  }
  return out;
}

const addInto = (base: FImg, add: FImg, gain: number) => {
  const out = cloneImg(base);
  for (let i = 0; i < out.d.length; i += 4) for (let c = 0; c < 3; c += 1) out.d[i + c] += add.d[i + c] * gain;
  return out;
};

const size2 = (ctx: NkContext) => [Math.max(0, ctx.p.n('size') * ctx.p.n('aspect', 1) * ctx.scale), Math.max(0, ctx.p.n('size') * ctx.scale)];

export const FILTER_OPS: NkOpDef[] = [
  op({
    id: 'Blur',
    label: 'Blur',
    cat: 'Filter',
    description: 'Weichzeichner mit Filterform (gaussian, box, triangle, quadratic) in Float – vormultipliziert, daher ohne dunkle Kanten.',
    inputs: ['input'],
    params: [f('size', 'size', 10, 0, 500, 0.1, 'px'), f('aspect', 'size x / y', 1, 0, 8, 0.01), en('filter', 'filter', 'gaussian', FILTERS)],
    keywords: ['weichzeichner', 'gaussian', 'unschärfe', 'soft'],
    process: (ctx) => {
      const [sx, sy] = size2(ctx);
      return blur(ctx.inputOrBlack('input'), sx, sy, ctx.p.s('filter') as BlurFilter);
    },
  }),
  op({
    id: 'Defocus',
    label: 'Defocus',
    cat: 'Filter',
    description: 'Optische Unschärfe mit Blendenform (Bokeh): Lichter werden zu Scheiben statt zu Nebel.',
    inputs: ['input'],
    params: [f('defocus', 'defocus (radius)', 10, 0, 64, 0.1, 'px'), int('blades', 'iris blades (0 = rund)', 0, 0, 16), f('roundness', 'roundness', 0.5, 0, 1), f('rotation', 'iris rotation', 0, -180, 180, 0.5, '°'), f('squeeze', 'aspect (anamorph)', 1, 0.3, 3, 0.01), f('quality', 'quality', 1, 0.2, 2)],
    keywords: ['bokeh', 'unschärfe', 'tiefenschärfe', 'out of focus'],
    process: (ctx) => {
      const r = ctx.p.n('defocus') * ctx.scale;
      return defocus(ctx.inputOrBlack('input'), () => r, { blades: ctx.p.n('blades'), roundness: ctx.p.n('roundness'), rotation: ctx.p.n('rotation'), catEye: 0, swirl: 0, squeeze: ctx.p.n('squeeze') }, ctx.p.n('quality'));
    },
  }),
  op({
    id: 'ZDefocus',
    label: 'ZDefocus',
    cat: 'Filter',
    description: 'Tiefenabhängige Unschärfe: Tiefe aus Kanal des A-Eingangs (z. B. DepthGenerator), Fokusebene, Schärfentiefe.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'image', a: 'depth' },
    params: [en('depthChannel', 'depth channel', 'r', ['r', 'g', 'b', 'a']), en('math', 'math', 'direct', ['direct', 'depth']), f('focalPoint', 'focus plane', 0.5, 0, 1000, 0.001), f('dof', 'depth of field', 0.05, 0, 100, 0.001), f('size', 'size', 12, 0, 64, 0.1, 'px'), f('maximum', 'maximum', 32, 0, 64, 0.5, 'px'), int('blades', 'iris blades', 0, 0, 16), f('roundness', 'roundness', 0.6, 0, 1), bool('invertDepth', 'invert depth', false)],
    keywords: ['tiefenschärfe', 'depth', 'bokeh', 'fokus', 'z defocus'],
    process: (ctx) => {
      const depth = ctx.input('a');
      const src = ctx.inputOrBlack('input');
      const ch = { r: 0, g: 1, b: 2, a: 3 }[ctx.p.s('depthChannel') as 'r'] ?? 0;
      const fp = ctx.p.n('focalPoint');
      const dof = ctx.p.n('dof');
      const size = ctx.p.n('size') * ctx.scale;
      const max = ctx.p.n('maximum') * ctx.scale;
      const direct = ctx.p.s('math') === 'direct';
      const inv = ctx.p.b('invertDepth');
      return defocus(
        src,
        (x, y) => {
          if (!depth) return 0;
          let z = depth.d[(Math.floor(y) * ctx.w + Math.floor(x)) * 4 + ch];
          if (inv) z = 1 - z;
          const delta = direct ? Math.abs(z - fp) : Math.abs(1 / Math.max(1e-4, z) - 1 / Math.max(1e-4, fp)) * fp;
          return Math.min(max, Math.max(0, delta - dof / 2) * size * (direct ? 4 : 1));
        },
        { blades: ctx.p.n('blades'), roundness: ctx.p.n('roundness'), rotation: 0, catEye: 0, swirl: 0, squeeze: 1 },
      );
    },
  }),
  op({
    id: 'DirBlur',
    label: 'DirBlur',
    cat: 'Filter',
    description: 'Richtungsunschärfe: linear (Bewegung), zoom (Sog zur Mitte) oder radial (Drehung).',
    inputs: ['input'],
    params: [en('type', 'BlurType', 'linear', ['linear', 'zoom', 'radial']), f('length', 'BlurLength', 30, 0, 1000, 0.5, 'px'), f('angle', 'BlurAngle', 0, -360, 360, 0.5, '°'), f('centerX', 'center x', 0.5, -1, 2, 0.001), f('centerY', 'center y', 0.5, -1, 2, 0.001), int('samples', 'samples', 24, 2, 96)],
    keywords: ['motion blur', 'bewegungsunschärfe', 'zoom blur', 'radial blur'],
    process: (ctx) => {
      const type = ctx.p.s('type');
      const len = ctx.p.n('length') * ctx.scale;
      const ang = (ctx.p.n('angle') * Math.PI) / 180;
      const cx = ctx.p.n('centerX') * ctx.w;
      const cy = ctx.p.n('centerY') * ctx.h;
      const dx = Math.cos(ang) * len;
      const dy = Math.sin(ang) * len;
      return streakBlur(ctx.inputOrBlack('input'), ctx.p.n('samples'), (x, y, t, out) => {
        if (type === 'zoom') {
          const k = 1 + (t * len) / Math.max(ctx.w, ctx.h);
          out[0] = cx + (x - cx) * k;
          out[1] = cy + (y - cy) * k;
        } else if (type === 'radial') {
          const a = (t * len * Math.PI) / 1800;
          const ox = x - cx;
          const oy = y - cy;
          out[0] = cx + ox * Math.cos(a) - oy * Math.sin(a);
          out[1] = cy + ox * Math.sin(a) + oy * Math.cos(a);
        } else {
          out[0] = x + dx * t;
          out[1] = y + dy * t;
        }
      });
    },
  }),
  op({
    id: 'VectorBlur',
    label: 'VectorBlur',
    cat: 'Filter',
    description: 'Bewegungsunschärfe aus Bewegungsvektoren (A: rot = x, grün = y in Pixeln).',
    inputs: ['input', 'a'],
    inputLabels: { input: 'image', a: 'motion' },
    params: [f('multiply', 'multiply', 1, 0, 20, 0.01), int('samples', 'samples', 16, 2, 64), f('offset', 'shutter offset', 0, -1, 1, 0.01)],
    keywords: ['motion vectors', 'bewegungsunschärfe', 'mv'],
    process: (ctx) => {
      const mv = ctx.input('a');
      const src = ctx.inputOrBlack('input');
      if (!mv) return cloneImg(src);
      const k = ctx.p.n('multiply') * ctx.scale;
      const off = ctx.p.n('offset');
      return streakBlur(src, ctx.p.n('samples'), (x, y, t, out) => {
        const i = (Math.floor(y) * ctx.w + Math.floor(x)) * 4;
        out[0] = x + mv.d[i] * k * (t + off);
        out[1] = y + mv.d[i + 1] * k * (t + off);
      });
    },
  }),
  op({
    id: 'Dilate',
    label: 'Dilate',
    cat: 'Filter',
    description: 'Erode (fast): positiv = wachsen (max), negativ = schrumpfen (min) um ganze Pixel.',
    inputs: ['input'],
    params: [f('size', 'size', -1, -100, 100, 1, 'px')],
    common: { channels: 'alpha' },
    keywords: ['erode', 'matte schrumpfen', 'grow', 'choke'],
    process: (ctx) => dilate(ctx.inputOrBlack('input'), ctx.p.n('size') * ctx.scale),
  }),
  op({
    id: 'FilterErode',
    label: 'FilterErode',
    cat: 'Filter',
    description: 'Weiches Erode/Dilate: positiv = schrumpfen, negativ = wachsen, danach Filterweichheit.',
    inputs: ['input'],
    params: [f('size', 'size', 1, -100, 100, 0.1, 'px'), f('softness', 'filter size', 2, 0, 50, 0.1, 'px'), en('filter', 'filter', 'gaussian', FILTERS)],
    common: { channels: 'alpha' },
    keywords: ['erode', 'choke', 'matte schrumpfen', 'weich'],
    process: (ctx) => {
      const grown = dilate(ctx.inputOrBlack('input'), -ctx.p.n('size') * ctx.scale);
      const s = ctx.p.n('softness') * ctx.scale;
      return s > 0.5 ? blur(grown, s, s, ctx.p.s('filter') as BlurFilter) : grown;
    },
  }),
  op({
    id: 'ErodeBlur',
    label: 'Erode (blur)',
    cat: 'Filter',
    description: 'Matte über Weichzeichnen + Schwelle schrumpfen/wachsen – sehr weiche, runde Kanten. Hält RGB vormultipliziert.',
    inputs: ['input'],
    params: [f('size', 'size', 2, -100, 100, 0.1, 'px'), f('blur', 'blur', 0.5, 0, 1)],
    keywords: ['erode', 'choke', 'matte', 'soft'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const size = ctx.p.n('size') * ctx.scale;
      if (Math.abs(size) < 0.25) return cloneImg(src);
      const b = blur(src, Math.abs(size) * 2.5, Math.abs(size) * 2.5, 'gaussian');
      const thr = size > 0 ? 0.75 : 0.25;
      const soft = Math.max(0.01, 0.25 * ctx.p.n('blur'));
      const out = cloneImg(src);
      for (let i = 0; i < out.d.length; i += 4) {
        const a0 = src.d[i + 3];
        const a1 = smoothstep(thr - soft, thr + soft, b.d[i + 3]) * (size > 0 ? Math.min(1, a0 + 1e-6) : 1);
        const k = a0 > 1e-6 ? a1 / a0 : 0;
        for (let c = 0; c < 3; c += 1) out.d[i + c] = a0 > 1e-6 ? src.d[i + c] * k : b.d[i + c] / Math.max(1e-6, b.d[i + 3]) * a1;
        out.d[i + 3] = a1;
      }
      return out;
    },
  }),
  op({
    id: 'EdgeDetect',
    label: 'EdgeDetect',
    cat: 'Filter',
    description: 'Sobel-Kanten aus Luminanz oder Alpha (Kantenmasken, Outlines).',
    inputs: ['input'],
    params: [en('source', 'source', 'luminance', ['luminance', 'alpha']), f('blur', 'pre-blur', 1, 0, 50, 0.1, 'px'), f('threshold', 'threshold', 0, 0, 1, 0.001), f('gain', 'gain', 1, 0, 20)],
    keywords: ['kanten', 'sobel', 'outline', 'edges'],
    process: (ctx) => {
      const pre = ctx.p.n('blur') * ctx.scale;
      const src = pre > 0.5 ? blur(ctx.inputOrBlack('input'), pre, pre) : ctx.inputOrBlack('input');
      const alpha = ctx.p.s('source') === 'alpha';
      const thr = ctx.p.n('threshold');
      const gain = ctx.p.n('gain');
      const v = (x: number, y: number) => {
        const xx = Math.min(ctx.w - 1, Math.max(0, x));
        const yy = Math.min(ctx.h - 1, Math.max(0, y));
        const i = (yy * ctx.w + xx) * 4;
        return alpha ? src.d[i + 3] : luma(src.d[i], src.d[i + 1], src.d[i + 2]);
      };
      const out = blank(ctx.w, ctx.h);
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const gx = v(x + 1, y - 1) + 2 * v(x + 1, y) + v(x + 1, y + 1) - v(x - 1, y - 1) - 2 * v(x - 1, y) - v(x - 1, y + 1);
          const gy = v(x - 1, y + 1) + 2 * v(x, y + 1) + v(x + 1, y + 1) - v(x - 1, y - 1) - 2 * v(x, y - 1) - v(x + 1, y - 1);
          const m = Math.max(0, Math.hypot(gx, gy) / 4 - thr) * gain;
          const i = (y * ctx.w + x) * 4;
          out.d[i] = out.d[i + 1] = out.d[i + 2] = out.d[i + 3] = m;
        }
      return out;
    },
  }),
  op({
    id: 'EdgeBlur',
    label: 'EdgeBlur',
    cat: 'Filter',
    description: 'Weichzeichnet nur entlang der Alpha-Kante (harte Keys/CG-Kanten an die Plate anpassen).',
    inputs: ['input'],
    params: [f('size', 'size', 3, 0, 100, 0.1, 'px'), f('edgeMult', 'edge mult', 2, 0, 10, 0.01), f('edgeWidth', 'edge width', 2, 0, 50, 0.1, 'px')],
    keywords: ['kante', 'edge', 'soft edge', 'matte'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const size = ctx.p.n('size') * ctx.scale;
      const bl = blur(src, size, size);
      const ew = Math.max(0.5, ctx.p.n('edgeWidth') * ctx.scale);
      const am = blur(src, ew * 2, ew * 2);
      const mult = ctx.p.n('edgeMult');
      const out = cloneImg(src);
      for (let i = 0; i < out.d.length; i += 4) {
        const a = am.d[i + 3];
        const edge = clamp01(4 * a * (1 - a) * mult);
        for (let c = 0; c < 4; c += 1) out.d[i + c] += (bl.d[i + c] - out.d[i + c]) * edge;
      }
      return out;
    },
  }),
  op({
    id: 'Sharpen',
    label: 'Sharpen',
    cat: 'Filter',
    description: 'Unscharf-Maskieren: in + (in − blur(in)) · amount.',
    inputs: ['input'],
    params: [f('amount', 'amount', 1, 0, 10, 0.01), f('size', 'size', 3, 0.5, 100, 0.1, 'px'), bool('clampNegative', 'clamp negative', true)],
    common: { channels: 'rgb' },
    keywords: ['schärfen', 'unsharp mask', 'detail'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const s = ctx.p.n('size') * ctx.scale;
      const bl = blur(src, s, s);
      const k = ctx.p.n('amount');
      const cn = ctx.p.b('clampNegative');
      const out = cloneImg(src);
      for (let i = 0; i < out.d.length; i += 4)
        for (let c = 0; c < 3; c += 1) {
          const v = src.d[i + c] + (src.d[i + c] - bl.d[i + c]) * k;
          out.d[i + c] = cn && v < 0 ? 0 : v;
        }
      return out;
    },
  }),
  op({
    id: 'Soften',
    label: 'Soften',
    cat: 'Filter',
    description: 'Weicher Look: mischt Weichzeichnung ein, nur oberhalb einer Mindestluminanz (Diffusionsfilter-Charakter).',
    inputs: ['input'],
    params: [f('amount', 'amount', 0.5, 0, 2, 0.01), f('size', 'size', 12, 0.5, 300, 0.1, 'px'), f('minimum', 'luminance minimum', 0.2, 0, 4, 0.001)],
    common: { channels: 'rgb' },
    keywords: ['diffusion', 'weich', 'pro mist', 'glow'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const s = ctx.p.n('size') * ctx.scale;
      const bl = blur(src, s, s);
      const k = ctx.p.n('amount');
      const min = ctx.p.n('minimum');
      const out = cloneImg(src);
      for (let i = 0; i < out.d.length; i += 4) {
        const l = luma(bl.d[i], bl.d[i + 1], bl.d[i + 2]);
        const wgt = k * smoothstep(min, min * 2 + 0.05, l);
        for (let c = 0; c < 3; c += 1) out.d[i + c] = Math.max(src.d[i + c], src.d[i + c] + (bl.d[i + c] - src.d[i + c]) * wgt);
      }
      return out;
    },
  }),
  op({
    id: 'Median',
    label: 'Median',
    cat: 'Filter',
    description: 'Median-Filter (Größe 1–3): entfernt Ausreißer und Pixelrauschen, Kanten bleiben.',
    inputs: ['input'],
    params: [int('size', 'size', 1, 1, 3)],
    keywords: ['rauschen entfernen', 'denoise', 'dust', 'staub'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const r = Math.max(1, Math.min(3, Math.round(ctx.p.n('size'))));
      const out = cloneImg(src);
      const buf: number[] = [];
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const i = (y * ctx.w + x) * 4;
          for (let c = 0; c < 4; c += 1) {
            buf.length = 0;
            for (let dy = -r; dy <= r; dy += 1)
              for (let dx = -r; dx <= r; dx += 1) {
                const xx = Math.min(ctx.w - 1, Math.max(0, x + dx));
                const yy = Math.min(ctx.h - 1, Math.max(0, y + dy));
                buf.push(src.d[(yy * ctx.w + xx) * 4 + c]);
              }
            buf.sort((a, b) => a - b);
            out.d[i + c] = buf[buf.length >> 1];
          }
        }
      return out;
    },
  }),
  op({
    id: 'Matrix',
    label: 'Matrix',
    cat: 'Filter',
    description: 'Eigene 3×3-Faltung (Schärfen, Kanten, Prägen …), optional normalisiert.',
    inputs: ['input'],
    params: [...[0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => f(`k${row}${col}`, `[${row}][${col}]`, row === 1 && col === 1 ? 1 : 0, -20, 20, 0.01))), bool('normalize', 'normalize', true)],
    keywords: ['convolve', 'faltung', 'kernel'],
    process: (ctx) => {
      const k = [0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => ctx.p.n(`k${row}${col}`)));
      return convolve(ctx.inputOrBlack('input'), k, 3, ctx.p.b('normalize'));
    },
  }),
  op({
    id: 'Emboss',
    label: 'Emboss',
    cat: 'Filter',
    description: 'Relief-/Prägeeffekt aus der Luminanz in eine Richtung.',
    inputs: ['input'],
    params: [f('angle', 'angle', 135, -180, 180, 0.5, '°'), f('width', 'width', 2, 0.5, 20, 0.1, 'px'), f('gain', 'gain', 4, 0, 50)],
    common: { channels: 'rgb' },
    keywords: ['relief', 'prägen'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const a = (ctx.p.n('angle') * Math.PI) / 180;
      const wd = ctx.p.n('width') * ctx.scale;
      const dx = Math.cos(a) * wd;
      const dy = Math.sin(a) * wd;
      const g = ctx.p.n('gain');
      const px = new Float32Array(4);
      const lumAt = (x: number, y: number) => {
        sampleBilinear(src, x, y, px);
        return luma(px[0], px[1], px[2]);
      };
      const out = cloneImg(src);
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const v = 0.5 + (lumAt(x + 0.5 + dx, y + 0.5 + dy) - lumAt(x + 0.5 - dx, y + 0.5 - dy)) * g * 0.5;
          const i = (y * ctx.w + x) * 4;
          out.d[i] = out.d[i + 1] = out.d[i + 2] = v * (out.d[i + 3] || 1);
        }
      return out;
    },
  }),
  op({
    id: 'Laplacian',
    label: 'Laplacian',
    cat: 'Filter',
    description: 'Hochpass: Bild minus Weichzeichnung (Details, Frequenztrennung).',
    inputs: ['input'],
    params: [f('size', 'size', 6, 0.5, 200, 0.1, 'px'), f('gain', 'gain', 1, 0, 20), f('offset', 'offset (0.5 = grau)', 0, 0, 1)],
    common: { channels: 'rgb' },
    keywords: ['high pass', 'hochpass', 'frequenztrennung', 'detail'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const s = ctx.p.n('size') * ctx.scale;
      const bl = blur(src, s, s);
      const g = ctx.p.n('gain');
      const o = ctx.p.n('offset');
      const out = cloneImg(src);
      for (let i = 0; i < out.d.length; i += 4) for (let c = 0; c < 3; c += 1) out.d[i + c] = (src.d[i + c] - bl.d[i + c]) * g + o;
      return out;
    },
  }),
  op({
    id: 'Bilateral',
    label: 'Bilateral',
    cat: 'Filter',
    description: 'Kantenerhaltender Weichzeichner (glättet Flächen, Kanten bleiben) – Haut, Rauschen.',
    inputs: ['input'],
    params: [f('size', 'spatial size', 6, 1, 40, 0.1, 'px'), f('colorTolerance', 'color tolerance', 0.08, 0.001, 2, 0.001)],
    common: { channels: 'rgb' },
    keywords: ['denoise', 'haut', 'beauty', 'kanten erhalten'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const r = Math.max(1, Math.min(16, ctx.p.n('size') * ctx.scale));
      const step = Math.max(1, Math.round(r / 4));
      const sigS = r / 2;
      const sigC = ctx.p.n('colorTolerance');
      const ri = Math.ceil(r);
      const out = cloneImg(src);
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const i = (y * ctx.w + x) * 4;
          const l0 = luma(src.d[i], src.d[i + 1], src.d[i + 2]);
          const acc = [0, 0, 0];
          let ws = 0;
          for (let dy = -ri; dy <= ri; dy += step)
            for (let dx = -ri; dx <= ri; dx += step) {
              const xx = Math.min(ctx.w - 1, Math.max(0, x + dx));
              const yy = Math.min(ctx.h - 1, Math.max(0, y + dy));
              const j = (yy * ctx.w + xx) * 4;
              const dl = luma(src.d[j], src.d[j + 1], src.d[j + 2]) - l0;
              const wgt = Math.exp(-(dx * dx + dy * dy) / (2 * sigS * sigS) - (dl * dl) / (2 * sigC * sigC));
              acc[0] += src.d[j] * wgt;
              acc[1] += src.d[j + 1] * wgt;
              acc[2] += src.d[j + 2] * wgt;
              ws += wgt;
            }
          for (let c = 0; c < 3; c += 1) out.d[i + c] = acc[c] / ws;
        }
      return out;
    },
  }),
  op({
    id: 'Glow',
    label: 'Glow',
    cat: 'Filter',
    description: 'Lichter über tolerance weichzeichnen und addieren (Float: helle Lichter glühen stärker).',
    inputs: ['input'],
    params: [f('tolerance', 'tolerance', 0.6, 0, 10, 0.001), f('brightness', 'brightness', 1, 0, 20), f('saturation', 'saturation', 1, 0, 4), f('size', 'size', 40, 0.5, 1000, 0.5, 'px'), bool('effectOnly', 'effect only', false)],
    common: { channels: 'rgb' },
    keywords: ['leuchten', 'bloom', 'glühen'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const hl = highlights(src, ctx.p.n('tolerance'), ctx.p.n('saturation'));
      const s = ctx.p.n('size') * ctx.scale;
      // Three octaves give the long, physical falloff instead of a single Gaussian.
      const g1 = blur(hl, s * 0.25, s * 0.25);
      const g2 = blur(hl, s, s);
      const g3 = blur(hl, s * 3, s * 3);
      const glow = blank(ctx.w, ctx.h);
      for (let i = 0; i < glow.d.length; i += 1) glow.d[i] = (g1.d[i] * 0.5 + g2.d[i] * 0.35 + g3.d[i] * 0.15);
      return ctx.p.b('effectOnly') ? addInto(blank(ctx.w, ctx.h), glow, ctx.p.n('brightness')) : addInto(src, glow, ctx.p.n('brightness'));
    },
  }),
  op({
    id: 'Godrays',
    label: 'Godrays',
    cat: 'Filter',
    description: 'Lichtstrahlen: radiale Zoom-Unschärfe der Lichter zu einem Zentrum (Volumetrik-Look).',
    inputs: ['input'],
    params: [f('centerX', 'center x', 0.5, -1, 2, 0.001), f('centerY', 'center y', 0.3, -1, 2, 0.001), f('scale', 'length', 0.5, 0, 2, 0.001), f('tolerance', 'tolerance', 0.4, 0, 10, 0.001), f('brightness', 'brightness', 1, 0, 20), int('samples', 'steps', 48, 4, 96), bool('effectOnly', 'effect only', false)],
    common: { channels: 'rgb' },
    keywords: ['volumetric', 'lichtstrahlen', 'sun rays', 'god rays'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const cx = ctx.p.n('centerX') * ctx.w;
      const cy = ctx.p.n('centerY') * ctx.h;
      const len = ctx.p.n('scale');
      const hl = highlights(src, ctx.p.n('tolerance'), 1);
      const rays = streakBlur(hl, ctx.p.n('samples'), (x, y, t, out) => {
        const k = 1 - (t + 0.5) * len;
        out[0] = cx + (x - cx) * k;
        out[1] = cy + (y - cy) * k;
      });
      return addInto(ctx.p.b('effectOnly') ? blank(ctx.w, ctx.h) : src, rays, ctx.p.n('brightness'));
    },
  }),
  op({
    id: 'Glint',
    label: 'Glint',
    cat: 'Filter',
    description: 'Sternstrahlen an Glanzlichtern (Anzahl, Länge, Drehung).',
    inputs: ['input'],
    params: [int('rays', 'no. of rays', 4, 1, 8), f('length', 'length', 60, 1, 1000, 0.5, 'px'), f('rotation', 'rotation', 45, -180, 180, 0.5, '°'), f('tolerance', 'tolerance', 0.8, 0, 10, 0.001), f('brightness', 'brightness', 1, 0, 20), bool('effectOnly', 'effect only', false)],
    common: { channels: 'rgb' },
    keywords: ['stern', 'starfilter', 'glitzern', 'streaks'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const hl = highlights(src, ctx.p.n('tolerance'), 1);
      const rays = Math.round(ctx.p.n('rays'));
      const len = ctx.p.n('length') * ctx.scale;
      const rot = (ctx.p.n('rotation') * Math.PI) / 180;
      const sum = blank(ctx.w, ctx.h);
      for (let k = 0; k < rays; k += 1) {
        const a = rot + (k * Math.PI) / rays;
        const dx = Math.cos(a) * len;
        const dy = Math.sin(a) * len;
        const streak = streakBlur(hl, Math.min(64, Math.max(8, len / 2)), (x, y, t, out) => {
          out[0] = x + dx * t * 2;
          out[1] = y + dy * t * 2;
        });
        for (let i = 0; i < sum.d.length; i += 1) sum.d[i] += streak.d[i];
      }
      return addInto(ctx.p.b('effectOnly') ? blank(ctx.w, ctx.h) : src, sum, ctx.p.n('brightness'));
    },
  }),
  op({
    id: 'LightWrap',
    label: 'LightWrap',
    cat: 'Filter',
    description: 'Lässt das Licht des Hintergrunds (B) um die Kante des Vordergrunds (Eingang) greifen – integriert Keys.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'A (fg)', a: 'B (bg)' },
    params: [f('diffuse', 'diffuse', 15, 0.5, 300, 0.1, 'px'), f('intensity', 'intensity', 1, 0, 10), bool('wrapOnly', 'generate wrap only', false)],
    common: { channels: 'rgb' },
    keywords: ['light wrap', 'integration', 'kante', 'key'],
    process: (ctx) => {
      const fg = ctx.inputOrBlack('input');
      const bg = ctx.input('a');
      if (!bg) return cloneImg(fg);
      const s = ctx.p.n('diffuse') * ctx.scale;
      const bgBlur = blur(bg, s, s);
      const aBlur = blur(fg, s, s);
      const k = ctx.p.n('intensity');
      const out = ctx.p.b('wrapOnly') ? blank(ctx.w, ctx.h) : cloneImg(fg);
      for (let i = 0; i < out.d.length; i += 4) {
        const edge = fg.d[i + 3] * (1 - aBlur.d[i + 3]);
        for (let c = 0; c < 3; c += 1) out.d[i + c] += bgBlur.d[i + c] * edge * k;
        if (ctx.p.b('wrapOnly')) out.d[i + 3] = edge * k;
      }
      return out;
    },
  }),
  op({
    id: 'EdgeExtend',
    label: 'EdgeExtend',
    cat: 'Filter',
    description: 'Zieht die Farben aus dem Inneren über die halbtransparente Kante nach außen – entfernt Fransen (Screen-Farbe in Haaren).',
    inputs: ['input'],
    params: [f('size', 'size', 12, 0.5, 200, 0.1, 'px'), f('edgeErode', 'edge erode', 0.5, 0, 0.99, 0.01, undefined, 'Pixel mit Alpha unter diesem Wert gelten als unzuverlässige Kante.'), bool('premultiply', 'premultiply', true)],
    keywords: ['edge', 'fringe', 'fransen', 'haare', 'spill', 'kante'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const thr = ctx.p.n('edgeErode');
      // Core: only reliable (mostly opaque) pixels contribute colour.
      const core = blank(ctx.w, ctx.h);
      for (let i = 0; i < core.d.length; i += 4) {
        const a = src.d[i + 3];
        if (a <= thr || a <= 1e-6) continue;
        const k = 1 / a;
        core.d[i] = src.d[i] * k;
        core.d[i + 1] = src.d[i + 1] * k;
        core.d[i + 2] = src.d[i + 2] * k;
        core.d[i + 3] = 1;
      }
      const s = ctx.p.n('size') * ctx.scale;
      const ext = unpremult(blur(blur(core, s * 0.3, s * 0.3), s, s));
      const out = cloneImg(src);
      for (let i = 0; i < out.d.length; i += 4) {
        const a = src.d[i + 3];
        const reliable = core.d[i + 3] > 0;
        for (let c = 0; c < 3; c += 1) {
          const straight = reliable ? core.d[i + c] : ext.d[i + c];
          out.d[i + c] = ctx.p.b('premultiply') ? straight * a : straight;
        }
      }
      return out;
    },
  }),
];
