/** Color nodes. All math is per pixel on linear float values; nothing is clamped unless a knob says so. */
import { LUMA, linearToRec709, linearToSrgb, luma, rec709ToLinear, srgbToLinear } from './image.ts';
import { bool, clamp01, en, f, int, op, perPixel, smoothstep, txt, vec } from './helpers.ts';
import { compileCached } from './expression.ts';
import type { NkContext, NkOpDef, NkParamDef } from './types.ts';

const C3 = [0, 1, 2];
const vec3 = (ctx: NkContext, key: string) => C3.map((c) => ctx.p.v(key, c));
const vec4 = (ctx: NkContext, key: string) => [0, 1, 2, 3].map((c) => ctx.p.v(key, c));
const COLOR_COMMON = { channels: 'rgb' as const, unpremult: true };

/** Gamma that leaves values ≤ 0 linear (Nuke keeps negatives instead of producing NaN). */
const gammaFn = (x: number, g: number) => (x > 0 && g > 0 ? Math.pow(x, g) : x);

// ---------------------------------------------------------------- Grade

/** Nuke Grade: A = multiply·(gain − lift)/(whitepoint − blackpoint), B = offset + lift − A·blackpoint, out = (A·x + B)^(1/gamma). */
export function gradeValue(x: number, k: { blackpoint: number; whitepoint: number; lift: number; gain: number; multiply: number; offset: number; gamma: number }, reverse = false): number {
  const range = k.whitepoint - k.blackpoint || 1e-9;
  const A = (k.multiply * (k.gain - k.lift)) / range;
  const B = k.offset + k.lift - A * k.blackpoint;
  if (!reverse) return gammaFn(A * x + B, 1 / (k.gamma || 1e-9));
  return (gammaFn(x, k.gamma) - B) / (A || 1e-9);
}

const GRADE_KNOBS: NkParamDef[] = [
  vec('blackpoint', 'blackpoint', 0, -1, 1, 4, 0.001, 'Dieser Eingangswert wird zu Schwarz (bzw. lift).'),
  vec('whitepoint', 'whitepoint', 1, 0, 4, 4, 0.001, 'Dieser Eingangswert wird zu Weiß (bzw. gain).'),
  vec('lift', 'lift', 0, -1, 1, 4, 0.001, 'Neuer Schwarzwert – hebt die Schatten, Weiß bleibt.'),
  vec('gain', 'gain', 1, 0, 4, 4, 0.001, 'Neuer Weißwert – Schwarz bleibt.'),
  vec('multiply', 'multiply', 1, 0, 4, 4, 0.001),
  vec('offset', 'offset', 0, -1, 1, 4, 0.001, 'Addiert überall (auch in transparenten Bereichen – hier ist unpremult wichtig!).'),
  vec('gamma', 'gamma', 1, 0.2, 5, 4, 0.001, 'Mitteltöne; Schwarz und Weiß bleiben.'),
  bool('reverse', 'reverse', false, 'Kehrt die Korrektur um (z. B. um eine Grade wieder aufzuheben).'),
  bool('blackClamp', 'black clamp', true, 'Werte unter 0 auf 0 setzen.'),
  bool('whiteClamp', 'white clamp', false, 'Werte über 1 auf 1 setzen.'),
];

// ---------------------------------------------------------------- colour models

const LUMA_OPTIONS = ['Rec 709', 'CCIR 601', 'Average', 'Maximum'];
const lumaWith = (mode: string, r: number, g: number, b: number) =>
  mode === 'CCIR 601' ? 0.299 * r + 0.587 * g + 0.114 * b : mode === 'Average' ? (r + g + b) / 3 : mode === 'Maximum' ? Math.max(r, g, b) : luma(r, g, b);

export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-9) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return [h, max > 1e-9 ? d / max : 0, max];
}
export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const hh = (((h % 1) + 1) % 1) * 6;
  const i = Math.floor(hh);
  const fr = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * fr);
  const t = v * (1 - s * (1 - fr));
  return ([[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]] as [number, number, number][])[i % 6];
}
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [h] = rgbToHsv(r, g, b);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d < 1e-9 ? 0 : d / (1 - Math.abs(2 * l - 1) || 1e-9);
  return [h, s, l];
}
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const v = l + c / 2;
  return hsvToRgb(h, v > 1e-9 ? c / v : 0, v);
}

// Linear Rec.709 / sRGB primaries ↔ CIE XYZ (D65)
const TO_XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041];
const FROM_XYZ = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252];
const mat3 = (m: number[], r: number, g: number, b: number): [number, number, number] => [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b];
const WHITE = [0.95047, 1, 1.08883];
const labF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const labFi = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));

