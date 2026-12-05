import test from 'node:test';
import assert from 'node:assert/strict';

import { createSetDesignBus } from './bus.ts';
import { createAnimationPlayer } from './animationPlayer.ts';
import { createDefaultSetDesignState } from './sceneModel.ts';
import { toBlenderLocation } from './coords.ts';
import type { SetDesignState } from '../types';

const setup = (projectFps = 25) => {
  let scene: SetDesignState = {
    ...createDefaultSetDesignState(),
    assets: [{ id: 'box', name: 'Würfel', kind: 'primitive', primitive: 'box', position: { x: 0, y: 0.5, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }],
  };
  let n = 0;
  const bus = createSetDesignBus({ makeId: (p) => `${p}-${++n}` });
  bus.attachHost({ getScene: () => scene, setScene: (next) => { scene = next; } });
  let now = 0;
  const queue: Array<() => void> = [];
  const clock = { now: () => now, schedule: (fn: () => void) => { queue.push(fn); return queue.length; }, cancel: () => { queue.length = 0; } };
  const player = createAnimationPlayer(bus, { clock, projectFps: () => projectFps });
  player.attach();
  const advance = (ms: number) => { now += ms; const fn = queue.shift(); fn?.(); };
  return { bus, player, advance, scene: () => scene };
};

const z = (scene: SetDesignState) => toBlenderLocation(scene.assets[0].position).z;

test('key insert uses the playhead and project fps; seeking writes the pose', () => {
  const { bus, player, scene } = setup(25);
  bus.run('select.set', { objects: ['box'] });
  player.seek(1);
  bus.run('anim.key_insert', { paths: ['location'] });
  player.seek(50);
  bus.run('anim.key_set', { object: 'box', path: 'location', axis: 'z', value: 3, interpolation: 'linear' });
  bus.run('anim.interpolation', { all: true, interpolation: 'linear' });
  assert.equal(scene().animation?.fps, 25);
  assert.equal(scene().animation?.frameEnd, 120);
  player.seek(1);
  assert.ok(Math.abs(z(scene()) - 0.5) < 1e-6);
  player.seek(50);
  assert.ok(Math.abs(z(scene()) - 3) < 1e-6);
  // Seek clamps to the frame range; key jumps.
  player.seek(10_000);
  assert.equal(player.getState().frame, 120);
  assert.equal(player.jumpKey(-1), 50);
  assert.equal(player.jumpKey(-1), 1);
});

test('playback advances in real time, loops, and only bakes when it stops', () => {
  const { bus, player, advance, scene } = setup(24);
  bus.run('anim.key_set', { object: 'box', path: 'location', axis: 'z', frame: 1, value: 0, interpolation: 'linear' });
  bus.run('anim.key_set', { object: 'box', path: 'location', axis: 'z', frame: 25, value: 2.4, interpolation: 'linear' });
  bus.run('anim.settings', { frameStart: 1, frameEnd: 25 });
  player.seek(1);
  const stored = scene();
  player.play();
  advance(500); // 12 frames at 24 fps
  assert.equal(player.getState().frame, 13);
  assert.equal(scene(), stored, 'no project writes while playing');
  assert.ok(Math.abs(z(player.displayScene(scene())) - 1.2) < 1e-6);
  advance(1000); // past frame 25: loops
  assert.ok(player.getState().frame < 25 && player.getState().playing);
  player.pause();
  assert.equal(player.getState().playing, false);
  assert.ok(Math.abs(z(scene()) - (player.getState().frame - 1) * 0.1) < 1e-6);
  player.setLoop(false);
  player.play();
  advance(5000);
  assert.equal(player.getState().playing, false);
  assert.equal(player.getState().frame, 25);
});

test('auto-key keys edits of animated properties at the playhead', () => {
  const { bus, player, scene } = setup(24);
  bus.run('anim.key_set', { object: 'box', path: 'location', axis: 'z', frame: 1, value: 0.5 });
  player.seek(30);
  bus.run('object.transform', { object: 'box', location: [0, 0, 2] });
  const channel = scene().animation!.channels.find((c) => c.path === 'location' && c.index === 2)!;
  assert.deepEqual(channel.keys.map((k) => k.frame), [1, 30]);
  // Not animated yet: rotation is not keyed in "available" mode.
  bus.run('object.transform', { object: 'box', rotation: [0, 0, 45] });
  assert.equal(scene().animation!.channels.some((c) => c.path === 'rotation'), false);
  // Undo removes the transform and its auto key together.
  bus.undo(); bus.undo();
  assert.deepEqual(scene().animation!.channels.find((c) => c.path === 'location' && c.index === 2)!.keys.map((k) => k.frame), [1]);
  player.setAutoKey('off');
  bus.run('object.transform', { object: 'box', location: [0, 0, 1] });
  assert.equal(scene().animation!.channels[0].keys.length, 1);
});

test('auto-keyed rotations stay continuous (no spin back through 0)', () => {
  const { bus, player, scene } = setup(24);
  bus.run('anim.key_set', { object: 'box', path: 'rotation', axis: 'z', frame: 1, value: 0 });
  player.seek(24);
  bus.run('object.transform', { object: 'box', rotation: [0, 0, 90] });
  player.seek(48);
  bus.run('object.transform', { object: 'box', rotation: [0, 0, 180] });
  player.seek(72);
  bus.run('object.transform', { object: 'box', rotation: [0, 0, -90] });
  const channel = scene().animation!.channels.find((c) => c.path === 'rotation' && c.index === 2)!;
  assert.deepEqual(channel.keys.map((k) => Math.round(k.value)), [0, 90, 180, 270]);
});
