/**
 * MCP tools: playback performance like Premiere Pro / DaVinci Resolve.
 * - render cache (Render In to Out, render bar status, background rendering, clear)
 * - proxies and Optimized Media (generate, Toggle Proxies)
 * - playback / pause resolution, High Quality Playback, bypass effects, dropped frames
 * - a measured test playback (fps, dropped frames, live vs. cache)
 *
 * State lives in src/playback/playbackStore.ts; the timeline as the program monitor sees it
 * (sections, keys, playback URLs) comes from the mounted Edit page's monitor.
 */
import { invokeLiveCommand } from '../liveCommands.ts';
import { numArg, registerStudioToolModule, type StudioToolContext } from '../toolModules.ts';
import { EDIT_LIVE } from './timelineTools.ts';
import {
    cacheIndexStore,
    isHeavySource,
    isPlaybackScale,
    localPathOfUrl,
    mediaJobStore,
    meterStore,
    originalUrlOf,
    PLAYBACK_SCALE_FACTORS,
    renderProgressStore,
    resolvePlaybackUrl,
    settingsStore,
    timelineSnapshotStore,
    generatedMediaStore,
    updatePlaybackSettings,
    type PlaybackSettings,
    type TimelineSnapshot,
} from '../../playback/playbackStore.ts';
import { segmentStatus, segmentsToRender, summarizeSegments } from '../../playback/renderSegments.ts';
import type { Workspace } from '../../types.ts';

const SCALES = ['full', 'half', 'quarter', 'eighth'];
const openEdit = (ctx: StudioToolContext) => ({ openWorkspace: () => ctx.actions.setActiveWorkspace('EDIT'), workspace: 'EDIT' as Workspace });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The program monitor's view of the timeline; opens the Edit page if needed. */
async function monitorSnapshot(ctx: StudioToolContext): Promise<TimelineSnapshot> {
    let snapshot = timelineSnapshotStore.get();
    if (!snapshot) {
        ctx.actions.setActiveWorkspace('EDIT');
        for (let i = 0; i < 30 && !snapshot; i += 1) {
            await sleep(100);
            snapshot = timelineSnapshotStore.get();
        }
    }
    if (!snapshot) throw new Error('The program monitor is not open (open the Edit page).');
    return snapshot;
}

const runner = () => import('../../playback/renderCacheRunner.ts');

const describeMedia = (snapshot: TimelineSnapshot | null, ctx: StudioToolContext) => {
    const settings = settingsStore.get();
    const generated = generatedMediaStore.get();
    const media = snapshot?.media ?? ctx.getState().mediaItems;
    const usedIds = new Set((snapshot?.clips ?? ctx.getState().timelineClips).map((clip) => clip.mediaId));
    return media.filter((item) => item.type === 'video').map((item) => {
        const path = localPathOfUrl(originalUrlOf(item));
        const entry = path ? generated[path] : undefined;
        const playing = resolvePlaybackUrl(item, settings, generated);
        return {
            mediaId: item.id,
            name: item.name,
            onTimeline: usedIds.has(item.id),
            heavySource: isHeavySource(item),
            original: path,
            hasProxy: Boolean(entry?.proxyUrl || (item.sourceUrl && item.sourceUrl !== item.url)),
            hasOptimizedMedia: Boolean(entry?.optimizedUrl),
            playing: playing.kind,
        };
    });
};

const readRange = (args: Record<string, unknown>, snapshot: TimelineSnapshot) => {
    const range = typeof args.range === 'string' ? args.range : (args.start !== undefined || args.end !== undefined ? 'custom' : 'in_out');
    if (range === 'all') return null;
    if (range === 'custom') {
        const start = args.start !== undefined ? Math.max(0, numArg(args, 'start')) : 0;
        const end = args.end !== undefined ? numArg(args, 'end') : Number.POSITIVE_INFINITY;
        if (end <= start) throw new Error('end must be after start.');
        return { start, end };
    }
    if (!snapshot.inOut) throw new Error('No program In/Out set: pass range "all", start/end, or set In/Out (timeline_set_in_out).');
    return snapshot.inOut;
};

