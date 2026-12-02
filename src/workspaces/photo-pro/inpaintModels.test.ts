import test from 'node:test';
import assert from 'node:assert/strict';

import { INPAINT_MODELS, buildInpaintPrompt, defaultInpaintResolution, inpaintModelInfo, isInpaintModelId } from './inpaintModels.ts';

test('every model has a unique id and a mask mode', () => {
  const ids = INPAINT_MODELS.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const m of INPAINT_MODELS) assert.ok(['mask-white', 'mask-black', 'marked', 'legacy'].includes(m.mask));
});

test('mask conventions: GPT Image and FLUX Fill take white, Ideogram black, Nano Banana is marked', () => {
  assert.equal(inpaintModelInfo('gpt-image-26-flare-fal').mask, 'mask-white');
  assert.equal(inpaintModelInfo('flux-pro-fill-fal').mask, 'mask-white');
  assert.equal(inpaintModelInfo('ideogram-v3-fal').mask, 'mask-black');
  assert.equal(inpaintModelInfo('nano-banana-2-fal').mask, 'marked');
  assert.equal(inpaintModelInfo('seedream-v55-fal').mask, 'marked');
});

test('marked models are told which image is which and to drop the tint', () => {
  const prompt = buildInpaintPrompt('nano-banana-2-fal', 'a red umbrella');
  assert.match(prompt, /Image 2 is the same photo with the area to change tinted magenta/);
  assert.match(prompt, /Change only that area in image 1: a red umbrella/);
  assert.match(prompt, /without any magenta/);
  assert.equal(buildInpaintPrompt('flux-pro-fill-fal', 'a red umbrella'), 'a red umbrella');
});

test('empty prompt falls back to a reconstruction instruction', () => {
  assert.match(buildInpaintPrompt('flux-pro-fill-fal', '  '), /Reconstruct the area seamlessly/);
});

test('resolutions and id guard', () => {
  assert.equal(defaultInpaintResolution('nano-banana-2-fal'), '2K');
  assert.equal(defaultInpaintResolution('flux-2-pro'), 'match_input_image');
  assert.equal(defaultInpaintResolution('gpt-image-26-flare-fal'), undefined);
  assert.equal(isInpaintModelId('ideogram-v3-fal'), true);
  assert.equal(isInpaintModelId('dall-e-2'), false);
  assert.equal(inpaintModelInfo('unknown').id, 'gpt-image-26-flare-fal');
});
