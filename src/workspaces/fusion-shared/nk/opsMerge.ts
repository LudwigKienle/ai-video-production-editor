/** Channel, Merge and Keyer nodes. Merge math follows Nuke's documented formulas (A, B premultiplied; a, b their alphas). */
import { blank, cloneImg, luma, premult, unpremult, type FImg } from './image.ts';
import { bool, clamp01, en, f, op, smoothstep, txt, vec } from './helpers.ts';
import { compileCached } from './expression.ts';
import { rgbToHsv } from './opsColor.ts';
import type { NkContext, NkOpDef } from './types.ts';

// ---------------------------------------------------------------- merge math

export const MERGE_OPERATIONS = [
  'over', 'under', 'plus', 'screen', 'multiply', 'in', 'out', 'atop', 'xor', 'stencil', 'mask', 'matte',
  'min', 'max', 'difference', 'minus', 'from', 'divide', 'average', 'hypot', 'geometric',
  'color-burn', 'color-dodge', 'hard-light', 'soft-light', 'overlay', 'exclusion',
  'conjoint-over', 'disjoint-over', 'copy',
] as const;
export type MergeOperation = (typeof MERGE_OPERATIONS)[number];

export const MERGE_FORMULAS: Record<MergeOperation, string> = {
  over: 'A + B·(1−a)',
  under: 'A·(1−b) + B',
  plus: 'A + B',
  screen: 'A + B − A·B (wenn A, B in 0…1, sonst max)',
  multiply: 'A·B',
  in: 'A·b',
  out: 'A·(1−b)',
  atop: 'A·b + B·(1−a)',
  xor: 'A·(1−b) + B·(1−a)',
  stencil: 'B·(1−a)',
  mask: 'B·a',
  matte: 'A·a + B·(1−a)  (für nicht vormultipliziertes A)',
  min: 'min(A, B)',
  max: 'max(A, B)',
  difference: '|A − B|',
  minus: 'A − B',
  from: 'B − A',
  divide: 'A / B',
  average: '(A + B) / 2',
  hypot: '√(A² + B²)',
  geometric: '2·A·B / (A + B)',
  'color-burn': 'B abdunkeln: 1 − (1 − B)/A',
  'color-dodge': 'B aufhellen: B / (1 − A)',
  'hard-light': 'A < 0.5 ? multiply : screen',
  'soft-light': 'A·B < 1 ? B·(2A + B·(1 − A·B)) : 2·A·B',
  overlay: 'B < 0.5 ? multiply : screen',
  exclusion: 'A + B − 2·A·B',
  'conjoint-over': 'a > b ? A : A + B·(1−a)/b',
  'disjoint-over': 'a + b < 1 ? A + B : A + B·(1−a)/b',
  copy: 'A',
};

/** One channel of a Nuke merge. A/B = channel values, a/b = alphas. */
export function mergeValue(opName: MergeOperation, A: number, B: number, a: number, b: number): number {
  switch (opName) {
    case 'over':
      return A + B * (1 - a);
    case 'under':
      return A * (1 - b) + B;
    case 'plus':
      return A + B;
    case 'screen':
      return A >= 0 && A <= 1 && B >= 0 && B <= 1 ? A + B - A * B : Math.max(A, B);
    case 'multiply':
      return A < 0 && B < 0 ? A : A * B;
    case 'in':
      return A * b;
    case 'out':
      return A * (1 - b);
    case 'atop':
      return A * b + B * (1 - a);
    case 'xor':
      return A * (1 - b) + B * (1 - a);
    case 'stencil':
      return B * (1 - a);
    case 'mask':
      return B * a;
    case 'matte':
      return A * a + B * (1 - a);
    case 'min':
      return Math.min(A, B);
    case 'max':
      return Math.max(A, B);
    case 'difference':
      return Math.abs(A - B);
    case 'minus':
      return A - B;
    case 'from':
      return B - A;
    case 'divide':
      return A < 0 && B < 0 ? 0 : B === 0 ? 0 : A / B;
    case 'average':
      return (A + B) / 2;
    case 'hypot':
      return Math.sqrt(A * A + B * B);
    case 'geometric':
      return A + B === 0 ? 0 : (2 * A * B) / (A + B);
    case 'color-burn':
      return A <= 0 ? 0 : 1 - (1 - B) / A;
    case 'color-dodge':
      return A >= 1 ? (B > 0 ? 1e9 : 0) : B / (1 - A);
    case 'hard-light':
      return A < 0.5 ? 2 * A * B : 1 - 2 * (1 - A) * (1 - B);
    case 'soft-light':
      return A * B < 1 ? B * (2 * A + B * (1 - A * B)) : 2 * A * B;
    case 'overlay':
      return B < 0.5 ? 2 * A * B : 1 - 2 * (1 - A) * (1 - B);
    case 'exclusion':
      return A + B - 2 * A * B;
    case 'conjoint-over':
      return a > b ? A : b === 0 ? A + B : A + (B * (1 - a)) / b;
    case 'disjoint-over':
      return a + b < 1 ? A + B : b === 0 ? A : A + (B * (1 - a)) / b;
    case 'copy':
      return A;
    default:
      return A + B * (1 - a);
  }
}

