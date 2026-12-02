/**
 * Speed ramps (time remapping) for timeline clips: a clip plays its source at a speed that
 * changes over time, e.g. fast → slow → fast, with eased transitions instead of jumps.
 *
 * Model
 * - The curve is speed over SOURCE time. Points sit at absolute media seconds
 *   (`source`), so trimming, slipping and splitting a clip keep the curve attached to the
 *   footage: every piece of a split clip still evaluates the same curve on its own
 *   [sourceIn, sourceOut] window. Before the first / after the last point the speed holds.
 * - Between two points the speed is interpolated ('smooth' = smoothstep, 'linear').
 * - Timeline time τ and source time s relate by dτ = ds / v(s). The integral is tabulated
 *   once per ramp object (cached) and inverted by binary search, so preview, render cache,
 *   timeline UI and MCP all use the same numbers. The HQ export gets a piecewise-linear
 *   setpts expression with one knot per output frame (see rampSetptsExpression).
 *
 * Pure module without DOM or app imports: the Electron export requires it directly.
 */

export type SpeedRampEase = 'smooth' | 'linear';
/** 'mute' = the clip's own audio is silent while ramped; 'pitch' = audio follows the ramp with pitch preserved. */
export type SpeedRampAudio = 'mute' | 'pitch';
/** 'ripple' = clip length follows the ramp (later clips on the same track move); 'keep' = clip length stays, the source out point moves. */
export type SpeedRampFit = 'ripple' | 'keep';
export type SpeedRampPresetId = 'ramp-in' | 'ramp-out' | 'montage' | 'hero' | 'bullet' | 'custom';

export type SpeedRampPoint = {
  /** Absolute source (media) time in seconds. */
  source: number;
  /** Playback speed at that moment, 1 = real time. */
  speed: number;
};

export type SpeedRamp = {
  points: SpeedRampPoint[];
  ease: SpeedRampEase;
  audio: SpeedRampAudio;
  fit?: SpeedRampFit;
  preset?: SpeedRampPresetId;
};

/** The subset of TimelineClip this module needs (keeps it free of app imports). */
export type RampClip = {
  start: number;
  end: number;
  duration?: number;
  speed?: number;
  sourceIn?: number;
  sourceOut?: number;
  speedRamp?: SpeedRamp | null;
};

export const SPEED_RAMP_MIN_SPEED = 0.1;
export const SPEED_RAMP_MAX_SPEED = 10;
const MIN_CONSTANT_SPEED = 0.05;
const EPS = 1e-9;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown, fallback: number) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
};

export const clampRampSpeed = (speed: number) => clamp(finite(speed, 1), SPEED_RAMP_MIN_SPEED, SPEED_RAMP_MAX_SPEED);

/** Validates and sorts a ramp coming from a project file, the UI or MCP. Null when unusable. */
export function normalizeSpeedRamp(raw: unknown): SpeedRamp | null {
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as Partial<SpeedRamp>;
  const points = (Array.isArray(input.points) ? input.points : [])
    .map((point) => ({ source: finite(point?.source, NaN), speed: clampRampSpeed(finite(point?.speed, 1)) }))
    .filter((point) => Number.isFinite(point.source) && point.source >= 0)
    .sort((a, b) => a.source - b.source);
  const deduped: SpeedRampPoint[] = [];
  points.forEach((point) => {
    const last = deduped[deduped.length - 1];
    if (last && point.source - last.source < 1e-4) deduped[deduped.length - 1] = point;
    else deduped.push(point);
  });
  if (deduped.length === 0) return null;
  return {
    points: deduped,
    ease: input.ease === 'linear' ? 'linear' : 'smooth',
    audio: input.audio === 'pitch' ? 'pitch' : 'mute',
    fit: input.fit === 'keep' ? 'keep' : 'ripple',
    ...(input.preset ? { preset: input.preset } : {}),
  };
}

const smoothstep = (t: number) => t * t * (3 - 2 * t);

/** Instantaneous speed of the curve at an absolute source time. */
export function speedAtSource(ramp: SpeedRamp, source: number): number {
  const { points } = ramp;
  if (points.length === 0) return 1;
  if (source <= points[0].source) return points[0].speed;
  const last = points[points.length - 1];
  if (source >= last.source) return last.speed;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].source <= source) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const t = (source - a.source) / Math.max(EPS, b.source - a.source);
  const shaped = ramp.ease === 'linear' ? t : smoothstep(t);
  return a.speed + (b.speed - a.speed) * shaped;
}

