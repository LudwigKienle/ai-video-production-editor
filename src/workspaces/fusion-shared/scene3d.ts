/**
 * 3D compositing on the shared composition graph (pure part, no DOM / three).
 *
 * Node roles (Fusion vocabulary, Nuke names in brackets):
 *   Text3D (Text3D)          extruded 3D text, own transform + material
 *   ImagePlane3D (Card)      any 2D branch as a textured card in 3D space
 *   Camera3D (Camera)        perspective camera, keyframable
 *   DepthMap (DepthGenerator) monocular depth of the plate (white = near)
 *   Renderer3D (ScanlineRender)  plate (bg) + depth + camera + up to four
 *                            objects → image; objects are hidden where the
 *                            plate is closer to the camera than they are.
 *
 * Everything is a plain node with numeric params, so keyframes, the inspector
 * and the MCP tools work unchanged. Units: scene units (≈ metres), degrees.
 */
import type { CompNode, Composition, CompParamValue } from './compModel.ts';
import { addNode, connect, createNode, getNode, paramsAt } from './compModel.ts';
import { consumersOf, insertNodeAfter, uniqueNodeName } from './compModelExt.ts';

export const OBJECT_PORTS = ['obj1', 'obj2', 'obj3', 'obj4'] as const;
export const is3dObjectType = (type: CompNode['type']) => type === 'text3d' || type === 'card3d';
export const is3dType = (type: CompNode['type']) => type === 'text3d' || type === 'card3d' || type === 'camera3d' || type === 'depth' || type === 'render3d';

