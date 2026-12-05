/**
 * Float image buffers for the Nuke-style node library (nk nodes).
 *
 * Convention (as in Nuke): pixel values are scene-linear floats, RGBA,
 * premultiplied by alpha, and nothing is clamped. Values above 1 and below 0
 * survive every node until the viewer or a canvas boundary. Outside the frame
 * everything is black (0,0,0,0).
 *
 * Canvas boundary: canvas 2D content is 8-bit sRGB with straight alpha in its
 * ImageData view. `fromRGBA8` decodes sRGB → linear and premultiplies;
 * `toRGBA8` unpremultiplies, encodes linear → sRGB and clamps to 0..1.
 */

export type FImg = { w: number; h: number; d: Float32Array };

export const blank = (w: number, h: number): FImg => ({ w, h, d: new Float32Array(Math.max(0, w * h * 4)) });
export const cloneImg = (img: FImg): FImg => ({ w: img.w, h: img.h, d: new Float32Array(img.d) });
export const sameSize = (img: FImg): FImg => blank(img.w, img.h);

export function solid(w: number, h: number, rgba: [number, number, number, number]): FImg {
  const out = blank(w, h);
  for (let i = 0; i < out.d.length; i += 4) {
    out.d[i] = rgba[0];
    out.d[i + 1] = rgba[1];
    out.d[i + 2] = rgba[2];
    out.d[i + 3] = rgba[3];
  }
  return out;
}

// ---------------------------------------------------------------- transfer functions

export const srgbToLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
export const linearToSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
export const rec709ToLinear = (v: number) => (v < 0.081 ? v / 4.5 : Math.pow((v + 0.099) / 1.099, 1 / 0.45));
export const linearToRec709 = (v: number) => (v < 0.018 ? v * 4.5 : 1.099 * Math.pow(v, 0.45) - 0.099);

/** Rec.709 luminance weights (Nuke's default "Rec 709" luminance math). */
export const LUMA = [0.2126, 0.7152, 0.0722] as const;
export const luma = (r: number, g: number, b: number) => r * LUMA[0] + g * LUMA[1] + b * LUMA[2];

const SRGB_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) lut[i] = srgbToLinear(i / 255);
  return lut;
})();

/** Linear → 8-bit sRGB through a 4096-entry table (values clamped to 0..1). */
const ENCODE_SIZE = 4096;
const ENCODE_LUT = (() => {
  const lut = new Uint8ClampedArray(ENCODE_SIZE + 1);
  for (let i = 0; i <= ENCODE_SIZE; i += 1) lut[i] = Math.round(linearToSrgb(i / ENCODE_SIZE) * 255);
  return lut;
})();
export const encode8 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 255 : ENCODE_LUT[Math.round(v * ENCODE_SIZE)]);

/** 8-bit straight sRGB (ImageData) → premultiplied linear float. */
export function fromRGBA8(data: ArrayLike<number>, w: number, h: number): FImg {
  const out = blank(w, h);
  const d = out.d;
  for (let i = 0; i < w * h * 4; i += 4) {
    const a = data[i + 3] / 255;
    d[i] = SRGB_LUT[data[i]] * a;
    d[i + 1] = SRGB_LUT[data[i + 1]] * a;
    d[i + 2] = SRGB_LUT[data[i + 2]] * a;
    d[i + 3] = a;
  }
  return out;
}

/** Premultiplied linear float → 8-bit straight sRGB for a canvas (clamped). */
export function toRGBA8(img: FImg, out = new Uint8ClampedArray(img.w * img.h * 4)): Uint8ClampedArray {
  const d = img.d;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a <= 1e-6) {
      out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 0;
      continue;
    }
    const inv = a >= 1 ? 1 : 1 / a;
    out[i] = encode8(d[i] * inv);
    out[i + 1] = encode8(d[i + 1] * inv);
    out[i + 2] = encode8(d[i + 2] * inv);
    out[i + 3] = Math.round(Math.min(1, a) * 255);
  }
  return out;
}

