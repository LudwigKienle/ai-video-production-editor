/**
 * Playback performance state shared by the program monitor, the timeline render bar,
 * the Wiedergabe menu and the MCP tools (src/mcp/modules/playbackTools.ts):
 * - settings (pause resolution, HQ playback, bypass effects, proxies, render cache …)
 * - live frame meter snapshot (dropped frames, fps)
 * - render cache index (rendered section keys) and render job progress
 * - generated proxies / Optimized Media per source file
 *
 * The play resolution itself (Voll/½/¼/⅛) stays in EditWorkspace's playback resolution
 * (PlaybackResolutionContext, MCP timeline_set_playback_resolution).
 */
import type { FrameMeterSnapshot } from './frameMeter.ts';
import type { RenderSegment } from './renderSegments.ts';
import type { MediaItem, TimelineClip, TimelineTrack } from '../types.ts';

export type PlaybackScale = 'full' | 'half' | 'quarter' | 'eighth';

export const PLAYBACK_SCALE_FACTORS: Record<PlaybackScale, number> = { full: 1, half: 0.5, quarter: 0.25, eighth: 0.125 };
export const isPlaybackScale = (value: unknown): value is PlaybackScale =>
    value === 'full' || value === 'half' || value === 'quarter' || value === 'eighth';

export type PlaybackSettings = {
    /** Monitor resolution while paused (Premiere "Paused Resolution"). */
    pauseResolution: PlaybackScale;
    /** High Quality Playback: ignore the play resolution while playing, smooth scaling. */
    highQuality: boolean;
    /** Skip colour looks, LUTs, FX stacks, grain/glow and overlay effects while playing. */
    bypassEffects: boolean;
    /** Play editing proxies (on) or Optimized Media / originals (off). */
    useProxies: boolean;
    /** Play rendered sections from the render cache. */
    useRenderCache: boolean;
    /** Render red/yellow sections automatically while the editor is idle. */
    backgroundRender: boolean;
    backgroundRenderDelaySec: number;
    /** Resolution of render cache files. */
    cacheResolution: PlaybackScale;
    showDroppedFrames: boolean;
};

export const DEFAULT_PLAYBACK_SETTINGS: PlaybackSettings = {
    pauseResolution: 'full',
    highQuality: false,
    bypassEffects: false,
    useProxies: true,
    useRenderCache: true,
    backgroundRender: false,
    backgroundRenderDelaySec: 5,
    cacheResolution: 'half',
    showDroppedFrames: true,
};

const SETTINGS_KEY = 'playback_performance_settings_v1';
const MEDIA_KEY = 'playback_generated_media_v1';

export const normalizePlaybackSettings = (raw: unknown): PlaybackSettings => {
    const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const bool = (key: keyof PlaybackSettings) => (typeof input[key] === 'boolean' ? input[key] as boolean : DEFAULT_PLAYBACK_SETTINGS[key] as boolean);
    const delay = Number(input.backgroundRenderDelaySec);
    return {
        pauseResolution: isPlaybackScale(input.pauseResolution) ? input.pauseResolution : DEFAULT_PLAYBACK_SETTINGS.pauseResolution,
        highQuality: bool('highQuality'),
        bypassEffects: bool('bypassEffects'),
        useProxies: bool('useProxies'),
        useRenderCache: bool('useRenderCache'),
        backgroundRender: bool('backgroundRender'),
        backgroundRenderDelaySec: Number.isFinite(delay) ? Math.max(1, Math.min(120, delay)) : DEFAULT_PLAYBACK_SETTINGS.backgroundRenderDelaySec,
        cacheResolution: isPlaybackScale(input.cacheResolution) ? input.cacheResolution : DEFAULT_PLAYBACK_SETTINGS.cacheResolution,
        showDroppedFrames: bool('showDroppedFrames'),
    };
};

/* ── tiny external store ─────────────────────────────────────────────── */

type Listener = () => void;
const createStore = <T,>(initial: T) => {
    let value = initial;
    const listeners = new Set<Listener>();
    return {
        get: () => value,
        set: (next: T | ((prev: T) => T)) => {
            value = typeof next === 'function' ? (next as (prev: T) => T)(value) : next;
            listeners.forEach((listener) => listener());
        },
        subscribe: (listener: Listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
};

const readJson = (key: string) => {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
};
const writeJson = (key: string, value: unknown) => {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value));
    } catch { /* storage full or unavailable */ }
};

export const settingsStore = createStore<PlaybackSettings>(normalizePlaybackSettings(readJson(SETTINGS_KEY)));
settingsStore.subscribe(() => writeJson(SETTINGS_KEY, settingsStore.get()));

export const updatePlaybackSettings = (patch: Partial<PlaybackSettings>) => {
    settingsStore.set((prev) => normalizePlaybackSettings({ ...prev, ...patch }));
    return settingsStore.get();
};

/** Latest frame meter snapshot of the program monitor (updated ~4×/s while playing). */
export const meterStore = createStore<FrameMeterSnapshot | null>(null);

/* ── render cache ────────────────────────────────────────────────────── */

export type CacheEntry = { key: string; url: string; bytes: number };
export const cacheIndexStore = createStore<Map<string, CacheEntry>>(new Map());

