/**
 * Keyframe animation for set design objects, cameras and lights, modelled on Blender's F-curves.
 *
 * `SetDesignState.animation` holds one channel per animated property component (location.x,
 * rotation.z, lens …). Values use the Blender convention the UI and the agent tools speak:
 * location in metres with Z up, rotation as Blender Euler XYZ in degrees, scale per Blender axis,
 * lens in millimetres. Times are frames at `animation.fps`.
 *
 * Every segment starts at a key and uses that key's interpolation (constant, linear, bezier).
 * Bezier segments are cubic curves through the key's right handle and the next key's left handle;
 * auto handles are recomputed whenever keys change, free/aligned handles keep what was set.
 *
 * Everything here is pure: the bus commands, the timeline UI, playback and the MCP tools share it.
 */
import type {
  SetDesignAnimChannel,
  SetDesignAnimHandleType,
  SetDesignAnimInterpolation,
  SetDesignAnimKey,
  SetDesignAnimPath,
  SetDesignAnimation,
  SetDesignAsset,
  SetDesignCameraObject,
  SetDesignLight,
  SetDesignState,
  SetDesignTransform,
} from '../types';
import { fromBlenderLocation, fromBlenderRotation, fromBlenderScale, toBlenderLocation, toBlenderRotation, toBlenderScale, type RotationKind } from './coords.ts';
import { findSceneObject, replaceSceneObject, type SceneObjectRef } from './sceneModel.ts';

export const INTERPOLATIONS: SetDesignAnimInterpolation[] = ['constant', 'linear', 'bezier'];
export const HANDLE_TYPES: SetDesignAnimHandleType[] = ['auto_clamped', 'auto', 'vector', 'aligned', 'free'];
export const ANIM_PATHS: SetDesignAnimPath[] = ['location', 'rotation', 'scale', 'lens', 'focus_distance', 'fstop', 'power', 'intensity', 'temperature'];
const VECTOR_PATHS = new Set<SetDesignAnimPath>(['location', 'rotation', 'scale']);

export const DEFAULT_FPS = 24;
const MAX_CHANNELS = 2000;
const MAX_KEYS = 20000;
const MAX_FRAME = 1_000_000;

export const PATH_LABELS: Record<SetDesignAnimPath, string> = {
  location: 'Position',
  rotation: 'Rotation',
  scale: 'Skalierung',
  lens: 'Brennweite',
  focus_distance: 'Fokusdistanz',
  fstop: 'Blende',
  power: 'Leistung',
  intensity: 'Intensität',
  temperature: 'Farbtemperatur',
};
export const PATH_UNITS: Partial<Record<SetDesignAnimPath, string>> = { location: 'm', rotation: '°', lens: 'mm', focus_distance: 'm', power: 'W', temperature: 'K' };
export const AXIS_LABELS = ['X', 'Y', 'Z'];
/** Blender's channel colours: X red, Y green, Z blue; single-value channels orange. */
export const channelColor = (channel: Pick<SetDesignAnimChannel, 'path' | 'index'>) => (VECTOR_PATHS.has(channel.path) ? ['#e8575a', '#7cc148', '#4f8fe8'][channel.index] || '#e0a040' : '#e0a040');

/** Easing presets as cubic-bezier control points (x1, y1, x2, y2) inside a segment. */
export const EASING_PRESETS: Array<{ id: string; label: string; bezier?: [number, number, number, number]; interpolation?: SetDesignAnimInterpolation; handles?: SetDesignAnimHandleType }> = [
  { id: 'auto', label: 'Automatisch (Bezier)', interpolation: 'bezier', handles: 'auto_clamped' },
  { id: 'linear', label: 'Linear', interpolation: 'linear' },
  { id: 'constant', label: 'Konstant (Halten)', interpolation: 'constant' },
  { id: 'ease_in_out', label: 'Ease In/Out', bezier: [0.42, 0, 0.58, 1] },
  { id: 'ease_in', label: 'Ease In (langsam los)', bezier: [0.42, 0, 1, 1] },
  { id: 'ease_out', label: 'Ease Out (langsam an)', bezier: [0, 0, 0.58, 1] },
  { id: 'smooth', label: 'Sanft', bezier: [0.33, 0, 0.67, 1] },
  { id: 'strong_in_out', label: 'Stark In/Out', bezier: [0.8, 0, 0.2, 1] },
  { id: 'overshoot', label: 'Überschwingen', bezier: [0.34, 1.4, 0.64, 1] },
  { id: 'anticipate', label: 'Ausholen', bezier: [0.36, -0.4, 0.66, 1] },
];

// ── helpers ────────────────────────────────────────────────────────────────

const num = (value: unknown, fallback: number, min = -1e9, max = 1e9) => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const roundFrame = (frame: number) => Math.round(frame * 1000) / 1000;
const oneOf = <T extends string>(value: unknown, list: readonly T[], fallback: T): T => (typeof value === 'string' && (list as readonly string[]).includes(value) ? value as T : fallback);