export type ViewChannel = 'rgb' | 'r' | 'g' | 'b' | 'a' | 'luma';

export type ViewOptions = {
  channel?: ViewChannel;
  /** Viewer gain in stops (Nuke viewer f/stop slider). */
  exposure?: number;
  /** Viewer gamma (applied after the gain, before the sRGB display transform). */
  gamma?: number;
  /** Show the premultiplied image over a checkerboard instead of raw RGB. */
  checker?: boolean;
  /** Zebra stripes where any channel is outside 0..1 (ClipTest in the viewer). */
  clipWarning?: boolean;
};

/**
 * Viewer display (like Nuke's viewer): shows the raw RGB numbers — not
 * unpremultiplied — through gain, gamma and an sRGB display transform.
 */
export function toViewRGBA8(img: FImg, options: ViewOptions = {}, out = new Uint8ClampedArray(img.w * img.h * 4)): Uint8ClampedArray {
  const { channel = 'rgb', exposure = 0, gamma = 1, checker = false, clipWarning = false } = options;
  const gain = Math.pow(2, exposure);
  const g = gamma > 0 ? 1 / gamma : 1;
  const d = img.d;
  const cell = Math.max(6, Math.round(Math.min(img.w, img.h) / 40));
  for (let y = 0; y < img.h; y += 1) {
    for (let x = 0; x < img.w; x += 1) {
      const i = (y * img.w + x) * 4;
      let r = d[i];
      let gg = d[i + 1];
      let b = d[i + 2];
      const a = d[i + 3];
      if (channel === 'r') gg = b = r;
      else if (channel === 'g') r = b = gg;
      else if (channel === 'b') r = gg = b;
      else if (channel === 'a') r = gg = b = a;
      else if (channel === 'luma') r = gg = b = luma(r, gg, b);
      const clipped = clipWarning && (d[i] > 1 || d[i + 1] > 1 || d[i + 2] > 1 || d[i] < 0 || d[i + 1] < 0 || d[i + 2] < 0);
      r *= gain;
      gg *= gain;
      b *= gain;
      if (g !== 1) {
        r = r > 0 ? Math.pow(r, g) : r;
        gg = gg > 0 ? Math.pow(gg, g) : gg;
        b = b > 0 ? Math.pow(b, g) : b;
      }
      if (checker && channel !== 'a') {
        const c = ((Math.floor(x / cell) + Math.floor(y / cell)) & 1) === 0 ? 0.045 : 0.085;
        const k = 1 - Math.min(1, Math.max(0, a));
        r += c * k;
        gg += c * k;
        b += c * k;
      }
      if (clipped && ((x + y) & 8) === 0) {
        out[i] = 255;
        out[i + 1] = 0;
        out[i + 2] = 255;
      } else {
        out[i] = encode8(r);
        out[i + 1] = encode8(gg);
        out[i + 2] = encode8(b);
      }
      out[i + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- premult

export function premult(img: FImg): FImg {
  const out = cloneImg(img);
  const d = out.d;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    d[i] *= a;
    d[i + 1] *= a;
    d[i + 2] *= a;
  }
  return out;
}

/** Divides RGB by alpha where alpha ≠ 0 (pixels with alpha 0 are left alone, as in Nuke). */
export function unpremult(img: FImg): FImg {
  const out = cloneImg(img);
  const d = out.d;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a !== 0) {
      d[i] /= a;
      d[i + 1] /= a;
      d[i + 2] /= a;
    }
  }
  return out;
}

// ---------------------------------------------------------------- sampling

/** Bilinear sample with black outside the frame; writes into `out[0..3]`. */
export function sampleBilinear(img: FImg, x: number, y: number, out: Float32Array | number[]): void {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  out[0] = out[1] = out[2] = out[3] = 0;
  const { w, h, d } = img;
  for (let j = 0; j < 2; j += 1) {
    const yy = y0 + j;
    if (yy < 0 || yy >= h) continue;
    const wy = j ? ty : 1 - ty;
    for (let k = 0; k < 2; k += 1) {
      const xx = x0 + k;
      if (xx < 0 || xx >= w) continue;
      const wgt = wy * (k ? tx : 1 - tx);
      if (wgt === 0) continue;
      const i = (yy * w + xx) * 4;
      out[0] += d[i] * wgt;
      out[1] += d[i + 1] * wgt;
      out[2] += d[i + 2] * wgt;
      out[3] += d[i + 3] * wgt;
    }
  }
}

/** Nearest sample, clamped to the edge (used by filters that should not darken at the border). */
export function sampleClamped(img: FImg, x: number, y: number, c: number): number {
  const xx = Math.min(img.w - 1, Math.max(0, Math.round(x)));
  const yy = Math.min(img.h - 1, Math.max(0, Math.round(y)));
  return img.d[(yy * img.w + xx) * 4 + c];
}

// ---------------------------------------------------------------- separable filters

/** One horizontal + vertical running-sum box pass of integer radius r (edge clamped). */
function boxPass(src: FImg, r: number, horizontal: boolean): FImg {
  const { w, h } = src;
  const out = blank(w, h);
  if (r <= 0) {
    out.d.set(src.d);
    return out;
  }
  const s = src.d;
  const o = out.d;
  const len = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const stride = horizontal ? 4 : w * 4;
  const norm = 1 / (2 * r + 1);
  for (let line = 0; line < lines; line += 1) {
    const base = horizontal ? line * w * 4 : line * 4;
    for (let c = 0; c < 4; c += 1) {
      let acc = 0;
      for (let k = -r; k <= r; k += 1) acc += s[base + Math.min(len - 1, Math.max(0, k)) * stride + c];
      for (let p = 0; p < len; p += 1) {
        o[base + p * stride + c] = acc * norm;
        const add = Math.min(len - 1, p + r + 1);
        const sub = Math.max(0, p - r);
        acc += s[base + add * stride + c] - s[base + sub * stride + c];
      }
    }
  }
  return out;
}

export type BlurFilter = 'box' | 'triangle' | 'quadratic' | 'gaussian';

/** Box sizes that approximate a Gaussian of `sigma` with n box passes (Kovesi). */
function gaussBoxes(sigma: number, n: number): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl -= 1;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  return Array.from({ length: n }, (_, i) => ((i < m ? wl : wu) - 1) / 2);
}

