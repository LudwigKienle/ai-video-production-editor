/**
 * Ebenenmasken: Canvas-Logik und Compositor. Läuft in Node mit @napi-rs/canvas
 * als Ersatz für document.createElement('canvas').
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas } from '@napi-rs/canvas';

(globalThis as any).document ??= {
  createElement: (tag: string) => {
    if (tag !== 'canvas') throw new Error(`unexpected element ${tag}`);
    return createCanvas(1, 1);
  },
};

const ops = await import('./canvasOps.ts');
const lm = await import('./layerMask.ts');
const { compositeDoc, flattenDoc } = await import('./compositor.ts');
const layers = await import('./layers.ts');
const { PixelStore } = await import('./pixelStore.ts');

type C = HTMLCanvasElement;

const alphaAt = (c: C, x: number, y: number) => ops.ctx2d(c, true).getImageData(x, y, 1, 1).data[3];
const rgbaAt = (c: C, x: number, y: number) => [...ops.ctx2d(c, true).getImageData(x, y, 1, 1).data];

/** Selection mask (document space) with a white rect. */
const rectSelection = (w: number, h: number, r: { x: number; y: number; width: number; height: number }) =>
  ops.combineMask(null, w, h, { kind: 'rect', rect: r }, 'new');

const solid = (w: number, h: number, color: string) => {
  const c = ops.makeCanvas(w, h);
  const x = ops.ctx2d(c);
  x.fillStyle = color;
  x.fillRect(0, 0, w, h);
  return c;
};

test('selectionToLayerMask moves the document selection into layer space', () => {
  const sel = rectSelection(20, 10, { x: 10, y: 0, width: 5, height: 10 });
  const mask = lm.selectionToLayerMask(sel, { x: 8, y: 0, width: 10, height: 10 });
  assert.equal(mask.width, 10);
  assert.equal(mask.height, 10);
  assert.equal(alphaAt(mask, 1, 5), 0, 'doc x=9 is outside');
  assert.equal(alphaAt(mask, 2, 5), 255, 'doc x=10 is inside');
  assert.equal(alphaAt(mask, 6, 5), 255, 'doc x=14 is inside');
  assert.equal(alphaAt(mask, 7, 5), 0, 'doc x=15 is outside');
});

test('selectionToLayerMask without a selection reveals everything', () => {
  const mask = lm.selectionToLayerMask(null, { x: 0, y: 0, width: 4, height: 3 });
  assert.equal(alphaAt(mask, 0, 0), 255);
  assert.equal(alphaAt(mask, 3, 2), 255);
});

test('combineLayerMask: add / subtract / intersect / replace', () => {
  const box = { x: 0, y: 0, width: 10, height: 1 };
  const left = rectSelection(10, 1, { x: 0, y: 0, width: 5, height: 1 });
  const middle = rectSelection(10, 1, { x: 3, y: 0, width: 4, height: 1 });
  const current = lm.selectionToLayerMask(left, box);
  const row = (c: C) => Array.from({ length: 10 }, (_, x) => (alphaAt(c, x, 0) > 127 ? 1 : 0)).join('');
  assert.equal(row(current), '1111100000');
  assert.equal(row(lm.combineLayerMask(current, middle, box, 'add')), '1111111000');
  assert.equal(row(lm.combineLayerMask(current, middle, box, 'subtract')), '1110000000');
  assert.equal(row(lm.combineLayerMask(current, middle, box, 'intersect')), '0001100000');
  assert.equal(row(lm.combineLayerMask(current, middle, box, 'replace')), '0001111000');
  assert.equal(row(current), '1111100000', 'input mask is not modified (copy-on-write)');
});

