/**
 * Buckswood Post Plugins Film Emulation v3 — parameter model.
 *
 * v3 keeps the 61 parameter ids of the OFX descriptor (so projects and the
 * OFX plugin map 1:1) but replaces the v2.1 look maths:
 *
 *  - Tone: one H&D style characteristic curve per dye layer, evaluated in
 *    stops around 18 % grey (log exposure -> log transmission). Mid grey is a
 *    fixed point, so the picture never gets darker as a whole; toe and
 *    shoulder are calibrated to a print black floor and a white target.
 *  - Colour: dye crosstalk / inter-layer effects as a neutral-preserving
 *    matrix on the layer densities, subtractive colour density, printer
 *    lights in stops, per-layer shoulder for print colour.
 *  - Grain: three octaves of smooth, per-layer noise added to the negative
 *    density (so the print curve shapes it), sized relative to frame height.
 *  - Halation / bloom: separable gaussian blurs of the highlight energy,
 *    re-exposed into the red (and a little green) layer before the curve.
 *
 * The curves above are parametric models. The two "(data)" stocks instead run
 * on a 3D LUT baked from a spectral simulation of the Kodak data sheets
 * (spectral/): negative, print and projection in one; the sliders then act as
 * fine adjustment around it (see FILM_DATA_STOCKS). The OFX plugin still
 * renders v2.1 and has neither.
 */

import { getFilmLut, type FilmLut } from './spectral/lut.ts';
import type { NegativeId } from './spectral/spectral.ts';

const F = Math.fround;

export const FILM_INPUT_SPACES = [
  'Rec.709 / Gamma 2.4',
  'AI Footage Rec.709',
  'Timeline / Scene Linear',
  'Sony S-Log3 / S-Gamut3.Cine',
  'ARRI LogC3',
  'ARRI LogC4',
  'Apple Log',
  'BMD Film Gen 5 / DWG',
] as const;

export const FILM_STOCKS = [
  'Neutral / Manual',
  '35mm Clean Negative',
  '500T Tungsten Inspired',
  '250D Daylight Inspired',
  'Soft Eterna Inspired',
  '16mm Documentary',
  'Bleach Bypass',
  'B/W Panchromatic',
  'AI Footage Deplastic Film',
  'AI Skin Recovery Negative',
  'AI Dream Grain',
  'AI Clean Commercial Film',
  'Large Format Clean',
  'Desert Epic Negative',
  'Green Cyber Print Negative',
  'Gritty Night 500T',
  'Vision3 50D 5203 on 2383 (data)',
  'Vision3 500T 5219 on 2383 (data)',
] as const;

/**
 * Stocks that run on the data based core: a 3D LUT baked from the spectral
 * simulation of the Kodak data sheets (spectral/), negative and 2383 print in
 * one. The parametric curves, colour model and print presets are bypassed.
 */
export const FILM_DATA_STOCKS: Record<number, NegativeId> = { 16: '5203', 17: '5219' };
/** Base Contrast above 1 adds the film's own contrast; at this value all of it. */
export const FILM_DATA_FULL_CONTRAST = 1.6;

export const FILM_PRINTS = [
  'No Print / Manual',
  '2383 Theater Print Inspired',
  '3513 Softer Print Inspired',
  'Clean Scan Print',
  'Warm Show Print',
  'Cool Silver Retention',
  'AI Soft Print',
  'Dense Theatrical',
  'B/W Silver Print',
] as const;

export const FILM_PROCESS_MODES = ['Full Process', 'Color Only', 'Texture Only'] as const;
export const FILM_GRAIN_PROFILES = ['Manual', '8mm 500', '16mm 500', '35mm 500', '35mm 250', '65mm 50'] as const;
export const FILM_HALATION_PROFILES = ['Manual', '8mm Emulsion', '16mm Emulsion', '35mm Emulsion', '65mm Subtle', 'No Remjet'] as const;
export const FILM_BLOOM_PROFILES = ['Manual', '8mm Diffusion', '16mm Diffusion', '35mm Diffusion', '65mm Clean'] as const;
export const FILM_GRAIN_MODES = ['Classic Negative Grain', 'Fine Scan Grain', 'Chunky 16mm Grain', 'Monochrome Tight Grain'] as const;
export const FILM_TEMPORAL_OFFSETS = ['1 Frame', '2 Frames', '3 Frames'] as const;
export const FILM_VIEW_MODES = [
  'Final Image',
  'Grain Matte',
  'Halation / Bloom Matte',
  'Density Map',
  'Temporal Reconstruction Map',
] as const;

