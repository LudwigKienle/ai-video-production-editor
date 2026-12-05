/**
 * Pure float evaluator for graphs made of nk nodes (no DOM): used by the
 * exercises' checks, the MCP tools and the tests. Non-nk nodes evaluate to
 * black, except the output node, which passes its input through.
 */
import type { Composition } from '../compModel.ts';
import { evaluationOrder, getNode, paramsAt } from '../compModel.ts';
import { runNkOp } from './framework.ts';
import { blank, sampleBilinear, type FImg } from './image.ts';
import { getNkOp } from './registry.ts';

export type NkEvalOptions = { width?: number; height?: number; nodeId?: string };

export function evaluateNk(comp: Composition, time = 0, options: NkEvalOptions = {}): FImg {
  const w = Math.max(2, Math.round(options.width ?? comp.width));
  const h = Math.max(2, Math.round(options.height ?? comp.height));
  const scale = w / comp.width;
  const root = options.nodeId ?? comp.outputNodeId;
  const results = new Map<string, FImg>();
  const get = (id: string | null | undefined) => (id ? results.get(id) ?? null : null);
  for (const id of evaluationOrder(comp, root)) {
    const node = getNode(comp, id);
    if (!node) continue;
    if (node.type === 'nk') {
      const op = getNkOp(node.params.op);
      const main = get(node.inputs.input);
      if (!node.enabled || !op) {
        results.set(id, main ?? blank(w, h));
        continue;
      }
      results.set(id, runNkOp(op, paramsAt(node, time), { input: main, a: get(node.inputs.a), mask: get(node.inputs.mask) }, { w, h, scale, time, fps: comp.fps }));
    } else if (node.type === 'output') results.set(id, get(node.inputs.input) ?? blank(w, h));
    else results.set(id, blank(w, h));
  }
  return results.get(root) ?? blank(w, h);
}

/** Pixel at a normalized position (0..1, origin top-left), bilinear. */
export function sampleAt(img: FImg, u: number, v: number): [number, number, number, number] {
  const out = [0, 0, 0, 0];
  sampleBilinear(img, u * img.w, v * img.h, out);
  return [out[0], out[1], out[2], out[3]];
}
