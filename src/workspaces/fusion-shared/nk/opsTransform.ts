/** Transform nodes: resampling is bilinear on premultiplied pixels (no dark fringes), black outside the frame. */
import { blank, cloneImg, sampleBilinear, valueNoise, type FImg } from './image.ts';
import { bool, clamp01, en, f, int, op } from './helpers.ts';
import type { NkContext, NkOpDef } from './types.ts';

/** Inverse-maps every output pixel through `map(x, y) → source position` (pixel coords). */
export function remap(src: FImg, map: (x: number, y: number, out: number[]) => boolean | void): FImg {
  const out = blank(src.w, src.h);
  const pos = [0, 0];
  const px = new Float32Array(4);
  for (let y = 0; y < src.h; y += 1)
    for (let x = 0; x < src.w; x += 1) {
      if (map(x + 0.5, y + 0.5, pos) === false) continue;
      sampleBilinear(src, pos[0], pos[1], px);
      out.d.set(px, (y * src.w + x) * 4);
    }
  return out;
}

type Affine = [number, number, number, number, number, number]; // x' = a x + b y + c, y' = d x + e y + f

const invertAffine = (m: Affine): Affine => {
  const [a, b, c, d, e, f2] = m;
  const det = a * e - b * d || 1e-12;
  return [e / det, -b / det, (b * f2 - c * e) / det, -d / det, a / det, (c * d - a * f2) / det];
};

/** Nuke-style 2D transform matrix: translate · center · rotate · scale · skew · −center. */
export function transformMatrix(ctx: NkContext, t: { tx: number; ty: number; rot: number; sx: number; sy: number; skew: number; cx: number; cy: number }): Affine {
  const r = (t.rot * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // M = T(tx,ty) · T(c) · R · S · K · T(−c)
  const a = cos * t.sx;
  const b = cos * t.sx * t.skew - sin * t.sy;
  const d = sin * t.sx;
  const e = sin * t.sx * t.skew + cos * t.sy;
  const c = t.tx + t.cx - (a * t.cx + b * t.cy);
  const f2 = t.ty + t.cy - (d * t.cx + e * t.cy);
  void ctx;
  return [a, b, c, d, e, f2];
}

function solveHomography(from: number[][], to: number[][]): number[] | null {
  // 8×8 linear system for H mapping from → to (h33 = 1).
  const A: number[][] = [];
  const B: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = from[i];
    const [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    B.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    B.push(v);
  }
  const n = 8;
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
    if (Math.abs(A[pivot][col]) < 1e-12) return null;
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [B[col], B[pivot]] = [B[pivot], B[col]];
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const k = A[row][col] / A[col][col];
      for (let c = col; c < n; c += 1) A[row][c] -= k * A[col][c];
      B[row] -= k * B[col];
    }
  }
  return [...B.map((value, i) => value / A[i][i]), 1];
}

const TRANSFORM_KNOBS = [
  f('translateX', 'translate x', 0, -4000, 4000, 1, 'px'),
  f('translateY', 'translate y', 0, -4000, 4000, 1, 'px'),
  f('rotate', 'rotate', 0, -720, 720, 0.1, '°'),
  f('scale', 'scale', 1, 0, 20, 0.001),
  f('scaleX', 'scale x (zusätzlich)', 1, 0, 20, 0.001),
  f('scaleY', 'scale y (zusätzlich)', 1, 0, 20, 0.001),
  f('skew', 'skew', 0, -4, 4, 0.001),
  f('centerX', 'center x', 0.5, -1, 2, 0.001),
  f('centerY', 'center y', 0.5, -1, 2, 0.001),
  bool('invert', 'invert', false),
];

