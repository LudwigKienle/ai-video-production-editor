import test from 'node:test';
import assert from 'node:assert/strict';

import { storyboardBurstServices } from './storyboardBurstTools.ts';
import { createMcpHarness, createTestContext } from '../mcpHarness.ts';
import { fixedSegments } from '../../services/burstCuts.ts';
import { resetBurstJobs, type BurstJobDeps } from '../../services/burstStoryboardJobs.ts';
import type { MediaItem, ShotPrompt } from '../../types';

const shot = (n: number, scene: number, sceneShot: number, extra: Partial<ShotPrompt> = {}): ShotPrompt => ({
  shot: n, sceneNumber: scene, sceneShotNumber: sceneShot, shotLabel: `${scene}.${sceneShot}`, prompt: '', description: '', characters: [], environment: null, ...extra,
});

const SHOTS: ShotPrompt[] = [
  shot(1, 1, 1, { description: 'Wide establishing view of the kitchen', shotTypePresetId: 'wide', imageUrl: 'data:image/png;base64,EST' }),
  shot(2, 1, 2, { description: 'Close-up of Mara', shotTypePresetId: 'closeup' }),
  shot(3, 1, 3, { description: 'Reverse on Tom', imageUrl: 'data:image/png;base64,TOM' }),
  shot(4, 1, 4, { description: 'Insert of the letter' }),
];

/** Fake job deps: records what would be sent; no provider, no credits. */
const fakeServices = () => {
  const generated: Array<{ modelId: string; prompt: string; durationSeconds: number; audio: boolean }> = [];
  const createDeps = (addMedia: (items: MediaItem[]) => void): BurstJobDeps => ({
    loadImage: async () => ({ base64: 'AAA', mimeType: 'image/png', width: 1920, height: 1080 }),
    analyze: async () => { throw new Error('analysis must not run when continuity is given'); },
    generate: async (modelId, prompt, _image, params) => {
      generated.push({ modelId, prompt, durationSeconds: params.durationSeconds, audio: params.audio });
      return { id: `video-${generated.length}`, name: 'burst.mp4', type: 'video', url: 'blob:burst', source: 'generated', duration: params.durationSeconds };
    },
    split: async (_url, { durationSeconds, shotCount }) => {
      const segments = fixedSegments(durationSeconds, shotCount);
      return {
        split: { method: 'detected', segments, cuts: segments.slice(1).map((s) => s.start), expectedCuts: 19, note: '19 hard cuts detected.' },
        stills: segments.map((s, i) => ({ index: i + 1, time: (s.start + s.end) / 2, url: `data:image/jpeg;base64,STILL${i + 1}` })),
      };
    },
    addMedia,
  });
  storyboardBurstServices.override({ createDeps, keyStatus: (model) => (model.provider === 'MachGen' ? { ready: false, hint: 'MachGen API key missing' } : { ready: true }) });
  return generated;
};

