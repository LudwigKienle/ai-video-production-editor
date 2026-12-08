import type { SetStateAction } from 'react';

export type HistoryState<T> = {
  past: T[];
  present: T;
  future: T[];
  /**
   * Gesture batch (e.g. dragging a clip): 'open' = started, nothing changed
   * yet; 'dirty' = the first change was recorded, later changes replace the
   * present so the whole gesture is one undo step.
   */
  batch?: 'open' | 'dirty';
};

/** Oldest entries are dropped beyond this many undo steps. */
export const HISTORY_LIMIT = 200;

export const createHistoryState = <T>(initialState: T): HistoryState<T> => ({
  past: [],
  present: initialState,
  future: [],
});

const resolveHistoryUpdate = <T>(current: T, update: SetStateAction<T>): T => {
  if (typeof update === 'function') {
    return (update as (current: T) => T)(current);
  }
  return update;
};

export const pushHistoryState = <T>(
  state: HistoryState<T>,
  update: SetStateAction<T>,
): HistoryState<T> => {
  const next = resolveHistoryUpdate(state.present, update);
  if (Object.is(next, state.present)) {
    return state;
  }
  if (state.batch === 'dirty') {
    return { ...state, present: next, future: [] };
  }
  const past = [...state.past, state.present];
  return {
    past: past.length > HISTORY_LIMIT ? past.slice(past.length - HISTORY_LIMIT) : past,
    present: next,
    future: [],
    ...(state.batch === 'open' ? { batch: 'dirty' as const } : {}),
  };
};

/** Starts a gesture batch: the following changes become one undo step. */
export const beginHistoryBatch = <T>(state: HistoryState<T>): HistoryState<T> =>
  state.batch ? state : { ...state, batch: 'open' };

/** Ends the gesture batch (no-op when none is open). */
export const endHistoryBatch = <T>(state: HistoryState<T>): HistoryState<T> => {
  if (!state.batch) return state;
  const { batch: _batch, ...rest } = state;
  return rest;
};

export const undoHistoryState = <T>(state: HistoryState<T>): HistoryState<T> => {
  if (state.past.length === 0) {
    return state;
  }
  // Undo always closes a running gesture batch (result has no `batch`).
  const previous = state.past[state.past.length - 1];
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
  };
};

export const redoHistoryState = <T>(state: HistoryState<T>): HistoryState<T> => {
  if (state.future.length === 0) {
    return state;
  }
  // Like undo, the result has no `batch`.
  const next = state.future[0];
  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
  };
};

export const resetHistoryState = <T>(nextState: T): HistoryState<T> => createHistoryState(nextState);
