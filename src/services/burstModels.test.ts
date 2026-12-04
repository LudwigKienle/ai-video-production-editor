import test from 'node:test';
import assert from 'node:assert/strict';

import { BURST_MODELS, buildBurstPromptForModel, getBurstModel, isMiniMaxBurstModel, nearestBurstDuration, resolveBurstParams } from './burstModels.ts';
import { burstShotLines, checkBurstFramePrompt } from './burstFrame.ts';
import { FAL_VIDEO_CATALOG } from './falVideoCatalog.ts';
import { MACHGEN_VIDEO_MODELS, buildMachgenVideoInput } from './machgenModels.ts';

const LONG_CONTINUITY =
  'young woman with shoulder-length auburn hair and freckles, seated upright on a worn green velvet armchair, wearing a cream cable-knit sweater, dark blue jeans, brown leather ankle boots and a thin gold necklace, hands resting on the armrests, a brass floor lamp to her left, a low walnut side table with a ceramic mug and a paperback, tall sash window behind her with sheer curtains, herringbone parquet floor, bookshelves along the right wall';
const LONG_STYLE =
  'Soft late-afternoon window light from camera left with gentle falloff, warm practical lamp glow on the right, muted earthy palette, fine film grain, shallow depth of field on a 50 mm lens, naturalistic photorealism without gloss.';
const input = { continuity: LONG_CONTINUITY, style: LONG_STYLE };

test('every burst model maps to an existing provider model with a matching duration list', () => {
  for (const model of BURST_MODELS) {
    if (model.runner === 'fal-catalog') {
      const entry = FAL_VIDEO_CATALOG.find((item) => item.id === model.target);
      assert.ok(entry, `${model.id} has no fal catalog entry`);
      assert.deepEqual(model.durations, entry!.durations, `${model.id} durations drifted from the catalog`);
      assert.ok(entry!.paths.image, `${model.id} needs an image-to-video endpoint`);
    }
    if (model.runner === 'machgen') {
      const spec = MACHGEN_VIDEO_MODELS[model.target as keyof typeof MACHGEN_VIDEO_MODELS];
      assert.ok(spec, `${model.id} is not a MachGen model`);
      assert.deepEqual(model.durations, spec.durations);
    }
  }
});

test('MiniMax start-frame models are in the burst model list', () => {
  const minimax = BURST_MODELS.filter((model) => model.family === 'minimax').map((model) => model.id);
  assert.deepEqual(minimax.sort(), ['hailuo-2.3-fal', 'machgen-minimax-h3', 'machgen-minimax-h3-turbo', 'minimax-h3-fal'].sort());
  assert.equal(isMiniMaxBurstModel('machgen-minimax-h3-turbo'), true);
  assert.equal(isMiniMaxBurstModel('seedance-25-i2v-fal'), false);
  assert.equal(getBurstModel('seedance-25-i2v-fal')?.id, 'seedance-2.5-i2v-fal', 'Video workspace ids resolve as aliases');
});

test('nearest valid duration: 5 s where possible, else the nearest (ties to the longer clip)', () => {
  assert.equal(nearestBurstDuration([4, 5, 6, 8, 10]), 5);
  assert.equal(nearestBurstDuration([6, 10]), 6);
  assert.equal(nearestBurstDuration([4, 6]), 6);
  assert.equal(resolveBurstParams('minimax-h3-fal').durationSeconds, 5);
  assert.equal(resolveBurstParams('machgen-minimax-h3-turbo').durationSeconds, 5);
  const hailuo = resolveBurstParams('hailuo-2.3-fal');
  assert.equal(hailuo.durationSeconds, 6);
  assert.equal(hailuo.secondsPerShot, 0.3);
  assert.equal(hailuo.audio, false);
});

test('aspect ratio follows the start frame within what the model allows', () => {
  assert.equal(resolveBurstParams('machgen-minimax-h3', { width: 1080, height: 1920 }).aspectRatio, '9:16');
  assert.equal(resolveBurstParams('minimax-h3-fal', { width: 2560, height: 1080 }).aspectRatio, '16:9', 'H3 on fal has no 21:9');
  assert.equal(resolveBurstParams('seedance-2.5-i2v-fal', { width: 2560, height: 1080 }).aspectRatio, '21:9');
  assert.equal(resolveBurstParams('hailuo-2.3-fal', { aspectRatio: '9:16' }).aspectRatio, '16:9');
  assert.throws(() => resolveBurstParams('nope'), /Unknown Burst Frame model/);
});

test('MiniMax prompt fits 2000 characters and keeps every hard-cut / still-lock rule', () => {
  for (const id of ['minimax-h3-fal', 'hailuo-2.3-fal', 'machgen-minimax-h3-turbo', 'machgen-minimax-h3']) {
    const out = buildBurstPromptForModel(id, input, { width: 1920, height: 1080 });
    assert.ok(out.prompt.length <= 2000, `${id}: ${out.prompt.length} characters`);
    assert.equal(out.fits, true);
    assert.notEqual(out.format, 'full');
    const check = checkBurstFramePrompt(out.prompt, { maxChars: 2000 });
    assert.deepEqual(check.problems, [], `${id}: ${check.problems.join(' ')}`);
    assert.match(out.prompt, /^\[Static shot\]/, 'MiniMax lead-in camera command');
    assert.equal(burstShotLines(out.prompt).length, 20);
    assert.match(out.prompt, /^#01 /m, 'hash numbering instead of square brackets');
    assert.doesNotMatch(out.prompt, /^\[\d{2}\]/m);
    assert.match(out.prompt, /instantaneous hard cuts; no transition frames/);
    assert.match(out.prompt, /No continuous camera move, orbit, zoom, pan, tilt, or dolly/);
  }
});

test('Hailuo 2.3 prompt states its real 6-second timing', () => {
  const out = buildBurstPromptForModel('hailuo-2.3-fal', input);
  assert.match(out.prompt, /Create a 6-second BURST FRAME/);
  assert.match(out.prompt, /20 distinct static shots in 6 seconds, approximately 0\.3 seconds each/);
  assert.equal(checkBurstFramePrompt(out.prompt).ok, true);
});

test('models without a limit keep the full specification prompt', () => {
  const out = buildBurstPromptForModel('seedance-2.5-i2v-fal', input);
  assert.equal(out.format, 'full');
  assert.match(out.prompt, /^\[01\] /m);
  assert.match(out.prompt, /in 5 seconds, approximately 0\.25 seconds each/);
  assert.equal(out.params.promptLimit, undefined);
});

test('MachGen MiniMax request for a burst: I2V, 5 s, audio off, no prompt enhancement', () => {
  const prompt = buildBurstPromptForModel('machgen-minimax-h3-turbo', input).prompt;
  const { input: request, duration } = buildMachgenVideoInput('MiniMax-H3-Turbo', prompt, { duration: 5, aspectRatio: '16:9', audio: false, enhancePrompt: false }, { startUrls: ['@input/start.png'] });
  assert.equal(duration, 5);
  assert.equal(request.task_type, 'I2V');
  assert.equal(request.enhance_prompt, false);
  assert.deepEqual(request.video_config, { duration_secs: 5, height: 768, aspect_ratio: '16:9', fps: 24, audio: false });
  assert.equal(request.prompt, prompt);
});
