/**
 * CPU reference of Film Emulation v3 (same maths as shader.ts). Used by the
 * tests, the still renderer (scripts/film-emulation-stills.mts) and as the
 * GPU parity reference on the FX lab page.
 *
 * Images are RGBA float32, row 0 = bottom (OFX convention).
 */
import { FILM_MID_GREY, hashU, toneStops, type PreparedFilm } from './model.ts';
import { filmCoordinate, sampleFilmLut } from './spectral/lut.ts';

export type FloatImage = { width: number; height: number; data: Float32Array };

type Px = [number, number, number, number];
type Rgb = [number, number, number];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v: number) => clamp(v, 0, 1);
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / Math.max(0.0001, e1 - e0));
  return t * t * (3 - 2 * t);
};
const safePow = (v: number, e: number) => Math.pow(Math.max(0, v), e);
const safeLog2 = (v: number) => Math.log2(Math.max(0.000001, v));
const luma = (p: ArrayLike<number>) => 0.2627 * p[0] + 0.678 * p[1] + 0.0593 * p[2];

/** Bilinear, transparent black outside the frame (gate weave sees black beyond the edge, like the OFX sampler). */
export function makeSampler(image: FloatImage) {
  const { width, height, data } = image;
  return (x: number, y: number): Px => {
    if (x < 0 || x > width - 1 || y < 0 || y > height - 1) return [0, 0, 0, 0];
    const x0 = Math.trunc(x);
    const y0 = Math.trunc(y);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const tx = x - x0;
    const ty = y - y0;
    const i00 = (y0 * width + x0) * 4;
    const i10 = (y0 * width + x1) * 4;
    const i01 = (y1 * width + x0) * 4;
    const i11 = (y1 * width + x1) * 4;
    const u = 1 - tx;
    const v = 1 - ty;
    const out: Px = [0, 0, 0, 0];
    for (let c = 0; c < 4; c += 1) {
      out[c] = (data[i00 + c] * u + data[i10 + c] * tx) * v + (data[i01 + c] * u + data[i11 + c] * tx) * ty;
    }
    return out;
  };
}

export function decodeTransfer(value: number, space: number): number {
  const v = clamp(value, 0, 64);
  switch (space) {
    case 2: return v;
    case 3: return Math.min(64, Math.pow(2, (v - 0.410557) * 7.5) * 0.18);
    case 4: return Math.min(64, Math.pow(2, (v - 0.391) * 6.65) * 0.18);
    case 5: return Math.min(64, Math.pow(2, (v - 0.278) * 7.85) * 0.18);
    case 6: return Math.min(64, Math.pow(2, (v - 0.405) * 7.05) * 0.18);
    case 7: return Math.min(64, Math.pow(2, (v - 0.38) * 6.45) * 0.18);
    default: return safePow(v, 2.4);
  }
}

export function encodeTransfer(value: number, space: number): number {
  const v = Math.max(0, value);
  let o: number;
  switch (space) {
    case 2: o = v; break;
    case 3: o = safeLog2(v / 0.18) / 7.5 + 0.410557; break;
    case 4: o = safeLog2(v / 0.18) / 6.65 + 0.391; break;
    case 5: o = safeLog2(v / 0.18) / 7.85 + 0.278; break;
    case 6: o = safeLog2(v / 0.18) / 7.05 + 0.405; break;
    case 7: o = safeLog2(v / 0.18) / 6.45 + 0.38; break;
    default: o = safePow(v, 1 / 2.4);
  }
  return clamp(o, 0, space === 2 ? 64 : 1);
}

/**
 * Skin likelihood of a linear scene colour: an orange hue band (between red
 * and yellow) of moderate saturation, judged on perceptual-ish (square root)
 * values so it also holds under warm practical light.
 */
