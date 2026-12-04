import test from 'node:test';
import assert from 'node:assert/strict';

import type { ShotPrompt } from '../types';
import {
  applyBurstStills,
  buildSceneBurstShots,
  burstShotNaming,
  coverageLineForShot,
  defaultBurstSource,
  listBurstScenes,
  sceneCoverageLines,
  sceneShots,
  type BurstStill,
} from './burstStoryboard.ts';
import { BURST_SHOT_LIBRARY, buildBurstFramePrompt, checkBurstFramePrompt } from './burstFrame.ts';

const shot = (n: number, scene: number, sceneShot: number, extra: Partial<ShotPrompt> = {}): ShotPrompt => ({
  shot: n, sceneNumber: scene, sceneShotNumber: sceneShot, shotLabel: `${scene}.${sceneShot}`, prompt: '', description: '', characters: ['Mara'], environment: 'Kitchen', ...extra,
});

const board = (): ShotPrompt[] => [
  shot(1, 1, 1, { imageUrl: 'data:image/png;base64,S1' }),
  shot(2, 2, 1, { description: 'Wide establishing shot of the kitchen at night', shotTypePresetId: 'wide', imageUrl: 'data:image/png;base64,EST' }),
  shot(3, 2, 2, { description: 'Close-up: Mara grips the cup', shotTypePresetId: 'closeup' }),
  shot(4, 2, 3, { description: 'Over-the-shoulder reverse on Tom from camera-right', imageUrl: 'data:image/png;base64,OLD', imageVersions: ['data:image/png;base64,OLD'] }),
  shot(5, 2, 4, { description: 'Insert of the letter on the table' }),
  shot(6, 3, 1, {}),
];

const stills: BurstStill[] = Array.from({ length: 20 }, (_, i) => ({
  index: i + 1,
  time: i * 0.25 + 0.125,
  url: `data:image/jpeg;base64,STILL${i + 1}`,
  mediaId: `still-${i + 1}`,
  line: BURST_SHOT_LIBRARY.person[i],
}));

test('scene shots, listing and default source (establishing shot with a frame)', () => {
  const shots = board();
  assert.deepEqual(sceneShots(shots, 2).map((s) => s.shot), [2, 3, 4, 5]);
  assert.equal(defaultBurstSource(shots, 2)?.shot, 2);
  assert.equal(defaultBurstSource(shots, 3), null, 'no framed shot');
  const withoutWide = shots.map((s) => (s.shot === 2 ? { ...s, imageUrl: undefined, imageVersions: [] } : s));
  assert.equal(defaultBurstSource(withoutWide, 2)?.shot, 4, 'falls back to the first framed shot');
  const scenes = listBurstScenes(shots, [{ sceneNumber: 4, slugline: 'EXT. ROOF' }]);
  assert.deepEqual(scenes.map((s) => [s.sceneNumber, s.shotCount, s.emptyCount]), [[1, 1, 0], [2, 4, 2], [3, 1, 1], [4, 0, 0]]);
});

test('coverage lines carry framing and angle only, never the story action', () => {
  const shots = board();
  assert.equal(coverageLineForShot(shots[2]), 'Tight close-up of the subject');
  assert.equal(coverageLineForShot(shots[3]), 'Over-the-shoulder reverse view inside the visible set from camera-right');
  assert.equal(coverageLineForShot(shots[4]), 'Insert detail of a visible prop');
  const lines = sceneCoverageLines(shots, 2, 2);
  assert.equal(lines.length, 3);
  for (const line of lines) assert.doesNotMatch(line, /grips|Mara|letter/);
});

test('scene shot list: [01] = start frame, then planned coverage in order, then missing coverage, 20 lines', () => {
  const planned = sceneCoverageLines(board(), 2, 2);
  const shots = buildSceneBurstShots(planned);
  assert.equal(shots.length, 20);
  assert.equal(shots[0], BURST_SHOT_LIBRARY.person[0]);
  assert.deepEqual(shots.slice(1, 4), planned);
  assert.equal(new Set(shots).size, 20, 'no duplicates');
  const prompt = buildBurstFramePrompt({ continuity: 'a woman at a kitchen table', style: 'Night, practical light.', shots });
  assert.deepEqual(checkBurstFramePrompt(prompt).problems, []);
  // Long scenes are capped at 20 lines.
  assert.equal(buildSceneBurstShots(Array.from({ length: 30 }, (_, i) => `Medium shot ${i}`)).length, 20);
});

test('auto naming from a burst line', () => {
  assert.equal(burstShotNaming(2, BURST_SHOT_LIBRARY.person[1]).label, '[02] medium from camera-left');
  assert.equal(burstShotNaming(7, 'Medium close-up from camera-left, still, locked frame.').label, '[07] medium close-up from camera-left');
  const ecu = burstShotNaming(5, BURST_SHOT_LIBRARY.person[4]);
  assert.equal(ecu.label, '[05] extreme close-up');
  assert.equal(ecu.shotTypePresetId, 'extreme_closeup');
  assert.equal(burstShotNaming(9, BURST_SHOT_LIBRARY.person[8]).shotTypePresetId, 'ots');
});

