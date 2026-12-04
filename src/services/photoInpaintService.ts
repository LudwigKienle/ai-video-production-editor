import { recordUsage } from '../utils/usageTracker';
import { collectFalImageUrls, editImageWithFalGptImage25, editImageWithFalNanoBanana2, editImageWithFalSeedreamV5Pro, runFalQueue, toDataUri } from './falAiService';
import { buildInpaintPrompt, inpaintModelInfo, inpaintReferenceLimit, type InpaintModelId } from '../workspaces/photo-pro/inpaintModels';

/**
 * Masked inpainting for the photo editor (models in workspaces/photo-pro/inpaintModels).
 * The caller passes the untouched photo, a white-on-black mask of the same size and,
 * for models without a mask input, a copy with the area tinted magenta. The returned
 * image URL is clipped back to the mask by the editor.
 */

type ImagePayload = { base64: string; mimeType: string };

export type MaskedInpaintRequest = {
  model: InpaintModelId;
  prompt: string;
  /** The photo, unchanged. */
  image: ImagePayload;
  /** Same size as image; white = change, black = keep. */
  maskWhite: ImagePayload;
  /** Same size as image; black = change, white = keep (Ideogram). */
  maskBlack?: ImagePayload;
  /** The photo with the area tinted magenta (models without a mask input). */
  marked?: ImagePayload;
  resolution?: string;
  /**
   * Reference images (character sheet, product …) the area should reproduce. They go
   * after the photo (and the marked copy) in the model's image list. Only models with
   * maxReferences take them; others refuse instead of silently ignoring them.
   */
  references?: Array<ImagePayload & { name?: string }>;
};

const firstUrl = (output: unknown, label: string) => {
  const url = collectFalImageUrls(output)[0];
  if (!url) throw new Error(`${label} returned no image.`);
  return url;
};

const usage = (model: string, note: string) => recordUsage({ provider: 'fal', model, kind: 'edit', units: 1, unitLabel: 'request', note });

/** Runs one masked edit and returns the result image URL. Legacy models are handled by the editor itself. */
export const runMaskedInpaint = async (req: MaskedInpaintRequest): Promise<string> => {
  const info = inpaintModelInfo(req.model);
  const references = (req.references || []).filter((ref) => Boolean(ref?.base64));
  const limit = inpaintReferenceLimit(req.model);
  if (references.length && !limit) throw new Error(`${info.label} takes no reference images; use Seedream 5.5, Nano Banana 2/2.1 or GPT Image.`);
  if (references.length > limit) throw new Error(`${info.label} takes at most ${limit} reference images (got ${references.length}).`);
  const refPayloads = references.map(({ base64, mimeType }) => ({ base64, mimeType }));
  const prompt = buildInpaintPrompt(req.model, req.prompt, references.map(({ name }) => ({ name })));
  switch (req.model) {
    case 'gpt-image-26-flare-fal':
    case 'gpt-image-26-sunburst-fal':
    case 'gpt-image-25-flare-fal': {
      // The mask applies to image 1; references follow as further images.
      const [item] = await editImageWithFalGptImage25(prompt, refPayloads.length ? [req.image, ...refPayloads] : req.image, {
        variant: req.model.includes('sunburst') ? 'sunburst' : 'flare',
        version: req.model.startsWith('gpt-image-26') ? '2.6' : '2.5',
        quality: 'high',
        mask: req.maskWhite,
        numOutputs: 1,
      });
      if (!item) throw new Error(`${info.label} returned no image.`);
      return item.url;
    }
    case 'nano-banana-2-fal':
    case 'nano-banana-21-fal': {
      const refs = [...(req.marked ? [req.image, req.marked] : [req.image]), ...refPayloads];
      const images = await editImageWithFalNanoBanana2(prompt, refs, {
        resolution: (req.resolution as '1K' | '2K' | '4K') || '2K',
        numOutputs: 1,
        ...(req.model === 'nano-banana-21-fal' ? { version: '2.1' as const } : {}),
      });
      if (!images.length) throw new Error(`${info.label} returned no image.`);
      return images[0].url;
    }
    case 'seedream-v55-fal': {
      const refs = [...(req.marked ? [req.image, req.marked] : [req.image]), ...refPayloads];
      const [item] = await editImageWithFalSeedreamV5Pro(prompt, refs, { version: '5.5', numOutputs: 1, outputFormat: 'png' });
      if (!item) throw new Error(`${info.label} returned no image.`);
      return item.url;
    }
    case 'flux-pro-fill-fal': {
      const model = 'fal-ai/flux-pro/v1/fill';
      const output = await runFalQueue(model, { prompt, image_url: toDataUri(req.image), mask_url: toDataUri(req.maskWhite), num_images: 1, output_format: 'png', safety_tolerance: '2' });
      usage(model, 'FLUX Pro Fill inpaint');
      return firstUrl(output, info.label);
    }
    case 'flux-kontext-inpaint-fal': {
      const model = 'fal-ai/flux-kontext-lora/inpaint';
      // Kontext inpaint wants a reference look; the photo itself keeps the style consistent.
      const output = await runFalQueue(model, { prompt, image_url: toDataUri(req.image), reference_image_url: toDataUri(req.image), mask_url: toDataUri(req.maskWhite), num_images: 1, output_format: 'png' });
      usage(model, 'FLUX Kontext inpaint');
      return firstUrl(output, info.label);
    }
    case 'qwen-inpaint-fal': {
      const model = 'fal-ai/qwen-image-edit/inpaint';
      const output = await runFalQueue(model, { prompt, image_url: toDataUri(req.image), mask_url: toDataUri(req.maskWhite), num_images: 1, output_format: 'png' });
      usage(model, 'Qwen Image Edit inpaint');
      return firstUrl(output, info.label);
    }
    case 'ideogram-v3-fal': {
      if (!req.maskBlack) throw new Error('Ideogram needs a black-on-white mask.');
      const model = 'fal-ai/ideogram/v3/edit';
      const output = await runFalQueue(model, { prompt, image_url: toDataUri(req.image), mask_url: toDataUri(req.maskBlack), num_images: 1, rendering_speed: 'BALANCED' });
      usage(model, 'Ideogram 3 edit');
      return firstUrl(output, info.label);
    }
    case 'bria-eraser-fal': {
      const model = 'fal-ai/bria/eraser';
      const output = await runFalQueue(model, { image_url: toDataUri(req.image), mask_url: toDataUri(req.maskWhite), mask_type: 'manual' });
      usage(model, 'Bria eraser');
      return firstUrl(output, info.label);
    }
    default:
      throw new Error(`${info.label} runs through the editor's legacy inpaint path.`);
  }
};