export const channelId = (channel: Pick<SetDesignAnimChannel, 'target' | 'path' | 'index'>) => `${channel.target}|${channel.path}|${channel.index}`;
export const parseChannelId = (id: string) => {
  const parts = id.split('|');
  const index = Number(parts.pop());
  const path = parts.pop() as SetDesignAnimPath;
  return { target: parts.join('|'), path, index };
};

export const createAnimation = (fps = DEFAULT_FPS): SetDesignAnimation => ({ version: 1, fps, useProjectFps: true, frameStart: 1, frameEnd: 120, channels: [] });

const makeKey = (frame: number, value: number, interpolation: SetDesignAnimInterpolation = 'bezier'): SetDesignAnimKey => ({
  frame,
  value,
  interpolation,
  handleLeft: { frame: frame - 1, value },
  handleRight: { frame: frame + 1, value },
  handleLeftType: 'auto_clamped',
  handleRightType: 'auto_clamped',
});

// ── normalising (files, agents, old projects) ───────────────────────────────

const normalizeKey = (raw: unknown): SetDesignAnimKey | null => {
  const k = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!k) return null;
  const frame = num(k.frame, NaN, -MAX_FRAME, MAX_FRAME);
  const value = num(k.value, NaN);
  if (!Number.isFinite(frame) || !Number.isFinite(value)) return null;
  const point = (p: unknown, dx: number) => {
    const o = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    return { frame: num(o.frame, frame + dx, -MAX_FRAME, MAX_FRAME), value: num(o.value, value) };
  };
  const key: SetDesignAnimKey = {
    frame: roundFrame(frame),
    value,
    interpolation: oneOf(k.interpolation, INTERPOLATIONS, 'bezier'),
    handleLeft: point(k.handleLeft, -1),
    handleRight: point(k.handleRight, 1),
    handleLeftType: oneOf(k.handleLeftType, HANDLE_TYPES, 'auto_clamped'),
    handleRightType: oneOf(k.handleRightType, HANDLE_TYPES, 'auto_clamped'),
  };
  if (typeof k.easing === 'string' && k.easing) key.easing = k.easing.slice(0, 40);
  return key;
};

/** Accepts anything (old project, agent input, null) and returns a valid animation. Never throws. */
export const normalizeAnimation = (raw: unknown, fallbackFps = DEFAULT_FPS): SetDesignAnimation => {
  const base = createAnimation(fallbackFps);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const frameStart = Math.round(num(r.frameStart, base.frameStart, -MAX_FRAME, MAX_FRAME));
  const channels: SetDesignAnimChannel[] = [];
  const seen = new Set<string>();
  let budget = MAX_KEYS;
  for (const entry of Array.isArray(r.channels) ? r.channels.slice(0, MAX_CHANNELS) : []) {
    const c = (entry && typeof entry === 'object' ? entry : null) as Record<string, unknown> | null;
    if (!c || typeof c.target !== 'string' || !c.target) continue;
    const path = oneOf(c.path, ANIM_PATHS, 'location');
    if (c.path !== path) continue;
    const index = VECTOR_PATHS.has(path) ? Math.round(num(c.index, 0, 0, 2)) : 0;
    const channel: SetDesignAnimChannel = { target: c.target.slice(0, 200), path, index, keys: [] };
    const id = channelId(channel);
    if (seen.has(id)) continue;
    seen.add(id);
    const keys = (Array.isArray(c.keys) ? c.keys.slice(0, budget) : []).map(normalizeKey).filter((k): k is SetDesignAnimKey => !!k);
    budget -= keys.length;
    channel.keys = dedupeKeys(keys);
    if (c.mute === true) channel.mute = true;
    channels.push(recalcHandles(channel));
  }
  return {
    version: 1,
    fps: Math.round(num(r.fps, base.fps, 1, 240) * 1000) / 1000,
    useProjectFps: r.useProjectFps !== false,
    frameStart,
    frameEnd: Math.max(frameStart + 1, Math.round(num(r.frameEnd, base.frameEnd, -MAX_FRAME, MAX_FRAME))),
    channels,
  };
};

const dedupeKeys = (keys: SetDesignAnimKey[]) => {
  const byFrame = new Map<number, SetDesignAnimKey>();
  for (const key of keys) byFrame.set(key.frame, key);
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame);
};

// ── handles ────────────────────────────────────────────────────────────────

const isAuto = (type: SetDesignAnimHandleType) => type === 'auto' || type === 'auto_clamped';

/**
 * Recompute auto and vector handles (Blender-like). Handles stay a third of the way to the
 * neighbouring key in time; auto-clamped handles are flat on extremes and never overshoot.
 */