test('combineLayerMask without a mask: add = the selection, subtract starts from "reveal all"', () => {
  const box = { x: 0, y: 0, width: 6, height: 1 };
  const sel = rectSelection(6, 1, { x: 2, y: 0, width: 2, height: 1 });
  const row = (c: C) => Array.from({ length: 6 }, (_, x) => (alphaAt(c, x, 0) > 127 ? 1 : 0)).join('');
  assert.equal(row(lm.combineLayerMask(null, sel, box, 'add')), '001100');
  assert.equal(row(lm.combineLayerMask(null, sel, box, 'subtract')), '110011');
});

test('invert, hide all, apply to pixels', () => {
  const mask = lm.selectionToLayerMask(rectSelection(4, 1, { x: 0, y: 0, width: 2, height: 1 }), { x: 0, y: 0, width: 4, height: 1 });
  const inv = lm.invertLayerMask(mask);
  assert.deepEqual([0, 1, 2, 3].map((x) => alphaAt(inv, x, 0)), [0, 0, 255, 255]);
  const none = lm.hideAllMask(4, 1);
  assert.equal(alphaAt(none, 0, 0), 0);
  const baked = lm.applyMaskToPixels(solid(4, 1, '#ff0000'), mask);
  assert.deepEqual(rgbaAt(baked, 0, 0), [255, 0, 0, 255]);
  assert.equal(alphaAt(baked, 3, 0), 0);
});

test('maskCoverage measures the visible share', () => {
  const half = lm.selectionToLayerMask(rectSelection(10, 10, { x: 0, y: 0, width: 5, height: 10 }), { x: 0, y: 0, width: 10, height: 10 });
  assert.ok(Math.abs(lm.maskCoverage(half) - 0.5) < 0.02);
  assert.equal(lm.maskCoverage(lm.revealAllMask(8, 8)), 1);
  assert.equal(lm.maskCoverage(lm.hideAllMask(8, 8)), 0);
});

test('maskPaintMode: light paints in, dark paints out, eraser flips', () => {
  assert.equal(lm.maskPaintMode('#ffffff'), 'add');
  assert.equal(lm.maskPaintMode('#000000'), 'erase');
  assert.equal(lm.maskPaintMode('#fff', true), 'erase');
  assert.equal(lm.maskPaintMode('#111111', true), 'add');
  assert.equal(lm.maskPaintMode('#808080'), 'add');
});

test('docPixelKeys keeps mask canvases alive (GC), duplicate shares the mask', () => {
  const layer = { ...layers.makeRasterLayer('L1', 'Füllung', 'px-1', 4, 4), mask: { pixelKey: 'px-mask', enabled: true } };
  let doc = layers.createDoc('d', 4, 4, [layer]);
  assert.ok(layers.docPixelKeys(doc).has('px-mask'));
  doc = layers.docReducer(doc, { type: 'duplicate', id: 'L1', newId: 'L2' });
  const copy = layers.getLayer(doc, 'L2') as any;
  assert.deepEqual(copy.mask, { pixelKey: 'px-mask', enabled: true });
  doc = layers.docReducer(doc, { type: 'update', id: 'L1', patch: { mask: undefined } as any });
  assert.equal((layers.getLayer(doc, 'L1') as any).mask, undefined);
  assert.ok(layers.docPixelKeys(doc).has('px-mask'), 'still referenced by the copy');
  assert.equal(layers.hasActiveMask(layers.getLayer(doc, 'L2')), true);
  assert.equal(layers.hasActiveMask(layers.getLayer(doc, 'L1')), false);
  assert.equal(layers.layerKindLabel(copy), 'Pixelebene und Ebenenmaske');
});

