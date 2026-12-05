/**
 * Data-based print film emulation: a spectral simulation of
 *
 *   scene light -> colour negative (exposure per layer, characteristic curves,
 *   dye image) -> printer (lamp through the negative, printer lights) ->
 *   print film (characteristic curves, dye image) -> projection -> display
 *
 * built from the curves Kodak publishes in its data sheets (filmData.ts).
 * It is the offline "truth" of the effect: 3D LUTs are baked from it, for the
 * WebGL shader and as .cube files (scripts/film-emulation-luts.mts).
 *
 * Honest scope: the curves are digitised from data-sheet plots, not measured
 * from film strips. See docs/film-emulation-methodik.md.
 */
import { KODAK_2383, KODAK_5203, KODAK_5219 } from './filmData.ts';

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];

/** Wavelength grid shared by all tables: 360..750 nm in 10 nm steps. */
export const WAVELENGTHS: readonly number[] = KODAK_5203.sensitivity.nm;
const N = WAVELENGTHS.length;
const LOG10_2 = Math.log10(2);

// ---------------------------------------------------------------------------
// Colorimetry.

/** Black body spectrum (relative), the stand-in for daylight, tungsten and xenon. */
export function planck(kelvin: number): number[] {
  return WAVELENGTHS.map((nm) => {
    const l = nm * 1e-9;
    return 1 / (Math.pow(l, 5) * (Math.exp(0.014387769 / (l * kelvin)) - 1)) / 1e30;
  });
}

const lobe = (x: number, mu: number, s1: number, s2: number) => {
  const t = (x - mu) / (x < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
};

/** CIE 1931 2° colour matching functions, analytic fit of Wyman, Sloan & Shirley (JCGT 2013). */
export function cie1931(nm: number): Vec3 {
  return [
    1.056 * lobe(nm, 599.8, 37.9, 31.0) + 0.362 * lobe(nm, 442.0, 16.0, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2),
    0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1),
    1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8),
  ];
}
const CMF: Vec3[] = WAVELENGTHS.map(cie1931);

const mul = (m: Mat3, v: Vec3): Vec3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];
const mulM = (a: Mat3, b: Mat3): Mat3 =>
  [0, 1, 2].map((r) => [0, 1, 2].map((c) => a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c])) as Mat3;
export function invert3(m: Mat3): Mat3 {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [C / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}

const D65: Vec3 = [0.95047, 1, 1.08883];
const XYZ_TO_REC709: Mat3 = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.969266, 1.8760108, 0.041556],
  [0.0556434, -0.2040259, 1.0572252],
];
const XYZ_TO_P3D65: Mat3 = [
  [2.4934969, -0.9313836, -0.4027108],
  [-0.829489, 1.7626641, 0.0236247],
  [0.0358458, -0.0761724, 0.9568845],
];
const BRADFORD: Mat3 = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];
const BRADFORD_INV = invert3(BRADFORD);

/** Bradford adaptation matrix from a source white (XYZ) to D65. */
function adaptToD65(white: Vec3): Mat3 {
  const s = mul(BRADFORD, white);
  const d = mul(BRADFORD, D65);
  const scale: Mat3 = [
    [d[0] / s[0], 0, 0],
    [0, d[1] / s[1], 0],
    [0, 0, d[2] / s[2]],
  ];
  return mulM(BRADFORD_INV, mulM(scale, BRADFORD));
}

function xyzOf(spectrum: ArrayLike<number>): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < N; i += 1) {
    x += spectrum[i] * CMF[i][0];
    y += spectrum[i] * CMF[i][1];
    z += spectrum[i] * CMF[i][2];
  }
  return [x, y, z];
}

// ---------------------------------------------------------------------------
// Scene reconstruction: a linear Rec.709 colour becomes a smooth reflectance.

