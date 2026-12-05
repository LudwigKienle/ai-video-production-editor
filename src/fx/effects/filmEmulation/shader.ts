import type { FxTextureRequest, FxUniforms } from '../../types.ts';
import { FILM_GAMMA_KNEE, FILM_GAMMA_WIDTH, type PreparedFilm } from './model.ts';
import { LUT_SIZE, TONE_TABLE_MIN, TONE_TABLE_SIZE, TONE_TABLE_STEP, packFilmLut } from './spectral/lut.ts';

/**
 * GLSL port of Film Emulation v3 (cpu.ts is the reference; statement order
 * and constants are kept identical). Five passes:
 *
 *   haloH, haloV  highlight energy of the source, gaussian (halation core)
 *   wideH, wideV  the core blurred again (halation skirt + bloom)
 *   film          negative / print colour, grain, damage, output
 */

const COMMON = /* glsl */ `
uniform int c_inputSpace;
uniform float fe_exposureGain;
uniform float fe_threshold;
uniform float fe_thresholdRange;
uniform bool fe_opticsOn;

float fe_clamp01(float v) { return clamp(v, 0.0, 1.0); }
float fe_smooth(float e0, float e1, float x) {
  float t = fe_clamp01((x - e0) / max(0.0001, e1 - e0));
  return t * t * (3.0 - 2.0 * t);
}
float fe_luma(vec3 c) { return 0.2627 * c.r + 0.6780 * c.g + 0.0593 * c.b; }

float fe_decode1(float value) {
  float v = clamp(value, 0.0, 64.0);
  if (c_inputSpace == 2) return v;
  if (c_inputSpace == 3) return min(64.0, exp2((v - 0.410557) * 7.5) * 0.18);
  if (c_inputSpace == 4) return min(64.0, exp2((v - 0.391) * 6.65) * 0.18);
  if (c_inputSpace == 5) return min(64.0, exp2((v - 0.278) * 7.85) * 0.18);
  if (c_inputSpace == 6) return min(64.0, exp2((v - 0.405) * 7.05) * 0.18);
  if (c_inputSpace == 7) return min(64.0, exp2((v - 0.380) * 6.45) * 0.18);
  return pow(v, 2.4);
}
vec3 fe_decode(vec3 c) { return vec3(fe_decode1(c.r), fe_decode1(c.g), fe_decode1(c.b)); }

vec3 fe_energy(vec3 scene) {
  return scene * fe_smooth(fe_threshold, fe_threshold + fe_thresholdRange, fe_luma(scene));
}
`;

/** One axis of the separable gaussian. `extract` = first pass: taps are the highlight energy of the source. */
const blurFragment = (extract: boolean, horizontal: boolean) => /* glsl */ `
${COMMON}
uniform float fe_sigma;

vec3 fe_tap(ivec2 p) {
  ${extract ? 'return fe_energy(fe_decode(bw_fetch(u_orig, p).rgb) * fe_exposureGain);' : 'return bw_fetch(u_src, p).rgb;'}
}

void main() {
  if (!fe_opticsOn) {
    fragColor = vec4(0.0);
    return;
  }
  ivec2 ip = ivec2(bw_pixel());
  float limit = ${horizontal ? 'u_size.x' : 'u_size.y'} - 1.0;
  float center = float(${horizontal ? 'ip.x' : 'ip.y'});
  float step = max(1.0, fe_sigma * 3.0 / 8.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = -8; i <= 8; ++i) {
    float d = float(i) * step / max(0.5, fe_sigma);
    float w = exp(-0.5 * d * d);
    float p = clamp(center + float(i) * step, 0.0, limit);
    float p0 = floor(p);
    float p1 = min(limit, p0 + 1.0);
    float t = p - p0;
    vec3 a = fe_tap(${horizontal ? 'ivec2(int(p0), ip.y)' : 'ivec2(ip.x, int(p0))'});
    vec3 b = fe_tap(${horizontal ? 'ivec2(int(p1), ip.y)' : 'ivec2(ip.x, int(p1))'});
    sum += (a * (1.0 - t) + b * t) * w;
    total += w;
  }
  fragColor = vec4(sum / total, 1.0);
}
`;