type RampTable = {
  a: number;
  b: number;
  step: number;
  /** Cumulative timeline seconds from source `a` at each sample (Simpson-integrated 1/v). */
  tau: Float64Array;
  vStart: number;
  vEnd: number;
};

const tableCache = new WeakMap<SpeedRamp, RampTable>();

function getTable(ramp: SpeedRamp): RampTable {
  const cached = tableCache.get(ramp);
  if (cached) return cached;
  const a = ramp.points[0].source;
  const b = ramp.points[ramp.points.length - 1].source;
  const span = Math.max(0, b - a);
  const samples = span <= EPS ? 1 : clamp(Math.ceil(span * 1000), 64, 200000);
  const step = span <= EPS ? 0 : span / samples;
  const tau = new Float64Array(samples + 1);
  for (let j = 0; j < samples; j += 1) {
    const s0 = a + j * step;
    const inv0 = 1 / speedAtSource(ramp, s0);
    const invMid = 1 / speedAtSource(ramp, s0 + step / 2);
    const inv1 = 1 / speedAtSource(ramp, s0 + step);
    tau[j + 1] = tau[j] + (step / 6) * (inv0 + 4 * invMid + inv1);
  }
  const table: RampTable = { a, b, step, tau, vStart: ramp.points[0].speed, vEnd: ramp.points[ramp.points.length - 1].speed };
  tableCache.set(ramp, table);
  return table;
}

/** Timeline seconds from the first ramp point to `source` (negative before it). */
function tauOf(table: RampTable, source: number): number {
  if (source <= table.a) return (source - table.a) / table.vStart;
  const total = table.tau[table.tau.length - 1];
  if (source >= table.b || table.step <= 0) return total + (source - table.b) / table.vEnd;
  const pos = (source - table.a) / table.step;
  const j = Math.min(table.tau.length - 2, Math.floor(pos));
  const frac = pos - j;
  return table.tau[j] + (table.tau[j + 1] - table.tau[j]) * frac;
}

/** Inverse of tauOf. */
function sourceOf(table: RampTable, tau: number): number {
  if (tau <= 0) return table.a + tau * table.vStart;
  const total = table.tau[table.tau.length - 1];
  if (tau >= total || table.step <= 0) return table.b + (tau - total) * table.vEnd;
  let lo = 0;
  let hi = table.tau.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (table.tau[mid] <= tau) lo = mid;
    else hi = mid;
  }
  const t0 = table.tau[lo];
  const t1 = table.tau[hi];
  const frac = t1 - t0 > EPS ? (tau - t0) / (t1 - t0) : 0;
  return table.a + (lo + frac) * table.step;
}

/** Timeline seconds it takes to play source [s0, s1] through the ramp. */
export function rampTimelineSpan(ramp: SpeedRamp, s0: number, s1: number): number {
  const table = getTable(ramp);
  return tauOf(table, s1) - tauOf(table, s0);
}

/** Source time reached after playing `timelineDelta` seconds from source `s0` (negative = backwards). */
export function rampSourceAfter(ramp: SpeedRamp, s0: number, timelineDelta: number): number {
  const table = getTable(ramp);
  return sourceOf(table, tauOf(table, s0) + timelineDelta);
}

// ---------------------------------------------------------------------------------------
// Clip level (constant speed and ramp behind one API)
// ---------------------------------------------------------------------------------------

export const hasSpeedRamp = (clip: RampClip | null | undefined): clip is RampClip & { speedRamp: SpeedRamp } =>
  Boolean(clip?.speedRamp && Array.isArray(clip.speedRamp.points) && clip.speedRamp.points.length > 0);

const constantSpeed = (clip: RampClip) => Math.max(MIN_CONSTANT_SPEED, clip.speed || 1);
const sourceInOf = (clip: RampClip) => clip.sourceIn ?? 0;
const sourceOutOf = (clip: RampClip) =>
  clip.sourceOut ?? (sourceInOf(clip) + Math.max(0, clip.duration ?? (clip.end - clip.start) * constantSpeed(clip)));

