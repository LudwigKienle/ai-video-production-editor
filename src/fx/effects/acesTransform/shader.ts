import type { FxUniforms } from '../../types.ts';
import {
  AP0_2_AP1,
  AP1_2_AP0,
  AP1_2_XYZ,
  AP1_TO_DISPLAY,
  CINEMA_BLACK,
  CINEMA_WHITE,
  DIM_SURROUND_GAMMA,
  ODT_48NITS,
  ODT_SAT_MAT,
  RRT_GLOW_GAIN,
  RRT_GLOW_MID,
  RRT_RED_HUE,
  RRT_RED_PIVOT,
  RRT_RED_SCALE,
  RRT_RED_WIDTH,
  RRT_SAT_MAT,
  RRT_SPLINE,
  XYZ_2_AP1,
  type AcesLut,
  type M33,
  type SplineParams,
} from './model.ts';

const F = (v: number) => {
  const text = String(v);
  return /[.e]/.test(text) ? text : `${text}.0`;
};

/** GLSL mat3 constructors are column-major. */
const mat3 = (m: M33) => `mat3(${[0, 1, 2].map((c) => [0, 1, 2].map((r) => F(m[r][c])).join(', ')).join(', ')})`;

const splineGlsl = (name: string, c: SplineParams) => /* glsl */ `
const float ${name}_LOW[${c.coefsLow.length}] = float[](${c.coefsLow.map(F).join(', ')});
const float ${name}_HIGH[${c.coefsHigh.length}] = float[](${c.coefsHigh.map(F).join(', ')});
float ${name}_fwd(float x) {
  float logx = aces_log10(max(x, 6.103515625e-5));
  float lMinX = aces_log10(${F(c.minPoint[0])});
  float lMidX = aces_log10(${F(c.midPoint[0])});
  float lMaxX = aces_log10(${F(c.maxPoint[0])});
  float logy;
  if (logx <= lMinX) {
    logy = logx * ${F(c.slopeLow)} + (aces_log10(${F(c.minPoint[1])}) - ${F(c.slopeLow)} * lMinX);
  } else if (logx < lMidX) {
    float knot = ${F(c.knotsLow - 1)} * (logx - lMinX) / (lMidX - lMinX);
    int j = int(knot);
    logy = aces_spline(vec3(${name}_LOW[j], ${name}_LOW[j + 1], ${name}_LOW[j + 2]), knot - float(j));
  } else if (logx < lMaxX) {
    float knot = ${F(c.knotsHigh - 1)} * (logx - lMidX) / (lMaxX - lMidX);
    int j = int(knot);
    logy = aces_spline(vec3(${name}_HIGH[j], ${name}_HIGH[j + 1], ${name}_HIGH[j + 2]), knot - float(j));
  } else {
    logy = logx * ${F(c.slopeHigh)} + (aces_log10(${F(c.maxPoint[1])}) - ${F(c.slopeHigh)} * lMaxX);
  }
  return exp2(logy * 3.321928094887362);
}
`;

/**
 * Input directions apply the baked inverse-output-transform LUT (three R32F
 * planes, slices of size×size side by side: x = b·size + r, y = g) with the
 * trilinear lookup of sampleAcesLut(). Output directions evaluate the RRT +
 * ODT analytically, like acesCctToDisplay(): the forward transform is steep
 * near the display gamut boundary, where a 3D LUT over ACEScct smears colour.
 */