/** Full-frame merge of A onto B. `aChannels` limits what A contributes (Nuke "A channels"). */
export function mergeImages(opName: MergeOperation, A: FImg | null, B: FImg | null, w: number, h: number, aChannels = 'rgba', alphaMasking = false): FImg {
  const out = blank(w, h);
  const ad = A?.d;
  const bd = B?.d;
  const o = out.d;
  const useRgb = aChannels === 'rgba' || aChannels === 'rgb';
  const useAlpha = aChannels === 'rgba' || aChannels === 'alpha';
  for (let i = 0; i < o.length; i += 4) {
    const a = ad && useAlpha ? ad[i + 3] : 0;
    const b = bd ? bd[i + 3] : 0;
    for (let c = 0; c < 3; c += 1) o[i + c] = mergeValue(opName, ad && useRgb ? ad[i + c] : 0, bd ? bd[i + c] : 0, a, b);
    // Alpha masking: keep B's alpha where it is solid, so ops like plus don't push alpha over 1.
    o[i + 3] = alphaMasking ? a + b - a * b : mergeValue(opName, a, b, a, b);
  }
  return out;
}

// ---------------------------------------------------------------- channel helpers

const SHUFFLE_SOURCES = ['r', 'g', 'b', 'a', '0', '1', 'A.r', 'A.g', 'A.b', 'A.a', 'lum', 'A.lum'];
const SHUFFLE_OPTIONS = SHUFFLE_SOURCES.map((value) => ({ value, label: value === '0' ? 'black (0)' : value === '1' ? 'white (1)' : value === 'lum' ? 'luminance' : value === 'A.lum' ? 'A luminance' : value.startsWith('A.') ? `A ${value.slice(2)}` : `in ${value}` }));
const CHANNEL_SINGLE = [
  { value: 'r', label: 'rgba.red' },
  { value: 'g', label: 'rgba.green' },
  { value: 'b', label: 'rgba.blue' },
  { value: 'a', label: 'rgba.alpha' },
];
const chIndex = (name: string) => ({ r: 0, g: 1, b: 2, a: 3 })[name as 'r'] ?? 3;

function shuffleRead(src: string, i: number, B: Float32Array, A: Float32Array | null): number {
  const pick = (d: Float32Array | null, ch: string) => {
    if (!d) return 0;
    if (ch === 'lum') return luma(d[i], d[i + 1], d[i + 2]);
    return d[i + chIndex(ch)];
  };
  if (src === '0') return 0;
  if (src === '1') return 1;
  if (src.startsWith('A.')) return pick(A, src.slice(2));
  return pick(B, src);
}

const CHANNEL_MERGE_OPS = ['union', 'intersect', 'plus', 'minus', 'absminus', 'from', 'multiply', 'divide', 'max', 'min', 'stencil', 'in', 'out', 'over'];
function channelMergeValue(opName: string, A: number, B: number): number {
  switch (opName) {
    case 'union':
      return A + B - A * B;
    case 'intersect':
    case 'multiply':
      return A * B;
    case 'plus':
      return A + B;
    case 'minus':
      return A - B;
    case 'absminus':
      return Math.abs(A - B);
    case 'from':
      return B - A;
    case 'divide':
      return B === 0 ? 0 : A / B;
    case 'max':
      return Math.max(A, B);
    case 'min':
      return Math.min(A, B);
    case 'stencil':
      return B * (1 - A);
    case 'in':
      return B * A;
    case 'out':
      return A * (1 - B);
    case 'over':
      return A + B * (1 - A);
    default:
      return A + B - A * B;
  }
}

// ---------------------------------------------------------------- keyer helpers

const screenColorDistance = (r: number, g: number, b: number, sr: number, sg: number, sb: number) => {
  // Chroma distance (luminance removed) so shadows on the screen still key.
  const l = luma(r, g, b);
  const sl = luma(sr, sg, sb) || 1e-6;
  const k = l / sl;
  return Math.hypot(r - sr * k, g - sg * k, b - sb * k) / Math.max(1e-6, l + 0.05);
};