const FILM_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D u_pass_haloV;
uniform sampler2D u_pass_wideV;

uniform int c_viewMode;
uniform bool c_adjustmentLayerGuard;
uniform float c_dust;
uniform float c_scratches;
uniform float c_skinProtect;
uniform float c_outputMix;

uniform vec2 fe_weave;
uniform bool fe_colorStage;
uniform bool fe_textureStage;
uniform float fe_height;
uniform float fe_gammaHi;
uniform float fe_gammaLo;
uniform float fe_gammaKnee;
uniform float fe_gammaWidth;
uniform float fe_shoulderP;
uniform float fe_toeP;
uniform vec3 fe_white;
uniform vec3 fe_black;
uniform vec3 fe_lights;
uniform float fe_midShift;
uniform float fe_separation;
uniform float fe_skinComp;
uniform float fe_interlayer;
uniform float fe_subtractive;
uniform float fe_highlightChroma;
uniform float fe_saturation;
uniform float fe_vibrance;
uniform float fe_silver;
uniform float fe_monochrome;
uniform float fe_expandBlack;
uniform float fe_expandScale;
uniform float fe_haloCore;
uniform float fe_haloWide;
uniform vec3 fe_haloTint;
uniform float fe_bloomAmount;
uniform float fe_grainAmp;
uniform float fe_grainCell;
uniform vec3 fe_grainWeights;
uniform float fe_grainNorm;
uniform float fe_grainClump;
uniform float fe_grainChroma;
uniform vec3 fe_grainLayer;
uniform vec3 fe_grainTone;
uniform int fe_grainSeed;
uniform int fe_frameIndex;
uniform float fe_grainOffsets[24];
uniform bool fe_lutOn;
uniform float fe_lutTone;
uniform float fe_lutGrey;
uniform float fe_lutTop;
uniform float fe_toneTable[${TONE_TABLE_SIZE}];
uniform sampler2D t_filmLut;

float fe_log2(float v) { return log2(max(0.000001, v)); }

float fe_encode1(float value) {
  float v = max(0.0, value);
  float o;
  if (c_inputSpace == 2) o = v;
  else if (c_inputSpace == 3) o = fe_log2(v / 0.18) / 7.5 + 0.410557;
  else if (c_inputSpace == 4) o = fe_log2(v / 0.18) / 6.65 + 0.391;
  else if (c_inputSpace == 5) o = fe_log2(v / 0.18) / 7.85 + 0.278;
  else if (c_inputSpace == 6) o = fe_log2(v / 0.18) / 7.05 + 0.405;
  else if (c_inputSpace == 7) o = fe_log2(v / 0.18) / 6.45 + 0.380;
  else o = pow(v, 1.0 / 2.4);
  return clamp(o, 0.0, c_inputSpace == 2 ? 64.0 : 1.0);
}

// Bilinear inside the frame, transparent black outside (gate weave).
vec4 fe_sample(vec2 p) {
  vec2 hi = u_size - 1.0;
  if (p.x < 0.0 || p.x > hi.x || p.y < 0.0 || p.y > hi.y) return vec4(0.0);
  return bw_sample(u_orig, p);
}

// Same bits as hashU() in model.ts.
float fe_hash(int x, int y, int seed) {
  uint s = uint(seed);
  uint v = (uint(x) ^ (s * 0xc2b2ae3du)) * 0x9e3779b1u;
  v ^= v >> 16u;
  v = (v + uint(y)) * 0x85ebca77u;
  v ^= v >> 13u;
  v = (v ^ s) * 0x2c1b3c6du;
  v ^= v >> 15u;
  v *= 0x297a2d39u;
  v ^= v >> 16u;
  return float(v >> 8u) / 16777216.0;
}

