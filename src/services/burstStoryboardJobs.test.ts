import test from 'node:test';
import assert from 'node:assert/strict';

import type { MediaItem } from '../types';
import { cancelBurstJob, getBurstJob, prepareBurstPrompt, resetBurstJobs, startBurstSceneJob, waitForBurstJob, type BurstJobDeps } from './burstStoryboardJobs.ts';
import { fixedSegments } from './burstCuts.ts';

const ANALYSIS = JSON.stringify({
  subjectKind: 'person',
  continuity: 'woman in a red coat at a kitchen table, mug in front of her',
  style: 'Night, warm practical light from a pendant lamp, photorealistic.',
  aspectRatio: '16:9',
  shots: Array.from({ length: 20 }, (_, i) => `Camera setup ${i + 1} at eye level`),
});

/** Fake providers: nothing leaves the process, nothing costs credits. */
const fakeDeps = (overrides: Partial<BurstJobDeps> = {}) => {
  const calls: Array<{ step: string; detail?: unknown }> = [];
  const media: MediaItem[] = [];
  const deps: BurstJobDeps = {
    loadImage: async (url) => { calls.push({ step: 'load', detail: url }); return { base64: 'AAA', mimeType: 'image/png', width: 1920, height: 1080 }; },
    analyze: async (instruction) => { calls.push({ step: 'analyze', detail: instruction }); return ANALYSIS; },
    generate: async (modelId, prompt, _image, params) => {
      calls.push({ step: 'generate', detail: { modelId, prompt, params } });
      return { id: 'video-1', name: 'burst.mp4', type: 'video', url: 'blob:burst', source: 'generated', duration: params.durationSeconds };
    },
    split: async (_url, { durationSeconds, shotCount }) => {
      calls.push({ step: 'split', detail: { durationSeconds, shotCount } });
      const segments = fixedSegments(durationSeconds, shotCount);
      return {
        split: { method: 'detected', segments, cuts: segments.slice(1).map((s) => s.start), expectedCuts: 19, note: '19 hard cuts detected.' },
        stills: segments.map((s, i) => ({ index: i + 1, time: (s.start + s.end) / 2, url: `data:image/jpeg;base64,S${i + 1}` })),
      };
    },
    addMedia: (items) => { media.push(...items); },
    ...overrides,
  };
  return { deps, calls, media };
};

const request = {
  sceneNumber: 2,
  sceneSlugline: 'INT. KITCHEN - NIGHT',
  sceneText: 'Mara waits.',
  sourceShot: 4,
  sourceUrl: 'data:image/png;base64,EST',
  modelId: 'seedance-2.5-i2v-fal',
  plannedLines: ['Tight close-up of the subject', 'Insert detail of a visible prop'],
  analyze: true,
};

test('job: analyse → prompt → generate → split → media with provenance; shots untouched', async () => {
  resetBurstJobs();
  const { deps, calls, media } = fakeDeps();
  const job = startBurstSceneJob(request, deps);
  assert.equal(job.status, 'analyzing');
  const done = await waitForBurstJob(job.id, 2000);
  assert.equal(done.status, 'ready', done.error);
  assert.deepEqual(calls.map((c) => c.step), ['load', 'analyze', 'generate', 'split']);
  assert.match(String(calls[1].detail), /Tight close-up of the subject; 3\) Insert detail/);
  const gen = calls[2].detail as { prompt: string; params: { durationSeconds: number; audio: boolean; aspectRatio: string } };
  assert.equal(gen.params.durationSeconds, 5);
  assert.equal(gen.params.audio, false);
  assert.equal(gen.params.aspectRatio, '16:9');
  assert.match(gen.prompt, /woman in a red coat/);
  assert.match(gen.prompt, /^\[07\] Camera setup 7 at eye level, still, locked frame\.$/m);
  assert.equal(done.check.ok, true);
  assert.equal(done.stills.length, 20);
  assert.equal(done.stills[6].line, 'Camera setup 7 at eye level');
  assert.equal(media.length, 21);
  const video = media[0];
  assert.equal(video.provenance?.kind, 'burst-frame');
  assert.equal(video.provenance?.prompt, gen.prompt);
  assert.match(video.generatedBy!, /^Burst Frame \(Seedance 2\.5 I2V/);
  const still = media[7];
  assert.equal(still.type, 'image');
  assert.deepEqual(
    { job: still.provenance?.jobId, idx: still.provenance?.stillIndex, video: still.provenance?.videoMediaId, src: still.provenance?.sourceShot },
    { job: job.id, idx: 7, video: 'video-1', src: 4 },
  );
});

