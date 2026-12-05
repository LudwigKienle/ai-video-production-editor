/**
 * Runs an nk node: reads its knobs, applies the shared Nuke knobs around the
 * op — (un)premult by alpha, channels, mask input with channel/invert, mix —
 * and returns a new float image. Pure (no DOM), so tests and exercise checks
 * can use it directly.
 */
import type { CompParamValue } from '../compModel.ts';
import { blank, cloneImg, luma, type FImg } from './image.ts';
import type { NkContext, NkOpDef, NkParamDef, ParamReader } from './types.ts';

export const CH = ['r', 'g', 'b', 'a'] as const;

export const CHANNEL_OPTIONS = [
  { value: 'rgba', label: 'rgba' },
  { value: 'rgb', label: 'rgb' },
  { value: 'alpha', label: 'alpha' },
  { value: 'red', label: 'rgba.red' },
  { value: 'green', label: 'rgba.green' },
  { value: 'blue', label: 'rgba.blue' },
];

export const MASK_CHANNEL_OPTIONS = [
  { value: 'alpha', label: 'rgba.alpha' },
  { value: 'red', label: 'rgba.red' },
  { value: 'green', label: 'rgba.green' },
  { value: 'blue', label: 'rgba.blue' },
  { value: 'luminance', label: 'Luminanz' },
  { value: 'none', label: 'none' },
];

/** The shared knobs every node gets (Nuke's node tab: channels, mask, mix). */
export function commonParams(op: NkOpDef): NkParamDef[] {
  const common = op.common ?? {};
  const out: NkParamDef[] = [];
  const generator = op.inputs.length === 0;
  if (!generator || op.cat === 'Draw') out.push({ t: 'e', key: 'channels', label: 'channels', def: common.channels ?? 'rgba', options: CHANNEL_OPTIONS, hint: 'In welche Kanäle das Ergebnis geschrieben wird; die übrigen kommen unverändert vom Eingang.' });
  if (common.unpremult) out.push({ t: 'b', key: 'unpremult', label: '(un)premult by alpha', def: false, hint: 'Vor dem Effekt durch Alpha teilen und danach wieder multiplizieren — Pflicht für Farbkorrekturen auf vormultiplizierten Bildern.' });
  if (common.mask !== false && !generator) {
    out.push({ t: 'e', key: 'maskChannel', label: 'mask', def: 'alpha', options: MASK_CHANNEL_OPTIONS, hint: 'Kanal des mask-Eingangs, der die Wirkung begrenzt (nur wenn mask verbunden ist).' });
    out.push({ t: 'b', key: 'invertMask', label: 'invert mask', def: false });
    out.push({ t: 'f', key: 'mix', label: 'mix', def: 1, min: 0, max: 1, step: 0.01, hint: 'Überblendung zwischen Eingang (0) und Ergebnis (1).' });
  }
  return out;
}

export const allParams = (op: NkOpDef): NkParamDef[] => [...op.params, ...commonParams(op)];

/** Stored default params of a node of this class. */
export function nkDefaults(op: NkOpDef): Record<string, CompParamValue> {
  const out: Record<string, CompParamValue> = {};
  for (const def of allParams(op)) {
    if (def.t === 'v') {
      if (Array.isArray(def.def)) def.def.slice(0, def.n).forEach((value, c) => (out[`${def.key}_${CH[c]}`] = value));
      else out[def.key] = def.def;
    } else out[def.key] = def.def;
  }
  return out;
}