/**
 * Source-local time ("keyframe clock": seconds after sourceIn) at a timeline position.
 * Not clamped, like the constant-speed formula it replaces.
 */
export function clipLocalSourceTime(clip: RampClip, timelineTime: number): number {
  const local = timelineTime - clip.start;
  if (!hasSpeedRamp(clip)) return local * constantSpeed(clip);
  const sIn = sourceInOf(clip);
  return rampSourceAfter(clip.speedRamp, sIn, local) - sIn;
}

/** Absolute source time shown at a timeline position, clamped to [sourceIn, sourceOut]. */
export function clipSourceTimeAt(clip: RampClip, timelineTime: number): number {
  const sIn = sourceInOf(clip);
  return clamp(sIn + clipLocalSourceTime(clip, Math.max(clip.start, timelineTime)), sIn, Math.max(sIn, sourceOutOf(clip)));
}

/** Timeline position of a source-local time (inverse of clipLocalSourceTime). */
export function clipTimelineTimeAtLocal(clip: RampClip, localSourceTime: number): number {
  if (!hasSpeedRamp(clip)) return clip.start + localSourceTime / constantSpeed(clip);
  const sIn = sourceInOf(clip);
  return clip.start + rampTimelineSpan(clip.speedRamp, sIn, sIn + localSourceTime);
}

/** Instantaneous playback speed at a timeline position. */
export function clipSpeedAt(clip: RampClip, timelineTime: number): number {
  if (!hasSpeedRamp(clip)) return constantSpeed(clip);
  return speedAtSource(clip.speedRamp, clipSourceTimeAt(clip, timelineTime));
}

/** Timeline length needed to play [sourceIn, sourceOut] of the clip. */
export function clipPlaybackDuration(clip: RampClip): number {
  const sIn = sourceInOf(clip);
  const sOut = sourceOutOf(clip);
  if (!hasSpeedRamp(clip)) return Math.max(0, sOut - sIn) / constantSpeed(clip);
  return rampTimelineSpan(clip.speedRamp, sIn, sOut);
}

/** Source time after moving a clip edge by `timelineDelta` (trim helpers). */
export function clipSourceShift(clip: RampClip, fromSource: number, timelineDelta: number): number {
  if (!hasSpeedRamp(clip)) return fromSource + timelineDelta * constantSpeed(clip);
  return rampSourceAfter(clip.speedRamp, fromSource, timelineDelta);
}

/** Timeline seconds covered by source [s0, s1] of the clip (trim limits). */
export function clipTimelineSpan(clip: RampClip, s0: number, s1: number): number {
  if (!hasSpeedRamp(clip)) return (s1 - s0) / constantSpeed(clip);
  return rampTimelineSpan(clip.speedRamp, s0, s1);
}

/**
 * Sets (or removes, with null) a clip's ramp and recomputes its timing.
 * - fit 'ripple': start and source range stay, `end` follows the ramp.
 * - fit 'keep': start and length stay, `sourceOut` moves (limited by the media; if the media
 *   runs out the clip gets shorter).
 * `speed` becomes the average speed so older code paths that only know constant speed
 * (subtitle timing, thumbnails) stay close.
 */
export function applySpeedRamp<T extends RampClip>(
  clip: T,
  ramp: SpeedRamp | null,
  options: { mediaDuration?: number; fit?: SpeedRampFit; minDuration?: number } = {},
): T {
  const minDuration = options.minDuration ?? 0.05;
  const mediaDuration = options.mediaDuration && options.mediaDuration > 0 ? options.mediaDuration : Number.POSITIVE_INFINITY;
  const normalized = ramp ? normalizeSpeedRamp(ramp) : null;
  const fit: SpeedRampFit = options.fit ?? normalized?.fit ?? 'ripple';
  const sIn = sourceInOf(clip);
  const currentLength = Math.max(minDuration, clip.end - clip.start);
  const working: T = { ...clip };
  if (normalized) {
    working.speedRamp = { ...normalized, fit };
  } else {
    delete working.speedRamp;
    // Removing a ramp returns to 100 % (like Premiere's "reset speed").
    working.speed = hasSpeedRamp(clip) ? 1 : constantSpeed(clip);
  }

  const sOut = fit === 'keep'
    ? Math.min(mediaDuration, clipSourceShift(working, sIn, currentLength))
    : sourceOutOf(clip);
  const length = Math.max(minDuration, clipTimelineSpan(working, sIn, sOut));
  const range = Math.max(EPS, sOut - sIn);
  return {
    ...working,
    sourceIn: sIn,
    sourceOut: sOut,
    duration: range,
    end: clip.start + length,
    speed: normalized ? range / length : working.speed,
  };
}

