import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { KODAK_2383, KODAK_5203, KODAK_5219 } from './filmData.ts';
import {
  LUT_SIZE,
  buildCube,
  compressGamut,
  displayNormalisation,
  filmCoordinate,
  getFilmLut,
  linearToLogC3,
  logC3ToLinear,
  packFilmLut,
  sampleFilmLut,
} from './lut.ts';
import { LAD_GREY_OUT, WAVELENGTHS, cie1931, createFilmChain, planck, type NegativeId } from './spectral.ts';

const here = dirname(fileURLToPath(import.meta.url));
const NEGATIVES: NegativeId[] = ['5203', '5219'];
const code = (linear: number) => Math.pow(Math.max(0, linear), 1 / 2.4);
const luma = (p: ArrayLike<number>) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
const chroma = (p: number[]) => {
  const y = luma(p);
  return Math.hypot(p[0] - y, p[1] - y, p[2] - y);
};
/** Hue angle (degrees) in a simple opponent plane of the code values. */
const hue = (p: number[]) => (Math.atan2(Math.sqrt(3) * (p[1] - p[2]), 2 * p[0] - p[1] - p[2]) * 180) / Math.PI;
const hueDelta = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** The chain used tone-neutral on a display-referred colour (code values in, code values out). */
function toneNeutral(negative: NegativeId, rgb: number[]): number[] {
  const chain = createFilmChain({ negative, neutralise: 1 });
  const norm = displayNormalisation(chain);
  return norm.display(chain.render(rgb.map((v) => 0.18 * Math.pow(2, norm.sceneStops(Math.pow(v, 2.4)))))).map(code);
}

const TEST_COLOURS: number[][] = [
  [0.75, 0.25, 0.25], [0.25, 0.7, 0.25], [0.25, 0.25, 0.75], [0.25, 0.7, 0.7], [0.75, 0.25, 0.7], [0.75, 0.7, 0.25],
  [0.45, 0.2, 0.2], [0.2, 0.4, 0.2], [0.2, 0.2, 0.45], [0.78, 0.6, 0.5], [0.45, 0.32, 0.26], [0.35, 0.45, 0.25],
  [0.45, 0.6, 0.8], [0.85, 0.55, 0.2], [0.6, 0.55, 0.5], [0.5, 0.55, 0.6], [0.9, 0.8, 0.75], [0.3, 0.5, 0.5],
];

test('film data: the generated module equals the versioned JSON files and names its source', () => {
  for (const [name, record] of [['kodak-5203', KODAK_5203], ['kodak-5219', KODAK_5219], ['kodak-2383', KODAK_2383]] as const) {
    const json = JSON.parse(readFileSync(join(here, 'data', `${name}.json`), 'utf8'));
    assert.deepEqual(JSON.parse(JSON.stringify(record)), json, `${name}: run node scripts/film-emulation-data.mjs`);
    assert.match(json.source, /KODAK publication/);
    assert.ok(json.accuracy && typeof json.accuracy === 'object', `${name} states the digitisation accuracy`);
  }
  assert.equal(WAVELENGTHS.length, 40);
  assert.equal(KODAK_5203.curve.logH.length, KODAK_5203.curve.R.length);
});

test('colourimetry: a 6500 K black body has the chromaticity of the Planckian locus', () => {
  const spectrum = planck(6500);
  const xyz = [0, 0, 0];
  WAVELENGTHS.forEach((nm, i) => cie1931(nm).forEach((v, c) => (xyz[c] += v * spectrum[i])));
  const sum = xyz[0] + xyz[1] + xyz[2];
  assert.ok(Math.abs(xyz[0] / sum - 0.3135) < 0.004, `x ${xyz[0] / sum}`);
  assert.ok(Math.abs(xyz[1] / sum - 0.3237) < 0.004, `y ${xyz[1] / sum}`);
});