// Log curves
const LOGC = { cut: 0.010591, a: 5.555556, b: 0.052272, c: 0.24719, d: 0.385537, e: 5.367655, f: 0.092809 };
const linToLogC = (x: number) => (x > LOGC.cut ? LOGC.c * Math.log10(LOGC.a * x + LOGC.b) + LOGC.d : LOGC.e * x + LOGC.f);
const logCToLin = (y: number) => (y > LOGC.e * LOGC.cut + LOGC.f ? (Math.pow(10, (y - LOGC.d) / LOGC.c) - LOGC.b) / LOGC.a : (y - LOGC.f) / LOGC.e);
const linToSLog3 = (x: number) => (x >= 0.01125 ? (420 + Math.log10((x + 0.01) / 0.19) * 261.5) / 1023 : ((x * (171.2102946929 - 95)) / 0.01125 + 95) / 1023);
const sLog3ToLin = (y: number) => (y >= 171.2102946929 / 1023 ? Math.pow(10, (y * 1023 - 420) / 261.5) * 0.19 - 0.01 : ((y * 1023 - 95) * 0.01125) / (171.2102946929 - 95));
export const cineonToLin = (y: number, black = 95, white = 685, gamma = 0.6) => {
  const off = Math.pow(10, ((black - white) * 0.002) / gamma);
  return (Math.pow(10, ((y * 1023 - white) * 0.002) / gamma) - off) / (1 - off);
};
export const linToCineon = (x: number, black = 95, white = 685, gamma = 0.6) => {
  const off = Math.pow(10, ((black - white) * 0.002) / gamma);
  const v = x * (1 - off) + off;
  return v > 0 ? (white + (Math.log10(v) * gamma) / 0.002) / 1023 : 0;
};

const TRANSFERS: Record<string, [(v: number) => number, (v: number) => number]> = {
  linear: [(v) => v, (v) => v],
  sRGB: [srgbToLinear, linearToSrgb],
  rec709: [rec709ToLinear, linearToRec709],
  Cineon: [(v) => cineonToLin(v), (v) => linToCineon(v)],
  AlexaV3LogC: [logCToLin, linToLogC],
  SLog3: [sLog3ToLin, linToSLog3],
  'Gamma1.8': [(v) => gammaFn(v, 1.8), (v) => gammaFn(v, 1 / 1.8)],
  'Gamma2.2': [(v) => gammaFn(v, 2.2), (v) => gammaFn(v, 1 / 2.2)],
  'Gamma2.4': [(v) => gammaFn(v, 2.4), (v) => gammaFn(v, 1 / 2.4)],
};
const MODELS = ['HSV', 'HSL', 'YCbCr', 'CIE-XYZ', 'CIE-Lab'];
export const COLORSPACES = [...Object.keys(TRANSFERS), ...MODELS];

/** Converts one pixel from `from` to linear RGB. */
function toLinear(space: string, r: number, g: number, b: number): [number, number, number] {
  const tf = TRANSFERS[space];
  if (tf) return [tf[0](r), tf[0](g), tf[0](b)];
  switch (space) {
    case 'HSV':
      return hsvToRgb(r, g, b);
    case 'HSL':
      return hslToRgb(r, g, b);
    case 'YCbCr': {
      const y = r;
      const cb = g - 0.5;
      const cr = b - 0.5;
      return [y + 1.5748 * cr, y - 0.1873 * cb - 0.4681 * cr, y + 1.8556 * cb];
    }
    case 'CIE-XYZ':
      return mat3(FROM_XYZ, r, g, b);
    case 'CIE-Lab': {
      const fy = (r * 100 + 16) / 116;
      const fx = fy + (g - 0.5) * 2;
      const fz = fy - (b - 0.5) * 2;
      return mat3(FROM_XYZ, labFi(fx) * WHITE[0], labFi(fy) * WHITE[1], labFi(fz) * WHITE[2]);
    }
    default:
      return [r, g, b];
  }
}
function fromLinear(space: string, r: number, g: number, b: number): [number, number, number] {
  const tf = TRANSFERS[space];
  if (tf) return [tf[1](r), tf[1](g), tf[1](b)];
  switch (space) {
    case 'HSV':
      return rgbToHsv(r, g, b);
    case 'HSL':
      return rgbToHsl(r, g, b);
    case 'YCbCr': {
      const y = luma(r, g, b);
      return [y, (b - y) / 1.8556 + 0.5, (r - y) / 1.5748 + 0.5];
    }
    case 'CIE-XYZ':
      return mat3(TO_XYZ, r, g, b);
    case 'CIE-Lab': {
      const [x, y, z] = mat3(TO_XYZ, r, g, b);
      const fx = labF(x / WHITE[0]);
      const fy = labF(y / WHITE[1]);
      const fz = labF(z / WHITE[2]);
      return [(116 * fy - 16) / 100, (fx - fy) / 2 + 0.5, (fy - fz) / 2 + 0.5];
    }
    default:
      return [r, g, b];
  }
}

// ---------------------------------------------------------------- ColorCorrect