function despillPixel(px: Float32Array, screen: 'green' | 'blue', method: string, amount: number): number {
  const s = screen === 'green' ? 1 : 2;
  const o1 = screen === 'green' ? 0 : 0;
  const o2 = screen === 'green' ? 2 : 1;
  const limit = method === 'limit to red' ? px[0] : method === 'limit to max' ? Math.max(px[o1], px[o2]) : method === 'double average' ? (2 * px[o1] + px[o2]) / 3 : (px[o1] + px[o2]) / 2;
  const spill = Math.max(0, px[s] - limit);
  px[s] -= spill * amount;
  return spill;
}

const mapBlack = (ctx: NkContext, port: 'input' | 'a') => ctx.inputOrBlack(port);

// ---------------------------------------------------------------- ops

const AB = { input: 'B', a: 'A' } as const;

const mergePresetDescription = (opName: MergeOperation) => `Merge2 mit operation ${opName}: ${MERGE_FORMULAS[opName]}`;

export const MERGE_OPS: NkOpDef[] = [
  // ------------------------------------------------ Channel
  op({
    id: 'Shuffle',
    label: 'Shuffle',
    cat: 'Channel',
    description: 'Kanäle neu verteilen: jeder Ausgangskanal aus r/g/b/a, 0, 1, Luminanz – vom Eingang oder vom A-Eingang.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'in', a: 'A' },
    params: [en('outR', 'red ←', 'r', SHUFFLE_OPTIONS), en('outG', 'green ←', 'g', SHUFFLE_OPTIONS), en('outB', 'blue ←', 'b', SHUFFLE_OPTIONS), en('outA', 'alpha ←', 'a', SHUFFLE_OPTIONS)],
    common: { channels: 'rgba', mask: false },
    keywords: ['kanal', 'channel', 'shufflecopy', 'swap', 'alpha'],
    process: (ctx) => {
      const B = mapBlack(ctx, 'input').d;
      const A = ctx.input('a')?.d ?? null;
      const srcs = ['outR', 'outG', 'outB', 'outA'].map((key) => ctx.p.s(key));
      const out = blank(ctx.w, ctx.h);
      for (let i = 0; i < out.d.length; i += 4) for (let c = 0; c < 4; c += 1) out.d[i + c] = shuffleRead(srcs[c], i, B, A);
      return out;
    },
  }),
  op({
    id: 'ShuffleCopy',
    label: 'ShuffleCopy',
    cat: 'Channel',
    description: 'Wie Shuffle, Voreinstellung: RGB vom Eingang, Alpha aus A (klassisch: Matte an ein Bild hängen).',
    inputs: ['input', 'a'],
    inputLabels: { input: 'in', a: 'A' },
    params: [en('outR', 'red ←', 'r', SHUFFLE_OPTIONS), en('outG', 'green ←', 'g', SHUFFLE_OPTIONS), en('outB', 'blue ←', 'b', SHUFFLE_OPTIONS), en('outA', 'alpha ←', 'A.a', SHUFFLE_OPTIONS)],
    common: { channels: 'rgba', mask: false },
    keywords: ['kanal', 'alpha kopieren', 'matte'],
    process: (ctx) => {
      const B = mapBlack(ctx, 'input').d;
      const A = ctx.input('a')?.d ?? null;
      const srcs = ['outR', 'outG', 'outB', 'outA'].map((key) => ctx.p.s(key));
      const out = blank(ctx.w, ctx.h);
      for (let i = 0; i < out.d.length; i += 4) for (let c = 0; c < 4; c += 1) out.d[i + c] = shuffleRead(srcs[c], i, B, A);
      return out;
    },
  }),
  op({
    id: 'Copy',
    label: 'Copy',
    cat: 'Channel',
    description: 'Kopiert Kanäle von A nach B (Standard: A.alpha → alpha). Das Ergebnis ist NICHT vormultipliziert – danach Premult!',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [en('from0', 'copy from A', 'a', CHANNEL_SINGLE), en('to0', 'to', 'a', CHANNEL_SINGLE), en('from1', 'copy from A (2)', 'none', [{ value: 'none', label: 'none' }, ...CHANNEL_SINGLE]), en('to1', 'to (2)', 'r', CHANNEL_SINGLE)],
    common: { channels: 'rgba' },
    keywords: ['alpha', 'matte', 'kanal kopieren', 'copy alpha'],
    process: (ctx) => {
      const out = cloneImg(mapBlack(ctx, 'input'));
      const A = ctx.input('a');
      const pairs = [
        [ctx.p.s('from0'), ctx.p.s('to0')],
        [ctx.p.s('from1'), ctx.p.s('to1')],
      ].filter(([from]) => from !== 'none');
      for (let i = 0; i < out.d.length; i += 4) for (const [from, to] of pairs) out.d[i + chIndex(to)] = A ? A.d[i + chIndex(from)] : 0;
      return out;
    },
  }),
  op({
    id: 'ChannelMerge',
    label: 'ChannelMerge',
    cat: 'Channel',
    description: 'Verknüpft einen Kanal von A mit einem Kanal von B (union, intersect, stencil …) – Masken kombinieren.',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [en('aChannel', 'A channel', 'a', CHANNEL_SINGLE), en('operation', 'operation', 'union', CHANNEL_MERGE_OPS), en('bChannel', 'B channel', 'a', CHANNEL_SINGLE), en('output', 'output', 'a', CHANNEL_SINGLE)],
    common: { mask: true },
    keywords: ['maske kombinieren', 'matte', 'union', 'intersect'],
    process: (ctx) => {
      const out = cloneImg(mapBlack(ctx, 'input'));
      const A = ctx.inputOrBlack('a').d;
      const ac = chIndex(ctx.p.s('aChannel'));
      const bc = chIndex(ctx.p.s('bChannel'));
      const oc = chIndex(ctx.p.s('output'));
      const opName = ctx.p.s('operation');
      for (let i = 0; i < out.d.length; i += 4) out.d[i + oc] = channelMergeValue(opName, A[i + ac], out.d[i + bc]);
      return out;
    },
  }),
  op({
    id: 'Remove',
    label: 'Remove',
    cat: 'Channel',
    description: 'Setzt Kanäle auf 0 (remove) oder behält nur die gewählten (keep).',
    inputs: ['input'],
    params: [en('operation', 'operation', 'remove', ['remove', 'keep']), en('which', 'channels', 'alpha', ['rgba', 'rgb', 'alpha', 'red', 'green', 'blue'])],
    common: { mask: false },
    keywords: ['kanal löschen', 'alpha entfernen'],
    process: (ctx) => {
      const out = cloneImg(mapBlack(ctx, 'input'));
      const which = ctx.p.s('which');
      const sel = which === 'rgba' ? [1, 1, 1, 1] : which === 'rgb' ? [1, 1, 1, 0] : which === 'alpha' ? [0, 0, 0, 1] : which === 'red' ? [1, 0, 0, 0] : which === 'green' ? [0, 1, 0, 0] : [0, 0, 1, 0];
      const keep = ctx.p.s('operation') === 'keep';
      for (let i = 0; i < out.d.length; i += 4) for (let c = 0; c < 4; c += 1) if (keep ? !sel[c] : sel[c]) out.d[i + c] = 0;
      return out;
    },
  }),

  // ------------------------------------------------ Merge
  op({
    id: 'Merge2',
    label: 'Merge',
    cat: 'Merge',
    description: 'Nuke-Merge in Float: A (Vordergrund) auf B mit allen Operationen (over, plus, screen, in, out, stencil, …).',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [
      en('operation', 'operation', 'over', MERGE_OPERATIONS.map((value) => ({ value, label: value }))),
      en('aChannels', 'A channels', 'rgba', ['rgba', 'rgb', 'alpha', 'none']),
      bool('alphaMasking', 'alpha masking', false, 'Alpha = a + b − a·b statt der Operation (verhindert Alpha > 1 bei plus/screen).'),
    ],
    common: { channels: 'rgba' },
    keywords: ['merge', 'composite', 'over', 'zusammenfügen', 'mischen', 'plus', 'screen'],
    process: (ctx) => mergeImages(ctx.p.s('operation') as MergeOperation, ctx.input('a'), ctx.input('input'), ctx.w, ctx.h, ctx.p.s('aChannels'), ctx.p.b('alphaMasking')),
  }),
  op({
    id: 'KeyMix',
    label: 'KeyMix',
    cat: 'Merge',
    description: 'Blendet zwischen B und A über den mask-Eingang: B·(1−m) + A·m (ohne Premult-Annahmen).',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [],
    common: { channels: 'rgba' },
    keywords: ['maske', 'überblenden', 'keymix'],
    process: (ctx) => ctx.inputOrBlack('a'),
  }),
  op({
    id: 'Dissolve',
    label: 'Dissolve',
    cat: 'Merge',
    description: 'Überblendung B → A über „which“ (0 = B, 1 = A).',
    inputs: ['input', 'a'],
    inputLabels: { input: '0', a: '1' },
    params: [f('which', 'which', 0.5, 0, 1)],
    common: { channels: 'rgba', mask: false },
    keywords: ['überblenden', 'crossfade', 'mix'],
    process: (ctx) => {
      const B = mapBlack(ctx, 'input').d;
      const A = ctx.inputOrBlack('a').d;
      const t = clamp01(ctx.p.n('which'));
      const out = blank(ctx.w, ctx.h);
      for (let i = 0; i < out.d.length; i += 1) out.d[i] = B[i] + (A[i] - B[i]) * t;
      return out;
    },
  }),
  op({
    id: 'Blend',
    label: 'Blend',
    cat: 'Merge',
    description: 'Gewichteter Mittelwert von B und A.',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [f('weightB', 'weight B', 1, 0, 4), f('weightA', 'weight A', 1, 0, 4)],
    common: { channels: 'rgba', mask: false },
    process: (ctx) => {
      const B = mapBlack(ctx, 'input').d;
      const A = ctx.inputOrBlack('a').d;
      const wb = ctx.p.n('weightB');
      const wa = ctx.p.n('weightA');
      const sum = wa + wb || 1;
      const out = blank(ctx.w, ctx.h);
      for (let i = 0; i < out.d.length; i += 1) out.d[i] = (B[i] * wb + A[i] * wa) / sum;
      return out;
    },
  }),
  op({
    id: 'AddMix',
    label: 'AddMix',
    cat: 'Merge',
    description: 'Über-Komposit mit getrennten Gewichten: A·gainA + B·(1 − a·bAlphaWeight)·gainB – weiche Additive Kanten (z. B. Haare, Rauch).',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [f('gainA', 'A gain', 1, 0, 4), f('gainB', 'B gain', 1, 0, 4), f('alphaWeight', 'A-alpha weight on B', 1, 0, 1)],
    common: { channels: 'rgba' },
    process: (ctx) => {
      const B = mapBlack(ctx, 'input').d;
      const A = ctx.inputOrBlack('a').d;
      const ga = ctx.p.n('gainA');
      const gb = ctx.p.n('gainB');
      const aw = ctx.p.n('alphaWeight');
      const out = blank(ctx.w, ctx.h);
      for (let i = 0; i < out.d.length; i += 4) {
        const k = 1 - A[i + 3] * aw;
        for (let c = 0; c < 4; c += 1) out.d[i + c] = A[i + c] * ga + B[i + c] * k * gb;
      }
      return out;
    },
  }),
  op({
    id: 'Switch',
    label: 'Switch',
    cat: 'Merge',
    description: 'Wählt einen Eingang (0 = B, 1 = A) – Varianten umschalten.',
    inputs: ['input', 'a'],
    inputLabels: { input: '0', a: '1' },
    params: [{ t: 'i', key: 'which', label: 'which', def: 0, min: 0, max: 1 }],
    common: { mask: false },
    process: (ctx) => cloneImg(Math.round(ctx.p.n('which')) >= 1 ? ctx.inputOrBlack('a') : ctx.inputOrBlack('input')),
  }),
  op({
    id: 'Premult',
    label: 'Premult',
    cat: 'Merge',
    description: 'RGB × Alpha. Macht ein „straight“-Bild (z. B. nach Copy-Alpha oder Unpremult) bereit für Merge over.',
    inputs: ['input'],
    params: [],
    common: { channels: 'rgb', mask: false },
    keywords: ['vormultiplizieren', 'premultiply', 'alpha'],
    process: (ctx) => premult(mapBlack(ctx, 'input')),
  }),
  op({
    id: 'Unpremult',
    label: 'Unpremult',
    cat: 'Merge',
    description: 'RGB ÷ Alpha (wo Alpha ≠ 0). Vor Farbkorrekturen, danach wieder Premult.',
    inputs: ['input'],
    params: [],
    common: { channels: 'rgb', mask: false },
    keywords: ['unpremultiply', 'divide', 'alpha', 'straight'],
    process: (ctx) => unpremult(mapBlack(ctx, 'input')),
  }),
  op({
    id: 'MergeExpression',
    label: 'MergeExpression',
    cat: 'Merge',
    description: 'Eigene Merge-Formel pro Kanal: Ar Ag Ab Aa (A) und Br Bg Bb Ba (B), x y u v frame. Beispiel: Ar*Aa + Br*(1-Aa).',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [txt('exprR', 'expr r', 'Ar + Br*(1-Aa)'), txt('exprG', 'expr g', 'Ag + Bg*(1-Aa)'), txt('exprB', 'expr b', 'Ab + Bb*(1-Aa)'), txt('exprA', 'expr a', 'Aa + Ba*(1-Aa)')],
    common: { channels: 'rgba' },
    keywords: ['formel', 'expression', 'merge'],
    process: (ctx) => {
      const vars = ['Ar', 'Ag', 'Ab', 'Aa', 'Br', 'Bg', 'Bb', 'Ba', 'x', 'y', 'u', 'v', 'frame', 't'];
      const fns = (['exprR', 'exprG', 'exprB', 'exprA'] as const).map((key, c) => compileCached(ctx.p.s(key), vars, `B${'rgba'[c]}`).fn);
      const B = mapBlack(ctx, 'input').d;
      const A = ctx.inputOrBlack('a').d;
      const out = blank(ctx.w, ctx.h);
      const env: Record<string, number> = { frame: ctx.frame, t: ctx.time };
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const i = (y * ctx.w + x) * 4;
          env.Ar = A[i];
          env.Ag = A[i + 1];
          env.Ab = A[i + 2];
          env.Aa = A[i + 3];
          env.Br = B[i];
          env.Bg = B[i + 1];
          env.Bb = B[i + 2];
          env.Ba = B[i + 3];
          env.x = (x + 0.5) / ctx.scale;
          env.y = (y + 0.5) / ctx.scale;
          env.u = (x + 0.5) / ctx.w;
          env.v = (y + 0.5) / ctx.h;
          for (let c = 0; c < 4; c += 1) {
            const value = fns[c](env);
            out.d[i + c] = Number.isFinite(value) ? value : 0;
          }
        }
      return out;
    },
  }),
  op({
    id: 'CopyRectangle',
    label: 'CopyRectangle',
    cat: 'Merge',
    description: 'Ersetzt B innerhalb eines Rechtecks durch A (weiche Kante möglich).',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [f('x', 'x', 0.25, -1, 2, 0.001), f('y', 'y', 0.25, -1, 2, 0.001), f('r', 'r', 0.75, -1, 2, 0.001), f('t', 't (unten)', 0.75, -1, 2, 0.001), f('softness', 'softness', 0, 0, 500, 0.5, 'px')],
    common: { channels: 'rgba' },
    process: (ctx) => {
      const B = mapBlack(ctx, 'input');
      const A = ctx.inputOrBlack('a').d;
      const out = cloneImg(B);
      const x0 = ctx.p.n('x') * ctx.w;
      const y0 = ctx.p.n('y') * ctx.h;
      const x1 = ctx.p.n('r') * ctx.w;
      const y1 = ctx.p.n('t') * ctx.h;
      const soft = Math.max(0.5, ctx.p.n('softness') * ctx.scale);
      const edge = (v: number, lo: number, hi: number) => clamp01((v - lo) / soft + 0.5) * clamp01((hi - v) / soft + 0.5);
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const m = edge(x + 0.5, Math.min(x0, x1), Math.max(x0, x1)) * edge(y + 0.5, Math.min(y0, y1), Math.max(y0, y1));
          if (m <= 0) continue;
          const i = (y * ctx.w + x) * 4;
          for (let c = 0; c < 4; c += 1) out.d[i + c] += (A[i + c] - out.d[i + c]) * m;
        }
      return out;
    },
  }),

  // ------------------------------------------------ Keyer
  op({
    id: 'Keyer',
    label: 'Keyer',
    cat: 'Keyer',
    description: 'Zieht ein Alpha aus Luminanz, einem Kanal, Sättigung oder Green/Blue-Screen-Differenz. range = A B C D (weich unten … weich oben).',
    inputs: ['input'],
    params: [
      en('operation', 'operation', 'luminance key', ['luminance key', 'red keyer', 'green keyer', 'blue keyer', 'alpha keyer', 'saturation key', 'min keyer', 'max keyer', 'greenscreen keyer', 'bluescreen keyer']),
      f('A', 'range A (low soft)', 0, -1, 2, 0.001),
      f('B', 'range B (low)', 0.5, -1, 2, 0.001),
      f('C', 'range C (high)', 1, -1, 4, 0.001),
      f('D', 'range D (high soft)', 1, -1, 4, 0.001),
    ],
    common: { channels: 'alpha' },
    keywords: ['luma key', 'lumakey', 'matte', 'alpha aus helligkeit', 'key'],
    process: (ctx) => {
      const opName = ctx.p.s('operation');
      const A = ctx.p.n('A');
      const B = Math.max(A, ctx.p.n('B'));
      const C = Math.max(B, ctx.p.n('C'));
      const D = Math.max(C, ctx.p.n('D'));
      const src = mapBlack(ctx, 'input');
      const out = cloneImg(src);
      const d = out.d;
      for (let i = 0; i < d.length; i += 4) {
        const a0 = d[i + 3];
        const inv = a0 > 0 ? 1 / a0 : 0;
        const r = d[i] * inv;
        const g = d[i + 1] * inv;
        const b = d[i + 2] * inv;
        let v: number;
        switch (opName) {
          case 'red keyer':
            v = r;
            break;
          case 'green keyer':
            v = g;
            break;
          case 'blue keyer':
            v = b;
            break;
          case 'alpha keyer':
            v = a0;
            break;
          case 'saturation key':
            v = rgbToHsv(r, g, b)[1];
            break;
          case 'min keyer':
            v = Math.min(r, g, b);
            break;
          case 'max keyer':
            v = Math.max(r, g, b);
            break;
          case 'greenscreen keyer':
            v = 1 - (g - Math.max(r, b));
            break;
          case 'bluescreen keyer':
            v = 1 - (b - Math.max(r, g));
            break;
          default:
            v = luma(r, g, b);
        }
        const low = A === B ? (v >= B ? 1 : 0) : smoothstep(A, B, v);
        const high = C === D ? (v <= C ? 1 : 0) : 1 - smoothstep(C, D, v);
        d[i + 3] = low * high;
      }
      return out;
    },
  }),
  op({
    id: 'HueKeyer',
    label: 'HueKeyer',
    cat: 'Keyer',
    description: 'Alpha aus einem Farbtonbereich (z. B. Himmel, Hauttöne, ein bestimmtes Kostüm).',
    inputs: ['input'],
    params: [f('hueCenter', 'hue center', 210, 0, 360, 0.5, '°'), f('hueWidth', 'hue width', 60, 1, 360, 0.5, '°'), f('softness', 'softness', 30, 0, 180, 0.5, '°'), f('minSaturation', 'min saturation', 0.1, 0, 1)],
    common: { channels: 'alpha' },
    keywords: ['farbton', 'hue', 'secondary', 'himmel', 'key'],
    process: (ctx) => {
      const center = ctx.p.n('hueCenter') / 360;
      const half = ctx.p.n('hueWidth') / 720;
      const soft = Math.max(1e-6, ctx.p.n('softness') / 360);
      const minSat = ctx.p.n('minSaturation');
      const out = cloneImg(mapBlack(ctx, 'input'));
      const d = out.d;
      for (let i = 0; i < d.length; i += 4) {
        const [h, s] = rgbToHsv(d[i], d[i + 1], d[i + 2]);
        const dist = Math.abs(((h - center + 1.5) % 1) - 0.5);
        d[i + 3] = (1 - smoothstep(half, half + soft, dist)) * smoothstep(minSat * 0.5, minSat, s);
      }
      return out;
    },
  }),
  op({
    id: 'ChromaKeyer',
    label: 'ChromaKeyer',
    cat: 'Keyer',
    description: 'Farbabstands-Keyer: Alpha = 0 nahe der Screenfarbe, 1 weit davon; mit Despill und Premult-Ausgang.',
    inputs: ['input'],
    params: [vec('screenColor', 'screen color', [0.05, 0.55, 0.1], 0, 2, 3), f('tolerance', 'tolerance', 0.15, 0, 2), f('softness', 'softness', 0.35, 0.001, 2), f('despill', 'despill', 1, 0, 1), bool('premultiply', 'premultiply result', true)],
    common: { channels: 'rgba' },
    keywords: ['greenscreen', 'bluescreen', 'chroma', 'key', 'freistellen'],
    process: (ctx) => {
      const sc = [ctx.p.v('screenColor', 0), ctx.p.v('screenColor', 1), ctx.p.v('screenColor', 2)];
      const tol = ctx.p.n('tolerance');
      const soft = ctx.p.n('softness');
      const ds = ctx.p.n('despill');
      const pm = ctx.p.b('premultiply');
      const green = sc[1] >= sc[2];
      const out = unpremult(mapBlack(ctx, 'input'));
      const d = out.d;
      const px = new Float32Array(4);
      for (let i = 0; i < d.length; i += 4) {
        const dist = screenColorDistance(d[i], d[i + 1], d[i + 2], sc[0], sc[1], sc[2]);
        const alpha = smoothstep(tol, tol + soft, dist) * (d[i + 3] || 1);
        px.set(d.subarray(i, i + 4));
        if (ds > 0) despillPixel(px, green ? 'green' : 'blue', 'average', ds);
        d[i] = px[0];
        d[i + 1] = px[1];
        d[i + 2] = px[2];
        d[i + 3] = alpha;
      }
      return pm ? premult(out) : out;
    },
  }),
  op({
    id: 'IBKKeyer',
    label: 'IBK Keyer',
    cat: 'Keyer',
    description: 'Farbdifferenz-Keyer (Prinzip wie IBK): Alpha = 1 − (G − (R·rw + B·bw)) / Screen-Differenz. Mit optionaler sauberer Screen-Plate am A-Eingang.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'fg', a: 'c (clean screen)' },
    params: [en('screenType', 'screen type', 'green', ['green', 'blue']), vec('screenColor', 'pick (ohne c-Eingang)', [0.05, 0.55, 0.1], 0, 2, 3), f('redWeight', 'red weight', 0.5, 0, 1), f('otherWeight', 'blue/green weight', 0.5, 0, 1), f('gain', 'matte gain', 1, 0, 4), bool('despillOut', 'despill RGB', true), bool('premultiply', 'premultiply result', true)],
    common: { channels: 'rgba' },
    gizmo: true,
    keywords: ['ibk', 'greenscreen', 'farbdifferenz', 'color difference', 'key'],
    process: (ctx) => {
      const green = ctx.p.s('screenType') === 'green';
      const s = green ? 1 : 2;
      const other = green ? 2 : 1;
      const rw = ctx.p.n('redWeight');
      const ow = ctx.p.n('otherWeight');
      const gain = ctx.p.n('gain');
      const pick = [ctx.p.v('screenColor', 0), ctx.p.v('screenColor', 1), ctx.p.v('screenColor', 2)];
      const clean = ctx.input('a') ? unpremult(ctx.inputOrBlack('a')).d : null;
      const out = unpremult(mapBlack(ctx, 'input'));
      const d = out.d;
      const px = new Float32Array(4);
      for (let i = 0; i < d.length; i += 4) {
        const sr = clean ? clean[i] : pick[0];
        const ss = clean ? clean[i + s] : pick[s];
        const so = clean ? clean[i + other] : pick[other];
        const screenDiff = ss - (sr * rw + so * ow);
        const diff = d[i + s] - (d[i] * rw + d[i + other] * ow);
        const alpha = clamp01(1 - (diff / Math.max(1e-6, screenDiff)) * gain) * (d[i + 3] || 1);
        if (ctx.p.b('despillOut')) {
          px.set(d.subarray(i, i + 4));
          despillPixel(px, green ? 'green' : 'blue', 'average', 1);
          d[i + s] = px[s];
        }
        d[i + 3] = alpha;
      }
      return ctx.p.b('premultiply') ? premult(out) : out;
    },
  }),
  op({
    id: 'Difference',
    label: 'Difference',
    cat: 'Keyer',
    description: 'Alpha aus dem Unterschied zwischen A und B (Clean-Plate-Key, Änderungen finden).',
    inputs: ['input', 'a'],
    inputLabels: AB,
    params: [f('offset', 'offset', 0, -1, 1), f('gain', 'gain', 4, 0, 50)],
    common: { channels: 'alpha' },
    keywords: ['clean plate', 'unterschied', 'differenz'],
    process: (ctx) => {
      const B = mapBlack(ctx, 'input');
      const A = ctx.inputOrBlack('a').d;
      const off = ctx.p.n('offset');
      const gain = ctx.p.n('gain');
      const out = cloneImg(B);
      for (let i = 0; i < out.d.length; i += 4) {
        const diff = Math.abs(A[i] - B.d[i]) + Math.abs(A[i + 1] - B.d[i + 1]) + Math.abs(A[i + 2] - B.d[i + 2]);
        out.d[i + 3] = clamp01((diff / 3 + off) * gain);
      }
      return out;
    },
  }),
  op({
    id: 'Despill',
    label: 'Despill',
    cat: 'Keyer',
    description: 'Entfernt Grün-/Blau-Überstrahlung (average, double average, limit to red, limit to max); optional Spill-Map ins Alpha.',
    inputs: ['input'],
    params: [en('screen', 'screen', 'green', ['green', 'blue']), en('method', 'method', 'average', ['average', 'double average', 'limit to red', 'limit to max']), f('amount', 'amount', 1, 0, 1), bool('restoreLuma', 'restore luminance', true), bool('spillToAlpha', 'spill map → alpha', false)],
    common: { channels: 'rgb', unpremult: true },
    keywords: ['spill', 'grün', 'despill', 'greenscreen'],
    process: (ctx) => {
      const screen = ctx.p.s('screen') === 'blue' ? 'blue' : 'green';
      const method = ctx.p.s('method');
      const amount = ctx.p.n('amount');
      const restore = ctx.p.b('restoreLuma');
      const toAlpha = ctx.p.b('spillToAlpha');
      const out = cloneImg(mapBlack(ctx, 'input'));
      const d = out.d;
      const px = new Float32Array(4);
      for (let i = 0; i < d.length; i += 4) {
        px.set(d.subarray(i, i + 4));
        const before = luma(px[0], px[1], px[2]);
        const spill = despillPixel(px, screen, method, amount);
        if (restore) {
          const after = luma(px[0], px[1], px[2]);
          const add = before - after;
          px[0] += add;
          px[1] += add;
          px[2] += add;
        }
        d[i] = px[0];
        d[i + 1] = px[1];
        d[i + 2] = px[2];
        if (toAlpha) d[i + 3] = spill;
      }
      return out;
    },
  }),
];

/** Merge operation shortcuts in the Tab menu (Nuke: Merge › Merges › plus …). */
export const MERGE_PRESET_TOOLS = MERGE_OPERATIONS.map((opName) => ({ opName, description: mergePresetDescription(opName) }));