export const recalcHandles = (channel: SetDesignAnimChannel): SetDesignAnimChannel => {
  const keys = channel.keys.map((k) => ({ ...k, handleLeft: { ...k.handleLeft }, handleRight: { ...k.handleRight } }));
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const prev = keys[i - 1];
    const next = keys[i + 1];
    const dxPrev = prev ? Math.max(1e-6, k.frame - prev.frame) : 1;
    const dxNext = next ? Math.max(1e-6, next.frame - k.frame) : 1;
    let slope = 0;
    const clamped = k.handleLeftType === 'auto_clamped' || k.handleRightType === 'auto_clamped';
    if (prev && next) {
      slope = (next.value - prev.value) / (next.frame - prev.frame);
      if (clamped) {
        const extreme = (k.value >= prev.value && k.value >= next.value) || (k.value <= prev.value && k.value <= next.value);
        if (extreme) slope = 0;
        else {
          // No overshoot: the handle values stay between this key and its neighbours.
          const limit = Math.min((3 * Math.abs(next.value - k.value)) / dxNext, (3 * Math.abs(k.value - prev.value)) / dxPrev);
          slope = Math.sign(slope) * Math.min(Math.abs(slope), limit);
        }
      }
    } else if (!clamped && (prev || next)) {
      const other = (next || prev)!;
      slope = (other.value - k.value) / (other.frame - k.frame || 1);
    }
    if (isAuto(k.handleLeftType)) k.handleLeft = { frame: k.frame - dxPrev / 3, value: k.value - (slope * dxPrev) / 3 };
    if (isAuto(k.handleRightType)) k.handleRight = { frame: k.frame + dxNext / 3, value: k.value + (slope * dxNext) / 3 };
    if (k.handleLeftType === 'vector') k.handleLeft = prev ? { frame: k.frame - dxPrev / 3, value: k.value + (prev.value - k.value) / 3 } : { frame: k.frame - 1, value: k.value };
    if (k.handleRightType === 'vector') k.handleRight = next ? { frame: k.frame + dxNext / 3, value: k.value + (next.value - k.value) / 3 } : { frame: k.frame + 1, value: k.value };
    // Handles never point across their key in time.
    if (k.handleLeft.frame > k.frame) k.handleLeft.frame = k.frame;
    if (k.handleRight.frame < k.frame) k.handleRight.frame = k.frame;
  }
  return { ...channel, keys };
};

// ── evaluation ─────────────────────────────────────────────────────────────

const cubic = (p0: number, p1: number, p2: number, p3: number, t: number) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
};
const cubicDerivative = (p0: number, p1: number, p2: number, p3: number, t: number) => {
  const u = 1 - t;
  return 3 * u * u * (p1 - p0) + 6 * u * t * (p2 - p1) + 3 * t * t * (p3 - p2);
};

/** Control points of a bezier segment, with handles shortened so time never runs backwards. */
export const segmentControlPoints = (a: SetDesignAnimKey, b: SetDesignAnimKey) => {
  const span = b.frame - a.frame;
  let h1 = { frame: a.handleRight.frame - a.frame, value: a.handleRight.value - a.value };
  let h2 = { frame: b.handleLeft.frame - b.frame, value: b.handleLeft.value - b.value };
  h1 = { frame: Math.max(0, h1.frame), value: h1.value };
  h2 = { frame: Math.min(0, h2.frame), value: h2.value };
  const total = h1.frame - h2.frame;
  if (total > span && total > 0) {
    const f = span / total;
    h1 = { frame: h1.frame * f, value: h1.value * f };
    h2 = { frame: h2.frame * f, value: h2.value * f };
  }
  return {
    p0: { frame: a.frame, value: a.value },
    p1: { frame: a.frame + h1.frame, value: a.value + h1.value },
    p2: { frame: b.frame + h2.frame, value: b.value + h2.value },
    p3: { frame: b.frame, value: b.value },
  };
};

const evaluateBezier = (a: SetDesignAnimKey, b: SetDesignAnimKey, frame: number) => {
  const { p0, p1, p2, p3 } = segmentControlPoints(a, b);
  // Solve x(t) = frame: Newton steps with a bisection fallback (x(t) is monotonic).
  let lo = 0; let hi = 1;
  let t = (frame - a.frame) / (b.frame - a.frame);
  for (let i = 0; i < 24; i += 1) {
    const x = cubic(p0.frame, p1.frame, p2.frame, p3.frame, t) - frame;
    if (Math.abs(x) < 1e-7) break;
    if (x > 0) hi = t; else lo = t;
    const d = cubicDerivative(p0.frame, p1.frame, p2.frame, p3.frame, t);
    let next = d > 1e-9 ? t - x / d : (lo + hi) / 2;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    t = next;
  }
  return cubic(p0.value, p1.value, p2.value, p3.value, t);
};

/** Value of a channel at a frame (constant extrapolation before the first and after the last key). */
export const evaluateChannel = (channel: Pick<SetDesignAnimChannel, 'keys'>, frame: number): number | null => {
  const keys = channel.keys;
  if (!keys.length) return null;
  if (frame <= keys[0].frame) return keys[0].value;
  const last = keys[keys.length - 1];
  if (frame >= last.frame) return last.value;
  let lo = 0; let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].frame <= frame) lo = mid; else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  if (a.interpolation === 'constant') return a.value;
  if (a.interpolation === 'linear') return a.value + ((b.value - a.value) * (frame - a.frame)) / (b.frame - a.frame);
  return evaluateBezier(a, b, frame);
};

