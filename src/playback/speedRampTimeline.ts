/**
 * Timeline-level speed ramp edit shared by the Inspector (App) and the MCP tool: sets or
 * removes a clip's ramp, recomputes its timing and — for fit 'ripple' — moves the later
 * clips on the SAME track. Other tracks (music, SFX) stay where they are.
 */
import type { TimelineClip } from '../types';
import { applySpeedRamp, rippleTrackAfter, type SpeedRamp } from './speedRamp.ts';

type MediaInfo = { type?: string; duration?: number } | undefined;

export function applySpeedRampToTimeline(
    clips: TimelineClip[],
    clipId: string,
    ramp: SpeedRamp | null,
    mediaOf: (mediaId: string) => MediaInfo,
    minDuration = 0.05,
): TimelineClip[] | null {
    const clip = clips.find((entry) => entry.id === clipId);
    if (!clip) return null;
    const media = mediaOf(clip.mediaId);
    const mediaDuration = media?.type === 'image' || !(Number(media?.duration) > 0) ? undefined : Number(media?.duration);
    const fit = ramp?.fit ?? clip.speedRamp?.fit ?? 'ripple';
    const updated = applySpeedRamp(clip, ramp, { mediaDuration, fit, minDuration });
    let next = clips.map((entry) => (entry.id === clipId ? updated : entry));
    if (fit === 'ripple') next = rippleTrackAfter(next, clip.trackId, clip.end, updated.end - clip.end, clipId);
    return next;
}
