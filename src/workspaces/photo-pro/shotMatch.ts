/**
 * Shot-Matcher: grade the active document towards a reference frame (another
 * shot) with three ordinary, editable adjustment layers. Runs locally on
 * small downscaled copies of both images, no AI and no credits.
 *
 *  1. Gradationskurven – luminance histogram matching at robust quantiles
 *     (black point, shadows, mid grey, highlights, white point).
 *  2. Farbbalance – the mean colour cast (channel − luma) per tonal range
 *     (Tiefen / Mitten / Lichter), fitted iteratively through the same
 *     maths the compositor uses, with "Luminanz erhalten" on.
 *  3. Farbton/Sättigung – mean HSL saturation (mid tones weighted most).
 *
 * Each stage is measured on the target *after* the previous stages, so the
 * layers work together in the order they are stacked (curves at the bottom).
 */
import { applyAdjustment, luma, rgbToHsl, toneWeights } from './adjustments.ts';
import type { ColorBalance, Curves, HueSaturation, Rgb3 } from './adjustments.ts';

export type Pixels = { data: Uint8ClampedArray; width: number; height: number };

export type ToneStats = {
  /** Luma quantiles (0…255) at SHOT_MATCH_QUANTILES. */
  quantiles: number[];
  meanLuma: number;
  /** Mean (R−L, G−L, B−L) per tonal range: shadows, midtones, highlights. */
  cast: [Rgb3, Rgb3, Rgb3];
  /** Weighted mean HSL saturation 0…1. */
  saturation: number;
};

export type ShotMatchResult = {
  curves: Curves;
  colorBalance: ColorBalance;
  hueSaturation: HueSaturation;
  strength: number;
  stats: { target: ToneStats; reference: ToneStats; matched: ToneStats };
};

export const SHOT_MATCH_PREFIX = 'Shot-Match';
/** Live command behind the MCP tool photo_shot_match (registered by ShotMatchPanel). */
export const SHOT_MATCH_LIVE = 'photo.shot.match';
const WHITE_FLOOR = 235;
export const SHOT_MATCH_QUANTILES = [0.005, 0.03, 0.12, 0.3, 0.5, 0.7, 0.88, 0.97, 0.995];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const round1 = (v: number) => Math.round(v * 10) / 10;
/** Math.round without −0 (values end up in the UI and in JSON). */
const rnd = (v: number) => Math.round(v) || 0;

/**
 * Rows/columns at the edges that are (almost) pure black – letterbox bars –
 * are left out, they would pull the black point of either image.
 */
export function contentBounds(px: Pixels) {
  const { data, width, height } = px;
  const rowDark = (y: number) => {
    let sum = 0; let max = 0;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const l = luma(data[i], data[i + 1], data[i + 2]);
      sum += l; if (l > max) max = l;
    }
    return sum / width < 4 && max < 16;
  };
  const colDark = (x: number, y0: number, y1: number) => {
    let sum = 0; let max = 0;
    for (let y = y0; y < y1; y += 1) {
      const i = (y * width + x) * 4;
      const l = luma(data[i], data[i + 1], data[i + 2]);
      sum += l; if (l > max) max = l;
    }
    return sum / Math.max(1, y1 - y0) < 4 && max < 16;
  };
  let top = 0; let bottom = height;
  while (top < height * 0.3 && rowDark(top)) top += 1;
  while (bottom > height * 0.7 && rowDark(bottom - 1)) bottom -= 1;
  let left = 0; let right = width;
  while (left < width * 0.3 && colDark(left, top, bottom)) left += 1;
  while (right > width * 0.7 && colDark(right - 1, top, bottom)) right -= 1;
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

/** Opaque pixels inside the content bounds, as a packed RGB array. */
export function samplePixels(px: Pixels, trimBars = true): Uint8ClampedArray {
  const b = trimBars ? contentBounds(px) : { x: 0, y: 0, width: px.width, height: px.height };
  const out = new Uint8ClampedArray(b.width * b.height * 4);
  let n = 0;
  for (let y = b.y; y < b.y + b.height; y += 1) {
    for (let x = b.x; x < b.x + b.width; x += 1) {
      const i = (y * px.width + x) * 4;
      if (px.data[i + 3] < 128) continue;
      out[n] = px.data[i]; out[n + 1] = px.data[i + 1]; out[n + 2] = px.data[i + 2]; out[n + 3] = 255;
      n += 4;
    }
  }
  return out.subarray(0, n);
}