// ── object properties ──────────────────────────────────────────────────────

type ObjectKind = SceneObjectRef['kind'];
const rotationKind = (kind: ObjectKind): RotationKind => (kind === 'asset' ? 'mesh' : kind);

/** Properties that can be keyed on an object of this kind. */
export const animatablePaths = (ref: SceneObjectRef): SetDesignAnimPath[] => {
  if (ref.kind === 'asset') return ['location', 'rotation', 'scale'];
  if (ref.kind === 'camera') return ['location', 'rotation', 'lens', 'focus_distance', 'fstop'];
  const light = ref.object;
  const paths: SetDesignAnimPath[] = light.type === 'ambient' ? [] : ['location', 'rotation'];
  paths.push(typeof light.power === 'number' ? 'power' : 'intensity');
  if (light.useTemperature) paths.push('temperature');
  return paths;
};

/** Default keyed set for "insert keyframe" (Blender: Location/Rotation/Scale, plus lens or power). */
export const defaultKeyPaths = (ref: SceneObjectRef): SetDesignAnimPath[] => {
  if (ref.kind === 'asset') return ['location', 'rotation', 'scale'];
  if (ref.kind === 'camera') return ['location', 'rotation', 'lens'];
  return animatablePaths(ref).filter((p) => p !== 'temperature');
};

export const pathComponents = (path: SetDesignAnimPath) => (VECTOR_PATHS.has(path) ? 3 : 1);

const vecArr = (v: SetDesignTransform) => [v.x, v.y, v.z];

/** Current (stored) value of one property component in the Blender convention. */
export const readProperty = (ref: SceneObjectRef, path: SetDesignAnimPath, index = 0): number | null => {
  const o = ref.object as Partial<SetDesignAsset & SetDesignCameraObject & SetDesignLight>;
  switch (path) {
    case 'location': return o.position ? vecArr(toBlenderLocation(o.position))[index] : null;
    case 'rotation': return vecArr(toBlenderRotation(o.rotation || { x: 0, y: 0, z: 0 }, rotationKind(ref.kind)))[index];
    case 'scale': return ref.kind === 'asset' ? vecArr(toBlenderScale(ref.object.scale))[index] : null;
    case 'lens': return ref.kind === 'camera' ? ref.object.lensMm : null;
    case 'focus_distance': return ref.kind === 'camera' ? ref.object.focusDistance ?? 3 : null;
    case 'fstop': return ref.kind === 'camera' ? ref.object.fStop ?? 2.8 : null;
    case 'power': return ref.kind === 'light' ? ref.object.power ?? null : null;
    case 'intensity': return ref.kind === 'light' ? ref.object.intensity : null;
    case 'temperature': return ref.kind === 'light' ? ref.object.temperature ?? 6500 : null;
    default: return null;
  }
};

const fromArr = (a: number[]): SetDesignTransform => ({ x: a[0], y: a[1], z: a[2] });

/** Object with the given Blender-convention values written into it (only the given paths). */
const writeProperties = (ref: SceneObjectRef, values: Map<SetDesignAnimPath, Array<number | undefined>>) => {
  const o = { ...ref.object } as Record<string, unknown> & Partial<SetDesignAsset & SetDesignCameraObject & SetDesignLight>;
  const merged = (path: SetDesignAnimPath) => {
    const over = values.get(path)!;
    return [0, 1, 2].map((i) => over[i] ?? readProperty(ref, path, i) ?? 0);
  };
  for (const path of values.keys()) {
    const over = values.get(path)!;
    if (path === 'location' && o.position) o.position = fromBlenderLocation(fromArr(merged(path)));
    else if (path === 'rotation') o.rotation = fromBlenderRotation(fromArr(merged(path)), rotationKind(ref.kind));
    else if (path === 'scale' && ref.kind === 'asset') o.scale = fromBlenderScale(fromArr(merged(path)));
    else if (over[0] === undefined) continue;
    else if (path === 'lens' && ref.kind === 'camera') o.lensMm = Math.max(1, over[0]);
    else if (path === 'focus_distance' && ref.kind === 'camera') o.focusDistance = Math.max(0.01, over[0]);
    else if (path === 'fstop' && ref.kind === 'camera') o.fStop = Math.max(0.5, over[0]);
    else if (path === 'power' && ref.kind === 'light') o.power = Math.max(0, over[0]);
    else if (path === 'intensity' && ref.kind === 'light') o.intensity = Math.max(0, over[0]);
    else if (path === 'temperature' && ref.kind === 'light') o.temperature = Math.min(40000, Math.max(800, over[0]));
  }
  return o as unknown as SetDesignAsset | SetDesignCameraObject | SetDesignLight;
};

