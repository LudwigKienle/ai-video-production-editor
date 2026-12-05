/**
 * Lens nodes: optics and sensor in scene-linear float (own math). Sizes are
 * "px at 1080p" and scale with the render height, so looks and presets stay
 * resolution independent. The Lens node chains all stages and reads presets
 * (built-in looks plus presets imported at runtime, see lensPresets.ts).
 */
import { blank, blur, cloneImg, hash3, luma, sampleBilinear, valueNoise, type FImg } from './image.ts';
import { bool, clamp01, f, int, op, smoothstep, vec } from './helpers.ts';
import { defocus, highlights, type BokehShape } from './opsFilter.ts';
import { remap } from './opsTransform.ts';
import { allLensPresets } from './lensPresets.ts';
import type { NkContext, NkOpDef, NkParamDef } from './types.ts';

type RGB = [number, number, number];

/** Pixel unit of the lens knobs: 1 = one pixel of a 1080p frame. */
const unit = (ctx: NkContext) => ctx.h / 1080;
const halfDiag = (w: number, h: number) => Math.hypot(w / 2, h / 2);
const rgb = (ctx: NkContext, key: string): RGB => [ctx.p.v(key, 0), ctx.p.v(key, 1), ctx.p.v(key, 2)];

/** dst += src · k · tint (rgb only), in place. */
function addInto(dst: FImg, src: FImg, k: number, tint: RGB = [1, 1, 1]) {
  const a = dst.d;
  const b = src.d;
  for (let i = 0; i < a.length; i += 4) {
    a[i] += b[i] * k * tint[0];
    a[i + 1] += b[i + 1] * k * tint[1];
    a[i + 2] += b[i + 2] * k * tint[2];
  }
}

// ── Geometry ────────────────────────────────────────────────────────────────

/** Radial distortion (k1, k2) with anamorphic squeeze plus a zoom (focus breathing). */
export function lensGeometry(src: FImg, k1: number, k2: number, squeeze = 1, zoom = 1): FImg {
  if (!k1 && !k2 && zoom === 1) return src;
  const { w, h } = src;
  const cx = w / 2;
  const cy = h / 2;
  const norm = halfDiag(w, h);
  const sq = squeeze || 1;
  return remap(src, (x, y, out) => {
    const nx = (x - cx) / norm / sq;
    const ny = (y - cy) / norm;
    const r2 = nx * nx + ny * ny;
    const k = (1 + k1 * r2 + k2 * r2 * r2) / (zoom || 1);
    out[0] = cx + nx * k * norm * sq;
    out[1] = cy + ny * k * norm;
  });
}

/** Lateral chromatic aberration: red magnified, blue shrunk; `px` = shift at the corner, aniso > 1 stretches it horizontally. */
export function lateralCA(src: FImg, px: number, aniso = 1): FImg {
  if (Math.abs(px) < 0.02) return src;
  const { w, h } = src;
  const out = cloneImg(src);
  const cx = w / 2;
  const cy = h / 2;
  const norm = halfDiag(w, h);
  const s = new Float32Array(4);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const dx = ((x + 0.5 - cx) / norm) * aniso;
      const dy = (y + 0.5 - cy) / norm;
      const i = (y * w + x) * 4;
      sampleBilinear(src, x + 0.5 - dx * px, y + 0.5 - dy * px, s);
      out.d[i] = s[0];
      sampleBilinear(src, x + 0.5 + dx * px, y + 0.5 + dy * px, s);
      out.d[i + 2] = s[2];
    }
  return out;
}

// ── Defocus ─────────────────────────────────────────────────────────────────

/** Brightens highlights before a defocus so out-of-focus lights bloom into bright bokeh discs. */
function boostHighlights(src: FImg, gain: number, threshold: number): FImg {
  if (gain <= 0) return src;
  const out = cloneImg(src);
  const d = out.d;
  for (let i = 0; i < d.length; i += 4) {
    const l = luma(d[i], d[i + 1], d[i + 2]);
    if (l <= threshold) continue;
    const k = 1 + (gain * (l - threshold)) / Math.max(1e-6, l);
    d[i] *= k;
    d[i + 1] *= k;
    d[i + 2] *= k;
  }
  return out;
}

/** Defocus with axial (longitudinal) CA: red and blue get slightly larger / smaller discs. */
export function lensDefocus(src: FImg, radiusAt: (x: number, y: number) => number, shape: BokehShape, axialCA: number, quality = 1): FImg {
  if (axialCA <= 0.002) return defocus(src, radiusAt, shape, quality);
  const g = defocus(src, radiusAt, shape, quality);
  const r = defocus(src, (x, y) => radiusAt(x, y) * (1 + axialCA), shape, quality);
  const b = defocus(src, (x, y) => radiusAt(x, y) * Math.max(0, 1 - axialCA), shape, quality);
  for (let i = 0; i < g.d.length; i += 4) {
    g.d[i] = r.d[i];
    g.d[i + 2] = b.d[i + 2];
  }
  return g;
}

// ── Glow family ─────────────────────────────────────────────────────────────

