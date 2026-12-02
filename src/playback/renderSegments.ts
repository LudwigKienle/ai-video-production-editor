/**
 * Render-cache segments: the timeline is cut into sections where the same visual layers are
 * active (cut points, transition starts, chunks of at most `maxSegmentSeconds`). Each section
 * gets a content key that covers everything that changes its picture (clips relative to the
 * section, sources, effects, grade, keyframes, track order/mute/solo, frame size, fps), so
 * any edit invalidates exactly the affected sections, like Premiere's render bar.
 *
 * Pure module (no DOM) so it is covered by node tests.
 */
import type { MediaItem, TimelineClip, TimelineTrack } from '../types.ts';

/**
 * Render need of a section without cache, like Premiere's render bar:
 * - realtime: one plain layer, plays natively (no bar)
 * - light: compositing / keyframes / simple looks, usually plays (yellow)
 * - heavy: LUT, FX stack, grain/glow, many layers, needs rendering (red)
 */
export type RenderNeed = 'realtime' | 'light' | 'heavy';
export type SegmentStatus = RenderNeed | 'rendered';

export type RenderSegment = {
    start: number;
    end: number;
    key: string;
    need: RenderNeed;
    layerCount: number;
    clipIds: string[];
};

export type SegmentOptions = {
    width: number;
    height: number;
    fps: number;
    /** Rendered cache resolution factor (1, 0.5, 0.25 …), part of the key. */
    scale?: number;
    maxSegmentSeconds?: number;
};

const EPS = 1e-4;
const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;

/* ── hashing ─────────────────────────────────────────────────────────── */

const fnv1a = (text: string, seed: number) => {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
};

/** 64-bit (two FNV-1a 32 lanes) hex hash of a string. */
export const hashString = (text: string) =>
    fnv1a(text, 0x811c9dc5).toString(16).padStart(8, '0') + fnv1a(text, 0x01000193 ^ 0x5bd1e995).toString(16).padStart(8, '0');

const bigValueHashes = new WeakMap<object, string>();
/** Large payloads (custom LUT tables) are hashed once per object identity. */
const hashBig = (value: object) => {
    let cached = bigValueHashes.get(value);
    if (!cached) {
        cached = hashString(JSON.stringify(value));
        bigValueHashes.set(value, cached);
    }
    return cached;
};

const BIG_KEYS = new Set(['customLut', 'colorWheels']);