float fe_skinMask(vec3 c) {
  vec3 q = sqrt(max(c, vec3(0.0)));
  float warm = q.r - q.g;
  float yellow = q.g - q.b;
  if (warm <= 0.0 || yellow <= 0.0) return 0.0;
  float hue = yellow / (warm + yellow);
  float sat = (q.r - q.b) / max(q.r, 0.0001);
  float hueZone = fe_smooth(0.16, 0.26, hue) * (1.0 - fe_smooth(0.42, 0.52, hue));
  float satZone = fe_smooth(0.1, 0.2, sat) * (1.0 - fe_smooth(0.6, 0.74, sat));
  float y = fe_luma(c);
  float brightness = fe_smooth(0.02, 0.09, y) * (1.0 - fe_smooth(1.25, 2.2, y));
  return fe_clamp01(hueZone * satZone * brightness);
}

float fe_valueNoise(vec2 p, float cell, vec2 offset, int seed) {
  vec2 q = p / cell + offset;
  vec2 i = floor(q);
  vec2 f = q - i;
  vec2 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  int ix = int(i.x);
  int iy = int(i.y);
  float a = fe_hash(ix, iy, seed);
  float b = fe_hash(ix + 1, iy, seed);
  float c = fe_hash(ix, iy + 1, seed);
  float d = fe_hash(ix + 1, iy + 1, seed);
  return ((a + (b - a) * w.x) * (1.0 - w.y) + (c + (d - c) * w.x) * w.y) * 2.0 - 1.0;
}

float fe_grainField(vec2 p, int field) {
  float n = 0.0;
  float scale = 1.0;
  for (int o = 0; o < 3; ++o) {
    int k = (field * 3 + o) * 2;
    int seed = fe_grainSeed + field * 104729 + o * 7919;
    n += fe_grainWeights[o] * fe_valueNoise(p, fe_grainCell * scale, vec2(fe_grainOffsets[k], fe_grainOffsets[k + 1]), seed);
    scale = o == 0 ? 2.2 : 4.7;
  }
  n *= fe_grainNorm;
  return n + fe_grainClump * 0.5 * (n * n - 1.0);
}

vec3 fe_grainLayers(vec2 p) {
  float mono = fe_grainField(p, 0);
  float ch = fe_grainChroma;
  if (ch <= 0.0001) return vec3(mono);
  float norm = 1.0 / length(vec2(1.0 - ch, ch));
  vec3 layers = vec3(fe_grainField(p, 1), fe_grainField(p, 2), fe_grainField(p, 3));
  return (vec3(mono * (1.0 - ch)) + layers * ch * fe_grainLayer) * norm;
}

float fe_softSat(float t, float p) { return t / pow(1.0 + pow(t, p), 1.0 / p); }

float fe_toneStops(float u, float white, float black) {
  float t = (u - fe_gammaKnee) / fe_gammaWidth;
  float soft = fe_gammaWidth * (t > 30.0 ? t : log(1.0 + exp(t)));
  float v = fe_gammaLo * u + (fe_gammaHi - fe_gammaLo) * (soft - fe_gammaWidth * log(1.0 + exp(-fe_gammaKnee / fe_gammaWidth)));
  if (v >= 0.0) return white * fe_softSat(v / white, fe_shoulderP);
  return -black * fe_softSat(-v / black, fe_toeP);
}

// --- Data based core: 3D LUT baked from the spectral film chain (spectral/lut.ts) ---
const int FE_LUT = ${LUT_SIZE};

// Scene stops -> LUT coordinate on the neutral scale of the film.
float fe_toneCoordinate(float stops) {
  float f = clamp((stops - (${TONE_TABLE_MIN.toFixed(1)})) / ${TONE_TABLE_STEP.toFixed(2)}, 0.0, ${(TONE_TABLE_SIZE - 1).toFixed(1)});
  int i = min(${TONE_TABLE_SIZE - 2}, int(floor(f)));
  return mix(fe_toneTable[i], fe_toneTable[i + 1], f - float(i));
}

