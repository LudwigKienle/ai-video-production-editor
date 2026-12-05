import { VR_GLSL } from '../../../vr/glsl.ts';

/**
 * 360° Reframe: virtual camera inside an equirectangular frame. Same math as
 * renderReframeCpu() in src/vr/sphere.ts; bilinear lookup with horizontal
 * wrap at the ±180° seam (bw_sample would clamp there and show a line).
 */
export const VR360_REFRAME_FRAGMENT = /* glsl */ `
${VR_GLSL}
uniform int c_layout;
uniform int c_eye;

vec4 vr_fetch(int x, int yTop, ivec4 region) {
  int wx = region.x + ((x % region.z) + region.z) % region.z;
  int ty = region.y + clamp(yTop, 0, region.w - 1);
  return texelFetch(u_src, ivec2(wx, int(u_size.y) - 1 - ty), 0);
}

vec4 vr_sample(vec2 uv) {
  ivec2 size = ivec2(u_size);
  ivec4 region = ivec4(0, 0, size.x, size.y);
  if (c_layout == 1) { int h = size.y / 2; region = ivec4(0, c_eye == 1 ? h : 0, size.x, h); }
  else if (c_layout == 2) { int w = size.x / 2; region = ivec4(c_eye == 1 ? w : 0, 0, w, size.y); }
  float fx = uv.x * float(region.z) - 0.5;
  float fy = clamp(uv.y * float(region.w) - 0.5, 0.0, float(region.w - 1));
  int x0 = int(floor(fx));
  int y0 = int(floor(fy));
  float tx = fx - float(x0);
  float ty = fy - float(y0);
  vec4 top = mix(vr_fetch(x0, y0, region), vr_fetch(x0 + 1, y0, region), tx);
  vec4 bottom = mix(vr_fetch(x0, y0 + 1, region), vr_fetch(x0 + 1, y0 + 1, region), tx);
  return mix(top, bottom, ty);
}

void main() {
  vec2 p = bw_pixel();
  vec2 uv;
  if (!vr_lookup(vec2(p.x + 0.5, u_size.y - (p.y + 0.5)), u_size, uv)) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  fragColor = vr_sample(uv);
}
`;
