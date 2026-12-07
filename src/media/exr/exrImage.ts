/**
 * EXR channels ↔ the float RGBA images of the compositing pipeline (FImg:
 * scene-linear, premultiplied, unclamped — the same convention OpenEXR uses,
 * so pixel values pass through unchanged).
 *
 * Layers follow Nuke: channels without a dot form "rgba" (R G B A, or Y for
 * luminance-only files), a lone Z becomes "depth", "diffuse.R" … form the
 * layer "diffuse".
 */
import { blank, sampleBilinear, toRGBA8, type FImg } from '../../workspaces/fusion-shared/nk/image.ts';
import type { ExrImage } from './exrDecode.ts';
import { encodeExr, type ExrWriteCompression, type ExrWriteType } from './exrEncode.ts';

export type ExrLayer = {
  name: string;
  /** Full channel names in this layer. */
  channels: string[];
  /** Channels shown as red, green, blue, alpha (missing → derived). */
  r?: string;
  g?: string;
  b?: string;
  a?: string;
  /** Single channel / luminance layers are shown grey. */
  grey?: boolean;
};

const MAIN = new Set(['r', 'g', 'b', 'a', 'y', 'ry', 'by', 'red', 'green', 'blue', 'alpha']);
const PICK = {
  r: ['r', 'red', 'x', 'u'],
  g: ['g', 'green', 'y', 'v'],
  b: ['b', 'blue', 'z', 'w'],
  a: ['a', 'alpha'],
};

const suffixOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return (dot >= 0 ? name.slice(dot + 1) : name).toLowerCase();
};

const find = (channels: string[], keys: string[]) => {
  for (const key of keys) {
    const hit = channels.find((name) => suffixOf(name) === key);
    if (hit) return hit;
  }
  return undefined;
};

function describeLayer(name: string, channels: string[]): ExrLayer {
  const layer: ExrLayer = { name, channels };
  const lower = channels.map(suffixOf);
  const isLuma = lower.includes('y') && !lower.includes('r') && !lower.includes('g') && (name === 'rgba' || lower.includes('ry'));
  if (channels.length === 1 || isLuma) {
    const value = isLuma ? channels[lower.indexOf('y')] : channels[0];
    return { ...layer, r: value, g: value, b: value, a: find(channels, PICK.a), grey: true };
  }
  layer.r = find(channels, PICK.r);
  layer.g = find(channels, PICK.g);
  layer.b = find(channels, PICK.b);
  layer.a = find(channels, PICK.a);
  const colour = channels.filter((ch) => ch !== layer.a);
  if (!layer.r && !layer.g && !layer.b) {
    // Unknown names: first three channels in order.
    [layer.r, layer.g, layer.b] = [colour[0], colour[1] ?? colour[0], colour[2] ?? colour[1] ?? colour[0]];
  }
  return layer;
}

/** Groups channel names into Nuke-style layers ("rgba" first, then file order). */
export function exrLayers(channelNames: string[]): ExrLayer[] {
  const groups = new Map<string, string[]>();
  const add = (layer: string, channel: string) => {
    const list = groups.get(layer) ?? [];
    list.push(channel);
    groups.set(layer, list);
  };
  for (const name of channelNames) {
    const dot = name.lastIndexOf('.');
    if (dot > 0) add(name.slice(0, dot), name);
    else if (MAIN.has(name.toLowerCase())) add('rgba', name);
    else if (name === 'Z' || name === 'ZBack') add('depth', name);
    else add(name, name);
  }
  const names = [...groups.keys()].sort((a, b) => (a === 'rgba' ? -1 : b === 'rgba' ? 1 : 0));
  return names.map((name) => describeLayer(name, groups.get(name)!));
}

export const defaultExrLayer = (layers: ExrLayer[]) =>
  layers.find((layer) => layer.name === 'rgba') ?? layers.find((layer) => /(^|\.)combined$/i.test(layer.name)) ?? layers.find((layer) => layer.a) ?? layers[0];

