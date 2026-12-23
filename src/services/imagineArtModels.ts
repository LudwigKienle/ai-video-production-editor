/**
 * Pure request/response mapping for the ImagineArt API
 * (https://platform.imagine.art/docs). Kept separate from the service so it
 * can be unit-tested with node --test.
 */

export const IMAGINEART_BASE_URL = 'https://api.imagine.art/v1';
export const IMAGINEART_IMAGE_MODEL = 'imagineart-2.0';
export const IMAGINEART_FRAME_MODEL = 'imagineart-frame-1.0';

/** Aspect ratios imagineart-2.0 accepts (from GET /models). */
export const IMAGINEART_IMAGE_ASPECT_RATIOS = ['1:1', '9:16', '16:9', '4:3', '3:4', '2:3', '3:2', '21:9', '4:5', '5:4'] as const;

export const normalizeImagineArtAspectRatio = (aspectRatio?: string): string => {
  const requested = (aspectRatio || '16:9').replace(/\s/g, '');
  if ((IMAGINEART_IMAGE_ASPECT_RATIOS as readonly string[]).includes(requested)) return requested;
  // The editor offers a few cinema ratios the model does not list.
  if (/^(235:100|239:100|2:1)$/.test(requested)) return '21:9';
  return '16:9';
};

export const buildImagineArtImageInput = (prompt: string, aspectRatio?: string): Record<string, unknown> => ({
  prompt,
  aspect_ratio: normalizeImagineArtAspectRatio(aspectRatio),
});

export type ImagineArtFrameOptions = {
  imageUrl: string;
  audioUrl: string;
  resolution?: '480p' | '720p';
  prompt?: string;
};

/** Frame 1.0 turns one photo plus a voice clip into a talking video. */
export const buildImagineArtFrameInput = (opts: ImagineArtFrameOptions): Record<string, unknown> => {
  if (!opts.imageUrl) throw new Error('ImagineArt Frame 1.0 needs an image URL.');
  if (!opts.audioUrl) throw new Error('ImagineArt Frame 1.0 needs an audio URL.');
  const input: Record<string, unknown> = {
    image_url: opts.imageUrl,
    audio_url: opts.audioUrl,
    resolution: opts.resolution === '480p' ? '480p' : '720p',
  };
  const prompt = (opts.prompt || '').trim();
  if (prompt) input.prompt = prompt.slice(0, 500);
  return input;
};

export type ImagineArtGeneration = {
  id?: string;
  status?: 'pending' | 'processing' | 'completed' | 'failed' | string;
  images?: Array<{ url?: string } | string>;
  videos?: Array<{ url?: string } | string>;
  error?: string | null;
  message?: string | null;
};

const firstUrl = (items?: Array<{ url?: string } | string>): string | undefined => {
  const first = items?.[0];
  return typeof first === 'string' ? first : first?.url;
};

export const imagineArtOutputUrl = (generation: ImagineArtGeneration, kind: 'image' | 'video'): string | undefined =>
  kind === 'image' ? firstUrl(generation.images) : firstUrl(generation.videos);

export const isImagineArtTerminal = (status?: string): boolean => status === 'completed' || status === 'failed';