export function skinMask(p: ArrayLike<number>): number {
  const r = Math.sqrt(Math.max(0, p[0]));
  const g = Math.sqrt(Math.max(0, p[1]));
  const b = Math.sqrt(Math.max(0, p[2]));
  const warm = r - g;
  const yellow = g - b;
  if (warm <= 0 || yellow <= 0) return 0;
  const hue = yellow / (warm + yellow);
  const sat = (r - b) / Math.max(r, 0.0001);
  const hueZone = smoothstep(0.16, 0.26, hue) * (1 - smoothstep(0.42, 0.52, hue));
  const satZone = smoothstep(0.1, 0.2, sat) * (1 - smoothstep(0.6, 0.74, sat));
  const y = luma(p);
  const brightness = smoothstep(0.02, 0.09, y) * (1 - smoothstep(1.25, 2.2, y));
  return clamp01(hueZone * satZone * brightness);
}

// ---------------------------------------------------------------------------
// Grain: three octaves of quintic value noise per field (0 = mono, 1..3 = dye layers).

function valueNoise(x: number, y: number, cell: number, ox: number, oy: number, seed: number): number {
  const qx = x / cell + ox;
  const qy = y / cell + oy;
  const ix = Math.floor(qx);
  const iy = Math.floor(qy);
  const fx = qx - ix;
  const fy = qy - iy;
  const wx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const wy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hashU(ix, iy, seed);
  const b = hashU(ix + 1, iy, seed);
  const c = hashU(ix, iy + 1, seed);
  const d = hashU(ix + 1, iy + 1, seed);
  return ((a + (b - a) * wx) * (1 - wy) + (c + (d - c) * wx) * wy) * 2 - 1;
}

const OCTAVE_SCALE = [1, 2.2, 4.7];

/** Unit-variance grain field at a pixel. */
export function grainField(x: number, y: number, field: number, state: PreparedFilm): number {
  let n = 0;
  for (let o = 0; o < 3; o += 1) {
    const k = (field * 3 + o) * 2;
    const seed = (state.grainSeed + field * 104729 + o * 7919) | 0;
    n += state.grainWeights[o] * valueNoise(x, y, state.grainCell * OCTAVE_SCALE[o], state.grainOffsets[k], state.grainOffsets[k + 1], seed);
  }
  n *= state.grainNorm;
  // Clumping: a slightly skewed distribution reads as grains rather than gaussian noise.
  return n + state.grainClump * 0.5 * (n * n - 1);
}

/** Per layer grain in stops of negative density (before tone weighting). */
export function grainLayers(x: number, y: number, state: PreparedFilm): Rgb {
  const mono = grainField(x, y, 0, state);
  const ch = state.grainChroma;
  if (ch <= 0.0001) return [mono, mono, mono];
  const norm = 1 / Math.hypot(1 - ch, ch);
  const out: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) out[c] = (mono * (1 - ch) + grainField(x, y, c + 1, state) * ch * state.grainLayer[c]) * norm;
  return out;
}

export function grainToneWeight(lumaStops: number, state: PreparedFilm): number {
  const shadow = 1 - smoothstep(-5.5, -1.5, lumaStops);
  const high = smoothstep(0.7, 2.4, lumaStops);
  const mid = clamp01(1 - shadow - high);
  return state.grainTone[0] * shadow + state.grainTone[1] * mid + state.grainTone[2] * high;
}

// ---------------------------------------------------------------------------
// Halation / bloom buffers.

/** Highlight energy of one source pixel (linear, after exposure). */
export function highlightEnergy(scene: ArrayLike<number>, state: PreparedFilm): Rgb {
  const knee = smoothstep(state.threshold, state.threshold + state.thresholdRange, luma(scene));
  return [scene[0] * knee, scene[1] * knee, scene[2] * knee];
}

const BLUR_TAPS = 8;

