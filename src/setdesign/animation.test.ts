import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyAnimation,
  applyEasing,
  channelId,
  copyKeys,
  createAnimation,
  deleteKeys,
  evaluateChannel,
  insertKey,
  keyObject,
  keysOf,
  moveKeys,
  normalizeAnimation,
  pasteKeys,
  setHandle,
  setInterpolation,
} from './animation.ts';
import { createDefaultSetDesignState } from './sceneModel.ts';
import { toBlenderLocation } from './coords.ts';
import type { SetDesignState } from '../types';

const close = (actual: number | null, expected: number, eps = 1e-3) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < eps, `expected ${expected}, got ${actual}`);

const sceneWithBox = (): SetDesignState => ({
  ...createDefaultSetDesignState(),
  assets: [{ id: 'box', name: 'Würfel', kind: 'primitive', primitive: 'box', position: { x: 0, y: 0.5, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }],
});

const twoKeys = (interpolation: 'constant' | 'linear' | 'bezier' = 'bezier') => {
  let anim = createAnimation(24);
  anim = insertKey(anim, { target: 'box', path: 'location', index: 2, frame: 1, value: 0, interpolation });
  anim = insertKey(anim, { target: 'box', path: 'location', index: 2, frame: 25, value: 2, interpolation });
  return anim;
};
const zChannel = 'box|location|2';

test('linear, constant and bezier interpolation', () => {
  const linear = twoKeys('linear').channels[0];
  close(evaluateChannel(linear, 13), 1);
  const constant = twoKeys('constant').channels[0];
  close(evaluateChannel(constant, 24.9), 0);
  close(evaluateChannel(constant, 25), 2);
  const bezier = twoKeys('bezier').channels[0];
  // Auto-clamped end keys are flat: symmetric S-curve, half way at the middle, slow at the start.
  close(evaluateChannel(bezier, 13), 1);
  assert.ok(evaluateChannel(bezier, 4)! < 0.25 * 2 * (3 / 24) + 0.2);
  // Constant extrapolation outside the keys.
  close(evaluateChannel(bezier, -10), 0);
  close(evaluateChannel(bezier, 100), 2);
});

test('auto-clamped handles do not overshoot a monotonic curve', () => {
  let anim = createAnimation();
  for (const [frame, value] of [[1, 0], [10, 1], [12, 5], [30, 5.2]]) anim = insertKey(anim, { target: 'box', path: 'location', index: 0, frame, value });
  const channel = anim.channels[0];
  let prev = -Infinity;
  for (let f = 1; f <= 30; f += 0.25) {
    const v = evaluateChannel(channel, f)!;
    assert.ok(v >= prev - 1e-9, `curve must not go backwards at ${f}`);
    assert.ok(v <= 5.2 + 1e-9);
    prev = v;
  }
});

test('easing presets shape the segment and free handles survive recompute', () => {
  const eased = applyEasing(twoKeys(), [{ channel: zChannel, frame: 1 }], 'ease_in').anim;
  const [a, b] = eased.channels[0].keys;
  assert.equal(a.handleRightType, 'free');
  assert.equal(b.handleLeftType, 'free');
  close(a.handleRight.frame, 1 + 0.42 * 24);
  close(b.handleLeft.frame, 25);
  // Ease in: slow start, value at 25 % time is well below 25 % of the way.
  assert.ok(evaluateChannel(eased.channels[0], 7)! < 0.3);
  const linear = applyEasing(twoKeys(), keysOf(twoKeys()), 'linear').anim;
  close(evaluateChannel(linear.channels[0], 7), 0.5);
  assert.throws(() => applyEasing(twoKeys(), [], 'nope'), /easing must be one of/);
});

test('moving a handle makes aligned tangents and keeps the opposite handle on the line', () => {
  let anim = createAnimation();
  for (const [frame, value] of [[1, 0], [11, 1], [21, 0]]) anim = insertKey(anim, { target: 'box', path: 'location', index: 0, frame, value });
  const next = setHandle(anim, { channel: 'box|location|0', frame: 11 }, 'right', { frame: 14, value: 2 });
  const key = next.channels[0].keys[1];
  assert.equal(key.handleRightType, 'aligned');
  assert.equal(key.handleLeftType, 'aligned');
  // Opposite handle points the other way along the same line.
  const sr = (key.handleRight.value - key.value) / (key.handleRight.frame - key.frame);
  const sl = (key.handleLeft.value - key.value) / (key.handleLeft.frame - key.frame);
  close(sl, sr);
  assert.ok(key.handleLeft.frame < key.frame);
});

test('move, delete, interpolation and copy/paste of keys', () => {
  let anim = twoKeys();
  anim = moveKeys(anim, [{ channel: zChannel, frame: 25 }], 5, 1).anim;
  assert.deepEqual(anim.channels[0].keys.map((k) => [k.frame, k.value]), [[1, 0], [30, 3]]);
  anim = setInterpolation(anim, [{ channel: zChannel, frame: 1 }], 'constant').anim;
  close(evaluateChannel(anim.channels[0], 29), 0);
  const clip = copyKeys(anim, keysOf(anim));
  const pasted = pasteKeys(anim, clip, 50);
  assert.deepEqual(pasted.anim.channels[0].keys.map((k) => k.frame), [1, 30, 50, 79]);
  // Paste onto another object: same property and axis.
  const other = pasteKeys(anim, clip, 1, 'cam');
  assert.ok(other.anim.channels.some((c) => channelId(c) === 'cam|location|2'));
  const deleted = deleteKeys(anim, keysOf(anim)).anim;
  assert.equal(deleted.channels.length, 0);
});

test('applyAnimation writes Blender-convention values back into three.js storage', () => {
  const scene = { ...sceneWithBox(), animation: twoKeys('linear') };
  const at = applyAnimation(scene, 13);
  // Blender Z (up) is three.js Y.
  close(at.assets[0].position.y, 1);
  close(toBlenderLocation(at.assets[0].position).z, 1);
  // Unanimated components keep their stored value; the input scene is untouched.
  close(at.assets[0].position.x, 0);
  assert.equal(scene.assets[0].position.y, 0.5);
  // No animation: same object.
  const plain = sceneWithBox();
  assert.equal(applyAnimation(plain, 5), plain);
});

test('keyObject keys location, rotation and scale; camera lens animates', () => {
  const scene = sceneWithBox();
  const cam = scene.cameras![0];
  let anim = keyObject(scene, createAnimation(), 'box', null, 1).anim;
  assert.equal(anim.channels.length, 9);
  anim = keyObject(scene, anim, cam.id, ['lens'], 1).anim;
  anim = insertKey(anim, { target: cam.id, path: 'lens', frame: 49, value: cam.lensMm * 2 });
  const later = applyAnimation({ ...scene, animation: anim }, 49);
  close(later.cameras![0].lensMm, cam.lensMm * 2);
  assert.throws(() => keyObject(scene, anim, 'box', ['lens'], 1), /has no lens/);
});

test('normalizeAnimation repairs hostile input', () => {
  const anim = normalizeAnimation({
    fps: 'x',
    frameStart: 10,
    frameEnd: 2,
    channels: [
      { target: 'box', path: 'location', index: 7, keys: [{ frame: 5, value: 1 }, { frame: 'a', value: 2 }, { frame: 5, value: 3 }] },
      { target: 'box', path: 'evil', keys: [{ frame: 1, value: 1 }] },
      null,
    ],
  });
  assert.equal(anim.fps, 24);
  assert.equal(anim.frameEnd, 11);
  assert.equal(anim.channels.length, 1);
  assert.equal(anim.channels[0].index, 2);
  assert.deepEqual(anim.channels[0].keys.map((k) => [k.frame, k.value]), [[5, 3]]);
});