export const ACES_TRANSFORM_FRAGMENT = /* glsl */ `
uniform sampler2D t_lutR;
uniform sampler2D t_lutG;
uniform sampler2D t_lutB;
uniform int c_lutSize;
uniform vec2 c_lutDomain;
uniform int c_direction;

const mat3 AP0_2_AP1 = ${mat3(AP0_2_AP1)};
const mat3 AP1_2_AP0 = ${mat3(AP1_2_AP0)};
const mat3 AP1_2_XYZ = ${mat3(AP1_2_XYZ)};
const mat3 XYZ_2_AP1 = ${mat3(XYZ_2_AP1)};
const mat3 RRT_SAT = ${mat3(RRT_SAT_MAT)};
const mat3 ODT_SAT = ${mat3(ODT_SAT_MAT)};
const mat3 AP1_2_DISPLAY = ${mat3(AP1_TO_DISPLAY)};

float aces_log10(float x) { return log2(x) * 0.30102999566398120; }

float aces_spline(vec3 cf, float t) {
  float a = 0.5 * cf.x - cf.y + 0.5 * cf.z;
  float b = cf.y - cf.x;
  float c = 0.5 * (cf.x + cf.y);
  return t * t * a + t * b + c;
}

${splineGlsl('C5', RRT_SPLINE)}
${splineGlsl('C9', ODT_48NITS)}

float aces_cct_to_lin(float y) {
  if (y <= 0.155251141552511) return (y - 0.0729055341958355) / 10.5402377416545;
  if (y < 1.4679964372) return exp2(y * 17.52 - 9.72);
  return 65504.0;
}

float aces_sat(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  return (max(mx, 1e-10) - max(mn, 1e-10)) / max(mx, 1e-2);
}

float aces_yc(vec3 c) {
  float chroma = sqrt(max(0.0, c.b * (c.b - c.g) + c.g * (c.g - c.r) + c.r * (c.r - c.b)));
  return (c.b + c.g + c.r + 1.75 * chroma) / 3.0;
}

float aces_hue(vec3 c) {
  if (c.r == c.g && c.g == c.b) return 0.0;
  float h = degrees(atan(sqrt(3.0) * (c.g - c.b), 2.0 * c.r - c.g - c.b));
  return h < 0.0 ? h + 360.0 : h;
}

float aces_sigmoid(float x) {
  float t = max(1.0 - abs(x / 2.0), 0.0);
  return (1.0 + sign(x) * (1.0 - t * t)) / 2.0;
}

float aces_glow(float yc, float gain, float mid) {
  if (yc <= 2.0 / 3.0 * mid) return gain;
  if (yc >= 2.0 * mid) return 0.0;
  return gain * (mid / yc - 0.5);
}

vec3 aces_rrt(vec3 aces) {
  float saturation = aces_sat(aces);
  float s = aces_sigmoid((saturation - 0.4) / 0.2);
  aces *= 1.0 + aces_glow(aces_yc(aces), ${F(RRT_GLOW_GAIN)} * s, ${F(RRT_GLOW_MID)});
  float h = aces_hue(aces) - ${F(RRT_RED_HUE)};
  if (h < -180.0) h += 360.0; else if (h > 180.0) h -= 360.0;
  float w = smoothstep(0.0, 1.0, 1.0 - abs(2.0 * h / ${F(RRT_RED_WIDTH)}));
  w *= w;
  aces.r += w * saturation * (${F(RRT_RED_PIVOT)} - aces.r) * (1.0 - ${F(RRT_RED_SCALE)});
  aces = clamp(aces, 0.0, 65504.0);
  vec3 pre = RRT_SAT * clamp(AP0_2_AP1 * aces, 0.0, 65504.0);
  return AP1_2_AP0 * vec3(C5_fwd(pre.r), C5_fwd(pre.g), C5_fwd(pre.b));
}

vec3 aces_surround(vec3 linearCV) {
  vec3 XYZ = AP1_2_XYZ * linearCV;
  float sum = XYZ.x + XYZ.y + XYZ.z;
  if (sum <= 0.0) return linearCV;
  float x = XYZ.x / sum;
  float y = XYZ.y / sum;
  float Y = pow(max(0.0, XYZ.y), ${F(DIM_SURROUND_GAMMA)});
  return XYZ_2_AP1 * vec3(x * Y / max(y, 1e-10), Y, (1.0 - x - y) * Y / max(y, 1e-10));
}

float aces_encode(float v, bool srgb) {
  float L = clamp(v, 0.0, 1.0);
  if (srgb) return L <= 0.0031308 ? 12.92 * L : 1.055 * pow(L, 1.0 / 2.4) - 0.055;
  return pow(L, 1.0 / 2.4);
}

vec3 aces_odt(vec3 oces, bool srgb) {
  vec3 pre = AP0_2_AP1 * oces;
  vec3 linearCV = (vec3(C9_fwd(pre.r), C9_fwd(pre.g), C9_fwd(pre.b)) - ${F(CINEMA_BLACK)}) / ${F(CINEMA_WHITE - CINEMA_BLACK)};
  linearCV = ODT_SAT * aces_surround(linearCV);
  vec3 display = clamp(AP1_2_DISPLAY * linearCV, 0.0, 1.0);
  return vec3(aces_encode(display.r, srgb), aces_encode(display.g, srgb), aces_encode(display.b, srgb));
}

vec3 aces_fetch(int r, int g, int b) {
  ivec2 p = ivec2(b * c_lutSize + r, g);
  return vec3(texelFetch(t_lutR, p, 0).r, texelFetch(t_lutG, p, 0).r, texelFetch(t_lutB, p, 0).r);
}

vec3 aces_lut(vec3 rgb) {
  float n = float(c_lutSize - 1);
  vec3 coord = clamp((rgb - c_lutDomain.x) / (c_lutDomain.y - c_lutDomain.x) * n, 0.0, n);
  ivec3 i0 = min(ivec3(floor(coord)), ivec3(c_lutSize - 2));
  vec3 t = coord - vec3(i0);
  vec3 c00 = mix(aces_fetch(i0.x, i0.y, i0.z), aces_fetch(i0.x + 1, i0.y, i0.z), t.x);
  vec3 c10 = mix(aces_fetch(i0.x, i0.y + 1, i0.z), aces_fetch(i0.x + 1, i0.y + 1, i0.z), t.x);
  vec3 c01 = mix(aces_fetch(i0.x, i0.y, i0.z + 1), aces_fetch(i0.x + 1, i0.y, i0.z + 1), t.x);
  vec3 c11 = mix(aces_fetch(i0.x, i0.y + 1, i0.z + 1), aces_fetch(i0.x + 1, i0.y + 1, i0.z + 1), t.x);
  return mix(mix(c00, c10, t.y), mix(c01, c11, t.y), t.z);
}

void main() {
  vec4 src = texelFetch(u_src, ivec2(bw_pixel()), 0);
  vec3 rgb;
  if (c_direction == 0 || c_direction == 2) {
    rgb = aces_lut(src.rgb);
  } else {
    vec3 ap1 = vec3(aces_cct_to_lin(src.r), aces_cct_to_lin(src.g), aces_cct_to_lin(src.b));
    rgb = aces_odt(aces_rrt(AP1_2_AP0 * ap1), c_direction == 3);
  }
  fragColor = vec4(rgb, src.a);
}
`;

export function acesTransformUniforms(direction: number, lut: AcesLut): FxUniforms {
  return { c_direction: direction, c_lutSize: lut.size, c_lutDomain: [lut.domain[0], lut.domain[1]] };
}