/**
 * Text-prompted segmentation (Meta SAM 3 on fal): returns one mask image URL per
 * object found (white = object, black = background).
 */
export type SegmentPoint = { x: number; y: number; label: 0 | 1 };
/** fal price of one fal-ai/sam-3/image request (USD), for UI hints. */
export const SAM3_COST_PER_REQUEST_USD = 0.005;

export type SegmentBox = { x_min: number; y_min: number; x_max: number; y_max: number };

/**
 * SAM 3 segmentation by text, by clicks (points in image pixels, label 1 = object,
 * 0 = background) and/or by boxes (image pixels). Returns white-on-black mask URLs.
 * When points or boxes are given the text prompt is dropped (see below).
 */
export const segmentImage = async (
  image: ImagePayload,
  query: { prompt?: string; points?: SegmentPoint[]; boxes?: SegmentBox[] },
  opts?: { maxMasks?: number },
): Promise<string[]> => {
  const model = 'fal-ai/sam-3/image';
  const geometry = Boolean(query.points?.length || query.boxes?.length);
  // SAM 3 on fal ignores points/boxes when a text prompt comes along and returns the
  // first match anywhere in the image. Clicks and boxes are the precise intent: they win.
  const prompt = geometry ? undefined : query.prompt?.trim();
  if (!prompt && !geometry) throw new Error('SAM 3 needs a prompt, points or a box.');
  const output = await runFalQueue(model, {
    image_url: toDataUri(image),
    ...(prompt ? { prompt } : {}),
    ...(query.points?.length ? { point_prompts: query.points.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y), label: p.label })) } : {}),
    ...(query.boxes?.length ? { box_prompts: query.boxes.map((b) => ({ x_min: Math.round(b.x_min), y_min: Math.round(b.y_min), x_max: Math.round(b.x_max), y_max: Math.round(b.y_max) })) } : {}),
    apply_mask: false,
    return_multiple_masks: Boolean(prompt),
    max_masks: Math.max(1, Math.min(10, opts?.maxMasks ?? 6)),
    output_format: 'png',
  });
  const what = prompt || `${query.points?.length || 0} points, ${query.boxes?.length || 0} boxes`;
  recordUsage({ provider: 'fal', model, kind: 'image', units: 1, unitLabel: 'request', note: `SAM 3 segmentation: ${what}` });
  const masks = Array.isArray((output as any)?.masks) ? ((output as any).masks as Array<{ url?: string }>).map((m) => m?.url).filter((u): u is string => Boolean(u)) : [];
  if (masks.length) return masks;
  const single = (output as any)?.image?.url;
  if (single) return [single];
  throw new Error(`SAM 3 found nothing for ${prompt ? `"${prompt}"` : 'these points/box'}.`);
};

export const segmentImageByText = (image: ImagePayload, prompt: string, opts?: { maxMasks?: number }): Promise<string[]> =>
  segmentImage(image, { prompt }, opts);