const sigmoid = (t: number) => 1 / (1 + Math.exp(-t));
/** Three smooth blocks that add up to 1 (blue | green | red), so white is a flat spectrum. */
const BLOCKS: number[][] = [
  WAVELENGTHS.map((nm) => sigmoid((nm - 588) / 9)),
  WAVELENGTHS.map((nm) => sigmoid((nm - 492) / 9) - sigmoid((nm - 588) / 9)),
  WAVELENGTHS.map((nm) => 1 - sigmoid((nm - 492) / 9)),
];

// ---------------------------------------------------------------------------
// Film data helpers.

type Curve = { x: readonly number[]; y: readonly number[] };

/** Piecewise linear lookup; flat below the table, the last slope fades out above it. */
function lookup(curve: Curve, x: number): number {
  const { x: xs, y: ys } = curve;
  const last = xs.length - 1;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[last]) {
    const slope = (ys[last] - ys[last - 3]) / (xs[last] - xs[last - 3]);
    const over = x - xs[last];
    // Shoulder beyond the plotted range: the slope decays with a 0.5 log H constant.
    return ys[last] + slope * 0.5 * (1 - Math.exp(-over / 0.5));
  }
  const step = (xs[last] - xs[0]) / last;
  const f = (x - xs[0]) / step;
  const i = Math.min(last - 1, Math.floor(f));
  const t = f - i;
  return ys[i] + (ys[i + 1] - ys[i]) * t;
}

const fromLog = (table: readonly number[]) => table.map((v) => (v <= -8 ? 0 : Math.pow(10, v)));
const gauss = (centre: number, sigma: number) => WAVELENGTHS.map((nm) => Math.exp(-0.5 * ((nm - centre) / sigma) ** 2));

/** Density a densitometer band reads for a spectral density curve. */
function bandDensity(band: number[], density: readonly number[]): number {
  let through = 0;
  let total = 0;
  for (let i = 0; i < N; i += 1) {
    through += band[i] * Math.pow(10, -density[i]);
    total += band[i];
  }
  return -Math.log10(through / total);
}

/** Densitometer matrix: rows = bands (R, G, B), columns = unit dyes (C, M, Y). */
function densitometerMatrix(bands: number[][], dyes: readonly (readonly number[])[]): Mat3 {
  return bands.map((band) => dyes.map((dye) => bandDensity(band, dye))) as Mat3;
}

const STATUS_M = [gauss(640, 12), gauss(540, 12), gauss(440, 12)];
const STATUS_A = [gauss(620, 14), gauss(550, 14), gauss(450, 14)];

export type NegativeId = '5203' | '5219';
export const NEGATIVES = { '5203': KODAK_5203, '5219': KODAK_5219 } as const;
export const PRINT_2383 = KODAK_2383;

export type FilmChainOptions = {
  negative: NegativeId;
  /**
   * Display linear value (relative to clear print film) that 18 % grey lands
   * on. Default: the laboratory aim, a visual density of 1.0 on the print.
   */
  greyOut?: number;
  /**
   * Interimage effect of the negative, as a grey-preserving gain on the layer
   * exposure differences. Not in the data sheets: an estimate (see the doc).
   */
  interimage?: number;
  /** Share of the unwanted dye absorptions of the negative that its masking couplers cancel (0..1). */
  masking?: number;
  /** 1 = the printing density gradient of a neutral scale is made equal in the three layers, 0 = as the spectral data give it. */
  balancePrinting?: number;
  /** 1 = every neutral stays neutral (per channel correction of the print's crossover), 0 = as simulated. */
  neutralise?: number;
  /** Extra printer light per print layer (R, G, B sensitive) in log exposure; + = denser = less of that colour. */
  printerLights?: Vec3;
  /** Output primaries. */
  gamut?: 'rec709' | 'p3d65';
};

