/**
 * ACES 1.3 colour management for the FX engine.
 *
 * Pure math, ported from the Academy CTL reference (aces-dev v1.3):
 * ACEScct, the AP0/AP1 primaries, the Reference Rendering Transform (RRT)
 * and the Rec.709 / sRGB 100-nit dim-surround Output Device Transforms, each
 * with its inverse. Colour matrices are derived from the published
 * chromaticities instead of being typed in, so they stay consistent.
 *
 * Display-referred footage (AI renders, stock, screen grabs) enters ACES
 * through the *inverse* output transform: Rec.709 → inverse ODT → inverse
 * RRT → ACES2065-1 → AP1 → ACEScct. The forward output transform turns it back
 * into the same Rec.709 picture, so an untouched clip round-trips unchanged
 * and every grade in between happens in ACEScct, as in a Resolve ACES project.
 *
 * The GPU path does not evaluate this per pixel: both directions are baked
 * into a 3D LUT (see buildAcesLut) that the shader and the CPU reference
 * sample with the same trilinear lookup.
 */

export type V3 = [number, number, number];
export type M33 = [V3, V3, V3];

/* ---------------------------------------------------------------- matrices */

type XY = [number, number];
type Primaries = { r: XY; g: XY; b: XY; w: XY };

const AP0: Primaries = { r: [0.7347, 0.2653], g: [0.0, 1.0], b: [0.0001, -0.077], w: [0.32168, 0.33767] };
const AP1: Primaries = { r: [0.713, 0.293], g: [0.165, 0.83], b: [0.128, 0.044], w: [0.32168, 0.33767] };
const REC709: Primaries = { r: [0.64, 0.33], g: [0.3, 0.6], b: [0.15, 0.06], w: [0.3127, 0.329] };

export const mul = (m: M33, v: V3): V3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

export const matMul = (a: M33, b: M33): M33 =>
  [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j])) as M33;

export const invert = (m: M33): M33 => {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
};

const xyToXYZ = ([x, y]: XY): V3 => [x / y, 1, (1 - x - y) / y];

/** RGB → XYZ matrix from primaries and white point (SMPTE RP 177). */
export const rgbToXyz = (p: Primaries): M33 => {
  const r = xyToXYZ(p.r);
  const g = xyToXYZ(p.g);
  const b = xyToXYZ(p.b);
  const m: M33 = [
    [r[0], g[0], b[0]],
    [r[1], g[1], b[1]],
    [r[2], g[2], b[2]],
  ];
  const s = mul(invert(m), xyToXYZ(p.w));
  return m.map((row) => [row[0] * s[0], row[1] * s[1], row[2] * s[2]]) as M33;
};

const BRADFORD: M33 = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];

/** Bradford chromatic adaptation between two white points. */
const bradford = (from: XY, to: XY): M33 => {
  const s = mul(BRADFORD, xyToXYZ(from));
  const d = mul(BRADFORD, xyToXYZ(to));
  const scale: M33 = [
    [d[0] / s[0], 0, 0],
    [0, d[1] / s[1], 0],
    [0, 0, d[2] / s[2]],
  ];
  return matMul(invert(BRADFORD), matMul(scale, BRADFORD));
};

export const AP0_2_XYZ = rgbToXyz(AP0);
export const AP1_2_XYZ = rgbToXyz(AP1);
export const XYZ_2_AP1 = invert(AP1_2_XYZ);
export const AP0_2_AP1 = matMul(XYZ_2_AP1, AP0_2_XYZ);
export const AP1_2_AP0 = invert(AP0_2_AP1);
export const AP1_RGB2Y: V3 = [AP1_2_XYZ[1][0], AP1_2_XYZ[1][1], AP1_2_XYZ[1][2]];
const D60_2_D65 = bradford(AP0.w, REC709.w);
const D65_2_D60 = invert(D60_2_D65);
const XYZ_2_REC709 = invert(rgbToXyz(REC709));
const REC709_2_XYZ = rgbToXyz(REC709);

/** Saturation matrix around the AP1 luminance axis (CTL calc_sat_adjust_matrix). */
const satMatrix = (sat: number, rgb2Y: V3): M33 =>
  [0, 1, 2].map((i) => [0, 1, 2].map((j) => (1 - sat) * rgb2Y[j] + (i === j ? sat : 0))) as M33;

