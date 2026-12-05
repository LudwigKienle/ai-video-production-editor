import test from 'node:test';
import assert from 'node:assert/strict';

import { premult, solid, unpremult } from './image.ts';
import { mergeValue } from './opsMerge.ts';
import { gradeValue } from './opsColor.ts';
import { compileExpr } from './expression.ts';
import { runNkOp } from './framework.ts';
import { NK_OPS, getNkOp } from './registry.ts';
import { NK_EXERCISES, checkExercise, exerciseOf, withExerciseTag } from './exercises.ts';
import { BUILTIN_LENS_PRESETS, lensPresetFromJson } from './lensPresets.ts';
import { sanitizeComposition } from '../compPersist.ts';

const env = { w: 8, h: 8, scale: 1, time: 0, fps: 24 };
const close = (a: number, b: number, tol = 1e-5) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

test('registry has well over 50 unique float node classes', () => {
  assert.ok(NK_OPS.length >= 90, `only ${NK_OPS.length} ops`);
  assert.equal(new Set(NK_OPS.map((op) => op.id.toLowerCase())).size, NK_OPS.length);
  assert.equal(getNkOp('grade')?.id, 'Grade');
});

test('premult / unpremult round trip, zero alpha stays safe', () => {
  const img = solid(2, 1, [0.8, 0.4, 0.2, 0.5]);
  const p = premult(img);
  close(p.d[0], 0.4);
  close(p.d[3], 0.5);
  const u = unpremult(p);
  close(u.d[0], 0.8);
  const zero = unpremult(solid(1, 1, [0.3, 0.3, 0.3, 0]));
  assert.ok(Number.isFinite(zero.d[0]));
});

test('merge math: over, plus, multiply, under', () => {
  close(mergeValue('over', 0.5, 1, 0.5, 1), 0.5 + 1 * 0.5);
  close(mergeValue('plus', 0.25, 0.5, 1, 1), 0.75);
  close(mergeValue('multiply', 0.5, 0.5, 1, 1), 0.25);
  close(mergeValue('under', 0.5, 0.25, 1, 0.5), 0.5 * 0.5 + 0.25);
});

test('grade formula and its inverse', () => {
  const k = { blackpoint: 0.1, whitepoint: 0.9, lift: 0.05, gain: 1.2, multiply: 1, offset: 0, gamma: 1 };
  close(gradeValue(0.1, k), 0.05);
  close(gradeValue(0.9, k), 1.2);
  const g2 = { ...k, gamma: 2 };
  const y = gradeValue(0.5, g2);
  close(gradeValue(y, g2, true), 0.5, 1e-4);
});

test('Grade op honours mix and mask', () => {
  const op = getNkOp('Grade')!;
  const input = solid(env.w, env.h, [0.5, 0.5, 0.5, 1]);
  const full = runNkOp(op, { op: 'Grade', gain: 2 }, { input, a: null, mask: null }, env);
  close(full.d[0], 1);
  const half = runNkOp(op, { op: 'Grade', gain: 2, mix: 0.5 }, { input, a: null, mask: null }, env);
  close(half.d[0], 0.75);
  const mask = solid(env.w, env.h, [0, 0, 0, 0]);
  const masked = runNkOp(op, { op: 'Grade', gain: 2 }, { input, a: null, mask }, env);
  close(masked.d[0], 0.5);
});

test('expression parser: arithmetic, functions, unknown variables rejected', () => {
  const fn = compileExpr('clamp(r * 2 + 0.1, 0, 1)', ['r']);
  close(fn({ r: 0.2 }), 0.5);
  close(fn({ r: 3 }), 1);
  assert.throws(() => compileExpr('q + 1', ['r']));
});

test('every op runs on a small image without throwing and keeps the size', () => {
  const input = solid(env.w, env.h, [0.4, 0.3, 0.2, 1]);
  for (const op of NK_OPS) {
    const out = runNkOp(op, { op: op.id }, { input, a: input, mask: null }, env);
    assert.equal(out.w, env.w, op.id);
    assert.equal(out.h, env.h, op.id);
    assert.ok(out.d.every((v) => Number.isFinite(v)), `${op.id} produced non-finite values`);
  }
});

test('exercises: start graph fails, solution passes', () => {
  for (const ex of NK_EXERCISES) {
    assert.equal(checkExercise(ex, ex.build()).ok, false, `${ex.id} start should fail`);
    const solved = checkExercise(ex, ex.solution());
    assert.equal(solved.ok, true, `${ex.id} solution should pass: ${solved.message}`);
  }
});

test('exercise tag survives persistence', () => {
  const ex = NK_EXERCISES[0];
  const tagged = withExerciseTag({ ...ex.build(), id: 'c-ex' }, ex.id);
  const restored = sanitizeComposition(JSON.parse(JSON.stringify(tagged)));
  assert.ok(restored);
  assert.equal(exerciseOf(restored!)?.id, ex.id);
});

test('lens presets: built-ins are valid and a synthetic preset JSON maps to Lens knobs', () => {
  const lens = getNkOp('Lens')!;
  const known = new Set(lens.params.map((p) => p.key));
  const keys = { has: (key: string) => known.has(key) || known.has(key.replace(/_[rgba]$/, '')) };
  assert.ok(BUILTIN_LENS_PRESETS.length >= 20);
  for (const preset of BUILTIN_LENS_PRESETS) for (const key of Object.keys(preset.params)) assert.ok(keys.has(key), `${preset.id}: unknown knob ${key}`);
  const synthetic = {
    name: 'Test Ana',
    type: 'anamorphic',
    squeeze: 2,
    by_focal: { '50': { distortion: { k1: -0.05 } } },
    finishing: { lensflare: { coating: 0.3 }, vignette: { amount: 0.4 } },
  };
  const preset = lensPresetFromJson(synthetic, 'test-ana.json');
  assert.ok(preset);
  assert.equal(preset!.source, 'import');
  for (const key of Object.keys(preset!.params)) assert.ok(keys.has(key), `imported: unknown knob ${key}`);
  assert.equal(lensPresetFromJson({ nothing: true }, 'x.json'), null);
  const img = runNkOp(lens, { op: 'Lens', ...preset!.params }, { input: solid(16, 16, [0.5, 0.5, 0.5, 1]), a: null, mask: null }, { ...env, w: 16, h: 16 });
  assert.ok(img.d.every((v) => Number.isFinite(v)));
});
