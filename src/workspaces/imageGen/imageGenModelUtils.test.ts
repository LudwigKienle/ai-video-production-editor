import test from 'node:test';
import assert from 'node:assert/strict';

import {
  findImageBaseVariant,
  findImageEditVariant,
  formatAspectRatio,
  groupImageModels,
  matchesImageModelQuery,
  resolveSupportedAspectRatio,
} from './imageGenModelUtils.ts';

const limits: Record<string, number> = {
  'seedream-v55-fal': 0,
  'seedream-v55-fal-edit': 10,
  'qwen-max-fal-t2i': 0,
  'qwen-max-fal-edit': 1,
  'wan-v27-pro-fal': 0,
  'wan-v27-pro-edit-fal': 4,
  'krea-2-turbo-fal': 0,
  'gemini-pro': 8,
  imagen: 0,
};

test('edit variant: text-to-image models with an edit twin switch to it', () => {
  assert.equal(findImageEditVariant('seedream-v55-fal', limits), 'seedream-v55-fal-edit');
  assert.equal(findImageEditVariant('qwen-max-fal-t2i', limits), 'qwen-max-fal-edit');
  assert.equal(findImageEditVariant('wan-v27-pro-fal', limits), 'wan-v27-pro-edit-fal');
  assert.equal(findImageEditVariant('krea-2-turbo-fal', limits), null);
  assert.equal(findImageEditVariant('imagen', limits), null);
  // Already takes references: no switch.
  assert.equal(findImageEditVariant('gemini-pro', limits), null);
  assert.equal(findImageEditVariant('seedream-v55-fal-edit', limits), null);
});

test('base variant is the reverse lookup', () => {
  assert.equal(findImageBaseVariant('seedream-v55-fal-edit', limits), 'seedream-v55-fal');
  assert.equal(findImageBaseVariant('wan-v27-pro-edit-fal', limits), 'wan-v27-pro-fal');
  assert.equal(findImageBaseVariant('gemini-pro', limits), null);
});

test('aspect ratio falls back to the closest supported shape', () => {
  const seedream = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const;
  assert.equal(resolveSupportedAspectRatio('239:100', seedream), '16:9');
  assert.equal(resolveSupportedAspectRatio('21:9', seedream), '16:9');
  assert.equal(resolveSupportedAspectRatio('2:1', ['16:9', '21:9', '1:1']), '16:9');
  assert.equal(resolveSupportedAspectRatio('4:3', seedream), '4:3');
  assert.equal(resolveSupportedAspectRatio('239:100', ['16:9', '235:100']), '235:100');
  assert.equal(resolveSupportedAspectRatio('9:16', ['4:3']), '4:3');
  // Gemini 3 Pro: no 2.39:1 → nearest is 21:9.
  assert.equal(resolveSupportedAspectRatio('239:100', ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']), '21:9');
  assert.equal(resolveSupportedAspectRatio('2:1', ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']), '16:9');
});

test('aspect ratio labels', () => {
  assert.equal(formatAspectRatio('239:100'), '2.39:1');
  assert.equal(formatAspectRatio('235:100'), '2.35:1');
  assert.equal(formatAspectRatio('16:9'), '16:9');
});

test('model search and grouping', () => {
  const options = [
    { id: 'auto', label: 'Auto (best for the shot)', provider: 'Studio' },
    { id: 'seedream-v55-fal', label: 'Seedream 5.5', provider: 'FAL / BytePlus' },
    { id: 'seedream-v55-fal-edit', label: 'Seedream 5.5 Edit', provider: 'FAL / BytePlus' },
    { id: 'gemini-pro', label: 'Gemini 3 Pro', provider: 'Gemini' },
    { id: 'flux-3-fal', label: 'FLUX.3 (FAL)', provider: 'FAL' },
    { id: 'flux-3-klein-local', label: 'FLUX.3 Klein (Local)', provider: 'Local' },
    { id: 'gpt-image-2-fal', label: 'GPT Image 2 (FAL)', provider: 'FAL' },
  ];
  assert.ok(matchesImageModelQuery(options[1], 'seedream 5.5'));
  assert.ok(matchesImageModelQuery(options[2], 'seed edit'));
  assert.ok(!matchesImageModelQuery(options[1], 'seed edit'));
  assert.ok(matchesImageModelQuery(options[4], 'flux3'));
  const groups = groupImageModels(options);
  assert.deepEqual(groups.map((group) => group.id), ['auto', 'local', 'google', 'seedream', 'flux', 'gpt']);
  assert.deepEqual(groupImageModels(options, 'flux').map((g) => g.models.map((m) => m.id)), [['flux-3-klein-local'], ['flux-3-fal']]);
});