/* ----------------------------------------------------------------- ACEScct */

const CCT_X_BRK = 0.0078125;
const CCT_Y_BRK = 0.155251141552511;
const CCT_A = 10.5402377416545;
const CCT_B = 0.0729055341958355;
const HALF_MAX = 65504;

export const linToAcesCct = (x: number): number => (x <= CCT_X_BRK ? CCT_A * x + CCT_B : (Math.log2(x) + 9.72) / 17.52);

export const acesCctToLin = (y: number): number => {
  if (y <= CCT_Y_BRK) return (y - CCT_B) / CCT_A;
  if (y < (Math.log2(HALF_MAX) + 9.72) / 17.52) return 2 ** (y * 17.52 - 9.72);
  return HALF_MAX;
};

/* ----------------------------------------------------- segmented splines */

const HALF_MIN = 6.103515625e-5;
const SPLINE_M: M33 = [
  [0.5, -1.0, 0.5],
  [-1.0, 1.0, 0.5],
  [0.5, 0.0, 0.0],
];

export type SplineParams = {
  coefsLow: number[];
  coefsHigh: number[];
  minPoint: [number, number];
  midPoint: [number, number];
  maxPoint: [number, number];
  slopeLow: number;
  slopeHigh: number;
  knotsLow: number;
  knotsHigh: number;
};

/** Row vector × matrix (CTL mult_f3_f33). */
const splineCoefs = (cf: V3): V3 => [
  cf[0] * SPLINE_M[0][0] + cf[1] * SPLINE_M[1][0] + cf[2] * SPLINE_M[2][0],
  cf[0] * SPLINE_M[0][1] + cf[1] * SPLINE_M[1][1] + cf[2] * SPLINE_M[2][1],
  cf[0] * SPLINE_M[0][2] + cf[1] * SPLINE_M[1][2] + cf[2] * SPLINE_M[2][2],
];

const splineFwd = (x: number, c: SplineParams): number => {
  const logx = Math.log10(Math.max(x, HALF_MIN));
  const lMinX = Math.log10(c.minPoint[0]);
  const lMidX = Math.log10(c.midPoint[0]);
  const lMaxX = Math.log10(c.maxPoint[0]);
  let logy: number;
  if (logx <= lMinX) {
    logy = logx * c.slopeLow + (Math.log10(c.minPoint[1]) - c.slopeLow * lMinX);
  } else if (logx < lMidX) {
    const knot = ((c.knotsLow - 1) * (logx - lMinX)) / (lMidX - lMinX);
    const j = Math.floor(knot);
    const t = knot - j;
    const m = splineCoefs([c.coefsLow[j], c.coefsLow[j + 1], c.coefsLow[j + 2]]);
    logy = t * t * m[0] + t * m[1] + m[2];
  } else if (logx < lMaxX) {
    const knot = ((c.knotsHigh - 1) * (logx - lMidX)) / (lMaxX - lMidX);
    const j = Math.floor(knot);
    const t = knot - j;
    const m = splineCoefs([c.coefsHigh[j], c.coefsHigh[j + 1], c.coefsHigh[j + 2]]);
    logy = t * t * m[0] + t * m[1] + m[2];
  } else {
    logy = logx * c.slopeHigh + (Math.log10(c.maxPoint[1]) - c.slopeHigh * lMaxX);
  }
  return 10 ** logy;
};

const solveSegment = (logy: number, coefs: number[], knots: number): { j: number; t: number } => {
  const knotY = Array.from({ length: knots }, (_, i) => (coefs[i] + coefs[i + 1]) / 2);
  for (let i = 0; i < knots - 1; i += 1) {
    if (logy > knotY[i] && logy <= knotY[i + 1]) {
      const m = splineCoefs([coefs[i], coefs[i + 1], coefs[i + 2]]);
      const a = m[0];
      const b = m[1];
      const cc = m[2] - logy;
      const d = Math.sqrt(Math.max(0, b * b - 4 * a * cc));
      const t = (2 * cc) / (-d - b);
      return { j: i, t };
    }
  }
  // Rounding can leave logy just outside the knot range (e.g. a hair below the
  // segment's top y): clamp to the nearest end instead of falling through.
  return logy <= knotY[0] ? { j: 0, t: 0 } : { j: knots - 2, t: 1 };
};