test('grey card: prints neutral on the laboratory aim (visual density 1.0, about 40 % signal)', () => {
  for (const negative of NEGATIVES) {
    const chain = createFilmChain({ negative });
    const grey = chain.render([0.18, 0.18, 0.18]);
    for (const v of grey) assert.ok(Math.abs(v / LAD_GREY_OUT - 1) < 0.01, `${negative} grey ${grey}`);
    assert.ok(code(grey[1]) > 0.39 && code(grey[1]) < 0.45, `${negative} grey signal ${code(grey[1])}`);
    const density = chain.printDensity([0.18, 0.18, 0.18]);
    for (const d of density) assert.ok(d > 0.85 && d < 1.2, `${negative} print density ${density}`);
    // 43 % on request.
    const lifted = createFilmChain({ negative, greyOut: Math.pow(0.43, 2.4) }).render([0.18, 0.18, 0.18]);
    for (const v of lifted) assert.ok(Math.abs(code(v) - 0.43) < 0.003);
  }
});

test('neutral scale: rises monotonically, system gamma of a negative on print film, soft shoulder', () => {
  for (const negative of NEGATIVES) {
    const chain = createFilmChain({ negative });
    let last = 0;
    for (let stops = -6; stops <= 6; stops += 0.5) {
      const y = chain.neutral(stops);
      assert.ok(y > last, `${negative} neutral scale falls at ${stops}`);
      last = y;
    }
    const gamma = Math.log2(chain.neutral(1) / chain.neutral(-1)) / 2;
    assert.ok(gamma > 1.3 && gamma < 1.8, `${negative} system gamma ${gamma}`);
    // Highlights roll off: three stops over grey are still below clear film, the slope has dropped.
    const shoulder = Math.log2(chain.neutral(4) / chain.neutral(3));
    assert.ok(shoulder < 0.5 * gamma && chain.neutral(4) < 1, `${negative} shoulder ${shoulder}`);
    // Black is the D-max of the print, not zero.
    assert.ok(chain.neutral(-12) > 1e-4 && chain.neutral(-12) < 1e-3);
  }
});

test('neutralise: every grey stays grey; without it the print shows its crossover (warm highlights)', () => {
  for (const negative of NEGATIVES) {
    const neutral = createFilmChain({ negative, neutralise: 1 });
    const asIs = createFilmChain({ negative });
    for (let stops = -5; stops <= 4; stops += 1) {
      const v = 0.18 * Math.pow(2, stops);
      const out = neutral.render([v, v, v]);
      assert.ok(Math.abs(out[0] / out[1] - 1) < 0.004 && Math.abs(out[2] / out[1] - 1) < 0.004, `${negative} ${stops}: ${out}`);
    }
    const highlight = asIs.render([0.72, 0.72, 0.72]);
    assert.ok(highlight[0] > highlight[1] && highlight[1] > highlight[2], `${negative} highlights are warm: ${highlight}`);
  }
});

test('display-referred use: exposure 0 does not move a grey (0..1 in code values)', () => {
  for (const negative of NEGATIVES) {
    const lut = getFilmLut(negative, 1);
    for (const value of [0, 0.02, 0.05, 0.1, 0.2, 0.4, 0.46, 0.6, 0.8, 0.95, 1]) {
      const u = filmCoordinate(lut, Math.log2(Math.max(Math.pow(value, 2.4), 1e-9) / 0.18), 0);
      const out = sampleFilmLut(lut, [u, u, u]).map(code);
      for (const v of out) assert.ok(Math.abs(v - value) < 0.002, `${negative} ${value} -> ${out}`);
    }
    // With the film's own contrast grey still stays, shadows get denser, white stays below clipping.
    const at = (value: number, tone: number) => {
      const u = filmCoordinate(lut, Math.log2(Math.pow(value, 2.4) / 0.18), tone);
      return code(sampleFilmLut(lut, [u, u, u])[1]);
    };
    const grey = code(0.18);
    assert.ok(Math.abs(at(grey, 1) - grey) < 0.004, `${negative} grey at film tone 1: ${at(grey, 1)}`);
    assert.ok(at(0.2, 1) < 0.2 && at(0.2, 0.5) < 0.2 && at(0.2, 0.5) > at(0.2, 1));
    assert.ok(at(1, 1) <= 1.0005 && at(1, 1) > 0.97);
  }
});