/** Halation: red-orange glow of highlights (light scattered back from the film base). */
export function halation(src: FImg, amount: number, sizePx: number, threshold: number, tint: RGB): FImg {
  if (amount <= 0) return src;
  const glow = blur(highlights(src, threshold, 1), sizePx, sizePx);
  const out = cloneImg(src);
  const o = out.d;
  const g = glow.d;
  for (let i = 0; i < o.length; i += 4) {
    const l = luma(g[i], g[i + 1], g[i + 2]) * amount;
    o[i] += l * tint[0];
    o[i + 1] += l * tint[1];
    o[i + 2] += l * tint[2];
  }
  return out;
}

/**
 * Diffusion filter (mist): a wide soft copy replaces part of the image —
 * energy-conserving, so contrast drops and blacks lift instead of the
 * frame just getting brighter — plus a tighter highlight bloom.
 */
export function diffusion(src: FImg, amount: number, sizePx: number, blackLift: number, tint: RGB, bloom = 1): FImg {
  if (amount <= 0) return src;
  const wide = blur(src, sizePx, sizePx);
  const glow = blur(highlights(src, 0.8, 1), sizePx * 0.4, sizePx * 0.4);
  const out = cloneImg(src);
  const o = out.d;
  const wd = wide.d;
  const gd = glow.d;
  const mist = amount * 0.35;
  for (let i = 0; i < o.length; i += 4) {
    const veil = luma(wd[i], wd[i + 1], wd[i + 2]) * blackLift * amount * 0.08;
    for (let c = 0; c < 3; c += 1) o[i + c] = o[i + c] * (1 - mist) + wd[i + c] * mist * tint[c] + gd[i + c] * amount * 0.5 * bloom * tint[c] + veil;
  }
  return out;
}

/** Spherical aberration veil: sharp core with a soft halo around everything bright. */
export function sphericalVeil(src: FImg, amount: number, sizePx: number): FImg {
  if (amount <= 0) return src;
  const soft = blur(src, sizePx, sizePx);
  const out = cloneImg(src);
  const k = clamp01(amount * 0.5);
  for (let i = 0; i < out.d.length; i += 4) for (let c = 0; c < 3; c += 1) out.d[i + c] += (soft.d[i + c] - out.d[i + c]) * k;
  return out;
}

// ── Flare ───────────────────────────────────────────────────────────────────

export type FlareSettings = {
  amount: number;
  threshold: number;
  ghosts: number;
  dispersal: number;
  halo: number;
  haloWidth: number;
  softPx: number;
  chroma: number;
  tint: RGB;
  streak: number;
  streakLength: number;
  streakTint: RGB;
};

/**
 * Screen-space flare: highlights are mirrored through the optical centre
 * and repeated along that axis (ghosts), a ring around the centre forms the
 * halo, and a long horizontal blur of the highlights gives the anamorphic
 * streak. Each ghost alternates between the coating tint and its complement.
 */
export function lensFlare(src: FImg, s: FlareSettings): FImg {
  if (s.amount <= 0 && s.streak <= 0) return src;
  const { w, h } = src;
  const hi = highlights(src, s.threshold, 1);
  const out = cloneImg(src);
  if (s.amount > 0) {
    const ghosts = blank(w, h);
    const cx = w / 2;
    const cy = h / 2;
    const norm = halfDiag(w, h);
    const n = Math.max(0, Math.min(12, Math.round(s.ghosts)));
    const px = new Float32Array(4);
    const comp: RGB = [1 - s.tint[0] * 0.5, 1 - s.tint[1] * 0.5, 1 - s.tint[2] * 0.5];
    for (let y = 0; y < h; y += 1)
      for (let x = 0; x < w; x += 1) {
        const qx = w - (x + 0.5);
        const qy = h - (y + 0.5);
        const vx = (cx - qx) * s.dispersal;
        const vy = (cy - qy) * s.dispersal;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let k = 0; k < n; k += 1) {
          const sx = qx + vx * k;
          const sy = qy + vy * k;
          const dist = Math.hypot(sx - cx, sy - cy) / norm;
          const wgt = Math.pow(Math.max(0, 1 - dist), 3) / Math.max(1, n * 0.5);
          if (wgt <= 0) continue;
          const t = k % 2 === 0 ? s.tint : comp;
          // Chromatic ghosts: each channel sampled slightly further out.
          const cs = s.chroma * 4;
          sampleBilinear(hi, sx + (sx - cx) * cs * 0.01, sy + (sy - cy) * cs * 0.01, px);
          r += px[0] * wgt * t[0];
          sampleBilinear(hi, sx, sy, px);
          g += px[1] * wgt * t[1];
          sampleBilinear(hi, sx - (sx - cx) * cs * 0.01, sy - (sy - cy) * cs * 0.01, px);
          b += px[2] * wgt * t[2];
        }
        if (s.halo > 0) {
          const len = Math.hypot(vx, vy) || 1;
          const hx = qx + (vx / len) * s.haloWidth * norm;
          const hy = qy + (vy / len) * s.haloWidth * norm;
          const dist = Math.hypot(hx - cx, hy - cy) / norm;
          const wgt = Math.pow(Math.max(0, 1 - Math.abs(dist - s.haloWidth) * 3), 4) * s.halo;
          if (wgt > 0) {
            sampleBilinear(hi, hx, hy, px);
            r += px[0] * wgt;
            g += px[1] * wgt;
            b += px[2] * wgt;
          }
        }
        const i = (y * w + x) * 4;
        ghosts.d[i] = r;
        ghosts.d[i + 1] = g;
        ghosts.d[i + 2] = b;
      }
    addInto(out, s.softPx > 0.5 ? blur(ghosts, s.softPx, s.softPx) : ghosts, s.amount);
  }
  if (s.streak > 0) addInto(out, blur(hi, s.streakLength, 1), s.streak, s.streakTint);
  return out;
}

