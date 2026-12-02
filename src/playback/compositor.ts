/**
 * Program-monitor compositor: draws the timeline at one point in time onto a 2D canvas.
 *
 * Extracted from PreviewPlayer so the live monitor and the render cache (offline, frame-exact
 * rendering of timeline sections) use the same code and the cache looks exactly like the
 * live preview. Each instance owns its scratch canvases; callers own the media elements.
 *
 * Coordinates are logical (env.width x env.height); callers may scale the context to draw at
 * a lower backing resolution (playback resolution 1/2, 1/4, 1/8).
 */
import { ClipEffectLayer, MediaItem, TimelineClip, TimelineTrack, EffectType, Keyframe, TransitionType } from '../types';
import { buildFilterString, getBloomStrength, getGrainStrength, getHalationStrength, getVignetteStrength, normalizeFilters } from '../utils/colorGrading';
import { applyCubeLutToImageData } from '../utils/lut';
import { buildStyleFilterForEffect, getClipEffectLayers, hasOverlayRenderer, mergeFilterChunk } from '../utils/effects';
import { applyFxStack } from '../fx/preview';
import { interpolateKeyframes } from '../fx/keyframes';
import { clipLocalSourceTime, clipSourceTimeAt, clipSpeedAt, hasSpeedRamp } from './speedRamp';

export type MediaElement = HTMLVideoElement | HTMLImageElement | HTMLAudioElement;

export type CompositeEnv = {
    ctx: CanvasRenderingContext2D;
    /** Logical frame size (sequence size); the context may be scaled. */
    width: number;
    height: number;
    playhead: number;
    clips: TimelineClip[];
    tracks: Map<string, TimelineTrack>;
    trackIndex: Map<string, number>;
    media: Map<string, MediaItem>;
    elements: Map<string, MediaElement>;
    isPlaying: boolean;
    /** live = monitor (plays media, pre-rolls cuts); offline = frame-exact render, no audio. */
    mode: 'live' | 'offline';
    /** Skip colour filters, LUTs, FX stacks, grain/glow and overlay effects (playback speed). */
    bypassEffects: boolean;
    fxMaxDimension?: number;
    showGuides: boolean;
    /** Only keep audio in sync (the picture comes from the render cache). */
    skipVisual?: boolean;
};

export type CompositeReport = {
    /** Visual clips under the playhead. */
    activeVisualCount: number;
    /** Active video layers without a decoded frame (counts as a late frame). */
    notReady: number;
    /** Video elements still seeking or not at the requested time (offline rendering waits for them). */
    pending: HTMLVideoElement[];
};

const PREROLL_SECONDS = 1.0;

// Interpolation (incl. 'hold') lives in src/fx/keyframes.ts, shared with FX param keyframes.
const getKeyframeValue = (
    keyframes: Keyframe[] | undefined,
    property: Keyframe['property'],
    currentTime: number,
    defaultValue: number,
    targetEffectId?: string,
) => {
    if (!keyframes || keyframes.length === 0) return defaultValue;
    const props = keyframes.filter((k) =>
        k.property === property &&
        (property !== 'effectIntensity' || !targetEffectId || k.targetEffectId === targetEffectId));
    return interpolateKeyframes(props, currentTime, defaultValue);
};

type ActiveClipEffect = ClipEffectLayer & { resolvedIntensity: number };

const appendStyleEffectFilters = (base: string, effects: ActiveClipEffect[]) => {
    let next = base;
    effects.forEach((entry) => {
        const chunk = buildStyleFilterForEffect(entry.effect, entry.resolvedIntensity);
        next = mergeFilterChunk(next, chunk);
    });
    return next;
};

const fillRoundedRect = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
) => {
    const safeRadius = Math.max(0, Math.min(radius, width / 2, height / 2));
    ctx.beginPath();
    ctx.moveTo(x + safeRadius, y);
    ctx.lineTo(x + width - safeRadius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + safeRadius);
    ctx.lineTo(x + width, y + height - safeRadius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - safeRadius, y + height);
    ctx.lineTo(x + safeRadius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - safeRadius);
    ctx.lineTo(x, y + safeRadius);
    ctx.quadraticCurveTo(x, y, x + safeRadius, y);
    ctx.closePath();
    ctx.fill();
};

const sampleCanvasLuminance = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
) => {
    // The monitor may draw at a reduced backing resolution (ctx scaled); sample in device pixels.
    const scale = ctx.getTransform().a || 1;
    const sx = Math.max(0, Math.floor(x * scale));
    const sy = Math.max(0, Math.floor(y * scale));
    const sw = Math.max(1, Math.min(ctx.canvas.width - sx, Math.ceil(width * scale)));
    const sh = Math.max(1, Math.min(ctx.canvas.height - sy, Math.ceil(height * scale)));
    if (sw <= 0 || sh <= 0) return null;

    try {
        const imageData = ctx.getImageData(sx, sy, sw, sh);
        let total = 0;
        let pixels = 0;
        for (let index = 0; index < imageData.data.length; index += 4) {
            const alpha = imageData.data[index + 3] / 255;
            if (alpha <= 0.01) continue;
            const r = imageData.data[index] / 255;
            const g = imageData.data[index + 1] / 255;
            const b = imageData.data[index + 2] / 255;
            total += (0.2126 * r + 0.7152 * g + 0.0722 * b) * alpha;
            pixels += 1;
        }
        return pixels > 0 ? total / pixels : null;
    } catch {
        return null;
    }
};

