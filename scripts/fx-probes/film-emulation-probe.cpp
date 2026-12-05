// Generates Film Emulation v3 reference frames from the C++ OFX core
// (FilmEmulationCore.cpp in buckswood-post-plugins).
//
// Build with -ffp-contract=off (see README) so the synthetic frame below is
// built from plain IEEE float ops (no FMA fusion) and matches the TypeScript
// image bit for bit. The grain / dust hash is integer maths, so no libm call
// decides a hash value any more.
#include "FilmEmulationCore.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <map>
#include <sstream>
#include <string>
#include <vector>
using namespace buckswood_film;

static const int W = 40, H = 24;
struct Img final : Sampler {
  std::vector<float> d;
  Img() : d(W * H * 4) {
    for (int y = 0; y < H; ++y) for (int x = 0; x < W; ++x) {
      float* p = &d[(y * W + x) * 4];
      p[0] = x / float(W - 1); p[1] = y / float(H - 1); p[2] = 0.5f + 0.5f * float(std::sin(double(x * 0.7f + y * 0.3f)));
      p[3] = x / float(W - 1);
      float d1 = (x - 10) * (x - 10) + (y - 8) * (y - 8);
      float d2 = (x - 30) * (x - 30) + (y - 16) * (y - 16);
      if (d1 < 6) { p[0] = p[1] = p[2] = 3.0f; }
      if (d2 < 4) { p[0] = 1.6f; p[1] = 1.4f; p[2] = 1.2f; }
    }
  }
  // Same as the OFX FloatSampler (BuckswoodFilmEmulationOFX.cpp): bilinear,
  // transparent black outside the frame. `final` so the core calls it directly.
  Pixel sample(float x, float y) const override {
    if (x < 0.f || x > float(W - 1) || y < 0.f || y > float(H - 1)) return Pixel{0.f, 0.f, 0.f, 0.f};
    int x0 = int(x), y0 = int(y);
    int x1 = std::min(W - 1, x0 + 1), y1 = std::min(H - 1, y0 + 1);
    float tx = x - x0, ty = y - y0, u = 1 - tx, v = 1 - ty;
    const float *a = &d[(y0 * W + x0) * 4], *b = &d[(y0 * W + x1) * 4], *c = &d[(y1 * W + x0) * 4], *e = &d[(y1 * W + x1) * 4];
    Pixel o; float* po = &o.r;
    for (int k = 0; k < 4; ++k) po[k] = (a[k] * u + b[k] * tx) * v + (c[k] * u + e[k] * tx) * ty;
    return o;
  }
};

// Copy of sourceLooksLikeBlankAdjustment() from BuckswoodFilmEmulationOFX.cpp (float path).
static bool looksBlank(const Img& img) {
  float maxRgb = 0.0f, alphaSum = 0.0f; int samples = 0; const int grid = 7;
  for (int gy = 0; gy < grid; ++gy) {
    const int y = (H - 1) * gy / (grid - 1);
    for (int gx = 0; gx < grid; ++gx) {
      const int x = (W - 1) * gx / (grid - 1);
      const float* p = &img.d[(y * W + x) * 4];
      maxRgb = std::max(maxRgb, std::max(p[0], std::max(p[1], p[2])));
      alphaSum += p[3]; ++samples;
      if (maxRgb > 0.015f) return false;
    }
  }
  return samples > 0 && (alphaSum / samples) > 0.75f && maxRgb < 0.015f;
}

