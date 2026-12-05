/**
 * 3D LUTs baked from the spectral film chain (spectral.ts): for the WebGL
 * shader / CPU reference of the effect and as .cube files for Resolve.
 */
import { createFilmChain, type FilmChain, type NegativeId } from './spectral.ts';

/** Scene exposure range of the LUT, in stops around 18 % grey. */
export const LUT_STOPS_MIN = -8;
export const LUT_STOPS_MAX = 6;
export const LUT_SIZE = 33;
/** The scene exposure (stops over grey) that stands for display white when the chain is used on display-referred footage. */
export const LUT_WHITE_STOPS = 2.5;
/** Table of the neutral scale handed to the shader: scene stops -> LUT coordinate. */
export const TONE_TABLE_MIN = LUT_STOPS_MIN;
export const TONE_TABLE_STEP = 0.25;
export const TONE_TABLE_SIZE = 57;

const ENCODE = 1 / 2.4;

export type FilmLut = {
  key: string;
  size: number;
  /**
   * size³ × 3 values (red fastest): display code values (gamma 2.4, signed:
   * out of gamut values stay negative), print black = 0, white exposure = 1.
   * Axes: the code value the neutral scale gives an exposure (0..top), so
   * neutrals sit on the diagonal and the nodes are spread evenly for the eye.
   */
  data: Float32Array;
  /** Upper end of the LUT axes (the code value of clear film, a little over 1). */
  top: number;
  /** Neutral luminance (display linear, clear film = 1) of the white exposure. */
  whiteScale: number;
  /** Scene stops that reproduce 18 % grey as 18 % grey. */
  greyStops: number;
  /** Neutral scale: scene stops -> LUT coordinate, TONE_TABLE_SIZE samples from TONE_TABLE_MIN. */
  toneTable: Float32Array;
  chain: FilmChain;
};

const cache = new Map<string, FilmLut>();

const LUMA = [0.2126729, 0.7151522, 0.072175];
const GAMUT_KNEE = 0.8;

/**
 * Film dyes reach colours outside the display gamut (cyan above all). Instead
 * of clipping the negative channel, the colour is pulled towards its own
 * luminance: untouched up to 80 % of the way to the gamut edge, then a smooth
 * knee that only reaches the edge for colours infinitely far outside.
 */
export function compressGamut(rgb: [number, number, number]): [number, number, number] {
  const y = LUMA[0] * rgb[0] + LUMA[1] * rgb[1] + LUMA[2] * rgb[2];
  if (y <= 1e-9) return [Math.max(0, rgb[0]), Math.max(0, rgb[1]), Math.max(0, rgb[2])];
  const distance = (y - Math.min(rgb[0], rgb[1], rgb[2])) / y;
  if (distance <= GAMUT_KNEE) return rgb;
  const room = 1 - GAMUT_KNEE;
  const scale = (GAMUT_KNEE + room * Math.tanh((distance - GAMUT_KNEE) / room)) / distance;
  return [y + (rgb[0] - y) * scale, y + (rgb[1] - y) * scale, y + (rgb[2] - y) * scale];
}

const signedPow = (value: number, exponent: number) => (value < 0 ? -Math.pow(-value, exponent) : Math.pow(value, exponent));

/**
 * Use of the chain on display-referred pictures: the black of the print
 * (D-max, about 0.03 % of clear film) becomes display black and the white
 * exposure (a white card, 2.5 stops over grey) becomes display white, per
 * channel, so 0 stays 0 and 1 stays 1. Out of gamut colours are compressed.
 */
export function displayNormalisation(chain: FilmChain, whiteStops = LUT_WHITE_STOPS) {
  const floor = 0.18 * Math.pow(2, LUT_STOPS_MIN);
  const black = chain.render([floor, floor, floor]);
  const blackY = chain.neutral(LUT_STOPS_MIN);
  const whiteScale = chain.neutral(whiteStops);
  const limit = chain.neutral(LUT_STOPS_MAX);
  /** Display linear (white = 1) -> scene stops that reproduce it on the neutral scale. */
  const sceneStops = (linear: number) =>
    Math.min(LUT_STOPS_MAX, Math.max(LUT_STOPS_MIN, chain.neutralInverse(Math.min(limit, blackY + Math.max(0, linear) * (whiteScale - blackY)))));
  /** Scene stops -> display code value (gamma 2.4) of the neutral scale. */
  const neutralCode = (stops: number) => Math.pow(Math.max(0, (Math.min(limit, chain.neutral(stops)) - blackY) / (whiteScale - blackY)), ENCODE);
  const display = (out: ArrayLike<number>): [number, number, number] =>
    compressGamut([(out[0] - black[0]) / (whiteScale - black[0]), (out[1] - black[1]) / (whiteScale - black[1]), (out[2] - black[2]) / (whiteScale - black[2])]);
  return { black, blackY, whiteScale, top: neutralCode(LUT_STOPS_MAX), greyStops: sceneStops(0.18), sceneStops, neutralCode, display };
}