const num = (value: CompParamValue | undefined, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const str = (value: CompParamValue | undefined, fallback: string) => (typeof value === 'string' ? value : fallback);
const bool = (value: CompParamValue | undefined, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

export type Vec3 = [number, number, number];

export type Transform3d = { position: Vec3; rotationDeg: Vec3; scale: number };

export type CameraSpec = Transform3d & { fov: number; near: number; far: number };

export type Text3dSpec = Transform3d & {
  kind: 'text3d';
  nodeId: string;
  text: string;
  font: string;
  fontFile: string;
  size: number;
  extrude: number;
  bevel: number;
  bevelSegments: number;
  curveSegments: number;
  letterSpacing: number;
  color: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveIntensity: number;
  opacity: number;
};

export type Card3dSpec = Transform3d & { kind: 'card3d'; nodeId: string; width: number; opacity: number; unlit: boolean; inputId: string | null };

export type Object3dSpec = Text3dSpec | Card3dSpec;

export type RenderOutput = 'comp' | 'objects' | 'depth' | 'plate';
export type PlateMode = 'screen' | 'displaced' | 'points';
export type DepthEncoding = 'disparity' | 'linear';

export type Render3dSettings = {
  output: RenderOutput;
  plateMode: PlateMode;
  occlusion: boolean;
  depthEncoding: DepthEncoding;
  depthNear: number;
  depthFar: number;
  softness: number;
  meshDetail: number;
  pointSize: number;
  keyIntensity: number;
  keyAzimuth: number;
  keyElevation: number;
  keyColor: string;
  ambient: number;
  rimIntensity: number;
};

export const DEFAULT_CAMERA: CameraSpec = { position: [0, 0, 8], rotationDeg: [0, 0, 0], scale: 1, fov: 30, near: 0.05, far: 2000 };

const transformOf = (p: Record<string, CompParamValue>): Transform3d => ({
  position: [num(p.px, 0), num(p.py, 0), num(p.pz, 0)],
  rotationDeg: [num(p.rx, 0), num(p.ry, 0), num(p.rz, 0)],
  scale: num(p.scale, 1),
});

export function cameraSpecAt(node: CompNode | undefined, time: number, base = false): CameraSpec {
  if (!node || node.type !== 'camera3d') return DEFAULT_CAMERA;
  const p = base ? node.params : paramsAt(node, time);
  return {
    ...transformOf(p),
    position: [num(p.px, 0), num(p.py, 0), num(p.pz, 8)],
    fov: Math.min(170, Math.max(1, num(p.fov, 30))),
    near: Math.max(1e-4, num(p.near, 0.05)),
    far: Math.max(num(p.near, 0.05) + 1e-3, num(p.far, 2000)),
  };
}

export function objectSpecAt(node: CompNode, time: number): Object3dSpec | null {
  const p = paramsAt(node, time);
  if (node.type === 'text3d') {
    return {
      kind: 'text3d',
      nodeId: node.id,
      ...transformOf(p),
      text: str(p.text, 'Text'),
      font: str(p.font, 'helvetiker_bold'),
      fontFile: str(p.fontFile, '').trim(),
      size: Math.max(0.001, num(p.size, 0.8)),
      extrude: Math.max(0, num(p.extrude, 0.12)),
      bevel: Math.max(0, num(p.bevel, 0.015)),
      bevelSegments: Math.round(Math.min(12, Math.max(1, num(p.bevelSegments, 3)))),
      curveSegments: Math.round(Math.min(48, Math.max(1, num(p.curveSegments, 8)))),
      letterSpacing: num(p.letterSpacing, 0),
      color: str(p.color, '#f2efe8'),
      metalness: Math.min(1, Math.max(0, num(p.metalness, 0.1))),
      roughness: Math.min(1, Math.max(0, num(p.roughness, 0.45))),
      emissive: str(p.emissive, '#000000'),
      emissiveIntensity: Math.max(0, num(p.emissiveIntensity, 0)),
      opacity: Math.min(1, Math.max(0, num(p.opacity, 1))),
    };
  }
  if (node.type === 'card3d') {
    return {
      kind: 'card3d',
      nodeId: node.id,
      ...transformOf(p),
      width: Math.max(0.001, num(p.width, 4)),
      opacity: Math.min(1, Math.max(0, num(p.opacity, 1))),
      unlit: bool(p.unlit, true),
      inputId: node.inputs.input ?? null,
    };
  }
  return null;
}

export function render3dSettingsAt(node: CompNode, time: number): Render3dSettings {
  const p = paramsAt(node, time);
  const near = Math.max(1e-3, num(p.depthNear, 3));
  const output = str(p.output, 'comp');
  const plateMode = str(p.plateMode, 'screen');
  return {
    output: (['comp', 'objects', 'depth', 'plate'].includes(output) ? output : 'comp') as RenderOutput,
    plateMode: (['screen', 'displaced', 'points'].includes(plateMode) ? plateMode : 'screen') as PlateMode,
    occlusion: bool(p.occlusion, true),
    depthEncoding: str(p.depthEncoding, 'disparity') === 'linear' ? 'linear' : 'disparity',
    depthNear: near,
    depthFar: Math.max(near + 1e-3, num(p.depthFar, 60)),
    softness: Math.max(0, num(p.softness, 0.25)),
    meshDetail: Math.round(Math.min(1024, Math.max(16, num(p.meshDetail, 256)))),
    pointSize: Math.min(32, Math.max(0.5, num(p.pointSize, 2))),
    keyIntensity: Math.max(0, num(p.keyIntensity, 2.4)),
    keyAzimuth: num(p.keyAzimuth, 35),
    keyElevation: num(p.keyElevation, 40),
    keyColor: str(p.keyColor, '#fff4e6'),
    ambient: Math.max(0, num(p.ambient, 0.35)),
    rimIntensity: Math.max(0, num(p.rimIntensity, 0.8)),
  };
}

/**
 * Depth map value (0..1, 1 = near, as Depth Anything writes it) → distance
 * from the camera in scene units. `disparity`: the map is relative inverse
 * depth (monocular estimators), so near/far are mapped in 1/z. `linear`: a
 * classic z-pass normalised between near and far.
 */
export function decodeDepth(value: number, near: number, far: number, encoding: DepthEncoding): number {
  const v = Math.min(1, Math.max(0, value));
  if (encoding === 'linear') return far - v * (far - near);
  const invNear = 1 / near;
  const invFar = 1 / far;
  return 1 / (invFar + v * (invNear - invFar));
}

/** Inverse of decodeDepth (scene distance → map value). */
export function encodeDepth(distance: number, near: number, far: number, encoding: DepthEncoding): number {
  const z = Math.min(far, Math.max(near, distance));
  if (encoding === 'linear') return (far - z) / (far - near);
  return (1 / z - 1 / far) / (1 / near - 1 / far);
}

/** Model input size: short side `resolution`, both sides multiples of 14 (ViT patch), long side capped at 2×. */
export function depthInputSize(width: number, height: number, resolution: number): { width: number; height: number } {
  const res = Math.max(14, Math.round(resolution / 14) * 14);
  const aspect = width / Math.max(1, height);
  const snap = (value: number) => Math.max(14, Math.round(value / 14) * 14);
  if (aspect >= 1) return { height: res, width: Math.min(res * 2, snap(res * aspect)) };
  return { width: res, height: Math.min(res * 2, snap(res / aspect)) };
}

/** Normalises raw model output (any range, larger = nearer) to 0..1 in place; returns min/max. */
export function normalizeDepth(values: Float32Array, invert = false): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const range = max - min || 1;
  for (let i = 0; i < values.length; i += 1) {
    const v = (values[i] - min) / range;
    values[i] = invert ? 1 - v : v;
  }
  return { min, max };
}

/** Stable signature of a node's upstream subgraph (params, media, keyframes) — cache key for depth results. */
export function upstreamSignature(comp: Composition, nodeId: string | null | undefined): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string | null | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const node = getNode(comp, id);
    if (!node) return;
    parts.push(JSON.stringify([node.id, node.type, node.enabled, node.mediaId ?? null, node.params, node.keyframes ?? null, node.inPoint ?? null, node.outPoint ?? null, node.fxStack ?? null]));
    for (const src of Object.values(node.inputs)) visit(src);
  };
  visit(nodeId);
  let hash = 2166136261;
  const text = parts.join('|');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