/** One layer as a premultiplied float RGBA image (display window size). */
export function exrToFImg(image: Pick<ExrImage, 'width' | 'height' | 'planes' | 'channelNames'>, layerName?: string): FImg {
  const layers = exrLayers(image.channelNames);
  const layer = (layerName && layers.find((entry) => entry.name === layerName)) || defaultExrLayer(layers);
  const out = blank(image.width, image.height);
  if (!layer) return out;
  const plane = (name?: string) => (name ? image.planes[name] : undefined);
  const r = plane(layer.r);
  const g = plane(layer.g);
  const b = plane(layer.b);
  // Layers without alpha (AOVs) use the main alpha (rgba, Blender's "<view layer>.Combined"), otherwise opaque.
  const main = layers.find((entry) => entry.name === 'rgba') ?? layers.find((entry) => /(^|\.)combined$/i.test(entry.name) && entry.a) ?? layers.find((entry) => entry.a);
  const a = plane(layer.a) ?? (layer.name !== 'rgba' && !layer.grey ? plane(main?.a) : undefined);
  const d = out.d;
  const n = image.width * image.height;
  for (let i = 0, o = 0; i < n; i += 1, o += 4) {
    d[o] = r ? r[i] : 0;
    d[o + 1] = g ? g[i] : 0;
    d[o + 2] = b ? b[i] : 0;
    d[o + 3] = a ? a[i] : 1;
  }
  return out;
}

/** Display preview: unpremultiplied sRGB 8-bit (values above 1 clip, as in Nuke's default viewer). */
export const exrPreviewRGBA8 = (img: FImg, out?: Parameters<typeof toRGBA8>[1]) => toRGBA8(img, out);

/**
 * Fits an image into w × h (letterboxed, centred, like the comp's media
 * node). Downscaling averages a grid of bilinear taps so large plates do not
 * alias; `gain` multiplies all four channels (premultiplied opacity).
 */
export function fitFImg(src: FImg, w: number, h: number, gain = 1): FImg {
  const out = blank(w, h);
  if (!src.w || !src.h || !w || !h) return out;
  const fit = Math.min(w / src.w, h / src.h);
  const dw = src.w * fit;
  const dh = src.h * fit;
  const ox = (w - dw) / 2;
  const oy = (h - dh) / 2;
  const taps = fit < 1 ? Math.min(4, Math.ceil(1 / fit)) : 1;
  const tmp = [0, 0, 0, 0];
  const x0 = Math.max(0, Math.floor(ox));
  const x1 = Math.min(w, Math.ceil(ox + dw));
  const y0 = Math.max(0, Math.floor(oy));
  const y1 = Math.min(h, Math.ceil(oy + dh));
  const inv = 1 / (taps * taps);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let j = 0; j < taps; j += 1) {
        const sy = (y + (j + 0.5) / taps - oy) / fit;
        for (let k = 0; k < taps; k += 1) {
          const sx = (x + (k + 0.5) / taps - ox) / fit;
          if (sx < 0 || sy < 0 || sx > src.w || sy > src.h) continue;
          sampleBilinear(src, sx, sy, tmp);
          r += tmp[0];
          g += tmp[1];
          b += tmp[2];
          a += tmp[3];
        }
      }
      const i = (y * w + x) * 4;
      const k = inv * gain;
      out.d[i] = r * k;
      out.d[i + 1] = g * k;
      out.d[i + 2] = b * k;
      out.d[i + 3] = a * k;
    }
  }
  return out;
}

export type FImgExrOptions = {
  type?: ExrWriteType;
  compression?: ExrWriteCompression;
  /** Write the alpha channel (default true). */
  alpha?: boolean;
  /** Extra layers written next to rgba, e.g. { depth: img } → depth.R/G/B (+A). */
  layers?: Record<string, FImg>;
  attributes?: Record<string, string>;
};

/** Encodes a premultiplied float image (plus optional extra layers) as EXR bytes. */
export function fimgToExr(img: FImg, options: FImgExrOptions = {}): Uint8Array {
  const planesOf = (src: FImg, prefix: string, alpha: boolean) => {
    const n = src.w * src.h;
    const names = alpha ? ['R', 'G', 'B', 'A'] : ['R', 'G', 'B'];
    return names.map((name, c) => {
      const data = new Float32Array(n);
      for (let i = 0; i < n; i += 1) data[i] = src.d[i * 4 + c];
      return { name: prefix ? `${prefix}.${name}` : name, data };
    });
  };
  const channels = planesOf(img, '', options.alpha !== false);
  for (const [name, layer] of Object.entries(options.layers ?? {})) {
    if (layer.w !== img.w || layer.h !== img.h) throw new Error(`EXR-Layer „${name}“ hat eine andere Größe.`);
    channels.push(...planesOf(layer, name, false));
  }
  return encodeExr({
    width: img.w,
    height: img.h,
    channels,
    type: options.type ?? 'half',
    compression: options.compression ?? 'zip',
    attributes: options.attributes,
  });
}
