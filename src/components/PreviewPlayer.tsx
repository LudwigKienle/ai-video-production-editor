import React, { useRef, useEffect, useImperativeHandle, forwardRef, useCallback, useMemo, useState, useContext } from 'react';
import { PlaybackResolutionContext } from '../workspaces/edit-pro/PlaybackResolutionContext';
import { playbackScale } from '../workspaces/edit-pro/playbackResolution';
import { MediaItem, TimelineClip, TimelineTrack } from '../types';
import { PlayIcon } from './icons';
import { FX_PREVIEW_UPDATED_EVENT } from '../fx/preview';
import { createCompositor, type MediaElement } from '../playback/compositor';
import { FrameMeter, type FrameMeterSnapshot } from '../playback/frameMeter';
import { computeRenderSegments, segmentAt, segmentsToRender } from '../playback/renderSegments';
import {
    cacheIndexStore,
    generatedMediaStore,
    meterStore,
    PLAYBACK_SCALE_FACTORS,
    renderProgressStore,
    resolvePlaybackUrl,
    settingsStore,
    timelineSnapshotStore,
} from '../playback/playbackStore';
import { activeRenderReason, cancelRenderJob, refreshCacheIndex, renderJobRunning, renderSections } from '../playback/renderCacheRunner';
import { usePlaybackStore } from '../playback/usePlaybackStore';
import { DEFAULT_TIMELINE_FPS } from '../utils/timecode';
import { exrPreviewUrl, exrUrlOf, isExrMedia } from '../media/exr/exrLoader';

export interface PreviewPlayerHandle {
    getCanvas: () => HTMLCanvasElement | null;
    getAudioContext: () => AudioContext | null;
}

interface PreviewPlayerProps {
    timelineClips: TimelineClip[];
    timelineTracks: TimelineTrack[];
    mediaItems: MediaItem[];
    playheadPosition: number;
    isPlaying?: boolean;
    onTogglePlayback?: () => void;
    canvasWidth?: number;
    canvasHeight?: number;
    aspectClassName?: string;
    aspectStyle?: React.CSSProperties;
    showControls?: boolean;
    /**
     * Program monitor mode: playback/pause resolution, effect bypass, proxy switching,
     * render cache, dropped-frame meter and background rendering (src/playback/).
     * Off by default so canvas-capture exports always get full-quality frames.
     */
    monitor?: boolean;
    /** Sequence frame rate for the dropped-frame meter and the render cache. */
    sequenceFps?: number;
    /** Program In/Out (render "In to Out"). */
    monitorInOut?: { start: number | null; end: number | null };
}

const MAX_CACHE_ELEMENTS = 4;