const nearlySame = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const x = a as Record<string, number>; const y = b as Record<string, number>;
    return nearlySame(x.x, y.x) && nearlySame(x.y, y.y) && nearlySame(x.z, y.z);
  }
  return a === b;
};

/**
 * The scene as it looks at `frame`: animated properties replaced by their curve values.
 * Returns the same object when nothing changes (cheap identity checks for React and the bus).
 */
export const applyAnimation = (scene: SetDesignState, frame: number): SetDesignState => {
  const anim = scene.animation;
  if (!anim || !anim.channels.length) return scene;
  const byTarget = new Map<string, Map<SetDesignAnimPath, Array<number | undefined>>>();
  for (const channel of anim.channels) {
    if (channel.mute || !channel.keys.length) continue;
    const value = evaluateChannel(channel, frame);
    if (value === null) continue;
    let paths = byTarget.get(channel.target);
    if (!paths) byTarget.set(channel.target, (paths = new Map()));
    const list = paths.get(channel.path) || [undefined, undefined, undefined];
    list[channel.index] = value;
    paths.set(channel.path, list);
  }
  let next = scene;
  for (const [target, paths] of byTarget) {
    const ref = findSceneObject(next, target);
    if (!ref || ref.object.id !== target) continue;
    const written = writeProperties(ref, paths) as unknown as Record<string, unknown>;
    const before = ref.object as unknown as Record<string, unknown>;
    const changed = ['position', 'rotation', 'scale', 'lensMm', 'focusDistance', 'fStop', 'power', 'intensity', 'temperature'].some((key) => !nearlySame(written[key], before[key]));
    if (changed) next = replaceSceneObject(next, ref, written as never);
  }
  return next;
};

// ── editing (pure: animation in, animation out) ────────────────────────────

export type KeyRef = { channel: string; frame: number };
export const keyRefId = (ref: KeyRef) => `${ref.channel}@${roundFrame(ref.frame)}`;

const withChannel = (anim: SetDesignAnimation, channel: SetDesignAnimChannel): SetDesignAnimation => {
  const id = channelId(channel);
  const exists = anim.channels.some((c) => channelId(c) === id);
  const channels = exists ? anim.channels.map((c) => (channelId(c) === id ? channel : c)) : [...anim.channels, channel];
  return { ...anim, channels: channels.filter((c) => c.keys.length > 0) };
};

/** Insert or replace a key (Blender: replacing keeps the key's interpolation and handle types). */
export const insertKey = (
  anim: SetDesignAnimation,
  input: { target: string; path: SetDesignAnimPath; index?: number; frame: number; value: number; interpolation?: SetDesignAnimInterpolation; handleType?: SetDesignAnimHandleType },
): SetDesignAnimation => {
  const index = VECTOR_PATHS.has(input.path) ? Math.round(input.index ?? 0) : 0;
  if (index < 0 || index > 2) throw new Error('index must be 0, 1 or 2 (x, y, z).');
  if (!Number.isFinite(input.frame) || !Number.isFinite(input.value)) throw new Error('frame and value must be numbers.');
  const frame = roundFrame(input.frame);
  const id = channelId({ target: input.target, path: input.path, index });
  const channel = anim.channels.find((c) => channelId(c) === id) || { target: input.target, path: input.path, index, keys: [] };
  const existing = channel.keys.find((k) => k.frame === frame);
  const key: SetDesignAnimKey = existing
    ? { ...existing, value: input.value, handleLeft: { frame: existing.handleLeft.frame, value: existing.handleLeft.value + input.value - existing.value }, handleRight: { frame: existing.handleRight.frame, value: existing.handleRight.value + input.value - existing.value } }
    : makeKey(frame, input.value, input.interpolation || 'bezier');
  if (input.interpolation) key.interpolation = input.interpolation;
  if (input.handleType) { key.handleLeftType = input.handleType; key.handleRightType = input.handleType; }
  const keys = dedupeKeys([...channel.keys.filter((k) => k.frame !== frame), key]);
  return withChannel(anim, recalcHandles({ ...channel, keys }));
};

/**
 * A rotation read from the object (−180…180) shifted by whole turns to sit next to the curve's
 * neighbouring key, so a key at 180° after one at 90° does not spin back through 0 (Euler filter).
 */
export const continuousAngle = (anim: SetDesignAnimation, target: string, index: number, frame: number, value: number) => {
  const channel = anim.channels.find((c) => c.target === target && c.path === 'rotation' && c.index === index);
  if (!channel?.keys.length) return value;
  const f = roundFrame(frame);
  const before = [...channel.keys].reverse().find((k) => k.frame < f);
  const neighbour = before || channel.keys.find((k) => k.frame > f);
  if (!neighbour) return value;
  return value + 360 * Math.round((neighbour.value - value) / 360);
};