export type FilmChain = {
  options: Required<FilmChainOptions>;
  /** Scene linear Rec.709 (0.18 = grey card) -> display linear. */
  render: (rgb: ArrayLike<number>) => Vec3;
  /** The print stage alone: Cineon printing density code values -> display linear. */
  printStage: (cineon: ArrayLike<number>) => Vec3;
  /** Printing density per Status M density of the neutral scale, per channel (diagnostics). */
  printingGamma: () => Vec3;
  /** Neutral scale: scene stops around grey -> display linear luminance. */
  neutral: (stops: number) => number;
  /** Inverse of `neutral` (clamped to the range of the print). */
  neutralInverse: (linear: number) => number;
  /** Status M densities of the negative for a scene colour (diagnostics, tests). */
  negativeDensity: (rgb: ArrayLike<number>) => Vec3;
  /** Status A densities of the print for a scene colour. */
  printDensity: (rgb: ArrayLike<number>) => Vec3;
};

/**
 * Interimage gain per negative: development inhibitors make a layer develop
 * less where its neighbours develop more, which is what gives a colour
 * negative its saturation. The data sheets do not publish it. It is set so
 * that the system keeps the chroma a plain per channel tone curve of the same
 * contrast would give: the mean chroma of 18 test colours at three brightness
 * levels stays (ratio 0.97 .. 1.0) when the chain is used tone-neutral; dark
 * colours come out a little richer, bright ones a little lighter.
 * `scripts/film-emulation-luts.mts --diagnose` prints the figures.
 */
export const INTERIMAGE: Record<NegativeId, number> = { '5203': 0.35, '5219': 0.5 };

/** Laboratory aim: the grey patch prints to a visual density of 1.0 (Kodak H-61). */
export const LAD_GREY_OUT = Math.pow(10, -(1.0 - KODAK_2383.dmin));

const INTERIMAGE_STOPS_MIN = -6;
const INTERIMAGE_STOPS_MAX = 7;

const STOP_LO = -14;
const STOP_HI = 12;
const STOP_STEP = 0.125;