test('colour: mean chroma is kept, skin keeps its hue, green leans to yellow, colours get denser', () => {
  for (const negative of NEGATIVES) {
    let ratio = 0;
    let lumaRatio = 0;
    const levels = [1, 0.6, 0.35];
    for (const level of levels) {
      for (const colour of TEST_COLOURS) {
        const rgb = colour.map((v) => v * level);
        const out = toneNeutral(negative, rgb);
        ratio += chroma(out) / chroma(rgb) / (TEST_COLOURS.length * levels.length);
        lumaRatio += luma(out) / luma(rgb) / (TEST_COLOURS.length * levels.length);
      }
    }
    assert.ok(ratio > 0.94 && ratio < 1.04, `${negative} chroma ratio ${ratio}`);
    assert.ok(lumaRatio > 0.95 && lumaRatio < 1.01, `${negative} luma ratio ${lumaRatio}`);
    for (const skin of [[0.78, 0.6, 0.5], [0.45, 0.32, 0.26], [0.9, 0.72, 0.62], [0.6, 0.42, 0.33]]) {
      const out = toneNeutral(negative, skin);
      assert.ok(hueDelta(hue(out), hue(skin)) < 5, `${negative} skin hue ${hue(skin)} -> ${hue(out)}`);
      assert.ok(Math.abs(luma(out) - luma(skin)) < 0.03, `${negative} skin luma ${luma(skin)} -> ${luma(out)}`);
    }
    const green = toneNeutral(negative, [0.25, 0.7, 0.25]);
    assert.ok(green[0] / green[1] > 0.25 / 0.7, `${negative} green moves towards yellow: ${green}`);
  }
});

test('neon: bright saturated colours neither clip nor leave the gamut, and keep their gradation', () => {
  for (const negative of NEGATIVES) {
    for (const base of [[1, 0.1, 0.3], [0.05, 0.97, 0.95], [1, 0.3, 0.8], [0.2, 0.3, 1], [1, 0.6, 0.1], [0.3, 1, 0.2]]) {
      let last = [-1, -1, -1];
      for (let level = 0.6; level <= 1.0001; level += 0.05) {
        const out = toneNeutral(negative, base.map((v) => v * level));
        const top = base.indexOf(Math.max(...base));
        for (const v of out) assert.ok(v >= 0 && v <= 1.0, `${negative} ${base} @${level}: ${out}`);
        assert.ok(out[top] > last[top] + 0.01, `${negative} ${base} @${level}: gradation ${last[top]} -> ${out[top]}`);
        last = out;
      }
      assert.ok(Math.max(...last) < 0.995, `${negative} ${base}: the brightest channel stays below clipping (${last})`);
    }
  }
});

test('gamut compression: leaves colours inside alone, keeps luminance, never returns a negative channel', () => {
  assert.deepEqual(compressGamut([0.5, 0.3, 0.2]), [0.5, 0.3, 0.2]);
  for (const rgb of [[-0.05, 0.4, 0.45], [0.6, -0.05, 0.1], [0.02, 0.5, -0.3], [-0.5, 0.9, 0.9]] as [number, number, number][]) {
    const out = compressGamut(rgb);
    assert.ok(Math.min(...out) >= -1e-9, `${rgb} -> ${out}`);
    assert.ok(Math.abs(luma(out) - luma(rgb)) < 1e-4);
  }
});

