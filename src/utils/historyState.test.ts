import test from 'node:test';
import assert from 'node:assert/strict';

import {
  beginHistoryBatch,
  createHistoryState,
  endHistoryBatch,
  HISTORY_LIMIT,
  pushHistoryState,
  redoHistoryState,
  resetHistoryState,
  undoHistoryState,
} from './historyState.ts';

type ReferenceStub = {
  id: string;
  type: 'character' | 'environment';
  name: string;
};

const references: ReferenceStub[] = [
  { id: 'char-1', type: 'character', name: 'Mara' },
  { id: 'env-1', type: 'environment', name: 'Harbor' },
];

test('undo restores a deleted reference card from a functional update', () => {
  let state = createHistoryState(references);

  state = pushHistoryState(state, (current) => current.filter((item) => item.id !== 'char-1'));

  assert.deepEqual(state.present.map((item) => item.id), ['env-1']);

  state = undoHistoryState(state);

  assert.deepEqual(state.present.map((item) => item.id), ['char-1', 'env-1']);
  assert.deepEqual(state.future[0].map((item) => item.id), ['env-1']);
});

test('redo reapplies the reference card deletion after undo', () => {
  let state = createHistoryState(references);

  state = pushHistoryState(state, references.filter((item) => item.id !== 'char-1'));
  state = undoHistoryState(state);
  state = redoHistoryState(state);

  assert.deepEqual(state.present.map((item) => item.id), ['env-1']);
  assert.equal(state.future.length, 0);
});

test('reset replaces the present state and clears undo history', () => {
  let state = createHistoryState(references);
  state = pushHistoryState(state, []);

  state = resetHistoryState([{ id: 'char-2', type: 'character', name: 'Noor' }]);

  assert.deepEqual(state.present.map((item) => item.id), ['char-2']);
  assert.equal(state.past.length, 0);
  assert.equal(state.future.length, 0);
});

test('a gesture batch (dragging a clip) becomes one undo step', () => {
  let state = createHistoryState({ start: 0 });
  state = pushHistoryState(state, { start: 1 }); // earlier edit
  state = beginHistoryBatch(state);
  for (let x = 2; x <= 40; x += 1) state = pushHistoryState(state, { start: x }); // mousemove steps
  state = endHistoryBatch(state);
  assert.equal(state.present.start, 40);
  assert.equal(state.batch, undefined);
  state = undoHistoryState(state);
  assert.equal(state.present.start, 1, 'one undo reverts the whole drag');
  state = redoHistoryState(state);
  assert.equal(state.present.start, 40);
  state = undoHistoryState(undoHistoryState(state));
  assert.equal(state.present.start, 0);
});

test('a batch without changes adds no undo step; undo closes an open batch', () => {
  let state = createHistoryState(1);
  state = endHistoryBatch(beginHistoryBatch(state));
  assert.equal(state.past.length, 0);
  state = pushHistoryState(state, 2);
  state = beginHistoryBatch(state);
  state = pushHistoryState(state, 3);
  state = undoHistoryState(state);
  assert.equal(state.present, 2);
  assert.equal(state.batch, undefined);
  state = pushHistoryState(state, 4);
  state = pushHistoryState(state, 5);
  assert.equal(state.past.length, 3, 'after undo, changes are separate steps again');
});

test('history keeps at most HISTORY_LIMIT undo steps', () => {
  let state = createHistoryState(0);
  for (let i = 1; i <= HISTORY_LIMIT + 25; i += 1) state = pushHistoryState(state, i);
  assert.equal(state.past.length, HISTORY_LIMIT);
  assert.equal(state.past[0], 25);
});