function lumaHistogram(rgba: Uint8ClampedArray) {
  const hist = new Float64Array(256);
  for (let i = 0; i < rgba.length; i += 4) hist[Math.round(luma(rgba[i], rgba[i + 1], rgba[i + 2]))] += 1;
  return hist;
}

/** Quantile with linear interpolation inside the bin (0…255, fractional). */
function quantile(hist: Float64Array, total: number, p: number) {
  const target = p * total;
  let acc = 0;
  for (let v = 0; v < 256; v += 1) {
    const next = acc + hist[v];
    if (next >= target && hist[v] > 0) return clamp(v - 0.5 + (target - acc) / hist[v], 0, 255);
    acc = next;
  }
  return 255;
}

export function measure(rgba: Uint8ClampedArray): ToneStats {
  const n = rgba.length / 4;
  const hist = lumaHistogram(rgba);
  const quantiles = SHOT_MATCH_QUANTILES.map((p) => round1(quantile(hist, n, p)));
  const castSum: [Rgb3, Rgb3, Rgb3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const wSum = [0, 0, 0];
  let lumaSum = 0; let satSum = 0; let satW = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i]; const g = rgba[i + 1]; const b = rgba[i + 2];
    const l = luma(r, g, b);
    lumaSum += l;
    const w = toneWeights(l);
    for (let k = 0; k < 3; k += 1) {
      if (w[k] <= 0) continue;
      wSum[k] += w[k];
      castSum[k][0] += w[k] * (r - l); castSum[k][1] += w[k] * (g - l); castSum[k][2] += w[k] * (b - l);
    }
    const [, s, hl] = rgbToHsl(r, g, b);
    const sw = Math.min(hl, 1 - hl) * 2; // mid tones count, near-black / near-white noise does not
    satSum += s * sw; satW += sw;
  }
  const cast = castSum.map((c, k) => c.map((v) => (wSum[k] > 0 ? round1(v / wSum[k]) : 0))) as [Rgb3, Rgb3, Rgb3];
  return { quantiles, meanLuma: round1(n ? lumaSum / n : 0), cast, saturation: Math.round((satW > 0 ? satSum / satW : 0) * 1000) / 1000 };
}

/** Control points mapping the target's luma quantiles onto the reference's. */
export function matchCurvePoints(target: ToneStats, reference: ToneStats): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const t = target.quantiles; const r = reference.quantiles;
  const last = t.length - 1;
  // Ends: keep the slope of the outermost segment, so the clip below the
  // black point / above the white point follows the reference.
  pts.push([0, clamp(r[0] - t[0], 0, 255)]);
  for (let i = 0; i <= last; i += 1) pts.push([t[i], r[i]]);
  // Pure white never drops below ~92 %: practicals and speculars (neon,
  // lamps) stay bright even when the reference's highlights sit lower.
  pts.push([255, clamp(r[last] + (255 - t[last]), WHITE_FLOOR, 255)]);
  // Strictly increasing x (merge near-duplicates), non-decreasing y, sane slopes.
  const out: Array<[number, number]> = [];
  for (const [x, y] of pts) {
    const prev = out[out.length - 1];
    if (prev && x - prev[0] < 4) { if (x === 255) out[out.length - 1] = [255, Math.max(prev[1], y)]; continue; }
    out.push([x, y]);
  }
  for (let i = 1; i < out.length; i += 1) {
    const [x0, y0] = out[i - 1];
    const dx = out[i][0] - x0;
    out[i][1] = clamp(out[i][1], y0 + dx * 0.15, y0 + dx * 4);
  }
  return out.map(([x, y]) => [Math.round(x), Math.round(clamp(y, 0, 255))]);
}

const scaleCurve = (points: Array<[number, number]>, strength: number): Array<[number, number]> =>
  points.map(([x, y]) => [x, rnd(x + (y - x) * strength)]);

const applied = (rgba: Uint8ClampedArray, ...adjustments: Parameters<typeof applyAdjustment>[1][]) => {
  const copy = new Uint8ClampedArray(rgba);
  for (const adj of adjustments) applyAdjustment(copy, adj);
  return copy;
};