/** JSON with sorted object keys, so equal content gives equal keys. */
export const stableStringify = (value: unknown): string => {
    if (value === null || typeof value !== 'object') {
        return typeof value === 'number' && !Number.isFinite(value) ? 'null' : JSON.stringify(value) ?? 'null';
    }
    if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => {
        const entry = record[key];
        const encoded = BIG_KEYS.has(key) && entry && typeof entry === 'object' ? JSON.stringify(`#${hashBig(entry)}`) : stableStringify(entry);
        return `${JSON.stringify(key)}:${encoded}`;
    }).join(',')}}`;
};

/* ── classification ─────────────────────────────────────────────────── */

type Filters = Partial<NonNullable<TimelineClip['filters']>>;

const hasLook = (filters: Filters | undefined) => {
    if (!filters) return false;
    return (filters.brightness ?? 100) !== 100
        || (filters.contrast ?? 100) !== 100
        || (filters.saturate ?? 100) !== 100
        || (filters.hueRotate ?? 0) !== 0
        || ((filters.lut ?? 'none') !== 'none' && (filters.lutIntensity ?? 100) > 0);
};

const isHeavyLayer = (clip: TimelineClip) => {
    const filters = clip.filters as Filters | undefined;
    if (Array.isArray(clip.fxStack) ? clip.fxStack.length > 0 : Boolean(clip.fxStack && Object.keys(clip.fxStack).length)) return true;
    if (filters) {
        if (filters.lut === 'custom' && filters.customLut && (filters.lutIntensity ?? 100) > 0) return true;
        if ((filters.grain ?? 0) > 0 || (filters.halation ?? 0) > 0 || (filters.bloom ?? 0) > 0) return true;
    }
    const effects = (clip.effects ?? []).filter((entry) => entry.enabled !== false);
    return effects.length > 0 || Boolean(clip.effect);
};

const isLightLayer = (clip: TimelineClip) =>
    hasLook(clip.filters as Filters | undefined)
    || (clip.keyframes?.length ?? 0) > 0
    || Boolean(clip.textConfig)
    || Boolean(clip.kenBurns?.enabled)
    || Boolean(clip.blendMode && clip.blendMode !== 'normal')
    || Math.abs((clip.speed || 1) - 1) > EPS
    || Boolean(clip.speedRamp);

export const classifyLayers = (layers: TimelineClip[], transitionActive: boolean): RenderNeed => {
    if (layers.some(isHeavyLayer) || layers.length >= 3) return 'heavy';
    if (layers.length >= 2 || transitionActive || layers.some(isLightLayer)) return 'light';
    return 'realtime';
};

/* ── segmentation ───────────────────────────────────────────────────── */

const VOLATILE_CLIP_KEYS = new Set(['id', 'start', 'end', 'trackId', 'volume', 'name', 'label', 'color', 'selected', 'locked']);

const clipSignature = (clip: TimelineClip, segmentStart: number, media: MediaItem | undefined, trackIndex: number) => {
    const rest: Record<string, unknown> = {};
    Object.entries(clip).forEach(([key, value]) => {
        if (!VOLATILE_CLIP_KEYS.has(key)) rest[key] = value;
    });
    return {
        track: trackIndex,
        media: media ? { id: media.id, type: media.type, url: media.url } : null,
        offset: round(segmentStart - clip.start),
        remaining: round(clip.end - segmentStart),
        clip: rest,
    };
};

export function computeRenderSegments(
    clips: TimelineClip[],
    tracks: TimelineTrack[],
    mediaItems: MediaItem[] | Map<string, MediaItem>,
    options: SegmentOptions,
): RenderSegment[] {
    const mediaMap = mediaItems instanceof Map ? mediaItems : new Map(mediaItems.map((item) => [item.id, item]));
    const trackIndex = new Map(tracks.map((track, index) => [track.id, index]));
    const trackById = new Map(tracks.map((track) => [track.id, track]));
    const hasSoloVideo = tracks.some((track) => track.type === 'video' && track.isSolo);
    const fps = Math.max(1, options.fps || 24);
    const maxLen = Math.max(1, options.maxSegmentSeconds ?? 8);

    const visual = clips.filter((clip) => {
        const track = trackById.get(clip.trackId);
        const media = mediaMap.get(clip.mediaId);
        if (!track || track.isMuted || (hasSoloVideo && !track.isSolo)) return false;
        if (!media || (media.type !== 'video' && media.type !== 'image')) return false;
        if (clip.disabled === true) return false;
        return clip.end - clip.start > EPS;
    });
    if (visual.length === 0) return [];

    const byTrack = new Map<string, TimelineClip[]>();
    visual.forEach((clip) => byTrack.set(clip.trackId, [...(byTrack.get(clip.trackId) ?? []), clip]));
    byTrack.forEach((list) => list.sort((a, b) => a.start - b.start));
    const nextOnTrack = (clip: TimelineClip) => (byTrack.get(clip.trackId) ?? []).find((entry) => entry.start >= clip.end - 0.001 && entry.id !== clip.id) ?? null;

    const cuts = new Set<number>();
    visual.forEach((clip) => {
        cuts.add(round(clip.start));
        cuts.add(round(clip.end));
        const dur = clip.transitionOut?.duration ?? 0;
        if (clip.transitionOut?.type && dur > 0) cuts.add(round(Math.max(clip.start, clip.end - dur)));
    });
    const points = [...cuts].sort((a, b) => a - b);

    const segments: RenderSegment[] = [];
    const frame = 1 / fps;
    for (let i = 0; i < points.length - 1; i += 1) {
        const a = points[i];
        const b = points[i + 1];
        if (b - a < frame / 2) continue;
        const mid = (a + b) / 2;
        const layers = visual
            .filter((clip) => clip.start <= mid && clip.end > mid)
            .sort((x, y) => (trackIndex.get(x.trackId) ?? 0) - (trackIndex.get(y.trackId) ?? 0) || x.start - y.start || x.id.localeCompare(y.id));
        if (layers.length === 0) continue;
        const transitionLayers = layers.filter((clip) => clip.transitionOut?.type && (clip.transitionOut.duration ?? 0) > 0 && mid >= clip.end - clip.transitionOut.duration);
        const neighbours = transitionLayers.map(nextOnTrack).filter((clip): clip is TimelineClip => Boolean(clip));
        const need = classifyLayers(layers, transitionLayers.length > 0);

        const count = Math.max(1, Math.ceil((b - a) / maxLen - EPS));
        for (let part = 0; part < count; part += 1) {
            const start = round(a + ((b - a) * part) / count);
            const end = round(part === count - 1 ? b : a + ((b - a) * (part + 1)) / count);
            const signature = stableStringify({
                v: 1,
                w: Math.round(options.width),
                h: Math.round(options.height),
                s: options.scale ?? 1,
                fps,
                duration: round(end - start),
                layers: layers.map((clip) => clipSignature(clip, start, mediaMap.get(clip.mediaId), trackIndex.get(clip.trackId) ?? 0)),
                next: neighbours.map((clip) => clipSignature(clip, start, mediaMap.get(clip.mediaId), trackIndex.get(clip.trackId) ?? 0)),
            });
            segments.push({ start, end, key: `seg-${hashString(signature)}`, need, layerCount: layers.length, clipIds: layers.map((clip) => clip.id) });
        }
    }
    return segments;
}

export const segmentAt = (segments: RenderSegment[], time: number) => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const segment = segments[mid];
        if (time < segment.start) hi = mid - 1;
        else if (time >= segment.end) lo = mid + 1;
        else return segment;
    }
    return null;
};

export const segmentStatus = (segment: RenderSegment, cachedKeys: { has: (key: string) => boolean }): SegmentStatus =>
    (cachedKeys.has(segment.key) ? 'rendered' : segment.need);

export type CacheSummary = {
    totalSeconds: number;
    renderedSeconds: number;
    heavySeconds: number;
    lightSeconds: number;
    realtimeSeconds: number;
    renderedPercent: number;
};

export const summarizeSegments = (segments: RenderSegment[], cachedKeys: { has: (key: string) => boolean }, range?: { start: number; end: number }): CacheSummary => {
    const summary = { totalSeconds: 0, renderedSeconds: 0, heavySeconds: 0, lightSeconds: 0, realtimeSeconds: 0, renderedPercent: 0 };
    segments.forEach((segment) => {
        const start = range ? Math.max(range.start, segment.start) : segment.start;
        const end = range ? Math.min(range.end, segment.end) : segment.end;
        const length = end - start;
        if (length <= 0) return;
        summary.totalSeconds += length;
        const status = segmentStatus(segment, cachedKeys);
        if (status === 'rendered') summary.renderedSeconds += length;
        else if (status === 'heavy') summary.heavySeconds += length;
        else if (status === 'light') summary.lightSeconds += length;
        else summary.realtimeSeconds += length;
    });
    const needing = summary.renderedSeconds + summary.heavySeconds + summary.lightSeconds;
    summary.renderedPercent = needing > 0 ? Math.round((summary.renderedSeconds / needing) * 1000) / 10 : 100;
    (Object.keys(summary) as Array<keyof CacheSummary>).forEach((key) => { summary[key] = round(summary[key], 2); });
    return summary;
};

/** Sections to render for "Render In to Out": not cached and (by default) not realtime. */
export const segmentsToRender = (
    segments: RenderSegment[],
    cachedKeys: { has: (key: string) => boolean },
    options: { start?: number; end?: number; includeRealtime?: boolean; onlyHeavy?: boolean } = {},
) => segments.filter((segment) => {
    if (cachedKeys.has(segment.key)) return false;
    if (options.start !== undefined && segment.end <= options.start + EPS) return false;
    if (options.end !== undefined && segment.start >= options.end - EPS) return false;
    if (options.onlyHeavy) return segment.need === 'heavy';
    return options.includeRealtime ? true : segment.need !== 'realtime';
});