int main(int argc, char** argv) {
  if (argc < 3) { std::fprintf(stderr, "usage: probe cases.txt outDir\n"); return 1; }
  std::ifstream in(argv[1]); std::string outDir = argv[2]; std::string line; Img img;
  { FILE* fp = std::fopen((outDir + "/input.f32").c_str(), "wb"); std::fwrite(img.d.data(), 4, img.d.size(), fp); std::fclose(fp); }
  while (std::getline(in, line)) {
    if (line.empty() || line[0] == '#') continue;
    std::istringstream ss(line); std::string name; ss >> name; std::map<std::string, double> kv; std::string tok;
    while (ss >> tok) { auto e = tok.find('='); kv[tok.substr(0, e)] = std::stod(tok.substr(e + 1)); }
    // Same conversion as the OFX host glue: double param -> static_cast<float>.
    auto g = [&](const char* k, double def) { return static_cast<float>(kv.count(k) ? kv[k] : def); };
    auto gi = [&](const char* k, int def) { return kv.count(k) ? int(kv[k]) : def; };
    // Defaults = the v3 defaults of the core (same as FILM_DEFAULT_CONTROLS in model.ts).
    Controls c = defaultControls();
    c.inputSpace = gi("inputSpace", c.inputSpace); c.stockPreset = gi("stockPreset", c.stockPreset); c.printPreset = gi("printPreset", c.printPreset); c.processMode = gi("processMode", c.processMode);
    c.grainProfile = gi("grainProfile", c.grainProfile); c.halationProfile = gi("halationProfile", c.halationProfile); c.bloomProfile = gi("bloomProfile", c.bloomProfile);
    c.grainMode = gi("grainMode", c.grainMode); c.viewMode = gi("viewMode", c.viewMode); c.exposure = g("exposure", c.exposure); c.pushPull = g("pushPull", c.pushPull);
    c.density = g("density", c.density); c.contrast = g("contrast", c.contrast); c.developerContrast = g("developerContrast", c.developerContrast); c.developerGamma = g("developerGamma", c.developerGamma);
    c.colorSeparation = g("colorSeparation", c.colorSeparation); c.colorBoost = g("colorBoost", c.colorBoost); c.saturation = g("saturation", c.saturation);
    c.temperature = g("temperature", c.temperature); c.tint = g("tint", c.tint); c.subtractiveColor = g("subtractiveColor", c.subtractiveColor); c.interlayer = g("interlayer", c.interlayer);
    c.neutralizeCurves = g("neutralizeCurves", c.neutralizeCurves); c.bleachBypass = g("bleachBypass", c.bleachBypass); c.filmCompression = g("filmCompression", c.filmCompression);
    c.compressionWhitePoint = g("compressionWhitePoint", c.compressionWhitePoint); c.compressionRange = g("compressionRange", c.compressionRange); c.compressionColorDensity = g("compressionColorDensity", c.compressionColorDensity);
    c.expandBlackPoint = g("expandBlackPoint", c.expandBlackPoint); c.expandWhitePoint = g("expandWhitePoint", c.expandWhitePoint); c.printerCyan = g("printerCyan", c.printerCyan);
    c.printerMagenta = g("printerMagenta", c.printerMagenta); c.printerYellow = g("printerYellow", c.printerYellow); c.highlightRolloff = g("highlightRolloff", c.highlightRolloff);
    c.blackLift = g("blackLift", c.blackLift); c.halation = g("halation", c.halation); c.halationLocal = g("halationLocal", c.halationLocal); c.halationGlobal = g("halationGlobal", c.halationGlobal);
    c.halationRedShift = g("halationRedShift", c.halationRedShift); c.bloom = g("bloom", c.bloom); c.bloomThreshold = g("bloomThreshold", c.bloomThreshold);
    c.bloomSpread = g("bloomSpread", c.bloomSpread); c.grain = g("grain", c.grain); c.grainSize = g("grainSize", c.grainSize); c.grainShadows = g("grainShadows", c.grainShadows);
    c.grainMidtones = g("grainMidtones", c.grainMidtones); c.grainHighlights = g("grainHighlights", c.grainHighlights); c.grainChroma = g("grainChroma", c.grainChroma);
    c.filmResolution = g("filmResolution", c.filmResolution); c.gateWeave = g("gateWeave", c.gateWeave); c.dust = g("dust", c.dust); c.scratches = g("scratches", c.scratches);
    c.flicker = g("flicker", c.flicker); c.filmBreath = g("filmBreath", c.filmBreath); c.temporalReconstruction = g("temporalReconstruction", c.temporalReconstruction);
    c.temporalStability = g("temporalStability", c.temporalStability); c.temporalMotionGuard = g("temporalMotionGuard", c.temporalMotionGuard); c.skinProtect = g("skinProtect", c.skinProtect);
    c.outputMix = g("outputMix", c.outputMix);
    const bool guard = gi("adjustmentLayerGuard", 1) != 0;

    FrameInfo f{W, H, gi("frameIndex", 0)};
    auto st = FilmEmulationCore::prepare(f, c);
    std::vector<float> out(W * H * 4, 0.0f);
    if (!(guard && looksBlank(img))) {
      // Halation / bloom pre-pass over the whole frame, then the per pixel look.
      // No temporal context: single-frame path (temporal reconstruction is a no-op).
      OpticsBuffers optics = FilmEmulationCore::buildOptics(img, 0, 0, W, H, c, st);
      for (int y = 0; y < H; ++y) for (int x = 0; x < W; ++x) {
        Pixel p = FilmEmulationCore::processPixel(img, x, y, f, c, st, nullptr, &optics);
        float* o = &out[(y * W + x) * 4]; o[0] = p.r; o[1] = p.g; o[2] = p.b; o[3] = p.a;
      }
    }
    FILE* fp = std::fopen((outDir + "/" + name + ".f32").c_str(), "wb"); std::fwrite(out.data(), 4, out.size(), fp); std::fclose(fp);
    std::printf("%s ok\n", name.c_str());
  }
}
