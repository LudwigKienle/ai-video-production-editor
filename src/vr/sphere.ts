/**
 * 360° math shared by the 360° Reframe effect (CPU reference), the 360°
 * viewer and the MCP tools. The GLSL in ./glsl.ts mirrors these functions.
 *
 * Conventions
 * - Directions are right-handed: x right, y up, z forward. Looking straight
 *   ahead (yaw 0, pitch 0) is +z.
 * - Equirectangular coordinates: u ∈ [0, 1) left → right is longitude
 *   −180° … +180° (u = 0.5 is straight ahead); v ∈ [0, 1] top → bottom is
 *   latitude +90° … −90°.
 * - View angles in degrees: yaw > 0 turns right, pitch > 0 looks up,
 *   roll > 0 rolls the camera clockwise (the horizon tilts the other way).
 */

export type Vec3 = [number, number, number];

export type VrView = {
  yaw: number;
  pitch: number;
  roll: number;
  /** Horizontal field of view in degrees. */
  fov: number;
};

export const VR_PROJECTIONS = ['Rectilinear', 'Fisheye', 'Little Planet', 'Equirectangular (rotate sphere)'] as const;
export type VrProjection = 0 | 1 | 2 | 3;

export const VR_STEREO_LAYOUTS = ['Mono', 'Top/Bottom', 'Side-by-Side'] as const;
export type VrStereoLayout = 0 | 1 | 2;
export const VR_EYES = ['Left', 'Right'] as const;
export type VrEye = 0 | 1;

export const VR_OUTPUT_ASPECTS = ['Frame', '16:9', '1.85:1', '2.39:1', '9:16', '1:1', '4:3'] as const;
const ASPECT_VALUES = [0, 16 / 9, 1.85, 2.39, 9 / 16, 1, 4 / 3];

export const DEFAULT_VR_VIEW: VrView = { yaw: 0, pitch: 0, roll: 0, fov: 90 };

const RAD = Math.PI / 180;

export const clampPitch = (pitch: number) => Math.max(-90, Math.min(90, pitch));
/** Wraps an angle into (−180, 180]. */
export const wrapDegrees = (deg: number) => {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
};

export const normalize = (v: Vec3): Vec3 => {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};

/** Rolls a camera-space ray (about +z). */
export const rotateRoll = (v: Vec3, degrees: number): Vec3 => {
  const r = degrees * RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [v[0] * c + v[1] * s, -v[0] * s + v[1] * c, v[2]];
};

/** Tilts about +x: pitch > 0 moves forward towards +y. */
export const rotatePitch = (v: Vec3, degrees: number): Vec3 => {
  const p = degrees * RAD;
  const c = Math.cos(p);
  const s = Math.sin(p);
  return [v[0], v[1] * c + v[2] * s, -v[1] * s + v[2] * c];
};

/** Turns about +y: yaw > 0 moves forward towards +x. */
export const rotateYaw = (v: Vec3, degrees: number): Vec3 => {
  const y = degrees * RAD;
  const c = Math.cos(y);
  const s = Math.sin(y);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
};

/** Camera-space ray → world direction for a view (roll, then pitch, then yaw). */
export const viewToWorld = (ray: Vec3, view: Pick<VrView, 'yaw' | 'pitch' | 'roll'>): Vec3 =>
  rotateYaw(rotatePitch(rotateRoll(ray, view.roll), view.pitch), view.yaw);

/** Inverse of viewToWorld. */
export const worldToView = (dir: Vec3, view: Pick<VrView, 'yaw' | 'pitch' | 'roll'>): Vec3 =>
  rotateRoll(rotatePitch(rotateYaw(dir, -view.yaw), -view.pitch), -view.roll);

/** Horizon correction for a tilted 360° camera, applied to world directions before the lookup. */
export const applyHorizon = (dir: Vec3, tilt: number, roll: number): Vec3 => rotateRoll(rotatePitch(dir, tilt), roll);