/**
 * Blur with Nuke-like filter shapes. `sizeX/sizeY` are the filter widths in
 * pixels (Nuke "size"). The image is premultiplied, so edges stay clean.
 */
export function blur(img: FImg, sizeX: number, sizeY: number, filter: BlurFilter = 'gaussian'): FImg {
  const passes = filter === 'box' ? 1 : filter === 'triangle' ? 2 : 3;
  const radii = (size: number): number[] => {
    if (!(size > 0.5)) return [];
    if (filter === 'gaussian') return gaussBoxes(Math.max(0.3, size / 4), 3).map((r) => Math.max(0, Math.round(r)));
    return Array.from({ length: passes }, () => Math.max(1, Math.round(size / (2 * passes))));
  };
  let out = img;
  for (const r of radii(sizeX)) out = boxPass(out, r, true);
  for (const r of radii(sizeY)) out = boxPass(out, r, false);
  return out === img ? cloneImg(img) : out;
}

/** Van Herk / Gil-Werman running min or max over a window of radius r, per channel. */
function minMaxPass(src: FImg, r: number, horizontal: boolean, max: boolean, channels: boolean[]): FImg {
  const { w, h } = src;
  const out = cloneImg(src);
  if (r <= 0) return out;
  const s = src.d;
  const o = out.d;
  const len = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const stride = horizontal ? 4 : w * 4;
  const win = 2 * r + 1;
  const g = new Float32Array(len + 2 * r);
  const hh = new Float32Array(len + 2 * r);
  const line = new Float32Array(len + 2 * r);
  const pick = max ? Math.max : Math.min;
  const pad = max ? -Infinity : Infinity;
  for (let ln = 0; ln < lines; ln += 1) {
    const base = horizontal ? ln * w * 4 : ln * 4;
    for (let c = 0; c < 4; c += 1) {
      if (!channels[c]) continue;
      const n = len + 2 * r;
      for (let p = 0; p < n; p += 1) {
        const q = p - r;
        line[p] = q < 0 || q >= len ? pad : s[base + q * stride + c];
      }
      for (let start = 0; start < n; start += win) {
        const end = Math.min(n, start + win);
        g[start] = line[start];
        for (let p = start + 1; p < end; p += 1) g[p] = pick(g[p - 1], line[p]);
        hh[end - 1] = line[end - 1];
        for (let p = end - 2; p >= start; p -= 1) hh[p] = pick(hh[p + 1], line[p]);
      }
      for (let p = 0; p < len; p += 1) {
        const lo = p;
        const hi = p + 2 * r;
        const v = pick(hh[lo], g[Math.min(n - 1, hi)]);
        o[base + p * stride + c] = Number.isFinite(v) ? v : 0;
      }
    }
  }
  return out;
}