const splineRev = (y: number, c: SplineParams): number => {
  const logy = Math.log10(Math.max(y, 1e-10));
  const lMinX = Math.log10(c.minPoint[0]);
  const lMidX = Math.log10(c.midPoint[0]);
  const lMaxX = Math.log10(c.maxPoint[0]);
  let logx: number;
  if (logy <= Math.log10(c.minPoint[1])) {
    logx = lMinX;
  } else if (logy < Math.log10(c.midPoint[1])) {
    const s = solveSegment(logy, c.coefsLow, c.knotsLow);
    logx = s ? lMinX + (s.t + s.j) * ((lMidX - lMinX) / (c.knotsLow - 1)) : lMinX;
  } else if (logy < Math.log10(c.maxPoint[1])) {
    const s = solveSegment(logy, c.coefsHigh, c.knotsHigh);
    logx = s ? lMidX + (s.t + s.j) * ((lMaxX - lMidX) / (c.knotsHigh - 1)) : lMidX;
  } else {
    logx = lMaxX;
  }
  return 10 ** logx;
};

export const RRT_SPLINE: SplineParams = {
  coefsLow: [-4.0, -4.0, -3.1573765773, -0.4852499958, 1.8477324706, 1.8477324706],
  coefsHigh: [-0.7185482425, 2.0810307172, 3.6681241237, 4.0, 4.0, 4.0],
  minPoint: [0.18 * 2 ** -15, 0.0001],
  midPoint: [0.18, 4.8],
  maxPoint: [0.18 * 2 ** 18, 10000],
  slopeLow: 0,
  slopeHigh: 0,
  knotsLow: 4,
  knotsHigh: 4,
};

export const splineC5Fwd = (x: number) => splineFwd(x, RRT_SPLINE);
export const splineC5Rev = (y: number) => splineRev(y, RRT_SPLINE);

export const ODT_48NITS: SplineParams = {
  coefsLow: [-1.6989700043, -1.6989700043, -1.4779, -1.2291, -0.8648, -0.448, 0.00518, 0.4511080334, 0.9113744414, 0.9113744414],
  coefsHigh: [0.5154386965, 0.8470437783, 1.1358, 1.3802, 1.5197, 1.5985, 1.6467, 1.6746091357, 1.687873339, 1.687873339],
  minPoint: [splineC5Fwd(0.18 * 2 ** -6.5), 0.02],
  midPoint: [splineC5Fwd(0.18), 4.8],
  maxPoint: [splineC5Fwd(0.18 * 2 ** 6.5), 48.0],
  slopeLow: 0,
  slopeHigh: 0.04,
  knotsLow: 8,
  knotsHigh: 8,
};

export const splineC9Fwd = (x: number) => splineFwd(x, ODT_48NITS);
export const splineC9Rev = (y: number) => splineRev(y, ODT_48NITS);

/* --------------------------------------------------------------------- RRT */

const TINY = 1e-10;
export const RRT_GLOW_GAIN = 0.05;
export const RRT_GLOW_MID = 0.08;
export const RRT_RED_SCALE = 0.82;
export const RRT_RED_PIVOT = 0.03;
export const RRT_RED_HUE = 0;
export const RRT_RED_WIDTH = 135;
export const RRT_SAT_MAT = satMatrix(0.96, AP1_RGB2Y);
const RRT_SAT_MAT_INV = invert(RRT_SAT_MAT);

const rgbToSaturation = ([r, g, b]: V3) => {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  return (Math.max(mx, TINY) - Math.max(mn, TINY)) / Math.max(mx, 1e-2);
};

const rgbToYc = ([r, g, b]: V3, radiusWeight = 1.75) => {
  const chroma = Math.sqrt(Math.max(0, b * (b - g) + g * (g - r) + r * (r - b)));
  return (b + g + r + radiusWeight * chroma) / 3;
};

