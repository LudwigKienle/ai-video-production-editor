/**
 * Shared parity suite for Film Emulation v3: a small synthetic frame and a
 * set of parameter cases, rendered by the CPU reference. The FX lab page
 * (fx-lab.html) renders the same cases through WebGL and compares.
 *
 * The same cases are rendered by the C++ OFX core (FilmEmulationCore.cpp,
 * v3 port) into `__fixtures__/*.f32` via scripts/fx-probes/film-emulation-probe.cpp;
 * the tests check the CPU reference against those frames. `__fixtures__/cases.txt`
 * is FILM_EMULATION_CASES_TEXT verbatim (the tests check that too).
 *
 * The cases are written against the defaults of the v3.0 core (PARITY_BASE),
 * which the C++ port keeps; the effect's own defaults have since moved to the
 * data core (Vision3 50D on 2383 as a baked LUT). That core has no C++
 * counterpart: its cases (FILM_EMULATION_DATA_PARITY) are only compared
 * between WebGL and the CPU reference on the lab page.
 *
 * Known: `halation-extreme` lands just above the lab's 2 % limit in two deep
 * shadow pixels (the blur passes are half-float targets; with every halation
 * control at 1 that rounding is amplified in the toe). All other cases agree.
 */
import { renderFilmEmulationCpu, type FloatImage } from './cpu.ts';
import { controlsFromParams, prepareFilm } from './model.ts';

const W = 40;
const H = 24;
const F = Math.fround;

/** Synthetic frame: colour ramps, two HDR spots, alpha ramp (row 0 = bottom). */
function image(): FloatImage {
  const data = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const arg = F(F(x * F(0.7)) + F(y * F(0.3)));
      data[i] = F(x / (W - 1));
      data[i + 1] = F(y / (H - 1));
      data[i + 2] = F(0.5 + F(0.5 * F(Math.sin(arg))));
      data[i + 3] = F(x / (W - 1));
      if ((x - 10) ** 2 + (y - 8) ** 2 < 6) data.fill(3, i, i + 3);
      if ((x - 30) ** 2 + (y - 16) ** 2 < 4) data.set([1.6, 1.4, 1.2], i);
    }
  }
  return { width: W, height: H, data };
}

export const FILM_EMULATION_CASES_TEXT = `defaults-ai
kodak-2383 stockPreset=3 printPreset=1 frameIndex=3
night-500t stockPreset=2 printPreset=1 grainProfile=3 grain=0.35 halation=0.3 halationGlobal=0.4 bloom=0.1 frameIndex=5
eterna-soft stockPreset=4 printPreset=2 grainProfile=4 frameIndex=1
doc-16mm stockPreset=5 printPreset=3 grainProfile=2 grainMode=2 grain=0.6 grainSize=2 gateWeave=0.5 halationProfile=2 bloomProfile=2 frameIndex=11
bleach-silver stockPreset=6 printPreset=5 bleachBypass=0.5
bw-mono stockPreset=7 printPreset=8 grainMode=3 grain=0.5 grainProfile=4 frameIndex=6
grain-classic-8mm grainMode=0 grain=1 grainSize=0 grainChroma=1 grainProfile=1 grainShadows=1 grainMidtones=1 grainHighlights=1 filmResolution=0 frameIndex=2
grain-fine-65mm grainMode=1 grain=0.8 grainSize=3 grainProfile=5 frameIndex=9
halation-extreme halationProfile=5 halation=1 halationLocal=1 halationGlobal=1 halationRedShift=1 bloomProfile=1 bloom=1 bloomThreshold=0.2 bloomSpread=1
damage dust=1 scratches=1 flicker=1 filmBreath=1 gateWeave=1 frameIndex=17
linear-hdr inputSpace=2 stockPreset=13 printPreset=7 exposure=1 pushPull=1 frameIndex=4
slog3-printer inputSpace=3 stockPreset=14 printPreset=4 printerCyan=0.5 printerMagenta=-0.4 printerYellow=0.3 temperature=0.6 tint=-0.5
logc4-skin inputSpace=5 stockPreset=9 printPreset=6 skinProtect=1 colorSeparation=1 temperature=-1 tint=1
extremes exposure=-2 pushPull=2 density=1.5 contrast=1.8 developerContrast=1 developerGamma=-1 colorSeparation=1 colorBoost=1 saturation=1.6 interlayer=1 neutralizeCurves=1 filmCompression=1 compressionWhitePoint=0.35 compressionRange=1 compressionColorDensity=1 expandBlackPoint=1 expandWhitePoint=-1 blackLift=1 highlightRolloff=1
extremes-low exposure=2 density=-0.5 contrast=0.4 developerContrast=-1 developerGamma=1 colorBoost=-1 saturation=0 subtractiveColor=1 expandBlackPoint=-1 expandWhitePoint=1 blackLift=-1 highlightRolloff=0 compressionWhitePoint=4 compressionRange=0.05
color-only processMode=1 stockPreset=11 printPreset=6 inputSpace=4
texture-only processMode=2 stockPreset=10 inputSpace=6 frameIndex=8
mix-half outputMix=0.5 stockPreset=1 printPreset=1 frameIndex=2
view-grain viewMode=1 grainMode=2 grainSize=1.5 frameIndex=4
view-halation viewMode=2 halation=0.6 bloom=0.4 inputSpace=7
view-density viewMode=3 stockPreset=15 printPreset=7
`;