/** Dilate (size > 0, max filter) or erode (size < 0, min filter), square kernel. */
export function dilate(img: FImg, size: number, channels: boolean[] = [true, true, true, true]): FImg {
  const r = Math.round(Math.abs(size));
  if (r === 0) return cloneImg(img);
  const max = size > 0;
  return minMaxPass(minMaxPass(img, r, true, max, channels), r, false, max, channels);
}

/** 3×3 (or larger, odd) convolution with edge clamping. */
export function convolve(img: FImg, kernel: number[], ksize: number, normalize: boolean, channels: boolean[] = [true, true, true, true]): FImg {
  const { w, h, d } = img;
  const out = cloneImg(img);
  const o = out.d;
  let sum = 0;
  for (const k of kernel) sum += k;
  const norm = normalize && Math.abs(sum) > 1e-9 ? 1 / sum : 1;
  const half = (ksize - 1) / 2;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        if (!channels[c]) continue;
        let acc = 0;
        for (let ky = 0; ky < ksize; ky += 1) {
          const yy = Math.min(h - 1, Math.max(0, y + ky - half));
          for (let kx = 0; kx < ksize; kx += 1) {
            const xx = Math.min(w - 1, Math.max(0, x + kx - half));
            acc += d[(yy * w + xx) * 4 + c] * kernel[ky * ksize + kx];
          }
        }
        o[i + c] = acc * norm;
      }
    }
  }
  return out;
}

/** Deterministic hash noise in 0..1 (integer lattice). */
export function hash3(x: number, y: number, z: number): number {
  let n = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967295;
}

const fade = (t: number) => t * t * (3 - 2 * t);

/** Smooth value noise in 0..1. */
export function valueNoise(x: number, y: number, z: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const tx = fade(x - x0);
  const ty = fade(y - y0);
  const tz = fade(z - z0);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(x0 + dx, y0 + dy, z0 + dz);
  const a0 = lerp(lerp(c(0, 0, 0), c(1, 0, 0), tx), lerp(c(0, 1, 0), c(1, 1, 0), tx), ty);
  const a1 = lerp(lerp(c(0, 0, 1), c(1, 0, 1), tx), lerp(c(0, 1, 1), c(1, 1, 1), tx), ty);
  return lerp(a0, a1, tz);
}

/** Pixel statistics (exercise checks, readouts). */
export function pixelAt(img: FImg, x: number, y: number): [number, number, number, number] {
  const xx = Math.min(img.w - 1, Math.max(0, Math.floor(x)));
  const yy = Math.min(img.h - 1, Math.max(0, Math.floor(y)));
  const i = (yy * img.w + xx) * 4;
  return [img.d[i], img.d[i + 1], img.d[i + 2], img.d[i + 3]];
}