/** One axis of the separable gaussian (17 taps, bilinear, clamped) on an RGB float buffer. */
function blurAxis(src: Float32Array, width: number, height: number, sigma: number, horizontal: boolean): Float32Array {
  const out = new Float32Array(src.length);
  const step = Math.max(1, (sigma * 3) / BLUR_TAPS);
  const weights: number[] = [];
  let total = 0;
  for (let i = -BLUR_TAPS; i <= BLUR_TAPS; i += 1) {
    const d = (i * step) / Math.max(0.5, sigma);
    const w = Math.exp(-0.5 * d * d);
    weights.push(w);
    total += w;
  }
  const limit = (horizontal ? width : height) - 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = -BLUR_TAPS; i <= BLUR_TAPS; i += 1) {
        const p = clamp((horizontal ? x : y) + i * step, 0, limit);
        const p0 = Math.floor(p);
        const p1 = Math.min(limit, p0 + 1);
        const t = p - p0;
        const i0 = (horizontal ? y * width + p0 : p0 * width + x) * 3;
        const i1 = (horizontal ? y * width + p1 : p1 * width + x) * 3;
        const w = weights[i + BLUR_TAPS];
        r += (src[i0] * (1 - t) + src[i1] * t) * w;
        g += (src[i0 + 1] * (1 - t) + src[i1 + 1] * t) * w;
        b += (src[i0 + 2] * (1 - t) + src[i1 + 2] * t) * w;
      }
      const o = (y * width + x) * 3;
      out[o] = r / total;
      out[o + 1] = g / total;
      out[o + 2] = b / total;
    }
  }
  return out;
}

export type FilmOptics = { core: Float32Array; wide: Float32Array } | null;

export function buildOptics(image: FloatImage, state: PreparedFilm): FilmOptics {
  if (!state.opticsOn) return null;
  const { width, height, data } = image;
  const space = state.controls.inputSpace;
  const bright = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    const scene = [0, 1, 2].map((c) => decodeTransfer(data[i * 4 + c], space) * state.exposureGain);
    bright.set(highlightEnergy(scene, state), i * 3);
  }
  const core = blurAxis(blurAxis(bright, width, height, state.sigmaCore, true), width, height, state.sigmaCore, false);
  const wide = blurAxis(blurAxis(core, width, height, state.sigmaWide, true), width, height, state.sigmaWide, false);
  return { core, wide };
}

const RED_LAYER = [0.62, 0.33, 0.05];
const redLayer = (p: ArrayLike<number>) => RED_LAYER[0] * p[0] + RED_LAYER[1] * p[1] + RED_LAYER[2] * p[2];

/** Light scattered back into the emulsion (halation, red-orange) plus diffusion bloom, in linear scene units. */
export function opticalSpill(scene: ArrayLike<number>, core: ArrayLike<number>, wide: ArrayLike<number>, state: PreparedFilm): Rgb {
  const own = highlightEnergy(scene, state);
  const ownRed = redLayer(own);
  const halo = state.haloCore * Math.max(0, redLayer(core) - ownRed) + state.haloWide * Math.max(0, redLayer(wide) - ownRed);
  const out: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) out[c] = state.haloTint[c] * halo + state.bloomAmount * Math.max(0, wide[c] - 0.6 * own[c]);
  return out;
}

// ---------------------------------------------------------------------------
// The look.

const MEAN_WEIGHTS = [0.3, 0.55, 0.15];

/** Negative + print colour and tone for one pixel: linear scene in, linear print out. `grain` is in stops per layer. */
export function filmColor(scene: ArrayLike<number>, grain: ArrayLike<number>, skin: number, state: PreparedFilm): Rgb {
  const u: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) u[c] = Math.log2(Math.max(scene[c], 1e-6) / FILM_MID_GREY);
  const lumaStops = Math.log2(Math.max(luma(scene), 1e-6) / FILM_MID_GREY);
  const tone = grainToneWeight(lumaStops, state);

  if (!state.colorStage) {
    return [0, 1, 2].map((c) => FILM_MID_GREY * Math.pow(2, u[c] + grain[c] * tone)) as Rgb;
  }

  if (state.lut) return finishColor(filmLutColor(u, lumaStops, grain, tone, state), skin, state);

  // Dye crosstalk / inter-layer effects: scale the layer differences around the
  // (neutral preserving) mean. Already saturated colours get less, highlights
  // get some back so the shoulder does not wash neon out.
  const mean = MEAN_WEIGHTS[0] * u[0] + MEAN_WEIGHTS[1] * u[1] + MEAN_WEIGHTS[2] * u[2];
  const hi = Math.max(u[0], u[1], u[2]);
  const spread = Math.min(8, hi - Math.min(u[0], u[1], u[2]));
  const k = (state.separation * (1 - skin * 0.6)) / (1 + 0.35 * spread) + state.highlightChroma * smoothstep(0.5, 2.4, hi) - state.skinComp * skin;
  for (let c = 0; c < 3; c += 1) u[c] += k * clamp(u[c] - mean, -4, 4);
  // Dyes only subtract: extra saturation deepens the weaker layers, it never lifts the peak.
  const lift = Math.max(0, Math.max(u[0], u[1], u[2]) - hi);
  for (let c = 0; c < 3; c += 1) u[c] -= lift;

  // Inter-image character: warm tones deepen (green layer held back by red),
  // greens stay clean, blues lean slightly to cyan.
  const il = state.interlayer * (1 - skin * 0.5);
  const dRG = clamp(u[0] - u[1], -4, 4);
  const dBR = clamp(u[2] - u[0], -4, 4);
  u[1] -= il * 0.05 * Math.max(0, dRG);
  u[0] -= il * 0.04 * Math.max(0, -dRG);
  u[1] += il * 0.03 * Math.max(0, dBR);

  // Subtractive colour density: saturated colours print denser.
  const dense = state.subtractive * (1 - Math.exp(-spread * 0.45)) * (1 - skin * 0.6);
  const shift = state.midShift * Math.exp(-lumaStops * lumaStops * 0.08) - dense;

  const out: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    const stops = u[c] + shift + grain[c] * tone + state.lights[c];
    out[c] = FILM_MID_GREY * Math.pow(2, toneStops(stops, c, state));
  }

  return finishColor(out, skin, state);
}