test('storyboard_burst_* tools: list, prepare (free), scene (paid, confirm), status, apply, cancel', async () => {
  resetBurstJobs();
  const generated = fakeServices();
  const { ctx, state } = createTestContext({
    activeWorkspace: 'PROJECT',
    extras: { shotPrompts: SHOTS, storyBible: { title: 'Test', script: 'INT. KITCHEN - NIGHT\nMara waits for Tom.' } },
  });
  const mcp = await createMcpHarness(ctx);
  try {
    const byName = new Map(mcp.list().map((tool) => [tool.name, tool]));
    for (const name of ['storyboard_burst_models', 'storyboard_burst_scenes', 'storyboard_burst_prepare', 'storyboard_burst_scene', 'storyboard_burst_status', 'storyboard_burst_cancel', 'storyboard_burst_apply']) {
      assert.ok(byName.has(name), `${name} missing`);
    }
    assert.match(byName.get('storyboard_burst_scene')!.description, /^\[KOSTET CREDITS\]/);
    for (const name of ['storyboard_burst_prepare', 'storyboard_burst_apply', 'storyboard_burst_status', 'storyboard_burst_models']) assert.doesNotMatch(byName.get(name)!.description, /KOSTET/);

    const models = await mcp.call('storyboard_burst_models');
    const list = models.models as Array<{ id: string; burstSeconds: number; promptLimit: number | null; keyReady: boolean | null }>;
    const hailuo = list.find((m) => m.id === 'hailuo-2.3-fal')!;
    assert.deepEqual([hailuo.burstSeconds, hailuo.promptLimit], [6, 2000]);
    assert.equal(list.find((m) => m.id === 'machgen-minimax-h3-turbo')!.keyReady, false);

    const scenes = await mcp.call('storyboard_burst_scenes');
    const scene1 = (scenes.scenes as Array<{ sceneNumber: number; defaultSourceShot: number; emptyCount: number }>)[0];
    assert.deepEqual([scene1.sceneNumber, scene1.defaultSourceShot, scene1.emptyCount], [1, 1, 2]);

    const preview = await mcp.call('storyboard_burst_prepare', { sceneNumber: 1, modelId: 'machgen-minimax-h3-turbo', continuity: 'a woman in a red coat at a kitchen table' });
    assert.equal(preview.ok, true);
    assert.equal(preview.sourceShot, 1);
    assert.deepEqual(preview.settings, { durationSeconds: 5, secondsPerShot: 0.25, aspectRatio: '16:9', audio: false, promptLimit: 2000 });
    assert.ok(Number(preview.promptLength) <= 2000);
    assert.equal((preview.check as { ok: boolean }).ok, true);
    assert.deepEqual(preview.plannedCoverage, ['Tight close-up of the subject', 'Over-the-shoulder reverse view inside the visible set', 'Insert detail of a visible prop']);
    assert.equal(generated.length, 0, 'prepare spends nothing');

    const refused = await mcp.call('storyboard_burst_scene', { sceneNumber: 1, continuity: 'x' });
    assert.equal(refused.ok, false);
    assert.match(String(refused.message), /confirm: true/);
    assert.equal(generated.length, 0);

    const badSource = await mcp.call('storyboard_burst_scene', { sceneNumber: 1, sourceShot: 2, confirm: true, continuity: 'x' });
    assert.equal(badSource.ok, false);
    assert.match(String(badSource.message), /Shot 2 has no frame yet/);

    const started = await mcp.call('storyboard_burst_scene', { sceneNumber: 1, modelId: 'minimax-h3-fal', continuity: 'a woman in a red coat at a kitchen table', confirm: true, wait: true });
    assert.equal(started.ok, true, String(started.message));
    assert.equal(started.status, 'ready');
    assert.equal(generated[0].modelId, 'minimax-h3-fal');
    assert.equal(generated[0].durationSeconds, 5);
    assert.equal(generated[0].audio, false);
    assert.ok(generated[0].prompt.length <= 2000);
    assert.equal(state.mediaItems.length, 21, 'video + 20 stills in the media bin');
    assert.equal(state.mediaItems[3].provenance?.kind, 'burst-frame');
    assert.deepEqual((getShots(state)).map((s) => s.imageUrl), SHOTS.map((s) => s.imageUrl), 'starting a burst never touches shots');

    const jobId = String(started.jobId);
    const status = await mcp.call('storyboard_burst_status', { jobId });
    const stills = status.stills as Array<{ still: number; label: string; url?: string; mediaId: string }>;
    assert.equal(stills.length, 20);
    assert.equal(stills[0].url, undefined, 'urls only on request');
    assert.match(stills[1].label, /^\[02\] /);
    assert.equal(((await mcp.call('storyboard_burst_status', { jobId, includeUrls: true })).stills as Array<{ url: string }>)[4].url, 'data:image/jpeg;base64,STILL5');

    const nothing = await mcp.call('storyboard_burst_apply', { jobId });
    assert.equal(nothing.ok, false);

    const applied = await mcp.call('storyboard_burst_apply', { jobId, fillEmpty: [4, 11], assignments: [{ still: 9, shot: 3 }], createShots: [5] });
    assert.equal(applied.ok, true, String(applied.message));
    assert.deepEqual(applied.changes, [
      { kind: 'filled', shot: 2, still: 4 },
      { kind: 'filled', shot: 4, still: 11 },
      { kind: 'created', shot: 5, still: 5, label: '[05] medium from camera-left' },
    ]);
    assert.match(String((applied.skipped as Array<{ reason: string }>)[0].reason), /replace: true/);
    const after = getShots(state);
    assert.equal(after.find((s) => s.shot === 3)!.imageUrl, 'data:image/png;base64,TOM', 'framed shot kept without replace');
    assert.equal(after.find((s) => s.shot === 2)!.imageUrl, 'data:image/jpeg;base64,STILL4');
    assert.equal(after.length, 5);

    const replaced = await mcp.call('storyboard_burst_apply', { jobId, assignments: [{ still: 9, shot: 3, replace: true }] });
    assert.deepEqual(replaced.changes, [{ kind: 'replaced', shot: 3, still: 9 }]);
    assert.deepEqual(getShots(state).find((s) => s.shot === 3)!.imageVersions, ['data:image/png;base64,TOM', 'data:image/jpeg;base64,STILL9']);

    // After a reload the job is gone from memory: stills come back from the media bin provenance.
    resetBurstJobs();
    const fromBin = await mcp.call('storyboard_burst_apply', { jobId, createShots: [12] });
    assert.equal(fromBin.ok, true, String(fromBin.message));
    assert.equal((fromBin.changes as Array<{ kind: string }>)[0].kind, 'created');

    const cancelMissing = await mcp.call('storyboard_burst_cancel', { jobId: 'nope' });
    assert.equal(cancelMissing.ok, false);
  } finally {
    storyboardBurstServices.override(null);
    resetBurstJobs();
    mcp.dispose();
  }
});

const getShots = (state: { extras: Record<string, unknown> }) => state.extras.shotPrompts as ShotPrompt[];
