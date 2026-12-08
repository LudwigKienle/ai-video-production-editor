import { useState, useCallback, type Dispatch, type SetStateAction } from 'react';
import {
  beginHistoryBatch,
  createHistoryState,
  endHistoryBatch,
  pushHistoryState,
  redoHistoryState,
  resetHistoryState,
  undoHistoryState,
  type HistoryState,
} from '../utils/historyState';

export const useHistoryState = <T>(
  initialState: T,
): [T, Dispatch<SetStateAction<T>>, () => void, () => void, boolean, boolean, (newState: T) => void, (phase: 'begin' | 'end') => void] => {
  const [state, setState] = useState<HistoryState<T>>(() => createHistoryState(initialState));

  const set = useCallback<Dispatch<SetStateAction<T>>>((newState) => {
    setState((currentState) => pushHistoryState(currentState, newState));
  }, []);

  const undo = useCallback(() => {
    setState((currentState) => undoHistoryState(currentState));
  }, []);

  const redo = useCallback(() => {
    setState((currentState) => redoHistoryState(currentState));
  }, []);

  const reset = useCallback((newState: T) => {
    setState(resetHistoryState(newState));
  }, []);

  /** Groups the changes of one gesture (begin on pointer down, end on pointer up) into one undo step. */
  const batch = useCallback((phase: 'begin' | 'end') => {
    setState((currentState) => (phase === 'begin' ? beginHistoryBatch(currentState) : endHistoryBatch(currentState)));
  }, []);

  const canUndo = state.past.length > 0;
  const canRedo = state.future.length > 0;

  return [state.present, set, undo, redo, canUndo, canRedo, reset, batch];
};
