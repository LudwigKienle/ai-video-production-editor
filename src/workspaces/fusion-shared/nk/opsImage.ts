/** Image (generators) and Draw nodes. Coordinates are 0..1 of the frame, origin top left. */
import { blank, cloneImg, valueNoise } from './image.ts';
import { DRAW_COMMON, bool, clamp01, drawShape, en, f, generate, int, op, perPixel, rgbaOf, smoothstep, vec } from './helpers.ts';
import type { NkOpDef } from './types.ts';

const hsvToRgb = (h: number, s: number, v: number): [number, number, number] => {
  const hh = ((h % 1) + 1) % 1 * 6;
  const i = Math.floor(hh);
  const fr = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * fr);
  const t = v * (1 - s * (1 - fr));
  return ([[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]] as [number, number, number][])[i % 6];
};

export const IMAGE_OPS: NkOpDef[] = [
  op({
    id: 'Constant',
    label: 'Constant',
    cat: 'Image',
    description: 'Konstante Farbe in allen Kanälen (Float, auch > 1).',
    inputs: [],
    params: [vec('color', 'color', [0.18, 0.18, 0.18, 1], 0, 4)],
    keywords: ['solid', 'farbe', 'hintergrund', 'background'],
    process: (ctx) => {
      const c = rgbaOf(ctx, 'color');
      return generate(ctx.w, ctx.h, (_x, _y, px) => px.set(c));
    },
  }),
  op({
    id: 'CheckerBoard',
    label: 'CheckerBoard',
    cat: 'Image',
    description: 'Schachbrett mit Mittellinien – Testbild für Transformationen und Filter.',
    inputs: [],
    params: [f('boxsize', 'boxsize', 64, 2, 1000, 1, 'px'), vec('color0', 'color 0', [0.1, 0.1, 0.1, 1], 0, 4), vec('color1', 'color 1', [0.5, 0.5, 0.5, 1], 0, 4), vec('lineColor', 'centerline color', [1, 1, 0, 1], 0, 4), f('lineWidth', 'centerline width', 2, 0, 50, 0.5, 'px')],
    keywords: ['schachbrett', 'test', 'grid', 'checker'],
    process: (ctx) => {
      const size = Math.max(1, ctx.p.n('boxsize') * ctx.scale);
      const c0 = rgbaOf(ctx, 'color0');
      const c1 = rgbaOf(ctx, 'color1');
      const lc = rgbaOf(ctx, 'lineColor');
      const lw = ctx.p.n('lineWidth') * ctx.scale;
      return generate(ctx.w, ctx.h, (x, y, px) => {
        if (lw > 0 && (Math.abs(x - ctx.w / 2) < lw / 2 || Math.abs(y - ctx.h / 2) < lw / 2)) px.set(lc);
        else px.set((Math.floor((x - ctx.w / 2) / size) + Math.floor((y - ctx.h / 2) / size)) & 1 ? c1 : c0);
      });
    },
  }),
  op({
    id: 'ColorBars',
    label: 'ColorBars',
    cat: 'Image',
    description: 'SMPTE-ähnliche Farbbalken (lineare Werte).',
    inputs: [],
    params: [f('barintensity', 'bar intensity', 0.75, 0, 1)],
    keywords: ['farbbalken', 'smpte', 'test'],
    process: (ctx) => {
      const k = ctx.p.n('barintensity');
      const bars: [number, number, number][] = [[1, 1, 1], [1, 1, 0], [0, 1, 1], [0, 1, 0], [1, 0, 1], [1, 0, 0], [0, 0, 1]];
      return generate(ctx.w, ctx.h, (x, y, px) => {
        if (y > ctx.h * 0.75) {
          const v = (x / ctx.w) * 1;
          px.set([v, v, v, 1]);
          return;
        }
        const bar = bars[Math.min(6, Math.floor((x / ctx.w) * 7))];
        px.set([bar[0] * k, bar[1] * k, bar[2] * k, 1]);
      });
    },
  }),
  op({
    id: 'ColorWheel',
    label: 'ColorWheel',
    cat: 'Image',
    description: 'Farbkreis: Farbton im Kreis, Sättigung nach außen.',
    inputs: [],
    params: [f('gamma', 'gamma', 1, 0.1, 5), f('value', 'value', 1, 0, 4), bool('rotate', 'rotate 180°', false)],
    keywords: ['farbkreis', 'hue', 'farbton'],
    process: (ctx) => {
      const r0 = Math.min(ctx.w, ctx.h) / 2;
      const g = ctx.p.n('gamma');
      const v = ctx.p.n('value');
      const rot = ctx.p.b('rotate') ? 0.5 : 0;
      return generate(ctx.w, ctx.h, (x, y, px) => {
        const dx = x - ctx.w / 2;
        const dy = y - ctx.h / 2;
        const r = Math.hypot(dx, dy) / r0;
        if (r > 1) return;
        const [cr, cg, cb] = hsvToRgb(Math.atan2(-dy, dx) / (2 * Math.PI) + rot, Math.pow(r, g), v);
        const edge = clamp01((1 - r) * r0);
        px.set([cr * edge, cg * edge, cb * edge, edge]);
      });
    },
  }),
  op({
    id: 'Ramp',
    label: 'Ramp',
    cat: 'Draw',
    description: 'Verlauf von p0 (schwarz) nach p1 (color).',
    inputs: ['input'],
    params: [f('p0x', 'p0 x', 0.5, -1, 2), f('p0y', 'p0 y', 1, -1, 2), f('p1x', 'p1 x', 0.5, -1, 2), f('p1y', 'p1 y', 0, -1, 2), vec('color', 'color', 1, 0, 4), en('type', 'type', 'linear', ['linear', 'smooth', 'smooth0', 'smooth1']), ...DRAW_COMMON],
    keywords: ['verlauf', 'gradient'],
    process: (ctx) => {
      const ax = ctx.p.n('p0x') * ctx.w;
      const ay = ctx.p.n('p0y') * ctx.h;
      const bx = ctx.p.n('p1x') * ctx.w;
      const by = ctx.p.n('p1y') * ctx.h;
      const len2 = Math.max(1e-6, (bx - ax) ** 2 + (by - ay) ** 2);
      const type = ctx.p.s('type');
      const shape = (t: number) => (type === 'smooth' ? t * t * (3 - 2 * t) : type === 'smooth0' ? 1 - (1 - t) * (1 - t) : type === 'smooth1' ? t * t : t);
      return drawShape(ctx, (x, y) => shape(clamp01(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2)), rgbaOf(ctx, 'color'));
    },
  }),
  op({
    id: 'Radial',
    label: 'Radial',
    cat: 'Draw',
    description: 'Weiche Ellipse (Alpha + Farbe) – Masken, Vignetten, Lichtflecken.',
    inputs: ['input'],
    params: [f('cx', 'center x', 0.5, -1, 2, 0.001), f('cy', 'center y', 0.5, -1, 2, 0.001), f('rx', 'radius x', 0.25, 0, 3, 0.001), f('ry', 'radius y', 0.25, 0, 3, 0.001), f('softness', 'softness', 0.3, 0, 1), vec('color', 'color', 1, 0, 8), ...DRAW_COMMON],
    keywords: ['ellipse', 'kreis', 'mask', 'maske', 'roto', 'circle'],
    process: (ctx) => {
      const cx = ctx.p.n('cx') * ctx.w;
      const cy = ctx.p.n('cy') * ctx.h;
      const rx = Math.max(1e-6, ctx.p.n('rx') * ctx.h);
      const ry = Math.max(1e-6, ctx.p.n('ry') * ctx.h);
      const soft = clamp01(ctx.p.n('softness'));
      const pxSize = 1 / Math.max(1, Math.min(rx, ry));
      return drawShape(ctx, (x, y) => {
        const r = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (soft <= 0) return clamp01((1 - r) / pxSize + 0.5);
        return 1 - smoothstep(1 - soft, 1, r);
      }, rgbaOf(ctx, 'color'));
    },
  }),
  op({
    id: 'Rectangle',
    label: 'Rectangle',
    cat: 'Draw',
    description: 'Rechteck mit weicher Kante (Alpha + Farbe).',
    inputs: ['input'],
    params: [f('x', 'area x', 0.25, -1, 2, 0.001), f('y', 'area y', 0.25, -1, 2, 0.001), f('r', 'area r', 0.75, -1, 2, 0.001), f('t', 'area t (unten)', 0.75, -1, 2, 0.001), f('softness', 'softness', 0, 0, 500, 0.5, 'px'), vec('color', 'color', 1, 0, 8), ...DRAW_COMMON],
    keywords: ['box', 'rechteck', 'mask', 'maske', 'matte'],
    process: (ctx) => {
      const x0 = ctx.p.n('x') * ctx.w;
      const y0 = ctx.p.n('y') * ctx.h;
      const x1 = ctx.p.n('r') * ctx.w;
      const y1 = ctx.p.n('t') * ctx.h;
      const soft = Math.max(0.5, ctx.p.n('softness') * ctx.scale);
      const edge = (v: number, lo: number, hi: number) => clamp01((v - lo) / soft + 0.5) * clamp01((hi - v) / soft + 0.5);
      return drawShape(ctx, (x, y) => edge(x, Math.min(x0, x1), Math.max(x0, x1)) * edge(y, Math.min(y0, y1), Math.max(y0, y1)), rgbaOf(ctx, 'color'));
    },
  }),
  op({
    id: 'Noise',
    label: 'Noise',
    cat: 'Draw',
    description: 'Fraktales Rauschen (fBm/Turbulenz), animierbar über z.',
    inputs: ['input'],
    params: [f('size', 'x/ysize', 200, 1, 4000, 1, 'px'), f('zoffset', 'z', 0, -1000, 1000, 0.01), f('speed', 'z per frame', 0, 0, 2, 0.001), int('octaves', 'octaves', 6, 1, 10), f('lacunarity', 'lacunarity', 2, 1, 4), f('gain', 'gain', 0.5, 0, 1), f('gamma', 'gamma', 0.5, 0.05, 4), bool('turbulence', 'turbulence', false), vec('color', 'color', 1, 0, 8), ...DRAW_COMMON],
    keywords: ['rauschen', 'fractal', 'turbulenz', 'perlin', 'wolken'],
    process: (ctx) => {
      const size = Math.max(1, ctx.p.n('size') * ctx.scale);
      const z = ctx.p.n('zoffset') + ctx.p.n('speed') * ctx.frame;
      const oct = Math.round(ctx.p.n('octaves'));
      const lac = ctx.p.n('lacunarity');
      const gain = ctx.p.n('gain');
      const g = ctx.p.n('gamma');
      const turb = ctx.p.b('turbulence');
      return drawShape(ctx, (x, y) => {
        let amp = 1;
        let freq = 1 / size;
        let sum = 0;
        let norm = 0;
        for (let o = 0; o < oct; o += 1) {
          const n = valueNoise(x * freq, y * freq, z + o * 17.3);
          sum += (turb ? Math.abs(n * 2 - 1) : n) * amp;
          norm += amp;
          amp *= gain;
          freq *= lac;
        }
        return Math.pow(clamp01(sum / norm), 1 / g);
      }, rgbaOf(ctx, 'color'));
    },
  }),
  op({
    id: 'Grain',
    label: 'Grain',
    cat: 'Draw',
    description: 'Filmkorn pro Kanal, jedes Frame neu; wirkt nur, wo Alpha > 0 ist.',
    inputs: ['input'],
    params: [vec('size', 'size', [3.3, 3.3, 3.3], 0.3, 50, 3, 0.1), vec('intensity', 'intensity', [0.08, 0.06, 0.1], 0, 2, 3), f('black', 'black', 0, 0, 0.5, 0.001, undefined, 'Korn auch in reinem Schwarz.'), int('seed', 'seed', 134, 0, 99999)],
    common: { channels: 'rgb' },
    keywords: ['korn', 'film', 'grain', 'rauschen'],
    process: (ctx) => {
      const seed = Math.round(ctx.p.n('seed')) + ctx.frame * 7919;
      const sizes = [0, 1, 2].map((c) => Math.max(0.3, ctx.p.v('size', c) * ctx.scale));
      const inten = [0, 1, 2].map((c) => ctx.p.v('intensity', c));
      const black = ctx.p.n('black');
      return perPixel(ctx, (px, x, y) => {
        for (let c = 0; c < 3; c += 1) {
          const n = valueNoise(x / sizes[c], y / sizes[c], seed + c * 31.7) * 2 - 1;
          px[c] += n * inten[c] * (Math.max(0, px[c]) + black * px[3]);
        }
      });
    },
  }),
  op({
    id: 'Grid',
    label: 'Grid',
    cat: 'Draw',
    description: 'Gitterlinien (Kontrolle für Linsenverzerrung und Tracking).',
    inputs: ['input'],
    params: [int('number', 'number', 12, 1, 200), f('size', 'line width', 2, 0.5, 50, 0.5, 'px'), vec('color', 'color', 1, 0, 8), ...DRAW_COMMON],
    keywords: ['gitter', 'raster', 'lines'],
    process: (ctx) => {
      const n = Math.max(1, Math.round(ctx.p.n('number')));
      const cell = ctx.w / n;
      const lw = Math.max(0.5, ctx.p.n('size') * ctx.scale) / 2;
      const dist = (v: number) => Math.abs(((v + cell / 2) % cell) - cell / 2);
      return drawShape(ctx, (x, y) => (Math.min(dist(x), dist(y - ctx.h / 2)) <= lw ? 1 : 0), rgbaOf(ctx, 'color'));
    },
  }),
  op({
    id: 'Flare',
    label: 'Flare',
    cat: 'Draw',
    description: 'Einfacher Lichtfleck mit Ring und Strahlen (addiert, Float-Werte > 1 möglich).',
    inputs: ['input'],
    params: [f('cx', 'position x', 0.5, -1, 2, 0.001), f('cy', 'position y', 0.5, -1, 2, 0.001), f('radius', 'radius', 0.12, 0.001, 2, 0.001), f('ring', 'ring', 0.4, 0, 2), f('brightness', 'brightness', 2, 0, 50), int('rays', 'rays', 6, 0, 32), f('raySharpness', 'ray sharpness', 8, 1, 64), vec('color', 'color', [1, 0.85, 0.6, 1], 0, 8)],
    common: { channels: 'rgb' },
    keywords: ['lens flare', 'licht', 'glanz'],
    process: (ctx) => {
      const src = ctx.input('input');
      const out = src ? cloneImg(src) : blank(ctx.w, ctx.h);
      const cx = ctx.p.n('cx') * ctx.w;
      const cy = ctx.p.n('cy') * ctx.h;
      const rad = ctx.p.n('radius') * ctx.h;
      const ring = ctx.p.n('ring');
      const bright = ctx.p.n('brightness');
      const rays = Math.round(ctx.p.n('rays'));
      const sharp = ctx.p.n('raySharpness');
      const col = rgbaOf(ctx, 'color');
      for (let y = 0; y < ctx.h; y += 1)
        for (let x = 0; x < ctx.w; x += 1) {
          const dx = x + 0.5 - cx;
          const dy = y + 0.5 - cy;
          const r = Math.hypot(dx, dy) / Math.max(1e-6, rad);
          let v = Math.exp(-r * r * 2) + ring * Math.exp(-((r - 1.6) ** 2) * 40);
          if (rays > 0) v += Math.pow(Math.abs(Math.cos((Math.atan2(dy, dx) * rays) / 2)), sharp) * Math.exp(-r * 0.6) * 0.5;
          const i = (y * ctx.w + x) * 4;
          for (let c = 0; c < 3; c += 1) out.d[i + c] += v * bright * col[c];
        }
      return out;
    },
  }),
];

