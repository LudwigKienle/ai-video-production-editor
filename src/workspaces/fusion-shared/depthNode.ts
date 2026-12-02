/**
 * Runtime of the DepthMap node: caches depth results per (node, upstream
 * signature, frame), runs at most one estimation per node at a time and
 * shows the newest available result while the current frame is computed.
 * `mode: 'still'` estimates once and reuses it for every frame (locked-off
 * plates, much faster playback).
 */
import type { CompNode, Composition } from './compModel.ts';
import { paramsAt } from './compModel.ts';
import { invalidateComps, trackCompJob } from './compAsync.ts';
import { estimateDepth, getDepthStatus } from './depthEstimator.ts';
import { upstreamSignature } from './scene3d.ts';

const results = new Map<string, HTMLCanvasElement>();
const latestByNode = new Map<string, HTMLCanvasElement>();
const running = new Map<string, string>(); // nodeId → key
const errors = new Map<string, { message: string; at: number }>();
const MAX_RESULTS = 72;
const RETRY_MS = 15_000;

const remember = (key: string, canvas: HTMLCanvasElement) => {
  results.delete(key);
  results.set(key, canvas);
  while (results.size > MAX_RESULTS) results.delete(results.keys().next().value as string);
};

export function gradientDepth(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, width);
  canvas.height = Math.max(2, height);
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, '#000');
  gradient.addColorStop(1, '#fff');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

export type DepthNodeState = { key: string; ready: boolean; computing: boolean; error: string | null; engine: string };

export function depthKey(comp: Composition, node: CompNode, time: number): string {
  const p = paramsAt(node, time);
  const frame = p.mode === 'still' ? 'still' : String(Math.round(time * Math.max(1, comp.fps)));
  return [node.id, upstreamSignature(comp, node.inputs.input), p.engine, p.resolution, p.invert ? 1 : 0, frame].join('|');
}

/**
 * Depth image for the node at `time` (null while nothing is available yet).
 * `input` is the evaluated upstream image of this frame.
 */
export function depthNodeImage(comp: Composition, node: CompNode, input: HTMLCanvasElement | null, time: number): HTMLCanvasElement | null {
  const p = paramsAt(node, time);
  if (p.engine === 'gradient') return gradientDepth(input?.width ?? comp.width, input?.height ?? comp.height);
  if (!input) return null;
  const key = depthKey(comp, node, time);
  const hit = results.get(key);
  if (hit) return hit;
  const failed = errors.get(node.id);
  const blocked = failed && Date.now() - failed.at < RETRY_MS;
  if (!running.has(node.id) && !blocked) {
    // Snapshot: the evaluator reuses nothing, but keep the frame independent of later renders.
    const snapshot = document.createElement('canvas');
    snapshot.width = input.width;
    snapshot.height = input.height;
    snapshot.getContext('2d')!.drawImage(input, 0, 0);
    running.set(node.id, key);
    const job = estimateDepth(snapshot, snapshot.width, snapshot.height, { resolution: typeof p.resolution === 'number' ? p.resolution : 518, invert: p.invert === true })
      .then((canvas) => {
        remember(key, canvas);
        latestByNode.set(node.id, canvas);
        errors.delete(node.id);
      })
      .catch((error) => {
        errors.set(node.id, { message: error instanceof Error ? error.message : String(error), at: Date.now() });
        console.warn('[depth] estimation failed', error);
      })
      .finally(() => running.delete(node.id));
    trackCompJob(job);
  }
  return latestByNode.get(node.id) ?? null;
}

export function depthNodeState(comp: Composition, node: CompNode, time: number): DepthNodeState {
  const key = depthKey(comp, node, time);
  const engine = String(paramsAt(node, time).engine ?? 'depth-anything-v2-small');
  return {
    key,
    ready: engine === 'gradient' || results.has(key),
    computing: running.has(node.id),
    error: errors.get(node.id)?.message ?? (getDepthStatus().state === 'error' ? getDepthStatus().error : null),
    engine,
  };
}

/** Drops cached depth (all, or one node) — e.g. after the plate changed outside the graph. */
export function clearDepthCache(nodeId?: string): void {
  for (const key of [...results.keys()]) if (!nodeId || key.startsWith(`${nodeId}|`)) results.delete(key);
  if (nodeId) latestByNode.delete(nodeId);
  else latestByNode.clear();
  if (nodeId) errors.delete(nodeId);
  else errors.clear();
  invalidateComps();
}
