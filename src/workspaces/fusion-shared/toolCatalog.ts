/**
 * Node catalogue for the Fusion and Nuke views: each entry builds a compModel
 * node. Effect stacks come from an injected factory so this module stays pure
 * (the registry lives in src/fx).
 */
import type { CompNode, CompNodeType, Composition } from './compModel.ts';
import { createNode } from './compModel.ts';
import { uniqueNodeName } from './compModelExt.ts';
import type { FxStack } from '../../fx/types.ts';
import { CLASS_PARAM, type CompNodeClass } from './nodeClass.ts';
import { NK_TOOL_ENTRIES, type NkToolEntry } from './nk/registry.ts';

export type FxKind = 'grade' | 'blur' | 'any';

export type ToolBuildContext = {
  /** Effect stack for fx-based tools (null → leave empty). */
  fxStack(kind: FxKind): FxStack | null;
  /** Media for MediaIn / Read when nothing else is chosen. */
  defaultMediaId?: string | null;
};

export type ToolDef = {
  id: string;
  /** Name shown in menus and the toolbar. */
  label: string;
  /** Abbreviation (Fusion toolbar tile / Nuke hotkey hint). */
  short: string;
  /** Base for the node name (Merge → Merge1). */
  nameBase: string;
  type: CompNodeType;
  cls: CompNodeClass;
  keywords: string[];
  description: string;
  params?: CompNode['params'];
  fx?: FxKind;
  /** Mask tools attach to a merge's mask input instead of the main pipe. */
  mask?: boolean;
  /** Float (nk) node category for menus (Image, Color, Merge, …). */
  category?: string;
};

const tool = (def: ToolDef) => def;

/** Fusion-page tool set (names follow the Fusion vocabulary, descriptions German). */
export const FUSION_TOOLS: ToolDef[] = [
  tool({ id: 'Background', label: 'Background', short: 'Bg', nameBase: 'Background', type: 'solid', cls: 'solid', keywords: ['farbe', 'fläche', 'solid', 'hintergrund', 'color'], description: 'Farbfläche' }),
  tool({ id: 'TextPlus', label: 'Text+', short: 'Txt+', nameBase: 'Text', type: 'text', cls: 'text', keywords: ['text', 'titel', 'title', 'schrift'], description: 'Text-Generator' }),
  tool({ id: 'Merge', label: 'Merge', short: 'Mrg', nameBase: 'Merge', type: 'merge', cls: 'merge', keywords: ['composite', 'over', 'mischen', 'blend', 'zusammenfügen'], description: 'Vordergrund über Hintergrund' }),
  tool({ id: 'Transform', label: 'Transform', short: 'Xf', nameBase: 'Transform', type: 'transform', cls: 'transform', keywords: ['position', 'move', 'scale', 'rotate', 'größe', 'drehen'], description: 'Position, Größe, Drehung' }),
  tool({ id: 'EllipseMask', label: 'Ellipse', short: 'Elp', nameBase: 'Ellipse', type: 'mask', cls: 'mask', keywords: ['mask', 'maske', 'kreis', 'circle', 'oval'], description: 'Elliptische Maske', params: { shape: 'ellipse' }, mask: true }),
  tool({ id: 'RectangleMask', label: 'Rectangle', short: 'Rct', nameBase: 'Rectangle', type: 'mask', cls: 'mask', keywords: ['mask', 'maske', 'rechteck', 'box', 'polygon'], description: 'Rechteckige Maske', params: { shape: 'rectangle', w: 0.6, h: 0.4 }, mask: true }),
  tool({ id: 'ColorCorrector', label: 'Color Corrector', short: 'CC', nameBase: 'ColorCorrector', type: 'fx', cls: 'grade', keywords: ['grade', 'farbe', 'korrektur', 'color', 'primary'], description: 'Farbkorrektur (GPU)', fx: 'grade', params: { [CLASS_PARAM]: 'grade' } }),
  tool({ id: 'Blur', label: 'Blur', short: 'Blur', nameBase: 'Blur', type: 'fx', cls: 'blur', keywords: ['weichzeichner', 'unschärfe', 'gaussian', 'soft'], description: 'Weichzeichner (GPU)', fx: 'blur', params: { [CLASS_PARAM]: 'blur' } }),
  tool({ id: 'FX', label: 'GPU-Effekt', short: 'FX', nameBase: 'FX', type: 'fx', cls: 'fx', keywords: ['effekt', 'effect', 'plugin', 'ofx', 'Buckswood Post Plugins', 'lens', 'film'], description: 'Beliebiger GPU-Effekt', fx: 'any' }),
  tool({ id: 'MediaIn', label: 'MediaIn', short: 'MI', nameBase: 'MediaIn', type: 'media', cls: 'media', keywords: ['loader', 'read', 'clip', 'medien', 'bild', 'video'], description: 'Medien aus dem Projekt' }),
  tool({ id: 'MediaOut', label: 'MediaOut', short: 'MO', nameBase: 'MediaOut', type: 'output', cls: 'output', keywords: ['saver', 'output', 'ausgabe', 'write'], description: 'Ausgabe der Komposition' }),
  tool({ id: 'Text3D', label: 'Text 3D', short: '3Txt', nameBase: 'Text3D', type: 'text3d', cls: 'text3d', keywords: ['3d', 'titel', 'title', 'extrude', 'schrift', 'text3d'], description: 'Extrudierter 3D-Text' }),
  tool({ id: 'ImagePlane3D', label: 'Image Plane 3D', short: '3Im', nameBase: 'ImagePlane3D', type: 'card3d', cls: 'card3d', keywords: ['3d', 'card', 'ebene', 'layer', 'bildebene', 'plane'], description: 'Bild als Ebene im 3D-Raum' }),
  tool({ id: 'Camera3D', label: 'Camera 3D', short: '3Cm', nameBase: 'Camera3D', type: 'camera3d', cls: 'camera3d', keywords: ['3d', 'kamera', 'camera', 'perspektive'], description: '3D-Kamera' }),
  tool({ id: 'DepthMap', label: 'Depth Map', short: 'Dep', nameBase: 'DepthMap', type: 'depth', cls: 'depth', keywords: ['depth', 'tiefe', 'z', 'depth anything', 'zdepth', 'tiefenkarte'], description: 'Tiefenschätzung der Plate (lokal)' }),
  tool({ id: 'Renderer3D', label: 'Renderer 3D', short: '3Rn', nameBase: 'Renderer3D', type: 'render3d', cls: 'render3d', keywords: ['3d', 'render', 'merge3d', 'scene', 'szene', 'okklusion'], description: '3D-Szene über der Plate rendern' }),
];