// ---------------------------------------------------------------- graph helpers

const freeObjectPort = (render: CompNode) => OBJECT_PORTS.find((port) => !render.inputs[port]) ?? null;

/** The Renderer3D a node belongs to (consumer of it, or the only one in the comp). */
export function findRenderer(comp: Composition, nearId: string | null): CompNode | undefined {
  const near = getNode(comp, nearId);
  if (near?.type === 'render3d') return near;
  if (near) {
    const consumer = consumersOf(comp, near.id)
      .map((ref) => getNode(comp, ref.nodeId))
      .find((node) => node?.type === 'render3d');
    if (consumer) return consumer;
  }
  const all = comp.nodes.filter((node) => node.type === 'render3d');
  return all.length === 1 ? all[0] : undefined;
}

/** Inserts a Renderer3D downstream of `plateId` (plate → bg, former consumers now read the renderer). */
export function insertRenderer(comp: Composition, plateId: string | null, init: Partial<CompNode> = {}): { comp: Composition; rendererId: string } {
  const plate = getNode(comp, plateId);
  const render = createNode('render3d', { name: uniqueNodeName(comp, 'Renderer3D'), x: (plate?.x ?? 0) + 170, y: plate?.y ?? 0, ...init });
  return { comp: insertNodeAfter(comp, render, plate?.id ?? null), rendererId: render.id };
}

/**
 * Adds a 3D node the way the Fusion page does it for the selection:
 * - Text3D / ImagePlane3D → next free object input of the selected (or only)
 *   Renderer3D; with an image node selected a Renderer3D is created over it.
 *   ImagePlane3D takes the selected image as its texture.
 * - Camera3D → camera input of the renderer.
 * - DepthMap → reads the selected image (or the renderer's plate) and feeds
 *   the renderer's depth input; the main pipe is not rewired.
 * - Renderer3D → inserted after the selection (selection = plate).
 */
