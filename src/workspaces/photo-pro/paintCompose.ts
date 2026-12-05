/**
 * One paint stroke, recomposited into its working canvas: the canvas as it was
 * before the stroke (`base`) plus the dabs collected in `buffer`, clipped to
 * the selection and blended by mode. Shared by layer pixels, the quick-mask
 * selection and layer masks.
 */
import { ctx2d, makeCanvas } from './canvasOps.ts';
import { clampRect } from './selection.ts';
import type { Point, Rect } from './selection.ts';

export type StrokeCanvases = {
  mode: 'add' | 'erase' | 'dodge';
  /** Before the stroke (undefined = start empty). */
  base: CanvasImageSource | undefined;
  /** Receives the result. */
  working: HTMLCanvasElement;
  /** Dabs of the whole stroke so far, in working-canvas space. */
  buffer: HTMLCanvasElement;
  /** Selection (document space) limiting the stroke. */
  clip: CanvasImageSource | undefined;
  /** Document position of the working canvas. */
  offset: Point;
  opacity: number;
};

/** Redraws `rect` (working-canvas space) of the stroke result. */
export function recomposeStroke(st: StrokeCanvases, rect: Rect) {
  const r = clampRect(rect, st.working.width, st.working.height);
  if (!r) return;
  const w = ctx2d(st.working);
  w.save();
  w.beginPath();
  w.rect(r.x, r.y, r.width, r.height);
  w.clip();
  w.globalAlpha = 1;
  if (st.base) {
    w.globalCompositeOperation = 'copy';
    w.drawImage(st.base, 0, 0);
  } else {
    w.clearRect(r.x, r.y, r.width, r.height);
  }
  let src: CanvasImageSource = st.buffer;
  let sx = 0;
  let sy = 0;
  if (st.clip) {
    const tmp = makeCanvas(r.width, r.height);
    const t = ctx2d(tmp);
    t.drawImage(st.buffer, -r.x, -r.y);
    t.globalCompositeOperation = 'destination-in';
    t.drawImage(st.clip, -r.x - st.offset.x, -r.y - st.offset.y);
    src = tmp;
    sx = r.x;
    sy = r.y;
  }
  w.globalAlpha = st.opacity;
  if (st.mode === 'erase') w.globalCompositeOperation = 'destination-out';
  else if (st.mode === 'dodge') w.globalCompositeOperation = 'soft-light';
  else w.globalCompositeOperation = 'source-over';
  w.drawImage(src, sx, sy);
  if (st.mode === 'dodge' && st.base) {
    w.globalAlpha = 1;
    w.globalCompositeOperation = 'destination-in';
    w.drawImage(st.base, 0, 0);
  }
  w.restore();
}