/** Apply `fn` to the selected keys of each channel; then re-sort, dedupe and recompute handles. */
const mapKeys = (anim: SetDesignAnimation, refs: KeyRef[], fn: (key: SetDesignAnimKey, channel: SetDesignAnimChannel, next: SetDesignAnimKey | undefined) => SetDesignAnimKey | null) => {
  const selected = new Map<string, Set<number>>();
  for (const ref of refs) {
    const set = selected.get(ref.channel) || new Set<number>();
    set.add(roundFrame(ref.frame));
    selected.set(ref.channel, set);
  }
  let touched = 0;
  const channels = anim.channels.map((channel) => {
    const frames = selected.get(channelId(channel));
    if (!frames) return channel;
    const keys: SetDesignAnimKey[] = [];
    channel.keys.forEach((key, i) => {
      if (!frames.has(key.frame)) { keys.push(key); return; }
      touched += 1;
      const out = fn(key, channel, channel.keys[i + 1]);
      if (out) keys.push(out);
    });
    return recalcHandles({ ...channel, keys: dedupeKeys(keys) });
  });
  return { anim: { ...anim, channels: channels.filter((c) => c.keys.length > 0) }, touched };
};

/** Every key of the given channels (or of all channels of the given objects). */
export const keysOf = (anim: SetDesignAnimation, filter: { channels?: string[]; targets?: string[]; frames?: number[] } = {}): KeyRef[] => {
  const out: KeyRef[] = [];
  const frames = filter.frames ? new Set(filter.frames.map(roundFrame)) : null;
  for (const channel of anim.channels) {
    const id = channelId(channel);
    if (filter.channels && !filter.channels.includes(id)) continue;
    if (filter.targets && !filter.targets.includes(channel.target)) continue;
    for (const key of channel.keys) if (!frames || frames.has(key.frame)) out.push({ channel: id, frame: key.frame });
  }
  return out;
};

export const deleteKeys = (anim: SetDesignAnimation, refs: KeyRef[]) => mapKeys(anim, refs, () => null);

/** Move keys (with their handles) by whole/sub frames in time and by a value offset. */
export const moveKeys = (anim: SetDesignAnimation, refs: KeyRef[], deltaFrame: number, deltaValue = 0) => {
  const df = roundFrame(deltaFrame);
  // Unselected keys at a target frame are overwritten, as in Blender.
  const moved = new Set(refs.map(keyRefId));
  const targets = new Map<string, Set<number>>();
  for (const ref of refs) {
    const set = targets.get(ref.channel) || new Set<number>();
    set.add(roundFrame(ref.frame + df));
    targets.set(ref.channel, set);
  }
  const cleared = { ...anim, channels: anim.channels.map((c) => {
    const t = targets.get(channelId(c));
    return t ? { ...c, keys: c.keys.filter((k) => moved.has(keyRefId({ channel: channelId(c), frame: k.frame })) || !t.has(k.frame)) } : c;
  }) };
  return mapKeys(cleared, refs, (key) => ({
    ...key,
    frame: roundFrame(key.frame + df),
    value: key.value + deltaValue,
    handleLeft: { frame: key.handleLeft.frame + df, value: key.handleLeft.value + deltaValue },
    handleRight: { frame: key.handleRight.frame + df, value: key.handleRight.value + deltaValue },
  }));
};

/** Set frame and/or value of single keys (absolute). */
export const setKeyValues = (anim: SetDesignAnimation, edits: Array<KeyRef & { newFrame?: number; value?: number }>) => {
  let next = anim;
  for (const edit of edits) {
    const channel = next.channels.find((c) => channelId(c) === edit.channel);
    const key = channel?.keys.find((k) => k.frame === roundFrame(edit.frame));
    if (!channel || !key) throw new Error(`No key at frame ${edit.frame} on ${edit.channel}.`);
    const df = edit.newFrame !== undefined ? edit.newFrame - key.frame : 0;
    const dv = edit.value !== undefined ? edit.value - key.value : 0;
    next = moveKeys(next, [{ channel: edit.channel, frame: key.frame }], df, dv).anim;
  }
  return next;
};

export const setInterpolation = (anim: SetDesignAnimation, refs: KeyRef[], interpolation: SetDesignAnimInterpolation) =>
  mapKeys(anim, refs, (key) => ({ ...key, interpolation, easing: undefined }));

export const setHandleType = (anim: SetDesignAnimation, refs: KeyRef[], type: SetDesignAnimHandleType, side: 'both' | 'left' | 'right' = 'both') =>
  mapKeys(anim, refs, (key) => ({
    ...key,
    ...(side !== 'right' ? { handleLeftType: type } : {}),
    ...(side !== 'left' ? { handleRightType: type } : {}),
  }));

/**
 * Move one bezier handle of a key. Aligned handles keep the opposite handle on the same line
 * (its length is kept); auto handles become aligned, vector handles free (Blender behaviour).
 */
