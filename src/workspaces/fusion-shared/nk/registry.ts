/** All nk node classes in one place: lookup by class id plus menu metadata. */
import { COLOR_OPS } from './opsColor.ts';
import { FILTER_OPS } from './opsFilter.ts';
import { IMAGE_OPS } from './opsImage.ts';
import { LENS_OPS } from './opsLens.ts';
import { MERGE_OPS, MERGE_PRESET_TOOLS } from './opsMerge.ts';
import { TRANSFORM_OPS } from './opsTransform.ts';
import { nkDefaults } from './framework.ts';
import type { NkCategory, NkOpDef } from './types.ts';

export const NK_OPS: NkOpDef[] = [...IMAGE_OPS, ...COLOR_OPS, ...MERGE_OPS, ...TRANSFORM_OPS, ...FILTER_OPS, ...LENS_OPS];

const BY_ID = new Map(NK_OPS.map((op) => [op.id.toLowerCase(), op]));

export const getNkOp = (id: unknown): NkOpDef | null => (typeof id === 'string' ? BY_ID.get(id.toLowerCase()) ?? null : null);

/** Nuke menu order and colours of the categories (node tile colour in the graph). */
export const NK_CATEGORIES: Array<{ cat: NkCategory; label: string; color: string }> = [
  { cat: 'Image', label: 'Image', color: '#8a8a8a' },
  { cat: 'Draw', label: 'Draw', color: '#9aa7c4' },
  { cat: 'Channel', label: 'Channel', color: '#6e8fbf' },
  { cat: 'Color', label: 'Color', color: '#7fa66b' },
  { cat: 'Keyer', label: 'Keyer', color: '#4fa59a' },
  { cat: 'Merge', label: 'Merge', color: '#5d7fa8' },
  { cat: 'Transform', label: 'Transform', color: '#a589c6' },
  { cat: 'Filter', label: 'Filter', color: '#c4995a' },
  { cat: 'Lens', label: 'Lens', color: '#c27a8e' },
  { cat: 'Other', label: 'Other', color: '#777777' },
];

export const nkCategoryColor = (cat: NkCategory | undefined) => NK_CATEGORIES.find((c) => c.cat === cat)?.color ?? '#777777';

/** Port labels shown in the graph for an nk node (B/A for merges, Source/Depth for lenses …). */
export function nkPortLabel(op: NkOpDef | null, port: string): string {
  if (port === 'mask') return 'mask';
  return op?.inputLabels?.[port as 'input' | 'a'] ?? (port === 'input' ? '' : port.toUpperCase());
}

/** Ports an nk node of this class actually uses (unused ports stay hidden). */
export function nkUsedPorts(op: NkOpDef | null): string[] {
  if (!op) return ['input'];
  const ports: string[] = [...op.inputs];
  if (op.common?.mask !== false && op.inputs.length > 0) ports.push('mask');
  return ports;
}

export type NkToolEntry = { id: string; label: string; op: string; cat: NkCategory; description: string; keywords: string[]; params: Record<string, unknown>; gizmo?: boolean };

/** Tab-menu entries: every class plus the Merge operation shortcuts (Merge › plus …). */
export const NK_TOOL_ENTRIES: NkToolEntry[] = [
  ...NK_OPS.map((op) => ({ id: op.id, label: op.label, op: op.id, cat: op.cat, description: op.description, keywords: op.keywords ?? [], params: { ...nkDefaults(op), op: op.id }, gizmo: op.gizmo })),
  ...MERGE_PRESET_TOOLS.filter((m) => m.opName !== 'over').map(({ opName, description }) => {
    const merge = getNkOp('Merge2')!;
    return { id: `Merge:${opName}`, label: `Merge (${opName})`, op: 'Merge2', cat: 'Merge' as NkCategory, description, keywords: ['merge', opName], params: { ...nkDefaults(merge), op: 'Merge2', operation: opName } };
  }),
];
