/** Small builders shared by the nk op files. */
import { blank, cloneImg, type FImg } from './image.ts';
import type { NkContext, NkOpDef, NkOption, NkParamDef } from './types.ts';

export const f = (key: string, label: string, def: number, min: number, max: number, step = 0.01, unit?: string, hint?: string): NkParamDef => ({ t: 'f', key, label, def, min, max, step, unit, hint });
export const int = (key: string, label: string, def: number, min: number, max: number, hint?: string): NkParamDef => ({ t: 'i', key, label, def, min, max, hint });
export const vec = (key: string, label: string, def: number | number[], min: number, max: number, n: 3 | 4 = 4, step = 0.001, hint?: string): NkParamDef => ({ t: 'v', key, label, def, min, max, n, step, hint });
export const bool = (key: string, label: string, def: boolean, hint?: string): NkParamDef => ({ t: 'b', key, label, def, hint });
export const en = (key: string, label: string, def: string, options: Array<string | NkOption>, hint?: string): NkParamDef => ({
  t: 'e',
  key,
  label,
  def,
  options: options.map((option) => (typeof option === 'string' ? { value: option, label: option } : option)),
  hint,
});
export const txt = (key: string, label: string, def: string, multiline = false, hint?: string): NkParamDef => ({ t: 's', key, label, def, multiline, hint });

export const op = (def: NkOpDef) => def;

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const smoothstep = (e0: number, e1: number, x: number) => {
  if (e1 === e0) return x < e0 ? 0 : 1;
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Per-pixel op on the main input: `fn(px, x, y)` edits px (RGBA) in place.
 * Returns a new image.
 */
export function perPixel(ctx: NkContext, fn: (px: Float32Array, x: number, y: number) => void): FImg {
  const src = ctx.inputOrBlack('input');
  const out = cloneImg(src);
  const d = out.d;
  const px = new Float32Array(4);
  const { w, h } = out;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      px[0] = d[i];
      px[1] = d[i + 1];
      px[2] = d[i + 2];
      px[3] = d[i + 3];
      fn(px, x, y);
      d[i] = px[0];
      d[i + 1] = px[1];
      d[i + 2] = px[2];
      d[i + 3] = px[3];
    }
  }
  return out;
}

/** Generator: fn(x, y, out) with pixel-centre coords (0.5 … w-0.5). */
export function generate(w: number, h: number, fn: (x: number, y: number, px: Float32Array) => void): FImg {
  const out = blank(w, h);
  const px = new Float32Array(4);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      px[0] = px[1] = px[2] = px[3] = 0;
      fn(x + 0.5, y + 0.5, px);
      out.d.set(px, (y * w + x) * 4);
    }
  return out;
}

/**
 * Draws a shape (coverage 0..1 per pixel, times a colour) into the
 * input: replace → shape only, otherwise shape over input (premultiplied).
 */
export function drawShape(ctx: NkContext, coverage: (x: number, y: number) => number, color: [number, number, number, number]): FImg {
  const src = ctx.input('input');
  const replace = ctx.p.b('replace', false) || !src;
  const op = ctx.p.s('operation', 'over');
  const out = src && !replace ? cloneImg(src) : blank(ctx.w, ctx.h);
  const d = out.d;
  for (let y = 0; y < ctx.h; y += 1)
    for (let x = 0; x < ctx.w; x += 1) {
      const cov = coverage(x + 0.5, y + 0.5);
      if (cov === 0 && !replace) continue;
      const i = (y * ctx.w + x) * 4;
      const a = color[3] * cov;
      for (let c = 0; c < 3; c += 1) {
        const s = color[c] * cov;
        d[i + c] = replace ? s : op === 'plus' ? d[i + c] + s : op === 'max' ? Math.max(d[i + c], s) : s + d[i + c] * (1 - a);
      }
      d[i + 3] = replace ? a : op === 'plus' ? d[i + 3] + a : op === 'max' ? Math.max(d[i + 3], a) : a + d[i + 3] * (1 - a);
    }
  return out;
}

export const DRAW_COMMON: NkParamDef[] = [
  bool('replace', 'replace', false, 'Eingang verwerfen und nur die Form ausgeben.'),
  en('operation', 'operation', 'over', ['over', 'plus', 'max']),
];

/** Converts a frame-relative coordinate knob (0..1 of width/height) to pixels. */
export const px = (ctx: NkContext, u: number, axis: 'x' | 'y') => u * (axis === 'x' ? ctx.w : ctx.h);

export const rgbaOf = (ctx: NkContext, key: string): [number, number, number, number] => [ctx.p.v(key, 0), ctx.p.v(key, 1), ctx.p.v(key, 2), ctx.p.v(key, 3)];