// ── Dirt, vignette, sensor ──────────────────────────────────────────────────

const dirtCache = new Map<string, Float32Array>();

/** Procedural lens dirt: smudges (fBm) plus round dust specks. Coverage 0..1 per pixel. */
export function dirtMap(w: number, h: number, scale: number, seed: number): Float32Array {
  const key = `${w}x${h}:${scale}:${seed}`;
  const hit = dirtCache.get(key);
  if (hit) return hit;
  const m = new Float32Array(w * h);
  const cell = Math.max(6, (h / 14) * scale);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const u = (x / h) * (5 / scale);
      const v = (y / h) * (5 / scale);
      const n = valueNoise(u, v, seed) * 0.55 + valueNoise(u * 2.7, v * 2.7, seed + 3) * 0.3 + valueNoise(u * 8, v * 8, seed + 7) * 0.15;
      let cov = smoothstep(0.5, 0.85, n) * 0.6;
      // Dust: one candidate speck per cell (and its neighbours, so discs can cross borders).
      const gx = Math.floor(x / cell);
      const gy = Math.floor(y / cell);
      for (let oy = -1; oy <= 1; oy += 1)
        for (let ox = -1; ox <= 1; ox += 1) {
          const cx = gx + ox;
          const cy = gy + oy;
          if (hash3(cx, cy, seed) > 0.35) continue;
          const px = (cx + hash3(cx, cy, seed + 1)) * cell;
          const py = (cy + hash3(cx, cy, seed + 2)) * cell;
          const rad = cell * (0.08 + hash3(cx, cy, seed + 3) * 0.3);
          const d = Math.hypot(x + 0.5 - px, y + 0.5 - py) / rad;
          if (d < 1) cov = Math.max(cov, (1 - smoothstep(0.6, 1, d)) * (0.5 + hash3(cx, cy, seed + 4) * 0.5));
        }
      m[y * w + x] = cov;
    }
  if (dirtCache.size > 6) dirtCache.clear();
  dirtCache.set(key, m);
  return m;
}

/** Dirt only shows where light hits it: a wide glow of the highlights is modulated by the dirt map. */
export function lensDirt(src: FImg, amount: number, scale: number, seed: number, glowPx: number): FImg {
  if (amount <= 0) return src;
  const { w, h } = src;
  const map = dirtMap(w, h, scale, seed);
  const glow = blur(highlights(src, 0.5, 1), glowPx, glowPx);
  const veil = blur(src, glowPx * 2, glowPx * 2);
  const out = cloneImg(src);
  for (let p = 0, i = 0; p < map.length; p += 1, i += 4) {
    const k = map[p] * amount;
    if (k === 0) continue;
    for (let c = 0; c < 3; c += 1) out.d[i + c] += (glow.d[i + c] * 6 + veil.d[i + c] * 0.4) * k;
  }
  return out;
}

/** Vignette: smooth optical falloff (exponent from `falloff`) plus an optional hard mechanical edge. */
export function vignette(src: FImg, amount: number, falloff: number, aspect: number, mechanical = 0): FImg {
  if (amount <= 0 && mechanical <= 0) return src;
  const { w, h } = src;
  const out = cloneImg(src);
  const asp = aspect || 1;
  const corner = Math.hypot(1 / asp, 1);
  const expo = 2 / Math.max(0.05, falloff);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const rx = ((x + 0.5) / w) * 2 - 1;
      const ry = ((y + 0.5) / h) * 2 - 1;
      const r = Math.hypot(rx / asp, ry) / corner;
      let v = 1 - amount * Math.pow(Math.min(1.2, r), expo);
      if (mechanical > 0) v *= 1 - mechanical * smoothstep(0.82, 1.1, r);
      v = Math.max(0, v);
      const i = (y * w + x) * 4;
      out.d[i] *= v;
      out.d[i + 1] *= v;
      out.d[i + 2] *= v;
    }
  return out;
}

/**
 * Sensor / film finish: debayer softness (chroma smear), film grain that is
 * strongest in the midtones, and digital noise that lives in the shadows.
 */