/** A red background with a full green "generated" layer on top, masked to its left half. */
const maskedScene = (enabled = true) => {
  const store = new PixelStore();
  const bgKey = store.put(solid(10, 4, '#ff0000'));
  const fgKey = store.put(solid(10, 4, '#00ff00'));
  const maskKey = store.put(lm.selectionToLayerMask(rectSelection(10, 4, { x: 0, y: 0, width: 5, height: 4 }), { x: 0, y: 0, width: 10, height: 4 }), 'msk');
  const bg = layers.makeRasterLayer('bg', 'Hintergrund', bgKey, 10, 4);
  const fg = { ...layers.makeRasterLayer('fg', 'Generative Füllung', fgKey, 10, 4), mask: { pixelKey: maskKey, enabled } };
  const doc = layers.createDoc('d', 10, 4, [bg, fg]);
  const env = {
    layerSource: (l: any) => store.get(l.pixelKey),
    maskSource: (l: any) => store.get(l.mask?.pixelKey),
  };
  return { store, doc, env, fgKey, maskKey };
};

test('compositor: the mask hides the generated pixels outside it (export / flatten)', () => {
  const { doc, env } = maskedScene();
  const flat = flattenDoc(doc, env);
  assert.deepEqual(rgbaAt(flat, 1, 1), [0, 255, 0, 255], 'inside the mask: generated');
  assert.deepEqual(rgbaAt(flat, 8, 1), [255, 0, 0, 255], 'outside: original below shows');
});

test('compositor: a disabled mask or an env without maskSource shows the full layer', () => {
  const off = maskedScene(false);
  assert.deepEqual(rgbaAt(flattenDoc(off.doc, off.env), 8, 1), [0, 255, 0, 255]);
  const on = maskedScene(true);
  assert.deepEqual(rgbaAt(flattenDoc(on.doc, { layerSource: on.env.layerSource }), 8, 1), [0, 255, 0, 255]);
});

test('compositor: editing the mask reveals more of the kept generation without regenerating', () => {
  const { store, doc, env, maskKey } = maskedScene();
  // "Auswahl zur Ebenenmaske hinzufügen": extend to x < 8.
  const grown = lm.combineLayerMask(store.get(maskKey), rectSelection(10, 4, { x: 5, y: 0, width: 3, height: 4 }), doc.layers[1] as any, 'add');
  const key = store.put(grown, 'msk');
  const next = layers.docReducer(doc, { type: 'update', id: 'fg', patch: { mask: { pixelKey: key, enabled: true } } as any });
  const flat = flattenDoc(next, env);
  assert.deepEqual(rgbaAt(flat, 6, 1), [0, 255, 0, 255], 'newly revealed');
  assert.deepEqual(rgbaAt(flat, 9, 1), [255, 0, 0, 255], 'still hidden');
  // Undo = the previous document state still renders the old mask.
  assert.deepEqual(rgbaAt(flattenDoc(doc, env), 6, 1), [255, 0, 0, 255]);
});

test('compositor: mask follows a moved layer and works at a proxy scale', () => {
  const { doc, env } = maskedScene();
  const moved = layers.docReducer(doc, { type: 'update', id: 'fg', patch: { x: 2 } as any });
  const flat = flattenDoc(moved, env);
  assert.deepEqual(rgbaAt(flat, 1, 1), [255, 0, 0, 255], 'left of the moved layer');
  assert.deepEqual(rgbaAt(flat, 3, 1), [0, 255, 0, 255], 'mask moved with the layer');
  assert.deepEqual(rgbaAt(flat, 8, 1), [255, 0, 0, 255]);
  const half = compositeDoc(ops.makeCanvas(1, 1), doc, env, 0.5);
  assert.equal(half.width, 5);
  assert.deepEqual(rgbaAt(half, 0, 0), [0, 255, 0, 255]);
  assert.deepEqual(rgbaAt(half, 4, 1), [255, 0, 0, 255]);
});

test('compositor: masked layer keeps its opacity and blend mode', () => {
  const { doc, env } = maskedScene();
  const faded = layers.docReducer(doc, { type: 'update', id: 'fg', patch: { opacity: 0.5 } as any });
  const [r, g] = rgbaAt(flattenDoc(faded, env), 1, 1);
  assert.ok(Math.abs(r - 128) < 3 && Math.abs(g - 128) < 3, `half-transparent green over red, got ${r},${g}`);
});