const rgbToHue = ([r, g, b]: V3) => {
  if (r === g && g === b) return 0;
  const hue = (180 / Math.PI) * Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b);
  return hue < 0 ? hue + 360 : hue;
};

const centerHue = (hue: number, center: number) => {
  let h = hue - center;
  if (h < -180) h += 360;
  else if (h > 180) h -= 360;
  return h;
};

const sigmoidShaper = (x: number) => {
  const t = Math.max(1 - Math.abs(x / 2), 0);
  const y = 1 + Math.sign(x) * (1 - t * t);
  return y / 2;
};

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

const redHueWeight = (aces: V3) => {
  const w = smoothstep(0, 1, 1 - Math.abs((2 * centerHue(rgbToHue(aces), RRT_RED_HUE)) / RRT_RED_WIDTH));
  return w * w;
};

const glowFwd = (yc: number, gain: number, mid: number) => {
  if (yc <= (2 / 3) * mid) return gain;
  if (yc >= 2 * mid) return 0;
  return gain * (mid / yc - 0.5);
};

const glowInv = (yc: number, gain: number, mid: number) => {
  if (yc <= (1 + gain) * (2 / 3) * mid) return -gain / (1 + gain);
  if (yc >= 2 * mid) return 0;
  return (gain * (mid / yc - 0.5)) / (gain / 2 - 1);
};

const clampV = (v: V3, lo: number, hi: number): V3 => [
  Math.min(hi, Math.max(lo, v[0])),
  Math.min(hi, Math.max(lo, v[1])),
  Math.min(hi, Math.max(lo, v[2])),
];

/** ACES2065-1 → OCES (Reference Rendering Transform). */
export const rrt = (input: V3): V3 => {
  let aces: V3 = [...input];
  const saturation = rgbToSaturation(aces);
  const s = sigmoidShaper((saturation - 0.4) / 0.2);
  const glow = 1 + glowFwd(rgbToYc(aces), RRT_GLOW_GAIN * s, RRT_GLOW_MID);
  aces = [aces[0] * glow, aces[1] * glow, aces[2] * glow];

  const hueWeight = redHueWeight(aces);
  aces[0] += hueWeight * saturation * (RRT_RED_PIVOT - aces[0]) * (1 - RRT_RED_SCALE);

  aces = clampV(aces, 0, HALF_MAX);
  let rgbPre = clampV(mul(AP0_2_AP1, aces), 0, HALF_MAX);
  rgbPre = mul(RRT_SAT_MAT, rgbPre);
  const rgbPost: V3 = [splineC5Fwd(rgbPre[0]), splineC5Fwd(rgbPre[1]), splineC5Fwd(rgbPre[2])];
  return mul(AP1_2_AP0, rgbPost);
};

/** OCES → ACES2065-1 (inverse RRT, CTL InvRRT). */
export const rrtInv = (oces: V3): V3 => {
  const rgbPre = mul(AP0_2_AP1, oces);
  let rgbPost: V3 = [splineC5Rev(rgbPre[0]), splineC5Rev(rgbPre[1]), splineC5Rev(rgbPre[2])];
  rgbPost = clampV(mul(RRT_SAT_MAT_INV, rgbPost), 0, HALF_MAX);
  const aces = mul(AP1_2_AP0, rgbPost);

  const hue = centerHue(rgbToHue(aces), RRT_RED_HUE);
  const hueWeight = redHueWeight(aces);
  const minChan = hue < 0 ? aces[1] : aces[2];
  const a = hueWeight * (1 - RRT_RED_SCALE) - 1;
  const b = aces[0] - hueWeight * (RRT_RED_PIVOT + minChan) * (1 - RRT_RED_SCALE);
  const c = hueWeight * RRT_RED_PIVOT * minChan * (1 - RRT_RED_SCALE);
  aces[0] = (-b - Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);

  const saturation = rgbToSaturation(aces);
  const s = sigmoidShaper((saturation - 0.4) / 0.2);
  const glow = 1 + glowInv(rgbToYc(aces), RRT_GLOW_GAIN * s, RRT_GLOW_MID);
  return [aces[0] * glow, aces[1] * glow, aces[2] * glow];
};