export function makeReader(op: NkOpDef, params: Record<string, CompParamValue>): ParamReader {
  const defs = new Map(allParams(op).map((def) => [def.key, def]));
  const fallbackOf = (key: string) => defs.get(key)?.def;
  return {
    n(key, fallback) {
      const value = params[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
      if (typeof value === 'boolean') return value ? 1 : 0;
      const def = fallbackOf(key);
      return typeof def === 'number' ? def : fallback ?? 0;
    },
    s(key, fallback) {
      const value = params[key];
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      const def = fallbackOf(key);
      return typeof def === 'string' ? def : fallback ?? '';
    },
    b(key, fallback) {
      const value = params[key];
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') return value !== 0;
      if (value === 'true' || value === 'false') return value === 'true';
      const def = fallbackOf(key);
      return typeof def === 'boolean' ? def : fallback ?? false;
    },
    v(key, c) {
      const own = params[`${key}_${CH[c]}`];
      if (typeof own === 'number' && Number.isFinite(own)) return own;
      const all = params[key];
      if (typeof all === 'number' && Number.isFinite(all)) return all;
      const def = defs.get(key);
      if (def && def.t === 'v') return Array.isArray(def.def) ? def.def[c] ?? def.def[def.def.length - 1] ?? 0 : def.def;
      return 0;
    },
  };
}

export const channelMask = (channels: string): boolean[] => {
  switch (channels) {
    case 'rgb':
      return [true, true, true, false];
    case 'alpha':
      return [false, false, false, true];
    case 'red':
      return [true, false, false, false];
    case 'green':
      return [false, true, false, false];
    case 'blue':
      return [false, false, true, false];
    case 'none':
      return [false, false, false, false];
    default:
      return [true, true, true, true];
  }
};

export type NkRunEnv = {
  w: number;
  h: number;
  scale: number;
  time: number;
  fps: number;
};

export type NkInputs = { input?: FImg | null; a?: FImg | null; mask?: FImg | null };

const fit = (img: FImg | null | undefined, w: number, h: number): FImg | null => {
  if (!img) return null;
  if (img.w === w && img.h === h) return img;
  // Different size (should not happen inside one render): nearest resample.
  const out = blank(w, h);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(img.w - 1, Math.floor((x * img.w) / w));
      const sy = Math.min(img.h - 1, Math.floor((y * img.h) / h));
      out.d.set(img.d.subarray((sy * img.w + sx) * 4, (sy * img.w + sx) * 4 + 4), (y * w + x) * 4);
    }
  return out;
};

export function runNkOp(op: NkOpDef, params: Record<string, CompParamValue>, inputs: NkInputs, env: NkRunEnv): FImg {
  const { w, h } = env;
  const p = makeReader(op, params);
  const main = fit(inputs.input, w, h);
  const side = fit(inputs.a, w, h);
  const maskImg = fit(inputs.mask, w, h);
  const doUnpremult = Boolean(op.common?.unpremult) && p.b('unpremult');
  let mainIn = main;
  if (doUnpremult && main) {
    mainIn = cloneImg(main);
    const d = mainIn.d;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      if (a !== 0) {
        d[i] /= a;
        d[i + 1] /= a;
        d[i + 2] /= a;
      }
    }
  }
  const black = () => blank(w, h);
  const ctx: NkContext = {
    w,
    h,
    scale: env.scale,
    time: env.time,
    fps: env.fps,
    frame: Math.round(env.time * env.fps),
    p,
    input: (port) => (port === 'input' ? mainIn : side),
    inputOrBlack: (port) => (port === 'input' ? mainIn : side) ?? black(),
  };
  let result = op.process(ctx);
  if (result.w !== w || result.h !== h) result = fit(result, w, h)!;
  if (doUnpremult) {
    const d = result === mainIn ? (result = cloneImg(result)).d : result.d;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3];
      d[i] *= a;
      d[i + 1] *= a;
      d[i + 2] *= a;
    }
  }
  const generator = op.inputs.length === 0;
  const hasChannels = !generator || op.cat === 'Draw';
  const chans = hasChannels ? channelMask(p.s('channels', op.common?.channels ?? 'rgba')) : [true, true, true, true];
  const useMask = op.common?.mask !== false && !generator;
  const mix = useMask ? Math.min(1, Math.max(0, p.n('mix', 1))) : 1;
  const maskChannel = useMask ? p.s('maskChannel', 'alpha') : 'none';
  const invert = useMask && p.b('invertMask');
  const masked = useMask && maskImg && maskChannel !== 'none';
  const allChannels = chans.every(Boolean);
  if (allChannels && mix >= 1 && !masked) return result === main || result === mainIn ? cloneImg(result) : result;
  const base = main ?? black();
  const out = blank(w, h);
  const o = out.d;
  const b = base.d;
  const r = result.d;
  const md = maskImg?.d;
  const mc = maskChannel === 'red' ? 0 : maskChannel === 'green' ? 1 : maskChannel === 'blue' ? 2 : 3;
  for (let i = 0; i < o.length; i += 4) {
    let m = mix;
    if (masked && md) {
      let mv = maskChannel === 'luminance' ? luma(md[i], md[i + 1], md[i + 2]) : md[i + mc];
      mv = Math.min(1, Math.max(0, mv));
      m *= invert ? 1 - mv : mv;
    }
    for (let c = 0; c < 4; c += 1) o[i + c] = chans[c] ? b[i + c] + (r[i + c] - b[i + c]) * m : b[i + c];
  }
  return out;
}