const CC_PARTS = ['master', 'shadows', 'midtones', 'highlights'] as const;
const ccKnobs = (part: string): NkParamDef[] => [
  f(`${part}Saturation`, `${part} saturation`, 1, 0, 4),
  vec(`${part}Contrast`, `${part} contrast`, 1, 0, 4, 3),
  vec(`${part}Gamma`, `${part} gamma`, 1, 0.2, 5, 3),
  vec(`${part}Gain`, `${part} gain`, 1, 0, 4, 3),
  vec(`${part}Offset`, `${part} offset`, 0, -1, 1, 3),
];

function ccApply(px: Float32Array, k: { sat: number; con: number[]; gam: number[]; gain: number[]; off: number[] }, out: number[]) {
  const l = luma(px[0], px[1], px[2]);
  for (let c = 0; c < 3; c += 1) {
    let v = l + (px[c] - l) * k.sat;
    v = k.con[c] !== 1 ? (v > 0 ? Math.pow(v / 0.18, k.con[c]) * 0.18 : v) : v;
    v = gammaFn(v, 1 / (k.gam[c] || 1e-9));
    out[c] = v * k.gain[c] + k.off[c];
  }
}

// ---------------------------------------------------------------- monotone curve (ColorLookup)

function monotoneCurve(xs: number[], ys: number[]): (x: number) => number {
  const n = xs.length;
  const d: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i += 1) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1e-9));
  m.push(d[0]);
  for (let i = 1; i < n - 1; i += 1) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  return (x) => {
    if (x <= xs[0]) return ys[0] + (x - xs[0]) * m[0];
    if (x >= xs[n - 1]) return ys[n - 1] + (x - xs[n - 1]) * m[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i += 1;
    const hgt = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / hgt;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * hgt * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * hgt * m[i + 1];
  };
}

// ---------------------------------------------------------------- ops

