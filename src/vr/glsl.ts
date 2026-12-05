/**
 * GLSL ES 3.00 port of src/vr/sphere.ts, shared by the 360° Reframe effect
 * and the 360° viewer. Angles arrive in radians.
 *
 * Uniforms: vr_view (yaw, pitch, roll, fov), vr_horizon (tilt, roll),
 * vr_projection, vr_rect (x, y-from-top, width, height of the view in pixels).
 */
import { outputRect, type VrReframeSettings } from './sphere.ts';

export const VR_GLSL = /* glsl */ `
uniform vec4 vr_view;
uniform vec2 vr_horizon;
uniform int vr_projection;
uniform vec4 vr_rect;

const float VR_PI = 3.14159265358979;

vec3 vr_roll(vec3 v, float r) { float c = cos(r), s = sin(r); return vec3(v.x * c + v.y * s, -v.x * s + v.y * c, v.z); }
vec3 vr_pitch(vec3 v, float p) { float c = cos(p), s = sin(p); return vec3(v.x, v.y * c + v.z * s, -v.y * s + v.z * c); }
vec3 vr_yaw(vec3 v, float y) { float c = cos(y), s = sin(y); return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); }

vec3 vr_to_world(vec3 ray) {
  vec3 d = vr_yaw(vr_pitch(vr_roll(ray, vr_view.z), vr_view.y), vr_view.x);
  return vr_roll(vr_pitch(d, vr_horizon.x), vr_horizon.y);
}

vec2 vr_dir_to_equirect(vec3 d) {
  d = normalize(d);
  return vec2(atan(d.x, d.z) / (2.0 * VR_PI) + 0.5, 0.5 - asin(clamp(d.y, -1.0, 1.0)) / VR_PI);
}

vec3 vr_equirect_to_dir(vec2 uv) {
  float lon = (uv.x - 0.5) * 2.0 * VR_PI;
  float lat = (0.5 - uv.y) * VR_PI;
  return vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
}

/** Returns false where the output has no image (letterbox, outside the fisheye). */
bool vr_lookup(vec2 pixelTop, vec2 frameSize, out vec2 uv) {
  if (vr_projection == 3) {
    vec3 d = vr_equirect_to_dir(pixelTop / frameSize);
    uv = vr_dir_to_equirect(vr_to_world(d));
    return true;
  }
  vec2 f = pixelTop - vr_rect.xy;
  if (f.x < 0.0 || f.y < 0.0 || f.x > vr_rect.z || f.y > vr_rect.w) return false;
  float x = f.x / vr_rect.z * 2.0 - 1.0;
  float y = 1.0 - f.y / vr_rect.w * 2.0;
  float aspect = vr_rect.z / vr_rect.w;
  vec3 ray;
  if (vr_projection == 0) {
    float half_ = tan(clamp(vr_view.w, radians(1.0), radians(179.0)) * 0.5);
    ray = normalize(vec3(x * half_, y * half_ / aspect, 1.0));
  } else {
    vec2 p = vec2(x, y / aspect);
    float r = length(p);
    float theta;
    if (vr_projection == 1) {
      theta = r * clamp(vr_view.w, radians(1.0), radians(360.0)) * 0.5;
      if (theta > VR_PI) return false;
    } else {
      theta = 2.0 * atan(r * tan(clamp(vr_view.w, radians(1.0), radians(359.0)) * 0.25));
    }
    ray = r < 1e-9 ? vec3(0.0, 0.0, 1.0) : vec3(p * (sin(theta) / r), cos(theta));
  }
  uv = vr_dir_to_equirect(vr_to_world(ray));
  return true;
}
`;

const RAD = Math.PI / 180;

/** Uniform values for VR_GLSL. */
export function vrUniforms(s: VrReframeSettings, width: number, height: number) {
  const rect = outputRect(width, height, s.outputAspect);
  return {
    vr_view: [s.yaw * RAD, s.pitch * RAD, s.roll * RAD, s.fov * RAD],
    vr_horizon: [s.horizonTilt * RAD, s.horizonRoll * RAD],
    vr_projection: s.projection,
    vr_rect: [rect.x, rect.y, rect.width, rect.height],
  };
}
