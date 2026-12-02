/**
 * Render cache jobs (Premiere "Render In to Out" / Resolve Smart Cache) and proxy /
 * Optimized Media generation.
 *
 * Sections are rendered offline with the monitor's own compositor (exact same look),
 * frame by frame with frame-accurate seeks on a private set of media elements, and
 * streamed as JPEG to ffmpeg in the main process (electron/playback-cache.js).
 */
import { createCompositor, type MediaElement } from './compositor';
import {
    addCacheEntry,
    generatedMediaStore,
    IDLE_RENDER_PROGRESS,
    localPathOfUrl,
    mediaJobStore,
    originalUrlOf,
    renderProgressStore,
    setCacheEntries,
    type TimelineSnapshot,
} from './playbackStore';
import type { RenderSegment } from './renderSegments';
import type { MediaItem } from '../types';

type ActiveJob = { canceled: boolean; reason: 'manual' | 'background'; done: Promise<RenderJobResult> };
let activeJob: ActiveJob | null = null;

export type RenderJobResult = { ok: boolean; rendered: number; canceled: boolean; error?: string; seconds: number };

const bridge = () => window.electron?.playback ?? null;
export const isRenderCacheAvailable = () => Boolean(bridge());

export async function refreshCacheIndex() {
    const api = bridge();
    if (!api) return { ok: false, entries: 0, totalBytes: 0 };
    const result = await api.cacheList();
    if (result.ok) setCacheEntries(result.entries.map((entry) => ({ key: entry.key, url: entry.url, bytes: entry.bytes })));
    return { ok: result.ok, entries: result.entries.length, totalBytes: result.totalBytes ?? 0, dir: result.dir, error: result.error };
}

export async function clearRenderCache(keys?: string[]) {
    const api = bridge();
    if (!api) throw new Error('Render cache needs the desktop app.');
    await cancelRenderJob();
    const result = await api.cacheClear(keys ? { keys } : {});
    await refreshCacheIndex();
    return result;
}

export const renderJobRunning = () => Boolean(activeJob);
export const activeRenderReason = () => activeJob?.reason ?? null;

export async function cancelRenderJob() {
    const job = activeJob;
    if (!job) return false;
    job.canceled = true;
    await job.done.catch(() => undefined);
    return true;
}

const evenSize = (value: number) => Math.max(16, Math.round(value / 2) * 2);

const waitForMedia = (element: MediaElement, timeoutMs = 8000) => new Promise<void>((resolve) => {
    if (element instanceof HTMLImageElement) {
        if (element.complete && element.naturalWidth > 0) { resolve(); return; }
        element.decode().then(() => resolve(), () => resolve());
        window.setTimeout(resolve, timeoutMs);
        return;
    }
    if (element.readyState >= 2) { resolve(); return; }
    const done = () => { element.removeEventListener('loadeddata', done); resolve(); };
    element.addEventListener('loadeddata', done);
    window.setTimeout(done, timeoutMs);
});

const waitForSeeks = (videos: HTMLVideoElement[], timeoutMs = 600) => Promise.race([
    Promise.all(videos.map((video) => new Promise<void>((resolve) => {
        if (!video.seeking && video.readyState >= 2) { resolve(); return; }
        const done = () => { video.removeEventListener('seeked', done); video.removeEventListener('loadeddata', done); resolve(); };
        video.addEventListener('seeked', done);
        video.addEventListener('loadeddata', done);
    }))),
    new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
]);

const createOfflineElement = (media: MediaItem): MediaElement | null => {
    if (media.type === 'video') {
        const video = document.createElement('video');
        video.crossOrigin = 'anonymous';
        video.muted = true;
        video.preload = 'auto';
        video.playsInline = true;
        video.src = media.url;
        return video;
    }
    if (media.type === 'image') {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = media.url;
        return img;
    }
    return null;
};

/**
 * Render the given sections into the cache. Only one job runs at a time; a new manual job
 * replaces a running background job.
 */