export const setCacheEntries = (entries: CacheEntry[]) => cacheIndexStore.set(new Map(entries.map((entry) => [entry.key, entry])));
export const addCacheEntry = (entry: CacheEntry) => cacheIndexStore.set((prev) => new Map(prev).set(entry.key, entry));

export type RenderJobProgress = {
    running: boolean;
    reason: 'manual' | 'background' | null;
    startedAt: number | null;
    range: { start: number; end: number } | null;
    segmentsDone: number;
    segmentsTotal: number;
    framesDone: number;
    framesTotal: number;
    /** Render speed in frames per second and as a factor of real time. */
    renderFps: number;
    realtimeFactor: number;
    etaSeconds: number | null;
    currentSegment: { start: number; end: number } | null;
    lastError: string | null;
    lastFinishedAt: number | null;
    encoder: string | null;
};

export const IDLE_RENDER_PROGRESS: RenderJobProgress = {
    running: false, reason: null, startedAt: null, range: null, segmentsDone: 0, segmentsTotal: 0, framesDone: 0, framesTotal: 0,
    renderFps: 0, realtimeFactor: 0, etaSeconds: null, currentSegment: null, lastError: null, lastFinishedAt: null, encoder: null,
};
export const renderProgressStore = createStore<RenderJobProgress>(IDLE_RENDER_PROGRESS);

/** Sections of the timeline last seen by the program monitor (for the render bar and MCP). */
export type TimelineSnapshot = {
    clips: TimelineClip[];
    tracks: TimelineTrack[];
    media: MediaItem[];
    /** Media with url replaced by what the monitor actually plays (proxy / optimized / original). */
    playbackMedia: Map<string, MediaItem>;
    width: number;
    height: number;
    fps: number;
    segments: RenderSegment[];
    inOut: { start: number; end: number } | null;
};
export const timelineSnapshotStore = createStore<TimelineSnapshot | null>(null);

/* ── generated proxies / Optimized Media ─────────────────────────────── */

export type GeneratedMedia = { proxyUrl?: string; optimizedUrl?: string; updatedAt: number };
/** Keyed by the source file path (stable across projects and media ids). */
export const generatedMediaStore = createStore<Record<string, GeneratedMedia>>(readJson(MEDIA_KEY) ?? {});
generatedMediaStore.subscribe(() => writeJson(MEDIA_KEY, generatedMediaStore.get()));

export type MediaJobProgress = {
    running: boolean;
    variant: 'proxy' | 'optimized' | null;
    done: number;
    total: number;
    current: string | null;
    errors: string[];
};
export const mediaJobStore = createStore<MediaJobProgress>({ running: false, variant: null, done: 0, total: 0, current: null, errors: [] });

const CHROMIUM_UNSAFE_EXTENSIONS = new Set(['mov', 'mxf', 'mkv', 'avi', 'mts', 'm2ts', 'braw', 'r3d', 'ari', 'crm']);

export const localPathOfUrl = (url: string | undefined | null): string | null => {
    if (!url || !/^file:\/\//i.test(url)) return null;
    try {
        const pathname = decodeURIComponent(new URL(url).pathname);
        return /^\/[a-zA-Z]:\//.test(pathname) ? pathname.slice(1) : pathname;
    } catch {
        return null;
    }
};

const extensionOf = (value: string | null | undefined) => {
    const match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(value || '');
    return match ? match[1].toLowerCase() : '';
};

/** The original (camera/master) file of a media item. */
export const originalUrlOf = (media: MediaItem) => media.sourceUrl || media.url;

/**
 * URL the monitor plays for a video:
 * - proxies on: generated proxy → the item's own (import) proxy
 * - proxies off: Optimized Media → original, unless Chromium cannot decode the original
 *   (ProRes .mov, MXF, RAW …): then the import proxy is kept so the picture never goes black.
 */
export const resolvePlaybackUrl = (media: MediaItem, settings: Pick<PlaybackSettings, 'useProxies'>, generated: Record<string, GeneratedMedia>) => {
    if (media.type !== 'video') return { url: media.url, kind: 'original' as const };
    const original = originalUrlOf(media);
    const entry = generated[localPathOfUrl(original) ?? ''] ?? null;
    if (settings.useProxies) {
        if (entry?.proxyUrl) return { url: entry.proxyUrl, kind: 'proxy' as const };
        return { url: media.url, kind: media.sourceUrl && media.sourceUrl !== media.url ? 'proxy' as const : 'original' as const };
    }
    if (entry?.optimizedUrl) return { url: entry.optimizedUrl, kind: 'optimized' as const };
    const ext = extensionOf(localPathOfUrl(original) ?? original);
    if (original !== media.url && !CHROMIUM_UNSAFE_EXTENSIONS.has(ext)) return { url: original, kind: 'original' as const };
    return { url: media.url, kind: original !== media.url ? 'proxy' as const : 'original' as const };
};

/** True for sources that should get Optimized Media / proxies (heavy or not browser-decodable). */
export const isHeavySource = (media: MediaItem) => {
    if (media.type !== 'video') return false;
    const ext = extensionOf(localPathOfUrl(originalUrlOf(media)) ?? originalUrlOf(media));
    return CHROMIUM_UNSAFE_EXTENSIONS.has(ext) || Boolean(media.sourceUrl && media.sourceUrl !== media.url);
};
