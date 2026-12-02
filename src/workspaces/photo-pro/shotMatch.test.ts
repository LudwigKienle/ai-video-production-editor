import test from 'node:test';
import assert from 'node:assert/strict';

import { applyAdjustment } from './adjustments.ts';
import { computeShotMatch, contentBounds, isShotMatchLayerName, matchCurvePoints, measure, saturationForRatio, SHOT_MATCH_LAYER_NAMES } from './shotMatch.ts';
import type { Pixels } from './shotMatch.ts';

/** Deterministic test image: a luma ramp with some colour variation, graded by fn. */
function image(width: number, height: number, fn: (l: number, x: number, y: number) => [number, number, number]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const l = ((x / (width - 1)) * 0.8 + (y / (height - 1)) * 0.2) * 255;
      const [r, g, b] = fn(l, x, y);
      const i = (y * width + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

const neutral = image(64, 48, (l, x) => [l + (x % 7) - 3, l, l - (x % 5) + 2]);
const warmContrasty = image(64, 48, (l, x) => {
  const v = Math.pow(l / 255, 1.6) * 255; // darker, crushed shadows
  return [v * 1.12 + 6 + (x % 7) - 3, v * 0.98, v * 0.78 - (x % 5) + 2];
});

const grade = (px: Pixels, res: ReturnType<typeof computeShotMatch>) => {
  const data = new Uint8ClampedArray(px.data);
  applyAdjustment(data, res.curves); applyAdjustment(data, res.colorBalance); applyAdjustment(data, res.hueSaturation);
  return data;
};

test('matching an image to itself changes (almost) nothing', () => {
  const res = computeShotMatch(neutral, neutral, 1);
  for (const [x, y] of res.curves.points) assert.ok(Math.abs(x - y) <= 3 || x === 255, `curve point ${x}->${y}`);
  for (const v of [...res.colorBalance.shadows, ...res.colorBalance.midtones, ...res.colorBalance.highlights]) assert.ok(Math.abs(v) <= 3, `balance ${v}`);
  assert.ok(Math.abs(res.hueSaturation.saturation) <= 3);
});

test('grades a neutral frame towards a warm, darker reference', () => {
  const res = computeShotMatch(neutral, warmContrasty, 1);
  const before = measure(neutral.data);
  const ref = measure(warmContrasty.data);
  const after = measure(grade(neutral, res));
  assert.ok(Math.abs(after.meanLuma - ref.meanLuma) < Math.abs(before.meanLuma - ref.meanLuma) / 3, `mean luma ${before.meanLuma} -> ${after.meanLuma} (ref ${ref.meanLuma})`);
  // Warm cast in the midtones: red up, blue down.
  assert.ok(after.cast[1][0] > before.cast[1][0] + 5, 'red cast rises');
  assert.ok(after.cast[1][2] < before.cast[1][2] - 5, 'blue cast falls');
  assert.ok(Math.abs(after.cast[1][2] - ref.cast[1][2]) < 4, `midtone blue ${after.cast[1][2]} vs ${ref.cast[1][2]}`);
  assert.deepEqual(res.stats.matched, after);
});

test('strength 0 is an identity, strength scales the values', () => {
  const zero = computeShotMatch(neutral, warmContrasty, 0);
  assert.ok(zero.curves.points.every(([x, y]) => x === y));
  assert.ok([...zero.colorBalance.shadows, ...zero.colorBalance.midtones, ...zero.colorBalance.highlights].every((v) => v === 0));
  assert.equal(zero.hueSaturation.saturation, 0);
  const full = computeShotMatch(neutral, warmContrasty, 1);
  const half = computeShotMatch(neutral, warmContrasty, 0.5);
  assert.ok(Math.abs(half.colorBalance.midtones[2] - full.colorBalance.midtones[2] / 2) <= 1);
});

test('curve points are increasing, inside 0…255 and keep pure white bright', () => {
  const pts = matchCurvePoints(measure(neutral.data), measure(warmContrasty.data));
  assert.equal(pts[0][0], 0);
  assert.equal(pts[pts.length - 1][0], 255);
  assert.ok(pts[pts.length - 1][1] >= 235);
  for (let i = 1; i < pts.length; i += 1) {
    assert.ok(pts[i][0] > pts[i - 1][0]);
    assert.ok(pts[i][1] >= pts[i - 1][1]);
    assert.ok(pts[i][1] >= 0 && pts[i][1] <= 255);
  }
});

test('letterbox bars are ignored', () => {
  const barred = image(64, 48, (l, _x, y) => (y < 8 || y >= 40 ? [0, 0, 0] : [l, l, l]));
  const b = contentBounds(barred);
  assert.equal(b.y, 8);
  assert.equal(b.height, 32);
  assert.equal(b.x, 0);
});

test('saturation ratio maps onto the hue/saturation slider', () => {
  assert.equal(saturationForRatio(1), 0);
  assert.equal(saturationForRatio(0.5), -50);
  assert.equal(saturationForRatio(2.5), 100);
  assert.equal(saturationForRatio(1.3), 20);
  assert.equal(saturationForRatio(Number.NaN), 0);
});

test('layer names are recognisable for re-runs', () => {
  for (const name of Object.values(SHOT_MATCH_LAYER_NAMES)) assert.ok(isShotMatchLayerName(name));
  assert.ok(!isShotMatchLayerName('Kontrast wie Shot 4'));
});
