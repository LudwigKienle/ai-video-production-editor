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
  /**
   * How many reference images (character sheet, product shot …) the model takes next to
   * the photo. Missing = the model ignores references. The limit leaves room for the photo
   * and, for marked models, the tinted copy within the endpoint's image cap.
   */
  maxReferences?: number;
};

/** One reference image for generative fill; `name` is quoted in the prompt. */
export type InpaintReferenceInfo = { name?: string };

export const INPAINT_MODELS: InpaintModelInfo[] = [
  { id: 'gpt-image-26-flare-fal', label: 'GPT Image 2.6 Flare', mask: 'mask-white', goodFor: 'Precise edits with a real mask; fast. Text, objects, clothing.', maxReferences: 6 },
  { id: 'gpt-image-26-sunburst-fal', label: 'GPT Image 2.6 Sunburst', mask: 'mask-white', goodFor: 'Highest detail with a real mask; slower.', maxReferences: 6 },
  { id: 'gpt-image-25-flare-fal', label: 'GPT Image 2.5 Flare', mask: 'mask-white', goodFor: 'Real mask, previous GPT Image generation.', maxReferences: 6 },
  { id: 'flux-pro-fill-fal', label: 'FLUX Pro Fill', mask: 'mask-white', goodFor: 'Classic inpaint/outpaint: seamless texture and light.' },
  { id: 'flux-kontext-inpaint-fal', label: 'FLUX Kontext Inpaint', mask: 'mask-white', goodFor: 'Inpaint that follows a reference look.' },
  { id: 'qwen-inpaint-fal', label: 'Qwen Image Edit Inpaint', mask: 'mask-white', goodFor: 'Strong with text and signs in the masked area.' },
  { id: 'ideogram-v3-fal', label: 'Ideogram 3 Edit', mask: 'mask-black', goodFor: 'Typography and graphic elements in the masked area.' },
  { id: 'nano-banana-2-fal', label: 'Nano Banana 2', mask: 'marked', goodFor: 'Natural, context-aware changes; marked area.', resolutions: ['1K', '2K', '4K'], maxReferences: 6 },
  { id: 'nano-banana-21-fal', label: 'Nano Banana 2.1', mask: 'marked', goodFor: 'Newest Nano Banana; marked area.', resolutions: ['1K', '2K', '4K'], maxReferences: 6 },
  { id: 'nano-banana-pro', label: 'Nano Banana Pro (Replicate)', mask: 'legacy', goodFor: 'Earlier default; transparent-hole inpaint.', resolutions: ['1K', '2K', '4K'] },
  { id: 'seedream-v55-fal', label: 'Seedream 5.5', mask: 'marked', goodFor: 'Anatomy, creatures, materials; marked area (fal or BytePlus).', maxReferences: 6 },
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

/** Reference images a model takes (0 = none). */
export const inpaintReferenceLimit = (id: string | null | undefined): number => inpaintModelInfo(id).maxReferences ?? 0;

export const supportsInpaintReferences = (id: string | null | undefined): boolean => inpaintReferenceLimit(id) > 0;

/** Models that take references, for hints and tool descriptions. */
export const INPAINT_REFERENCE_MODEL_IDS = INPAINT_MODELS.filter((m) => (m.maxReferences ?? 0) > 0).map((m) => m.id);

const referenceList = (refs: InpaintReferenceInfo[], firstIndex: number) => {
  const items = refs.map((ref, i) => `${firstIndex + i}${ref.name?.trim() ? ` ("${ref.name.trim().replace(/"/g, "'")}")` : ''}`);
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0];
};

const referenceInstruction = (refs: InpaintReferenceInfo[], firstIndex: number) => [
  `${refs.length === 1 ? 'Image' : 'Images'} ${referenceList(refs, firstIndex)} ${refs.length === 1 ? 'is a reference' : 'are references'} for what goes into the area, not photos to edit.`,
  'Reproduce the person or object from the references exactly: same face, age, hair, facial hair, skin, build, clothing, colours and materials.',
  'Fit it into the photo with its perspective, scale, light and grain; do not copy the reference layout, background, panels, labels or text.',
].join(' ');

/**
 * Prompt for the request. Mask models get the plain instruction; marked models also
 * learn which image is which and that the tint must not survive.
 */
export const buildInpaintPrompt = (model: InpaintModelId, prompt: string, references: InpaintReferenceInfo[] = []): string => {
  const ask = prompt.trim() || 'Reconstruct the area seamlessly so it blends with its surroundings.';
  const info = inpaintModelInfo(model);
  // References only reach models that take them; without references the prompt is unchanged.
  const refs = references.slice(0, info.maxReferences ?? 0);
  if (info.mask !== 'marked') {
    if (!refs.length) return ask;
    return [
      'Image 1 is the photo to edit; only the masked area changes.',
      `In that area: ${ask}`,
      referenceInstruction(refs, 2),
      'Everything outside the masked area stays exactly as in image 1.',
    ].join(' ');
  }
  return [
    'Image 1 is the photo to edit. Image 2 is the same photo with the area to change tinted magenta.',
    `Change only that area in image 1: ${ask}`,
    ...(refs.length ? [referenceInstruction(refs, 3)] : []),
    'Everything outside the marked area stays exactly as in image 1: same framing, light, colours, people and details.',
    'Return the edited photo only, without any magenta tint, outline or marks.',
  ].join(' ');
};

/**
 * State of the compact "Referenzen" button in the selection taskbar: greyed out with a
 * hint when the model takes no references, otherwise the count against the limit.
 */
export const inpaintReferenceButtonState = (model: string | null | undefined, count: number) => {
  const info = inpaintModelInfo(model);
  const limit = info.maxReferences ?? 0;
  if (!limit) {
    const others = INPAINT_MODELS.filter((m) => (m.maxReferences ?? 0) > 0).map((m) => m.label).join(', ');
    return {
      disabled: true,
      badge: count > 0 ? String(count) : null,
      title: `${info.label} nimmt keine Referenzbilder${count ? ` – ${count} geladene werden nicht verwendet` : ''}. Mit Referenzen: ${others}.`,
    };
  }
  return {
    disabled: false,
    badge: count > 0 ? String(count) : null,
    title: count ? `Referenzen (${count}/${limit}) – Person/Objekt aus den Bildern in die Auswahl übernehmen` : `Referenzbilder hinzufügen (bis ${limit}), z. B. ein Charakterblatt`,
  };
};