export const TRANSFORM_OPS: NkOpDef[] = [
  op({
    id: 'Transform',
    label: 'Transform',
    cat: 'Transform',
    description: 'Verschieben, drehen, skalieren, scheren um ein Zentrum – Float, bilinear, mit invert.',
    inputs: ['input'],
    params: TRANSFORM_KNOBS,
    keywords: ['position', 'move', 'scale', 'rotate', 'größe', 'drehen', 'verschieben'],
    process: (ctx) => {
      const s = ctx.p.n('scale');
      let m = transformMatrix(ctx, {
        tx: ctx.p.n('translateX') * ctx.scale,
        ty: ctx.p.n('translateY') * ctx.scale,
        rot: ctx.p.n('rotate'),
        sx: s * ctx.p.n('scaleX'),
        sy: s * ctx.p.n('scaleY'),
        skew: ctx.p.n('skew'),
        cx: ctx.p.n('centerX') * ctx.w,
        cy: ctx.p.n('centerY') * ctx.h,
      });
      if (!ctx.p.b('invert')) m = invertAffine(m);
      const [a, b, c, d, e, f2] = m;
      return remap(ctx.inputOrBlack('input'), (x, y, out) => {
        out[0] = a * x + b * y + c;
        out[1] = d * x + e * y + f2;
      });
    },
  }),
  op({
    id: 'Crop',
    label: 'Crop',
    cat: 'Transform',
    description: 'Schneidet auf ein Rechteck zu (außen schwarz), optional mit weicher Kante.',
    inputs: ['input'],
    params: [f('x', 'box x', 0, -1, 2, 0.001), f('y', 'box y', 0, -1, 2, 0.001), f('r', 'box r', 1, -1, 2, 0.001), f('t', 'box t (unten)', 1, -1, 2, 0.001), f('softness', 'softness', 0, 0, 500, 0.5, 'px')],
    keywords: ['zuschneiden', 'box', 'beschneiden'],
    process: (ctx) => {
      const out = cloneImg(ctx.inputOrBlack('input'));
      const x0 = ctx.p.n('x') * ctx.w;
      const y0 = ctx.p.n('y') * ctx.h;
      const x1 = ctx.p.n('r') * ctx.w;
      const y1 = ctx.p.n('t') * ctx.h;
      const soft = Math.max(0.5, ctx.p.n('softness') * ctx.scale);
      const edge = (v: number, lo: number, hi: number) => clamp01((v - lo) / soft + 0.5) * clamp01((hi - v) / soft + 0.5);
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const m = edge(x + 0.5, x0, x1) * edge(y + 0.5, y0, y1);
          if (m >= 1) continue;
          const i = (y * ctx.w + x) * 4;
          for (let c = 0; c < 4; c += 1) out.d[i + c] *= m;
        }
      return out;
    },
  }),
  op({
    id: 'Mirror',
    label: 'Mirror',
    cat: 'Transform',
    description: 'Spiegelt horizontal (flop) und/oder vertikal (flip).',
    inputs: ['input'],
    params: [bool('horizontal', 'horizontal (flop)', true), bool('vertical', 'vertical (flip)', false)],
    keywords: ['flip', 'flop', 'spiegeln'],
    process: (ctx) => {
      const src = ctx.inputOrBlack('input');
      const hz = ctx.p.b('horizontal');
      const vt = ctx.p.b('vertical');
      const out = blank(ctx.w, ctx.h);
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const sx = hz ? ctx.w - 1 - x : x;
          const sy = vt ? ctx.h - 1 - y : y;
          out.d.set(src.d.subarray((sy * ctx.w + sx) * 4, (sy * ctx.w + sx) * 4 + 4), (y * ctx.w + x) * 4);
        }
      return out;
    },
  }),
  op({
    id: 'Position',
    label: 'Position',
    cat: 'Transform',
    description: 'Verschiebt um ganze/halbe Pixel (keine Drehung, kein Weichzeichnen bei ganzen Pixeln).',
    inputs: ['input'],
    params: [f('translateX', 'translate x', 0, -4000, 4000, 1, 'px'), f('translateY', 'translate y', 0, -4000, 4000, 1, 'px')],
    keywords: ['verschieben', 'offset', 'move'],
    process: (ctx) => {
      const tx = ctx.p.n('translateX') * ctx.scale;
      const ty = ctx.p.n('translateY') * ctx.scale;
      return remap(ctx.inputOrBlack('input'), (x, y, out) => {
        out[0] = x - tx;
        out[1] = y - ty;
      });
    },
  }),
  op({
    id: 'Tile',
    label: 'Tile',
    cat: 'Transform',
    description: 'Kachelt das Bild rows × columns, optional gespiegelt (nahtlose Texturen).',
    inputs: ['input'],
    params: [int('rows', 'rows', 2, 1, 32), int('columns', 'columns', 2, 1, 32), bool('mirrorX', 'mirror columns', false), bool('mirrorY', 'mirror rows', false)],
    keywords: ['kacheln', 'repeat', 'muster'],
    process: (ctx) => {
      const rows = Math.max(1, Math.round(ctx.p.n('rows')));
      const cols = Math.max(1, Math.round(ctx.p.n('columns')));
      const mx = ctx.p.b('mirrorX');
      const my = ctx.p.b('mirrorY');
      return remap(ctx.inputOrBlack('input'), (x, y, out) => {
        const u = (x / ctx.w) * cols;
        const v = (y / ctx.h) * rows;
        let fu = u - Math.floor(u);
        let fv = v - Math.floor(v);
        if (mx && Math.floor(u) % 2 === 1) fu = 1 - fu;
        if (my && Math.floor(v) % 2 === 1) fv = 1 - fv;
        out[0] = fu * ctx.w;
        out[1] = fv * ctx.h;
      });
    },
  }),
  op({
    id: 'CornerPin2D',
    label: 'CornerPin2D',
    cat: 'Transform',
    description: 'Projiziert das Bild auf vier Eckpunkte (Screen-Replacement, Schilder, Monitore).',
    inputs: ['input'],
    params: [
      f('to1x', 'to1 x (oben links)', 0, -1, 2, 0.001), f('to1y', 'to1 y', 0, -1, 2, 0.001),
      f('to2x', 'to2 x (oben rechts)', 1, -1, 2, 0.001), f('to2y', 'to2 y', 0, -1, 2, 0.001),
      f('to3x', 'to3 x (unten rechts)', 1, -1, 2, 0.001), f('to3y', 'to3 y', 1, -1, 2, 0.001),
      f('to4x', 'to4 x (unten links)', 0, -1, 2, 0.001), f('to4y', 'to4 y', 1, -1, 2, 0.001),
      bool('invert', 'invert', false),
    ],
    keywords: ['corner pin', 'eckpunkte', 'perspektive', 'screen replacement'],
    process: (ctx) => {
      const to = [1, 2, 3, 4].map((k) => [ctx.p.n(`to${k}x`) * ctx.w, ctx.p.n(`to${k}y`) * ctx.h]);
      const from = [[0, 0], [ctx.w, 0], [ctx.w, ctx.h], [0, ctx.h]];
      // Inverse mapping: output → source, so solve to → from (or from → to when inverted).
      const H = ctx.p.b('invert') ? solveHomography(from, to) : solveHomography(to, from);
      if (!H) return blank(ctx.w, ctx.h);
      return remap(ctx.inputOrBlack('input'), (x, y, out) => {
        const wz = H[6] * x + H[7] * y + H[8];
        if (Math.abs(wz) < 1e-9) return false;
        out[0] = (H[0] * x + H[1] * y + H[2]) / wz;
        out[1] = (H[3] * x + H[4] * y + H[5]) / wz;
      });
    },
  }),
  op({
    id: 'Reformat',
    label: 'Reformat',
    cat: 'Transform',
    description: 'Passt das Bild ins Format ein: fit, fill, width, height, distort oder none (zentriert), mit flip/flop.',
    inputs: ['input'],
    params: [en('resize', 'resize type', 'fit', ['none', 'fit', 'fill', 'width', 'height', 'distort']), f('sourceAspect', 'Seitenverhältnis Quelle (B/H)', 1.7778, 0.1, 10, 0.0001), bool('flip', 'flip', false), bool('flop', 'flop', false)],
    keywords: ['format', 'resize', 'skalieren', 'fit', 'fill'],
    process: (ctx) => {
      const srcAspect = Math.max(0.01, ctx.p.n('sourceAspect'));
      const dstAspect = ctx.w / ctx.h;
      const mode = ctx.p.s('resize');
      // The content occupies a srcAspect rectangle fitted into the frame; rescale that rectangle.
      let sx = 1;
      let sy = 1;
      const contentW = srcAspect >= dstAspect ? 1 : srcAspect / dstAspect;
      const contentH = srcAspect >= dstAspect ? dstAspect / srcAspect : 1;
      if (mode === 'fill') {
        const k = Math.max(1 / contentW, 1 / contentH);
        sx = sy = k;
      } else if (mode === 'width') sx = sy = 1 / contentW;
      else if (mode === 'height') sx = sy = 1 / contentH;
      else if (mode === 'distort') {
        sx = 1 / contentW;
        sy = 1 / contentH;
      } else if (mode === 'none') sx = sy = 1;
      const flip = ctx.p.b('flip');
      const flop = ctx.p.b('flop');
      return remap(ctx.inputOrBlack('input'), (x, y, out) => {
        let u = (x - ctx.w / 2) / sx + ctx.w / 2;
        let v = (y - ctx.h / 2) / sy + ctx.h / 2;
        if (flop) u = ctx.w - u;
        if (flip) v = ctx.h - v;
        out[0] = u;
        out[1] = v;
      });
    },
  }),
  op({
    id: 'STMap',
    label: 'STMap',
    cat: 'Transform',
    description: 'Verzerrt B nach einer UV-Karte in A (rot = u, grün = v, 0…1). Standard für Linsen-Distortion aus dem Tracking.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'src', a: 'stmap' },
    params: [en('uv', 'UV channels', 'rg', ['rg', 'gr', 'ba']), bool('flipV', 'v von unten (Nuke-Konvention)', true)],
    keywords: ['uv', 'distortion', 'lens', 'warp'],
    process: (ctx) => {
      const map = ctx.input('a');
      const src = ctx.inputOrBlack('input');
      if (!map) return cloneImg(src);
      const uv = ctx.p.s('uv');
      const [cu, cv] = uv === 'gr' ? [1, 0] : uv === 'ba' ? [2, 3] : [0, 1];
      const flipV = ctx.p.b('flipV');
      return remap(src, (x, y, out) => {
        const i = (Math.floor(y) * ctx.w + Math.floor(x)) * 4;
        const a = map.d[i + 3] || 1;
        out[0] = (map.d[i + cu] / a) * ctx.w;
        const v = map.d[i + cv] / a;
        out[1] = (flipV ? 1 - v : v) * ctx.h;
      });
    },
  }),
  op({
    id: 'IDistort',
    label: 'IDistort',
    cat: 'Transform',
    description: 'Verschiebt Pixel um einen Vektor aus A (rot/grün in Pixeln × uv scale) – Hitzeflimmern, Wasser, Glas.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'src', a: 'uv' },
    params: [f('uvScale', 'UV scale', 10, -500, 500, 0.1)],
    keywords: ['warp', 'hitze', 'heat haze', 'refraktion', 'glas'],
    process: (ctx) => {
      const map = ctx.input('a');
      const src = ctx.inputOrBlack('input');
      if (!map) return cloneImg(src);
      const k = ctx.p.n('uvScale') * ctx.scale;
      return remap(src, (x, y, out) => {
        const i = (Math.floor(y) * ctx.w + Math.floor(x)) * 4;
        out[0] = x + map.d[i] * k;
        out[1] = y + map.d[i + 1] * k;
      });
    },
  }),
  op({
    id: 'LensDistortion',
    label: 'LensDistortion',
    cat: 'Transform',
    description: 'Radiale Verzeichnung (k1, k2): positiv = Kissen, negativ = Tonne; undistort kehrt um.',
    inputs: ['input'],
    params: [f('k1', 'k1', -0.08, -1, 1, 0.001), f('k2', 'k2', 0, -1, 1, 0.001), f('centerX', 'center x', 0.5, 0, 1, 0.001), f('centerY', 'center y', 0.5, 0, 1, 0.001), f('squeeze', 'anamorphic squeeze', 1, 0.5, 2, 0.01), f('scale', 'scale', 1, 0.5, 2, 0.001), en('mode', 'mode', 'distort', ['distort', 'undistort'])],
    keywords: ['verzeichnung', 'barrel', 'tonne', 'kissen', 'pincushion', 'objektiv'],
    process: (ctx) => {
      const k1 = ctx.p.n('k1');
      const k2 = ctx.p.n('k2');
      const cx = ctx.p.n('centerX') * ctx.w;
      const cy = ctx.p.n('centerY') * ctx.h;
      const sq = ctx.p.n('squeeze');
      const sc = ctx.p.n('scale');
      const undistort = ctx.p.s('mode') === 'undistort';
      const norm = Math.hypot(ctx.w / 2, ctx.h / 2);
      return remap(ctx.inputOrBlack('input'), (x, y, out) => {
        const nx = ((x - cx) / norm / sq) / sc;
        const ny = (y - cy) / norm / sc;
        const r2 = nx * nx + ny * ny;
        let f2 = 1 + k1 * r2 + k2 * r2 * r2;
        if (undistort) {
          // Newton steps for the inverse radial function.
          let ru = Math.sqrt(r2);
          const rd = ru;
          for (let i = 0; i < 6; i += 1) {
            const g = ru * (1 + k1 * ru * ru + k2 * ru ** 4) - rd;
            const dg = 1 + 3 * k1 * ru * ru + 5 * k2 * ru ** 4;
            ru -= g / (dg || 1);
          }
          f2 = rd > 1e-9 ? ru / rd : 1;
        }
        out[0] = cx + nx * f2 * norm * sq;
        out[1] = cy + ny * f2 * norm;
      });
    },
  }),
  op({
    id: 'Shake2D',
    label: 'Shake2D',
    cat: 'Transform',
    description: 'Prozedurales Kamerawackeln (Position + Drehung, Rauschen über die Zeit).',
    inputs: ['input'],
    params: [f('amplitude', 'amplitude', 8, 0, 200, 0.1, 'px'), f('rotation', 'rotation', 0.4, 0, 20, 0.01, '°'), f('frequency', 'frequency', 1.5, 0, 20, 0.01, 'Hz'), f('zoom', 'overscan zoom', 1.02, 1, 2, 0.001), int('seed', 'seed', 7, 0, 9999)],
    keywords: ['camera shake', 'wackeln', 'handheld', 'erschütterung'],
    process: (ctx) => {
      const t = ctx.time * ctx.p.n('frequency');
      const seed = Math.round(ctx.p.n('seed'));
      const amp = ctx.p.n('amplitude') * ctx.scale;
      const n = (o: number) => (valueNoise(t, seed * 0.37, o) * 2 - 1) * 0.7 + (valueNoise(t * 2.3, seed * 0.11, o + 9) * 2 - 1) * 0.3;
      let m = transformMatrix(ctx, { tx: n(1) * amp, ty: n(2) * amp, rot: n(3) * ctx.p.n('rotation'), sx: ctx.p.n('zoom'), sy: ctx.p.n('zoom'), skew: 0, cx: ctx.w / 2, cy: ctx.h / 2 });
      m = invertAffine(m);
      const [a, b, c, d, e, f2] = m;
      return remap(ctx.inputOrBlack('input'), (x, y, out) => {
        out[0] = a * x + b * y + c;
        out[1] = d * x + e * y + f2;
      });
    },
  }),
];