const drawTitleSafeGuides = (ctx: CanvasRenderingContext2D, width: number, height: number) => {
    const outer = { x: width * 0.08, y: height * 0.08, w: width * 0.84, h: height * 0.84 };
    const inner = { x: width * 0.14, y: height * 0.14, w: width * 0.72, h: height * 0.72 };
    const anchorPoints = [
        { x: outer.x, y: outer.y + outer.h, label: 'L' },
        { x: outer.x + outer.w / 2, y: outer.y + outer.h, label: 'C' },
        { x: outer.x + outer.w, y: outer.y + outer.h, label: 'R' },
        { x: outer.x + outer.w / 2, y: outer.y, label: 'T' },
    ];

    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(110, 231, 183, 0.52)';
    ctx.strokeRect(outer.x, outer.y, outer.w, outer.h);
    ctx.strokeStyle = 'rgba(129, 140, 248, 0.28)';
    ctx.strokeRect(inner.x, inner.y, inner.w, inner.h);
    ctx.setLineDash([]);
    ctx.font = '11px Arial';
    ctx.fillStyle = 'rgba(16, 185, 129, 0.92)';
    ctx.fillText('Title Safe', outer.x + 8, outer.y + 14);
    ctx.fillStyle = 'rgba(226, 232, 240, 0.92)';
    anchorPoints.forEach((point) => {
        ctx.beginPath();
        ctx.arc(point.x, point.y, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillText(point.label, point.x + 6, point.y - 6);
    });
    ctx.restore();
};

const pseudoNoise = (seed: number) => {
    const x = Math.sin(seed * 127.1 + 19.19) * 43758.5453123;
    return x - Math.floor(x);
};

const drawFireOverlay = (ctx: CanvasRenderingContext2D, width: number, height: number, time: number, intensity = 1) => {
    const gain = Math.max(0, Math.min(1, intensity));
    if (gain <= 0) return;
    const top = -height / 2;
    const left = -width / 2;
    const flameHeight = Math.max(24, height * 0.34);
    const flicker = 0.18 + (Math.sin(time * 14) * 0.08);

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const gradient = ctx.createLinearGradient(0, top + height, 0, top + height - flameHeight);
    gradient.addColorStop(0, `rgba(255, 82, 8, ${(0.42 + flicker) * gain})`);
    gradient.addColorStop(0.45, `rgba(255, 168, 38, ${(0.24 + flicker * 0.6) * gain})`);
    gradient.addColorStop(1, 'rgba(255, 220, 120, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(left, top + height - flameHeight, width, flameHeight);

    for (let i = 0; i < 10; i++) {
        const seed = time * 3 + i * 0.73;
        const px = left + width * pseudoNoise(seed);
        const py = top + height - flameHeight * (0.4 + pseudoNoise(seed + 2.1) * 0.6);
        const radius = 14 + pseudoNoise(seed + 4.2) * 34;
        const pulse = 0.18 + 0.22 * pseudoNoise(seed + 6.3);
        const ember = ctx.createRadialGradient(px, py, 0, px, py, radius);
        ember.addColorStop(0, `rgba(255, 229, 138, ${pulse * gain})`);
        ember.addColorStop(1, 'rgba(255, 120, 30, 0)');
        ctx.fillStyle = ember;
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
};

const drawLightningOverlay = (ctx: CanvasRenderingContext2D, width: number, height: number, time: number, intensityGain = 1) => {
    const gain = Math.max(0, Math.min(1, intensityGain));
    if (gain <= 0) return;
    const pulse = Math.max(0, Math.sin(time * 11.5) * 0.5 + 0.5);
    if (pulse < 0.72) return;
    const intensity = Math.min(1, (pulse - 0.72) / 0.28) * gain;
    const top = -height / 2;
    const left = -width / 2;

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.strokeStyle = `rgba(214, 235, 255, ${0.8 * intensity})`;
    ctx.lineWidth = 2.2 + intensity * 1.8;
    ctx.shadowBlur = 16;
    ctx.shadowColor = 'rgba(180, 210, 255, 0.95)';

    const bolts = 2 + Math.round(intensity);
    for (let bolt = 0; bolt < bolts; bolt++) {
        const startX = left + width * (0.2 + pseudoNoise(time * 12 + bolt * 4.1) * 0.6);
        const startY = top;
        const segments = 6;
        let prevX = startX;
        let prevY = startY;
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        for (let s = 1; s <= segments; s++) {
            const jitter = (pseudoNoise(time * 24 + bolt * 9 + s) - 0.5) * 54;
            const nextX = startX + jitter;
            const nextY = top + (height / segments) * s;
            ctx.lineTo(nextX, nextY);
            prevX = nextX;
            prevY = nextY;
        }
        ctx.stroke();
    }

    ctx.fillStyle = `rgba(220, 238, 255, ${0.22 * intensity})`;
    ctx.fillRect(left, top, width, height);
    ctx.restore();
};

const drawExplosionOverlay = (ctx: CanvasRenderingContext2D, width: number, height: number, time: number, intensityGain = 1) => {
    const gain = Math.max(0, Math.min(1, intensityGain));
    if (gain <= 0) return;
    const burst = Math.max(0, Math.sin(time * 6.2) * 0.5 + 0.5);
    if (burst < 0.62) return;
    const intensity = Math.min(1, (burst - 0.62) / 0.38) * gain;
    const top = -height / 2;
    const left = -width / 2;
    const cx = left + width * (0.45 + pseudoNoise(time * 3.1) * 0.1);
    const cy = top + height * (0.5 + pseudoNoise(time * 4.2) * 0.08);
    const radius = Math.max(width, height) * (0.14 + intensity * 0.26);

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const ring = ctx.createRadialGradient(cx, cy, radius * 0.12, cx, cy, radius);
    ring.addColorStop(0, `rgba(255, 250, 214, ${0.62 * intensity})`);
    ring.addColorStop(0.4, `rgba(255, 177, 90, ${0.38 * intensity})`);
    ring.addColorStop(1, 'rgba(255, 80, 16, 0)');
    ctx.fillStyle = ring;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < 14; i++) {
        const angle = (Math.PI * 2 * i) / 14 + pseudoNoise(time * 12 + i) * 0.4;
        const dist = radius * (0.3 + pseudoNoise(time * 7 + i * 0.9));
        const px = cx + Math.cos(angle) * dist;
        const py = cy + Math.sin(angle) * dist;
        const pr = 6 + pseudoNoise(time * 10 + i * 1.3) * 14;
        const particle = ctx.createRadialGradient(px, py, 0, px, py, pr);
        particle.addColorStop(0, `rgba(255, 238, 156, ${0.45 * intensity})`);
        particle.addColorStop(1, 'rgba(255, 100, 20, 0)');
        ctx.fillStyle = particle;
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
};

const drawGlitchOverlay = (ctx: CanvasRenderingContext2D, width: number, height: number, time: number, intensity = 1) => {
    const gain = Math.max(0, Math.min(1, intensity));
    if (gain <= 0) return;
    const top = -height / 2;
    const left = -width / 2;
    const jitter = Math.sin(time * 70) * 8 * gain;

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = `rgba(80, 255, 236, ${0.06 * gain})`;
    for (let i = 0; i < 5; i++) {
        const y = top + height * pseudoNoise(time * 13 + i * 1.7);
        const h = 2 + Math.floor(pseudoNoise(time * 19 + i * 2.3) * 8);
        ctx.fillRect(left + jitter * (i % 2 === 0 ? 1 : -1), y, width, h);
    }
    ctx.fillStyle = `rgba(255, 50, 102, ${0.05 * gain})`;
    for (let i = 0; i < 4; i++) {
        const y = top + height * pseudoNoise(time * 17 + i * 2.1);
        const h = 2 + Math.floor(pseudoNoise(time * 23 + i * 3.1) * 7);
        ctx.fillRect(left - jitter * 0.8, y, width, h);
    }
    ctx.restore();
};

export function createCompositor() {
    const grainCanvasRef: { current: HTMLCanvasElement | null } = { current: null };
    const lutCanvasRef: { current: HTMLCanvasElement | null } = { current: null };

    const getGrainPattern = (ctx: CanvasRenderingContext2D) => {
        let grainCanvas = grainCanvasRef.current;
        if (!grainCanvas) {
            grainCanvas = document.createElement('canvas');
            grainCanvas.width = 96;
            grainCanvas.height = 96;
            grainCanvasRef.current = grainCanvas;
        }
        const grainCtx = grainCanvas.getContext('2d');
        if (!grainCtx) return null;
        const imageData = grainCtx.createImageData(grainCanvas.width, grainCanvas.height);
        const data = imageData.data;
        for (let i = 0; i < data.length; i += 4) {
            const value = Math.floor(Math.random() * 255);
            data[i] = value;
            data[i + 1] = value;
            data[i + 2] = value;
            data[i + 3] = 255;
        }
        grainCtx.putImageData(imageData, 0, 0);
        return ctx.createPattern(grainCanvas, 'repeat');
    };

    const drawGrain = (ctx: CanvasRenderingContext2D, width: number, height: number, strength: number) => {
        if (strength <= 0) return;
        const pattern = getGrainPattern(ctx);
        if (!pattern) return;
        ctx.save();
        ctx.globalCompositeOperation = 'soft-light';
        const baseAlpha = ctx.globalAlpha;
        ctx.globalAlpha = baseAlpha * Math.min(0.6, (strength / 100) * 0.35);
        ctx.filter = 'none';
        ctx.fillStyle = pattern;
        ctx.fillRect(-width / 2, -height / 2, width, height);
        ctx.restore();
    };

    const getScratchCanvas = (width: number, height: number) => {
        let canvas = lutCanvasRef.current;
        if (!canvas) {
            canvas = document.createElement('canvas');
            lutCanvasRef.current = canvas;
        }
        const nextWidth = Math.max(1, Math.round(width));
        const nextHeight = Math.max(1, Math.round(height));
        if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
            canvas.width = nextWidth;
            canvas.height = nextHeight;
        }
        return canvas;
    };

    const mergeFilter = (base: string, extra: string) => (base ? `${base} ${extra}` : extra);

    const drawGlowOverlay = (
        ctx: CanvasRenderingContext2D,
        source: CanvasImageSource,
        width: number,
        height: number,
        baseFilter: string,
        strength: number,
        options: { blur: number; opacity: number; tint: boolean },
    ) => {
        if (strength <= 0) return;
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.globalAlpha = options.opacity;
        const blurFilter = `blur(${options.blur}px)`;
        const tintFilter = options.tint ? `${blurFilter} saturate(140%) hue-rotate(-8deg)` : blurFilter;
        ctx.filter = mergeFilter(baseFilter, tintFilter);
        ctx.drawImage(source, -width / 2, -height / 2, width, height);
        ctx.restore();
    };

    const drawVignette = (ctx: CanvasRenderingContext2D, width: number, height: number, strength: number) => {
        if (strength <= 0) return;
        const intensity = Math.min(1, Math.max(0, strength / 100));
        const maxRadius = Math.max(width, height) / 2;
        const innerRadius = maxRadius * (0.55 - intensity * 0.2);
        const outerRadius = maxRadius * 0.95;
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.filter = 'none';
        const gradient = ctx.createRadialGradient(0, 0, innerRadius, 0, 0, outerRadius);
        gradient.addColorStop(0, 'rgba(0, 0, 0, 0)');
        gradient.addColorStop(1, `rgba(0, 0, 0, ${Math.min(0.7, intensity * 0.75)})`);
        ctx.fillStyle = gradient;
        ctx.fillRect(-width / 2, -height / 2, width, height);
        ctx.restore();
    };

    const draw = (env: CompositeEnv): CompositeReport => {
        const { ctx, playhead, isPlaying } = env;
        const W = env.width;
        const H = env.height;
        const bypass = env.bypassEffects;
        const offline = env.mode === 'offline';
        const report: CompositeReport = { activeVisualCount: 0, notReady: 0, pending: [] };
        const fx = (source: HTMLVideoElement | HTMLImageElement, stack: TimelineClip['fxStack'], time: number, options: { keyframeTime: number; maxDimension?: number }): CanvasImageSource =>
            (bypass ? source : applyFxStack(source, stack, time, options));

        // Clear canvas
        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, W, H);

        // Filter clips active at current playhead
        const trackMap = env.tracks;
        const trackIndexMap = env.trackIndex;
        const tracksSnapshot = Array.from(trackMap.values());
        const hasSoloVideo = tracksSnapshot.some((track) => track.type === 'video' && track.isSolo);
        const hasSoloAudio = tracksSnapshot.some((track) => track.type === 'audio' && track.isSolo);
        const isTrackActiveForMedia = (track: TimelineTrack | undefined, mediaType: MediaItem['type']) => {
            if (!track || track.isMuted) return false;
            if (mediaType === 'audio') {
                return hasSoloAudio ? Boolean(track.isSolo) : true;
            }
            return hasSoloVideo ? Boolean(track.isSolo) : true;
        };
        const activeClips: TimelineClip[] = [];
        for (const clip of env.clips) {
            const track = trackMap.get(clip.trackId);
            const media = env.media.get(clip.mediaId);
            if (!media || !isTrackActiveForMedia(track, media.type)) continue;
            if (clip.disabled === true) continue; // disabled clip (D): the track below shows through
            if (playhead >= clip.start && playhead < clip.end) {
                activeClips.push(clip);
            }
        }
        activeClips.sort((a, b) => {
            const trackIndexA = trackIndexMap.get(a.trackId) ?? 0;
            const trackIndexB = trackIndexMap.get(b.trackId) ?? 0;
            if (trackIndexA !== trackIndexB) return trackIndexA - trackIndexB;
            if (a.start !== b.start) return a.start - b.start;
            return a.id.localeCompare(b.id);
        });
        const hasActiveTextOverlay = activeClips.some((clip) => Boolean(clip.textConfig));

        const visualTrackClips = new Map<string, TimelineClip[]>();
        env.clips.forEach((clip) => {
            const track = trackMap.get(clip.trackId);
            const media = env.media.get(clip.mediaId);
            if (!isTrackActiveForMedia(track, media?.type || 'image')) return;
            if (!media || (media.type !== 'image' && media.type !== 'video')) return;
            const list = visualTrackClips.get(clip.trackId) || [];
            list.push(clip);
            visualTrackClips.set(clip.trackId, list);
        });
        visualTrackClips.forEach((list) => list.sort((a, b) => a.start - b.start));

        activeClips.forEach(clip => {
            const media = env.media.get(clip.mediaId);
            const element = env.elements.get(clip.mediaId);

            if (!media || !element) return;

            const ramped = hasSpeedRamp(clip);
            const speed = ramped ? clipSpeedAt(clip, playhead) : Math.max(0.05, clip.speed || 1);
            const sourceIn = clip.sourceIn ?? 0;
            const sourceOut = clip.sourceOut ?? (sourceIn + clip.duration);
            const clipTime = clipSourceTimeAt(clip, playhead);
            const keyframeTime = Math.max(0, clipLocalSourceTime(clip, Math.max(clip.start, playhead)));
            const sourceRange = Math.max(0.001, sourceOut - sourceIn);
            const progress = (clipTime - sourceIn) / sourceRange;

            // Calculate Volume with Keyframes
            let volume = clip.volume !== undefined ? clip.volume : 1;
            if (clip.keyframes) {
                volume = getKeyframeValue(clip.keyframes, 'volume', keyframeTime, volume);
            }

            if (offline && media.type === 'audio') return;
            if (env.skipVisual && media.type === 'video' && volume <= 0.001) {
                // Cached segment: a silent video layer needs neither decoding nor drawing.
                const silentEl = element as HTMLMediaElement;
                if (!silentEl.paused) silentEl.pause();
                return;
            }

            // Audio Handling
            if (media.type === 'audio' || media.type === 'video') {
                const mediaEl = element as HTMLMediaElement;
                // Ramped clips: audio is either muted or follows the ramp with pitch preserved.
                const rampMuted = ramped && clip.speedRamp?.audio !== 'pitch';
                if (!offline) mediaEl.volume = rampMuted ? 0 : Math.max(0, Math.min(1, volume));
                if (!offline) {
                    // Live playback runs at the clip's (instantaneous) speed so the picture
                    // follows constant speed and ramps without re-seeking every frame.
                    const rate = Math.min(16, Math.max(0.0625, speed));
                    if (Math.abs(mediaEl.playbackRate - rate) > 0.005) mediaEl.playbackRate = rate;
                    if ('preservesPitch' in mediaEl) (mediaEl as HTMLMediaElement & { preservesPitch: boolean }).preservesPitch = true;
                }

                // Sync Check
                const drift = Math.abs(mediaEl.currentTime - clipTime);
                if ((isPlaying && drift > 0.3) || (!isPlaying && drift > 0.02)) {
                    mediaEl.currentTime = clipTime;
                }

                if (isPlaying && mediaEl.paused) {
                    mediaEl.play().catch(() => { });
                } else if (!isPlaying && !mediaEl.paused) {
                    mediaEl.pause();
                }
            }

            if (media.type === 'audio') return; // Don't draw audio
            if (env.skipVisual) return; // drawn from the render cache
            report.activeVisualCount += 1;

            // Visual Rendering
            ctx.save();

            // 0. Apply Blending Mode
            if (clip.blendMode && clip.blendMode !== 'normal') {
                ctx.globalCompositeOperation = clip.blendMode;
            }

            // 1. Base Transform
            const transform = clip.transform || { scale: 1, opacity: 1, position: { x: 50, y: 50 } };

            // 2. Keyframe Interpolation
            let kfScale = getKeyframeValue(clip.keyframes, 'scale', keyframeTime, transform.scale);
            let kfX = getKeyframeValue(clip.keyframes, 'x', keyframeTime, transform.position.x);
            let kfY = getKeyframeValue(clip.keyframes, 'y', keyframeTime, transform.position.y);
            let kfOpacity = getKeyframeValue(clip.keyframes, 'opacity', keyframeTime, transform.opacity);
            const kfRotation = getKeyframeValue(clip.keyframes, 'rotation', keyframeTime, transform.rotation ?? 0);

            // 3. Ken Burns (Additive if enabled, overrides keyframes for simplicity in this demo, or combines)
            // Let's prioritize Ken Burns if enabled, else Keyframes, else Static
            if (clip.kenBurns && clip.kenBurns.enabled) {
                const p = progress; // Linear interpolation for Ken Burns
                const start = clip.kenBurns.start;
                const end = clip.kenBurns.end;
                kfScale = start.scale + (end.scale - start.scale) * p;
                kfX = start.x + (end.x - start.x) * p;
                kfY = start.y + (end.y - start.y) * p;
            }

            let transitionProgress = 0;
            let transitionActive = false;
            let outgoingAlpha = 1;
            let outgoingXOffset = 0;
            let outgoingScaleOffset = 0;
            let whiteOverlayAlpha = 0;
            let burnOverlayAlpha = 0;
            let nextTransitionClip: TimelineClip | null = null;
            const transitionType = clip.transitionOut?.type;
            const transitionDuration = Math.max(0, clip.transitionOut?.duration || 0);
            if (transitionType && transitionDuration > 0) {
                const transitionStart = clip.end - transitionDuration;
                if (playhead >= transitionStart && playhead <= clip.end) {
                    transitionActive = true;
                    transitionProgress = Math.min(1, Math.max(0, (playhead - transitionStart) / transitionDuration));
                    const sameTrackClips = visualTrackClips.get(clip.trackId) || [];
                    const currentIndex = sameTrackClips.findIndex((entry) => entry.id === clip.id);
                    if (currentIndex >= 0) {
                        for (let i = currentIndex + 1; i < sameTrackClips.length; i++) {
                            const candidate = sameTrackClips[i];
                            if (candidate.start >= clip.end - 0.001) {
                                nextTransitionClip = candidate;
                                break;
                            }
                        }
                    }
                    switch (transitionType) {
                        case TransitionType.CROSS_FADE:
                        case TransitionType.FADE_TO_BLACK:
                        case TransitionType.FADE_TO_WHITE:
                            outgoingAlpha = 1 - transitionProgress;
                            break;
                        case TransitionType.DIP_TO_WHITE:
                            outgoingAlpha = transitionProgress < 0.5 ? (1 - transitionProgress * 2) : 0;
                            whiteOverlayAlpha = Math.max(0, 1 - Math.abs(transitionProgress * 2 - 1)) * 0.8;
                            break;
                        case TransitionType.ZOOM_IN:
                            outgoingScaleOffset = transitionProgress * 0.12;
                            outgoingAlpha = 1;
                            break;
                        case TransitionType.SWIPE_LEFT:
                            outgoingXOffset = -transitionProgress * W;
                            outgoingAlpha = 1;
                            break;
                        case TransitionType.GLITCH_CUT:
                            outgoingAlpha = 1 - transitionProgress;
                            outgoingXOffset = Math.sin(playhead * 120) * 34 * (1 - transitionProgress);
                            whiteOverlayAlpha = Math.max(whiteOverlayAlpha, Math.max(0, 0.28 - Math.abs(transitionProgress - 0.5) * 0.7));
                            break;
                        case TransitionType.WHIP_PAN:
                            outgoingAlpha = 1;
                            outgoingXOffset = -transitionProgress * W * 1.25;
                            break;
                        case TransitionType.LIGHTNING_FLASH:
                            outgoingAlpha = transitionProgress < 0.58 ? 1 - transitionProgress * 1.3 : 0;
                            whiteOverlayAlpha = Math.max(whiteOverlayAlpha, Math.sin(transitionProgress * Math.PI) * 0.95);
                            break;
                        case TransitionType.FILM_BURN:
                            outgoingAlpha = 1 - transitionProgress * 0.92;
                            burnOverlayAlpha = Math.max(burnOverlayAlpha, Math.sin(transitionProgress * Math.PI) * 0.85);
                            break;
                        default:
                            break;
                    }
                    if (transitionType === TransitionType.FADE_TO_WHITE) {
                        whiteOverlayAlpha = transitionProgress * 0.7;
                    }
                }
            }

            // Apply Context Transformations
            ctx.globalAlpha = Math.max(0, Math.min(1, kfOpacity * outgoingAlpha));

            const filters = normalizeFilters(clip.filters);
            const activeEffects: ActiveClipEffect[] = (bypass ? [] : getClipEffectLayers(clip))
                .filter((entry) => entry.enabled !== false)
                .map((entry) => {
                    const baseIntensity = Math.max(0, Math.min(100, entry.intensity ?? 100));
                    const keyframedIntensity = getKeyframeValue(
                        clip.keyframes,
                        'effectIntensity',
                        keyframeTime,
                        baseIntensity,
                        entry.id,
                    );
                    return {
                        ...entry,
                        resolvedIntensity: Math.max(0, Math.min(100, keyframedIntensity)) / 100,
                    };
                })
                .filter((entry) => entry.resolvedIntensity > 0.001);

            const filterString = bypass ? '' : appendStyleEffectFilters(buildFilterString(filters), activeEffects);

            const grainStrength = bypass ? 0 : getGrainStrength(filters);
            const halationStrength = bypass ? 0 : getHalationStrength(filters);
            const bloomStrength = bypass ? 0 : getBloomStrength(filters);
            const vignetteStrength = bypass ? 0 : getVignetteStrength(filters);
            const hasCustomLut = !bypass && filters.lut === 'custom' && filters.customLut && filters.lutIntensity > 0;

            // Calculate positioning
            const centerX = (W * kfX) / 100 + outgoingXOffset;
            const centerY = (H * kfY) / 100;

            ctx.translate(centerX, centerY);
            // Rotation (degrees, clockwise) around the clip centre.
            if (kfRotation) ctx.rotate((kfRotation * Math.PI) / 180);
            ctx.scale(kfScale + outgoingScaleOffset, kfScale + outgoingScaleOffset);

            let drawW = 0;
            let drawH = 0;

            const drawWithCustomLut = (source: CanvasImageSource) => {
                const scratch = getScratchCanvas(drawW, drawH);
                const scratchCtx = scratch.getContext('2d');
                if (!scratchCtx) return;
                scratchCtx.clearRect(0, 0, scratch.width, scratch.height);
                scratchCtx.filter = filterString.trim() || 'none';
                scratchCtx.drawImage(source, 0, 0, scratch.width, scratch.height);
                try {
                    const imageData = scratchCtx.getImageData(0, 0, scratch.width, scratch.height);
                    applyCubeLutToImageData(imageData, filters.customLut!, filters.lutIntensity / 100);
                    scratchCtx.putImageData(imageData, 0, 0);
                } catch (error) {
                    console.warn('Custom LUT skipped (tainted canvas)', error);
                }
                ctx.filter = 'none';
                ctx.drawImage(scratch, -drawW / 2, -drawH / 2, drawW, drawH);
                const glowBaseFilter = '';
                const halationIntensity = Math.min(1, Math.max(0, halationStrength / 100));
                const bloomIntensity = Math.min(1, Math.max(0, bloomStrength / 100));
                drawGlowOverlay(ctx, scratch, drawW, drawH, glowBaseFilter, halationStrength, {
                    blur: 8 + halationIntensity * 18,
                    opacity: Math.min(0.45, halationIntensity * 0.4),
                    tint: true,
                });
                drawGlowOverlay(ctx, scratch, drawW, drawH, glowBaseFilter, bloomStrength, {
                    blur: 6 + bloomIntensity * 20,
                    opacity: Math.min(0.45, bloomIntensity * 0.5),
                    tint: false,
                });
            };

            const drawBase = (source: CanvasImageSource) => {
                ctx.filter = filterString.trim() || 'none';
                ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
                const halationIntensity = Math.min(1, Math.max(0, halationStrength / 100));
                const bloomIntensity = Math.min(1, Math.max(0, bloomStrength / 100));
                drawGlowOverlay(ctx, source, drawW, drawH, filterString.trim(), halationStrength, {
                    blur: 8 + halationIntensity * 18,
                    opacity: Math.min(0.45, halationIntensity * 0.4),
                    tint: true,
                });
                drawGlowOverlay(ctx, source, drawW, drawH, filterString.trim(), bloomStrength, {
                    blur: 6 + bloomIntensity * 20,
                    opacity: Math.min(0.45, bloomIntensity * 0.5),
                    tint: false,
                });
            };

            // Draw Video or Image
            if (media.type === 'video') {
                const videoEl = element as HTMLVideoElement;
                if (videoEl.readyState < 2) {
                    // Keep seeking while paused so the current frame appears once decoded.
                    if (!isPlaying && Number.isFinite(clipTime) && Math.abs(videoEl.currentTime - clipTime) > 0.04) {
                        try { videoEl.currentTime = clipTime; } catch {
                            // Ignore seek errors for not-yet-ready media.
                        }
                    }
                }
                if (videoEl.seeking || videoEl.readyState < 2 || (offline && Math.abs(videoEl.currentTime - clipTime) > 0.021)) {
                    report.pending.push(videoEl);
                }
                if (videoEl.readyState < 2) report.notReady += 1;
                if (videoEl.readyState >= 2) {
                    drawW = W;
                    drawH = drawW / (videoEl.videoWidth / videoEl.videoHeight);
                    const fxVideo = fx(videoEl, clip.fxStack, clipTime, { keyframeTime, maxDimension: env.fxMaxDimension });
                    if (hasCustomLut) {
                        drawWithCustomLut(fxVideo);
                    } else {
                        drawBase(fxVideo);
                    }
                }
            } else if (media.type === 'image') {
                const imgEl = element as HTMLImageElement;
                if (imgEl.complete) {
                    const ratio = imgEl.width / imgEl.height;
                    const canvasRatio = W / H;

                    if (ratio > canvasRatio) {
                        drawW = W;
                        drawH = W / ratio;
                    } else {
                        drawH = H;
                        drawW = H * ratio;
                    }
                    const fxImage = fx(imgEl, clip.fxStack, keyframeTime, { keyframeTime, maxDimension: env.fxMaxDimension });
                    if (hasCustomLut) {
                        drawWithCustomLut(fxImage);
                    } else {
                        drawBase(fxImage);
                    }
                }
            }

            if (drawW && drawH && grainStrength > 0) {
                drawGrain(ctx, drawW, drawH, grainStrength);
            }
            if (drawW && drawH && vignetteStrength > 0) {
                drawVignette(ctx, drawW, drawH, vignetteStrength);
            }

            if (drawW && drawH) {
                activeEffects.forEach((entry) => {
                    if (!hasOverlayRenderer(entry.effect)) return;
                    switch (entry.effect) {
                        case EffectType.FIRE_OVERLAY:
                            drawFireOverlay(ctx, drawW, drawH, playhead, entry.resolvedIntensity);
                            break;
                        case EffectType.LIGHTNING_OVERLAY:
                            drawLightningOverlay(ctx, drawW, drawH, playhead, entry.resolvedIntensity);
                            break;
                        case EffectType.EXPLOSION_OVERLAY:
                            drawExplosionOverlay(ctx, drawW, drawH, playhead, entry.resolvedIntensity);
                            break;
                        case EffectType.GLITCH_OVERLAY:
                            drawGlitchOverlay(ctx, drawW, drawH, playhead, entry.resolvedIntensity);
                            break;
                        case EffectType.COMIC:
                            ctx.save();
                            ctx.globalCompositeOperation = 'overlay';
                            ctx.globalAlpha = 0.12 * entry.resolvedIntensity;
                            ctx.fillStyle = 'rgba(10, 10, 10, 0.8)';
                            for (let y = -drawH / 2; y <= drawH / 2; y += 4) {
                                ctx.fillRect(-drawW / 2, y, drawW, 1);
                            }
                            ctx.restore();
                            break;
                        default:
                            break;
                    }
                });
            }

            // Text Overlay
            if (clip.textConfig) {
                ctx.filter = 'none';
                ctx.globalCompositeOperation = 'source-over';
                ctx.restore();
                ctx.save();

                const { content, font, size, color, position, background, autoContrast } = clip.textConfig;
                const lines = content.split('\n').map((line) => line.trim()).filter(Boolean);
                if (lines.length > 0) {
                    const textTransform = clip.transform || { scale: 1, opacity: 1, position: { x: 50, y: 50 } };
                    const textScale = Math.max(0.1, getKeyframeValue(clip.keyframes, 'scale', keyframeTime, textTransform.scale));
                    const textX = getKeyframeValue(clip.keyframes, 'x', keyframeTime, textTransform.position.x);
                    const textY = getKeyframeValue(clip.keyframes, 'y', keyframeTime, textTransform.position.y);
                    const textOpacity = Math.max(0, Math.min(1, getKeyframeValue(clip.keyframes, 'opacity', keyframeTime, textTransform.opacity)));
                    const textBlur = Math.max(0, getKeyframeValue(clip.keyframes, 'textBlur', keyframeTime, 0));
                    const lineHeight = size * 1.12;
                    const totalHeight = Math.max(lineHeight, lines.length * lineHeight);
                    ctx.font = `${size}px ${font}`;
                    const maxLineWidth = lines.reduce((max, line) => Math.max(max, ctx.measureText(line).width), size * 0.7);
                    let baseBlockX = (W - maxLineWidth) / 2;
                    let baseBlockY = (H - totalHeight) / 2;

                    if (position.includes('left')) baseBlockX = W * 0.08;
                    if (position.includes('right')) baseBlockX = W * 0.92 - maxLineWidth;
                    if (position.includes('top')) baseBlockY = H * 0.08;
                    if (position.includes('bottom')) baseBlockY = H * 0.9 - totalHeight;

                    const samplePaddingX = (background?.paddingX ?? 16) + 8;
                    const samplePaddingY = (background?.paddingY ?? 10) + 6;
                    const sampleWidth = maxLineWidth + samplePaddingX * 2;
                    const sampleHeight = totalHeight + samplePaddingY * 2;
                    const sampledLuminance = autoContrast ? sampleCanvasLuminance(
                        ctx,
                        baseBlockX - samplePaddingX,
                        baseBlockY - samplePaddingY,
                        sampleWidth,
                        sampleHeight,
                    ) : null;

                    const resolvedBackground = background ? { ...background } : undefined;
                    let resolvedTextColor = color;
                    let resolvedStroke = 'rgba(2, 6, 23, 0.92)';

                    if (sampledLuminance !== null) {
                        if (sampledLuminance > 0.58) {
                            resolvedTextColor = '#0f172a';
                            resolvedStroke = 'rgba(248, 250, 252, 0.9)';
                            if (resolvedBackground) {
                                resolvedBackground.color = '#f8fafc';
                                resolvedBackground.opacity = Math.max(0.78, resolvedBackground.opacity ?? 0.78);
                            }
                        } else {
                            resolvedTextColor = '#f8fafc';
                            resolvedStroke = 'rgba(2, 6, 23, 0.96)';
                            if (resolvedBackground) {
                                resolvedBackground.color = '#020617';
                                resolvedBackground.opacity = Math.max(0.72, resolvedBackground.opacity ?? 0.72);
                            }
                        }
                    }

                    const baseCenterX = baseBlockX + maxLineWidth / 2 + ((textX - 50) * W) / 100;
                    const baseCenterY = baseBlockY + totalHeight / 2 + ((textY - 50) * H) / 100;
                    const localBlockX = -maxLineWidth / 2;
                    const localBlockY = -totalHeight / 2;
                    const textXLocal = position.includes('left')
                        ? localBlockX
                        : position.includes('right')
                            ? localBlockX + maxLineWidth
                            : 0;

                    ctx.save();
                    ctx.globalAlpha = textOpacity;
                    ctx.translate(baseCenterX, baseCenterY);
                    ctx.scale(textScale, textScale);
                    ctx.textAlign = position.includes('left') ? 'left' : position.includes('right') ? 'right' : 'center';
                    ctx.textBaseline = 'top';
                    ctx.lineWidth = size / 10;

                    if (resolvedBackground && resolvedBackground.enabled !== false) {
                        const paddingX = resolvedBackground.paddingX ?? 16;
                        const paddingY = resolvedBackground.paddingY ?? 10;
                        const radius = resolvedBackground.radius ?? 16;
                        const boxHeight = totalHeight + paddingY * 2;
                        const boxWidth = maxLineWidth + paddingX * 2;
                        let fillX = localBlockX - paddingX;
                        let fillY = localBlockY - paddingY;
                        let fillWidth = boxWidth;

                        if (resolvedBackground.style === 'lower-third-bar') {
                            fillWidth = Math.max(boxWidth, W * 0.42);
                            fillX = position.includes('right')
                                ? localBlockX + maxLineWidth - fillWidth + paddingX
                                : position.includes('center')
                                    ? -fillWidth / 2
                                    : localBlockX - paddingX;
                        }

                        ctx.save();
                        ctx.globalAlpha = Math.max(0, Math.min(1, resolvedBackground.opacity ?? 0.72));
                        ctx.fillStyle = resolvedBackground.color || '#020617';
                        fillRoundedRect(ctx, fillX, fillY, fillWidth, boxHeight, radius);
                        ctx.restore();
                    }

                    ctx.strokeStyle = resolvedStroke;
                    ctx.fillStyle = resolvedTextColor;
                    ctx.filter = textBlur > 0.01 ? `blur(${textBlur.toFixed(2)}px)` : 'none';
                    lines.forEach((line, index) => {
                        const lineY = localBlockY + index * lineHeight;
                        ctx.strokeText(line, textXLocal, lineY);
                        ctx.fillText(line, textXLocal, lineY);
                    });
                    ctx.restore();
                }
            }

            ctx.restore();

            if (transitionActive && nextTransitionClip && transitionType && transitionType !== TransitionType.FADE_TO_BLACK) {
                const nextMedia = env.media.get(nextTransitionClip.mediaId);
                const nextElement = env.elements.get(nextTransitionClip.mediaId);
                if (nextMedia && nextElement && (nextMedia.type === 'video' || nextMedia.type === 'image')) {
                    const nextTransform = nextTransitionClip.transform || { scale: 1, opacity: 1, position: { x: 50, y: 50 } };
                    const nextFilters = normalizeFilters(nextTransitionClip.filters);
                    const nextLocalTime = Math.max(0, playhead - nextTransitionClip.start);
                    const nextKeyframeTime = Math.max(0, clipLocalSourceTime(nextTransitionClip, Math.max(nextTransitionClip.start, playhead)));
                    const nextEffects: ActiveClipEffect[] = getClipEffectLayers(nextTransitionClip)
                        .filter((entry) => entry.enabled !== false)
                        .map((entry) => {
                            const baseIntensity = Math.max(0, Math.min(100, entry.intensity ?? 100));
                            const keyframedIntensity = getKeyframeValue(
                                nextTransitionClip.keyframes,
                                'effectIntensity',
                                nextKeyframeTime,
                                baseIntensity,
                                entry.id,
                            );
                            return {
                                ...entry,
                                resolvedIntensity: Math.max(0, Math.min(100, keyframedIntensity)) / 100,
                            };
                        })
                        .filter((entry) => entry.resolvedIntensity > 0.001);
                    const nextFilterString = bypass ? '' : appendStyleEffectFilters(buildFilterString(nextFilters), nextEffects);

                    let incomingAlpha = transitionProgress;
                    let incomingXOffset = 0;
                    let incomingScale = 1;
                    switch (transitionType) {
                        case TransitionType.CROSS_FADE:
                        case TransitionType.FADE_TO_WHITE:
                            incomingAlpha = transitionProgress;
                            break;
                        case TransitionType.DIP_TO_WHITE:
                            incomingAlpha = transitionProgress > 0.5 ? (transitionProgress - 0.5) * 2 : 0;
                            break;
                        case TransitionType.ZOOM_IN:
                            incomingAlpha = transitionProgress;
                            incomingScale = 1.08 - transitionProgress * 0.08;
                            break;
                        case TransitionType.SWIPE_LEFT:
                            incomingAlpha = 1;
                            incomingXOffset = (1 - transitionProgress) * W;
                            break;
                        case TransitionType.GLITCH_CUT:
                            incomingAlpha = transitionProgress;
                            incomingXOffset = Math.sin(playhead * 130 + 1.7) * 26 * transitionProgress;
                            break;
                        case TransitionType.WHIP_PAN:
                            incomingAlpha = 1;
                            incomingXOffset = (1 - transitionProgress) * W * 1.25;
                            break;
                        case TransitionType.LIGHTNING_FLASH:
                            incomingAlpha = transitionProgress > 0.34 ? (transitionProgress - 0.34) / 0.66 : 0;
                            incomingXOffset = Math.sin(playhead * 80) * 8 * (1 - transitionProgress);
                            break;
                        case TransitionType.FILM_BURN:
                            incomingAlpha = transitionProgress > 0.18 ? (transitionProgress - 0.18) / 0.82 : 0;
                            burnOverlayAlpha = Math.max(burnOverlayAlpha, Math.sin(transitionProgress * Math.PI) * 0.85);
                            break;
                        default:
                            incomingAlpha = transitionProgress;
                            break;
                    }

                    let nextDrawW = 0;
                    let nextDrawH = 0;
                    let drawableSource: CanvasImageSource | null = null;

                    if (nextMedia.type === 'video') {
                        const nextVideo = nextElement as HTMLVideoElement;
                        const nextSourceIn = nextTransitionClip.sourceIn ?? 0;
                        const nextSourceOut = nextTransitionClip.sourceOut ?? (nextSourceIn + nextTransitionClip.duration);
                        const nextClipTime = Math.max(
                            nextSourceIn,
                            Math.min(nextSourceOut, nextSourceIn + clipLocalSourceTime(nextTransitionClip, playhead)),
                        );
                        if (nextVideo.readyState >= 2) {
                            const drift = Math.abs(nextVideo.currentTime - nextClipTime);
                            if (drift > (offline ? 0.02 : 0.08)) {
                                nextVideo.currentTime = nextClipTime;
                            }
                            if (offline && (nextVideo.seeking || Math.abs(nextVideo.currentTime - nextClipTime) > 0.021)) report.pending.push(nextVideo);
                            nextDrawW = W;
                            nextDrawH = nextDrawW / (nextVideo.videoWidth / nextVideo.videoHeight);
                            drawableSource = fx(nextVideo, nextTransitionClip.fxStack, nextClipTime, { keyframeTime: nextKeyframeTime, maxDimension: env.fxMaxDimension });
                        }
                    } else if (nextMedia.type === 'image') {
                        const nextImage = nextElement as HTMLImageElement;
                        if (nextImage.complete) {
                            const ratio = nextImage.width / nextImage.height;
                            const canvasRatio = W / H;
                            if (ratio > canvasRatio) {
                                nextDrawW = W;
                                nextDrawH = W / ratio;
                            } else {
                                nextDrawH = H;
                                nextDrawW = H * ratio;
                            }
                            drawableSource = fx(nextImage, nextTransitionClip.fxStack, nextLocalTime, { keyframeTime: nextKeyframeTime, maxDimension: env.fxMaxDimension });
                        }
                    }

                    if (drawableSource && nextDrawW > 0 && nextDrawH > 0) {
                        ctx.save();
                        ctx.globalCompositeOperation = 'source-over';
                        ctx.globalAlpha = Math.max(0, Math.min(1, incomingAlpha * (nextTransform.opacity || 1)));
                        const nextCenterX = (W * nextTransform.position.x) / 100 + incomingXOffset;
                        const nextCenterY = (H * nextTransform.position.y) / 100;
                        ctx.translate(nextCenterX, nextCenterY);
                        if (nextTransform.rotation) ctx.rotate((nextTransform.rotation * Math.PI) / 180);
                        ctx.scale((nextTransform.scale || 1) * incomingScale, (nextTransform.scale || 1) * incomingScale);
                        ctx.filter = nextFilterString.trim() || 'none';
                        ctx.drawImage(drawableSource, -nextDrawW / 2, -nextDrawH / 2, nextDrawW, nextDrawH);
                        ctx.restore();
                    }
                }
            }

            if (transitionActive && whiteOverlayAlpha > 0) {
                ctx.save();
                ctx.globalCompositeOperation = 'screen';
                ctx.globalAlpha = Math.max(0, Math.min(1, whiteOverlayAlpha));
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, W, H);
                ctx.restore();
            }

            if (transitionActive && burnOverlayAlpha > 0) {
                ctx.save();
                ctx.globalCompositeOperation = 'screen';
                ctx.globalAlpha = Math.max(0, Math.min(1, burnOverlayAlpha));
                const burnGradient = ctx.createLinearGradient(0, 0, W, H);
                burnGradient.addColorStop(0, 'rgba(255, 245, 190, 0.9)');
                burnGradient.addColorStop(0.38, 'rgba(255, 180, 66, 0.62)');
                burnGradient.addColorStop(0.72, 'rgba(255, 86, 28, 0.45)');
                burnGradient.addColorStop(1, 'rgba(20, 5, 0, 0.15)');
                ctx.fillStyle = burnGradient;
                ctx.fillRect(0, 0, W, H);
                ctx.restore();
            }
        });

        if (hasActiveTextOverlay && env.showGuides) {
            drawTitleSafeGuides(ctx, W, H);
        }

        // Pre-roll: park the next clip of each visual track on its first frame shortly before the
        // cut, so playback does not stall on a seek when the edit is reached.
        if (!offline && isPlaying) {
            const activeIds = new Set(activeClips.map((clip) => clip.mediaId));
            visualTrackClips.forEach((list) => {
                const upcoming = list.find((clip) => clip.start > playhead && clip.start - playhead <= PREROLL_SECONDS);
                if (!upcoming || activeIds.has(upcoming.mediaId)) return;
                const el = env.elements.get(upcoming.mediaId);
                if (!(el instanceof HTMLVideoElement) || !el.paused || el.seeking) return;
                const target = upcoming.sourceIn ?? 0;
                if (Math.abs(el.currentTime - target) > 0.05) {
                    try { el.currentTime = target; } catch { /* not ready yet */ }
                }
            });
        }

        // Pause inactive media
        env.elements.forEach((el, id) => {
            const isUsedActive = activeClips.some(c => c.mediaId === id);
            if (!isUsedActive) {
                if (el instanceof HTMLVideoElement && !el.paused) el.pause();
                if (el instanceof HTMLAudioElement && !el.paused) el.pause();
            }
        });
        return report;
    };

    return { draw };
}

export type Compositor = ReturnType<typeof createCompositor>;
