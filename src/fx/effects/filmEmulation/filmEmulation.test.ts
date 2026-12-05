import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeTransfer, encodeTransfer, grainField, grainLayers, renderFilmEmulationCpu, type FloatImage } from './cpu.ts';
import { FILM_EMULATION } from './index.ts';
import {
  FILM_DATA_STOCKS,
  FILM_DEFAULT_CONTROLS,
  FILM_MID_GREY,
  FILM_PRINTS,
  FILM_STOCKS,
  controlsFromParams,
  hashU,
  prepareFilm,
  toneLinear,
  toneStops,
} from './model.ts';
import { FILM_EMULATION_DATA_PARITY, FILM_EMULATION_PARITY, parseFilmCases } from './parity.ts';

/** The five looks that have to work untouched on generated footage. */
const LOOKS = ['kodak-2383-print', 'portra-35mm-grain', 'fuji-eterna', 'night-500t', 'ai-realism-subtle'];
const preset = (id: string) => {
  const found = FILM_EMULATION.presets?.find((entry) => entry.id === id);
  assert.ok(found, `preset ${id}`);
  return found.values as Record<string, number>;
};
const HD = { width: 1920, height: 1080 };
const state = (params: Record<string, unknown>, frameIndex = 0, size = HD) => prepareFilm({ ...size, frameIndex }, controlsFromParams(params));
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const chroma = (r: number, g: number, b: number) => (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(r, g, b, 1e-6);

/** Frame filled by `pixel(x, y)` in display code values (Rec.709 / gamma 2.4), alpha 1. */
function frame(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): FloatImage {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) data.set([...pixel(x, y), 1], (y * width + x) * 4);
  }
  return { width, height, data };
}
const render = (image: FloatImage, params: Record<string, unknown>, frameIndex = 0) =>
  renderFilmEmulationCpu(image, prepareFilm({ width: image.width, height: image.height, frameIndex }, controlsFromParams(params)));
/** Mean linear RGB of a rendered frame. */
function meanLinear(image: FloatImage): [number, number, number] {
  const sum = [0, 0, 0];
  const count = image.width * image.height;
  for (let i = 0; i < count; i += 1) for (let c = 0; c < 3; c += 1) sum[c] += decodeTransfer(image.data[i * 4 + c], 0);
  return [sum[0] / count, sum[1] / count, sum[2] / count];
}
const NO_TEXTURE = { grain: 0, halation: 0, bloom: 0 };

// ---------------------------------------------------------------------------
// Descriptor

test('Film Emulation keeps the 61 OFX parameter ids, 16 parametric + 2 data stocks and 9 prints', () => {
  assert.equal(FILM_EMULATION.params.length, 61);
  assert.equal(FILM_STOCKS.length, 18);
  assert.deepEqual(Object.keys(FILM_DATA_STOCKS), ['16', '17']);
  assert.equal(FILM_PRINTS.length, 9);
  assert.equal(FILM_EMULATION.ofxIdentifier, 'com.buckswood.film.emulation');
  const groups = new Set(FILM_EMULATION.groups?.map((group) => group.id));
  for (const param of FILM_EMULATION.params) assert.ok(param.group && groups.has(param.group), `group of ${param.id}`);
});

test('param defaults match the model defaults and stay in range', () => {
  assert.deepEqual(
    FILM_EMULATION.params.map((param) => param.id),
    Object.keys(FILM_DEFAULT_CONTROLS),
  );
  for (const param of FILM_EMULATION.params) {
    assert.equal(param.default, (FILM_DEFAULT_CONTROLS as Record<string, unknown>)[param.id], param.id);
    if (param.type === 'float') assert.ok(param.min <= param.default && param.default <= param.max, param.id);
    if (param.type === 'choice') assert.ok(param.default < param.options.length, param.id);
  }
});