export const setHandle = (anim: SetDesignAnimation, ref: KeyRef, side: 'left' | 'right', point: { frame: number; value: number }) => {
  const result = mapKeys(anim, [ref], (key) => {
    const own = side === 'left' ? key.handleLeftType : key.handleRightType;
    const other = side === 'left' ? key.handleRightType : key.handleLeftType;
    const newType: SetDesignAnimHandleType = own === 'vector' ? 'free' : isAuto(own) ? 'aligned' : own;
    const otherType: SetDesignAnimHandleType = isAuto(other) && newType === 'aligned' ? 'aligned' : other === 'vector' ? 'free' : other;
    const p = side === 'left' ? { frame: Math.min(key.frame, point.frame), value: point.value } : { frame: Math.max(key.frame, point.frame), value: point.value };
    const out: SetDesignAnimKey = { ...key, handleLeft: { ...key.handleLeft }, handleRight: { ...key.handleRight } };
    if (side === 'left') { out.handleLeft = p; out.handleLeftType = newType; out.handleRightType = otherType; } else { out.handleRight = p; out.handleRightType = newType; out.handleLeftType = otherType; }
    if (newType === 'aligned' && otherType === 'aligned') {
      const o = side === 'left' ? out.handleRight : out.handleLeft;
      const len = Math.hypot(o.frame - key.frame, o.value - key.value);
      const dx = p.frame - key.frame; const dy = p.value - key.value;
      const l = Math.hypot(dx, dy);
      if (l > 1e-9) {
        const mirrored = { frame: key.frame - (dx / l) * len, value: key.value - (dy / l) * len };
        if (side === 'left') out.handleRight = mirrored; else out.handleLeft = mirrored;
      }
    }
    return { ...out, interpolation: 'bezier', easing: undefined };
  });
  if (!result.touched) throw new Error(`No key at frame ${ref.frame} on ${ref.channel}.`);
  return result.anim;
};

/**
 * Apply an easing preset to the segments that start at the selected keys (the segment to the
 * next key). Interpolation presets (linear, constant, auto) also apply to the last key.
 */
export const applyEasing = (anim: SetDesignAnimation, refs: KeyRef[], presetId: string) => {
  const preset = EASING_PRESETS.find((p) => p.id === presetId);
  if (!preset) throw new Error(`easing must be one of ${EASING_PRESETS.map((p) => p.id).join(', ')}.`);
  if (!preset.bezier) {
    return mapKeys(anim, refs, (key) => ({
      ...key,
      interpolation: preset.interpolation || 'bezier',
      ...(preset.handles ? { handleLeftType: preset.handles, handleRightType: preset.handles } : {}),
      easing: preset.id,
    }));
  }
  const [x1, y1, x2, y2] = preset.bezier;
  // First pass: right handles of the selected keys; remember the left handles of their next keys.
  const nextLeft: KeyRef[] = [];
  const leftPoints = new Map<string, { frame: number; value: number }>();
  const first = mapKeys(anim, refs, (key, channel, next) => {
    if (!next) return key;
    const span = next.frame - key.frame;
    const dv = next.value - key.value;
    const ref = { channel: channelId(channel), frame: next.frame };
    nextLeft.push(ref);
    leftPoints.set(keyRefId(ref), { frame: key.frame + x2 * span, value: key.value + y2 * dv });
    return {
      ...key,
      interpolation: 'bezier',
      easing: preset.id,
      handleRightType: 'free',
      handleLeftType: isAuto(key.handleLeftType) ? 'free' : key.handleLeftType,
      handleRight: { frame: key.frame + x1 * span, value: key.value + y1 * dv },
    };
  });
  const second = mapKeys(first.anim, nextLeft, (key) => ({
    ...key,
    handleLeftType: 'free',
    handleRightType: isAuto(key.handleRightType) ? 'free' : key.handleRightType,
  }));
  // Then write the left handle points (after the handle recompute, so they are not overwritten).
  const channels = second.anim.channels.map((channel) => {
    const id = channelId(channel);
    let changed = false;
    const keys = channel.keys.map((key) => {
      const point = leftPoints.get(keyRefId({ channel: id, frame: key.frame }));
      if (!point) return key;
      changed = true;
      return { ...key, handleLeft: point };
    });
    return changed ? { ...channel, keys } : channel;
  });
  return { anim: { ...second.anim, channels }, touched: first.touched };
};

// ── clipboard ──────────────────────────────────────────────────────────────

export type KeyClipboard = { fromFrame: number; entries: Array<{ channel: string; offset: number; key: SetDesignAnimKey }> };

export const copyKeys = (anim: SetDesignAnimation, refs: KeyRef[]): KeyClipboard => {
  const wanted = new Set(refs.map(keyRefId));
  const entries: KeyClipboard['entries'] = [];
  let fromFrame = Infinity;
  for (const channel of anim.channels) {
    const id = channelId(channel);
    for (const key of channel.keys) {
      if (!wanted.has(keyRefId({ channel: id, frame: key.frame }))) continue;
      fromFrame = Math.min(fromFrame, key.frame);
      entries.push({ channel: id, offset: 0, key });
    }
  }
  if (!entries.length) return { fromFrame: 0, entries: [] };
  for (const entry of entries) entry.offset = entry.key.frame - fromFrame;
  return { fromFrame, entries };
};