const cacheStatus = (snapshot: TimelineSnapshot, range: { start: number; end: number } | null, withSections: boolean) => {
    const index = cacheIndexStore.get();
    const sections = snapshot.segments
        .filter((segment) => !range || (segment.end > range.start && segment.start < range.end))
        .map((segment) => ({ start: segment.start, end: segment.end, status: segmentStatus(segment, index), layers: segment.layerCount, key: segment.key }));
    return {
        legend: 'rendered = green (plays from the cache), heavy = red (needs rendering), light = yellow (may play), realtime = no bar',
        summary: summarizeSegments(snapshot.segments, index, range ?? undefined),
        sectionCount: sections.length,
        ...(withSections ? { sections } : {}),
    };
};

registerStudioToolModule({
    id: 'playback',
    label: 'Playback performance (render cache, proxies)',
    tools: [
        {
            name: 'playback_get_state',
            description: 'Playback performance state: settings (play/pause resolution, High Quality Playback, bypass effects, proxies, render cache, background rendering), the last dropped-frame meter reading, render cache coverage (whole sequence and In/Out), the running render job (progress, render fps, real-time factor, ETA) and proxy / Optimized Media status per video.',
            parameters: { type: 'object', properties: {} },
            handler: async (_args, ctx) => {
                const snapshot = timelineSnapshotStore.get();
                const editState = await invokeLiveCommand(EDIT_LIVE.state, {}, { ...openEdit(ctx), timeoutMs: 1500 }).catch(() => null) as { playbackResolution?: unknown } | null;
                return {
                    settings: settingsStore.get(),
                    playbackResolution: editState?.playbackResolution ?? null,
                    meter: meterStore.get(),
                    cache: snapshot ? {
                        sequence: summarizeSegments(snapshot.segments, cacheIndexStore.get()),
                        inOut: snapshot.inOut ? { ...snapshot.inOut, ...summarizeSegments(snapshot.segments, cacheIndexStore.get(), snapshot.inOut) } : null,
                        cachedFiles: cacheIndexStore.get().size,
                        sequenceSize: { width: snapshot.width, height: snapshot.height, fps: snapshot.fps },
                    } : null,
                    renderJob: renderProgressStore.get(),
                    mediaJob: mediaJobStore.get(),
                    media: describeMedia(snapshot, ctx),
                };
            },
        },
        {
            name: 'playback_settings_set',
            description: 'Change playback settings (app preference). playResolution = program monitor resolution while playing (full/half/quarter/eighth); pauseResolution = while paused; highQuality = High Quality Playback (ignore play resolution); bypassEffects = skip looks/LUTs/FX/grain while playing; useProxies = Toggle Proxies (off plays Optimized Media or originals); useRenderCache = play rendered sections from the cache; backgroundRender (+ backgroundRenderDelaySec) = render red/yellow sections while idle; cacheResolution = size of render cache files; showDroppedFrames = monitor badge.',
            parameters: {
                type: 'object',
                properties: {
                    playResolution: { type: 'string', enum: SCALES },
                    pauseResolution: { type: 'string', enum: SCALES },
                    highQuality: { type: 'boolean' },
                    bypassEffects: { type: 'boolean' },
                    useProxies: { type: 'boolean' },
                    useRenderCache: { type: 'boolean' },
                    backgroundRender: { type: 'boolean' },
                    backgroundRenderDelaySec: { type: 'number', minimum: 1, maximum: 120 },
                    cacheResolution: { type: 'string', enum: SCALES },
                    showDroppedFrames: { type: 'boolean' },
                },
            },
            handler: async (args, ctx) => {
                const patch: Partial<PlaybackSettings> = {};
                (['highQuality', 'bypassEffects', 'useProxies', 'useRenderCache', 'backgroundRender', 'showDroppedFrames'] as const).forEach((key) => {
                    if (typeof args[key] === 'boolean') patch[key] = args[key] as boolean;
                });
                (['pauseResolution', 'cacheResolution'] as const).forEach((key) => {
                    if (args[key] === undefined) return;
                    if (!isPlaybackScale(args[key])) throw new Error(`${key} must be full, half, quarter or eighth.`);
                    patch[key] = args[key];
                });
                if (args.backgroundRenderDelaySec !== undefined) patch.backgroundRenderDelaySec = numArg(args, 'backgroundRenderDelaySec');
                let playbackResolution: unknown = undefined;
                if (args.playResolution !== undefined) {
                    if (!isPlaybackScale(args.playResolution)) throw new Error('playResolution must be full, half, quarter or eighth.');
                    playbackResolution = await invokeLiveCommand(EDIT_LIVE.resolution, { program: args.playResolution }, openEdit(ctx));
                }
                if (!Object.keys(patch).length && playbackResolution === undefined) throw new Error('Nothing to change.');
                return { settings: updatePlaybackSettings(patch), ...(playbackResolution !== undefined ? { playbackResolution } : {}) };
            },
        },
        {
            name: 'playback_render_cache_status',
            description: 'Render bar of the sequence: sections with status rendered (green), heavy (red), light (yellow), realtime (no bar), coverage summary and the running render job. range: "all" (default), "in_out", or start/end seconds.',
            parameters: {
                type: 'object',
                properties: {
                    range: { type: 'string', enum: ['all', 'in_out'] },
                    start: { type: 'number', minimum: 0 },
                    end: { type: 'number', minimum: 0 },
                    sections: { type: 'boolean', description: 'List every section (default true).' },
                },
            },
            handler: async (args, ctx) => {
                const snapshot = await monitorSnapshot(ctx);
                const range = readRange(args.range === undefined && args.start === undefined && args.end === undefined ? { range: 'all' } : args, snapshot);
                return { ...cacheStatus(snapshot, range, args.sections !== false), renderJob: renderProgressStore.get() };
            },
        },
        {
            name: 'playback_render',
            description: 'Render In to Out (Premiere) / fill the render cache (Resolve): renders the red and yellow sections of a range with the monitor\'s own renderer into cache files that then play smoothly. range: "in_out" (default, program In/Out), "all", or start/end seconds. onlyHeavy = only red; includeRealtime = also sections that play natively. Runs in the background; wait=true waits for the result (up to waitSeconds, default 600). Progress: playback_get_state / playback_render_cache_status.',
            parameters: {
                type: 'object',
                properties: {
                    range: { type: 'string', enum: ['in_out', 'all'] },
                    start: { type: 'number', minimum: 0 },
                    end: { type: 'number', minimum: 0 },
                    onlyHeavy: { type: 'boolean' },
                    includeRealtime: { type: 'boolean' },
                    wait: { type: 'boolean' },
                    waitSeconds: { type: 'number', minimum: 1, maximum: 3600 },
                },
            },
            handler: async (args, ctx) => {
                const { renderSections, isRenderCacheAvailable } = await runner();
                if (!isRenderCacheAvailable()) throw new Error('The render cache needs the desktop app.');
                const snapshot = await monitorSnapshot(ctx);
                const range = readRange(args, snapshot);
                const todo = segmentsToRender(snapshot.segments, cacheIndexStore.get(), {
                    start: range?.start, end: range?.end, includeRealtime: args.includeRealtime === true, onlyHeavy: args.onlyHeavy === true,
                });
                if (todo.length === 0) return { message: 'Nothing to render: the range is already rendered or plays in real time.', ...cacheStatus(snapshot, range, false) };
                const seconds = Math.round(todo.reduce((sum, segment) => sum + segment.end - segment.start, 0) * 100) / 100;
                const job = renderSections(snapshot, todo, { scale: PLAYBACK_SCALE_FACTORS[settingsStore.get().cacheResolution], reason: 'manual', range });
                if (args.wait !== true) {
                    void job.catch(() => undefined);
                    return { started: true, sections: todo.length, seconds, cacheResolution: settingsStore.get().cacheResolution, message: 'Rendering in the background; check playback_get_state for progress.' };
                }
                const limit = (args.waitSeconds !== undefined ? numArg(args, 'waitSeconds') : 600) * 1000;
                const result = await Promise.race([job, sleep(limit).then(() => null)]);
                return {
                    result: result ?? { stillRunning: true },
                    renderJob: renderProgressStore.get(),
                    ...cacheStatus(await monitorSnapshot(ctx), range, false),
                };
            },
        },
        {
            name: 'playback_render_cancel',
            description: 'Stop the running render job (rendered sections stay in the cache).',
            parameters: { type: 'object', properties: {} },
            handler: async () => {
                const { cancelRenderJob } = await runner();
                return { canceled: await cancelRenderJob(), renderJob: renderProgressStore.get() };
            },
        },
        {
            name: 'playback_render_cache_clear',
            description: 'Delete render cache files. scope "unused" (default) deletes files no section of the open sequence uses (stale after edits); "all" deletes every cached render.',
            destructive: true,
            parameters: { type: 'object', properties: { scope: { type: 'string', enum: ['unused', 'all'] } } },
            handler: async (args, ctx) => {
                const { clearRenderCache, refreshCacheIndex } = await runner();
                await refreshCacheIndex();
                if (args.scope === 'all') return { scope: 'all', ...(await clearRenderCache()) };
                const snapshot = await monitorSnapshot(ctx);
                const used = new Set(snapshot.segments.map((segment) => segment.key));
                const unused = [...cacheIndexStore.get().keys()].filter((key) => !used.has(key));
                if (unused.length === 0) return { scope: 'unused', removed: 0 };
                return { scope: 'unused', ...(await clearRenderCache(unused)) };
            },
        },
        {
            name: 'playback_generate_media',
            description: 'Generate editing proxies (variant "proxy", 1280 px H.264; alpha sources as VP9 WebM) or Optimized Media (variant "optimized", full-resolution H.264 for heavy codecs like ProRes, H.265 10-bit, MXF) for local video sources. Default: the timeline\'s heavy sources (optimized) or all timeline videos (proxy); pass mediaIds to choose. Files already generated are skipped unless force=true. wait=false returns right away.',
            parameters: {
                type: 'object',
                properties: {
                    variant: { type: 'string', enum: ['proxy', 'optimized'] },
                    mediaIds: { type: 'array', items: { type: 'string' } },
                    force: { type: 'boolean' },
                    wait: { type: 'boolean' },
                },
                required: ['variant'],
            },
            handler: async (args, ctx) => {
                const { generatePlaybackMedia } = await runner();
                const variant = args.variant === 'optimized' ? 'optimized' : 'proxy';
                const state = ctx.getState();
                const used = new Set(state.timelineClips.map((clip) => clip.mediaId));
                const wanted = Array.isArray(args.mediaIds) ? new Set(args.mediaIds.map(String)) : null;
                const items = state.mediaItems.filter((item) => item.type === 'video' && (wanted
                    ? wanted.has(item.id)
                    : used.has(item.id) && (variant === 'proxy' || isHeavySource(item))));
                if (items.length === 0) throw new Error('No matching local video sources.');
                const job = generatePlaybackMedia(items, variant, { force: args.force === true });
                if (args.wait === false) {
                    void job.catch(() => undefined);
                    return { started: true, variant, candidates: items.length };
                }
                return { variant, results: await job, mediaJob: mediaJobStore.get() };
            },
        },
        {
            name: 'playback_measure',
            description: 'Measure playback: plays the sequence from `start` (default: playhead) for `seconds` (default 6) in the program monitor and returns the dropped-frame meter (displayed fps, real-time factor, dropped frames, draw time, live vs. cache) plus the render cache status of that range. Stops playback afterwards.',
            parameters: {
                type: 'object',
                properties: {
                    start: { type: 'number', minimum: 0 },
                    seconds: { type: 'number', minimum: 1, maximum: 60 },
                },
            },
            handler: async (args, ctx) => {
                const snapshot = await monitorSnapshot(ctx);
                const start = args.start !== undefined ? numArg(args, 'start') : ctx.getState().playheadPosition;
                const seconds = args.seconds !== undefined ? numArg(args, 'seconds') : 6;
                // Reset the shuttle first: rate 1 is ignored while the shuttle already reads 1.
                await invokeLiveCommand(EDIT_LIVE.shuttle, { rate: 0 }, openEdit(ctx));
                await sleep(150);
                ctx.actions.setPlayhead(start);
                await sleep(400); // let the monitor seek and decode the first frame
                let meter: ReturnType<typeof meterStore.get> = null;
                try {
                    await invokeLiveCommand(EDIT_LIVE.shuttle, { rate: 1 }, openEdit(ctx));
                    // The transport can take a moment to start (first decode); wait for real frames.
                    const startedBy = Date.now() + 5000;
                    while (Date.now() < startedBy && !((meterStore.get()?.playing ?? false) && (meterStore.get()?.shownFrames ?? 0) > 0)) await sleep(100);
                    if (!meterStore.get()?.playing) throw new Error('Playback did not start within 5 s.');
                    await sleep(seconds * 1000);
                    meter = meterStore.get();
                } finally {
                    await invokeLiveCommand(EDIT_LIVE.shuttle, { rate: 0 }, openEdit(ctx)).catch(() => undefined);
                    await sleep(150);
                }
                return {
                    range: { start, end: start + seconds },
                    meter,
                    settings: settingsStore.get(),
                    cache: cacheStatus(snapshot, { start, end: start + seconds }, false).summary,
                };
            },
        },
    ],
});
