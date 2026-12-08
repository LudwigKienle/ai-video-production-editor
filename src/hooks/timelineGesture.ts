/**
 * Timeline gestures as single undo steps: the timeline reports pointer
 * down / up, the app groups every clip change in between (each mousemove of a
 * drag, trim or slip) into one history entry, so ⌘Z reverts the whole move.
 */
export type TimelineGesturePhase = 'begin' | 'end';
type Listener = (phase: TimelineGesturePhase) => void;

let listener: Listener | null = null;
let open = false;

/** The app's history hook registers here (one listener). */
export function setTimelineGestureListener(fn: Listener): () => void {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}

/** Call on pointer down inside the timeline; ends itself after the pointer is released. */
export function beginTimelineGesture(): void {
  if (open || typeof window === 'undefined') return;
  open = true;
  listener?.('begin');
  const end = () => {
    window.removeEventListener('mouseup', end, true);
    window.removeEventListener('blur', end);
    // After every mouseup handler ran (drop onto a new track, trim end …).
    window.setTimeout(() => {
      open = false;
      listener?.('end');
    }, 0);
  };
  window.addEventListener('mouseup', end, true);
  window.addEventListener('blur', end);
}