export async function renderSections(
    snapshot: TimelineSnapshot,
    segments: RenderSegment[],
    options: { scale: number; reason: 'manual' | 'background'; range?: { start: number; end: number } | null },
): Promise<RenderJobResult> {
    const api = bridge();
    if (!api) throw new Error('Render cache needs the desktop app.');
    if (activeJob) {
        if (activeJob.reason === 'manual' && options.reason === 'background') {
            return { ok: false, rendered: 0, canceled: true, error: 'A render job is already running.', seconds: 0 };
        }
        await cancelRenderJob();
    }
    const job: ActiveJob = { canceled: false, reason: options.reason, done: Promise.resolve({ ok: true, rendered: 0, canceled: false, seconds: 0 }) };
    activeJob = job;
    job.done = runJob(job, api, snapshot, segments, options).finally(() => {
        if (activeJob === job) activeJob = null;
    });
    return job.done;
}

async function runJob(
    job: ActiveJob,
    api: NonNullable<ReturnType<typeof bridge>>,
    snapshot: TimelineSnapshot,
    segments: RenderSegment[],
    options: { scale: number; reason: 'manual' | 'background'; range?: { start: number; end: number } | null },
): Promise<RenderJobResult> {
    const fps = snapshot.fps;
    const scale = Math.max(0.1, Math.min(1, options.scale));
    const width = evenSize(snapshot.width * scale);
    const height = evenSize(snapshot.height * scale);
    const framesOf = (segment: RenderSegment) => Math.max(1, Math.round((segment.end - segment.start) * fps));
    const framesTotal = segments.reduce((sum, segment) => sum + framesOf(segment), 0);
    const startedAt = performance.now();
    renderProgressStore.set({
        ...IDLE_RENDER_PROGRESS,
        running: true,
        reason: options.reason,
        startedAt: Date.now(),
        range: options.range ?? (segments.length ? { start: segments[0].start, end: segments[segments.length - 1].end } : null),
        segmentsTotal: segments.length,
        framesTotal,
    });

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available.');
    const compositor = createCompositor();
    const tracks = new Map(snapshot.tracks.map((track) => [track.id, track]));
    const trackIndex = new Map(snapshot.tracks.map((track, index) => [track.id, index]));
    const elements = new Map<string, MediaElement>();
    const ensureElements = async (segment: RenderSegment) => {
        // Media of the section's layers plus clips just after it (transition partners).
        const ids = new Set<string>();
        snapshot.clips.forEach((clip) => {
            if (clip.end > segment.start - 0.01 && clip.start < segment.end + 2) ids.add(clip.mediaId);
        });
        const waits: Array<Promise<void>> = [];
        ids.forEach((id) => {
            if (elements.has(id)) return;
            const media = snapshot.playbackMedia.get(id);
            if (!media) return;
            const element = createOfflineElement(media);
            if (!element) return;
            elements.set(id, element);
            waits.push(waitForMedia(element));
        });
        await Promise.all(waits);
    };

    let framesDone = 0;
    let rendered = 0;
    let encoder: string | null = null;
    let error: string | undefined;
    try {
        for (let index = 0; index < segments.length && !job.canceled; index += 1) {
            const segment = segments[index];
            await ensureElements(segment);
            const begin = await api.cacheBegin({ key: segment.key, fps });
            if (!begin.ok || !begin.sessionId) throw new Error(begin.error || 'Render cache encoder did not start.');
            encoder = begin.encoder ?? encoder;
            const sessionId = begin.sessionId;
            renderProgressStore.set((prev) => ({ ...prev, currentSegment: { start: segment.start, end: segment.end }, segmentsDone: index, encoder }));
            const frames = framesOf(segment);
            let segmentOk = true;
            for (let frame = 0; frame < frames; frame += 1) {
                if (job.canceled) { segmentOk = false; break; }
                const time = segment.start + (frame + 0.05) / fps;
                ctx.setTransform(scale, 0, 0, scale, 0, 0);
                const env = {
                    ctx, width: snapshot.width, height: snapshot.height, playhead: time,
                    clips: snapshot.clips, tracks, trackIndex, media: snapshot.playbackMedia, elements,
                    isPlaying: false, mode: 'offline' as const, bypassEffects: false, showGuides: false,
                };
                let report = compositor.draw(env);
                for (let tries = 0; report.pending.length > 0 && tries < 12; tries += 1) {
                    await waitForSeeks(report.pending);
                    ctx.setTransform(scale, 0, 0, scale, 0, 0);
                    report = compositor.draw(env);
                }
                const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
                if (!blob) throw new Error('Could not encode a cache frame.');
                const sent = await api.cacheFrame({ sessionId, jpeg: new Uint8Array(await blob.arrayBuffer()) });
                if (!sent.ok) throw new Error(sent.error || 'Cache frame was not accepted.');
                framesDone += 1;
                if (framesDone % 4 === 0 || frame === frames - 1) {
                    const elapsed = (performance.now() - startedAt) / 1000;
                    const renderFps = elapsed > 0 ? framesDone / elapsed : 0;
                    renderProgressStore.set((prev) => ({
                        ...prev,
                        framesDone,
                        renderFps: Math.round(renderFps * 10) / 10,
                        realtimeFactor: Math.round((renderFps / fps) * 100) / 100,
                        etaSeconds: renderFps > 0 ? Math.round((framesTotal - framesDone) / renderFps) : null,
                    }));
                }
            }
            const end = await api.cacheEnd({ sessionId, cancel: !segmentOk });
            if (!segmentOk) break;
            if (!end.ok || !end.url) throw new Error(end.error || 'Render cache file was not written.');
            addCacheEntry({ key: segment.key, url: end.url, bytes: 0 });
            rendered += 1;
            renderProgressStore.set((prev) => ({ ...prev, segmentsDone: index + 1 }));
        }
    } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
    } finally {
        elements.forEach((element) => {
            if (element instanceof HTMLVideoElement) {
                element.pause();
                element.removeAttribute('src');
                element.load();
            }
        });
        renderProgressStore.set((prev) => ({ ...prev, running: false, currentSegment: null, lastError: error ?? null, lastFinishedAt: Date.now(), etaSeconds: null }));
        void refreshCacheIndex();
    }
    const seconds = Math.round(((performance.now() - startedAt) / 1000) * 10) / 10;
    return { ok: !error, rendered, canceled: job.canceled, error, seconds };
}