/* --------------------------------------------- ODT Rec.709 / sRGB (100 nit) */

export const CINEMA_WHITE = 48.0;
export const CINEMA_BLACK = 0.02;
export const DIM_SURROUND_GAMMA = 0.9811;
export const ODT_SAT_MAT = satMatrix(0.93, AP1_RGB2Y);
const ODT_SAT_MAT_INV = invert(ODT_SAT_MAT);
export const AP1_TO_DISPLAY = matMul(XYZ_2_REC709, matMul(D60_2_D65, AP1_2_XYZ));
const DISPLAY_TO_AP1 = invert(AP1_TO_DISPLAY);

export type DisplayCurve = 'rec709' | 'srgb';

const surround = (linearCV: V3, gamma: number): V3 => {
  const XYZ = mul(AP1_2_XYZ, linearCV);
  const sum = XYZ[0] + XYZ[1] + XYZ[2];
  if (sum <= 0) return linearCV;
  const x = XYZ[0] / sum;
  const y = XYZ[1] / sum;
  const Y = Math.max(0, XYZ[1]) ** gamma;
  const out: V3 = [(x * Y) / Math.max(y, 1e-10), Y, ((1 - x - y) * Y) / Math.max(y, 1e-10)];
  return mul(XYZ_2_AP1, out);
};

const encodeDisplay = (v: number, curve: DisplayCurve) => {
  const L = Math.min(1, Math.max(0, v));
  if (curve === 'srgb') return L <= 0.0031308 ? 12.92 * L : 1.055 * L ** (1 / 2.4) - 0.055;
  return L ** (1 / 2.4);
};

const decodeDisplay = (v: number, curve: DisplayCurve) => {
  const V = Math.min(1, Math.max(0, v));
  if (curve === 'srgb') return V <= 0.04045 ? V / 12.92 : ((V + 0.055) / 1.055) ** 2.4;
  return V ** 2.4;
};

/** OCES → display code values (ODT Rec.709 / sRGB, 100 nits, dim surround). */
export const odt = (oces: V3, curve: DisplayCurve = 'rec709'): V3 => {
  const rgbPre = mul(AP0_2_AP1, oces);
  let linearCV: V3 = [0, 1, 2].map((i) => (splineC9Fwd(rgbPre[i]) - CINEMA_BLACK) / (CINEMA_WHITE - CINEMA_BLACK)) as V3;
  linearCV = surround(linearCV, DIM_SURROUND_GAMMA);
  linearCV = mul(ODT_SAT_MAT, linearCV);
  const display = clampV(mul(AP1_TO_DISPLAY, linearCV), 0, 1);
  return [encodeDisplay(display[0], curve), encodeDisplay(display[1], curve), encodeDisplay(display[2], curve)];
};

/** Display code values → OCES (inverse ODT). */
export const odtInv = (cv: V3, curve: DisplayCurve = 'rec709'): V3 => {
  const display: V3 = [decodeDisplay(cv[0], curve), decodeDisplay(cv[1], curve), decodeDisplay(cv[2], curve)];
  let linearCV = mul(DISPLAY_TO_AP1, display);
  linearCV = mul(ODT_SAT_MAT_INV, linearCV);
  linearCV = surround(linearCV, 1 / DIM_SURROUND_GAMMA);
  const rgbPre: V3 = [0, 1, 2].map((i) => splineC9Rev(linearCV[i] * (CINEMA_WHITE - CINEMA_BLACK) + CINEMA_BLACK)) as V3;
  return mul(AP1_2_AP0, rgbPre);
};

/* ------------------------------------------------- complete transforms */

/** Display picture → ACEScct (inverse ACES 1.3 output transform). */
export const displayToAcesCct = (cv: V3, curve: DisplayCurve = 'rec709'): V3 => {
  const ap1 = mul(AP0_2_AP1, rrtInv(odtInv(cv, curve)));
  return [linToAcesCct(ap1[0]), linToAcesCct(ap1[1]), linToAcesCct(ap1[2])];
};

