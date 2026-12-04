/**
 * Cache key for the pre-export FX bake. The export page reuses a baked
 * project between jobs of one render run; the key must change whenever the
 * baked result would change — not just the frame rate. It covers every clip
 * (timing, source range, enabled state, media, FX stack incl. params, mix and
 * keyframes), the tracks, the media the clips point at, and the job range.
 */
import type { MediaItem, TimelineClip, TimelineTrack } from '../types';

type BakeKeyProject = { timelineClips: TimelineClip[]; timelineTracks: TimelineTrack[]; mediaItems: MediaItem[] };

/** JSON with sorted object keys, so equal content always gives equal text. */
const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && typeof v !== 'function')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
};

/** 64-bit FNV-1a over the text, as hex. */
const fnv1a64 = (text: string): string => {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
};

export function exportBakeKey(fps: number, project: BakeKeyProject, range?: unknown): string {
  const mediaIds = new Set(project.timelineClips.map((clip) => clip.mediaId));
  const media = project.mediaItems
    .filter((item) => mediaIds.has(item.id))
    .map((item) => ({ id: item.id, url: item.url, sourceUrl: (item as { sourceUrl?: string }).sourceUrl, type: item.type, duration: (item as { duration?: number }).duration }));
  const content = stableStringify({ clips: project.timelineClips, tracks: project.timelineTracks, media, range: range ?? null });
  return `${Math.max(1, fps || 24)}:${fnv1a64(content)}`;
}