/**
 * Data based core: printer lights, developer shift and grain act on the
 * exposure (stops), then the baked negative + print LUT gives the picture.
 */
function filmLutColor(u: Rgb, lumaStops: number, grain: ArrayLike<number>, tone: number, state: PreparedFilm): Rgb {
  const lut = state.lut!;
  const shift = state.midShift * Math.exp(-lumaStops * lumaStops * 0.08);
  const coordinate: Rgb = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) coordinate[c] = filmCoordinate(lut, u[c] + shift + grain[c] * tone + state.lights[c], lut.tone);
  return sampleFilmLut(lut, coordinate);
}

/** Saturation, vibrance, retained silver, monochrome and the expand controls: the same for both cores. */
function finishColor(out: Rgb, skin: number, state: PreparedFilm): Rgb {
  const y = luma(out);
  const top = Math.max(out[0], out[1], out[2]);
  const level = (top - Math.min(out[0], out[1], out[2])) / Math.max(top, 0.0001);
  const sat = state.saturation * (1 + state.vibrance * (1 - level) * (1 - skin * 0.5));
  for (let c = 0; c < 3; c += 1) out[c] = y + (out[c] - y) * sat;

  if (state.silver > 0.0001) {
    const y2 = luma(out);
    const punch = Math.pow(Math.max(y2, 0.0001) / FILM_MID_GREY, state.silver * 0.18);
    for (let c = 0; c < 3; c += 1) out[c] = (out[c] + (y2 - out[c]) * state.silver * 0.5) * punch;
  }
  if (state.monochrome > 0.0001) {
    const y3 = 0.3 * out[0] + 0.59 * out[1] + 0.11 * out[2];
    for (let c = 0; c < 3; c += 1) out[c] += (y3 - out[c]) * state.monochrome;
  }
  for (let c = 0; c < 3; c += 1) out[c] = Math.max(0, (out[c] - state.expandBlack) * state.expandScale);
  return out;
}