// Tone 0 keeps the tonal scale of the source (the coordinate is its own code value), 1 exposes the film with it.
float fe_filmCoordinate(float stops) {
  float keep = pow(0.18 * exp2(stops), 1.0 / 2.4);
  float film = fe_toneCoordinate(stops + fe_lutGrey);
  return clamp(keep + (film - keep) * fe_lutTone, 0.0, fe_lutTop);
}

// The LUT is a single channel texture: texel (r + N g, b + N channel).
vec3 fe_lutNode(ivec3 n) {
  int x = n.r + FE_LUT * n.g;
  return vec3(
    texelFetch(t_filmLut, ivec2(x, n.b), 0).r,
    texelFetch(t_filmLut, ivec2(x, n.b + FE_LUT), 0).r,
    texelFetch(t_filmLut, ivec2(x, n.b + 2 * FE_LUT), 0).r);
}

// Tetrahedral lookup (a neutral only reads the two nodes on the grey diagonal). Nodes hold signed gamma 2.4 values.
vec3 fe_lutSample(vec3 coordinate) {
  float last = float(FE_LUT - 1);
  vec3 p = clamp(coordinate * (last / fe_lutTop), 0.0, last);
  vec3 cell = min(floor(p), vec3(last - 1.0));
  vec3 f = p - cell;
  ivec3 base = ivec3(cell);
  ivec3 o;
  if (f.r >= f.g) {
    if (f.g >= f.b) o = ivec3(0, 1, 2);
    else if (f.r >= f.b) o = ivec3(0, 2, 1);
    else o = ivec3(2, 0, 1);
  } else {
    if (f.r >= f.b) o = ivec3(1, 0, 2);
    else if (f.g >= f.b) o = ivec3(1, 2, 0);
    else o = ivec3(2, 1, 0);
  }
  ivec3 step1 = ivec3(0);
  step1[o.x] = 1;
  ivec3 step2 = step1;
  step2[o.y] = 1;
  float fa = f[o.x];
  float fb = f[o.y];
  float fc = f[o.z];
  vec3 v = (1.0 - fa) * fe_lutNode(base) + (fa - fb) * fe_lutNode(base + step1) + (fb - fc) * fe_lutNode(base + step2) + fc * fe_lutNode(base + ivec3(1));
  return pow(max(v, vec3(0.0)), vec3(2.4));
}

vec3 fe_finishColor(vec3 result, float skin);