export function add3dNode(comp: Composition, node: CompNode, selectedId: string | null): Composition {
  const selected = getNode(comp, selectedId);
  const selectable = selected && selected.id !== comp.outputNodeId ? selected : undefined;
  if (node.type === 'render3d') return insertNodeAfter(comp, node, selectable?.id ?? null);

  if (node.type === 'depth') {
    let next = addNode(comp, node);
    const renderer = findRenderer(next, selectable?.id ?? null);
    const source = selectable && selectable.type !== 'render3d' && !is3dObjectType(selectable.type) && selectable.type !== 'camera3d' ? selectable.id : renderer?.inputs.bg ?? null;
    if (source) next = connect(next, source, node.id, 'input');
    if (renderer) next = connect(next, node.id, renderer.id, 'depth');
    return next;
  }

  if (node.type === 'camera3d') {
    let next = addNode(comp, node);
    const renderer = findRenderer(next, selectable?.id ?? null);
    if (renderer) next = connect(next, node.id, renderer.id, 'camera');
    return next;
  }

  if (is3dObjectType(node.type)) {
    let next = addNode(comp, node);
    // ImagePlane3D: the selected 2D branch becomes its texture.
    if (node.type === 'card3d' && selectable && !is3dType(selectable.type)) next = connect(next, selectable.id, node.id, 'input');
    let renderer = findRenderer(next, selectable?.id ?? null);
    if (!renderer && selectable && !is3dType(selectable.type) && node.type === 'text3d') {
      const inserted = insertRenderer(next, selectable.id);
      next = inserted.comp;
      renderer = getNode(next, inserted.rendererId);
    }
    if (!renderer) {
      const inserted = insertRenderer(next, null, { x: node.x + 170, y: node.y });
      next = inserted.comp;
      renderer = getNode(next, inserted.rendererId);
    }
    const port = renderer ? freeObjectPort(renderer) : null;
    if (renderer && port) next = connect(next, node.id, renderer.id, port);
    return next;
  }
  return insertNodeAfter(comp, node, selectable?.id ?? null);
}

export type TitleRigOptions = {
  text?: string;
  fontFile?: string;
  withDepth?: boolean;
  params?: Record<string, CompParamValue>;
};

/**
 * One call: plate → Renderer3D (bg) with Text3D (obj1), Camera3D and — unless
 * withDepth is false — a DepthMap of the plate for occlusion.
 */
export function buildTitleRig(comp: Composition, plateId: string | null, options: TitleRigOptions = {}): { comp: Composition; ids: { renderer: string; text: string; camera: string; depth: string | null } } {
  const plate = getNode(comp, plateId);
  const baseX = plate?.x ?? 0;
  const baseY = plate?.y ?? 0;
  const inserted = insertRenderer(comp, plate?.id ?? null);
  let next = inserted.comp;
  const text = createNode('text3d', {
    name: uniqueNodeName(next, 'Text3D'),
    x: baseX + 170,
    y: baseY - 90,
    params: { ...(options.text ? { text: options.text } : {}), ...(options.fontFile ? { fontFile: options.fontFile } : {}), ...(options.params ?? {}) },
  });
  next = connect(addNode(next, text), text.id, inserted.rendererId, 'obj1');
  const camera = createNode('camera3d', { name: uniqueNodeName(next, 'Camera3D'), x: baseX + 340, y: baseY - 90 });
  next = connect(addNode(next, camera), camera.id, inserted.rendererId, 'camera');
  let depthId: string | null = null;
  if (options.withDepth !== false && plate) {
    const depth = createNode('depth', { name: uniqueNodeName(next, 'DepthMap'), x: baseX + 60, y: baseY + 90 });
    next = connect(addNode(next, depth), plate.id, depth.id, 'input');
    next = connect(next, depth.id, inserted.rendererId, 'depth');
    depthId = depth.id;
  }
  return { comp: next, ids: { renderer: inserted.rendererId, text: text.id, camera: camera.id, depth: depthId } };
}
