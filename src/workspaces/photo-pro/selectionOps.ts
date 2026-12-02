/**
 * Pixel-level selection helpers (pure, on RGBA / alpha arrays) used by the photo
 * editor's agent commands: magic wand / colour range and grow / shrink.
 */

export type RGBAImage = { width: number; height: number; data: Uint8ClampedArray };

/**
 * Magic wand: alpha mask (0/255) of pixels whose colour is within `tolerance`
 * (0..255, max channel distance) of the colour at (x, y). contiguous = only the
 * connected region (4-neighbours), otherwise every matching pixel (colour range).
 */
export function colorSelect(image: RGBAImage, x: number, y: number, tolerance = 32, contiguous = true): Uint8ClampedArray {
  const { width, height, data } = image;
  const out = new Uint8ClampedArray(width * height);
  const sx = Math.max(0, Math.min(width - 1, Math.round(x)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(y)));
  const i0 = (sy * width + sx) * 4;
  const r0 = data[i0];
  const g0 = data[i0 + 1];
  const b0 = data[i0 + 2];
  const tol = Math.max(0, Math.min(255, tolerance));
  const matches = (p: number) => {
    const i = p * 4;
    return Math.abs(data[i] - r0) <= tol && Math.abs(data[i + 1] - g0) <= tol && Math.abs(data[i + 2] - b0) <= tol;
  };
  if (!contiguous) {
    for (let p = 0; p < width * height; p += 1) if (matches(p)) out[p] = 255;
    return out;
  }
  const stack = new Int32Array(width * height);
  let top = 0;
  stack[top++] = sy * width + sx;
  out[sy * width + sx] = 255;
  while (top > 0) {
    const p = stack[--top];
    const px = p % width;
    const neighbours = [px > 0 ? p - 1 : -1, px < width - 1 ? p + 1 : -1, p - width, p + width];
    for (const n of neighbours) {
      if (n < 0 || n >= width * height || out[n]) continue;
      if (!matches(n)) continue;
      out[n] = 255;
      stack[top++] = n;
    }
  }
  return out;
}

/**
 * Grow (radius > 0) or shrink (radius < 0) a 0..255 alpha mask by |radius| px
 * (square structuring element, separable min/max filter).
 */
export function morphMask(alpha: Uint8ClampedArray, width: number, height: number, radius: number): Uint8ClampedArray {
  const r = Math.round(Math.abs(radius));
  if (!r) return alpha.slice();
  const grow = radius > 0;
  const pick = grow ? Math.max : Math.min;
  const tmp = new Uint8ClampedArray(alpha.length);
  const out = new Uint8ClampedArray(alpha.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let v = grow ? 0 : 255;
      for (let k = Math.max(0, x - r); k <= Math.min(width - 1, x + r); k += 1) v = pick(v, alpha[y * width + k]);
      tmp[y * width + x] = v;
    }
  }
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let v = grow ? 0 : 255;
      for (let k = Math.max(0, y - r); k <= Math.min(height - 1, y + r); k += 1) v = pick(v, tmp[k * width + x]);
      out[y * width + x] = v;
    }
  }
  return out;
}

/** Normalized (0..1) or pixel point → document pixels. */
export const toDocPoint = (pt: unknown, width: number, height: number, pixels: boolean): { x: number; y: number } | null => {
  if (!Array.isArray(pt) || pt.length < 2) return null;
  const x = Number(pt[0]);
  const y = Number(pt[1]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return pixels ? { x, y } : { x: x * width, y: y * height };
};