test('3D LUT: reproduces the chain, is packed for the shader as documented', () => {
  for (const negative of NEGATIVES) {
    const lut = getFilmLut(negative, 1);
    assert.equal(lut.size, LUT_SIZE);
    assert.equal(lut.data.length, LUT_SIZE ** 3 * 3);
    assert.equal(getFilmLut(negative, 0.97), lut, 'quantised to quarters and cached');
    const norm = displayNormalisation(lut.chain);
    let seed = 11;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const errors: number[] = [];
    for (let i = 0; i < 4000; i += 1) {
      const u = [random(), random(), random()];
      const direct = norm.display(lut.chain.render(u.map((v) => 0.18 * Math.pow(2, norm.sceneStops(Math.pow(v, 2.4)))))).map(code);
      const viaLut = sampleFilmLut(lut, u).map(code);
      errors.push(Math.max(...direct.map((v, c) => Math.abs(v - viaLut[c]))));
    }
    errors.sort((a, b) => a - b);
    assert.ok(errors[Math.floor(errors.length * 0.99)] < 0.012, `${negative} p99 ${errors[Math.floor(errors.length * 0.99)]}`);
    assert.ok(errors[errors.length - 1] < 0.05, `${negative} max ${errors[errors.length - 1]}`);

    const packed = packFilmLut(lut);
    assert.equal(packed.width, LUT_SIZE * LUT_SIZE);
    assert.equal(packed.height, LUT_SIZE * 3);
    const [r, g, b] = [5, 17, 29];
    for (let c = 0; c < 3; c += 1) {
      assert.equal(packed.data[(b + LUT_SIZE * c) * packed.width + r + LUT_SIZE * g], lut.data[((b * LUT_SIZE + g) * LUT_SIZE + r) * 3 + c]);
    }
  }
});

test('print stage alone: LAD grey of a Cineon scan prints on the aim, the scale rises', () => {
  const chain = createFilmChain({ negative: '5219' });
  const grey = chain.printStage([445 / 1023, 445 / 1023, 445 / 1023]);
  for (const v of grey) assert.ok(Math.abs(v / LAD_GREY_OUT - 1) < 0.01, `${grey}`);
  let last = 0;
  for (let value = 0.1; value <= 0.9; value += 0.05) {
    const y = luma(chain.printStage([value, value, value]));
    assert.ok(y > last);
    last = y;
  }
  const gamma = chain.printingGamma();
  assert.ok(gamma.every((g) => g > 0.7 && g < 1.25), `printing gamma ${gamma}`);
});

test('.cube: Resolve layout, values in range, grey where it belongs', () => {
  assert.ok(Math.abs(logC3ToLinear(linearToLogC3(0.18)) - 0.18) < 1e-6);
  assert.ok(Math.abs(linearToLogC3(0.18) - 0.391) < 0.001);
  const parse = (text: string) => {
    const rows = text.split('\n').filter((line) => /^[0-9]/.test(line)).map((line) => line.split(' ').map(Number));
    const size = Number(/LUT_3D_SIZE (\d+)/.exec(text)?.[1]);
    return { rows, size };
  };
  const display = buildCube({ title: 'test display', negative: '5203', input: 'rec709-g24', output: 'rec709-g24', size: 9, filmTone: 0 });
  assert.match(display, /^TITLE "test display"\n/);
  assert.match(display, /DOMAIN_MIN 0\.0 0\.0 0\.0\nDOMAIN_MAX 1\.0 1\.0 1\.0/);
  const d = parse(display);
  assert.equal(d.size, 9);
  assert.equal(d.rows.length, 729);
  for (const row of d.rows) for (const v of row) assert.ok(v >= 0 && v <= 1);
  // Red is the fastest axis; the diagonal is the identity at film tone 0.
  for (let i = 0; i < 9; i += 1) for (const v of d.rows[i * (81 + 9 + 1)]) assert.ok(Math.abs(v - i / 8) < 0.003, `diagonal ${i}: ${v}`);
  assert.ok(d.rows[8][0] > 0.5 && d.rows[8][1] < 0.3, `second axis entry is red: ${d.rows[8]}`);

  const scene = parse(buildCube({ title: 'test scene', negative: '5219', input: 'logc3-awg3', output: 'rec709-g24', size: 17 }));
  // LogC3 0.391 (18 % grey) lies between nodes 6 and 7 of 17; both neighbours bracket the 40 % aim.
  const node = (i: number) => scene.rows[i * (289 + 17 + 1)][1];
  assert.ok(node(6) < 0.402 && node(7) > 0.402, `${node(6)} .. ${node(7)}`);
  const p3 = parse(buildCube({ title: 'test p3', negative: '5219', input: 'cineon-rec709', output: 'p3d65-g26', size: 5 }));
  assert.equal(p3.rows.length, 125);
});