export const directionToEquirect = (dir: Vec3): { u: number; v: number } => {
  const [x, y, z] = normalize(dir);
  const lon = Math.atan2(x, z);
  const lat = Math.asin(Math.max(-1, Math.min(1, y)));
  return { u: lon / (2 * Math.PI) + 0.5, v: 0.5 - lat / Math.PI };
};

export const equirectToDirection = (u: number, v: number): Vec3 => {
  const lon = (u - 0.5) * 2 * Math.PI;
  const lat = (0.5 - v) * Math.PI;
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
};

/** Yaw/pitch that centre the view on a point of the equirectangular image (u, v ∈ 0..1). */
export const lookAtEquirect = (u: number, v: number): { yaw: number; pitch: number } => ({
  yaw: wrapDegrees((u - 0.5) * 360),
  pitch: clampPitch((0.5 - v) * 180),
});

/**
 * Camera ray for a point of the output view. `x`, `y` ∈ [−1, 1] across the
 * view rectangle (y up); `aspect` = view width / height. Returns null where
 * the projection has no image (outside the fisheye circle).
 */
export const viewRay = (x: number, y: number, aspect: number, fov: number, projection: VrProjection): Vec3 | null => {
  if (projection === 0) {
    const half = Math.tan(Math.min(179, Math.max(1, fov)) * RAD * 0.5);
    return normalize([x * half, (y * half) / aspect, 1]);
  }
  const px = x;
  const py = y / aspect;
  const r = Math.hypot(px, py);
  if (projection === 1) {
    const theta = r * Math.min(360, Math.max(1, fov)) * RAD * 0.5;
    if (theta > Math.PI) return null;
    if (r < 1e-9) return [0, 0, 1];
    const s = Math.sin(theta) / r;
    return [px * s, py * s, Math.cos(theta)];
  }
  if (projection === 2) {
    // Stereographic: the full horizontal fov spans the view width.
    const scale = Math.tan(Math.min(359, Math.max(1, fov)) * RAD * 0.25);
    const theta = 2 * Math.atan(r * scale);
    if (r < 1e-9) return [0, 0, 1];
    const s = Math.sin(theta) / r;
    return [px * s, py * s, Math.cos(theta)];
  }
  return null;
};

/** Pixel rectangle of the view inside a frame (letterboxed / pillarboxed for a fixed output aspect). */
export const outputRect = (width: number, height: number, aspectChoice: number) => {
  const target = ASPECT_VALUES[Math.round(aspectChoice)] ?? 0;
  if (!target) return { x: 0, y: 0, width, height };
  const frame = width / height;
  if (target > frame) {
    const h = width / target;
    return { x: 0, y: (height - h) / 2, width, height: h };
  }
  const w = height * target;
  return { x: (width - w) / 2, y: 0, width: w, height };
};

/** Region of one eye in the source image, in pixels (top-left origin). */
export const eyeRegion = (width: number, height: number, layout: VrStereoLayout, eye: VrEye) => {
  if (layout === 1) {
    const h = Math.floor(height / 2);
    return { x: 0, y: eye === 1 ? h : 0, width, height: h };
  }
  if (layout === 2) {
    const w = Math.floor(width / 2);
    return { x: eye === 1 ? w : 0, y: 0, width: w, height };
  }
  return { x: 0, y: 0, width, height };
};

export type VrReframeSettings = VrView & {
  projection: VrProjection;
  stereoLayout: VrStereoLayout;
  eye: VrEye;
  outputAspect: number;
  horizonTilt: number;
  horizonRoll: number;
};

export const DEFAULT_REFRAME: VrReframeSettings = {
  ...DEFAULT_VR_VIEW,
  projection: 0,
  stereoLayout: 0,
  eye: 0,
  outputAspect: 0,
  horizonTilt: 0,
  horizonRoll: 0,
};

/**
 * Source position (u, v in the eye's equirect, 0..1, top-left origin) seen at
 * output pixel (px, py) (pixel centres, y up as in the FX engine). Null where
 * the output is letterbox or outside the projection.
 */