test('job on MiniMax Hailuo: 6 s, ≤ 2000 characters, warnings explain both', async () => {
  resetBurstJobs();
  const { deps, calls } = fakeDeps();
  const job = startBurstSceneJob({ ...request, modelId: 'hailuo-2.3-fal' }, deps);
  const done = await waitForBurstJob(job.id, 2000);
  assert.equal(done.status, 'ready', done.error);
  const gen = calls.find((c) => c.step === 'generate')!.detail as { prompt: string; params: { durationSeconds: number } };
  assert.equal(gen.params.durationSeconds, 6);
  assert.ok(gen.prompt.length <= 2000);
  assert.match(gen.prompt, /^\[Static shot\]/);
  assert.equal((calls.find((c) => c.step === 'split')!.detail as { durationSeconds: number }).durationSeconds, 6);
  assert.ok(done.warnings.some((w) => /no 5 s option: the burst runs 6 s/.test(w)));
});

test('analysis failure falls back to the scene coverage list', async () => {
  resetBurstJobs();
  const { deps, calls } = fakeDeps({ analyze: async () => { throw new Error('no Gemini key'); } });
  const done = await waitForBurstJob(startBurstSceneJob(request, deps).id, 2000);
  assert.equal(done.status, 'ready');
  assert.ok(done.warnings.some((w) => /Image analysis failed \(no Gemini key\)/.test(w)));
  const prompt = (calls.find((c) => c.step === 'generate')!.detail as { prompt: string }).prompt;
  assert.match(prompt, /^\[02\] Tight close-up of the subject, still, locked frame\.$/m);
});

test('given continuity skips the analysis; fixed slicing is reported', async () => {
  resetBurstJobs();
  const { deps, calls } = fakeDeps({
    split: async (_url, { durationSeconds, shotCount }) => {
      const segments = fixedSegments(durationSeconds, shotCount);
      return { split: { method: 'fixed', segments, cuts: [1, 2], expectedCuts: 19, note: 'Detection found 2 cuts instead of 19; sliced into 20 equal parts of 0.25 s.' }, stills: segments.map((s, i) => ({ index: i + 1, time: s.start, url: `u${i}` })) };
    },
  });
  const done = await waitForBurstJob(startBurstSceneJob({ ...request, continuity: 'a red chair' }, deps).id, 2000);
  assert.ok(!calls.some((c) => c.step === 'analyze'));
  assert.equal(done.split?.method, 'fixed');
  assert.ok(done.warnings.some((w) => /found 2 cuts/.test(w)));
});

test('cancel discards the result: no media, status cancelled', async () => {
  resetBurstJobs();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { deps, media, calls } = fakeDeps({
    generate: async () => { await gate; return { id: 'v', name: 'v.mp4', type: 'video', url: 'blob:v', source: 'generated' }; },
  });
  const job = startBurstSceneJob({ ...request, analyze: false }, deps);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(getBurstJob(job.id)?.status, 'generating');
  assert.equal(cancelBurstJob(job.id)?.status, 'cancelled');
  release();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(getBurstJob(job.id)?.status, 'cancelled');
  assert.equal(media.length, 0);
  assert.ok(!calls.some((c) => c.step === 'split'));
});

test('provider errors fail the job; an over-long edited prompt is refused before spending', async () => {
  resetBurstJobs();
  const failing = fakeDeps({ generate: async () => { throw new Error('fal (402): insufficient balance'); } });
  const failed = await waitForBurstJob(startBurstSceneJob({ ...request, analyze: false }, failing.deps).id, 2000);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error!, /insufficient balance/);

  const tooLong = fakeDeps();
  const edited = `${'x'.repeat(2100)}\n${Array.from({ length: 20 }, (_, i) => `#${String(i + 1).padStart(2, '0')} A, still, locked frame.`).join('\n')}`;
  const refused = await waitForBurstJob(startBurstSceneJob({ ...request, modelId: 'machgen-minimax-h3-turbo', analyze: false, promptOverride: edited }, tooLong.deps).id, 2000);
  assert.equal(refused.status, 'failed');
  assert.match(refused.error!, /allows 2000/);
  assert.ok(!tooLong.calls.some((c) => c.step === 'generate'), 'nothing was sent to the provider');
});

test('prepareBurstPrompt previews without any provider call', () => {
  const prepared = prepareBurstPrompt({ ...request, modelId: 'machgen-minimax-h3' });
  assert.equal(prepared.params.durationSeconds, 5);
  assert.ok(prepared.prompt.length <= 2000);
  assert.equal(prepared.check.ok, true);
  assert.throws(() => startBurstSceneJob({ ...request, modelId: 'unknown' }, fakeDeps().deps), /Unknown Burst Frame model/);
  assert.throws(() => startBurstSceneJob({ ...request, sourceUrl: '' }, fakeDeps().deps), /source frame is required/);
});