export function sensor(src: FImg, s: { grain: number; grainSize: number; noise: number; debayer: number; frame: number; seed?: number; mono?: number }): FImg {
  const { w, h } = src;
  let img = src;
  if (s.debayer > 0.01) {
    const soft = blur(src, 1 + s.debayer * 3, 1 + s.debayer * 3);
    img = cloneImg(src);
    const d = img.d;
    for (let i = 0; i < d.length; i += 4) {
      const l = luma(d[i], d[i + 1], d[i + 2]);
      const ls = luma(soft.d[i], soft.d[i + 1], soft.d[i + 2]);
      const lm = l + (ls - l) * s.debayer * 0.35;
      for (let c = 0; c < 3; c += 1) d[i + c] = lm + (soft.d[i + c] - ls);
    }
  }
  if (s.grain <= 0 && s.noise <= 0) return img === src ? cloneImg(src) : img;
  const out = img === src ? cloneImg(src) : img;
  const d = out.d;
  const size = Math.max(0.35, s.grainSize);
  const seed = (s.seed ?? 0) * 101 + s.frame * 7.31;
  const mono = clamp01(s.mono ?? 0.6);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const l = Math.max(0, luma(d[i], d[i + 1], d[i + 2]));
      const disp = l / (1 + l);
      const mid = 4 * disp * (1 - disp);
      const shadow = 1 - smoothstep(0, 0.35, disp);
      const u = x / size;
      const v = y / size;
      const shared = valueNoise(u, v, seed) * 2 - 1;
      for (let c = 0; c < 3; c += 1) {
        const own = valueNoise(u + 17.3 * (c + 1), v - 9.1 * (c + 1), seed + c * 13) * 2 - 1;
        const g = shared * mono + own * (1 - mono);
        const n = (hash3(x, y, Math.floor(seed) + c * 31) * 2 - 1) * s.noise * 0.06 * shadow;
        d[i + c] = d[i + c] * (1 + g * s.grain * 0.22 * (0.35 + mid)) + g * s.grain * 0.004 + n;
      }
    }
  return out;
}

// ── Shared knob sets ────────────────────────────────────────────────────────

const BOKEH_KNOBS: NkParamDef[] = [
  int('blades', 'blades', 7, 0, 18, 'Anzahl der Blendenlamellen; 0 = runde Blende.'),
  f('roundness', 'roundness', 0.4, -0.3, 1, 0.01, undefined, '0 = gerade Lamellen (Polygon), 1 = Kreis, negativ = sternförmig eingedellt.'),
  f('rotation', 'rotation', 0, 0, 180, 0.5, '°'),
  f('catEye', "cat's eye", 0.3, 0, 1, 0.01, undefined, 'Mechanische Vignettierung: Bokeh wird zum Rand hin zur Katzenaugen-Form beschnitten.'),
  f('swirl', 'swirl', 0, 0, 1.5, 0.01, undefined, 'Tangentiale Streckung zum Rand (Wirbel-Bokeh alter Petzval/Biotar-Rechnungen).'),
  f('bokehSqueeze', 'bokeh squeeze', 1, 0.3, 2, 0.01, undefined, '< 1 = hochovale Bokeh wie bei anamorphotischen Objektiven.'),
];

const shapeOf = (ctx: NkContext): BokehShape => ({
  blades: ctx.p.n('blades'),
  roundness: ctx.p.n('roundness'),
  rotation: ctx.p.n('rotation'),
  catEye: ctx.p.n('catEye'),
  swirl: ctx.p.n('swirl'),
  squeeze: ctx.p.n('bokehSqueeze', 1),
});

/** Radius per pixel: base defocus (optionally from a depth map on A) plus field curvature towards the edges. */
function radiusFn(ctx: NkContext, basePx: number, fieldCurvature: number): (x: number, y: number) => number {
  const { w, h } = ctx;
  const norm = halfDiag(w, h);
  const depth = ctx.p.b('useDepth', false) ? ctx.input('a') : null;
  const focus = ctx.p.n('focusDepth', 0.5);
  const range = Math.max(1e-3, ctx.p.n('depthRange', 0.5));
  const edgePx = fieldCurvature * 6 * unit(ctx);
  return (x, y) => {
    let r = basePx;
    if (depth) {
      const i = (Math.min(h - 1, Math.floor(y)) * w + Math.min(w - 1, Math.floor(x))) * 4;
      r *= Math.min(1, Math.abs(depth.d[i] - focus) / range);
    }
    if (edgePx > 0) {
      const rr = (Math.hypot(x - w / 2, y - h / 2) / norm) ** 2;
      r += edgePx * rr;
    }
    return r;
  };
}

