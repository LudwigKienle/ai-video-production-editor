/**
 * Clip enable / disable (DaVinci Resolve "D"): a disabled clip keeps its place
 * on the timeline but is skipped by playback, render cache, mixdown and export,
 * so the track below shows through. Stored as `disabled: true` on the clip;
 * a missing flag means enabled (older projects stay unchanged).
 *
 * Pure helpers, no React, shared by the timeline UI, the preview compositor,
 * the export page and the MCP tools.
 */
import { linkedPartners } from './editOps.ts';

type ClipLike = { id: string; disabled?: boolean };

export const isClipEnabled = (clip: { disabled?: boolean } | null | undefined): boolean => Boolean(clip) && clip!.disabled !== true;

/** Clips that take part in playback / export. Returns the same array when nothing is disabled. */
export function enabledClips<T extends { disabled?: boolean }>(clips: T[]): T[] {
    return clips.some((clip) => clip.disabled === true) ? clips.filter((clip) => clip.disabled !== true) : clips;
}

/** Sets the enabled state of the given clips. Returns the same array when nothing changes. */
export function setClipsEnabled<T extends ClipLike>(clips: T[], ids: Iterable<string>, enabled: boolean): T[] {
    const wanted = new Set(ids);
    let changed = false;
    const next = clips.map((clip) => {
        if (!wanted.has(clip.id) || isClipEnabled(clip) === enabled) return clip;
        changed = true;
        if (enabled) {
            const { disabled: _drop, ...rest } = clip;
            return rest as T;
        }
        return { ...clip, disabled: true };
    });
    return changed ? next : clips;
}

/**
 * Toggle like Resolve's D on a selection: if any targeted clip is enabled,
 * all targeted clips are disabled; otherwise all are enabled again.
 */
export function toggleClipsEnabled<T extends ClipLike>(clips: T[], ids: Iterable<string>): { clips: T[]; enabled: boolean } {
    const wanted = new Set(ids);
    const targets = clips.filter((clip) => wanted.has(clip.id));
    const enable = targets.length > 0 && targets.every((clip) => !isClipEnabled(clip));
    return { clips: setClipsEnabled(clips, wanted, enable), enabled: enable };
}

/** Selected clip plus its linked partners (video/audio of the same media) when linked selection is on. */
export function clipIdsForEnableToggle<T extends ClipLike & { trackId: string; start: number; end: number; mediaId: string }>(
    clips: T[],
    selectedIds: Iterable<string>,
    linkedSelection: boolean,
): string[] {
    const ids = new Set<string>();
    for (const id of selectedIds) {
        const clip = clips.find((entry) => entry.id === id);
        if (!clip) continue;
        ids.add(clip.id);
        if (linkedSelection) linkedPartners(clips, clip).forEach((partner) => ids.add(partner.id));
    }
    return [...ids];
}