/**
 * Paste copied keys so the earliest lands on `frame`. With `toTarget` the keys go to that object
 * (same property and axis), so motion can be copied between objects.
 */
export const pasteKeys = (anim: SetDesignAnimation, clipboard: KeyClipboard, frame: number, toTarget?: string): { anim: SetDesignAnimation; pasted: KeyRef[] } => {
  let next = anim;
  const pasted: KeyRef[] = [];
  for (const entry of clipboard.entries) {
    const source = parseChannelId(entry.channel);
    const target = toTarget || source.target;
    const at = roundFrame(frame + entry.offset);
    const df = at - entry.key.frame;
    const id = channelId({ target, path: source.path, index: source.index });
    const channel = next.channels.find((c) => channelId(c) === id) || { target, path: source.path, index: source.index, keys: [] };
    const key: SetDesignAnimKey = {
      ...entry.key,
      frame: at,
      handleLeft: { frame: entry.key.handleLeft.frame + df, value: entry.key.handleLeft.value },
      handleRight: { frame: entry.key.handleRight.frame + df, value: entry.key.handleRight.value },
    };
    next = withChannel(next, recalcHandles({ ...channel, keys: dedupeKeys([...channel.keys.filter((k) => k.frame !== at), key]) }));
    pasted.push({ channel: id, frame: at });
  }
  return { anim: next, pasted };
};

// ── object keys and summaries ──────────────────────────────────────────────

/** Key the current values of an object's properties at `frame`. */
export const keyObject = (scene: SetDesignState, anim: SetDesignAnimation, target: string, paths: SetDesignAnimPath[] | null, frame: number, interpolation?: SetDesignAnimInterpolation) => {
  const ref = findSceneObject(scene, target);
  if (!ref) throw new Error(`No object "${target}" in the set.`);
  const allowed = animatablePaths(ref);
  const list = paths && paths.length ? paths : defaultKeyPaths(ref);
  const bad = list.filter((p) => !allowed.includes(p));
  if (bad.length) throw new Error(`${ref.object.name || ref.object.id} has no ${bad.join(', ')} (keyable: ${allowed.join(', ')}).`);
  let next = anim;
  let count = 0;
  for (const path of list) {
    for (let index = 0; index < pathComponents(path); index += 1) {
      const raw = readProperty(ref, path, index);
      if (raw === null) continue;
      const value = path === 'rotation' ? continuousAngle(next, ref.object.id, index, frame, raw) : raw;
      next = insertKey(next, { target: ref.object.id, path, index, frame, value, interpolation });
      count += 1;
    }
  }
  return { anim: next, keys: count, target: ref.object.id };
};

/** Last keyed frame of all channels (for the default frame range). */
export const keyRange = (anim: SetDesignAnimation) => {
  let min = Infinity; let max = -Infinity;
  for (const channel of anim.channels) for (const key of channel.keys) { min = Math.min(min, key.frame); max = Math.max(max, key.frame); }
  return Number.isFinite(min) ? { min, max } : null;
};

/** Readable description of a channel, e.g. "Würfel · Position Z". */
export const channelLabel = (scene: SetDesignState, channel: SetDesignAnimChannel) => {
  const ref = findSceneObject(scene, channel.target);
  const name = ref?.object.name || channel.target;
  return `${name} · ${PATH_LABELS[channel.path]}${pathComponents(channel.path) > 1 ? ` ${AXIS_LABELS[channel.index]}` : ''}`;
};

/** Drop channels whose object no longer exists. */
export const pruneAnimation = (scene: SetDesignState, anim: SetDesignAnimation) => {
  const ids = new Set([...scene.assets, ...(scene.cameras || []), ...scene.lights].map((o) => o.id));
  const channels = anim.channels.filter((c) => ids.has(c.target));
  return channels.length === anim.channels.length ? anim : { ...anim, channels };
};

/** Compact agent-facing description of a channel. */
export const describeChannel = (channel: SetDesignAnimChannel) => ({
  channel: channelId(channel),
  target: channel.target,
  path: channel.path,
  index: channel.index,
  axis: pathComponents(channel.path) > 1 ? AXIS_LABELS[channel.index].toLowerCase() : undefined,
  ...(channel.mute ? { mute: true } : {}),
  keys: channel.keys.map((k) => ({
    frame: k.frame,
    value: Number(k.value.toFixed(5)),
    interpolation: k.interpolation,
    ...(k.easing ? { easing: k.easing } : {}),
    handleLeft: { frame: Number(k.handleLeft.frame.toFixed(4)), value: Number(k.handleLeft.value.toFixed(5)), type: k.handleLeftType },
    handleRight: { frame: Number(k.handleRight.frame.toFixed(4)), value: Number(k.handleRight.value.toFixed(5)), type: k.handleRightType },
  })),
});