/** Cases for the data core (WebGL against the CPU reference; no C++ frames). */
export const FILM_EMULATION_DATA_CASES_TEXT = `data-defaults
data-500t stockPreset=17 contrast=1.2 neutralizeCurves=0.5 grainProfile=3 grainMode=0 grain=0.22 halationProfile=3 halation=0.14 frameIndex=3
data-full-contrast stockPreset=16 contrast=1.6 neutralizeCurves=0 temperature=-0.4 tint=0.3 printerCyan=0.3 frameIndex=2
data-flat stockPreset=17 contrast=0.8 developerGamma=0.5 saturation=1.3 colorBoost=0.5 bleachBypass=0.3
data-linear inputSpace=2 stockPreset=16 exposure=1 contrast=1.3 frameIndex=4
data-logc3 inputSpace=4 stockPreset=17 contrast=1.6 neutralizeCurves=0.25 expandBlackPoint=0.5 expandWhitePoint=0.5
data-color-only processMode=1 stockPreset=16
data-no-grain stockPreset=16 grain=0 halation=0 bloom=0 pushPull=1
`;

/** The v3.0 defaults the C++ core renders the cases with (only the values that differ from today's defaults). */
export const PARITY_BASE: Record<string, number> = {
  stockPreset: 8,
  contrast: 1,
  colorBoost: 0.1,
  neutralizeCurves: 0,
  temperature: 0,
  halationProfile: 3,
  halation: 0.12,
  bloomProfile: 3,
  bloom: 0.05,
  grainProfile: 4,
  grainMode: 0,
  grain: 0.16,
  filmResolution: 0.7,
};

export type FilmParityCase = { name: string; params: Record<string, number>; frameIndex: number };

export function parseFilmCases(text: string, base: Record<string, number> = PARITY_BASE): FilmParityCase[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [name, ...pairs] = line.split(/\s+/);
      const params: Record<string, number> = { ...base };
      let frameIndex = 0;
      for (const pair of pairs) {
        const [key, value] = pair.split('=');
        if (key === 'frameIndex') frameIndex = Number(value);
        else params[key] = Number(value);
      }
      return { name, params, frameIndex };
    });
}

const cpu = (source: FloatImage, params: Record<string, unknown>, frameIndex: number): FloatImage => {
  const state = prepareFilm({ width: source.width, height: source.height, frameIndex }, controlsFromParams(params));
  return renderFilmEmulationCpu(source, state);
};

export const FILM_EMULATION_DATA_PARITY = {
  effectId: 'buckswood-post-plugins.film-emulation',
  width: W,
  height: H,
  image,
  cases: parseFilmCases(FILM_EMULATION_DATA_CASES_TEXT, {}),
  cpu,
};

export const FILM_EMULATION_PARITY = {
  effectId: 'buckswood-post-plugins.film-emulation',
  width: W,
  height: H,
  image,
  cases: parseFilmCases(FILM_EMULATION_CASES_TEXT),
  cpu,
};
