import test from 'node:test';
import assert from 'node:assert/strict';

import { applyMove, buildPrevisFromStoryboard, cameraAt, cameraForShot, detectAction, detectMove, detectShotSize, estimateDuration, layoutActors, sceneDuration, shotAtTime } from './staging.ts';

test('shot sizes from text', () => {
  assert.equal(detectShotSize('Extreme close-up on her eyes'), 'ECU');
  assert.equal(detectShotSize('Close-up of Mara'), 'CU');
  assert.equal(detectShotSize('MCU, Jonas listens'), 'MCU');
  assert.equal(detectShotSize('Wide shot of the kitchen'), 'WS');
  assert.equal(detectShotSize('Aerial establishing of the village'), 'EWS');
  assert.equal(detectShotSize('Mara pours coffee'), 'MS');
});

test('actions and moves from text', () => {
  assert.equal(detectAction('Mara walks to the window', false), 'walk');
  assert.equal(detectAction('He punches the guard', false), 'punch');
  assert.equal(detectAction('She sits down', false), 'sit');
  assert.equal(detectAction('Quiet beat', true), 'talk');
  assert.equal(detectMove('Slow dolly-in on Jonas'), 'push');
  assert.equal(detectMove('Pull back to reveal the room'), 'pull');
  assert.equal(detectMove('Static two-shot'), 'static');
});

test('durations follow dialogue length', () => {
  assert.equal(estimateDuration(undefined, 'idle'), 2.5);
  assert.ok(estimateDuration('This is a fairly long line of dialogue that takes a while to say', 'talk') > 4);
  assert.equal(estimateDuration(undefined, 'walk'), 4);
});

test('two actors face each other on the line; singles mirror for shot/reverse shot', () => {
  const [a, b] = layoutActors([{ name: 'A' }, { name: 'B' }], (p) => p);
  assert.equal(a.yaw, 90);
  assert.equal(b.yaw, -90);
  const onA = cameraForShot('CU', 'eye', [a], [b]);
  const onB = cameraForShot('CU', 'eye', [b], [a]);
  // Both cameras on the same side of the line (+z), on opposite sides of centre in x.
  assert.ok(onA.position[2] > 0 && onB.position[2] > 0);
  assert.ok(onA.position[0] > a.position[0]);
  assert.ok(onB.position[0] < b.position[0]);
  // A close-up is closer than a wide shot.
  const wide = cameraForShot('WS', 'eye', [a, b], []);
  assert.ok(Math.hypot(wide.position[0], wide.position[2]) > Math.hypot(onA.position[0] - a.position[0], onA.position[2]));
});

test('push-in ends closer than it starts', () => {
  const start = { position: [0, 1.6, 4] as [number, number, number], target: [0, 1.6, 0] as [number, number, number], fov: 35 };
  const end = applyMove(start, 'push');
  assert.ok(end.position[2] < start.position[2]);
  assert.deepEqual(cameraAt({ cameraStart: start, cameraEnd: end } as never, 0).position, start.position);
});

test('storyboard → scenes with actors, shots, walk continuity and timing', () => {
  const state = buildPrevisFromStoryboard([
    { shot: 1, sceneNumber: 1, sceneSlugline: 'INT. KITCHEN - NIGHT', description: 'Wide shot, Mara and Jonas at the table', characters: ['Mara', 'Jonas'] },
    { shot: 2, sceneNumber: 1, description: 'Close-up Mara', characters: ['Mara'], voiceoverText: 'Take it.', voiceCharacterId: 'r1' },
    { shot: 3, sceneNumber: 1, description: 'Jonas walks to the door', characters: ['Jonas'] },
    { shot: 4, sceneNumber: 2, sceneSlugline: 'EXT. STREET - DAY', description: 'Mara runs', characters: ['Mara'] },
  ], [{ id: 'r1', name: 'Mara', type: 'character' }, { id: 'r2', name: 'Jonas', type: 'character' }]);
  assert.equal(state.scenes.length, 2);
  const [kitchen, street] = state.scenes;
  assert.equal(kitchen.location.kind, 'interior');
  assert.equal(street.location.kind, 'exterior');
  assert.equal(kitchen.actors.length, 2);
  assert.equal(kitchen.shots[0].size, 'WS');
  assert.equal(kitchen.shots[1].size, 'CU');
  const maraBeat = kitchen.shots[1].beats.find((b) => b.actorId === kitchen.actors.find((a) => a.name === 'Mara')!.id)!;
  assert.equal(maraBeat.action, 'talk');
  const walk = kitchen.shots[2].beats.find((b) => b.action === 'walk')!;
  assert.ok(walk.from && walk.to);
  assert.ok(sceneDuration(kitchen) > 6);
  assert.equal(shotAtTime(kitchen, 0)!.index, 0);
  assert.equal(shotAtTime(kitchen, sceneDuration(kitchen) + 5)!.index, 2);
});
