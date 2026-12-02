import test from 'node:test';
import assert from 'node:assert/strict';

import { addNode, connect, createComposition, createNode, getNode, setKeyframe } from './compModel.ts';
import {
  add3dNode,
  buildTitleRig,
  cameraSpecAt,
  decodeDepth,
  depthInputSize,
  encodeDepth,
  findRenderer,
  normalizeDepth,
  objectSpecAt,
  render3dSettingsAt,
  upstreamSignature,
} from './scene3d.ts';

const plateComp = () => {
  let comp = createComposition();
  const plate = createNode('media', { id: 'plate', name: 'MediaIn1', mediaId: 'm1' });
  comp = addNode(comp, plate);
  return connect(comp, 'plate', comp.outputNodeId, 'input');
};

test('depth decode/encode: disparity and linear round-trip, near/far ends', () => {
  for (const encoding of ['disparity', 'linear'] as const) {
    assert.ok(Math.abs(decodeDepth(1, 2, 50, encoding) - 2) < 1e-9);
    assert.ok(Math.abs(decodeDepth(0, 2, 50, encoding) - 50) < 1e-9);
    for (const z of [2.5, 7, 19, 44]) assert.ok(Math.abs(decodeDepth(encodeDepth(z, 2, 50, encoding), 2, 50, encoding) - z) < 1e-6);
  }
  // Disparity spends more of the range on near distances than linear.
  assert.ok(decodeDepth(0.5, 2, 50, 'disparity') < decodeDepth(0.5, 2, 50, 'linear'));
});

test('depth model input: multiples of 14, short side = resolution, long side capped', () => {
  assert.deepEqual(depthInputSize(1920, 1080, 518), { width: 924, height: 518 });
  const wide = depthInputSize(2390, 1000, 518);
  assert.equal(wide.height, 518);
  assert.equal(wide.width % 14, 0);
  assert.ok(wide.width <= 1036);
  const tall = depthInputSize(1080, 1920, 364);
  assert.equal(tall.width, 364);
  assert.equal(tall.height % 14, 0);
});

test('normalizeDepth maps to 0..1 and can invert', () => {
  const values = new Float32Array([2, 4, 6]);
  normalizeDepth(values);
  assert.deepEqual([...values], [0, 0.5, 1]);
  const inv = new Float32Array([2, 4, 6]);
  normalizeDepth(inv, true);
  assert.deepEqual([...inv], [1, 0.5, 0]);
});

test('Text3D spec follows keyframes; camera base pose ignores keyframes', () => {
  let text = createNode('text3d', { id: 't', params: { text: 'WER KLOPFT DA?' } });
  text = setKeyframe(text, 'pz', 0, -2);
  text = setKeyframe(text, 'pz', 2, 0);
  const spec = objectSpecAt(text, 1);
  assert.equal(spec?.kind, 'text3d');
  assert.equal(spec?.position[2], -1);
  assert.equal(spec && spec.kind === 'text3d' ? spec.text : '', 'WER KLOPFT DA?');

  let cam = createNode('camera3d', { id: 'c' });
  cam = setKeyframe(cam, 'pz', 0, 10);
  cam = setKeyframe(cam, 'pz', 1, 6);
  assert.equal(cameraSpecAt(cam, 1).position[2], 6);
  assert.equal(cameraSpecAt(cam, 1, true).position[2], 8);
  assert.equal(cameraSpecAt(undefined, 0).fov, 30);
});

test('Renderer3D settings are clamped and validated', () => {
  const node = createNode('render3d', { params: { output: 'bogus', plateMode: 'points', depthNear: 5, depthFar: 1, meshDetail: 5000 } });
  const s = render3dSettingsAt(node, 0);
  assert.equal(s.output, 'comp');
  assert.equal(s.plateMode, 'points');
  assert.ok(s.depthFar > s.depthNear);
  assert.equal(s.meshDetail, 1024);
});

test('title rig: plate → Renderer3D with Text3D, Camera3D and DepthMap; output now reads the renderer', () => {
  const { comp, ids } = buildTitleRig(plateComp(), 'plate', { text: 'WER KLOPFT DA?', fontFile: '/fonts/Metropolis.otf' });
  const renderer = getNode(comp, ids.renderer)!;
  assert.equal(renderer.inputs.bg, 'plate');
  assert.equal(renderer.inputs.obj1, ids.text);
  assert.equal(renderer.inputs.camera, ids.camera);
  assert.equal(renderer.inputs.depth, ids.depth);
  assert.equal(getNode(comp, ids.depth!)!.inputs.input, 'plate');
  assert.equal(getNode(comp, comp.outputNodeId)!.inputs.input, ids.renderer);
  assert.equal(getNode(comp, ids.text)!.params.fontFile, '/fonts/Metropolis.otf');
});

test('add3dNode wires objects, camera and depth into the renderer', () => {
  let comp = plateComp();
  // Text3D with the plate selected creates a renderer over the plate.
  comp = add3dNode(comp, createNode('text3d', { id: 'txt' }), 'plate');
  const renderer = findRenderer(comp, 'txt')!;
  assert.equal(renderer.inputs.bg, 'plate');
  assert.equal(renderer.inputs.obj1, 'txt');
  assert.equal(getNode(comp, comp.outputNodeId)!.inputs.input, renderer.id);
  // Second object → obj2; camera → camera; depth reads the plate.
  comp = add3dNode(comp, createNode('text3d', { id: 'txt2' }), renderer.id);
  comp = add3dNode(comp, createNode('camera3d', { id: 'cam' }), renderer.id);
  comp = add3dNode(comp, createNode('depth', { id: 'dep' }), renderer.id);
  const r = getNode(comp, renderer.id)!;
  assert.equal(r.inputs.obj2, 'txt2');
  assert.equal(r.inputs.camera, 'cam');
  assert.equal(r.inputs.depth, 'dep');
  assert.equal(getNode(comp, 'dep')!.inputs.input, 'plate');
  // Card with an image selected uses it as texture and joins the renderer.
  comp = add3dNode(comp, createNode('card3d', { id: 'card' }), 'plate');
  assert.equal(getNode(comp, 'card')!.inputs.input, 'plate');
  assert.equal(getNode(comp, renderer.id)!.inputs.obj3, 'card');
});

test('upstream signature changes with upstream params, not with downstream ones', () => {
  const { comp, ids } = buildTitleRig(plateComp(), 'plate');
  const before = upstreamSignature(comp, 'plate');
  const textChanged = { ...comp, nodes: comp.nodes.map((node) => (node.id === ids.text ? { ...node, params: { ...node.params, text: 'X' } } : node)) };
  assert.equal(upstreamSignature(textChanged, 'plate'), before);
  const plateChanged = { ...comp, nodes: comp.nodes.map((node) => (node.id === 'plate' ? { ...node, mediaId: 'm2' } : node)) };
  assert.notEqual(upstreamSignature(plateChanged, 'plate'), before);
});
