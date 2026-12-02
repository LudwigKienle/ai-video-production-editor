/**
 * three.js side of the 3D compositing nodes (Renderer3D, Text3D preview).
 *
 * Plate modes:
 *  - screen     the plate stays a 2D background; a full-screen pass compares
 *               the objects' z-buffer with the decoded plate depth and hides
 *               object pixels behind the plate (soft edge = `softness`).
 *  - displaced  the plate is unprojected through the camera's *base* pose
 *               (params without keyframes) onto a mesh at its estimated depth,
 *               so an animated camera gets real parallax; the z-buffer does
 *               the occlusion.
 *  - points     the same unprojection as a point cloud.
 *
 * One offscreen WebGL context is shared by all Renderer3D nodes; results are
 * copied into 2D canvases by the evaluator.
 */
import * as THREE from 'three';
import { Font } from 'three/examples/jsm/loaders/FontLoader.js';
import { TTFLoader } from 'three/examples/jsm/loaders/TTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { trackCompJob } from './compAsync.ts';
import type { CameraSpec, Object3dSpec, Render3dSettings, Text3dSpec } from './scene3d.ts';

export type Scene3dObject = { spec: Object3dSpec; image?: CanvasImageSource | null };

export type Scene3dRequest = {
  width: number;
  height: number;
  camera: CameraSpec;
  /** Camera pose the plate was shot from (displaced / points modes). */
  plateCamera: CameraSpec;
  objects: Scene3dObject[];
  plate: CanvasImageSource | null;
  depth: CanvasImageSource | null;
  settings: Render3dSettings;
};

// ---------------------------------------------------------------- fonts

export const BUILTIN_FONTS = ['helvetiker_bold', 'helvetiker_regular', 'optimer_bold', 'optimer_regular', 'gentilis_bold', 'gentilis_regular'] as const;

const fontLoaders: Record<string, () => Promise<unknown>> = {
  helvetiker_bold: () => import('three/examples/fonts/helvetiker_bold.typeface.json'),
  helvetiker_regular: () => import('three/examples/fonts/helvetiker_regular.typeface.json'),
  optimer_bold: () => import('three/examples/fonts/optimer_bold.typeface.json'),
  optimer_regular: () => import('three/examples/fonts/optimer_regular.typeface.json'),
  gentilis_bold: () => import('three/examples/fonts/gentilis_bold.typeface.json'),
  gentilis_regular: () => import('three/examples/fonts/gentilis_regular.typeface.json'),
};

const fonts = new Map<string, Font | Error>();
const fontJobs = new Map<string, Promise<void>>();

const fontKey = (spec: Text3dSpec) => (spec.fontFile ? `file:${spec.fontFile}` : `builtin:${spec.font in fontLoaders ? spec.font : 'helvetiker_bold'}`);