test('fillEmpty fills only empty frames, in screen order', () => {
  const before = board();
  const result = applyBurstStills(before, 2, stills, { fillEmpty: [4, 6, 9] }, { modelLabel: 'Seedance', sourceShot: 2, jobId: 'job1' });
  assert.deepEqual(result.changes, [{ kind: 'filled', shot: 3, still: 4 }, { kind: 'filled', shot: 5, still: 6 }]);
  assert.deepEqual(result.skipped, [{ still: 9, reason: 'Scene 2 has no empty frame left.' }]);
  const byShot = new Map(result.shotPrompts.map((s) => [s.shot, s]));
  assert.equal(byShot.get(3)!.imageUrl, stills[3].url);
  assert.equal(byShot.get(3)!.generatedBy, 'Burst Frame');
  assert.match(byShot.get(3)!.analysisNotes!.at(-1)!, /^Burst Frame: still \[04\] at 0\.88 s · Seedance · source shot 2 · job1/);
  assert.equal(byShot.get(4)!.imageUrl, 'data:image/png;base64,OLD', 'framed shot untouched');
  assert.equal(byShot.get(2)!.imageUrl, 'data:image/png;base64,EST');
  assert.equal(result.shotPrompts.length, before.length);
  assert.deepEqual(result.shotPrompts.map((s) => s.shot), before.map((s) => s.shot), 'numbers unchanged');
  assert.equal(before[2].imageUrl, undefined, 'input not mutated');
});

test('a framed shot is only replaced with replace: true, and the old frame stays a version', () => {
  const skipped = applyBurstStills(board(), 2, stills, { assignments: [{ still: 9, shot: 4 }] });
  assert.equal(skipped.changes.length, 0);
  assert.match(skipped.skipped[0].reason, /already has a frame; pass replace: true/);
  const replaced = applyBurstStills(board(), 2, stills, { assignments: [{ still: 9, shot: 4, replace: true }] });
  assert.deepEqual(replaced.changes, [{ kind: 'replaced', shot: 4, still: 9 }]);
  const target = replaced.shotPrompts.find((s) => s.shot === 4)!;
  assert.equal(target.imageUrl, stills[8].url);
  assert.deepEqual(target.imageVersions, ['data:image/png;base64,OLD', stills[8].url]);
  assert.equal(target.selectedVersionIndex, 1);
});

test('assignments outside the scene, reused stills and reused shots are skipped', () => {
  const result = applyBurstStills(board(), 2, stills, {
    assignments: [{ still: 1, shot: 6 }, { still: 2, shot: 3 }, { still: 3, shot: 3 }, { still: 42, shot: 5 }],
    fillEmpty: [2],
  });
  assert.deepEqual(result.changes, [{ kind: 'filled', shot: 3, still: 2 }]);
  assert.deepEqual(result.skipped.map((s) => s.reason), [
    'Shot 6 is not in scene 2.',
    'Shot already got a still.',
    'No such still.',
    'Still already used.',
  ]);
  // The still that could not be used leaves the empty shot 5 empty.
  assert.equal(result.shotPrompts.find((s) => s.shot === 5)!.imageUrl, undefined);
});

test('createShots adds named shots after the scene with free numbers; existing numbers never change', () => {
  const before = board();
  const result = applyBurstStills(before, 2, stills, { createShots: [5, 9] });
  assert.deepEqual(result.shotPrompts.map((s) => s.shot), [1, 2, 3, 4, 5, 7, 8, 6]);
  const created = result.shotPrompts.filter((s) => s.shot >= 7);
  assert.deepEqual(created.map((s) => [s.sceneNumber, s.sceneShotNumber, s.shotLabel]), [[2, 5, '2.5'], [2, 6, '2.6']]);
  assert.match(created[0].description, /^\[05\] extreme close-up — Extreme close-up of the eyes/);
  assert.equal(created[0].shotTypePresetId, 'extreme_closeup');
  assert.equal(created[0].imageUrl, stills[4].url);
  assert.deepEqual(created[0].characters, ['Mara']);
  assert.deepEqual(result.changes.map((c) => c.kind), ['created', 'created']);
  assert.equal((result.changes[0] as { label: string }).label, '[05] extreme close-up');
  for (const original of before) {
    const after = result.shotPrompts.find((s) => s.shot === original.shot)!;
    assert.equal(after.imageUrl, original.imageUrl, `shot ${original.shot} unchanged`);
  }
});

test('an unknown scene without shots is rejected unless new shots are created', () => {
  assert.throws(() => applyBurstStills(board(), 9, stills, { fillEmpty: [1] }), /Scene 9 has no storyboard shots/);
  const result = applyBurstStills(board(), 9, stills, { createShots: [1] });
  assert.equal(result.shotPrompts.at(-1)!.sceneNumber, 9);
  assert.equal(result.shotPrompts.at(-1)!.shotLabel, '9.1');
});

test('short (MiniMax) shot lines are named too', () => {
  assert.equal(burstShotNaming(16, 'Set sharp, subject soft in front').label, '[16] focus pull frame');
  assert.equal(burstShotNaming(2, 'Three-quarter left, eye level').label, '[02] medium from camera-left');
  assert.equal(burstShotNaming(11, 'Macro of the wardrobe fabric').shotTypePresetId, 'extreme_closeup');
});