test('presets only use known params within range and include the five reference looks', () => {
  const byId = new Map(FILM_EMULATION.params.map((param) => [param.id, param]));
  for (const id of LOOKS) preset(id);
  for (const entry of FILM_EMULATION.presets ?? []) {
    for (const [key, value] of Object.entries(entry.values)) {
      const param = byId.get(key);
      assert.ok(param, `${entry.id}: unknown param ${key}`);
      if (param.type === 'float') assert.ok(typeof value === 'number' && value >= param.min && value <= param.max, `${entry.id}.${key}`);
      if (param.type === 'choice') assert.ok(typeof value === 'number' && value >= 0 && value < param.options.length, `${entry.id}.${key}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Tone curve

for (const id of [...LOOKS, 'defaults']) {
  const params = id === 'defaults' ? {} : preset(id);

  test(`tone curve of ${id}: monotonic, smooth, with toe and shoulder`, () => {
    const s = state(params);
    for (let layer = 0; layer < 3; layer += 1) {
      let previous = toneStops(-16, layer, s);
      let previousSlope = Number.NaN;
      for (let u = -15.95; u <= 8; u += 0.05) {
        const value = toneStops(u, layer, s);
        const slope = (value - previous) / 0.05;
        assert.ok(slope > 0, `layer ${layer} rises at ${u.toFixed(2)} stops`);
        // No kinks: the slope changes by less than 6 % per 1/20 stop.
        if (!Number.isNaN(previousSlope)) assert.ok(Math.abs(slope - previousSlope) < 0.06, `layer ${layer} smooth at ${u.toFixed(2)}`);
        previous = value;
        previousSlope = slope;
      }
      const slopeAt = (u: number) => (toneStops(u + 0.01, layer, s) - toneStops(u - 0.01, layer, s)) / 0.02;
      // Straight part around mid grey, compressed toe and shoulder.
      assert.ok(slopeAt(0) >= 0.95 && slopeAt(0) <= 1.35, `mid slope ${slopeAt(0)}`);
      assert.ok(slopeAt(-11) < 0.6 * slopeAt(0), 'toe');
      assert.ok(slopeAt(4) < 0.6 * slopeAt(0), 'shoulder');
    }
  });

  test(`tone curve of ${id}: mid grey is a fixed point, white stays white, black stays black`, () => {
    const s = state(params);
    const grey = [0, 1, 2].map((layer) => toneLinear(FILM_MID_GREY, layer, s));
    // Stock casts are allowed to tint mid grey slightly; its luminance must not move.
    assert.ok(Math.abs(luma(grey[0], grey[1], grey[2]) / FILM_MID_GREY - 1) < 0.02, `grey ${grey}`);
    for (const value of grey) assert.ok(Math.abs(value / FILM_MID_GREY - 1) < 0.06, `grey layer ${value}`);
    for (let layer = 0; layer < 3; layer += 1) {
      const white = toneLinear(1, layer, s);
      assert.ok(white > 0.8 && white <= 1.02, `white ${white}`);
      assert.ok(toneLinear(0, layer, s) < 0.0005, 'black floor');
      // Scene values far above white roll off instead of running away.
      assert.ok(toneLinear(16, layer, s) < 4, 'shoulder holds HDR');
    }
  });

  test(`${id}: a mid grey frame keeps its brightness (with grain and halation on)`, () => {
    const code = encodeTransfer(FILM_MID_GREY, 0);
    const out = meanLinear(render(frame(96, 64, () => [code, code, code]), params, 3));
    assert.ok(Math.abs(luma(...out) / FILM_MID_GREY - 1) < 0.03, `mean ${out}`);
  });

  test(`${id}: a dark, warm night frame does not get darker as a whole`, () => {
    // Amber gradient, mostly below mid grey, with a few bright practicals.
    const night = frame(128, 72, (x, y) => {
      const v = 0.04 + 0.42 * (x / 127) ** 1.6;
      const lamp = (x - 100) ** 2 + (y - 40) ** 2 < 20 ? 0.5 : 0;
      return [Math.min(1, v * 1.15 + lamp), Math.min(1, v * 0.82 + lamp), Math.min(1, v * 0.55 + lamp * 0.8)];
    });
    const before = luma(...meanLinear(night));
    const after = luma(...meanLinear(render(night, params, 2)));
    assert.ok(after / before > 0.9 && after / before < 1.12, `mean luminance ratio ${after / before}`);
  });
}

// ---------------------------------------------------------------------------
// Colour

/** Mid-tone patches (display code values): skin, amber, brick, olive, teal, sky, violet. */
const PATCHES: Array<[string, [number, number, number]]> = [
  ['skin', [0.62, 0.45, 0.36]],
  ['amber', [0.66, 0.46, 0.22]],
  ['brick', [0.55, 0.28, 0.22]],
  ['olive', [0.42, 0.46, 0.24]],
  ['teal', [0.24, 0.46, 0.44]],
  ['sky', [0.32, 0.42, 0.62]],
  ['violet', [0.45, 0.3, 0.55]],
];
const renderPatch = (rgb: [number, number, number], params: Record<string, unknown>) => {
  const out = render(frame(8, 8, () => rgb), { ...params, ...NO_TEXTURE });
  return [out.data[0], out.data[1], out.data[2]] as [number, number, number];
};
const hue = ([r, g, b]: [number, number, number]) => (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;

for (const id of LOOKS) {
  test(`${id}: mid-tone colours keep their saturation and hue`, () => {
    let ratioSum = 0;
    for (const [name, rgb] of PATCHES) {
      const out = renderPatch(rgb, preset(id));
      const ratio = chroma(...out) / chroma(...rgb);
      ratioSum += ratio;
      assert.ok(ratio > 0.93 && ratio < 1.4, `${name}: saturation ratio ${ratio}`);
      const shift = Math.abs(((hue(out) - hue(rgb) + 540) % 360) - 180);
      assert.ok(shift < 9, `${name}: hue shift ${shift}°`);
      const level = luma(...out.map((v) => decodeTransfer(v, 0)) as [number, number, number]) / luma(...rgb.map((v) => decodeTransfer(v, 0)) as [number, number, number]);
      assert.ok(level > 0.82 && level < 1.2, `${name}: luminance ratio ${level}`);
    }
    assert.ok(ratioSum / PATCHES.length >= 1, `mean saturation ratio ${ratioSum / PATCHES.length}`);
  });

  test(`${id}: skin tones stay put`, () => {
    for (const rgb of [[0.62, 0.45, 0.36], [0.5, 0.34, 0.26], [0.74, 0.56, 0.46]] as Array<[number, number, number]>) {
      const out = renderPatch(rgb, preset(id));
      const shift = Math.abs(((hue(out) - hue(rgb) + 540) % 360) - 180);
      assert.ok(shift < 4, `hue shift ${shift}°`);
      assert.ok(Math.abs(chroma(...out) / chroma(...rgb) - 1) < 0.2, 'saturation');
    }
  });

  test(`${id}: neon keeps its colour without clipping`, () => {
    for (const rgb of [[1, 0.25, 0.1], [1, 0.55, 0.08], [0.2, 1, 0.5], [1, 0.2, 0.7], [0.15, 0.6, 1]] as Array<[number, number, number]>) {
      const out = renderPatch(rgb, preset(id));
      assert.ok(Math.max(...out) < 1, `brightest channel ${Math.max(...out)} below clip`);
      assert.ok(chroma(...out) > 0.75 * chroma(...rgb), `saturation ${chroma(...out)}`);
      assert.equal(out.indexOf(Math.max(...out)), rgb.indexOf(Math.max(...rgb)), 'dominant channel');
      assert.equal(out.indexOf(Math.min(...out)), rgb.indexOf(Math.min(...rgb)), 'weakest channel');
    }
  });
}

test('neutral greys stay neutral with Neutralize Curves', () => {
  for (const id of LOOKS) {
    for (const code of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const out = renderPatch([code, code, code], { ...preset(id), neutralizeCurves: 1, temperature: 0, tint: 0 });
      assert.ok(Math.max(...out) - Math.min(...out) < 0.004, `${id} at ${code}: ${out}`);
    }
  }
});

test('scene linear HDR input rolls off smoothly instead of clipping', () => {
  const params = { ...preset('kodak-2383-print'), inputSpace: 2, ...NO_TEXTURE };
  let previous = -1;
  for (const value of [0.5, 1, 2, 4, 8, 16]) {
    const out = render(frame(4, 4, () => [value, value * 0.5, value * 0.2]), params);
    assert.ok(out.data[0] > previous, 'still rising');
    assert.ok(Number.isFinite(out.data[0]) && out.data[0] < 4);
    previous = out.data[0];
  }
});

// ---------------------------------------------------------------------------
// Grain

/** Samples a grain field on a w x h patch. */
function grainPatch(s: ReturnType<typeof state>, field: number, w = 320, h = 240): Float64Array {
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) out[y * w + x] = grainField(x + 300, y + 200, field, s);
  return out;
}
const stats = (values: ArrayLike<number>) => {
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    sq += values[i] * values[i];
  }
  const mean = sum / values.length;
  return { mean, std: Math.sqrt(sq / values.length - mean * mean) };
};
function correlation(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const sa = stats(a);
  const sb = stats(b);
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += (a[i] - sa.mean) * (b[i] - sb.mean);
  return sum / a.length / (sa.std * sb.std);
}
/** Autocorrelation of a patch at a horizontal lag. */
function lagCorrelation(patch: Float64Array, w: number, lag: number): number {
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < patch.length; i += 1) {
    if ((i % w) + lag >= w) continue;
    a.push(patch[i]);
    b.push(patch[i + lag]);
  }
  return correlation(a, b);
}

test('hashU is uniform in [0, 1) and deterministic', () => {
  let sum = 0;
  for (let i = 0; i < 20000; i += 1) {
    const v = hashU(i, i * 7 - 300, 99);
    assert.ok(v >= 0 && v < 1);
    sum += v;
  }
  assert.ok(Math.abs(sum / 20000 - 0.5) < 0.01);
  assert.equal(hashU(12, -5, 3), hashU(12, -5, 3));
});

for (const [name, params] of [
  ['35mm', preset('kodak-2383-print')],
  ['fine scan', preset('ai-realism-subtle')],
  ['16mm chunky', preset('doc-16mm')],
] as Array<[string, Record<string, number>]>) {
  test(`grain (${name}) is zero-mean, unit variance and has spatial structure`, () => {
    const s = state(params, 4);
    const patch = grainPatch(s, 0);
    const { mean, std } = stats(patch);
    assert.ok(Math.abs(mean) < 0.12, `mean ${mean}`);
    assert.ok(std > 0.8 && std < 1.25, `std ${std}`);
    // Neighbouring pixels belong to the same grain clump (white noise would be ~0) …
    const near = lagCorrelation(patch, 320, 1);
    assert.ok(near > 0.2 && near < 0.97, `lag 1 correlation ${near}`);
    // … but the structure stays fine: a few grain sizes away it is gone.
    assert.ok(Math.abs(lagCorrelation(patch, 320, Math.ceil(s.grainCell * 12))) < 0.12, 'no large blotches');
  });
}

test('grain is new on every frame, identical for the same frame, and does not pump', () => {
  const params = preset('night-500t');
  const a = grainPatch(state(params, 10), 0);
  assert.deepEqual(Array.from(grainPatch(state(params, 10), 0)), Array.from(a));
  const means: number[] = [];
  const stds: number[] = [];
  let previous = a;
  for (let f = 11; f < 31; f += 1) {
    const patch = grainPatch(state(params, f), 0);
    assert.ok(Math.abs(correlation(previous, patch)) < 0.1, `frame ${f} is independent of frame ${f - 1}`);
    const s = stats(patch);
    means.push(s.mean);
    stds.push(s.std);
    previous = patch;
  }
  // Frame-to-frame the overall level and strength stay put (no flicker, no breathing).
  assert.ok(stats(means).std < 0.04, `mean wanders ${stats(means).std}`);
  assert.ok(stats(stds).std / stats(stds).mean < 0.04, `strength wanders ${stats(stds).std}`);
});

test('grain size follows the frame height (same look at 1080p and 4K)', () => {
  const params = preset('kodak-2383-print');
  const hd = state(params, 2, { width: 1920, height: 1080 });
  const uhd = state(params, 2, { width: 3840, height: 2160 });
  assert.ok(Math.abs(uhd.grainCell / hd.grainCell - 2) < 0.01);
  assert.equal(uhd.grainAmp, hd.grainAmp);
  const hdNear = lagCorrelation(grainPatch(hd, 0), 320, 1);
  const uhdNear = lagCorrelation(grainPatch(uhd, 0, 640, 480), 640, 2);
  assert.ok(Math.abs(hdNear - uhdNear) < 0.08, `1080p lag 1 ${hdNear} vs 2160p lag 2 ${uhdNear}`);
  // Larger formats are finer and quieter.
  const large = state({ ...params, grainProfile: 5 });
  const small = state({ ...params, grainProfile: 2 });
  assert.ok(large.grainCell < hd.grainCell && hd.grainCell < small.grainCell);
  assert.ok(large.grainAmp < hd.grainAmp && hd.grainAmp < small.grainAmp);
});

test('the three dye layers carry their own grain (chroma), mono grain is identical per layer', () => {
  const colour = state({ ...preset('kodak-2383-print'), grainChroma: 0.6 }, 1);
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < 6000; i += 1) {
    const [lr, lg, lb] = grainLayers(100 + (i % 100), 100 + Math.floor(i / 100), colour);
    r.push(lr);
    g.push(lg);
    b.push(lb);
  }
  const rg = correlation(r, g);
  assert.ok(rg > 0.2 && rg < 0.9, `layers partly independent: ${rg}`);
  assert.ok(stats(b).std > stats(g).std, 'blue layer is the grainiest');
  const mono = grainLayers(40, 50, state({ ...preset('kodak-2383-print'), grainChroma: 0 }, 1));
  assert.ok(mono[0] === mono[1] && mono[1] === mono[2]);
});

test('grain is strongest in the mid-tones and fades in deep shadows and highlights', () => {
  const params = { ...preset('night-500t'), halation: 0, bloom: 0 };
  const noise = (code: number) => {
    const clean = render(frame(64, 48, () => [code, code, code]), { ...params, grain: 0 }, 5);
    const grainy = render(frame(64, 48, () => [code, code, code]), params, 5);
    const diff: number[] = [];
    for (let i = 0; i < 64 * 48; i += 1) diff.push(grainy.data[i * 4 + 1] - clean.data[i * 4 + 1]);
    return stats(diff).std;
  };
  const mid = noise(0.45);
  assert.ok(mid > 0.004 && mid < 0.03, `visible but not noisy: ${mid}`);
  assert.ok(noise(0.03) < 0.5 * mid, 'deep shadows are quiet');
  assert.ok(noise(0.97) < 0.7 * mid, 'highlights are quiet');
  assert.equal(noise(0.45) > 0, true);
});

test('grain 0 means no grain at all', () => {
  const image = frame(32, 24, (x, y) => [x / 31, y / 23, 0.4]);
  const a = render(image, { ...preset('kodak-2383-print'), grain: 0 }, 1);
  const b = render(image, { ...preset('kodak-2383-print'), grain: 0 }, 2);
  assert.deepEqual(Array.from(a.data), Array.from(b.data));
});

// ---------------------------------------------------------------------------
// Halation / bloom

test('halation is a red-orange glow next to bright edges only', () => {
  const size = { width: 480, height: 270 };
  const lamp = frame(size.width, size.height, (x, y) => ((x - 240) ** 2 + (y - 135) ** 2 < 14 ** 2 ? [1, 0.95, 0.85] : [0.05, 0.05, 0.05]));
  const base = { ...preset('night-500t'), grain: 0 };
  const off = render(lamp, { ...base, halation: 0, bloom: 0 });
  const on = render(lamp, { ...base, bloom: 0 });
  const gain = (x: number, y: number) => {
    const i = (y * size.width + x) * 4;
    return [0, 1, 2].map((c) => decodeTransfer(on.data[i + c], 0) - decodeTransfer(off.data[i + c], 0));
  };
  const edge = gain(240 + 17, 135);
  assert.ok(edge[0] > 0.004, `visible next to the lamp: ${edge}`);
  assert.ok(edge[0] > 2 * edge[1] && edge[1] > 2 * edge[2] && edge[2] >= 0, `red-orange: ${edge}`);
  const inside = gain(240, 135);
  assert.ok(Math.abs(inside[0]) < 0.25 * edge[0] + 0.01, `not inside the highlight: ${inside}`);
  const far = gain(40, 30);
  assert.ok(Math.abs(far[0]) < 0.03 * edge[0], `not across the frame: ${far}`);
  assert.ok(gain(240 + 40, 135)[0] < edge[0], 'falls off with distance');

  // No bright edges, no halation.
  const flat = frame(96, 54, () => [0.4, 0.3, 0.2]);
  const a = render(flat, { ...base, halation: 0, bloom: 0 });
  const b = render(flat, base);
  for (let i = 0; i < a.data.length; i += 1) assert.ok(Math.abs(a.data[i] - b.data[i]) < 1e-6);
});

test('halation radius follows the frame height', () => {
  const hd = state(preset('night-500t'), 0, { width: 1920, height: 1080 });
  const uhd = state(preset('night-500t'), 0, { width: 3840, height: 2160 });
  assert.ok(Math.abs(uhd.sigmaCore / hd.sigmaCore - 2) < 1e-9 && Math.abs(uhd.sigmaWide / hd.sigmaWide - 2) < 1e-9);
  assert.equal(uhd.haloCore, hd.haloCore);
});

// ---------------------------------------------------------------------------
// Plumbing

test('adjustment layer guard renders an empty adjustment layer transparent', () => {
  const blank = frame(40, 24, () => [0, 0, 0]);
  assert.ok(render(blank, {}).data.every((v) => v === 0));
  assert.ok(render(blank, { adjustmentLayerGuard: false }).data.some((v, i) => i % 4 === 3 && v === 1));
});

test('output mix 0 returns the source, alpha is passed through', () => {
  const image = FILM_EMULATION_PARITY.image();
  const dry = FILM_EMULATION_PARITY.cpu(image, { outputMix: 0, gateWeave: 0 }, 2);
  for (let i = 0; i < image.data.length; i += 1) assert.ok(Math.abs(dry.data[i] - image.data[i]) < 1e-6);
  const wet = FILM_EMULATION_PARITY.cpu(image, {}, 2);
  for (let i = 3; i < image.data.length; i += 4) assert.equal(wet.data[i], image.data[i]);
});

test('every parity case renders finite values', () => {
  for (const { name, params, frameIndex } of FILM_EMULATION_PARITY.cases) {
    const out = FILM_EMULATION_PARITY.cpu(FILM_EMULATION_PARITY.image(), params, frameIndex);
    assert.ok(out.data.every((v) => Number.isFinite(v) && v >= 0), name);
  }
});

test('texture only leaves colour and tone alone', () => {
  const image = frame(48, 32, (x, y) => [0.2 + 0.6 * (x / 47), 0.5, 0.2 + 0.5 * (y / 31)]);
  const out = render(image, { processMode: 2, ...NO_TEXTURE });
  for (let i = 0; i < image.data.length; i += 1) assert.ok(Math.abs(out.data[i] - image.data[i]) < 2e-4);
});

// ---------------------------------------------------------------------------
// Parity with the C++ OFX core (golden frames from scripts/fx-probes/film-emulation-probe.cpp)

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__');
const golden = (name: string) => new Float32Array(readFileSync(join(fixtures, `${name}.f32`)).buffer.slice(0));

// ---------------------------------------------------------------------------
// Data core (3D LUT from the spectral simulation of the Kodak data sheets)

const DATA_CLEAN = { ...NO_TEXTURE, temperature: 0 };
const flat = (value: number, params: Record<string, unknown>) => {
  const out = render(frame(8, 8, () => [value, value, value]), params);
  return [out.data[0], out.data[1], out.data[2]];
};

test('the defaults are the IMAX 65mm - Natural preset on the data core', () => {
  const imax = preset('imax-65mm-natural');
  for (const [key, value] of Object.entries(imax)) assert.equal((FILM_DEFAULT_CONTROLS as Record<string, unknown>)[key], value, key);
  assert.equal(FILM_DATA_STOCKS[FILM_DEFAULT_CONTROLS.stockPreset], '5203');
  const s = state({});
  assert.ok(s.lut && s.lut.size === 33 && s.lut.data.length === 33 ** 3 * 3);
  assert.equal(s.lut.tone, 0, 'the tonal scale of the source stays');
  assert.ok(Math.abs(state({ contrast: 1.6 }).lut!.tone - 1) < 1e-6);
  assert.equal(state({ stockPreset: 3 }).lut, null);
});

for (const stockPreset of [16, 17]) {
  test(`data stock ${stockPreset}: at Base Contrast 1 no grey moves, black stays black, white stays white`, () => {
    for (const value of [0, 0.03, 0.1, 0.25, 0.4, 0.4897, 0.7, 0.9, 1]) {
      const out = flat(value, { ...DATA_CLEAN, stockPreset, contrast: 1 });
      for (const v of out) assert.ok(Math.abs(v - value) < 0.004, `${value} -> ${out}`);
    }
  });

  test(`data stock ${stockPreset}: Base Contrast lays the film contrast around a fixed 18 % grey`, () => {
    const grey = 0.4897;
    for (const contrast of [0.8, 1.07, 1.3, 1.6]) {
      const out = flat(grey, { ...DATA_CLEAN, stockPreset, contrast });
      for (const v of out) assert.ok(Math.abs(v - grey) < 0.006, `contrast ${contrast}: grey ${out}`);
    }
    const shadow = (contrast: number) => flat(0.2, { ...DATA_CLEAN, stockPreset, contrast })[1];
    const light = (contrast: number) => flat(0.8, { ...DATA_CLEAN, stockPreset, contrast })[1];
    assert.ok(shadow(1.6) < shadow(1.3) && shadow(1.3) < shadow(1) && shadow(1) < shadow(0.8), 'shadows get denser with contrast');
    assert.ok(light(1.6) > light(1) && light(1.6) < 1, 'lights rise, white does not clip');
  });

  test(`data stock ${stockPreset}: Neutralize Curves 0 shows the print crossover (warm lights), 1 removes it`, () => {
    const asIs = flat(0.85, { ...DATA_CLEAN, stockPreset, contrast: 1, neutralizeCurves: 0 });
    assert.ok(asIs[0] > asIs[1] + 0.004 && asIs[1] > asIs[2] + 0.004, `${asIs}`);
    const neutral = flat(0.85, { ...DATA_CLEAN, stockPreset, contrast: 1, neutralizeCurves: 1 });
    assert.ok(Math.abs(neutral[0] - neutral[2]) < 0.003, `${neutral}`);
  });

  test(`data stock ${stockPreset}: temperature warms, printer lights and exposure act on the exposure`, () => {
    const warm = flat(0.5, { ...DATA_CLEAN, stockPreset, temperature: 0.5 });
    assert.ok(warm[0] > warm[1] && warm[1] > warm[2], `${warm}`);
    const brighter = flat(0.5, { ...DATA_CLEAN, stockPreset, exposure: 1 });
    assert.ok(brighter[1] > 0.6 && brighter[1] < 0.75, `${brighter}`);
  });
}

test('the film pass asks for the baked LUT as a texture (a placeholder for parametric stocks)', () => {
  const film = FILM_EMULATION.passes.find((pass) => pass.id === 'film');
  assert.ok(film?.textures);
  const context = { width: 1920, height: 1080, frameIndex: 0 } as Parameters<NonNullable<typeof film.textures>>[1];
  const [data] = film.textures({}, context);
  assert.equal(data.uniform, 't_filmLut');
  assert.equal(data.width, 33 * 33);
  assert.equal(data.height, 99);
  assert.equal(data.build().length, data.width * data.height);
  assert.match(data.key, /^film-lut:5203:n1:s33$/);
  const half = film.textures({ stockPreset: 17, neutralizeCurves: 0.4 }, context)[0];
  assert.equal(half.key, 'film-lut:5219:n0.5:s33');
  const none = film.textures({ stockPreset: 2 }, context)[0];
  assert.deepEqual([none.width, none.height, none.key], [1, 1, 'film-lut:none']);
  assert.match(film.fragment, /uniform sampler2D t_filmLut;/);
  assert.match(film.fragment, /const int FE_LUT = 33;/);
  const uniforms = film.uniforms!({}, context);
  assert.equal(uniforms.fe_lutOn, true);
  assert.equal((uniforms.fe_toneTable as Float32Array).length, 57);
});

test('every data core parity case renders finite values', () => {
  for (const { name, params, frameIndex } of FILM_EMULATION_DATA_PARITY.cases) {
    const out = FILM_EMULATION_DATA_PARITY.cpu(FILM_EMULATION_DATA_PARITY.image(), params, frameIndex);
    for (let i = 0; i < out.data.length; i += 1) assert.ok(Number.isFinite(out.data[i]) && out.data[i] >= 0, `${name}: component ${i} = ${out.data[i]}`);
  }
});

test('Film Emulation parity cases mirror __fixtures__/cases.txt', () => {
  assert.deepEqual(FILM_EMULATION_PARITY.cases, parseFilmCases(readFileSync(join(fixtures, 'cases.txt'), 'utf8')));
});

test('Film Emulation parity frame is bit-identical to the C++ probe frame', () => {
  const input = golden('input');
  const image = FILM_EMULATION_PARITY.image();
  assert.equal(input.length, image.data.length);
  for (let i = 0; i < input.length; i += 1) assert.equal(image.data[i], input[i], `component ${i}`);
});

for (const { name, params, frameIndex } of FILM_EMULATION_PARITY.cases) {
  test(`Film Emulation CPU reference matches the C++ core: ${name}`, () => {
    const output = FILM_EMULATION_PARITY.cpu(FILM_EMULATION_PARITY.image(), params, frameIndex);
    const frame = golden(name);
    assert.equal(frame.length, output.data.length);
    let maxError = 0;
    let worst = -1;
    for (let i = 0; i < frame.length; i += 1) {
      const error = Math.abs(frame[i] - output.data[i]);
      if (!(error <= maxError)) {
        maxError = error;
        worst = i;
      }
    }
    // Float32 pixel path (C++) vs float64 (JS); observed max error ~6e-6 (deep shadows, where the toe amplifies rounding).
    assert.ok(maxError < 1e-4, `${name}: max error ${maxError} at component ${worst}`);
  });
}