/** Float (nk) classes as tools: one compModel type, the class in params.op. */
const nkTool = (entry: NkToolEntry): ToolDef => ({
  id: entry.id,
  label: entry.label,
  short: entry.id === 'Merge2' ? 'M' : entry.id === 'Grade' ? 'G' : entry.id === 'Blur' ? 'B' : entry.id === 'Transform' ? 'T' : entry.label.slice(0, 4),
  nameBase: entry.op === 'Merge2' ? 'Merge' : entry.op,
  type: 'nk',
  cls: 'nk',
  keywords: [...entry.keywords, entry.cat.toLowerCase(), 'nuke', 'float'],
  description: entry.description,
  params: entry.params as CompNode['params'],
  category: entry.cat,
});

export const NK_TOOLS: ToolDef[] = NK_TOOL_ENTRIES.map(nkTool);

/** Classes that win ties in the Tab menu (Nuke muscle memory: gr → Grade, m → Merge). */
const NK_FIRST = ['Grade', 'Merge2', 'Blur', 'Transform', 'Shuffle', 'Copy', 'Premult', 'Unpremult', 'ColorCorrect', 'Keyer', 'Defocus', 'Dilate', 'Crop', 'Reformat', 'Lens'];

/** Legacy layer/GPU classes of the Nuke view (8-bit canvas pipeline). */
const NUKE_LEGACY_TOOLS: ToolDef[] = [
  tool({ id: 'Read', label: 'Read', short: 'R', nameBase: 'Read', type: 'media', cls: 'media', keywords: ['loader', 'mediain', 'clip', 'footage', 'medien'], description: 'Medien lesen' }),
  tool({ id: 'ConstantLayer', label: 'Constant (Layer)', short: 'Const', nameBase: 'Constant', type: 'solid', cls: 'solid', keywords: ['solid', 'background', 'farbe', 'color'], description: 'Konstante Farbe' }),
  tool({ id: 'Text', label: 'Text', short: 'Txt', nameBase: 'Text', type: 'text', cls: 'text', keywords: ['titel', 'title', 'schrift'], description: 'Text' }),
  tool({ id: 'Merge', label: 'Merge (Layer)', short: 'ML', nameBase: 'Merge', type: 'merge', cls: 'merge', keywords: ['over', 'composite', 'layer', 'blend mode'], description: 'Ebenen-Merge (8 Bit, Blend-Modi)' }),
  tool({ id: 'TransformLayer', label: 'Transform (Layer)', short: 'TL', nameBase: 'Transform', type: 'transform', cls: 'transform', keywords: ['translate', 'scale', 'rotate', 'position', 'layer'], description: 'Ebenen-Transform (8 Bit)' }),
  tool({ id: 'GradeGPU', label: 'Grade (GPU)', short: 'GG', nameBase: 'GradeGPU', type: 'fx', cls: 'grade', keywords: ['color', 'farbe', 'primary', 'color page'], description: 'Primary Grade der Color-Seite (GPU)', fx: 'grade', params: { [CLASS_PARAM]: 'grade' } }),
  tool({ id: 'BlurGPU', label: 'Blur (GPU)', short: 'BG', nameBase: 'BlurGPU', type: 'fx', cls: 'blur', keywords: ['weichzeichner', 'gpu', 'soft'], description: 'Weichzeichner (GPU)', fx: 'blur', params: { [CLASS_PARAM]: 'blur' } }),
  tool({ id: 'RotoRadial', label: 'Roto Radial', short: 'O', nameBase: 'Roto', type: 'mask', cls: 'mask', keywords: ['roto', 'mask', 'ellipse', 'maske', 'kreis'], description: 'Elliptische Maske', params: { shape: 'ellipse' }, mask: true }),
  tool({ id: 'RotoRectangle', label: 'Roto Rectangle', short: 'RR', nameBase: 'Roto', type: 'mask', cls: 'mask', keywords: ['roto', 'mask', 'maske', 'box'], description: 'Rechteckige Maske', params: { shape: 'rectangle', w: 0.6, h: 0.4 }, mask: true }),
  tool({ id: 'OFX', label: 'GPU-Effekt', short: 'FX', nameBase: 'Effect', type: 'fx', cls: 'fx', keywords: ['ofx', 'plugin', 'effect', 'effekt', 'Buckswood Post Plugins', 'lens', 'film'], description: 'Beliebiger GPU-Effekt', fx: 'any' }),
  tool({ id: 'Dot', label: 'Dot', short: '.', nameBase: 'Dot', type: 'fx', cls: 'dot', keywords: ['route', 'elbow', 'punkt', 'umleiten'], description: 'Leitungspunkt', params: { [CLASS_PARAM]: 'dot' } }),
  tool({ id: 'Write', label: 'Write', short: 'W', nameBase: 'Write', type: 'output', cls: 'output', keywords: ['output', 'saver', 'mediaout', 'render', 'ausgabe'], description: 'Ausgabe der Komposition' }),
  tool({ id: 'Text3DNuke', label: 'Text3D', short: 'T3', nameBase: 'Text3D', type: 'text3d', cls: 'text3d', keywords: ['3d', 'titel', 'title', 'extrude', 'schrift'], description: 'Extrudierter 3D-Text' }),
  tool({ id: 'Card', label: 'Card', short: 'Card', nameBase: 'Card', type: 'card3d', cls: 'card3d', keywords: ['3d', 'card', 'ebene', 'plane'], description: 'Bild als Karte im 3D-Raum' }),
  tool({ id: 'Camera', label: 'Camera', short: 'Cam', nameBase: 'Camera', type: 'camera3d', cls: 'camera3d', keywords: ['3d', 'kamera', 'camera'], description: '3D-Kamera' }),
  tool({ id: 'DepthGenerator', label: 'DepthGenerator', short: 'DG', nameBase: 'DepthGenerator', type: 'depth', cls: 'depth', keywords: ['depth', 'tiefe', 'z', 'depth anything'], description: 'Tiefenschätzung der Plate (lokal)' }),
  tool({ id: 'ScanlineRender', label: 'ScanlineRender', short: 'SR', nameBase: 'ScanlineRender', type: 'render3d', cls: 'render3d', keywords: ['3d', 'render', 'scene', 'szene'], description: '3D-Szene über der Plate rendern' }),
];

/** Nuke-view node classes: Read/Write and 3D from the layer pipeline, everything else as float (nk) nodes. */
export const NUKE_TOOLS: ToolDef[] = [
  ...NK_FIRST.map((id) => NK_TOOLS.find((def) => def.id === id)!).filter(Boolean),
  ...NUKE_LEGACY_TOOLS,
  ...NK_TOOLS.filter((def) => !NK_FIRST.includes(def.id)),
];

/** Builds the node for a tool. Output tools return null (one output per comp). */
export function buildToolNode(def: ToolDef, comp: Composition, ctx: ToolBuildContext, pos: { x: number; y: number }): CompNode | null {
  if (def.type === 'output') return null;
  const stack = def.fx ? ctx.fxStack(def.fx) : null;
  return createNode(def.type, {
    name: uniqueNodeName(comp, def.nameBase),
    x: pos.x,
    y: pos.y,
    params: { ...(def.params ?? {}) },
    mediaId: def.type === 'media' ? ctx.defaultMediaId ?? undefined : undefined,
    fxStack: def.type === 'fx' ? stack ?? [] : undefined,
  });
}