/** Bakes (and caches) the LUT of one negative on the 2383 print. `neutralise` is quantised to quarters. */
export function getFilmLut(negative: NegativeId, neutralise: number, size = LUT_SIZE): FilmLut {
  const amount = Math.round(Math.min(1, Math.max(0, neutralise)) * 4) / 4;
  const key = `film-lut:${negative}:n${amount}:s${size}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const chain = createFilmChain({ negative, neutralise: amount });
  const norm = displayNormalisation(chain);
  const { whiteScale, greyStops, top } = norm;

  const toneTable = new Float32Array(TONE_TABLE_SIZE);
  for (let i = 0; i < TONE_TABLE_SIZE; i += 1) toneTable[i] = norm.neutralCode(TONE_TABLE_MIN + i * TONE_TABLE_STEP);

  const data = new Float32Array(size * size * size * 3);
  const axis = new Float64Array(size);
  for (let i = 0; i < size; i += 1) axis[i] = 0.18 * Math.pow(2, norm.sceneStops(Math.pow((i / (size - 1)) * top, 2.4)));
  let o = 0;
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        const out = norm.display(chain.render([axis[r], axis[g], axis[b]]));
        data[o] = signedPow(out[0], ENCODE);
        data[o + 1] = signedPow(out[1], ENCODE);
        data[o + 2] = signedPow(out[2], ENCODE);
        o += 3;
      }
    }
  }
  const lut: FilmLut = { key, size, data, top, whiteScale, greyStops, toneTable, chain };
  cache.set(key, lut);
  return lut;
}

/** Scene stops -> LUT coordinate through the tone table (linear interpolation, clamped). */
export function toneCoordinate(table: ArrayLike<number>, stops: number): number {
  const f = Math.min(TONE_TABLE_SIZE - 1, Math.max(0, (stops - TONE_TABLE_MIN) / TONE_TABLE_STEP));
  const i = Math.min(TONE_TABLE_SIZE - 2, Math.floor(f));
  return table[i] + (table[i + 1] - table[i]) * (f - i);
}

/**
 * LUT coordinate of one channel of a display-referred picture.
 * `stops`: display linear stops around 0.18. `filmTone` 0 keeps the tonal
 * scale of the source (the coordinate is its own code value), 1 exposes the
 * film with it (negative + print contrast). 18 % grey is the same in both.
 */
export function filmCoordinate(lut: Pick<FilmLut, 'toneTable' | 'greyStops' | 'top'>, stops: number, filmTone: number): number {
  const keep = Math.pow(0.18 * Math.pow(2, stops), ENCODE);
  const film = toneCoordinate(lut.toneTable, stops + lut.greyStops);
  return Math.min(lut.top, Math.max(0, keep + (film - keep) * filmTone));
}

/**
 * Tetrahedral lookup: LUT coordinates per channel -> display linear (print
 * black = 0, white exposure = 1). Tetrahedral, not trilinear: a neutral then
 * only reads the two nodes on the grey diagonal and stays exactly neutral.
 */
export function sampleFilmLut(lut: Pick<FilmLut, 'data' | 'size' | 'top'>, coordinate: ArrayLike<number>): [number, number, number] {
  const { data, size } = lut;
  const scale = (size - 1) / lut.top;
  const p = [0, 1, 2].map((c) => Math.min(size - 1, Math.max(0, coordinate[c] * scale)));
  const i = p.map((v) => Math.min(size - 2, Math.floor(v)));
  const f = p.map((v, c) => v - i[c]);
  // Walk from the lower corner to the upper one along the axes in falling order of the fractions.
  const order = f[0] >= f[1] ? (f[1] >= f[2] ? [0, 1, 2] : f[0] >= f[2] ? [0, 2, 1] : [2, 0, 1]) : f[0] >= f[2] ? [1, 0, 2] : f[1] >= f[2] ? [1, 2, 0] : [2, 1, 0];
  const weights = [1 - f[order[0]], f[order[0]] - f[order[1]], f[order[1]] - f[order[2]], f[order[2]]];
  const corner = [i[0], i[1], i[2]];
  const out: [number, number, number] = [0, 0, 0];
  for (let step = 0; step < 4; step += 1) {
    if (step > 0) corner[order[step - 1]] += 1;
    const at = ((corner[2] * size + corner[1]) * size + corner[0]) * 3;
    out[0] += weights[step] * data[at];
    out[1] += weights[step] * data[at + 1];
    out[2] += weights[step] * data[at + 2];
  }
  return [Math.pow(Math.max(0, out[0]), 2.4), Math.pow(Math.max(0, out[1]), 2.4), Math.pow(Math.max(0, out[2]), 2.4)];
}

/**
 * The LUT as a single channel 2D texture for the FX engine (R32F, nearest):
 * width = size², height = size × 3; texel (r + size·g, b + size·channel).
 */
export function packFilmLut(lut: Pick<FilmLut, 'size' | 'data'>): { width: number; height: number; data: Float32Array } {
  const { size, data } = lut;
  const width = size * size;
  const packed = new Float32Array(width * size * 3);
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        const at = ((b * size + g) * size + r) * 3;
        for (let c = 0; c < 3; c += 1) packed[(b + size * c) * width + r + size * g] = data[at + c];
      }
    }
  }
  return { width, height: size * 3, data: packed };
}

// ---------------------------------------------------------------------------
// .cube files.

export type CubeInput = 'rec709-g24' | 'logc3-awg3' | 'cineon-rec709';
export type CubeOutput = 'rec709-g24' | 'p3d65-g26';

export type CubeOptions = {
  title: string;
  negative: NegativeId;
  input: CubeInput;
  output: CubeOutput;
  size?: number;
  /** 0 = keep the tonal scale of the source (film colour only), 1 = full negative + print contrast. Display-referred input only. */
  filmTone?: number;
  neutralise?: number;
  /** Printer lights (R, G, B sensitive print layers), log exposure; + = less of that colour. */
  printerLights?: [number, number, number];
  /** Display linear grey for scene-referred inputs (default: the laboratory aim). */
  greyOut?: number;
  /** Colour balance of the exposure in stops per channel (R, G, B), e.g. [0.04, 0, -0.05] for a little warmth. */
  balanceStops?: [number, number, number];
  comments?: string[];
};

const AWG3_TO_REC709 = [
  [1.617523, -0.537287, -0.080237],
  [-0.070573, 1.334613, -0.26404],
  [-0.021102, -0.226954, 1.248056],
];

export function logC3ToLinear(value: number): number {
  const cut = 0.010591;
  const a = 5.555556;
  const b = 0.052272;
  const c = 0.24719;
  const d = 0.385537;
  const e = 5.367655;
  const f = 0.092809;
  return value > e * cut + f ? (Math.pow(10, (value - d) / c) - b) / a : (value - f) / e;
}
export function linearToLogC3(value: number): number {
  const cut = 0.010591;
  return value > cut ? 0.24719 * Math.log10(5.555556 * value + 0.052272) + 0.385537 : 5.367655 * value + 0.092809;
}
/** Cineon printing density code (0..1 of 10 bit): 685 = 90 % white, 0.002 density per code, negative gamma 0.6. */
export const cineonToLinear = (value: number) => 0.9 * Math.pow(10, (value * 1023 - 685) / 300);
export const linearToCineon = (value: number) => (685 + 300 * Math.log10(Math.max(value, 1e-6) / 0.9)) / 1023;

/** Text of a .cube 3D LUT (red fastest, as Resolve expects). */
export function buildCube(options: CubeOptions): string {
  const size = options.size ?? 65;
  const displayReferred = options.input === 'rec709-g24';
  const tone = displayReferred ? Math.min(1, Math.max(0, options.filmTone ?? 0.3)) : 1;
  const chain = createFilmChain({
    negative: options.negative,
    neutralise: options.neutralise ?? (displayReferred ? 1 : 0),
    printerLights: options.printerLights,
    greyOut: options.greyOut,
    gamut: options.output === 'p3d65-g26' ? 'p3d65' : 'rec709',
  });
  const norm = displayNormalisation(chain);
  const encode = options.output === 'p3d65-g26' ? 1 / 2.6 : 1 / 2.4;

  const lines = [`TITLE "${options.title}"`, ...(options.comments ?? []).map((line) => `# ${line}`), `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0', ''];
  const scene = [0, 0, 0];
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        const code = [r / (size - 1), g / (size - 1), b / (size - 1)];
        if (displayReferred) {
          for (let c = 0; c < 3; c += 1) {
            const stops = Math.log2(Math.max(Math.pow(code[c], 2.4), 1e-9) / 0.18);
            const coordinate = code[c] + (norm.neutralCode(stops + norm.greyStops) - code[c]) * tone;
            scene[c] = 0.18 * Math.pow(2, norm.sceneStops(Math.pow(coordinate, 2.4)));
          }
        } else if (options.input === 'logc3-awg3') {
          const awg = code.map(logC3ToLinear);
          for (let c = 0; c < 3; c += 1) scene[c] = AWG3_TO_REC709[c][0] * awg[0] + AWG3_TO_REC709[c][1] * awg[1] + AWG3_TO_REC709[c][2] * awg[2];
        } else {
          for (let c = 0; c < 3; c += 1) scene[c] = cineonToLinear(code[c]);
        }
        if (options.balanceStops) for (let c = 0; c < 3; c += 1) scene[c] *= Math.pow(2, options.balanceStops[c]);
        const out = displayReferred ? norm.display(chain.render(scene)) : compressGamut(chain.render(scene));
        lines.push(out.map((v) => Math.pow(Math.min(1, Math.max(0, v)), encode).toFixed(5)).join(' '));
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