/**
 * Moves clips on the same track that start at/after `fromTime` by `delta` (ripple after a
 * ramp changed a clip's length). Other tracks — music, SFX — are left alone on purpose.
 */
export function rippleTrackAfter<T extends RampClip & { id: string; trackId: string }>(
  clips: T[],
  trackId: string,
  fromTime: number,
  delta: number,
  excludeId?: string,
): T[] {
  if (Math.abs(delta) < 1e-6) return clips;
  return clips.map((clip) => {
    if (clip.trackId !== trackId || clip.id === excludeId || clip.start < fromTime - 1e-4) return clip;
    return { ...clip, start: clip.start + delta, end: clip.end + delta };
  });
}

// ---------------------------------------------------------------------------------------
// Presets and authoring helpers
// ---------------------------------------------------------------------------------------

type PresetShape = Array<[pos: number, speed: number]>;

export const SPEED_RAMP_PRESETS: Array<{ id: Exclude<SpeedRampPresetId, 'custom'>; label: string; hint: string; shape: PresetShape }> = [
  { id: 'ramp-in', label: 'Ramp in', hint: 'Schnell rein, bremst auf Normaltempo', shape: [[0, 4], [0.3, 1], [1, 1]] },
  { id: 'ramp-out', label: 'Ramp out', hint: 'Normal, beschleunigt zum Ende', shape: [[0, 1], [0.7, 1], [1, 4]] },
  { id: 'montage', label: 'Montage', hint: 'Normal → schnell → Zeitlupe → schnell → normal', shape: [[0, 1], [0.18, 3], [0.42, 0.4], [0.58, 0.4], [0.82, 3], [1, 1]] },
  { id: 'hero', label: 'Hero', hint: 'Schnell, tiefe Zeitlupe in der Mitte, schnell', shape: [[0, 3], [0.3, 3], [0.45, 0.25], [0.6, 0.25], [0.75, 3], [1, 3]] },
  { id: 'bullet', label: 'Bullet', hint: 'Normal, kurzer Zeitlupen-Moment, normal', shape: [[0, 1], [0.38, 1], [0.5, 0.2], [0.62, 1], [1, 1]] },
];

/** Builds a preset ramp over the clip's current source window. */
export function buildSpeedRampPreset(
  presetId: Exclude<SpeedRampPresetId, 'custom'>,
  sourceIn: number,
  sourceOut: number,
  options: { ease?: SpeedRampEase; audio?: SpeedRampAudio; fit?: SpeedRampFit } = {},
): SpeedRamp {
  const preset = SPEED_RAMP_PRESETS.find((entry) => entry.id === presetId) ?? SPEED_RAMP_PRESETS[0];
  const range = Math.max(0.01, sourceOut - sourceIn);
  return {
    points: preset.shape.map(([pos, speed]) => ({ source: sourceIn + pos * range, speed })),
    ease: options.ease ?? 'smooth',
    audio: options.audio ?? 'mute',
    fit: options.fit ?? 'ripple',
    preset: preset.id,
  };
}

/**
 * Converts authoring points to a ramp. `time` = seconds into the clip's source content
 * (after sourceIn, at original speed); `pos` = 0..1 across the clip's source window;
 * `source` = absolute media seconds. One of the three per point.
 */
export function speedRampFromPoints(
  clip: RampClip,
  points: Array<{ time?: number; pos?: number; source?: number; speed: number }>,
  options: { ease?: SpeedRampEase; audio?: SpeedRampAudio; fit?: SpeedRampFit } = {},
): SpeedRamp | null {
  const sIn = sourceInOf(clip);
  const range = Math.max(0.01, sourceOutOf(clip) - sIn);
  return normalizeSpeedRamp({
    points: points.map((point) => ({
      source: typeof point.source === 'number'
        ? point.source
        : typeof point.pos === 'number'
          ? sIn + clamp(point.pos, 0, 1) * range
          : sIn + Math.max(0, finite(point.time, 0)),
      speed: point.speed,
    })),
    ease: options.ease ?? 'smooth',
    audio: options.audio ?? 'mute',
    fit: options.fit ?? 'ripple',
    preset: 'custom',
  });
}