/** Fit Colour Balance (shadows/midtones/highlights) so the casts match. */
export function fitColorBalance(rgba: Uint8ClampedArray, reference: ToneStats, iterations = 6, start?: ColorBalance, after?: HueSaturation): ColorBalance {
  const cb: ColorBalance = start
    ? { ...start, shadows: [...start.shadows] as Rgb3, midtones: [...start.midtones] as Rgb3, highlights: [...start.highlights] as Rgb3 }
    : { type: 'colorBalance', shadows: [0, 0, 0], midtones: [0, 0, 0], highlights: [0, 0, 0], preserveLuminosity: true };
  const ranges = ['shadows', 'midtones', 'highlights'] as const;
  // Rough cast change per slider unit: 0.8 levels × the mean tone weight of
  // the range, × ~0.7 because "Luminanz erhalten" takes part of it back.
  // Only the step size depends on it; the loop measures the real result.
  const gain = [0.8 * 0.35, 0.8 * 0.5, 0.8 * 0.35].map((g) => g * 0.7);
  for (let it = 0; it < iterations; it += 1) {
    const now = measure(after ? applied(rgba, cb, after) : applied(rgba, cb));
    let moved = 0;
    ranges.forEach((range, k) => {
      const next = cb[range].slice() as Rgb3;
      for (let c = 0; c < 3; c += 1) {
        const step = (reference.cast[k][c] - now.cast[k][c]) / gain[k];
        next[c] = clamp(next[c] + step * 0.8, -100, 100);
        moved = Math.max(moved, Math.abs(step));
      }
      cb[range] = next;
    });
    if (moved < 0.5) break;
  }
  for (const range of ranges) cb[range] = cb[range].map(rnd) as Rgb3;
  return cb;
}

/** hueSaturation.saturation (−100…100) that scales mean saturation by `ratio`. */
export function saturationForRatio(ratio: number) {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  const v = ratio >= 1 ? (ratio - 1) / 1.5 : ratio - 1;
  return rnd(clamp(v, -1, 1) * 100);
}

/**
 * Compute the three adjustment layers that grade `target` like `reference`.
 * Both are RGBA pixel buffers (any size; ~256–512 px on the long side is plenty).
 * strength 0…1 blends every value towards "no change".
 */
export function computeShotMatch(target: Pixels, reference: Pixels, strength = 1, opts: { trimBars?: boolean } = {}): ShotMatchResult {
  const s = clamp(Number.isFinite(strength) ? strength : 1, 0, 1);
  const trim = opts.trimBars !== false;
  const tgt = samplePixels(target, trim);
  const ref = samplePixels(reference, trim);
  if (tgt.length < 64 || ref.length < 64) throw new Error('Bild zu klein oder ganz transparent.');
  const targetStats = measure(tgt);
  const referenceStats = measure(ref);

  const fullCurve: Curves = { type: 'curves', points: matchCurvePoints(targetStats, referenceStats) };
  const curves: Curves = { type: 'curves', points: scaleCurve(fullCurve.points, s) };

  const afterCurves = applied(tgt, fullCurve);
  // Balance and saturation interact (saturation scales the cast): fit the
  // balance, then the saturation, then refine the balance with it in place.
  let fullBalance = fitColorBalance(afterCurves, referenceStats);
  let fullSat = 0;
  for (let round = 0; round < 2; round += 1) {
    const afterBalance = measure(applied(afterCurves, fullBalance));
    fullSat = saturationForRatio(referenceStats.saturation / Math.max(0.001, afterBalance.saturation));
    fullBalance = fitColorBalance(afterCurves, referenceStats, 4, fullBalance, { type: 'hueSaturation', hue: 0, saturation: fullSat, lightness: 0 });
  }
  const colorBalance: ColorBalance = {
    ...fullBalance,
    shadows: fullBalance.shadows.map((v) => rnd(v * s)) as Rgb3,
    midtones: fullBalance.midtones.map((v) => rnd(v * s)) as Rgb3,
    highlights: fullBalance.highlights.map((v) => rnd(v * s)) as Rgb3,
  };

  const hueSaturation: HueSaturation = { type: 'hueSaturation', hue: 0, saturation: rnd(fullSat * s), lightness: 0 };

  const matched = measure(applied(tgt, curves, colorBalance, hueSaturation));
  return { curves, colorBalance, hueSaturation, strength: s, stats: { target: targetStats, reference: referenceStats, matched } };
}

/** Layer names used for the result (re-running replaces layers with these names). */
export const SHOT_MATCH_LAYER_NAMES = {
  curves: `${SHOT_MATCH_PREFIX}: Kurve`,
  colorBalance: `${SHOT_MATCH_PREFIX}: Farbbalance`,
  hueSaturation: `${SHOT_MATCH_PREFIX}: Sättigung`,
} as const;

export const isShotMatchLayerName = (name: string) => name.startsWith(`${SHOT_MATCH_PREFIX}:`);
