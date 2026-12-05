import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_REFRAME,
  directionToEquirect,
  equirectToDirection,
  eyeRegion,
  guessStereoLayout,
  lookAtEquirect,
  outputRect,
  reframeLookup,
  renderReframeCpu,
  sampleEquirect,
  viewToWorld,
  worldToView,
  wrapDegrees,
  type FloatImage,
  type Vec3,
} from './sphere.ts';

const close = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b}`);

test('straight ahead is the centre of the equirect, yaw 90° is three quarters across', () => {
  const ahead = directionToEquirect([0, 0, 1]);
  close(ahead.u, 0.5, 1e-12, 'u');
  close(ahead.v, 0.5, 1e-12, 'v');
  const right = directionToEquirect(viewToWorld([0, 0, 1], { yaw: 90, pitch: 0, roll: 0 }));
  close(right.u, 0.75, 1e-12, 'yaw 90 u');
  const up = directionToEquirect(viewToWorld([0, 0, 1], { yaw: 0, pitch: 90, roll: 0 }));
  close(up.v, 0, 1e-9, 'pitch 90 v');
});

test('equirect ↔ direction and view ↔ world round-trip', () => {
  for (const [u, v] of [[0.1, 0.2], [0.5, 0.5], [0.9, 0.7], [0.33, 0.95]]) {
    const back = directionToEquirect(equirectToDirection(u, v));
    close(back.u, u, 1e-9, 'u');
    close(back.v, v, 1e-9, 'v');
  }
  const view = { yaw: 37, pitch: -21, roll: 12 };
  const d: Vec3 = [0.3, -0.4, 0.86];
  const r = viewToWorld(worldToView(d, view), view);
  for (let i = 0; i < 3; i += 1) close(r[i], d[i], 1e-12, `axis ${i}`);
});

test('positive roll turns the camera up vector to the right', () => {
  const up = viewToWorld([0, 1, 0], { yaw: 0, pitch: 0, roll: 30 });
  assert.ok(up[0] > 0.49 && up[1] > 0.86);
});

test('lookAtEquirect centres the reframe on that source point', () => {
  const target = lookAtEquirect(0.8, 0.3);
  const centre = reframeLookup(49.5, 24.5, 100, 50, { ...DEFAULT_REFRAME, ...target, roll: 0 });
  assert.ok(centre);
  close(centre!.u, 0.8, 1e-3, 'u');
  close(centre!.v, 0.3, 1e-3, 'v');
  assert.equal(wrapDegrees(190), -170);
  assert.equal(wrapDegrees(-180), 180);
});

test('output aspect letterboxes and the letterbox has no lookup', () => {
  const rect = outputRect(200, 100, 3);
  close(rect.width, 200, 1e-9, 'scope width');
  close(rect.height, 200 / 2.39, 1e-9, 'scope height');
  assert.equal(reframeLookup(100, 99, 200, 100, { ...DEFAULT_REFRAME, outputAspect: 3 }), null);
  assert.ok(reframeLookup(100, 50, 200, 100, { ...DEFAULT_REFRAME, outputAspect: 3 }));
  const vertical = outputRect(160, 90, 4);
  close(vertical.width, 90 * 9 / 16, 1e-9, '9:16 width');
});

test('stereo regions: top/bottom puts the left eye on top', () => {
  assert.deepEqual(eyeRegion(400, 400, 1, 0), { x: 0, y: 0, width: 400, height: 200 });
  assert.deepEqual(eyeRegion(400, 400, 1, 1), { x: 0, y: 200, width: 400, height: 200 });
  assert.deepEqual(eyeRegion(800, 200, 2, 1), { x: 400, y: 0, width: 400, height: 200 });
  assert.equal(guessStereoLayout(3840, 1920), 0);
  assert.equal(guessStereoLayout(4096, 4096), 1);
  assert.equal(guessStereoLayout(1920, 1080), null);
});

/** Equirect test image (y-up rows) whose red channel is the column index. */
const columns = (width: number, height: number): FloatImage => {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.set([x, y, 0, 1], (y * width + x) * 4);
  return { width, height, data };
};

test('sampling wraps across the ±180° seam instead of clamping', () => {
  const image = columns(8, 4);
  // u = 0 sits halfway between the last and the first column.
  const [r] = sampleEquirect(image, 0, 0.5, 0, 0);
  close(r, (7 + 0) / 2, 1e-9, 'seam blend');
  const [r2] = sampleEquirect(image, 0.5, 0.5, 0, 0);
  close(r2, 3.5, 1e-9, 'centre');
});

test('CPU reframe at yaw 0 looks at the centre column and yaw 180 at the seam', () => {
  const image = columns(64, 32);
  const ahead = renderReframeCpu(image, { ...DEFAULT_REFRAME, fov: 10 });
  const mid = (16 * 64 + 32) * 4;
  close(ahead.data[mid], 32, 1, 'ahead');
  // Behind the camera is the seam: the sample blends the last and the first column.
  const behind = renderReframeCpu(image, { ...DEFAULT_REFRAME, fov: 10, yaw: 180 });
  assert.ok(behind.data[mid] > 10 && behind.data[mid] < 53, `seam blend: ${behind.data[mid]}`);
  const hit = reframeLookup(32, 16, 64, 32, { ...DEFAULT_REFRAME, fov: 10, yaw: 180 })!;
  assert.ok(hit.u < 0.01 || hit.u > 0.99, `behind u: ${hit.u}`);
});

test('rotate-sphere projection with no rotation is the identity', () => {
  const image = columns(32, 16);
  const out = renderReframeCpu(image, { ...DEFAULT_REFRAME, projection: 3 });
  for (const index of [0, 5, 100, 300]) close(out.data[index * 4], image.data[index * 4], 1e-6, `px ${index}`);
});