/** Curve samples for drawing: timeline-local time → speed, `count` evenly spaced points. */
export function sampleClipSpeedCurve(clip: RampClip, count = 64): Array<{ t: number; speed: number }> {
  const length = Math.max(0.001, clip.end - clip.start);
  const n = Math.max(2, count);
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * length;
    return { t, speed: clipSpeedAt(clip, clip.start + t) };
  });
}

// ---------------------------------------------------------------------------------------
// Export (ffmpeg) helpers
// ---------------------------------------------------------------------------------------

const fmt = (value: number, precision = 6) => {
  const text = Number(value || 0).toFixed(precision).replace(/\.?0+$/, '');
  return text === '' || text === '-0' ? '0' : text;
};

/**
 * Knots [timelineLocal, sourceLocal] with one knot per output frame (capped by maxKnots).
 * Output frame k (time k/fps on the clip) shows source sourceIn + sourceLocal_k.
 */
export function rampFrameKnots(clip: RampClip, fps: number, maxKnots = 600): Array<[number, number]> {
  const length = clipPlaybackDuration(clip);
  const sIn = sourceInOf(clip);
  const sOut = sourceOutOf(clip);
  const frameStep = 1 / Math.max(1, fps);
  const step = Math.max(frameStep, length / Math.max(2, maxKnots));
  const knots: Array<[number, number]> = [];
  for (let t = 0; t < length - 1e-6; t += step) {
    knots.push([t, clamp(clipLocalSourceTime(clip, clip.start + t), 0, sOut - sIn)]);
  }
  knots.push([length, sOut - sIn]);
  return knots;
}

/**
 * ffmpeg setpts expression (seconds) mapping source-local input time `T` to timeline-local
 * output time for a ramped clip. Flat sum of piecewise-linear segments (no deep nesting);
 * use as `setpts=PTS-STARTPTS,setpts='(<expr>)/TB'`.
 */
export function rampSetptsExpression(clip: RampClip, fps: number, maxKnots = 600): string {
  const knots = rampFrameKnots(clip, fps, maxKnots);
  const terms: string[] = [];
  for (let i = 0; i < knots.length - 1; i += 1) {
    const [t0, s0] = knots[i];
    const [t1, s1] = knots[i + 1];
    const ds = s1 - s0;
    if (ds <= 1e-9) continue;
    const slope = (t1 - t0) / ds;
    terms.push(`gte(T,${fmt(s0)})*lt(T,${fmt(s1)})*(${fmt(t0)}+(T-${fmt(s0)})*${fmt(slope)})`);
  }
  const [tLast, sLast] = knots[knots.length - 1];
  const endSpeed = hasSpeedRamp(clip) ? speedAtSource(clip.speedRamp, sourceInOf(clip) + sLast) : constantSpeed(clip);
  terms.push(`gte(T,${fmt(sLast)})*(${fmt(tLast)}+(T-${fmt(sLast)})/${fmt(endSpeed)})`);
  return terms.join('+');
}

/**
 * Audio chunks for pitch-preserving ramp audio: consecutive source windows each played at
 * its own constant tempo (atempo), concatenated. ~`chunkSeconds` of timeline per chunk.
 */
export function rampAudioChunks(clip: RampClip, chunkSeconds = 0.2): Array<{ sourceIn: number; sourceOut: number; duration: number; speed: number }> {
  const length = clipPlaybackDuration(clip);
  const sIn = sourceInOf(clip);
  const count = Math.max(1, Math.ceil(length / Math.max(0.05, chunkSeconds)));
  const chunks: Array<{ sourceIn: number; sourceOut: number; duration: number; speed: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const t0 = (i / count) * length;
    const t1 = ((i + 1) / count) * length;
    const a = sIn + clipLocalSourceTime(clip, clip.start + t0);
    const b = i === count - 1 ? sourceOutOf(clip) : sIn + clipLocalSourceTime(clip, clip.start + t1);
    const duration = t1 - t0;
    if (b - a <= 1e-6 || duration <= 1e-6) continue;
    chunks.push({ sourceIn: a, sourceOut: b, duration, speed: (b - a) / duration });
  }
  return chunks;
}