export function filmEmulationPixel(sample: (x: number, y: number) => Px, optics: FilmOptics, width: number, x: number, y: number, state: PreparedFilm): Px {
  const c = state.controls;
  const space = c.inputSpace;
  const dry = sample(x, y);
  const src = sample(x + state.weaveX, y + state.weaveY);
  const scene: Rgb = [0, 0, 0];
  for (let k = 0; k < 3; k += 1) scene[k] = decodeTransfer(src[k], space) * state.exposureGain;
  const skin = skinMask(scene) * clamp01(c.skinProtect);

  let spill: Rgb = [0, 0, 0];
  if (optics) {
    const i = (y * width + x) * 3;
    spill = opticalSpill(scene, optics.core.subarray(i, i + 3), optics.wide.subarray(i, i + 3), state);
  }
  const exposed: Rgb = [scene[0] + spill[0], scene[1] + spill[1], scene[2] + spill[2]];

  const grainOn = state.textureStage && state.grainAmp > 0.0001;
  const layers: Rgb = grainOn ? grainLayers(x, y, state) : [0, 0, 0];
  const grain: Rgb = [layers[0] * state.grainAmp, layers[1] * state.grainAmp, layers[2] * state.grainAmp];
  const worked = filmColor(exposed, grain, skin, state);

  if (state.textureStage) {
    // Whole-pixel cells so CPU and GPU agree on every cell border.
    const cell = (size: number) => Math.max(1, Math.round((size * state.height) / 1080));
    const dust = clamp01(c.dust);
    if (dust > 0.0001) {
      const speck = hashU(Math.floor(x / cell(2.5)), Math.floor(y / cell(2.5)), state.grainSeed + 11);
      const blot = hashU(Math.floor(x / cell(5)), Math.floor(y / cell(5)), state.grainSeed + 23);
      const white = smoothstep(1 - 0.0015 * dust, 1, speck) * 0.5 * dust;
      const dark = smoothstep(1 - 0.002 * dust, 1, blot) * 0.35 * dust;
      for (let k = 0; k < 3; k += 1) worked[k] = worked[k] * (1 - dark) + white;
    }
    const scratches = clamp01(c.scratches);
    if (scratches > 0.0001) {
      const column = hashU(Math.floor(x / cell(1.5)), Math.floor(state.frameIndex / 3), 301);
      const broken = hashU(Math.floor(y / cell(14)), state.frameIndex, 307);
      const line = smoothstep(1 - 0.004 * scratches, 1, column) * smoothstep(0.18, 0.92, broken) * scratches * 0.12;
      worked[0] += line;
      worked[1] += line * 0.92;
      worked[2] += line * 0.76;
    }
  }

  if (c.viewMode === 1) {
    const gv = clamp01(0.5 + layers[1] * 0.2);
    return [gv, gv, gv, dry[3]];
  }
  if (c.viewMode === 2) {
    return [clamp01(spill[0] * 4), clamp01(spill[1] * 4), clamp01(spill[2] * 4), dry[3]];
  }
  if (c.viewMode === 3) {
    const dy = clamp01((0.5 * luma(worked)) / Math.max(0.0001, luma(scene)));
    return [dy, dy, dy, dry[3]];
  }
  if (c.viewMode === 4) return [0, 0, 1, dry[3]];

  const mixAmount = clamp01(c.outputMix);
  const out: Px = [0, 0, 0, dry[3]];
  for (let k = 0; k < 3; k += 1) out[k] = dry[k] + (encodeTransfer(Math.min(worked[k], 64), space) - dry[k]) * mixAmount;
  return out;
}

/**
 * A 7×7 grid of the source that is near-black and mostly opaque is treated
 * as an empty adjustment layer and rendered transparent (like the OFX glue).
 */
export function looksLikeBlankAdjustment(image: FloatImage): boolean {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) return false;
  let maxRgb = 0;
  let alphaSum = 0;
  for (let gy = 0; gy < 7; gy += 1) {
    const y = Math.trunc(((height - 1) * gy) / 6);
    for (let gx = 0; gx < 7; gx += 1) {
      const x = Math.trunc(((width - 1) * gx) / 6);
      const i = (y * width + x) * 4;
      maxRgb = Math.max(maxRgb, data[i], data[i + 1], data[i + 2]);
      alphaSum += data[i + 3];
    }
  }
  return alphaSum / 49 > 0.75 && maxRgb < 0.015;
}

export function renderFilmEmulationCpu(image: FloatImage, state: PreparedFilm): FloatImage {
  const out = new Float32Array(image.width * image.height * 4);
  if (state.controls.adjustmentLayerGuard && looksLikeBlankAdjustment(image)) {
    return { width: image.width, height: image.height, data: out };
  }
  const sample = makeSampler(image);
  const optics = buildOptics(image, state);
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      out.set(filmEmulationPixel(sample, optics, image.width, x, y, state), (y * image.width + x) * 4);
    }
  }
  return { width: image.width, height: image.height, data: out };
}
