import test from 'node:test';
import assert from 'node:assert/strict';

import { colorSelect, morphMask, toDocPoint } from './selectionOps.ts';

const image = (w: number, h: number, paint: (x: number, y: number) => [number, number, number]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const [r, g, b] = paint(x, y);
    data.set([r, g, b, 255], (y * w + x) * 4);
  }
  return { width: w, height: h, data };
};

test('magic wand selects the connected region only', () => {
  // Two red squares separated by a white column.
  const img = image(5, 2, (x) => (x === 2 ? [255, 255, 255] : [200, 10, 10]));
  const contiguous = colorSelect(img, 0, 0, 20, true);
  assert.deepEqual([...contiguous], [255, 255, 0, 0, 0, 255, 255, 0, 0, 0]);
  const range = colorSelect(img, 0, 0, 20, false);
  assert.deepEqual([...range], [255, 255, 0, 255, 255, 255, 255, 0, 255, 255]);
});

test('tolerance widens the match', () => {
  const img = image(3, 1, (x) => [100 + x * 30, 100, 100]);
  assert.deepEqual([...colorSelect(img, 0, 0, 10)], [255, 0, 0]);
  assert.deepEqual([...colorSelect(img, 0, 0, 30)], [255, 255, 0]);
});

test('grow and shrink a mask', () => {
  const alpha = new Uint8ClampedArray(25);
  alpha[12] = 255; // centre of 5×5
  const grown = morphMask(alpha, 5, 5, 1);
  assert.equal([...grown].filter((v) => v === 255).length, 9);
  const shrunk = morphMask(grown, 5, 5, -1);
  assert.deepEqual([...shrunk], [...alpha]);
});

test('normalized points map to document pixels', () => {
  assert.deepEqual(toDocPoint([0.5, 0.25], 200, 100, false), { x: 100, y: 25 });
  assert.deepEqual(toDocPoint([10, 20], 200, 100, true), { x: 10, y: 20 });
  assert.equal(toDocPoint(['a', 1], 200, 100, false), null);
});