vec3 fe_filmColor(vec3 scene, vec3 grain, float skin) {
  vec3 u = log2(max(scene, vec3(0.000001)) / 0.18);
  float lumaStops = log2(max(fe_luma(scene), 0.000001) / 0.18);
  float shadow = 1.0 - fe_smooth(-5.5, -1.5, lumaStops);
  float high = fe_smooth(0.7, 2.4, lumaStops);
  float tone = fe_grainTone.x * shadow + fe_grainTone.y * fe_clamp01(1.0 - shadow - high) + fe_grainTone.z * high;

  if (!fe_colorStage) return 0.18 * exp2(u + grain * tone);

  if (fe_lutOn) {
    vec3 exposure = u + vec3(fe_midShift * exp(-lumaStops * lumaStops * 0.08)) + grain * tone + fe_lights;
    vec3 coordinate = vec3(fe_filmCoordinate(exposure.r), fe_filmCoordinate(exposure.g), fe_filmCoordinate(exposure.b));
    return fe_finishColor(fe_lutSample(coordinate), skin);
  }

  float mean = dot(u, vec3(0.30, 0.55, 0.15));
  float hi = max(u.r, max(u.g, u.b));
  float spread = min(8.0, hi - min(u.r, min(u.g, u.b)));
  float k = fe_separation * (1.0 - skin * 0.6) / (1.0 + 0.35 * spread) + fe_highlightChroma * fe_smooth(0.5, 2.4, hi) - fe_skinComp * skin;
  u += k * clamp(u - vec3(mean), -4.0, 4.0);
  u -= vec3(max(0.0, max(u.r, max(u.g, u.b)) - hi));

  float il = fe_interlayer * (1.0 - skin * 0.5);
  float dRG = clamp(u.r - u.g, -4.0, 4.0);
  float dBR = clamp(u.b - u.r, -4.0, 4.0);
  u.g -= il * 0.05 * max(0.0, dRG);
  u.r -= il * 0.04 * max(0.0, -dRG);
  u.g += il * 0.03 * max(0.0, dBR);

  float dense = fe_subtractive * (1.0 - exp(-spread * 0.45)) * (1.0 - skin * 0.6);
  float shift = fe_midShift * exp(-lumaStops * lumaStops * 0.08) - dense;

  vec3 stops = u + vec3(shift) + grain * tone + fe_lights;
  vec3 result = 0.18 * exp2(vec3(
    fe_toneStops(stops.r, fe_white.r, fe_black.r),
    fe_toneStops(stops.g, fe_white.g, fe_black.g),
    fe_toneStops(stops.b, fe_white.b, fe_black.b)));
  return fe_finishColor(result, skin);
}

vec3 fe_finishColor(vec3 result, float skin) {
  float y = fe_luma(result);
  float top = max(result.r, max(result.g, result.b));
  float level = (top - min(result.r, min(result.g, result.b))) / max(top, 0.0001);
  float sat = fe_saturation * (1.0 + fe_vibrance * (1.0 - level) * (1.0 - skin * 0.5));
  result = vec3(y) + (result - vec3(y)) * sat;

  if (fe_silver > 0.0001) {
    float y2 = fe_luma(result);
    float punch = pow(max(y2, 0.0001) / 0.18, fe_silver * 0.18);
    result = (result + (vec3(y2) - result) * fe_silver * 0.5) * punch;
  }
  if (fe_monochrome > 0.0001) {
    float y3 = 0.3 * result.r + 0.59 * result.g + 0.11 * result.b;
    result += (vec3(y3) - result) * fe_monochrome;
  }
  return max(vec3(0.0), (result - vec3(fe_expandBlack)) * fe_expandScale);
}

// Whole-pixel damage cells (same rounding as cpu.ts).
int fe_cell(float size) { return max(1, int(floor(size * fe_height / 1080.0 + 0.5))); }

bool fe_blankAdjustment() {
  ivec2 size = ivec2(u_size);
  float maxRgb = 0.0;
  float alphaSum = 0.0;
  for (int gy = 0; gy < 7; ++gy) {
    for (int gx = 0; gx < 7; ++gx) {
      vec4 p = texelFetch(u_orig, ivec2((size.x - 1) * gx / 6, (size.y - 1) * gy / 6), 0);
      maxRgb = max(maxRgb, max(p.r, max(p.g, p.b)));
      alphaSum += p.a;
    }
  }
  return alphaSum / 49.0 > 0.75 && maxRgb < 0.015;
}