export const COLOR_OPS: NkOpDef[] = [
  op({
    id: 'Grade',
    label: 'Grade',
    cat: 'Color',
    description: 'Nuke-Grade: blackpoint/whitepoint, lift, gain, multiply, offset, gamma – pro Kanal, in Float.',
    inputs: ['input'],
    params: GRADE_KNOBS,
    common: COLOR_COMMON,
    keywords: ['farbkorrektur', 'lift', 'gain', 'gamma', 'primary', 'levels'],
    process: (ctx) => {
      const k = C3.map((c) => ({ blackpoint: ctx.p.v('blackpoint', c), whitepoint: ctx.p.v('whitepoint', c), lift: ctx.p.v('lift', c), gain: ctx.p.v('gain', c), multiply: ctx.p.v('multiply', c), offset: ctx.p.v('offset', c), gamma: ctx.p.v('gamma', c) }));
      const ka = { blackpoint: ctx.p.v('blackpoint', 3), whitepoint: ctx.p.v('whitepoint', 3), lift: ctx.p.v('lift', 3), gain: ctx.p.v('gain', 3), multiply: ctx.p.v('multiply', 3), offset: ctx.p.v('offset', 3), gamma: ctx.p.v('gamma', 3) };
      const reverse = ctx.p.b('reverse');
      const bc = ctx.p.b('blackClamp');
      const wc = ctx.p.b('whiteClamp');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 4; c += 1) {
          let v = gradeValue(px[c], c < 3 ? k[c] : ka, reverse);
          if (bc && v < 0) v = 0;
          if (wc && v > 1) v = 1;
          px[c] = v;
        }
      });
    },
  }),
  op({
    id: 'ColorCorrect',
    label: 'ColorCorrect',
    cat: 'Color',
    description: 'Sättigung, Kontrast (Pivot 0.18), Gamma, Gain, Offset – für master, shadows, midtones und highlights getrennt.',
    inputs: ['input'],
    params: [...CC_PARTS.flatMap(ccKnobs), f('shadowsEnd', 'shadows end', 0.09, 0, 1, 0.001, undefined, 'Luminanz, ab der kein Schatten mehr gilt.'), f('highlightsStart', 'highlights start', 0.5, 0, 2, 0.001), f('highlightsEnd', 'highlights end', 1, 0, 4, 0.001)],
    common: COLOR_COMMON,
    keywords: ['farbkorrektur', 'contrast', 'kontrast', 'saturation', 'shadows', 'highlights'],
    process: (ctx) => {
      const k = Object.fromEntries(
        CC_PARTS.map((part) => [part, { sat: ctx.p.n(`${part}Saturation`), con: vec3(ctx, `${part}Contrast`), gam: vec3(ctx, `${part}Gamma`), gain: vec3(ctx, `${part}Gain`), off: vec3(ctx, `${part}Offset`) }]),
      ) as Record<(typeof CC_PARTS)[number], { sat: number; con: number[]; gam: number[]; gain: number[]; off: number[] }>;
      const sEnd = ctx.p.n('shadowsEnd');
      const hStart = ctx.p.n('highlightsStart');
      const hEnd = ctx.p.n('highlightsEnd');
      const m = [0, 0, 0];
      const tmp = new Float32Array(4);
      const part = [0, 0, 0];
      return perPixel(ctx, (px) => {
        ccApply(px, k.master, m);
        const l = luma(m[0], m[1], m[2]);
        const ws = 1 - smoothstep(0, sEnd, l);
        const wh = smoothstep(hStart, hEnd, l);
        const wm = Math.max(0, 1 - ws - wh);
        tmp[0] = m[0];
        tmp[1] = m[1];
        tmp[2] = m[2];
        const acc = [0, 0, 0];
        for (const [name, wgt] of [['shadows', ws], ['midtones', wm], ['highlights', wh]] as const) {
          if (wgt <= 0) continue;
          ccApply(tmp, k[name], part);
          for (let c = 0; c < 3; c += 1) acc[c] += part[c] * wgt;
        }
        const total = ws + wm + wh || 1;
        for (let c = 0; c < 3; c += 1) px[c] = acc[c] / total;
      });
    },
  }),
  op({
    id: 'Add',
    label: 'Add',
    cat: 'Color',
    description: 'Addiert einen Wert pro Kanal.',
    inputs: ['input'],
    params: [vec('value', 'value', 0, -1, 1)],
    common: COLOR_COMMON,
    process: (ctx) => {
      const v = vec4(ctx, 'value');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 4; c += 1) px[c] += v[c];
      });
    },
  }),
  op({
    id: 'Multiply',
    label: 'Multiply',
    cat: 'Color',
    description: 'Multipliziert pro Kanal (Helligkeit linear skalieren).',
    inputs: ['input'],
    params: [vec('value', 'value', 1, 0, 4)],
    common: COLOR_COMMON,
    keywords: ['gain', 'helligkeit', 'brightness'],
    process: (ctx) => {
      const v = vec4(ctx, 'value');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 4; c += 1) px[c] *= v[c];
      });
    },
  }),
  op({
    id: 'Gamma',
    label: 'Gamma',
    cat: 'Color',
    description: 'Potenzfunktion x^(1/gamma) pro Kanal.',
    inputs: ['input'],
    params: [vec('value', 'value', 1, 0.2, 5)],
    common: COLOR_COMMON,
    process: (ctx) => {
      const v = vec4(ctx, 'value');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 4; c += 1) px[c] = gammaFn(px[c], 1 / (v[c] || 1e-9));
      });
    },
  }),
  op({
    id: 'Clamp',
    label: 'Clamp',
    cat: 'Color',
    description: 'Begrenzt Werte auf minimum…maximum (z. B. negative Werte nach Filtern entfernen).',
    inputs: ['input'],
    params: [vec('minimum', 'minimum', 0, -1, 1), bool('minimumEnable', 'minimum enable', true), vec('maximum', 'maximum', 1, 0, 4), bool('maximumEnable', 'maximum enable', true)],
    common: { channels: 'rgba' },
    process: (ctx) => {
      const lo = vec4(ctx, 'minimum');
      const hi = vec4(ctx, 'maximum');
      const le = ctx.p.b('minimumEnable');
      const he = ctx.p.b('maximumEnable');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 4; c += 1) {
          if (le && px[c] < lo[c]) px[c] = lo[c];
          if (he && px[c] > hi[c]) px[c] = hi[c];
        }
      });
    },
  }),
  op({
    id: 'Invert',
    label: 'Invert',
    cat: 'Color',
    description: '1 − x. Achtung: auf vormultiplizierten Bildern nur mit (un)premult sinnvoll.',
    inputs: ['input'],
    params: [],
    common: { channels: 'rgb', unpremult: true },
    keywords: ['negativ', 'umkehren'],
    process: (ctx) =>
      perPixel(ctx, (px) => {
        for (let c = 0; c < 4; c += 1) px[c] = 1 - px[c];
      }),
  }),
  op({
    id: 'EXPTool',
    label: 'EXPTool',
    cat: 'Color',
    description: 'Belichtung in Blendenstufen pro Kanal (× 2^stops).',
    inputs: ['input'],
    params: [vec('stops', 'red/green/blue (stops)', 0, -8, 8, 3, 0.01)],
    common: COLOR_COMMON,
    keywords: ['exposure', 'belichtung', 'blende', 'stops'],
    process: (ctx) => {
      const k = C3.map((c) => Math.pow(2, ctx.p.v('stops', c)));
      return perPixel(ctx, (px) => {
        px[0] *= k[0];
        px[1] *= k[1];
        px[2] *= k[2];
      });
    },
  }),
  op({
    id: 'Saturation',
    label: 'Saturation',
    cat: 'Color',
    description: 'Sättigung um die Luminanz (Rec 709 / CCIR 601 / Average / Maximum).',
    inputs: ['input'],
    params: [f('saturation', 'saturation', 1, 0, 4), en('mode', 'luminance math', 'Rec 709', LUMA_OPTIONS)],
    common: COLOR_COMMON,
    keywords: ['entsättigen', 'desaturate', 'schwarzweiß', 'sättigung'],
    process: (ctx) => {
      const s = ctx.p.n('saturation');
      const mode = ctx.p.s('mode');
      return perPixel(ctx, (px) => {
        const l = lumaWith(mode, px[0], px[1], px[2]);
        for (let c = 0; c < 3; c += 1) px[c] = l + (px[c] - l) * s;
      });
    },
  }),
  op({
    id: 'HueShift',
    label: 'HueShift',
    cat: 'Color',
    description: 'Dreht den Farbton um die Grauachse, dazu Sättigung und Helligkeit.',
    inputs: ['input'],
    params: [f('hueRotation', 'hue rotation', 0, -180, 180, 0.1, '°'), f('saturation', 'saturation', 1, 0, 4), f('brightness', 'brightness', 1, 0, 4)],
    common: COLOR_COMMON,
    keywords: ['farbton', 'hue', 'rotation'],
    process: (ctx) => {
      const a = (ctx.p.n('hueRotation') * Math.PI) / 180;
      const s = ctx.p.n('saturation');
      const br = ctx.p.n('brightness');
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      const k = 1 / 3;
      const sq = Math.sqrt(k);
      const m = [
        cosA + (1 - cosA) * k, k * (1 - cosA) - sq * sinA, k * (1 - cosA) + sq * sinA,
        k * (1 - cosA) + sq * sinA, cosA + k * (1 - cosA), k * (1 - cosA) - sq * sinA,
        k * (1 - cosA) - sq * sinA, k * (1 - cosA) + sq * sinA, cosA + k * (1 - cosA),
      ];
      return perPixel(ctx, (px) => {
        const [r, g, b] = mat3(m, px[0], px[1], px[2]);
        const l = luma(r, g, b);
        px[0] = (l + (r - l) * s) * br;
        px[1] = (l + (g - l) * s) * br;
        px[2] = (l + (b - l) * s) * br;
      });
    },
  }),
  op({
    id: 'HSVTool',
    label: 'HSVTool',
    cat: 'Color',
    description: 'Farbton, Sättigung und Helligkeit ändern – optional nur in einem Farbtonbereich.',
    inputs: ['input'],
    params: [
      f('hueRotation', 'hue rotation', 0, -180, 180, 0.1, '°'),
      f('saturationGain', 'saturation gain', 1, 0, 4),
      f('saturationOffset', 'saturation offset', 0, -1, 1),
      f('brightnessGain', 'brightness gain', 1, 0, 4),
      bool('limitHue', 'nur Farbtonbereich', false),
      f('hueCenter', 'range center', 120, 0, 360, 0.5, '°'),
      f('hueWidth', 'range width', 60, 1, 360, 0.5, '°'),
      f('hueSoftness', 'range softness', 30, 0, 180, 0.5, '°'),
    ],
    common: COLOR_COMMON,
    keywords: ['hsv', 'farbton', 'secondary', 'sekundär'],
    process: (ctx) => {
      const rot = ctx.p.n('hueRotation') / 360;
      const sg = ctx.p.n('saturationGain');
      const so = ctx.p.n('saturationOffset');
      const vg = ctx.p.n('brightnessGain');
      const limit = ctx.p.b('limitHue');
      const center = ctx.p.n('hueCenter') / 360;
      const half = ctx.p.n('hueWidth') / 720;
      const soft = Math.max(1e-6, ctx.p.n('hueSoftness') / 360);
      return perPixel(ctx, (px) => {
        const [h, s, v] = rgbToHsv(px[0], px[1], px[2]);
        let wgt = 1;
        if (limit) {
          const dist = Math.abs(((h - center + 1.5) % 1) - 0.5);
          wgt = (1 - smoothstep(half, half + soft, dist)) * clamp01(s * 4);
        }
        if (wgt <= 0) return;
        const [r, g, b] = hsvToRgb(h + rot, Math.max(0, s * sg + so), v * vg);
        px[0] += (r - px[0]) * wgt;
        px[1] += (g - px[1]) * wgt;
        px[2] += (b - px[2]) * wgt;
      });
    },
  }),
  op({
    id: 'HueCorrect',
    label: 'HueCorrect',
    cat: 'Color',
    description: 'Korrektur in einem Farbtonbereich (Sättigung, Luminanz, R/G/B) plus Spill-Unterdrückung (r/g/b sup).',
    inputs: ['input'],
    params: [
      f('hueCenter', 'hue center', 120, 0, 360, 0.5, '°'),
      f('hueWidth', 'hue width', 80, 1, 360, 0.5, '°'),
      f('sat', 'sat', 1, 0, 4),
      f('lum', 'lum', 1, 0, 4),
      vec('rgbGain', 'red/green/blue', 1, 0, 4, 3),
      f('rSup', 'r_sup', 0, 0, 1, 0.01, undefined, 'Begrenzt Rot auf max(G, B).'),
      f('gSup', 'g_sup', 0, 0, 1, 0.01, undefined, 'Begrenzt Grün auf max(R, B) – Greenscreen-Spill.'),
      f('bSup', 'b_sup', 0, 0, 1, 0.01, undefined, 'Begrenzt Blau auf max(R, G) – Bluescreen-Spill.'),
    ],
    common: COLOR_COMMON,
    keywords: ['spill', 'despill', 'hue', 'sekundär'],
    process: (ctx) => {
      const center = ctx.p.n('hueCenter') / 360;
      const half = ctx.p.n('hueWidth') / 720;
      const sat = ctx.p.n('sat');
      const lum = ctx.p.n('lum');
      const gain = vec3(ctx, 'rgbGain');
      const sup = [ctx.p.n('rSup'), ctx.p.n('gSup'), ctx.p.n('bSup')];
      return perPixel(ctx, (px) => {
        const [h] = rgbToHsv(px[0], px[1], px[2]);
        const dist = Math.abs(((h - center + 1.5) % 1) - 0.5);
        const wgt = 1 - smoothstep(half * 0.5, half, dist);
        if (wgt > 0) {
          const l = luma(px[0], px[1], px[2]);
          for (let c = 0; c < 3; c += 1) {
            const v = (l + (px[c] - l) * sat) * lum * gain[c];
            px[c] += (v - px[c]) * wgt;
          }
        }
        for (let c = 0; c < 3; c += 1) {
          if (sup[c] <= 0) continue;
          const limit = Math.max(px[(c + 1) % 3], px[(c + 2) % 3]);
          if (px[c] > limit) px[c] -= (px[c] - limit) * sup[c];
        }
      });
    },
  }),
  op({
    id: 'ColorMatrix',
    label: 'ColorMatrix',
    cat: 'Color',
    description: '3×3-Matrix auf RGB (Kanäle mischen, Primärfarben umrechnen).',
    inputs: ['input'],
    params: [
      ...['m00', 'm01', 'm02', 'm10', 'm11', 'm12', 'm20', 'm21', 'm22'].map((key) => f(key, key, key[1] === key[2] ? 1 : 0, -4, 4, 0.001)),
      bool('invert', 'invert', false),
    ],
    common: COLOR_COMMON,
    keywords: ['matrix', 'kanal mischen', 'channel mixer'],
    process: (ctx) => {
      let m = ['m00', 'm01', 'm02', 'm10', 'm11', 'm12', 'm20', 'm21', 'm22'].map((key) => ctx.p.n(key));
      if (ctx.p.b('invert')) {
        const [a, b, c, d, e, f2, g, h, i] = m;
        const det = a * (e * i - f2 * h) - b * (d * i - f2 * g) + c * (d * h - e * g) || 1e-9;
        m = [(e * i - f2 * h) / det, (c * h - b * i) / det, (b * f2 - c * e) / det, (f2 * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f2) / det, (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
      }
      return perPixel(ctx, (px) => {
        const [r, g, b] = mat3(m, px[0], px[1], px[2]);
        px[0] = r;
        px[1] = g;
        px[2] = b;
      });
    },
  }),
  op({
    id: 'Colorspace',
    label: 'Colorspace',
    cat: 'Color',
    description: 'Wandelt zwischen linear, sRGB, Rec709, Cineon, LogC, S-Log3, Gamma, HSV, HSL, YCbCr, XYZ und Lab.',
    inputs: ['input'],
    params: [en('colorspaceIn', 'in', 'linear', COLORSPACES), en('colorspaceOut', 'out', 'sRGB', COLORSPACES)],
    common: COLOR_COMMON,
    keywords: ['farbraum', 'log', 'linear', 'srgb', 'lut', 'hsv'],
    process: (ctx) => {
      const from = ctx.p.s('colorspaceIn');
      const to = ctx.p.s('colorspaceOut');
      return perPixel(ctx, (px) => {
        const lin = toLinear(from, px[0], px[1], px[2]);
        const out = fromLinear(to, lin[0], lin[1], lin[2]);
        px[0] = out[0];
        px[1] = out[1];
        px[2] = out[2];
      });
    },
  }),
  op({
    id: 'Log2Lin',
    label: 'Log2Lin',
    cat: 'Color',
    description: 'Cineon-Log ↔ linear mit black/white point und Film-Gamma.',
    inputs: ['input'],
    params: [en('operation', 'operation', 'log2lin', ['log2lin', 'lin2log']), f('black', 'black', 95, 0, 1023, 1), f('white', 'white', 685, 0, 1023, 1), f('gamma', 'gamma', 0.6, 0.1, 2)],
    common: COLOR_COMMON,
    keywords: ['cineon', 'log', 'dpx'],
    process: (ctx) => {
      const toLin = ctx.p.s('operation') === 'log2lin';
      const bk = ctx.p.n('black');
      const wt = ctx.p.n('white');
      const g = ctx.p.n('gamma');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 3; c += 1) px[c] = toLin ? cineonToLin(px[c], bk, wt, g) : linToCineon(px[c], bk, wt, g);
      });
    },
  }),
  op({
    id: 'Posterize',
    label: 'Posterize',
    cat: 'Color',
    description: 'Reduziert die Anzahl der Tonwerte.',
    inputs: ['input'],
    params: [int('colors', 'Colors', 6, 2, 256)],
    common: COLOR_COMMON,
    process: (ctx) => {
      const n = Math.max(2, Math.round(ctx.p.n('colors'))) - 1;
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 3; c += 1) px[c] = Math.round(px[c] * n) / n;
      });
    },
  }),
  op({
    id: 'SoftClip',
    label: 'SoftClip',
    cat: 'Color',
    description: 'Komprimiert Highlights weich gegen „softclip max“ statt hart zu clippen.',
    inputs: ['input'],
    params: [f('softclipMin', 'softclip min', 0.5, 0, 4), f('softclipMax', 'softclip max', 1, 0.01, 8), bool('preserveHue', 'preserve hue', true)],
    common: COLOR_COMMON,
    keywords: ['highlights', 'roll off', 'kompression', 'tonemap'],
    process: (ctx) => {
      const lo = ctx.p.n('softclipMin');
      const hi = Math.max(lo + 1e-4, ctx.p.n('softclipMax'));
      const comp = (x: number) => (x <= lo ? x : lo + (hi - lo) * (1 - Math.exp(-(x - lo) / (hi - lo))));
      const hue = ctx.p.b('preserveHue');
      return perPixel(ctx, (px) => {
        if (hue) {
          const max = Math.max(px[0], px[1], px[2]);
          if (max <= lo) return;
          const k = comp(max) / max;
          px[0] *= k;
          px[1] *= k;
          px[2] *= k;
        } else for (let c = 0; c < 3; c += 1) px[c] = comp(px[c]);
      });
    },
  }),
  op({
    id: 'Toe',
    label: 'Toe',
    cat: 'Color',
    description: 'Hebt die Schwarzwerte weich an, ohne die Lichter zu bewegen.',
    inputs: ['input'],
    params: [vec('lift', 'lift', 0.05, -0.5, 0.5, 3), f('toeMax', 'toe range', 0.5, 0.01, 2)],
    common: COLOR_COMMON,
    process: (ctx) => {
      const lift = vec3(ctx, 'lift');
      const mx = ctx.p.n('toeMax');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 3; c += 1) if (px[c] < mx) px[c] += lift[c] * (1 - Math.max(0, px[c]) / mx) ** 2;
      });
    },
  }),
  op({
    id: 'Histogram',
    label: 'Histogram',
    cat: 'Color',
    description: 'Levels: Eingangsbereich, Gamma, Ausgangsbereich.',
    inputs: ['input'],
    params: [vec('inBlack', 'input black', 0, -0.5, 1, 3), vec('inWhite', 'input white', 1, 0, 4, 3), vec('gamma', 'gamma', 1, 0.2, 5, 3), vec('outBlack', 'output black', 0, -0.5, 1, 3), vec('outWhite', 'output white', 1, 0, 4, 3)],
    common: COLOR_COMMON,
    keywords: ['levels', 'tonwert', 'tonwertkorrektur'],
    process: (ctx) => {
      const ib = vec3(ctx, 'inBlack');
      const iw = vec3(ctx, 'inWhite');
      const g = vec3(ctx, 'gamma');
      const ob = vec3(ctx, 'outBlack');
      const ow = vec3(ctx, 'outWhite');
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 3; c += 1) {
          const t = gammaFn((px[c] - ib[c]) / (iw[c] - ib[c] || 1e-9), 1 / (g[c] || 1e-9));
          px[c] = ob[c] + t * (ow[c] - ob[c]);
        }
      });
    },
  }),
  op({
    id: 'OCIOCDLTransform',
    label: 'OCIOCDLTransform',
    cat: 'Color',
    description: 'ASC CDL: slope, offset, power, saturation (vorwärts oder invers).',
    inputs: ['input'],
    params: [vec('slope', 'slope', 1, 0, 4, 3), vec('cdlOffset', 'offset', 0, -1, 1, 3), vec('power', 'power', 1, 0.2, 4, 3), f('saturation', 'saturation', 1, 0, 4), en('direction', 'direction', 'forward', ['forward', 'inverse'])],
    common: COLOR_COMMON,
    keywords: ['cdl', 'asc', 'look', 'grading'],
    process: (ctx) => {
      const sl = vec3(ctx, 'slope');
      const of = vec3(ctx, 'cdlOffset');
      const pw = vec3(ctx, 'power');
      const sat = ctx.p.n('saturation');
      const inverse = ctx.p.s('direction') === 'inverse';
      return perPixel(ctx, (px) => {
        if (!inverse) {
          for (let c = 0; c < 3; c += 1) px[c] = gammaFn(Math.max(0, px[c] * sl[c] + of[c]), pw[c]);
          const l = luma(px[0], px[1], px[2]);
          for (let c = 0; c < 3; c += 1) px[c] = l + (px[c] - l) * sat;
        } else {
          const l = luma(px[0], px[1], px[2]);
          for (let c = 0; c < 3; c += 1) px[c] = l + (px[c] - l) / (sat || 1e-9);
          for (let c = 0; c < 3; c += 1) px[c] = (gammaFn(Math.max(0, px[c]), 1 / (pw[c] || 1e-9)) - of[c]) / (sl[c] || 1e-9);
        }
      });
    },
  }),
  op({
    id: 'ColorLookup',
    label: 'ColorLookup',
    cat: 'Color',
    description: 'Kurve durch drei Punkte pro Kanal: Ausgabe bei 0, bei 18 % Grau und bei 1 (monoton, über 1 linear weiter).',
    inputs: ['input'],
    params: [vec('black', 'out @ 0', 0, -0.5, 1, 3), vec('mid', 'out @ 0.18', 0.18, 0, 1, 3), vec('white', 'out @ 1', 1, 0, 4, 3)],
    common: COLOR_COMMON,
    keywords: ['kurve', 'curves', 'lut'],
    process: (ctx) => {
      const curves = C3.map((c) => monotoneCurve([0, 0.18, 1], [ctx.p.v('black', c), ctx.p.v('mid', c), ctx.p.v('white', c)]));
      return perPixel(ctx, (px) => {
        for (let c = 0; c < 3; c += 1) px[c] = curves[c](px[c]);
      });
    },
  }),
  op({
    id: 'ClipTest',
    label: 'ClipTest',
    cat: 'Color',
    description: 'Zebrastreifen über allen Pixeln außerhalb lower…upper (Kontrolle vor dem Rendern).',
    inputs: ['input'],
    params: [f('lower', 'lower', 0, -1, 1), f('upper', 'upper', 1, 0, 8), f('stripe', 'stripe width', 8, 2, 64, 1, 'px')],
    common: { channels: 'rgb' },
    keywords: ['zebra', 'clipping', 'überbelichtet', 'qc'],
    process: (ctx) => {
      const lo = ctx.p.n('lower');
      const hi = ctx.p.n('upper');
      const sw = Math.max(1, ctx.p.n('stripe') * ctx.scale);
      return perPixel(ctx, (px, x, y) => {
        const out = px[0] > hi || px[1] > hi || px[2] > hi ? 1 : px[0] < lo || px[1] < lo || px[2] < lo ? -1 : 0;
        if (!out) return;
        const on = Math.floor((x + y + ctx.frame * 2) / sw) % 2 === 0;
        const v = on ? (out > 0 ? 1 : 0.5) : 0;
        px[0] = v;
        px[1] = out > 0 ? 0 : v;
        px[2] = v;
      });
    },
  }),
  op({
    id: 'Expression',
    label: 'Expression',
    cat: 'Color',
    description: 'Pro Kanal eine Formel: Variablen r g b a x y u v width height frame t. Beispiel: r*2, a > 0.5 ? 1 : 0, sin(x/20).',
    inputs: ['input'],
    params: [txt('exprR', 'expr r', 'r'), txt('exprG', 'expr g', 'g'), txt('exprB', 'expr b', 'b'), txt('exprA', 'expr a', 'a')],
    common: { channels: 'rgba' },
    keywords: ['formel', 'expression', 'mathe', 'code'],
    process: (ctx) => {
      const vars = ['r', 'g', 'b', 'a', 'x', 'y', 'u', 'v', 'width', 'height', 'frame', 't'];
      const fns = (['exprR', 'exprG', 'exprB', 'exprA'] as const).map((key, c) => compileCached(ctx.p.s(key), vars, 'rgba'[c]).fn);
      const env: Record<string, number> = { width: ctx.w / ctx.scale, height: ctx.h / ctx.scale, frame: ctx.frame, t: ctx.time };
      return perPixel(ctx, (px, x, y) => {
        env.r = px[0];
        env.g = px[1];
        env.b = px[2];
        env.a = px[3];
        env.x = (x + 0.5) / ctx.scale;
        env.y = (y + 0.5) / ctx.scale;
        env.u = (x + 0.5) / ctx.w;
        env.v = (y + 0.5) / ctx.h;
        for (let c = 0; c < 4; c += 1) {
          const value = fns[c](env);
          px[c] = Number.isFinite(value) ? value : 0;
        }
      });
    },
  }),
];

export { LUMA, lumaWith, LUMA_OPTIONS };
