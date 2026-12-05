/**
 * Nuke-style node definitions (nk nodes). One compModel node type (`nk`)
 * carries the class in its `op` param; everything else is data in this
 * registry: inputs, knobs and a pure float processing function.
 */
import type { FImg } from './image.ts';

export type NkCategory = 'Image' | 'Draw' | 'Channel' | 'Color' | 'Keyer' | 'Merge' | 'Transform' | 'Filter' | 'Lens' | 'Other';

export type NkOption = { value: string; label: string };

export type NkParamDef =
  | { t: 'f'; key: string; label: string; def: number; min: number; max: number; step?: number; unit?: string; hint?: string }
  | { t: 'i'; key: string; label: string; def: number; min: number; max: number; hint?: string }
  /** Colour/vector knob: `key` for all channels, `key_r`/`key_g`/`key_b`/`key_a` per channel (they win when set). */
  | { t: 'v'; key: string; label: string; def: number | number[]; min: number; max: number; step?: number; n: 3 | 4; hint?: string }
  | { t: 'b'; key: string; label: string; def: boolean; hint?: string }
  | { t: 'e'; key: string; label: string; def: string; options: NkOption[]; hint?: string }
  | { t: 's'; key: string; label: string; def: string; multiline?: boolean; hint?: string };

/** Ports of the generic nk node: `input` (B / main pipe), `a` (A / second input), `mask`. */
export type NkPort = 'input' | 'a' | 'mask';
export const NK_PORTS: NkPort[] = ['input', 'a', 'mask'];

export type ParamReader = {
  n(key: string, fallback?: number): number;
  s(key: string, fallback?: string): string;
  b(key: string, fallback?: boolean): boolean;
  /** Vector knob channel c (0 = r … 3 = a). */
  v(key: string, c: number): number;
};

export type NkContext = {
  w: number;
  h: number;
  /** Pixel scale of this render relative to the comp size (proxy renders < 1). */
  scale: number;
  time: number;
  frame: number;
  fps: number;
  p: ParamReader;
  /** Input image or null when unconnected. The main input is already unpremultiplied when the (un)premult knob is on. */
  input(port: 'input' | 'a'): FImg | null;
  /** Input image or a black frame. */
  inputOrBlack(port: 'input' | 'a'): FImg;
};

export type NkCommon = {
  /** Default of the `channels` knob (which channels the result is written to). */
  channels?: 'rgba' | 'rgb' | 'alpha';
  /** Offer "(un)premult by alpha" (colour corrections). */
  unpremult?: boolean;
  /** Mask input + mix knob (default true). */
  mask?: boolean;
};

/** A named set of knob values (Lens looks, imported presets). */
export type NkPreset = { id: string; label: string; description?: string; source?: 'builtin' | 'import'; params: Record<string, number | string | boolean> };

export type NkOpDef = {
  /** Class / tool id (Nuke class name). */
  id: string;
  label: string;
  cat: NkCategory;
  description: string;
  /** Used image inputs (mask is added by `common.mask`). Empty = generator. */
  inputs: Array<'input' | 'a'>;
  /** Labels in the node graph, e.g. { input: 'B', a: 'A' }. */
  inputLabels?: Partial<Record<'input' | 'a', string>>;
  params: NkParamDef[];
  common?: NkCommon;
  process(ctx: NkContext): FImg;
  /** Not a Nuke stock node (community gizmo style) — marked in menus. */
  gizmo?: boolean;
  keywords?: string[];
  /** Looks that set many knobs at once (the editor shows a preset menu). */
  presets?: () => NkPreset[];
};
