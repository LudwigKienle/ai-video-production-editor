/**
 * Paint strokes on a layer mask (regression: "einblenden" did nothing visible
 * because mask strokes were clipped to the still-active fill selection).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';

(globalThis as any).document ??= { createElement: () => createCanvas(1, 1) };

const ops = await import('./canvasOps.ts');
const { recomposeStroke } = await import('./paintCompose.ts');
const lm = await import('./layerMask.ts');
const layers = await import('./layers.ts');
const { flattenDoc } = await import('./compositor.ts');
const { PixelStore } = await import('./pixelStore.ts');

type C = HTMLCanvasElement;
const W = 40;
const H = 20;
const alpha = (c: C, x: number, y = 10) => ops.ctx2d(c, true).getImageData(x, y, 1, 1).data[3];
const rgba = (c: C, x: number, y = 10) => [...ops.ctx2d(c, true).getImageData(x, y, 1, 1).data];
const solid = (color: string) => { const c = ops.makeCanvas(W, H); const x = ops.ctx2d(c); x.fillStyle = color; x.fillRect(0, 0, W, H); return c; };
/** The fill selection: left quarter of the image. */
const fillSelection = () => ops.combineMask(null, W, H, { kind: 'rect', rect: { x: 0, y: 0, width: 10, height: H } }, 'new');

/** One brush dab at document point (x, 10) on a mask of a layer at `offset`, like beginPaint/stampDabs/endPaint. */
function paintMask(base: C, mode: 'add' | 'erase', x: number, offset = { x: 0, y: 0 }, clip?: C) {
  const working = ops.cloneCanvas(base);
  const buffer = ops.makeCanvas(base.width, base.height);
  ops.ctx2d(buffer).drawImage(ops.makeDab(8, 1, '#ffffff'), x - offset.x - 4, 10 - offset.y - 4);
  recomposeStroke({ mode, base, working, buffer, clip, offset, opacity: 1 }, { x: 0, y: 0, width: base.width, height: base.height });
  return working;
}

test('mask strokes: reveal outside the fill area, hide inside, reveal again', () => {
  const mask = ops.featherMask(fillSelection(), 1.5);
  assert.equal(alpha(mask, 25), 0);
  const revealed = paintMask(mask, 'add', 25);
  assert.equal(alpha(revealed, 25), 255, 'einblenden outside the old selection');
  assert.equal(alpha(mask, 25), 0, 'base untouched (copy-on-write)');
  const hidden = paintMask(mask, 'erase', 5);
  assert.equal(alpha(hidden, 5), 0, 'ausblenden');
  assert.equal(alpha(paintMask(hidden, 'add', 5), 5), 255, 'wieder einblenden');
});

test('mask strokes follow a moved layer (offset)', () => {
  const mask = ops.featherMask(fillSelection(), 1.5);
  const revealed = paintMask(mask, 'add', 28, { x: 3, y: 0 });
  assert.equal(alpha(revealed, 25), 255, 'document x 28 is layer x 25');
});

test('regression: clipping a mask stroke to the fill selection makes "einblenden" a no-op', () => {
  // This is what happened while the selection of the fill was still active.
  const mask = ops.featherMask(fillSelection(), 1.5);
  const clipped = paintMask(mask, 'add', 25, { x: 0, y: 0 }, fillSelection());
  assert.equal(alpha(clipped, 25), 0, 'clip blocks revealing outside the selection');
  const hidden = paintMask(mask, 'erase', 5, { x: 0, y: 0 }, fillSelection());
  assert.equal(alpha(hidden, 5), 0, '…while hiding inside it still works – the reported symptom');
  // Layer-mask strokes therefore run without clip (PhotoWorkspace beginPaint).
  assert.equal(alpha(paintMask(mask, 'add', 25), 25), 255);
});

test('end to end: a revealed mask shows the generated pixels in the composite', () => {
  const store = new PixelStore();
  const bg = layers.makeRasterLayer('bg', 'Foto', store.put(solid('#ff0000')), W, H);
  const maskKey = store.put(ops.featherMask(fillSelection(), 1.5), 'msk');
  const fill = { ...layers.makeRasterLayer('fill', 'Generative Füllung', store.put(solid('#00ff00')), W, H), mask: { pixelKey: maskKey, enabled: true } };
  const env = { layerSource: (l: any) => store.get(l.pixelKey), maskSource: (l: any) => store.get(l.mask?.pixelKey) };
  let doc = layers.createDoc('d', W, H, [bg, fill]);
  assert.deepEqual(rgba(flattenDoc(doc, env), 25), [255, 0, 0, 255]);
  const key = store.put(paintMask(store.get(maskKey)!, 'add', 25), 'msk');
  doc = layers.docReducer(doc, { type: 'update', id: 'fill', patch: { mask: { pixelKey: key, enabled: true } } as any });
  assert.deepEqual(rgba(flattenDoc(doc, env), 25), [0, 255, 0, 255]);
});

test('maskStats tells whether revealing would show anything new', () => {
  const mask = fillSelection();
  const box = { x: 0, y: 0, width: W, height: H };
  // Model reproduced the original outside the selection: nothing to reveal.
  const same = lm.maskStats(solid('#ff0000'), solid('#ff0000'), box, mask);
  assert.ok(Math.abs(same.coverage - 0.25) < 0.03);
  assert.equal(same.hiddenChangedShare, 0);
  // Generated content differs outside the selection: revealing shows it.
  const differs = lm.maskStats(solid('#00ff00'), solid('#ff0000'), box, mask);
  assert.equal(differs.hiddenChangedShare, 1);
  // Transparent layer pixels outside the selection (old clipped fills).
  const empty = lm.maskStats(ops.makeCanvas(W, H), solid('#ff0000'), box, mask);
  assert.equal(empty.hiddenEmptyShare, 1);
});