/* ── proxies / Optimized Media ──────────────────────────────────────── */

let mediaJobRunning = false;

/** Generate editing proxies or Optimized Media for local video sources (skips files already done). */
export async function generatePlaybackMedia(mediaItems: MediaItem[], variant: 'proxy' | 'optimized', options: { force?: boolean } = {}) {
    const api = bridge();
    if (!api) throw new Error('Proxy generation needs the desktop app.');
    if (mediaJobRunning) throw new Error('A proxy / Optimized Media job is already running.');
    const field = variant === 'proxy' ? 'proxyUrl' : 'optimizedUrl';
    const seen = new Set<string>();
    const queue = mediaItems.filter((media) => {
        if (media.type !== 'video') return false;
        const filePath = localPathOfUrl(originalUrlOf(media));
        if (!filePath || seen.has(filePath)) return false;
        seen.add(filePath);
        return options.force || !generatedMediaStore.get()[filePath]?.[field];
    });
    mediaJobRunning = true;
    mediaJobStore.set({ running: true, variant, done: 0, total: queue.length, current: null, errors: [] });
    const results: Array<{ mediaId: string; name: string; ok: boolean; url?: string; error?: string }> = [];
    try {
        for (let index = 0; index < queue.length; index += 1) {
            const media = queue[index];
            const filePath = localPathOfUrl(originalUrlOf(media))!;
            mediaJobStore.set((prev) => ({ ...prev, current: media.name, done: index }));
            const result = await api.prepareMedia({ filePath, fileName: media.name, variant });
            if (result.ok && result.url) {
                generatedMediaStore.set((prev) => ({ ...prev, [filePath]: { ...prev[filePath], [field]: result.url, updatedAt: Date.now() } }));
                results.push({ mediaId: media.id, name: media.name, ok: true, url: result.url });
            } else {
                const message = `${media.name}: ${result.error || 'failed'}`;
                mediaJobStore.set((prev) => ({ ...prev, errors: [...prev.errors, message] }));
                results.push({ mediaId: media.id, name: media.name, ok: false, error: result.error });
            }
        }
    } finally {
        mediaJobRunning = false;
        mediaJobStore.set((prev) => ({ ...prev, running: false, current: null, done: queue.length }));
    }
    return results;
}