const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 100);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}:${ms.toString().padStart(2, '0')}`;
};

const PreviewPlayer = forwardRef<PreviewPlayerHandle, PreviewPlayerProps>(({
    timelineClips,
    timelineTracks,
    mediaItems,
    playheadPosition,
    isPlaying = false,
    onTogglePlayback,
    canvasWidth = 1280,
    canvasHeight = 720,
    aspectClassName = 'aspect-video',
    aspectStyle,
    showControls = true,
    monitor = false,
    sequenceFps = DEFAULT_TIMELINE_FPS,
    monitorInOut,
}, ref) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    // Monitor playback resolution (Voll/½/¼/⅛): scales the canvas while playing and caps the FX preview size.
    const { fxMaxDimension, program: programResolution } = useContext(PlaybackResolutionContext);
    const settings = usePlaybackStore(settingsStore);
    const generatedMedia = usePlaybackStore(generatedMediaStore);
    const cacheIndex = usePlaybackStore(cacheIndexStore);
    const renderProgress = usePlaybackStore(renderProgressStore);

    const audioContextRef = useRef<AudioContext | null>(null);
    const mediaElementsRef = useRef<Map<string, MediaElement>>(new Map());
    const elementUrlRef = useRef<Map<string, string>>(new Map());
    const cacheElementsRef = useRef<Map<string, HTMLVideoElement>>(new Map());
    const trackMapRef = useRef<Map<string, TimelineTrack>>(new Map());
    const trackIndexMapRef = useRef<Map<string, number>>(new Map());
    const requestRef = useRef<number | null>(null);
    const playheadRef = useRef(playheadPosition);
    const compositorRef = useRef(createCompositor());
    const meterRef = useRef(new FrameMeter(sequenceFps));
    const lastMeterPublishRef = useRef(0);
    const [meter, setMeter] = useState<FrameMeterSnapshot | null>(null);
    const [frameRevision, setFrameRevision] = useState(0);
    const requestRedraw = useCallback(() => {
        setFrameRevision((prev) => prev + 1);
    }, []);

    // What the monitor plays per media item: proxy, Optimized Media or original (Toggle Proxies).
    const playbackMedia = useMemo(() => {
        const map = new Map<string, MediaItem>();
        mediaItems.forEach((item) => {
            if (!monitor || item.type !== 'video') { map.set(item.id, item); return; }
            const resolved = resolvePlaybackUrl(item, settings, generatedMedia);
            map.set(item.id, resolved.url === item.url ? item : { ...item, url: resolved.url });
        });
        return map;
    }, [mediaItems, monitor, settings.useProxies, generatedMedia]); // eslint-disable-line react-hooks/exhaustive-deps

    const cacheScale = PLAYBACK_SCALE_FACTORS[settings.cacheResolution];
    const segments = useMemo(() => (monitor
        ? computeRenderSegments(timelineClips, timelineTracks, playbackMedia, { width: canvasWidth, height: canvasHeight, fps: sequenceFps, scale: cacheScale })
        : []), [monitor, timelineClips, timelineTracks, playbackMedia, canvasWidth, canvasHeight, sequenceFps, cacheScale]);

    // Share the monitor's view of the timeline with the render bar, menu and MCP tools.
    const inStart = monitorInOut?.start ?? null;
    const inEnd = monitorInOut?.end ?? null;
    const publishedSnapshotRef = useRef<object | null>(null);
    useEffect(() => {
        if (!monitor) return;
        const snapshot = {
            clips: timelineClips,
            tracks: timelineTracks,
            media: mediaItems,
            playbackMedia,
            width: canvasWidth,
            height: canvasHeight,
            fps: sequenceFps,
            segments,
            inOut: inStart !== null && inEnd !== null && inEnd > inStart ? { start: inStart, end: inEnd } : null,
        };
        publishedSnapshotRef.current = snapshot;
        timelineSnapshotStore.set(snapshot);
    }, [monitor, timelineClips, timelineTracks, mediaItems, playbackMedia, canvasWidth, canvasHeight, sequenceFps, segments, inStart, inEnd]);
    // An unmounted monitor must not leave a stale timeline behind for the render bar and MCP.
    useEffect(() => () => {
        if (publishedSnapshotRef.current && timelineSnapshotStore.get() === publishedSnapshotRef.current) timelineSnapshotStore.set(null);
    }, []);

    useEffect(() => {
        if (monitor) void refreshCacheIndex();
    }, [monitor]);

    useEffect(() => { meterRef.current.sequenceFps = Math.max(1, sequenceFps); }, [sequenceFps]);

    // Initialize Audio Context
    useEffect(() => {
        if (!audioContextRef.current) {
            audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        // Resume audio context if suspended (often happens on autoplay policies)
        if (isPlaying && audioContextRef.current?.state === 'suspended') {
            audioContextRef.current.resume();
        }
    }, [isPlaying]);

    // Expose canvas and audio context via ref for export
    useImperativeHandle(ref, () => ({
        getCanvas: () => canvasRef.current,
        getAudioContext: () => audioContextRef.current
    }));

    // Load media into elements. A media item whose url changed (a proxy replaced the original
    // ProRes file, or Toggle Proxies switched sources) gets a fresh element, otherwise the
    // viewer keeps the old source.
    useEffect(() => {
        playbackMedia.forEach((item) => {
            const existing = mediaElementsRef.current.get(item.id);
            if (existing && elementUrlRef.current.get(item.id) === item.url) return;
            if (existing instanceof HTMLMediaElement) {
                existing.pause();
                existing.removeAttribute('src');
                existing.load();
            }
            if (item.type === 'video') {
                const vid = document.createElement('video');
                vid.src = item.url;
                vid.crossOrigin = "anonymous";
                vid.muted = false; // We control volume manually
                vid.preload = 'auto';
                vid.playsInline = true;
                const onVideoReady = () => requestRedraw();
                vid.addEventListener('loadedmetadata', onVideoReady);
                vid.addEventListener('loadeddata', onVideoReady);
                vid.addEventListener('canplay', onVideoReady);
                vid.addEventListener('seeked', onVideoReady);
                mediaElementsRef.current.set(item.id, vid);
            } else if (item.type === 'image') {
                const img = new Image();
                img.crossOrigin = "anonymous";
                if (isExrMedia(item)) {
                    // OpenEXR: the browser cannot decode it, show the sRGB preview.
                    exrPreviewUrl(exrUrlOf(item)).then((url) => { img.src = url; }, () => requestRedraw());
                } else {
                    img.src = item.url;
                }
                img.onload = () => requestRedraw();
                img.onerror = () => requestRedraw();
                mediaElementsRef.current.set(item.id, img);
            } else if (item.type === 'audio') {
                const aud = new Audio(item.url);
                aud.crossOrigin = "anonymous";
                aud.addEventListener('canplay', () => requestRedraw());
                mediaElementsRef.current.set(item.id, aud);
            }
            elementUrlRef.current.set(item.id, item.url);
        });
    }, [playbackMedia, requestRedraw]);

    useEffect(() => {
        const map = new Map<string, TimelineTrack>();
        const indexMap = new Map<string, number>();
        timelineTracks.forEach((track, index) => {
            map.set(track.id, track);
            indexMap.set(track.id, index);
        });
        trackMapRef.current = map;
        trackIndexMapRef.current = indexMap;
    }, [timelineTracks]);

    useEffect(() => {
        playheadRef.current = playheadPosition;
    }, [playheadPosition]);

    useEffect(() => {
        meterRef.current.setPlaying(monitor && isPlaying);
        if (!isPlaying) {
            cacheElementsRef.current.forEach((el) => { if (!el.paused) el.pause(); });
        }
        if (monitor) {
            const snapshot = meterRef.current.snapshot();
            meterStore.set(snapshot);
            setMeter(snapshot);
        }
    }, [isPlaying, monitor]);

    /** Video element of a rendered cache section (small LRU pool). */
    const cacheElementFor = (key: string, url: string) => {
        const pool = cacheElementsRef.current;
        let el = pool.get(key);
        if (el) {
            pool.delete(key);
            pool.set(key, el);
            return el;
        }
        el = document.createElement('video');
        el.muted = true;
        el.preload = 'auto';
        el.playsInline = true;
        el.src = url;
        el.addEventListener('loadeddata', () => requestRedraw());
        pool.set(key, el);
        while (pool.size > MAX_CACHE_ELEMENTS) {
            const [oldestKey, oldest] = pool.entries().next().value as [string, HTMLVideoElement];
            oldest.pause();
            oldest.removeAttribute('src');
            oldest.load();
            pool.delete(oldestKey);
        }
        return el;
    };

    const draw = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const started = performance.now();
        const playhead = playheadRef.current;
        const playing = isPlaying;

        // Playback resolution while playing, pause resolution while parked (Premiere / Resolve).
        const scale = !monitor
            ? 1
            : playing
                ? (settings.highQuality ? 1 : playbackScale(programResolution))
                : PLAYBACK_SCALE_FACTORS[settings.pauseResolution];
        const backingW = Math.max(16, Math.round(canvasWidth * scale));
        const backingH = Math.max(16, Math.round(canvasHeight * scale));
        if (canvas.width !== backingW) canvas.width = backingW;
        if (canvas.height !== backingH) canvas.height = backingH;
        ctx.setTransform(backingW / canvasWidth, 0, 0, backingH / canvasHeight, 0, 0);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = !monitor || !playing || settings.highQuality ? 'high' : 'low';

        const env = {
            ctx,
            width: canvasWidth,
            height: canvasHeight,
            playhead,
            clips: timelineClips,
            tracks: trackMapRef.current,
            trackIndex: trackIndexMapRef.current,
            media: playbackMedia,
            elements: mediaElementsRef.current,
            isPlaying: playing,
            mode: 'live' as const,
            bypassEffects: monitor && playing && settings.bypassEffects,
            fxMaxDimension,
            showGuides: true,
        };

        // Rendered section: play the cache file, keep only the audio of the timeline running.
        let source: 'live' | 'cache' = 'live';
        let late = false;
        const segment = monitor && playing && settings.useRenderCache ? segmentAt(segments, playhead) : null;
        const cached = segment ? cacheIndex.get(segment.key) : undefined;
        const keepCacheKeys = new Set<string>();
        if (segment && cached) {
            const el = cacheElementFor(segment.key, cached.url);
            keepCacheKeys.add(segment.key);
            if (el.readyState >= 2) {
                const local = Math.max(0, playhead - segment.start);
                if (Math.abs(el.currentTime - local) > 0.12) el.currentTime = local;
                if (el.paused) el.play().catch(() => { });
                compositorRef.current.draw({ ...env, skipVisual: true });
                ctx.drawImage(el, 0, 0, canvasWidth, canvasHeight);
                source = 'cache';
            }
            // Pre-roll the next rendered section so the hand-over does not stall.
            if (segment.end - playhead < 1) {
                const next = segmentAt(segments, segment.end + 1e-3);
                const nextCached = next ? cacheIndex.get(next.key) : undefined;
                if (next && nextCached) {
                    const nextEl = cacheElementFor(next.key, nextCached.url);
                    keepCacheKeys.add(next.key);
                    if (nextEl.paused && !nextEl.seeking && nextEl.currentTime > 0.02) nextEl.currentTime = 0;
                }
            }
        }
        cacheElementsRef.current.forEach((el, key) => {
            if (key !== segment?.key && !el.paused) el.pause();
        });
        if (source === 'live') {
            const report = compositorRef.current.draw(env);
            late = report.notReady > 0;
        }

        if (monitor && playing) {
            const now = performance.now();
            meterRef.current.record({ now, playhead, drawMs: now - started, late, source, renderScale: scale });
            if (now - lastMeterPublishRef.current > 250) {
                lastMeterPublishRef.current = now;
                const snapshot = meterRef.current.snapshot();
                meterStore.set(snapshot);
                setMeter(snapshot);
            }
        }
    };

    // The animation loop and timers always call the latest `draw` (it is re-created on every render).
    const drawRef = useRef(draw);
    drawRef.current = draw;

    // Redraw when an asynchronous (native OFX) effect frame arrives while paused.
    useEffect(() => {
        if (isPlaying) return;
        const handleFxFrame = () => drawRef.current();
        window.addEventListener(FX_PREVIEW_UPDATED_EVENT, handleFxFrame);
        return () => window.removeEventListener(FX_PREVIEW_UPDATED_EVENT, handleFxFrame);
    }, [isPlaying]);

    // Animation Loop (only while playing)
    useEffect(() => {
        if (!isPlaying) {
            if (requestRef.current) {
                cancelAnimationFrame(requestRef.current);
                requestRef.current = null;
            }
            return;
        }

        let isActive = true;
        const animate = () => {
            if (!isActive) return;
            drawRef.current();
            requestRef.current = requestAnimationFrame(animate);
        };
        requestRef.current = requestAnimationFrame(animate);
        return () => {
            isActive = false;
            if (requestRef.current) cancelAnimationFrame(requestRef.current);
        };
    }, [isPlaying]);

    // Draw a single frame when paused or scrubbing.
    useEffect(() => {
        if (isPlaying) return;
        drawRef.current();
    }, [isPlaying, playheadPosition, timelineClips, playbackMedia, canvasWidth, canvasHeight, frameRevision, settings.pauseResolution]);

    // While paused, redraw periodically so freshly decoded video frames become visible immediately.
    useEffect(() => {
        if (isPlaying) return;
        const id = window.setInterval(() => drawRef.current(), 120);
        return () => window.clearInterval(id);
    }, [isPlaying]);

    // Background rendering: render red/yellow sections after the editor has been idle for a while.
    useEffect(() => {
        if (!monitor) return;
        if (isPlaying) {
            if (activeRenderReason() === 'background') void cancelRenderJob();
            return;
        }
        if (!settings.backgroundRender || renderJobRunning()) return;
        const todo = segmentsToRender(segments, cacheIndex);
        if (todo.length === 0) return;
        const timer = window.setTimeout(() => {
            const snapshot = timelineSnapshotStore.get();
            if (!snapshot || renderJobRunning()) return;
            const ordered = [...todo].sort((a, b) => (a.need === b.need ? a.start - b.start : a.need === 'heavy' ? -1 : 1));
            void renderSections(snapshot, ordered, { scale: cacheScale, reason: 'background' });
        }, settings.backgroundRenderDelaySec * 1000);
        return () => window.clearTimeout(timer);
    }, [monitor, isPlaying, settings.backgroundRender, settings.backgroundRenderDelaySec, segments, cacheIndex, cacheScale, renderProgress.running]);

    useEffect(() => () => {
        cacheElementsRef.current.forEach((el) => { el.pause(); el.removeAttribute('src'); el.load(); });
        cacheElementsRef.current.clear();
    }, []);

    const totalDuration = timelineClips.length > 0 ? Math.max(...timelineClips.map(c => c.end)) : 0;
    const meterTone = !meter || meter.shownFrames === 0
        ? 'idle'
        : meter.droppedPercent <= 0.5 ? 'ok' : meter.droppedPercent <= 5 ? 'warn' : 'bad';
    const meterColor = { idle: '#64748b', ok: '#22c55e', warn: '#eab308', bad: '#ef4444' }[meterTone];

    return (
        <div className="relative w-full h-full flex flex-col gap-2">
            <div className={`bg-black ${aspectClassName} rounded-lg flex items-center justify-center w-full h-full border border-gray-700 relative overflow-hidden`} style={aspectStyle}>
                <canvas
                    ref={canvasRef}
                    width={canvasWidth}
                    height={canvasHeight}
                    className="w-full h-full object-contain"
                />
                {monitor && settings.showDroppedFrames && (
                    <button
                        type="button"
                        className="absolute top-1.5 left-1.5 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-mono text-gray-200 hover:bg-black/75"
                        title={meter && meter.shownFrames > 0
                            ? `Wiedergabe: ${meter.displayFps} von ${meter.sequenceFps} fps (${meter.realtimeFactor}×), ${meter.droppedFrames} ausgelassene Frames (${meter.droppedPercent} %), Zeichnen Ø ${meter.avgDrawMs} ms / max ${meter.maxDrawMs} ms, Quelle ${meter.source === 'cache' ? 'Render-Cache' : 'live'}, Auflösung ${Math.round(meter.renderScale * 100)} %. Klicken zum Zurücksetzen.`
                            : 'Ausgelassene Frames (Dropped Frames): erscheint beim Abspielen. Klicken zum Zurücksetzen.'}
                        onClick={() => { meterRef.current.reset(); const snap = meterRef.current.snapshot(); meterStore.set(snap); setMeter(snap); }}
                        data-automation-id="pp.program.droppedFrames"
                    >
                        <span className="inline-block h-2 w-2 rounded-full" style={{ background: meterColor }} />
                        {meter && meter.shownFrames > 0 ? (
                            <span>{isPlaying ? `${meter.displayFps} fps · ` : ''}{meter.droppedFrames} drop{meter.source === 'cache' && isPlaying ? ' · Cache' : ''}</span>
                        ) : null}
                    </button>
                )}
                {monitor && renderProgress.running && (
                    <div className="absolute bottom-1.5 left-1.5 right-1.5 flex items-center gap-2 rounded bg-black/70 px-2 py-1 text-[10px] text-gray-200" data-automation-id="pp.program.renderProgress">
                        <span className="whitespace-nowrap">{renderProgress.reason === 'background' ? 'Hintergrund-Rendering' : 'Rendern'}</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded bg-gray-700">
                            <div className="h-full bg-emerald-500" style={{ width: `${renderProgress.framesTotal ? (renderProgress.framesDone / renderProgress.framesTotal) * 100 : 0}%` }} />
                        </div>
                        <span className="whitespace-nowrap font-mono">
                            {renderProgress.framesTotal ? Math.floor((renderProgress.framesDone / renderProgress.framesTotal) * 100) : 0} % · {renderProgress.renderFps} fps ({renderProgress.realtimeFactor}×){renderProgress.etaSeconds !== null ? ` · noch ${renderProgress.etaSeconds} s` : ''}
                        </span>
                        <button type="button" className="rounded px-1 text-gray-300 hover:bg-white/10" onClick={() => void cancelRenderJob()} title="Rendern abbrechen">✕</button>
                    </div>
                )}
            </div>
            {showControls && (
                <div className="flex items-center justify-between bg-gray-800/50 p-2 rounded-lg border border-gray-700">
                    <div className="flex items-center gap-4">
                        <button
                            onClick={onTogglePlayback}
                            className="w-8 h-8 bg-indigo-600 hover:bg-indigo-500 rounded-full flex items-center justify-center transition-transform transform active:scale-95"
                        >
                            {isPlaying ? (
                                <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M10 9v6m4-6v6m7-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                            ) : (
                                <PlayIcon className="w-4 h-4 text-white" />
                            )}
                        </button>
                        <div className="text-white font-mono text-sm">
                            <span className="text-indigo-300">{formatTime(playheadPosition)}</span>
                            <span className="text-gray-500 mx-1">/</span>
                            <span className="text-gray-400">{formatTime(totalDuration)}</span>
                        </div>
                    </div>
                    <div className="text-xs text-gray-500">
                        {timelineClips.length} Clips • Canvas Renderer
                    </div>
                </div>
            )}
        </div>
    );
});

export default PreviewPlayer;