const flareKnobs = (prefix = ''): NkParamDef[] => [
  f(`${prefix}flare`, 'flare', prefix ? 0 : 0.6, 0, 4, 0.01, undefined, 'Stärke der Geisterbilder (Reflexe zwischen den Linsen), gespiegelt durch die Bildmitte.'),
  f(`${prefix}flareThreshold`, 'flare threshold', 1, 0, 8, 0.01, undefined, 'Nur Lichter über diesem linearen Wert erzeugen Flares.'),
  int(`${prefix}ghosts`, 'ghosts', 5, 0, 12),
  f(`${prefix}dispersal`, 'dispersal', 0.35, 0.05, 1, 0.01, undefined, 'Abstand der Geister entlang der optischen Achse.'),
  f(`${prefix}halo`, 'halo', 0.4, 0, 3, 0.01),
  f(`${prefix}haloWidth`, 'halo width', 0.45, 0.05, 0.9, 0.01),
  f(`${prefix}flareSoft`, 'ghost softness', 6, 0, 60, 0.5, 'px@1080'),
  f(`${prefix}flareChroma`, 'ghost chroma', 0.5, 0, 3, 0.01, undefined, 'Farbsäume der Geister (Dispersion der Vergütung).'),
  vec(`${prefix}coating`, 'coating tint', [0.6, 1, 0.75], 0, 2, 3, 0.01, 'Farbe der Vergütung: moderne Mehrschicht grün/magenta, unvergütet warm.'),
  f(`${prefix}streak`, 'streak', 0, 0, 4, 0.01, undefined, 'Anamorphotischer Lichtstreifen (horizontal).'),
  f(`${prefix}streakLength`, 'streak length', 600, 10, 3000, 1, 'px@1080'),
  vec(`${prefix}streakTint`, 'streak tint', [0.35, 0.6, 1.4], 0, 3, 3, 0.01),
];

const flareOf = (ctx: NkContext, prefix = ''): FlareSettings => {
  const u = unit(ctx);
  return {
    amount: ctx.p.n(`${prefix}flare`),
    threshold: ctx.p.n(`${prefix}flareThreshold`),
    ghosts: ctx.p.n(`${prefix}ghosts`),
    dispersal: ctx.p.n(`${prefix}dispersal`),
    halo: ctx.p.n(`${prefix}halo`),
    haloWidth: ctx.p.n(`${prefix}haloWidth`),
    softPx: ctx.p.n(`${prefix}flareSoft`) * u,
    chroma: ctx.p.n(`${prefix}flareChroma`),
    tint: rgb(ctx, `${prefix}coating`),
    streak: ctx.p.n(`${prefix}streak`),
    streakLength: ctx.p.n(`${prefix}streakLength`) * u,
    streakTint: rgb(ctx, `${prefix}streakTint`),
  };
};

// ── The all-in-one Lens node ────────────────────────────────────────────────

const LENS_KNOBS: NkParamDef[] = [
  // Geometry
  f('k1', 'distortion k1', 0, -0.4, 0.4, 0.001, undefined, 'Radiale Verzeichnung: negativ = Tonne (Weitwinkel), positiv = Kissen (Tele).'),
  f('k2', 'distortion k2', 0, -0.4, 0.4, 0.001),
  f('distSqueeze', 'anamorphic squeeze', 1, 0.5, 2.5, 0.01, undefined, 'Horizontale Streckung der Verzeichnung (anamorphotische Optik).'),
  f('breathing', 'breathing', 0, 0, 2, 0.01, undefined, 'Wie stark der Bildausschnitt beim Fokussieren pumpt.'),
  f('focusPull', 'focus pull', 0, -1, 1, 0.01, undefined, 'Fokusweg (animierbar); zusammen mit breathing ergibt das das Pumpen.'),
  // Aberration
  f('ca', 'lateral CA', 0, 0, 10, 0.01, 'px@1080', 'Farbquerfehler: Rot/Blau-Versatz in den Ecken.'),
  f('caAniso', 'CA anisotropy', 1, 0.5, 2.5, 0.01),
  f('bloom', 'spherical veil', 0, 0, 1.5, 0.01, undefined, 'Sphärische Aberration: weicher Schleier um scharfen Kern (offenblendig, Vintage).'),
  f('bloomSize', 'veil size', 8, 1, 60, 0.5, 'px@1080'),
  // Defocus
  f('defocus', 'defocus', 0, 0, 60, 0.1, 'px@1080', 'Unschärferadius. Mit use depth wird er pro Pixel aus der Tiefe (A) skaliert.'),
  bool('useDepth', 'use depth (A)', false, 'Tiefenbild am A-Eingang (rot) steuert die Unschärfe: 0 = Fokusebene.'),
  f('focusDepth', 'focus plane', 0.5, 0, 1, 0.001),
  f('depthRange', 'depth of field', 0.3, 0.001, 2, 0.001),
  ...BOKEH_KNOBS,
  f('fieldCurvature', 'field curvature', 0, 0, 1, 0.01, undefined, 'Bildfeldwölbung: Ränder werden auch ohne Defocus weich.'),
  f('axialCA', 'axial CA', 0, 0, 0.4, 0.005, undefined, 'Farblängsfehler: rote/blaue Säume an unscharfen Kanten (3× Rechenzeit).'),
  f('bokehGain', 'bokeh gain', 0.5, 0, 4, 0.01, undefined, 'Hebt Lichter vor dem Defocus an, damit helle Bokeh-Kugeln entstehen.'),
  // Diffusion and halation
  f('diffusion', 'diffusion', 0, 0, 1.5, 0.01, undefined, 'Diffusionsfilter (Mist): weicher, kontrastärmer, Lichter blühen.'),
  f('diffusionSize', 'diffusion size', 40, 2, 200, 0.5, 'px@1080'),
  f('blackLift', 'black lift', 0.3, 0, 2, 0.01),
  vec('diffusionTint', 'diffusion tint', [1, 1, 1], 0, 2, 3, 0.01),
  f('halation', 'halation', 0, 0, 3, 0.01, undefined, 'Rötlicher Lichthof um Spitzlichter (Film).'),
  f('halationSize', 'halation size', 40, 2, 200, 0.5, 'px@1080'),
  f('halationThreshold', 'halation threshold', 0.7, 0, 4, 0.01),
  vec('halationTint', 'halation tint', [1, 0.32, 0.12], 0, 2, 3, 0.01),
  // Flare
  ...flareKnobs(),
  // Dirt
  f('dirt', 'lens dirt', 0, 0, 1, 0.01, undefined, 'Schmutz und Staub auf der Frontlinse, sichtbar nur im Gegenlicht.'),
  f('dirtScale', 'dirt scale', 1, 0.3, 3, 0.01),
  int('dirtSeed', 'dirt seed', 1, 0, 999),
  // Vignette
  f('vignette', 'vignette', 0.25, 0, 1, 0.01, undefined, 'Optische Randabschattung (Stärke in der Ecke).'),
  f('vignetteFalloff', 'vignette falloff', 0.5, 0.05, 2, 0.01, undefined, 'Klein = nur ganz außen, groß = breiter Verlauf.'),
  f('vignetteAspect', 'vignette aspect', 1.3, 0.5, 2.5, 0.01),
  f('mechVignette', 'mechanical vignette', 0, 0, 1, 0.01, undefined, 'Harte Abschattung durch Fassung/Kompendium.'),
  // Sensor
  f('grain', 'grain', 0, 0, 3, 0.01),
  f('grainSize', 'grain size', 1, 0.3, 4, 0.01, 'px@1080'),
  f('noise', 'sensor noise', 0, 0, 2, 0.01),
  f('debayer', 'debayer softness', 0, 0, 1, 0.01, undefined, 'Leichtes Verschmieren der Farbe wie bei Bayer-Sensoren.'),
];