export const reframeLookup = (
  px: number,
  py: number,
  width: number,
  height: number,
  s: VrReframeSettings,
): { u: number; v: number } | null => {
  if (s.projection === 3) {
    // Rotate the whole sphere: output stays equirectangular.
    const u0 = (px + 0.5) / width;
    const v0 = 1 - (py + 0.5) / height;
    const dir = applyHorizon(viewToWorld(equirectToDirection(u0, v0), s), s.horizonTilt, s.horizonRoll);
    return directionToEquirect(dir);
  }
  const rect = outputRect(width, height, s.outputAspect);
  const yTop = height - (py + 0.5);
  const fx = px + 0.5 - rect.x;
  const fy = yTop - rect.y;
  if (fx < 0 || fy < 0 || fx > rect.width || fy > rect.height) return null;
  const x = (fx / rect.width) * 2 - 1;
  const y = 1 - (fy / rect.height) * 2;
  const ray = viewRay(x, y, rect.width / rect.height, s.fov, s.projection);
  if (!ray) return null;
  return directionToEquirect(applyHorizon(viewToWorld(ray, s), s.horizonTilt, s.horizonRoll));
};

export type FloatImage = { width: number; height: number; data: Float32Array };

/**
 * Bilinear sample of one eye of an equirect image with horizontal wrap
 * (the ±180° seam) and vertical clamp. `image` rows are y-up (FX engine).
 */
export const sampleEquirect = (image: FloatImage, u: number, v: number, layout: VrStereoLayout, eye: VrEye): [number, number, number, number] => {
  const region = eyeRegion(image.width, image.height, layout, eye);
  const fx = u * region.width - 0.5;
  const fyTop = Math.max(0, Math.min(region.height - 1, v * region.height - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fyTop);
  const tx = fx - x0;
  const ty = fyTop - y0;
  const wrapX = (x: number) => region.x + ((((x % region.width) + region.width) % region.width));
  const rowOf = (yTop: number) => image.height - 1 - (region.y + Math.min(region.height - 1, Math.max(0, yTop)));
  const fetch = (x: number, yTop: number) => {
    const index = (rowOf(yTop) * image.width + wrapX(x)) * 4;
    return image.data.subarray(index, index + 4);
  };
  const a = fetch(x0, y0);
  const b = fetch(x0 + 1, y0);
  const c = fetch(x0, y0 + 1);
  const d = fetch(x0 + 1, y0 + 1);
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < 4; i += 1) {
    const top = a[i] + (b[i] - a[i]) * tx;
    const bottom = c[i] + (d[i] - c[i]) * tx;
    out[i] = top + (bottom - top) * ty;
  }
  return out;
};

/** CPU reference of the 360° Reframe effect (same math as the shader). */
export const renderReframeCpu = (image: FloatImage, settings: VrReframeSettings): FloatImage => {
  const out = new Float32Array(image.width * image.height * 4);
  for (let py = 0; py < image.height; py += 1) {
    for (let px = 0; px < image.width; px += 1) {
      const index = (py * image.width + px) * 4;
      const hit = reframeLookup(px, py, image.width, image.height, settings);
      if (!hit) {
        out[index + 3] = 1;
        continue;
      }
      out.set(sampleEquirect(image, hit.u, hit.v, settings.stereoLayout, settings.eye), index);
    }
  }
  return { width: image.width, height: image.height, data: out };
};

/** Is an image/video plausibly equirectangular (2:1 mono, 1:1 top/bottom, 4:1 side-by-side)? */
export const guessStereoLayout = (width: number, height: number): VrStereoLayout | null => {
  if (!width || !height) return null;
  const ratio = width / height;
  if (Math.abs(ratio - 2) < 0.02) return 0;
  if (Math.abs(ratio - 1) < 0.02) return 1;
  if (Math.abs(ratio - 4) < 0.04) return 2;
  return null;
};