/** Order matches the C++ `StockModel` struct. */
export const FILM_STOCK_FIELDS = [
  'contrast',
  'saturation',
  'density',
  'toe',
  'shoulder',
  'warmth',
  'greenBias',
  'blueBias',
  'subtractive',
  'halation',
  'grain',
  'silver',
  'monochrome',
  'pastel',
] as const;

/** Order matches the C++ `PrintModel` struct. */
export const FILM_PRINT_FIELDS = [
  'contrast',
  'saturation',
  'toe',
  'shoulder',
  'warmHighlights',
  'coolShadows',
  'blackDensity',
  'silver',
] as const;

export type FilmStockModel = Record<(typeof FILM_STOCK_FIELDS)[number], number>;
export type FilmPrintModel = Record<(typeof FILM_PRINT_FIELDS)[number], number>;

// v3 stock table — index = preset id. Fields: see FILM_STOCK_FIELDS.
// contrast/saturation are factors, density deepens blacks, toe/shoulder are
// softness (0..1), warmth/greenBias/blueBias are printer-light casts,
// halation/grain scale the texture stages.
const STOCK_TABLE: number[][] = [
  [1.0, 1.0, 0.0, 0.3, 0.3, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  [1.03, 1.04, 0.15, 0.35, 0.4, 0.01, 0.0, 0.0, 0.25, 0.15, 0.2, 0.0, 0.0, 0.0],
  [1.05, 1.03, 0.22, 0.45, 0.5, 0.012, 0.0, 0.0, 0.32, 0.3, 0.4, 0.0, 0.0, 0.0],
  [1.04, 1.03, 0.18, 0.35, 0.4, 0.008, 0.0, -0.004, 0.3, 0.18, 0.25, 0.0, 0.0, 0.0],
  [0.96, 1.0, 0.1, 0.55, 0.55, 0.004, 0.006, 0.0, 0.2, 0.12, 0.2, 0.0, 0.0, 0.15],
  [1.08, 1.02, 0.28, 0.5, 0.55, 0.014, 0.004, 0.0, 0.3, 0.26, 0.7, 0.03, 0.0, 0.0],
  [1.16, 0.72, 0.3, 0.3, 0.5, 0.0, 0.0, 0.0, 0.12, 0.1, 0.3, 0.7, 0.0, 0.0],
  [1.1, 0.0, 0.22, 0.4, 0.46, 0.0, 0.0, 0.0, 0.0, 0.08, 0.4, 0.3, 1.0, 0.0],
  [1.0, 1.03, 0.12, 0.4, 0.45, 0.006, 0.0, 0.0, 0.3, 0.14, 0.22, 0.0, 0.0, 0.04],
  [0.98, 1.0, 0.08, 0.45, 0.4, 0.01, -0.003, 0.0, 0.22, 0.1, 0.18, 0.0, 0.0, 0.08],
  [0.97, 1.02, 0.12, 0.6, 0.6, 0.014, 0.0, 0.004, 0.25, 0.3, 0.5, 0.0, 0.0, 0.14],
  [1.02, 1.04, 0.08, 0.3, 0.3, 0.004, 0.0, 0.0, 0.2, 0.06, 0.08, 0.0, 0.0, 0.03],
  [1.02, 1.03, 0.1, 0.3, 0.32, 0.004, 0.0, 0.0, 0.2, 0.06, 0.08, 0.0, 0.0, 0.0],
  [1.06, 1.0, 0.18, 0.4, 0.5, 0.03, -0.006, -0.012, 0.36, 0.2, 0.2, 0.0, 0.0, 0.04],
  [1.08, 0.95, 0.2, 0.4, 0.48, -0.012, 0.02, -0.008, 0.3, 0.1, 0.22, 0.15, 0.0, 0.0],
  [1.1, 1.0, 0.32, 0.5, 0.6, 0.012, 0.0, 0.004, 0.34, 0.36, 0.6, 0.12, 0.0, 0.0],
  // Data stocks: tone and colour come from the LUT, only the texture fields are used.
  [1.0, 1.0, 0.0, 0.3, 0.3, 0.0, 0.0, 0.0, 0.0, 0.06, 0.08, 0.0, 0.0, 0.0],
  [1.0, 1.0, 0.0, 0.3, 0.3, 0.0, 0.0, 0.0, 0.0, 0.3, 0.4, 0.0, 0.0, 0.0],
];

// v3 print table. Fields: see FILM_PRINT_FIELDS (contrast/saturation factors,
// toe/shoulder softness, warmHighlights/coolShadows per-layer skew,
// blackDensity = depth of the black floor, silver = retained silver).
const PRINT_TABLE: number[][] = [
  [1.0, 1.0, 0.3, 0.3, 0.0, 0.0, 0.0, 0.0],
  [1.16, 1.0, 0.45, 0.85, 0.65, 0.15, 0.6, 0.0],
  [1.08, 1.0, 0.5, 0.7, 0.3, 0.1, 0.4, 0.0],
  [1.02, 1.0, 0.3, 0.4, 0.1, 0.0, 0.2, 0.0],
  [1.1, 1.03, 0.45, 0.75, 0.9, 0.0, 0.45, 0.0],
  [1.16, 0.78, 0.4, 0.8, -0.1, 0.5, 0.7, 0.55],
  [1.04, 1.02, 0.5, 0.6, 0.25, 0.0, 0.3, 0.0],
  [1.2, 1.05, 0.4, 0.9, 0.4, 0.15, 0.9, 0.08],
  [1.14, 0.0, 0.45, 0.7, 0.0, 0.0, 0.6, 0.8],
];

export function stockForPreset(preset: number): FilmStockModel {
  const row = STOCK_TABLE[preset] ?? STOCK_TABLE[0];
  const model = {} as FilmStockModel;
  FILM_STOCK_FIELDS.forEach((field, index) => {
    model[field] = F(row[index]);
  });
  return model;
}

export function printForPreset(preset: number): FilmPrintModel {
  const row = PRINT_TABLE[preset] ?? PRINT_TABLE[0];
  const model = {} as FilmPrintModel;
  FILM_PRINT_FIELDS.forEach((field, index) => {
    model[field] = F(row[index]);
  });
  return model;
}

export type FilmControls = {
  inputSpace: number;
  stockPreset: number;
  printPreset: number;
  processMode: number;
  exposure: number;
  pushPull: number;
  density: number;
  contrast: number;
  developerContrast: number;
  developerGamma: number;
  colorSeparation: number;
  colorBoost: number;
  saturation: number;
  subtractiveColor: number;
  interlayer: number;
  neutralizeCurves: number;
  bleachBypass: number;
  filmCompression: number;
  compressionWhitePoint: number;
  compressionRange: number;
  compressionColorDensity: number;
  expandBlackPoint: number;
  expandWhitePoint: number;
  printerCyan: number;
  printerMagenta: number;
  printerYellow: number;
  temperature: number;
  tint: number;
  highlightRolloff: number;
  blackLift: number;
  halationProfile: number;
  halation: number;
  halationLocal: number;
  halationGlobal: number;
  halationRedShift: number;
  bloomProfile: number;
  bloom: number;
  bloomThreshold: number;
  bloomSpread: number;
  grainProfile: number;
  grain: number;
  grainSize: number;
  grainMode: number;
  grainShadows: number;
  grainMidtones: number;
  grainHighlights: number;
  grainChroma: number;
  filmResolution: number;
  gateWeave: number;
  dust: number;
  scratches: number;
  flicker: number;
  filmBreath: number;
  temporalReconstruction: number;
  temporalStability: number;
  temporalMotionGuard: number;
  temporalOffset: number;
  skinProtect: number;
  outputMix: number;
  viewMode: number;
  adjustmentLayerGuard: boolean;
};

/**
 * v3 defaults, in OFX descriptor order (61 params): the "IMAX 65mm - Natural" look for generated footage,
 * Vision3 50D on 2383 from the data core on the tonal scale of the picture, neutral greys, a touch of warmth, very fine grain.
 */
export const FILM_DEFAULT_CONTROLS: FilmControls = {
  inputSpace: 1,
  stockPreset: 16,
  printPreset: 6,
  processMode: 0,
  exposure: 0,
  pushPull: 0,
  density: 0.18,
  contrast: 1,
  developerContrast: 0,
  developerGamma: 0,
  colorSeparation: 0.3,
  colorBoost: 0,
  saturation: 1,
  subtractiveColor: 0.3,
  interlayer: 0.35,
  neutralizeCurves: 1,
  bleachBypass: 0,
  filmCompression: 0.5,
  compressionWhitePoint: 1,
  compressionRange: 0.55,
  compressionColorDensity: 0.48,
  expandBlackPoint: 0,
  expandWhitePoint: 0,
  printerCyan: 0,
  printerMagenta: 0,
  printerYellow: 0,
  temperature: 0.12,
  tint: 0,
  highlightRolloff: 0.5,
  blackLift: 0,
  halationProfile: 4,
  halation: 0.08,
  halationLocal: 0.7,
  halationGlobal: 0.25,
  halationRedShift: 0.72,
  bloomProfile: 4,
  bloom: 0.04,
  bloomThreshold: 0.78,
  bloomSpread: 0.42,
  grainProfile: 5,
  grain: 0.12,
  grainSize: 0.85,
  grainMode: 1,
  grainShadows: 0.8,
  grainMidtones: 1,
  grainHighlights: 0.45,
  grainChroma: 0.25,
  filmResolution: 1,
  gateWeave: 0,
  dust: 0,
  scratches: 0,
  flicker: 0,
  filmBreath: 0,
  temporalReconstruction: 0,
  temporalStability: 0.62,
  temporalMotionGuard: 0.82,
  temporalOffset: 0,
  skinProtect: 0.72,
  outputMix: 1,
  viewMode: 0,
  adjustmentLayerGuard: true,
};

/** Choice / int controls (passed to the core as `int`, everything else is `float`). */
const INT_CONTROLS = new Set([
  'inputSpace',
  'stockPreset',
  'printPreset',
  'processMode',
  'halationProfile',
  'bloomProfile',
  'grainProfile',
  'grainMode',
  'temporalOffset',
  'viewMode',
]);

const num = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'boolean' ? (value ? 1 : 0) : fallback;
const bool = (value: unknown, fallback: boolean) =>
  typeof value === 'boolean' ? value : typeof value === 'number' ? value !== 0 : fallback;

export function controlsFromParams(params: Record<string, unknown>): FilmControls {
  const out = {} as Record<string, number | boolean>;
  for (const [key, fallback] of Object.entries(FILM_DEFAULT_CONTROLS)) {
    if (typeof fallback === 'boolean') out[key] = bool(params[key], fallback);
    else if (INT_CONTROLS.has(key)) out[key] = Math.trunc(num(params[key], fallback));
    else out[key] = F(num(params[key], fallback));
  }
  return out as FilmControls;
}

// ---------------------------------------------------------------------------
// Shared maths (CPU reference, tests and — mirrored in GLSL — the shader).

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const clamp01 = (value: number) => clamp(value, 0, 1);
const mixN = (a: number, b: number, t: number) => a + (b - a) * t;

/** Mid grey: the fixed point of every curve. */
export const FILM_MID_GREY = 0.18;

/**
 * 32 bit integer hash -> [0, 1). Identical bit for bit in GLSL (uint maths),
 * so grain and dust agree between CPU and WebGL without any sin() tricks.
 */
export function hashU(x: number, y: number, seed: number): number {
  let v = Math.imul((x | 0) ^ Math.imul(seed | 0, 0xc2b2ae3d), 0x9e3779b1);
  v ^= v >>> 16;
  v = Math.imul((v + (y | 0)) | 0, 0x85ebca77);
  v ^= v >>> 13;
  v = Math.imul(v ^ (seed | 0), 0x2c1b3c6d);
  v ^= v >>> 15;
  v = Math.imul(v, 0x297a2d39);
  v ^= v >>> 16;
  return (v >>> 8) / 16777216;
}

/** Soft saturation t / (1 + t^p)^(1/p): slope 1 at 0, asymptote 1; larger p = longer straight part. */
export const softSat = (t: number, p: number) => t / Math.pow(1 + Math.pow(t, p), 1 / p);

/** Standard deviation of one octave of the quintic value noise below (measured). */
export const FILM_NOISE_OCTAVE_STD = 0.4526;

export type PreparedFilm = {
  controls: FilmControls;
  stock: FilmStockModel;
  print: FilmPrintModel;
  frameIndex: number;
  height: number;
  weaveX: number;
  weaveY: number;
  exposureGain: number;
  colorStage: boolean;
  textureStage: boolean;

  /**
   * Data based core (null for the parametric stocks): the baked LUT and how
   * much of the film's own contrast is laid over the picture (0 = the tonal
   * scale of the source stays, 1 = full negative + print contrast).
   */
  lut: (Pick<FilmLut, 'key' | 'size' | 'data' | 'top' | 'greyStops' | 'toneTable'> & { tone: number }) | null;

  // Characteristic curve (stops around mid grey).
  /** Slope above / below mid grey (shadows get a gentler slope so dark scenes keep their level). */
  gammaHi: number;
  gammaLo: number;
  shoulderP: number;
  toeP: number;
  /** Per layer asymptotes in stops: white ceiling and black floor. */
  white: [number, number, number];
  black: [number, number, number];
  /** Printer lights per layer in stops (stock cast, temperature/tint, CMY). */
  lights: [number, number, number];
  midShift: number;

  // Colour.
  separation: number;
  /** Takes the saturation gain of the curve slope back on skin. */
  skinComp: number;
  interlayer: number;
  subtractive: number;
  highlightChroma: number;
  saturation: number;
  vibrance: number;
  silver: number;
  monochrome: number;
  expandBlack: number;
  expandScale: number;

  // Halation / bloom.
  opticsOn: boolean;
  threshold: number;
  thresholdRange: number;
  sigmaCore: number;
  sigmaWide: number;
  haloCore: number;
  haloWide: number;
  haloTint: [number, number, number];
  bloomAmount: number;

  // Grain.
  grainAmp: number;
  grainCell: number;
  grainWeights: [number, number, number];
  grainNorm: number;
  grainClump: number;
  grainChroma: number;
  grainLayer: [number, number, number];
  grainTone: [number, number, number];
  grainSeed: number;
  /** Per frame lattice offsets: 4 fields (mono, R, G, B) x 3 octaves x (x, y). */
  grainOffsets: number[];
};

/** The extra contrast of the print sets in this many stops above mid grey. */
export const FILM_GAMMA_KNEE = 0.75;
/** Width of the blend between the two slopes, in stops. */
export const FILM_GAMMA_WIDTH = 0.5;
const GAMMA_KNEE_OFFSET = FILM_GAMMA_WIDTH * Math.log(1 + Math.exp(-FILM_GAMMA_KNEE / FILM_GAMMA_WIDTH));

/**
 * Smooth two-slope ramp: slope lo for u -> -inf, hi for u -> +inf, 0 at 0.
 * The soft-plus blend sits a little above mid grey, so shadows and mid-tones
 * stay close to the source and the punch goes into the upper half.
 */
export function gammaMap(u: number, lo: number, hi: number): number {
  const t = (u - FILM_GAMMA_KNEE) / FILM_GAMMA_WIDTH;
  const soft = FILM_GAMMA_WIDTH * (t > 30 ? t : Math.log(1 + Math.exp(t)));
  return lo * u + (hi - lo) * (soft - GAMMA_KNEE_OFFSET);
}

/** The print characteristic for one layer: stops in -> stops out (0 -> 0). */
export function toneStops(u: number, layer: number, state: PreparedFilm): number {
  const v = gammaMap(u, state.gammaLo, state.gammaHi);
  if (v >= 0) {
    const w = state.white[layer];
    return w * softSat(v / w, state.shoulderP);
  }
  const b = state.black[layer];
  return -b * softSat(-v / b, state.toeP);
}

/** Linear scene value -> linear print value through the neutral (no grain, no colour) curve. */
export function toneLinear(value: number, layer: number, state: PreparedFilm): number {
  const u = Math.log2(Math.max(value, 1e-6) / FILM_MID_GREY) + state.lights[layer];
  return FILM_MID_GREY * Math.pow(2, toneStops(u, layer, state));
}

/** Asymptote W with W * softSat(v / W, p) = target (v > target). */
function solveAsymptote(v: number, target: number, p: number): number {
  if (!(v > target * 1.0005)) return 1e4;
  let lo = target * 1.00001;
  let hi = 1e4;
  for (let i = 0; i < 80; i += 1) {
    const mid = Math.sqrt(lo * hi);
    if (mid * softSat(v / mid, p) < target) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(lo * hi);
}

// Grain feature size as a fraction of the frame height (index = grain profile).
const GRAIN_DIVISOR = [700, 230, 400, 640, 760, 1300];
const GRAIN_BIAS = [1, 1.7, 1.35, 1, 0.8, 0.5];
// [amount, spread] per halation / bloom profile.
const HALO_PROFILE = [[1, 1], [1.3, 2.4], [1.15, 1.6], [1, 1], [0.6, 0.62], [1.9, 1.3]];
const BLOOM_PROFILE = [[1, 1], [1.3, 1.8], [1.15, 1.4], [1, 1], [0.6, 0.7]];
// Octave weights [fine, medium, coarse] per grain mode.
const GRAIN_MODE_WEIGHTS = [[0.62, 0.3, 0.08], [0.8, 0.17, 0.03], [0.34, 0.4, 0.26], [0.72, 0.24, 0.04]];

export function prepareFilm(frame: { width: number; height: number; frameIndex: number }, controls: FilmControls): PreparedFilm {
  const c = controls;
  const stock = stockForPreset(c.stockPreset);
  const dataNegative = FILM_DATA_STOCKS[c.stockPreset];
  // The data stocks carry their print (2383) in the LUT.
  const print = printForPreset(dataNegative ? 0 : c.printPreset);
  const frameIndex = Math.trunc(frame.frameIndex);
  const height = Math.max(1, frame.height);

  const weave = clamp01(c.gateWeave) * (height / 1080);
  const weaveX = (Math.sin(frameIndex * 0.417 + 1.7) * 0.42 + Math.sin(frameIndex * 0.113 + 5.3) * 0.28) * weave;
  const weaveY = (Math.sin(frameIndex * 0.311 + 0.2) * 0.28 + Math.sin(frameIndex * 0.071 + 4.1) * 0.18) * weave;

  const flickerNoise = hashU(17, frameIndex, 913) - 0.5;
  const breath = (Math.sin(frameIndex * 0.077 + 2.4) * 0.65 + Math.sin(frameIndex * 0.193 + 4.0) * 0.35) * clamp01(c.filmBreath);
  const flickerGain = 1 + flickerNoise * 0.055 * clamp01(c.flicker) + breath * 0.045;
  const exposureGain = Math.pow(2, clamp(c.exposure + c.pushPull * 0.72, -4, 4)) * flickerGain;

  // --- Characteristic curve -------------------------------------------------
  const neutral = clamp01(c.neutralizeCurves);
  const gamma = clamp(
    c.contrast * stock.contrast * print.contrast * (1 + clamp(c.developerContrast, -1, 1) * 0.25) * (1 + clamp(c.pushPull, -2, 2) * 0.06),
    0.4,
    2.4,
  );
  // Below mid grey only a small part of the extra contrast is applied, so dark scenes keep their level.
  const gammaLo = 1 + (gamma - 1) * (gamma >= 1 ? 0.15 : 1);
  const gammaHi = gamma;
  const shoulderSoft = clamp01(c.compressionRange * 0.45 + c.highlightRolloff * 0.35 + (stock.shoulder + print.shoulder) * 0.15);
  const shoulderP = mixN(5.5, 1.7, shoulderSoft);
  const toeSoft = clamp01((stock.toe + print.toe) * 0.5 + Math.max(0, c.blackLift) * 0.3);
  const toeP = mixN(8, 3, toeSoft);

  const xWhite = Math.log2(clamp(c.compressionWhitePoint, 0.35, 4) / FILM_MID_GREY);
  const vWhite = gammaMap(xWhite, gammaLo, gammaHi);
  const drop = (0.03 + 0.17 * clamp01(c.filmCompression)) * (0.5 + 0.6 * print.shoulder);
  const warm = print.warmHighlights * (1 - neutral);
  const whiteSkew = [0, -0.035 * warm, -0.12 * warm];
  const white = whiteSkew.map((skew) => solveAsymptote(vWhite, xWhite - drop + skew, shoulderP)) as [number, number, number];

  const blackDensity = clamp(print.blackDensity + stock.density * 0.5 + c.density * 0.6, -0.5, 2.5);
  const floorStops = clamp(10.4 + 1.5 * blackDensity - 3 * clamp(c.blackLift, -1, 1), 5, 14);
  const cool = print.coolShadows * (1 - neutral);
  const black: [number, number, number] = [floorStops + 0.35 * cool, floorStops, floorStops - 0.45 * cool];

  const temperature = clamp(c.temperature, -1, 1) * 0.28 + stock.warmth * (1 - neutral) * 1.2;
  const tint = clamp(c.tint, -1, 1) * 0.2 + stock.greenBias * (1 - neutral) * 1.2;
  const cy = clamp(c.printerCyan, -1, 1);
  const mg = clamp(c.printerMagenta, -1, 1);
  const ye = clamp(c.printerYellow, -1, 1);
  const lights: [number, number, number] = [
    temperature - tint * 0.35 - cy * 0.35,
    tint * 0.7 - mg * 0.35,
    -temperature - tint * 0.35 - ye * 0.35 + stock.blueBias * (1 - neutral) * 1.2,
  ];

  // --- Colour ---------------------------------------------------------------
  const pastel = clamp01(stock.pastel);
  const silver = clamp01(c.bleachBypass + stock.silver + print.silver * 0.6);
  const separation = clamp01(c.colorSeparation) * 0.22 * (1 - pastel * 0.5);
  const subtractive = clamp01(c.subtractiveColor * 0.7 + stock.subtractive * 0.5) * 0.18;
  const saturation = clamp(c.saturation * stock.saturation * print.saturation * (1 - pastel * 0.12), 0, 2.4);
  const expandBlack = clamp(c.expandBlackPoint, -1, 1) * 0.02;
  const expandScale = 1 + clamp(c.expandWhitePoint, -1, 1) * 0.16;

  // --- Halation / bloom -----------------------------------------------------
  const halo = HALO_PROFILE[c.halationProfile] ?? HALO_PROFILE[0];
  const bloomProfile = BLOOM_PROFILE[c.bloomProfile] ?? BLOOM_PROFILE[0];
  const haloAmount = clamp01(c.halation) * halo[0] * (0.6 + 2 * stock.halation) * 1.1;
  const bloomAmount = clamp01(c.bloom) * bloomProfile[0] * 0.9;
  const redShift = clamp01(c.halationRedShift);
  const sigmaCore = height * 0.0042 * halo[1];
  const sigmaWide = height * 0.013 * bloomProfile[1] * (0.6 + 1.2 * clamp01(c.bloomSpread));
  const threshold = clamp(c.bloomThreshold, 0.05, 4) * 0.6;

  // --- Grain ----------------------------------------------------------------
  const profile = clamp(c.grainProfile, 0, GRAIN_DIVISOR.length - 1);
  const mode = clamp(c.grainMode, 0, GRAIN_MODE_WEIGHTS.length - 1);
  const resolution = clamp01(c.filmResolution);
  const base = GRAIN_MODE_WEIGHTS[mode];
  // Softer film (low resolution) moves energy from the fine to the coarse octave.
  const soft = (1 - resolution) * 0.45;
  const weights: [number, number, number] = [base[0] * (1 - soft), base[1] + base[0] * soft * 0.6, base[2] + base[0] * soft * 0.4];
  const sizeFactor = (mode === 1 ? 0.9 : mode === 2 ? 1.3 : 1) * (0.4 + 0.7 * clamp(c.grainSize, 0, 3));
  const grainCell = Math.max(1.25, (height / GRAIN_DIVISOR[profile]) * sizeFactor);
  const grainAmp = clamp01(c.grain) * 0.28 * GRAIN_BIAS[profile] * (0.6 + 1.6 * stock.grain) * (1 + 0.15 * Math.max(0, c.pushPull));
  const grainSeed = (Math.imul(frameIndex, 0x27d4eb2f) ^ 0x51ed270b) | 0;
  const grainOffsets: number[] = [];
  for (let i = 0; i < 24; i += 1) grainOffsets.push(hashU(i, 91, grainSeed) * 64);
  const grainChroma = mode === 3 || stock.monochrome > 0.5 ? 0 : clamp01(c.grainChroma);

  let lut: PreparedFilm['lut'] = null;
  if (dataNegative) {
    const baked = getFilmLut(dataNegative, c.neutralizeCurves);
    const own = c.contrast * (1 + clamp(c.developerContrast, -1, 1) * 0.25) * (1 + clamp(c.pushPull, -2, 2) * 0.06);
    lut = {
      key: baked.key,
      size: baked.size,
      data: baked.data,
      top: baked.top,
      greyStops: baked.greyStops,
      toneTable: baked.toneTable,
      tone: clamp((own - 1) / (FILM_DATA_FULL_CONTRAST - 1), -0.5, 1.5),
    };
  }

  return {
    controls: c,
    stock,
    print,
    lut,
    frameIndex,
    height,
    weaveX,
    weaveY,
    exposureGain,
    colorStage: c.processMode !== 2,
    textureStage: c.processMode !== 1,
    gammaHi,
    gammaLo,
    shoulderP,
    toeP,
    white,
    black,
    lights,
    midShift: clamp(c.developerGamma, -1, 1) * 0.6,
    separation,
    skinComp: clamp(1 - 1 / gammaHi, 0, 0.3) * 0.7,
    interlayer: clamp01(c.interlayer),
    subtractive,
    highlightChroma: clamp01(c.compressionColorDensity) * 0.3,
    saturation,
    vibrance: clamp(c.colorBoost, -1, 1) * 0.5,
    silver,
    monochrome: clamp01(stock.monochrome),
    expandBlack,
    expandScale,
    opticsOn: c.processMode !== 1 && (haloAmount > 0.0001 || bloomAmount > 0.0001),
    threshold,
    thresholdRange: threshold * 1.2 + 0.25,
    sigmaCore,
    sigmaWide,
    haloCore: haloAmount * (0.35 + 0.65 * clamp01(c.halationLocal)),
    haloWide: haloAmount * clamp01(c.halationGlobal) * 0.9,
    haloTint: [1, mixN(0.42, 0.1, redShift), mixN(0.1, 0.012, redShift)],
    bloomAmount,
    grainAmp,
    grainCell,
    grainWeights: weights,
    grainNorm: 1 / (FILM_NOISE_OCTAVE_STD * Math.hypot(weights[0], weights[1], weights[2])),
    grainClump: mode === 2 ? 0.3 : mode === 1 ? 0.06 : 0.16,
    grainChroma,
    grainLayer: [0.95, 0.85, 1.3],
    grainTone: [clamp01(c.grainShadows), clamp01(c.grainMidtones), clamp01(c.grainHighlights)],
    grainSeed,
    grainOffsets,
  };
}