export function runLens(ctx: NkContext): FImg {
  const p = ctx.p;
  const u = unit(ctx);
  let img = ctx.inputOrBlack('input');
  const zoom = 1 + p.n('breathing') * 0.03 * p.n('focusPull');
  img = lensGeometry(img, p.n('k1'), p.n('k2'), p.n('distSqueeze', 1), zoom);
  img = lateralCA(img, p.n('ca') * u, p.n('caAniso', 1));
  const base = p.n('defocus') * u;
  const fc = p.n('fieldCurvature');
  if (base > 0.3 || fc > 0.005) {
    const src = boostHighlights(img, base > 0.3 ? p.n('bokehGain') : 0, 1);
    img = lensDefocus(src, radiusFn(ctx, base, fc), shapeOf(ctx), p.n('axialCA'), ctx.scale < 1 ? 0.6 : 1);
  }
  img = sphericalVeil(img, p.n('bloom'), p.n('bloomSize') * u);
  img = diffusion(img, p.n('diffusion'), p.n('diffusionSize') * u, p.n('blackLift'), rgb(ctx, 'diffusionTint'));
  img = halation(img, p.n('halation'), p.n('halationSize') * u, p.n('halationThreshold'), rgb(ctx, 'halationTint'));
  img = lensFlare(img, flareOf(ctx));
  img = lensDirt(img, p.n('dirt'), p.n('dirtScale', 1), p.n('dirtSeed', 1), 60 * u);
  img = vignette(img, p.n('vignette'), p.n('vignetteFalloff', 0.5), p.n('vignetteAspect', 1.3), p.n('mechVignette'));
  if (p.n('grain') > 0 || p.n('noise') > 0 || p.n('debayer') > 0.01)
    img = sensor(img, { grain: p.n('grain'), grainSize: p.n('grainSize', 1) * u, noise: p.n('noise'), debayer: p.n('debayer'), frame: ctx.frame });
  return img === ctx.input('input') ? cloneImg(img) : img;
}

export const LENS_KNOB_KEYS = LENS_KNOBS.map((k) => k.key);

