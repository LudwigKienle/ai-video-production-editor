/**
 * Higgsfield video model table and request building, kept free of browser APIs
 * so it can be unit-tested. Higgsfield hosts many of the fal catalog models under
 * the same vendor paths; where it names an input differently, `fields` overrides
 * the catalog entry.
 */
import { getFalVideoCatalogEntry, pickCatalogAspect, pickCatalogDuration, type FalVideoCatalogEntry } from './falVideoCatalog.ts';

/** Higgsfield's own camera-move model; not on fal, so it lives here rather than in the fal catalog. */
export const DOP_ENTRY: FalVideoCatalogEntry = {
  id: 'higgsfield-dop-lite', label: 'Higgsfield DoP Lite', goodFor: 'Cinematic camera moves from a single frame (Higgsfield\'s own model)',
  paths: {}, imageField: 'image_url', aspectRatios: ['16:9', '9:16', '1:1'], aspectOnlyForText: true, durations: [5], defaultDuration: 5, noDuration: true, costPerSecond: 0.1,
};

/** Higgsfield ids for the catalog entries that Higgsfield also hosts (console catalog; only some are in the public OpenAPI). */
export type HiggsfieldVideoPaths = {
  text?: string;
  image?: string;
  verified?: boolean;
  /** Where Higgsfield names an input differently from fal (e.g. image_url / generate_audio). */
  fields?: Partial<Pick<FalVideoCatalogEntry, 'imageField' | 'endField' | 'audioField'>>;
};

export const HIGGSFIELD_VIDEO_PATHS: Record<string, HiggsfieldVideoPaths> = {
  'hailuo-2.3-fal': { text: 'minimax/hailuo-2.3/standard/text-to-video', image: 'minimax/hailuo-2.3/standard/image-to-video', verified: true },
  'kling-v3-std-fal': { text: 'kling-video/v3.0/std/text-to-video', image: 'kling-video/v3.0/std/image-to-video' },
  'kling-v3-4k-fal': { text: 'kling-video/v3.0/4k/text-to-video', image: 'kling-video/v3.0/4k/image-to-video' },
  'minimax-h3-fal': { text: 'minimax/h3/text-to-video', image: 'minimax/h3/image-to-video' },
  'ltx-2.5-pro-fal': { text: 'lightricks/ltx-2.5/text-to-video/pro', image: 'lightricks/ltx-2.5/image-to-video/pro' },
  'wan-3.0-fal': { text: 'alibaba/wan-3.0/text-to-video', image: 'alibaba/wan-3.0/image-to-video' },
  'wan-3.0-prime-fal': { text: 'alibaba/wan-3.0-prime/text-to-video', image: 'alibaba/wan-3.0-prime/image-to-video' },
  'pixverse-v6-fal': { text: 'pixverse/v6/text-to-video', image: 'pixverse/v6/image-to-video' },
  'happy-wan-fal': {
    text: 'alibaba/happy-wan/text-to-video', image: 'alibaba/happy-wan/image-to-video', verified: true,
    fields: { imageField: 'image_url', endField: 'end_image_url', audioField: { name: 'generate_audio', kind: 'boolean' } },
  },
  // Higgsfield-only
  'higgsfield-dop-lite': { image: 'higgsfield-ai/dop/lite' },
};

export const higgsfieldHostsVideoModel = (id: string | null | undefined) => Boolean(id && HIGGSFIELD_VIDEO_PATHS[id]);

const buildVideoInput = (entry: FalVideoCatalogEntry, prompt: string, opts: { imageUrl?: string; endImageUrl?: string; duration?: number; aspectRatio?: string; resolution?: string; audio?: boolean; negativePrompt?: string }) => {
  const duration = pickCatalogDuration(entry, opts.duration);
  const input: Record<string, unknown> = { prompt, ...(entry.extra || {}) };
  if (opts.imageUrl) input[entry.imageField] = opts.imageUrl;
  if (opts.imageUrl && entry.endField && opts.endImageUrl) input[entry.endField] = opts.endImageUrl;
  if (!entry.aspectOnlyForText || !opts.imageUrl) input.aspect_ratio = pickCatalogAspect(entry, opts.aspectRatio);
  if (entry.resolutions) input.resolution = opts.resolution && entry.resolutions.includes(opts.resolution) ? opts.resolution : entry.defaultResolution || entry.resolutions[0];
  if (!entry.noDuration) input.duration = entry.durationAsString ? String(duration) : duration;
  if (entry.audioField) input[entry.audioField.name] = entry.audioField.kind === 'onoff' ? (opts.audio === false ? 'off' : 'on') : opts.audio !== false;
  if (entry.supportsNegativePrompt && opts.negativePrompt) input.negative_prompt = opts.negativePrompt;
  return { input, duration };
};

/** Request body for a Higgsfield video model: the catalog entry with Higgsfield's own field names applied. */
export const buildHiggsfieldVideoInput = (modelId: string, prompt: string, opts: Parameters<typeof buildVideoInput>[2]) => {
  const entry = getFalVideoCatalogEntry(modelId) || DOP_ENTRY;
  return buildVideoInput({ ...entry, ...(HIGGSFIELD_VIDEO_PATHS[modelId]?.fields || {}) }, prompt, opts);
};