export function createFilmChain(input: FilmChainOptions): FilmChain {
  const options: Required<FilmChainOptions> = {
    negative: input.negative,
    greyOut: input.greyOut ?? LAD_GREY_OUT,
    interimage: input.interimage ?? INTERIMAGE[input.negative],
    masking: input.masking ?? 1,
    balancePrinting: input.balancePrinting ?? 1,
    neutralise: input.neutralise ?? 0,
    printerLights: input.printerLights ?? [0, 0, 0],
    gamut: input.gamut ?? 'rec709',
  };
  const neg = NEGATIVES[options.negative];
  const print = PRINT_2383;

  // --- scene ---------------------------------------------------------------
  const taking = planck(neg.balanceKelvin);
  const takingWhite = xyzOf(taking);
  const sceneAdapt = mulM(XYZ_TO_REC709, adaptToD65([takingWhite[0] / takingWhite[1], 1, takingWhite[2] / takingWhite[1]]));
  // Rec.709 colour of each block under the taking light; its inverse gives block weights for a colour.
  const blockRgb = BLOCKS.map((block) => {
    const xyz = xyzOf(block.map((v, i) => v * taking[i]));
    return mul(sceneAdapt, [xyz[0] / takingWhite[1], xyz[1] / takingWhite[1], xyz[2] / takingWhite[1]]);
  });
  const toWeights = invert3([0, 1, 2].map((r) => [0, 1, 2].map((c) => blockRgb[c][r])) as Mat3);

  // --- negative ------------------------------------------------------------
  const negSens = [fromLog(neg.sensitivity.C), fromLog(neg.sensitivity.M), fromLog(neg.sensitivity.Y)].map((s) => {
    const weighted = s.map((v, i) => v * taking[i]);
    const total = weighted.reduce((a, b) => a + b, 0);
    return weighted.map((v) => v / total);
  });
  const negCurves: Curve[] = [neg.curve.R, neg.curve.G, neg.curve.B].map((y) => ({ x: neg.curve.logH, y }));
  const negDmin: Vec3 = [negCurves[0].y[0], negCurves[1].y[0], negCurves[2].y[0]];
  // Masking couplers: the coloured couplers of a colour negative are used up where dye forms, which
  // cancels the unwanted absorption of the cyan dye (green, blue) and of the magenta dye (blue).
  // The data sheets show the dyes without the masks, so those side absorptions are taken out here.
  const m = options.masking;
  const negDyes = [
    neg.dye.C.map((v, i) => v * (1 - m * (1 - sigmoid((WAVELENGTHS[i] - 565) / 12)))),
    neg.dye.M.map((v, i) => v * (1 - m * (1 - sigmoid((WAVELENGTHS[i] - 485) / 10)))),
    [...neg.dye.Y],
  ];

  const layerStops = (rgb: ArrayLike<number>): Vec3 => {
    const w = mul(toWeights, [rgb[0], rgb[1], rgb[2]]);
    const h: Vec3 = [0, 0, 0];
    for (let i = 0; i < N; i += 1) {
      const reflectance = Math.max(0, w[0] * BLOCKS[0][i] + w[1] * BLOCKS[1][i] + w[2] * BLOCKS[2][i]);
      h[0] += reflectance * negSens[0][i];
      h[1] += reflectance * negSens[1][i];
      h[2] += reflectance * negSens[2][i];
    }
    const e: Vec3 = [Math.log2(Math.max(h[0], 1e-7) / 0.18), Math.log2(Math.max(h[1], 1e-7) / 0.18), Math.log2(Math.max(h[2], 1e-7) / 0.18)];
    // Interimage only acts where the layers develop: outside the range of the curves the differences are held.
    const held = e.map((v) => Math.min(INTERIMAGE_STOPS_MAX, Math.max(INTERIMAGE_STOPS_MIN, v)));
    const mean = (held[0] + held[1] + held[2]) / 3;
    const k = options.interimage;
    return [e[0] + k * (held[0] - mean), e[1] + k * (held[1] - mean), e[2] + k * (held[2] - mean)];
  };

  // Analytic dye curves: the data sheet curves are integral densities of a neutral exposure series,
  // so each also reads the side absorptions of the other two dyes. The dye amount of a layer as a
  // function of its own exposure is the neutral series taken through the inverse densitometer matrix.
  const negMatrix = densitometerMatrix(STATUS_M, negDyes);
  const negDyeFromDensity = invert3(negMatrix);
  const negDyeCurves: Curve[] = [0, 1, 2].map((layer) => ({
    x: neg.curve.logH,
    y: neg.curve.logH.map((_, i) =>
      Math.max(0, mul(negDyeFromDensity, [negCurves[0].y[i] - negDmin[0], negCurves[1].y[i] - negDmin[1], negCurves[2].y[i] - negDmin[2]])[layer]),
    ),
  }));
  // Reading noise in the toe must not make a dye curve fall with exposure.
  for (const curve of negDyeCurves) for (let i = 1; i < curve.y.length; i += 1) (curve.y as number[])[i] = Math.max(curve.y[i], curve.y[i - 1]);

  /** Dye amounts (C, M, Y) of the negative for a scene colour. */
  const negativeDyes = (rgb: ArrayLike<number>): Vec3 => {
    const e = layerStops(rgb);
    return [0, 1, 2].map((c) => lookup(negDyeCurves[c], neg.logHAtNormalExposure + e[c] * LOG10_2)) as Vec3;
  };
  const negativeDensity = (rgb: ArrayLike<number>): Vec3 => {
    const d = mul(negMatrix, negativeDyes(rgb));
    return [negDmin[0] + d[0], negDmin[1] + d[1], negDmin[2] + d[2]];
  };

  // --- printer + print -----------------------------------------------------
  const lamp = planck(print.printerKelvin);
  const printSens = [fromLog(print.sensitivity.C), fromLog(print.sensitivity.M), fromLog(print.sensitivity.Y)].map((s) => s.map((v, i) => v * lamp[i]));
  const fits = [print.curveFit.R, print.curveFit.G, print.curveFit.B];
  const printCurve = (layer: number, logH: number) => {
    const f = fits[layer];
    return print.dmin + (print.dmax - print.dmin) / Math.pow(1 + Math.exp(-f.k * (logH - f.x0)), f.nu);
  };
  const printDyes = [print.dye.C, print.dye.M, print.dye.Y];
  const printMatrix = densitometerMatrix(STATUS_A, printDyes);
  const printDyeFromDensity = invert3(printMatrix);
  // Analytic dye curve of a print layer over the exposure axis of the data sheet (see the negative).
  const printDye = (layer: number, logH: number) =>
    Math.max(0, mul(printDyeFromDensity, [printCurve(0, logH) - print.dmin, printCurve(1, logH) - print.dmin, printCurve(2, logH) - print.dmin])[layer]);

  /** Log exposure of the three print layers behind a negative with the dye amounts q. */
  const printExposure = (q: Vec3): Vec3 => {
    const h: Vec3 = [0, 0, 0];
    for (let i = 0; i < N; i += 1) {
      const t = Math.pow(10, -(neg.dye.dmin[i] + q[0] * negDyes[0][i] + q[1] * negDyes[1][i] + q[2] * negDyes[2][i]));
      h[0] += t * printSens[0][i];
      h[1] += t * printSens[1][i];
      h[2] += t * printSens[2][i];
    }
    return [Math.log10(h[0]), Math.log10(h[1]), Math.log10(h[2])];
  };

  // --- projection ----------------------------------------------------------
  const projector = planck(5400);
  const clear = xyzOf(projector.map((v) => v * Math.pow(10, -print.dmin)));
  const toDisplay = mulM(options.gamut === 'p3d65' ? XYZ_TO_P3D65 : XYZ_TO_REC709, adaptToD65([clear[0] / clear[1], 1, clear[2] / clear[1]]));

  /** Dye amounts (C, M, Y) of the print -> display linear. */
  const project = (q: Vec3): Vec3 => {
    const spectrum = new Array<number>(N);
    for (let i = 0; i < N; i += 1) {
      spectrum[i] = projector[i] * Math.pow(10, -(print.dmin + q[0] * printDyes[0][i] + q[1] * printDyes[1][i] + q[2] * printDyes[2][i]));
    }
    const xyz = xyzOf(spectrum);
    return mul(toDisplay, [xyz[0] / clear[1], xyz[1] / clear[1], xyz[2] / clear[1]]);
  };

  // Printer set-up: the grey card negative is printed so that grey lands neutral on `greyOut`.
  // The aim is found on the exposure axis of the data sheet, one common axis for the three layers
  // (as in the neutral series the curves were measured with), plus the balance between them.
  const greyDyes = negativeDyes([0.18, 0.18, 0.18]);
  const greyNegative = printExposure(greyDyes);
  const aim: Vec3 = [fits[0].x0, fits[1].x0, fits[2].x0];
  // A negative and its print stock are made as a pair: a neutral scale has the same printing
  // density gradient in the three layers. The spectral data read from the plots do not give that
  // (red comes out 20 % steeper, blue 13 % flatter), so the gradients are balanced to their mean.
  const printingGamma = (): Vec3 => {
    const lo = negativeDyes([0.09, 0.09, 0.09]);
    const hi = negativeDyes([0.72, 0.72, 0.72]);
    const hLo = printExposure(lo);
    const hHi = printExposure(hi);
    const dLo = mul(negMatrix, lo);
    const dHi = mul(negMatrix, hi);
    return [0, 1, 2].map((c) => (hLo[c] - hHi[c]) / (dHi[c] - dLo[c])) as Vec3;
  };
  const gamma = printingGamma();
  const gammaMean = (gamma[0] + gamma[1] + gamma[2]) / 3;
  const printingGain = gamma.map((g) => 1 + options.balancePrinting * (gammaMean / g - 1)) as Vec3;
  const printDyesAt = (q: Vec3, lights: Vec3): Vec3 => {
    const h = printExposure(q);
    return [0, 1, 2].map((c) => printDye(c, printingGain[c] * (h[c] - greyNegative[c]) + aim[c] + lights[c])) as Vec3;
  };
  for (let i = 0; i < 120; i += 1) {
    const out = project(printDyesAt(greyDyes, [0, 0, 0]));
    for (let c = 0; c < 3; c += 1) aim[c] += 0.2 * Math.log10(Math.max(out[c], 1e-6) / options.greyOut);
  }

  const raw = (rgb: ArrayLike<number>): Vec3 => project(printDyesAt(negativeDyes(rgb), options.printerLights));

  // --- neutral scale -------------------------------------------------------
  const count = Math.round((STOP_HI - STOP_LO) / STOP_STEP) + 1;
  const scale: Vec3[] = [];
  for (let i = 0; i < count; i += 1) {
    const v = 0.18 * Math.pow(2, STOP_LO + i * STOP_STEP);
    scale.push(raw([v, v, v]));
  }
  // Keep every channel strictly rising so the tables can be inverted.
  for (let i = 1; i < count; i += 1) for (let c = 0; c < 3; c += 1) scale[i][c] = Math.max(scale[i][c], scale[i - 1][c] * 1.000001 + 1e-9);
  const luminance = options.gamut === 'p3d65' ? [0.2289746, 0.6917385, 0.0792869] : [0.2126729, 0.7151522, 0.072175];
  const neutralY = scale.map((p) => luminance[0] * p[0] + luminance[1] * p[1] + luminance[2] * p[2]);

  const neutral = (stops: number) => {
    const f = Math.min(count - 1, Math.max(0, (stops - STOP_LO) / STOP_STEP));
    const i = Math.min(count - 2, Math.floor(f));
    // Interpolate in log so the exponential toe stays exact enough.
    return Math.exp(Math.log(neutralY[i]) + (Math.log(neutralY[i + 1]) - Math.log(neutralY[i])) * (f - i));
  };
  const invertTable = (table: number[], value: number) => {
    if (value <= table[0]) return 0;
    if (value >= table[count - 1]) return count - 1;
    let lo = 0;
    let hi = count - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (table[mid] <= value) lo = mid;
      else hi = mid;
    }
    return lo + (Math.log(value) - Math.log(table[lo])) / (Math.log(table[hi]) - Math.log(table[lo]));
  };
  const neutralInverse = (linear: number) => STOP_LO + invertTable(neutralY, linear) * STOP_STEP;

  const channelTables = [0, 1, 2].map((c) => scale.map((p) => p[c]));
  const render = (rgb: ArrayLike<number>): Vec3 => {
    const out = raw(rgb);
    if (options.neutralise <= 0) return out;
    for (let c = 0; c < 3; c += 1) {
      const value = Math.max(out[c], 1e-9);
      const f = invertTable(channelTables[c], value);
      const i = Math.min(count - 2, Math.floor(f));
      const target = Math.exp(Math.log(neutralY[i]) + (Math.log(neutralY[i + 1]) - Math.log(neutralY[i])) * (f - i));
      // Below the neutral scale (print black, negative lobes of saturated colours): scale, so the correction stays continuous.
      const corrected = out[c] <= channelTables[c][0] ? out[c] * (neutralY[0] / channelTables[c][0]) : target;
      out[c] = out[c] + (corrected - out[c]) * options.neutralise;
    }
    return out;
  };

  // Print stage on its own: Cineon printing density code values (0..1 of 10 bit, 0.002 D per code,
  // LAD grey at 445) expose the print layers directly. For comparisons with print film LUTs.
  const printStage = (cineon: ArrayLike<number>): Vec3 =>
    project([0, 1, 2].map((c) => printDye(c, aim[c] + options.printerLights[c] - (cineon[c] * 1023 - 445) * 0.002)) as Vec3);
  return {
    options,
    printStage,
    printingGamma,
    render,
    neutral,
    neutralInverse,
    negativeDensity,
    printDensity: (rgb) => {
      const d = mul(printMatrix, printDyesAt(negativeDyes(rgb), options.printerLights));
      return [print.dmin + d[0], print.dmin + d[1], print.dmin + d[2]];
    },
  };
}