export const LENS_OPS: NkOpDef[] = [
  op({
    id: 'Lens',
    label: 'Lens',
    cat: 'Lens',
    description: 'Komplettes Objektiv in einem Node: Verzeichnung, Farbfehler, Defocus mit Blendenform, Diffusion, Halation, Flares, Schmutz, Vignette und Sensor. Presets setzen alle Regler auf einmal.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'Source', a: 'Depth' },
    params: LENS_KNOBS,
    presets: allLensPresets,
    gizmo: true,
    keywords: ['objektiv', 'lens', 'look', 'glass', 'optik', 'preset', 'vintage', 'anamorph'],
    process: runLens,
  }),
  op({
    id: 'LensDefocus',
    label: 'LensDefocus',
    cat: 'Lens',
    description: 'Objektiv-Unschärfe mit echter Blendenform (Lamellen, Rundung), Katzenauge, Wirbel, ovalen Anamorph-Bokeh, Bildfeldwölbung und Farblängsfehler. Optional Tiefe am A-Eingang.',
    inputs: ['input', 'a'],
    inputLabels: { input: 'Source', a: 'Depth' },
    params: [
      f('defocus', 'defocus', 12, 0, 60, 0.1, 'px@1080'),
      bool('useDepth', 'use depth (A)', false),
      f('focusDepth', 'focus plane', 0.5, 0, 1, 0.001),
      f('depthRange', 'depth of field', 0.3, 0.001, 2, 0.001),
      ...BOKEH_KNOBS,
      f('fieldCurvature', 'field curvature', 0, 0, 1, 0.01),
      f('axialCA', 'axial CA', 0, 0, 0.4, 0.005),
      f('bokehGain', 'bokeh gain', 0.5, 0, 4, 0.01),
    ],
    keywords: ['bokeh', 'unschärfe', 'blende', 'iris', 'katzenauge', 'swirl', 'helios'],
    process: (ctx) => {
      const base = ctx.p.n('defocus') * unit(ctx);
      const src = boostHighlights(ctx.inputOrBlack('input'), ctx.p.n('bokehGain'), 1);
      return lensDefocus(src, radiusFn(ctx, base, ctx.p.n('fieldCurvature')), shapeOf(ctx), ctx.p.n('axialCA'), ctx.scale < 1 ? 0.6 : 1);
    },
  }),
  op({
    id: 'ChromaticAberration',
    label: 'ChromaticAberration',
    cat: 'Lens',
    description: 'Farbquerfehler: Rot wird nach außen, Blau nach innen versetzt — zum Rand hin stärker.',
    inputs: ['input'],
    params: [f('ca', 'amount', 2, -20, 20, 0.01, 'px@1080'), f('caAniso', 'anisotropy', 1, 0.5, 2.5, 0.01, undefined, '> 1 = horizontal betont (anamorphotisch).')],
    keywords: ['ca', 'farbsaum', 'fringe', 'aberration', 'prisma'],
    process: (ctx) => lateralCA(ctx.inputOrBlack('input'), ctx.p.n('ca') * unit(ctx), ctx.p.n('caAniso', 1)),
  }),
  op({
    id: 'Vignette',
    label: 'Vignette',
    cat: 'Lens',
    description: 'Randabschattung im Linearlicht: weicher optischer Abfall plus harte mechanische Kante.',
    inputs: ['input'],
    params: [
      f('vignette', 'amount', 0.4, 0, 1, 0.01),
      f('vignetteFalloff', 'falloff', 0.5, 0.05, 2, 0.01),
      f('vignetteAspect', 'aspect', 1.3, 0.5, 2.5, 0.01),
      f('mechVignette', 'mechanical', 0, 0, 1, 0.01),
    ],
    keywords: ['randabschattung', 'vignettierung', 'corner'],
    process: (ctx) => vignette(ctx.inputOrBlack('input'), ctx.p.n('vignette'), ctx.p.n('vignetteFalloff'), ctx.p.n('vignetteAspect'), ctx.p.n('mechVignette')),
  }),
  op({
    id: 'Breathing',
    label: 'Breathing',
    cat: 'Lens',
    description: 'Fokus-Atmen: der Bildausschnitt zoomt leicht mit dem Fokusweg. focus pull animieren.',
    inputs: ['input'],
    params: [f('breathing', 'breathing', 0.5, 0, 2, 0.01), f('focusPull', 'focus pull', 0, -1, 1, 0.01)],
    keywords: ['focus breathing', 'pumpen', 'schärfeverlagerung'],
    process: (ctx) => {
      const out = lensGeometry(ctx.inputOrBlack('input'), 0, 0, 1, 1 + ctx.p.n('breathing') * 0.03 * ctx.p.n('focusPull'));
      return out === ctx.input('input') ? cloneImg(out) : out;
    },
  }),
  op({
    id: 'Halation',
    label: 'Halation',
    cat: 'Lens',
    description: 'Rot-oranger Lichthof um helle Kanten, wie Licht, das von der Filmunterlage zurückstreut.',
    inputs: ['input'],
    params: [
      f('halation', 'amount', 0.8, 0, 3, 0.01),
      f('halationSize', 'size', 40, 2, 200, 0.5, 'px@1080'),
      f('halationThreshold', 'threshold', 0.7, 0, 4, 0.01),
      vec('halationTint', 'tint', [1, 0.32, 0.12], 0, 2, 3, 0.01),
    ],
    keywords: ['film', 'glow', 'cinestill', 'lichthof'],
    process: (ctx) => halation(ctx.inputOrBlack('input'), ctx.p.n('halation'), ctx.p.n('halationSize') * unit(ctx), ctx.p.n('halationThreshold'), rgb(ctx, 'halationTint')),
  }),
  op({
    id: 'Diffusion',
    label: 'Diffusion',
    cat: 'Lens',
    description: 'Diffusionsfilter vor dem Objektiv (Mist/Satin): weniger Kontrast, angehobene Schwärzen, blühende Lichter — energieerhaltend.',
    inputs: ['input'],
    params: [
      f('diffusion', 'amount', 0.4, 0, 1.5, 0.01),
      f('diffusionSize', 'size', 40, 2, 200, 0.5, 'px@1080'),
      f('blackLift', 'black lift', 0.3, 0, 2, 0.01),
      f('bloom', 'highlight bloom', 1, 0, 3, 0.01),
      vec('diffusionTint', 'tint', [1, 1, 1], 0, 2, 3, 0.01),
    ],
    keywords: ['pro mist', 'mist', 'black satin', 'glimmerglass', 'weichzeichner'],
    process: (ctx) => diffusion(ctx.inputOrBlack('input'), ctx.p.n('diffusion'), ctx.p.n('diffusionSize') * unit(ctx), ctx.p.n('blackLift'), rgb(ctx, 'diffusionTint'), ctx.p.n('bloom', 1)),
  }),
  op({
    id: 'LensFlare',
    label: 'LensFlare',
    cat: 'Lens',
    description: 'Flares aus den Lichtern des Bildes: Geisterbilder entlang der optischen Achse, Halo-Ring und anamorphotischer Streifen.',
    inputs: ['input'],
    params: flareKnobs(),
    keywords: ['flare', 'ghost', 'streak', 'anamorph', 'gegenlicht', 'j.j.'],
    process: (ctx) => lensFlare(ctx.inputOrBlack('input'), flareOf(ctx)),
  }),
  op({
    id: 'AnamorphicStreak',
    label: 'AnamorphicStreak',
    cat: 'Lens',
    description: 'Nur der horizontale Lichtstreifen anamorphotischer Objektive.',
    inputs: ['input'],
    params: [
      f('streak', 'amount', 1, 0, 4, 0.01),
      f('flareThreshold', 'threshold', 1, 0, 8, 0.01),
      f('streakLength', 'length', 800, 10, 3000, 1, 'px@1080'),
      vec('streakTint', 'tint', [0.35, 0.6, 1.4], 0, 3, 3, 0.01),
    ],
    keywords: ['streak', 'anamorph', 'blue line', 'lichtstreifen'],
    process: (ctx) => {
      const hi = highlights(ctx.inputOrBlack('input'), ctx.p.n('flareThreshold'), 1);
      const out = cloneImg(ctx.inputOrBlack('input'));
      addInto(out, blur(hi, ctx.p.n('streakLength') * unit(ctx), 1), ctx.p.n('streak'), rgb(ctx, 'streakTint'));
      return out;
    },
  }),
  op({
    id: 'LensDirt',
    label: 'LensDirt',
    cat: 'Lens',
    description: 'Prozeduraler Schmutz und Staub auf der Frontlinse; leuchtet nur dort auf, wo helles Licht darauf fällt.',
    inputs: ['input'],
    params: [f('dirt', 'amount', 0.4, 0, 1, 0.01), f('dirtScale', 'scale', 1, 0.3, 3, 0.01), int('dirtSeed', 'seed', 1, 0, 999), f('dirtGlow', 'glow size', 60, 5, 300, 1, 'px@1080')],
    keywords: ['schmutz', 'staub', 'dust', 'smudge', 'gegenlicht'],
    process: (ctx) => lensDirt(ctx.inputOrBlack('input'), ctx.p.n('dirt'), ctx.p.n('dirtScale'), ctx.p.n('dirtSeed'), ctx.p.n('dirtGlow') * unit(ctx)),
  }),
  op({
    id: 'Sensor',
    label: 'Sensor',
    cat: 'Lens',
    description: 'Aufnahme-Finish: Filmkorn (in den Mitteltönen am stärksten), Sensorrauschen (in den Schatten) und Debayer-Weichheit.',
    inputs: ['input'],
    params: [
      f('grain', 'grain', 0.8, 0, 3, 0.01),
      f('grainSize', 'grain size', 1, 0.3, 4, 0.01, 'px@1080'),
      f('mono', 'grain monochrome', 0.6, 0, 1, 0.01, undefined, '1 = Korn in allen Kanälen gleich (S/W-artig), 0 = unabhängige Farbschichten.'),
      f('noise', 'sensor noise', 0.1, 0, 2, 0.01),
      f('debayer', 'debayer softness', 0.2, 0, 1, 0.01),
      int('seed', 'seed', 0, 0, 999),
    ],
    keywords: ['grain', 'korn', 'noise', 'rauschen', 'film', 'sensor'],
    process: (ctx) =>
      sensor(ctx.inputOrBlack('input'), {
        grain: ctx.p.n('grain'),
        grainSize: ctx.p.n('grainSize') * unit(ctx),
        noise: ctx.p.n('noise'),
        debayer: ctx.p.n('debayer'),
        frame: ctx.frame,
        seed: ctx.p.n('seed'),
        mono: ctx.p.n('mono'),
      }),
  }),
];