void main() {
  ivec2 ip = ivec2(bw_pixel());
  if (c_adjustmentLayerGuard && fe_blankAdjustment()) {
    fragColor = vec4(0.0);
    return;
  }
  vec2 xy = vec2(ip);
  vec4 dry = bw_fetch(u_orig, ip);
  vec4 src = fe_sample(xy + fe_weave);
  vec3 scene = fe_decode(src.rgb) * fe_exposureGain;
  float skin = fe_skinMask(scene) * fe_clamp01(c_skinProtect);

  vec3 spill = vec3(0.0);
  if (fe_opticsOn) {
    vec3 core = texelFetch(u_pass_haloV, ip, 0).rgb;
    vec3 wide = texelFetch(u_pass_wideV, ip, 0).rgb;
    vec3 own = fe_energy(scene);
    vec3 redLayer = vec3(0.62, 0.33, 0.05);
    float ownRed = dot(own, redLayer);
    float halo = fe_haloCore * max(0.0, dot(core, redLayer) - ownRed) + fe_haloWide * max(0.0, dot(wide, redLayer) - ownRed);
    spill = fe_haloTint * halo + fe_bloomAmount * max(vec3(0.0), wide - 0.6 * own);
  }
  vec3 exposed = scene + spill;

  bool grainOn = fe_textureStage && fe_grainAmp > 0.0001;
  vec3 layers = grainOn ? fe_grainLayers(xy) : vec3(0.0);
  vec3 worked = fe_filmColor(exposed, layers * fe_grainAmp, skin);

  if (fe_textureStage) {
    float dust = fe_clamp01(c_dust);
    if (dust > 0.0001) {
      float speck = fe_hash(ip.x / fe_cell(2.5), ip.y / fe_cell(2.5), fe_grainSeed + 11);
      float blot = fe_hash(ip.x / fe_cell(5.0), ip.y / fe_cell(5.0), fe_grainSeed + 23);
      float white = fe_smooth(1.0 - 0.0015 * dust, 1.0, speck) * 0.5 * dust;
      float dark = fe_smooth(1.0 - 0.002 * dust, 1.0, blot) * 0.35 * dust;
      worked = worked * (1.0 - dark) + vec3(white);
    }
    float scratches = fe_clamp01(c_scratches);
    if (scratches > 0.0001) {
      float column = fe_hash(ip.x / fe_cell(1.5), fe_frameIndex / 3, 301);
      float broken = fe_hash(ip.y / fe_cell(14.0), fe_frameIndex, 307);
      float line = fe_smooth(1.0 - 0.004 * scratches, 1.0, column) * fe_smooth(0.18, 0.92, broken) * scratches * 0.12;
      worked += vec3(line, line * 0.92, line * 0.76);
    }
  }

  if (c_viewMode == 1) {
    fragColor = vec4(vec3(fe_clamp01(0.5 + layers.g * 0.2)), dry.a);
    return;
  }
  if (c_viewMode == 2) {
    fragColor = vec4(clamp(spill * 4.0, 0.0, 1.0), dry.a);
    return;
  }
  if (c_viewMode == 3) {
    fragColor = vec4(vec3(fe_clamp01(0.5 * fe_luma(worked) / max(0.0001, fe_luma(scene)))), dry.a);
    return;
  }
  if (c_viewMode == 4) {
    fragColor = vec4(0.0, 0.0, 1.0, dry.a);
    return;
  }

  vec3 clamped = min(worked, vec3(64.0));
  vec3 encoded = vec3(fe_encode1(clamped.r), fe_encode1(clamped.g), fe_encode1(clamped.b));
  fragColor = vec4(dry.rgb + (encoded - dry.rgb) * fe_clamp01(c_outputMix), dry.a);
}
`;

const opticsUniforms = (state: PreparedFilm, sigma: number): FxUniforms => ({
  c_inputSpace: state.controls.inputSpace,
  fe_exposureGain: state.exposureGain,
  fe_threshold: state.threshold,
  fe_thresholdRange: state.thresholdRange,
  fe_opticsOn: state.opticsOn,
  fe_sigma: sigma,
});

function filmUniforms(state: PreparedFilm): FxUniforms {
  const c = state.controls;
  return {
    c_inputSpace: c.inputSpace,
    fe_exposureGain: state.exposureGain,
    fe_threshold: state.threshold,
    fe_thresholdRange: state.thresholdRange,
    fe_opticsOn: state.opticsOn,
    c_viewMode: c.viewMode,
    c_adjustmentLayerGuard: c.adjustmentLayerGuard,
    c_dust: c.dust,
    c_scratches: c.scratches,
    c_skinProtect: c.skinProtect,
    c_outputMix: c.outputMix,
    fe_weave: [state.weaveX, state.weaveY],
    fe_colorStage: state.colorStage,
    fe_textureStage: state.textureStage,
    fe_height: state.height,
    fe_gammaHi: state.gammaHi,
    fe_gammaLo: state.gammaLo,
    fe_gammaKnee: FILM_GAMMA_KNEE,
    fe_gammaWidth: FILM_GAMMA_WIDTH,
    fe_shoulderP: state.shoulderP,
    fe_toeP: state.toeP,
    fe_white: state.white,
    fe_black: state.black,
    fe_lights: state.lights,
    fe_midShift: state.midShift,
    fe_separation: state.separation,
    fe_skinComp: state.skinComp,
    fe_interlayer: state.interlayer,
    fe_subtractive: state.subtractive,
    fe_highlightChroma: state.highlightChroma,
    fe_saturation: state.saturation,
    fe_vibrance: state.vibrance,
    fe_silver: state.silver,
    fe_monochrome: state.monochrome,
    fe_expandBlack: state.expandBlack,
    fe_expandScale: state.expandScale,
    fe_haloCore: state.haloCore,
    fe_haloWide: state.haloWide,
    fe_haloTint: state.haloTint,
    fe_bloomAmount: state.bloomAmount,
    fe_grainAmp: state.grainAmp,
    fe_grainCell: state.grainCell,
    fe_grainWeights: state.grainWeights,
    fe_grainNorm: state.grainNorm,
    fe_grainClump: state.grainClump,
    fe_grainChroma: state.grainChroma,
    fe_grainLayer: state.grainLayer,
    fe_grainTone: state.grainTone,
    fe_grainSeed: state.grainSeed,
    fe_frameIndex: state.frameIndex,
    fe_grainOffsets: state.grainOffsets,
    fe_lutOn: state.lut !== null,
    fe_lutTone: state.lut?.tone ?? 0,
    fe_lutGrey: state.lut?.greyStops ?? 0,
    fe_lutTop: state.lut?.top ?? 1,
    fe_toneTable: state.lut?.toneTable ?? NO_TONE_TABLE,
  };
}

const NO_TONE_TABLE = new Float32Array(TONE_TABLE_SIZE);
const NO_LUT = new Float32Array(1);

/** The baked film LUT of the data stocks (a 1 x 1 placeholder for the parametric ones). */
function filmTextures(state: PreparedFilm): FxTextureRequest[] {
  const lut = state.lut;
  if (!lut) return [{ uniform: 't_filmLut', key: 'film-lut:none', width: 1, height: 1, build: () => NO_LUT }];
  return [{ uniform: 't_filmLut', key: lut.key, width: lut.size * lut.size, height: lut.size * 3, build: () => packFilmLut(lut).data }];
}

export type FilmPass = {
  id: string;
  fragment: string;
  inputs?: string[];
  uniforms: (state: PreparedFilm) => FxUniforms;
  textures?: (state: PreparedFilm) => FxTextureRequest[];
};

export const FILM_EMULATION_PASSES: FilmPass[] = [
  { id: 'haloH', fragment: blurFragment(true, true), uniforms: (state) => opticsUniforms(state, state.sigmaCore) },
  { id: 'haloV', fragment: blurFragment(false, false), uniforms: (state) => opticsUniforms(state, state.sigmaCore) },
  { id: 'wideH', fragment: blurFragment(false, true), uniforms: (state) => opticsUniforms(state, state.sigmaWide) },
  { id: 'wideV', fragment: blurFragment(false, false), uniforms: (state) => opticsUniforms(state, state.sigmaWide) },
  { id: 'film', fragment: FILM_FRAGMENT, inputs: ['haloV', 'wideV'], uniforms: filmUniforms, textures: filmTextures },
];
