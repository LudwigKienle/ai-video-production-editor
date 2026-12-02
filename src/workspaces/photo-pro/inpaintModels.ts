/**
 * Masked inpainting models for the photo editor. Three ways a model can receive the
 * painted area:
 *  - 'mask-white' / 'mask-black': a real mask image (white = change, or black = change)
 *    next to the untouched photo. FLUX Fill, Qwen inpaint, Kontext inpaint, GPT Image
 *    2.5/2.6 take white; Ideogram 3 takes black.
 *  - 'marked': the model has no mask input (Nano Banana, Seedream). It gets the photo
 *    plus a copy with the area tinted magenta and is told to change only that area.
 *  - 'legacy': the earlier path — the area is punched out to transparency.
 * Whatever comes back is clipped to the feathered mask in the editor, so pixels
 * outside the selection never change.
 */

export type InpaintMaskMode = 'mask-white' | 'mask-black' | 'marked' | 'legacy';

export type InpaintModelId =
  | 'gpt-image-26-flare-fal'
  | 'gpt-image-26-sunburst-fal'
  | 'gpt-image-25-flare-fal'
  | 'nano-banana-2-fal'
  | 'nano-banana-21-fal'
  | 'nano-banana-pro'
  | 'seedream-v55-fal'
  | 'flux-pro-fill-fal'
  | 'flux-kontext-inpaint-fal'
  | 'qwen-inpaint-fal'
  | 'ideogram-v3-fal'
  | 'bria-eraser-fal'
  | 'flux-2-pro'
  | 'z-turbo-inpaint';

export type InpaintModelInfo = {
  id: InpaintModelId;
  label: string;
  mask: InpaintMaskMode;
  /** What the model is good at, shown under the picker. */
  goodFor: string;
  /** Removal-only models ignore the prompt. */
  removesOnly?: boolean;
  resolutions?: string[];
};

export const INPAINT_MODELS: InpaintModelInfo[] = [
  { id: 'gpt-image-26-flare-fal', label: 'GPT Image 2.6 Flare', mask: 'mask-white', goodFor: 'Precise edits with a real mask; fast. Text, objects, clothing.' },
  { id: 'gpt-image-26-sunburst-fal', label: 'GPT Image 2.6 Sunburst', mask: 'mask-white', goodFor: 'Highest detail with a real mask; slower.' },
  { id: 'gpt-image-25-flare-fal', label: 'GPT Image 2.5 Flare', mask: 'mask-white', goodFor: 'Real mask, previous GPT Image generation.' },
  { id: 'flux-pro-fill-fal', label: 'FLUX Pro Fill', mask: 'mask-white', goodFor: 'Classic inpaint/outpaint: seamless texture and light.' },
  { id: 'flux-kontext-inpaint-fal', label: 'FLUX Kontext Inpaint', mask: 'mask-white', goodFor: 'Inpaint that follows a reference look.' },
  { id: 'qwen-inpaint-fal', label: 'Qwen Image Edit Inpaint', mask: 'mask-white', goodFor: 'Strong with text and signs in the masked area.' },
  { id: 'ideogram-v3-fal', label: 'Ideogram 3 Edit', mask: 'mask-black', goodFor: 'Typography and graphic elements in the masked area.' },
  { id: 'nano-banana-2-fal', label: 'Nano Banana 2', mask: 'marked', goodFor: 'Natural, context-aware changes; marked area.', resolutions: ['1K', '2K', '4K'] },
  { id: 'nano-banana-21-fal', label: 'Nano Banana 2.1', mask: 'marked', goodFor: 'Newest Nano Banana; marked area.', resolutions: ['1K', '2K', '4K'] },
  { id: 'nano-banana-pro', label: 'Nano Banana Pro (Replicate)', mask: 'legacy', goodFor: 'Earlier default; transparent-hole inpaint.', resolutions: ['1K', '2K', '4K'] },
  { id: 'seedream-v55-fal', label: 'Seedream 5.5', mask: 'marked', goodFor: 'Anatomy, creatures, materials; marked area (fal or BytePlus).' },
  { id: 'bria-eraser-fal', label: 'Bria Eraser (remove)', mask: 'mask-white', goodFor: 'Removes what you painted and rebuilds the background. No prompt.', removesOnly: true },
  { id: 'flux-2-pro', label: 'FLUX 2 Pro (Replicate)', mask: 'legacy', goodFor: 'Transparent-hole inpaint.', resolutions: ['match_input_image', '0.5 MP', '1 MP', '2 MP', '4 MP'] },
  { id: 'z-turbo-inpaint', label: 'Z-Turbo Inpaint (Replicate)', mask: 'legacy', goodFor: 'Fast and cheap.' },
];

export const INPAINT_MODEL_IDS = INPAINT_MODELS.map((m) => m.id) as InpaintModelId[];
export const DEFAULT_INPAINT_MODEL: InpaintModelId = 'gpt-image-26-flare-fal';

export const inpaintModelInfo = (id: string | null | undefined): InpaintModelInfo =>
  INPAINT_MODELS.find((m) => m.id === id) || INPAINT_MODELS.find((m) => m.id === DEFAULT_INPAINT_MODEL)!;

export const isInpaintModelId = (id: unknown): id is InpaintModelId => typeof id === 'string' && INPAINT_MODEL_IDS.includes(id as InpaintModelId);

/** Default resolution for a model (only models with a resolution control have one). */
export const defaultInpaintResolution = (id: InpaintModelId): string | undefined => {
  const res = inpaintModelInfo(id).resolutions;
  if (!res) return undefined;
  return res.includes('2K') ? '2K' : res[0];
};

/**
 * Prompt for the request. Mask models get the plain instruction; marked models also
 * learn which image is which and that the tint must not survive.
 */
export const buildInpaintPrompt = (model: InpaintModelId, prompt: string): string => {
  const ask = prompt.trim() || 'Reconstruct the area seamlessly so it blends with its surroundings.';
  const info = inpaintModelInfo(model);
  if (info.mask !== 'marked') return ask;
  return [
    'Image 1 is the photo to edit. Image 2 is the same photo with the area to change tinted magenta.',
    `Change only that area in image 1: ${ask}`,
    'Everything outside the marked area stays exactly as in image 1: same framing, light, colours, people and details.',
    'Return the edited photo only, without any magenta tint, outline or marks.',
  ].join(' ');
};