async function readFontFile(path: string): Promise<ArrayBuffer> {
  const bridge = typeof window !== 'undefined' ? window.electron?.project?.readFile : undefined;
  if (bridge) {
    const bytes = await bridge({ filePath: path });
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayBufferLike);
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Schrift ${path} nicht lesbar (HTTP ${response.status}).`);
  return response.arrayBuffer();
}

/** Returns the font if loaded; otherwise starts loading (tracked) and returns null. Errors fall back to Helvetiker. */
function fontFor(spec: Text3dSpec): Font | null {
  const key = fontKey(spec);
  const ready = fonts.get(key);
  if (ready instanceof Font) return ready;
  if (ready instanceof Error) return key === 'builtin:helvetiker_bold' ? null : fontFor({ ...spec, fontFile: '', font: 'helvetiker_bold' });
  if (!fontJobs.has(key)) {
    const job = (async () => {
      try {
        if (key.startsWith('file:')) {
          const json = new TTFLoader().parse(await readFontFile(spec.fontFile));
          fonts.set(key, new Font(json));
        } else {
          const mod = (await fontLoaders[key.slice('builtin:'.length)]()) as { default?: unknown };
          fonts.set(key, new Font(mod.default ?? mod));
        }
      } catch (error) {
        console.warn('[render3d] font failed', key, error);
        fonts.set(key, error instanceof Error ? error : new Error(String(error)));
      }
    })();
    fontJobs.set(key, job);
    trackCompJob(job);
  }
  return null;
}

/** Font load errors (for the inspector / MCP). */
export function fontError(spec: Text3dSpec): string | null {
  const entry = fonts.get(fontKey(spec));
  return entry instanceof Error ? entry.message : null;
}

// ---------------------------------------------------------------- text geometry

const geometryCache = new Map<string, THREE.BufferGeometry>();

function textGeometry(spec: Text3dSpec, font: Font): THREE.BufferGeometry {
  const key = JSON.stringify([fontKey(spec), spec.text, spec.size, spec.extrude, spec.bevel, spec.bevelSegments, spec.curveSegments, spec.letterSpacing]);
  const hit = geometryCache.get(key);
  if (hit) {
    geometryCache.delete(key);
    geometryCache.set(key, hit);
    return hit;
  }
  const data = (font as unknown as { data: { resolution: number; glyphs: Record<string, { ha: number }>; boundingBox?: { yMax: number; yMin: number } } }).data;
  const scale = spec.size / (data.resolution || 1000);
  const lineHeight = spec.size * 1.25;
  const parts: THREE.BufferGeometry[] = [];
  const extrude = {
    depth: spec.extrude,
    bevelEnabled: spec.bevel > 0,
    bevelThickness: spec.bevel,
    bevelSize: spec.bevel * 0.8,
    bevelSegments: spec.bevelSegments,
    curveSegments: spec.curveSegments,
  };
  spec.text.split('\n').forEach((line, row) => {
    let x = 0;
    const lineParts: THREE.BufferGeometry[] = [];
    for (const char of Array.from(line)) {
      const glyph = data.glyphs[char] ?? data.glyphs['?'];
      const advance = (glyph?.ha ?? data.resolution * 0.5) * scale;
      if (char.trim()) {
        const shapes = font.generateShapes(char, spec.size);
        if (shapes.length) {
          const geo = new THREE.ExtrudeGeometry(shapes, extrude);
          geo.translate(x, -row * lineHeight, 0);
          lineParts.push(geo);
        }
      }
      x += advance + spec.letterSpacing * spec.size;
    }
    // Centre each line horizontally (Fusion Text3D default alignment).
    const width = x - spec.letterSpacing * spec.size;
    for (const geo of lineParts) geo.translate(-width / 2, 0, 0);
    parts.push(...lineParts);
  });
  let geometry: THREE.BufferGeometry;
  if (parts.length) {
    geometry = mergeGeometries(parts, false) ?? new THREE.BufferGeometry();
    for (const geo of parts) geo.dispose();
  } else geometry = new THREE.BufferGeometry();
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (box && Number.isFinite(box.min.y)) {
    // Pivot: centre of the text block (x/y) and middle of the extrusion (z).
    geometry.translate(0, -(box.min.y + box.max.y) / 2, -(box.min.z + box.max.z) / 2);
  }
  geometryCache.set(key, geometry);
  while (geometryCache.size > 24) {
    const oldest = geometryCache.keys().next().value as string;
    geometryCache.get(oldest)?.dispose();
    geometryCache.delete(oldest);
  }
  return geometry;
}

// ---------------------------------------------------------------- shared GL state

type GL = {
  renderer: THREE.WebGLRenderer;
  env: THREE.Texture;
  quadScene: THREE.Scene;
  quadCamera: THREE.OrthographicCamera;
  composite: THREE.ShaderMaterial;
  target: THREE.WebGLRenderTarget | null;
};

let gl: GL | null = null;

const COMPOSITE_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const DEPTH_GLSL = /* glsl */ `
uniform float uDepthNear;
uniform float uDepthFar;
uniform int uEncoding; // 0 disparity, 1 linear
float decodeDepth(float v) {
  v = clamp(v, 0.0, 1.0);
  if (uEncoding == 1) return uDepthFar - v * (uDepthFar - uDepthNear);
  return 1.0 / (1.0 / uDepthFar + v * (1.0 / uDepthNear - 1.0 / uDepthFar));
}
float encodeDepth(float z) {
  z = clamp(z, uDepthNear, uDepthFar);
  if (uEncoding == 1) return (uDepthFar - z) / (uDepthFar - uDepthNear);
  return (1.0 / z - 1.0 / uDepthFar) / (1.0 / uDepthNear - 1.0 / uDepthFar);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
#include <packing>
varying vec2 vUv;
uniform sampler2D tObj;
uniform sampler2D tObjDepth;
uniform sampler2D tPlate;
uniform sampler2D tDepth;
uniform float uCamNear;
uniform float uCamFar;
uniform bool uHasPlate;
uniform bool uHasDepth;
uniform bool uOcclusion;
uniform float uSoftness;
uniform int uOutput; // 0 comp, 1 objects, 2 depth, 3 plate
${DEPTH_GLSL}
vec3 linToSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
void main() {
  vec4 obj = texture2D(tObj, vUv);
  float fragDepth = texture2D(tObjDepth, vUv).x;
  float objZ = -perspectiveDepthToViewZ(fragDepth, uCamNear, uCamFar);
  vec4 plate = uHasPlate ? texture2D(tPlate, vUv) : vec4(0.0);
  float plateZ = uHasDepth ? decodeDepth(texture2D(tDepth, vUv).r) : 1e9;
  float vis = 1.0;
  if (uOcclusion && uHasDepth && obj.a > 0.0) {
    float soft = max(uSoftness, 1e-4);
    vis = smoothstep(-soft, soft, plateZ - objZ);
  }
  // Objects are rendered linear + premultiplied; convert to display (sRGB) space.
  vec3 objColor = obj.a > 0.0 ? linToSrgb(obj.rgb / obj.a) * obj.a : vec3(0.0);
  float a = obj.a * vis;
  vec3 objOut = objColor * vis;
  if (uOutput == 1) { gl_FragColor = vec4(objOut, a); return; }
  if (uOutput == 2) {
    float d = uHasDepth ? texture2D(tDepth, vUv).r : 0.0;
    float od = obj.a > 0.0 ? encodeDepth(objZ) : 0.0;
    float v = (obj.a > 0.5 && od > d) ? od : d;
    gl_FragColor = vec4(vec3(v), 1.0);
    return;
  }
  if (uOutput == 3) { gl_FragColor = vec4(plate.rgb * plate.a, plate.a); return; }
  vec3 rgb = plate.rgb * plate.a * (1.0 - a) + objOut;
  float alpha = a + plate.a * (1.0 - a);
  gl_FragColor = vec4(rgb, alpha);
}
`;

const PLATE_VERT = /* glsl */ `
uniform sampler2D tDepth;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uPointSize;
uniform bool uHasDepth;
varying vec2 vUv;
${DEPTH_GLSL}
void main() {
  vUv = uv;
  float z = uHasDepth ? decodeDepth(texture2D(tDepth, uv).r) : uDepthFar;
  vec3 local = vec3((uv.x * 2.0 - 1.0) * uTanHalfFov * uAspect * z, (uv.y * 2.0 - 1.0) * uTanHalfFov * z, -z);
  gl_PointSize = uPointSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(local, 1.0);
}
`;

const PLATE_FRAG = /* glsl */ `
uniform sampler2D tPlate;
varying vec2 vUv;
vec3 srgbToLin(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
void main() {
  vec4 c = texture2D(tPlate, vUv);
  if (c.a <= 0.001) discard;
  gl_FragColor = vec4(srgbToLin(c.rgb), c.a);
}
`;

function getGL(): GL {
  if (gl && !gl.renderer.getContext().isContextLost()) return gl;
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.NoToneMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  const composite = new THREE.ShaderMaterial({
    vertexShader: COMPOSITE_VERT,
    fragmentShader: COMPOSITE_FRAG,
    uniforms: {
      tObj: { value: null },
      tObjDepth: { value: null },
      tPlate: { value: null },
      tDepth: { value: null },
      uCamNear: { value: 0.1 },
      uCamFar: { value: 1000 },
      uHasPlate: { value: false },
      uHasDepth: { value: false },
      uOcclusion: { value: true },
      uSoftness: { value: 0.25 },
      uOutput: { value: 0 },
      uDepthNear: { value: 3 },
      uDepthFar: { value: 60 },
      uEncoding: { value: 0 },
    },
    depthTest: false,
    depthWrite: false,
    transparent: false,
    blending: THREE.NoBlending,
  });
  const quadScene = new THREE.Scene();
  quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), composite));
  gl = { renderer, env, quadScene, quadCamera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), composite, target: null };
  return gl;
}

function targetFor(state: GL, width: number, height: number): THREE.WebGLRenderTarget {
  const current = state.target;
  if (current && current.width === width && current.height === height) return current;
  current?.depthTexture?.dispose();
  current?.dispose();
  const depthTexture = new THREE.DepthTexture(width, height);
  depthTexture.type = THREE.FloatType;
  const target = new THREE.WebGLRenderTarget(width, height, { samples: 4, depthTexture, type: THREE.HalfFloatType });
  state.target = target;
  return target;
}

const deg = THREE.MathUtils.degToRad;

function makeCamera(spec: CameraSpec, aspect: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(spec.fov, aspect, spec.near, spec.far);
  camera.position.set(...spec.position);
  // Pan (Y), tilt (X), roll (Z) — like a camera head.
  camera.rotation.order = 'YXZ';
  camera.rotation.set(deg(spec.rotationDeg[0]), deg(spec.rotationDeg[1]), deg(spec.rotationDeg[2]));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

const canvasTexture = (image: CanvasImageSource, colorSpace: string) => {
  const texture = new THREE.CanvasTexture(image as HTMLCanvasElement);
  texture.colorSpace = colorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
};

const imageSize = (image: CanvasImageSource) => {
  const s = image as unknown as Record<string, number>;
  return { width: s.videoWidth || s.naturalWidth || s.width || 1, height: s.videoHeight || s.naturalHeight || s.height || 1 };
};

/**
 * Renders the 3D scene and returns the shared WebGL canvas (copy it before the
 * next call). Objects whose font is still loading are skipped for this frame.
 */
export function renderScene3d(request: Scene3dRequest): HTMLCanvasElement {
  const state = getGL();
  const { renderer, composite } = state;
  const { width, height, settings } = request;
  renderer.setSize(width, height, false);
  const aspect = width / height;
  const camera = makeCamera(request.camera, aspect);
  const disposables: { dispose(): void }[] = [];

  const scene = new THREE.Scene();
  scene.background = null;
  scene.environment = state.env;
  scene.environmentIntensity = settings.ambient;
  scene.add(new THREE.AmbientLight(0xffffff, settings.ambient * 0.6));
  const key = new THREE.DirectionalLight(new THREE.Color(settings.keyColor), settings.keyIntensity);
  const az = deg(settings.keyAzimuth);
  const el = deg(settings.keyElevation);
  key.position.set(Math.sin(az) * Math.cos(el) * 10, Math.sin(el) * 10, Math.cos(az) * Math.cos(el) * 10);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffffff, settings.rimIntensity);
  rim.position.set(-Math.sin(az) * 6, 3, -8);
  scene.add(rim);

  for (const { spec, image } of request.objects) {
    let mesh: THREE.Object3D | null = null;
    if (spec.kind === 'text3d') {
      const font = fontFor(spec);
      if (!font) continue;
      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(spec.color),
        metalness: spec.metalness,
        roughness: spec.roughness,
        emissive: new THREE.Color(spec.emissive),
        emissiveIntensity: spec.emissiveIntensity,
        transparent: spec.opacity < 1,
        opacity: spec.opacity,
      });
      disposables.push(material);
      mesh = new THREE.Mesh(textGeometry(spec, font), material);
    } else if (spec.kind === 'card3d' && image) {
      const size = imageSize(image);
      const texture = canvasTexture(image, THREE.SRGBColorSpace);
      const geometry = new THREE.PlaneGeometry(spec.width, (spec.width * size.height) / size.width);
      const params = { map: texture, transparent: true, opacity: spec.opacity, side: THREE.DoubleSide, premultipliedAlpha: false };
      const material = spec.unlit ? new THREE.MeshBasicMaterial(params) : new THREE.MeshStandardMaterial({ ...params, roughness: 0.9 });
      disposables.push(texture, geometry, material);
      mesh = new THREE.Mesh(geometry, material);
    }
    if (!mesh) continue;
    mesh.position.set(...spec.position);
    mesh.rotation.set(deg(spec.rotationDeg[0]), deg(spec.rotationDeg[1]), deg(spec.rotationDeg[2]));
    mesh.scale.setScalar(spec.scale);
    scene.add(mesh);
  }

  const plateTex = request.plate ? canvasTexture(request.plate, THREE.NoColorSpace) : null;
  const depthTex = request.depth ? canvasTexture(request.depth, THREE.NoColorSpace) : null;
  if (plateTex) disposables.push(plateTex);
  if (depthTex) disposables.push(depthTex);
  const depthUniforms = {
    uDepthNear: { value: settings.depthNear },
    uDepthFar: { value: settings.depthFar },
    uEncoding: { value: settings.depthEncoding === 'linear' ? 1 : 0 },
  };

  // Displaced / point-cloud plate: geometry in the scene, z-buffer occlusion.
  const plateInScene = Boolean(plateTex) && settings.plateMode !== 'screen';
  if (plateInScene && plateTex) {
    const plateCam = makeCamera(request.plateCamera, aspect);
    const cols = settings.meshDetail;
    const rows = Math.max(8, Math.round(cols / aspect));
    const geometry = new THREE.PlaneGeometry(1, 1, cols, rows);
    const material = new THREE.ShaderMaterial({
      vertexShader: PLATE_VERT,
      fragmentShader: PLATE_FRAG,
      uniforms: {
        tPlate: { value: plateTex },
        tDepth: { value: depthTex },
        uHasDepth: { value: Boolean(depthTex) },
        uTanHalfFov: { value: Math.tan(deg(request.plateCamera.fov) / 2) },
        uAspect: { value: aspect },
        uPointSize: { value: settings.pointSize },
        ...depthUniforms,
      },
      side: THREE.DoubleSide,
      transparent: false,
    });
    disposables.push(geometry, material);
    const plate = settings.plateMode === 'points' ? new THREE.Points(geometry, material) : new THREE.Mesh(geometry, material);
    plate.matrixAutoUpdate = false;
    plate.matrix.copy(plateCam.matrixWorld);
    plate.frustumCulled = false;
    scene.add(plate);
  }

  const target = targetFor(state, width, height);
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, true, true);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);

  const u = composite.uniforms;
  u.tObj.value = target.texture;
  u.tObjDepth.value = target.depthTexture;
  u.tPlate.value = plateInScene ? null : plateTex;
  u.tDepth.value = depthTex;
  u.uCamNear.value = camera.near;
  u.uCamFar.value = camera.far;
  u.uHasPlate.value = Boolean(plateTex) && !plateInScene;
  u.uHasDepth.value = Boolean(depthTex) && !plateInScene;
  u.uOcclusion.value = settings.occlusion && !plateInScene;
  u.uSoftness.value = settings.softness;
  u.uOutput.value = { comp: 0, objects: 1, depth: 2, plate: 3 }[settings.output];
  u.uDepthNear.value = settings.depthNear;
  u.uDepthFar.value = settings.depthFar;
  u.uEncoding.value = depthUniforms.uEncoding.value;
  if (plateInScene && settings.output === 'plate') u.uOutput.value = 0;
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, true, true);
  renderer.render(state.quadScene, state.quadCamera);

  for (const item of disposables) item.dispose();
  return renderer.domElement;
}
