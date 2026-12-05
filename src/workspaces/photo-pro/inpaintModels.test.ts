import test from 'node:test';
import assert from 'node:assert/strict';

import { INPAINT_MODELS, INPAINT_REFERENCE_MODEL_IDS, buildInpaintPrompt, defaultInpaintResolution, inpaintModelInfo, inpaintReferenceButtonState, inpaintReferenceLimit, isInpaintModelId, supportsInpaintReferences } from './inpaintModels.ts';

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

test('references: which models take them and how the prompt names them', () => {
  assert.equal(inpaintReferenceLimit('seedream-v55-fal'), 6);
  assert.equal(supportsInpaintReferences('nano-banana-21-fal'), true);
  assert.equal(supportsInpaintReferences('gpt-image-26-flare-fal'), true);
  assert.equal(supportsInpaintReferences('flux-kontext-inpaint-fal'), false);
  assert.equal(supportsInpaintReferences('bria-eraser-fal'), false);
  assert.ok(INPAINT_REFERENCE_MODEL_IDS.includes('seedream-v55-fal'));

  // Without references the prompt is byte-for-byte the old one.
  assert.equal(buildInpaintPrompt('seedream-v55-fal', 'a man', []), buildInpaintPrompt('seedream-v55-fal', 'a man'));
  assert.equal(buildInpaintPrompt('gpt-image-26-flare-fal', 'a man', []), 'a man');

  const marked = buildInpaintPrompt('seedream-v55-fal', 'Rolando sits by the window', [{ name: 'Rolando sheet' }, {}]);
  assert.match(marked, /Images 3 \("Rolando sheet"\) and 4 are references/);
  assert.match(marked, /facial hair/);
  assert.match(marked, /without any magenta/);
  const masked = buildInpaintPrompt('gpt-image-26-flare-fal', 'Rolando', [{ name: 'Rolando' }]);
  assert.match(masked, /^Image 1 is the photo to edit; only the masked area changes\./);
  assert.match(masked, /Image 2 \("Rolando"\) is a reference/);
  // Models without reference input never mention them.
  assert.equal(buildInpaintPrompt('flux-pro-fill-fal', 'x', [{ name: 'r' }]), 'x');
});

test('taskbar reference button: badge, limit and greyed-out hint', () => {
  assert.deepEqual(inpaintReferenceButtonState('seedream-v55-fal', 0).disabled, false);
  assert.equal(inpaintReferenceButtonState('seedream-v55-fal', 0).badge, null);
  assert.match(inpaintReferenceButtonState('seedream-v55-fal', 0).title, /bis 6/);
  const two = inpaintReferenceButtonState('seedream-v55-fal', 2);
  assert.equal(two.badge, '2');
  assert.match(two.title, /2\/6/);
  const off = inpaintReferenceButtonState('flux-pro-fill-fal', 2);
  assert.equal(off.disabled, true);
  assert.equal(off.badge, '2', 'loaded references stay visible on the badge');
  assert.match(off.title, /FLUX Pro Fill nimmt keine Referenzbilder – 2 geladene werden nicht verwendet/);
  assert.match(off.title, /Seedream 5\.5/);
  assert.equal(inpaintReferenceButtonState('bria-eraser-fal', 0).disabled, true);
});