/** ACEScct → display picture (ACES 1.3 output transform: RRT + ODT). */
export const acesCctToDisplay = (cct: V3, curve: DisplayCurve = 'rec709'): V3 => {
  const ap1: V3 = [acesCctToLin(cct[0]), acesCctToLin(cct[1]), acesCctToLin(cct[2])];
  return odt(rrt(mul(AP1_2_AP0, ap1)), curve);
};

/* ------------------------------------------------------------------ 3D LUT */

export const ACES_DIRECTIONS = [
  'Input · Rec.709 display → ACEScct',
  'Output · ACEScct → Rec.709 (ACES 1.3, 100 nits)',
  'Input · sRGB display → ACEScct',
  'Output · ACEScct → sRGB (ACES 1.3, 100 nits)',
] as const;

export type AcesDirection = 0 | 1 | 2 | 3;

/**
 * Only the input directions are baked (display [0,1] → ACEScct). The output
 * transform is evaluated per pixel: over ACEScct it is too steep near the
 * display gamut boundary for a practical LUT size.
 */
export const lutDomain = (_direction: AcesDirection): [number, number] => [0, 1];

export const ACES_LUT_SIZE = 65;

export type AcesLut = {
  size: number;
  domain: [number, number];
  /** One plane per output channel, laid out as size×size slices side by side: x = b·size + r, y = g. */
  planes: [Float32Array, Float32Array, Float32Array];
};

const lutCache = new Map<string, AcesLut>();

export const acesTransformPixel = (rgb: V3, direction: AcesDirection): V3 => {
  const curve: DisplayCurve = direction >= 2 ? 'srgb' : 'rec709';
  return direction % 2 === 0 ? displayToAcesCct(rgb, curve) : acesCctToDisplay(rgb, curve);
};

export const buildAcesLut = (direction: AcesDirection, size = ACES_LUT_SIZE): AcesLut => {
  const key = `${direction}:${size}`;
  const cached = lutCache.get(key);
  if (cached) return cached;
  const domain = lutDomain(direction);
  const planes: [Float32Array, Float32Array, Float32Array] = [0, 1, 2].map(() => new Float32Array(size * size * size)) as [
    Float32Array,
    Float32Array,
    Float32Array,
  ];
  const step = (domain[1] - domain[0]) / (size - 1);
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        const out = acesTransformPixel([domain[0] + r * step, domain[0] + g * step, domain[0] + b * step], direction);
        const i = g * size * size + b * size + r;
        planes[0][i] = out[0];
        planes[1][i] = out[1];
        planes[2][i] = out[2];
      }
    }
  }
  const lut = { size, domain, planes };
  lutCache.set(key, lut);
  return lut;
};

/** Trilinear lookup, the exact twin of the shader's acesLut(). */
export const sampleAcesLut = (lut: AcesLut, rgb: V3): V3 => {
  const { size, domain, planes } = lut;
  const n = size - 1;
  const coord = rgb.map((v) => Math.min(n, Math.max(0, ((v - domain[0]) / (domain[1] - domain[0])) * n))) as V3;
  const i0 = coord.map((c) => Math.min(n - 1, Math.floor(c)));
  const t = coord.map((c, k) => c - i0[k]);
  const fetch = (plane: Float32Array, r: number, g: number, b: number) => plane[g * size * size + b * size + r];
  return [0, 1, 2].map((ch) => {
    const p = planes[ch];
    const [r0, g0, b0] = i0;
    const c00 = fetch(p, r0, g0, b0) * (1 - t[0]) + fetch(p, r0 + 1, g0, b0) * t[0];
    const c10 = fetch(p, r0, g0 + 1, b0) * (1 - t[0]) + fetch(p, r0 + 1, g0 + 1, b0) * t[0];
    const c01 = fetch(p, r0, g0, b0 + 1) * (1 - t[0]) + fetch(p, r0 + 1, g0, b0 + 1) * t[0];
    const c11 = fetch(p, r0, g0 + 1, b0 + 1) * (1 - t[0]) + fetch(p, r0 + 1, g0 + 1, b0 + 1) * t[0];
    const c0 = c00 * (1 - t[1]) + c10 * t[1];
    const c1 = c01 * (1 - t[1]) + c11 * t[1];
    return c0 * (1 - t[2]) + c1 * t[2];
  }) as V3;
};
