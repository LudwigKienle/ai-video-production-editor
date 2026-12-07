/**
 * Float pixels attached to an image element (no DOM dependency).
 *
 * The media resolvers hand the comp renderer a canvas with an 8-bit preview
 * of an EXR; the scene-linear float data rides along through this registry,
 * so the renderer can feed nk nodes the real values (above 1, negative, …)
 * while every other consumer keeps using the canvas as a normal image.
 */
import type { FImg } from '../../workspaces/fusion-shared/nk/image.ts';
import { fitFImg, type ExrLayer } from './exrImage.ts';

export type FloatSource = {
  layers: ExrLayer[];
  defaultLayer: string;
  /** Full-resolution float RGBA of a layer (premultiplied, linear). */
  image(layer?: string): FImg;
};

const registry = new WeakMap<object, FloatSource>();

export const attachFloatSource = (element: object, source: FloatSource) => {
  registry.set(element, source);
};

export const floatSourceOf = (element: unknown): FloatSource | null => (element && typeof element === 'object' ? registry.get(element) ?? null : null);

const fitCache = new WeakMap<FloatSource, Map<string, FImg>>();

/**
 * The layer fitted into w × h (as the comp's media node draws images:
 * letterboxed, centred), cached per size; `opacity` scales all channels.
 */
export function fittedFloat(source: FloatSource, layer: string | undefined, w: number, h: number, opacity = 1): FImg {
  const name = layer && source.layers.some((entry) => entry.name === layer) ? layer : source.defaultLayer;
  let cache = fitCache.get(source);
  if (!cache) {
    cache = new Map();
    fitCache.set(source, cache);
  }
  const key = `${name}|${w}x${h}`;
  let fitted = cache.get(key);
  if (!fitted) {
    fitted = fitFImg(source.image(name), w, h);
    if (cache.size >= 6) cache.delete(cache.keys().next().value as string);
    cache.set(key, fitted);
  }
  if (opacity >= 1) return { w: fitted.w, h: fitted.h, d: new Float32Array(fitted.d) };
  const out = new Float32Array(fitted.d.length);
  const k = Math.max(0, opacity);
  for (let i = 0; i < out.length; i += 1) out[i] = fitted.d[i] * k;
  return { w: fitted.w, h: fitted.h, d: out };
}
