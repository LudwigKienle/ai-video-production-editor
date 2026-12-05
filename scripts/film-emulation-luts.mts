/**
 * Writes the 3D LUTs (.cube) of the data based film emulation and prints the
 * figures the chain is calibrated and validated with.
 *
 *   node scripts/film-emulation-luts.mts                 # 65³ cubes into luts/film-emulation
 *   node scripts/film-emulation-luts.mts --size 33 --out /some/folder
 *   node scripts/film-emulation-luts.mts --diagnose      # no files, only the figures
 *   node scripts/film-emulation-luts.mts --diagnose --reference /path/to/a/2383.cube
 *
 * --reference compares the print stage alone with a print film LUT that takes
 * Cineon log (Rec.709 primaries) and returns Rec.709 gamma 2.4. The file is
 * only read; nothing of it is written anywhere.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildCube, displayNormalisation, type CubeOptions } from '../src/fx/effects/filmEmulation/spectral/lut.ts';
import { INTERIMAGE, LAD_GREY_OUT, createFilmChain, type NegativeId } from '../src/fx/effects/filmEmulation/spectral/spectral.ts';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const size = Number(value('size') ?? 65);
const out = resolve(value('out') ?? join(root, 'luts', 'film-emulation'));

const BASIS = [
  'Data: Kodak data sheets H-1-5203, H-1-5219, H-1-2383 (characteristic curves, spectral sensitivity, spectral dye density), digitised from the published plots.',
  'A model built on data sheets, not a measurement of film. See docs/film-emulation-methodik.md.',
];
/** 18 % grey on 43 % signal for the scene-referred LUTs (printer set-up; the laboratory aim would be 40 %). */
const GREY_43 = Math.pow(0.43, 2.4);
/** A little warmth for the natural look: red +0.03, blue -0.05 stops of exposure. */
const WARM: [number, number, number] = [0.03, 0, -0.05];

const CUBES: (CubeOptions & { file: string })[] = [
  {
    file: 'Vision3_5219_2383_LogC3-AWG3_to_Rec709.cube',
    title: 'Vision3 5219 500T -> 2383 (LogC3 AWG3 to Rec709)',
    negative: '5219', input: 'logc3-awg3', output: 'rec709-g24', greyOut: GREY_43,
    comments: ['Input: ARRI LogC3 / ARRI Wide Gamut 3. Output: Rec.709, gamma 2.4.', 'Film as simulated: full negative + print contrast, print crossover (warm highlights) kept. 18 % grey on 43 %.', ...BASIS],
  },
  {
    file: 'Vision3_5219_2383_Cineon-Rec709_to_Rec709.cube',
    title: 'Vision3 5219 500T -> 2383 (Cineon log Rec709 to Rec709)',
    negative: '5219', input: 'cineon-rec709', output: 'rec709-g24', greyOut: GREY_43,
    comments: ['Input: Cineon log (685 = 90 % white, 0.002 D per code, gamma 0.6), Rec.709 primaries. Output: Rec.709, gamma 2.4.', 'Film as simulated, 18 % grey on 43 %.', ...BASIS],
  },
  {
    file: 'Vision3_5219_2383_LogC3-AWG3_to_P3D65.cube',
    title: 'Vision3 5219 500T -> 2383 (LogC3 AWG3 to P3-D65)',
    negative: '5219', input: 'logc3-awg3', output: 'p3d65-g26', greyOut: Math.pow(0.43, 2.6),
    comments: ['Input: ARRI LogC3 / ARRI Wide Gamut 3. Output: P3-D65, gamma 2.6.', 'Film as simulated, 18 % grey on 43 %.', ...BASIS],
  },
  {
    file: 'Vision3_5203_2383_LogC3-AWG3_to_Rec709.cube',
    title: 'Vision3 5203 50D -> 2383 (LogC3 AWG3 to Rec709)',
    negative: '5203', input: 'logc3-awg3', output: 'rec709-g24', greyOut: GREY_43,
    comments: ['Input: ARRI LogC3 / ARRI Wide Gamut 3. Output: Rec.709, gamma 2.4.', 'Film as simulated, 18 % grey on 43 %.', ...BASIS],
  },
  {
    file: 'Vision3_5219_2383_Rec709.cube',
    title: 'Vision3 5219 500T -> 2383 (Rec709)',
    negative: '5219', input: 'rec709-g24', output: 'rec709-g24', filmTone: 0.35, neutralise: 1,
    comments: ['Input and output: Rec.709, gamma 2.4 (finished pictures, AI footage).', '35 % of the film contrast on top of the picture; greys stay neutral, 18 % grey and black/white stay put.', ...BASIS],
  },
  {
    file: 'IMAX_65mm_Natural_Rec709.cube',
    title: 'IMAX 65mm - Natural (Rec709)',
    negative: '5203', input: 'rec709-g24', output: 'rec709-g24', filmTone: 0, neutralise: 1, balanceStops: WARM,
    comments: ['Input and output: Rec.709, gamma 2.4 (finished pictures, AI footage).', 'Vision3 50D on 2383: film colour on the tonal scale of the picture (18 % grey, black and white stay put), greys neutral, a little warmth. Grain and halation are not part of a LUT.', ...BASIS],
  },
  {
    file: 'IMAX_65mm_Natural_LogC3-AWG3_to_Rec709.cube',
    title: 'IMAX 65mm - Natural (LogC3 AWG3 to Rec709)',
    negative: '5203', input: 'logc3-awg3', output: 'rec709-g24', greyOut: GREY_43, neutralise: 1, balanceStops: WARM,
    comments: ['Input: ARRI LogC3 / ARRI Wide Gamut 3. Output: Rec.709, gamma 2.4.', 'Vision3 50D on 2383 with neutral greys and a little warmth, 18 % grey on 43 %.', ...BASIS],
  },
];

const code = (linear: number) => Math.pow(Math.max(0, linear), 1 / 2.4);
const fmt = (v: ArrayLike<number>) => Array.from(v, (x) => x.toFixed(3)).join(' ');
const luma = (p: ArrayLike<number>) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
const chroma = (p: number[]) => Math.hypot(p[0] - luma(p), p[1] - luma(p), p[2] - luma(p));
const TEST_COLOURS: number[][] = [
  [0.75, 0.25, 0.25], [0.25, 0.7, 0.25], [0.25, 0.25, 0.75], [0.25, 0.7, 0.7], [0.75, 0.25, 0.7], [0.75, 0.7, 0.25],
  [0.45, 0.2, 0.2], [0.2, 0.4, 0.2], [0.2, 0.2, 0.45], [0.78, 0.6, 0.5], [0.45, 0.32, 0.26], [0.35, 0.45, 0.25],
  [0.45, 0.6, 0.8], [0.85, 0.55, 0.2], [0.6, 0.55, 0.5], [0.5, 0.55, 0.6], [0.9, 0.8, 0.75], [0.3, 0.5, 0.5],
];
const NAMED: Record<string, number[]> = {
  'skin light': [0.78, 0.6, 0.5], 'skin dark': [0.45, 0.32, 0.26], foliage: [0.35, 0.45, 0.25], sky: [0.45, 0.6, 0.8],
  red: [0.75, 0.25, 0.25], green: [0.25, 0.7, 0.25], blue: [0.25, 0.25, 0.75],
  'neon red': [1, 0.1, 0.3], 'neon cyan': [0.05, 0.97, 0.95], 'neon pink': [1, 0.3, 0.8], 'neon orange': [1, 0.6, 0.1],
};

function diagnose() {
  for (const negative of ['5203', '5219'] as NegativeId[]) {
    const chain = createFilmChain({ negative });
    const grey = chain.render([0.18, 0.18, 0.18]);
    console.log(`\n== ${negative} on 2383 ==`);
    console.log(`grey card: display ${fmt(grey.map(code))} (aim ${code(LAD_GREY_OUT).toFixed(3)}), print density (Status A) ${fmt(chain.printDensity([0.18, 0.18, 0.18]))}`);
    console.log(`system gamma -1..+1 stops: ${(Math.log2(chain.neutral(1) / chain.neutral(-1)) / 2).toFixed(2)}, printing gamma per Status M density before balancing: ${fmt(createFilmChain({ negative, balancePrinting: 0 }).printingGamma())}`);
    console.log('neutral scale as simulated (signal, stops around grey):');
    for (let stops = -6; stops <= 5; stops += 1) console.log(`  ${String(stops).padStart(3)}  ${fmt(chain.render([0, 0, 0].map(() => 0.18 * Math.pow(2, stops))).map(code))}`);
    console.log(`interimage calibration (set: ${INTERIMAGE[negative]}), mean of 18 colours, tone-neutral, at signal levels x1 / x0.6 / x0.35:`);
    for (const k of [0, INTERIMAGE[negative] - 0.1, INTERIMAGE[negative], INTERIMAGE[negative] + 0.1]) {
      const test = createFilmChain({ negative, neutralise: 1, interimage: k });
      const norm = displayNormalisation(test);
      const parts: string[] = [];
      let all = 0;
      for (const level of [1, 0.6, 0.35]) {
        let ratio = 0;
        for (const colour of TEST_COLOURS) {
          const rgb = colour.map((v) => v * level);
          const result = norm.display(test.render(rgb.map((v) => 0.18 * Math.pow(2, norm.sceneStops(Math.pow(v, 2.4)))))).map(code);
          ratio += chroma(result) / chroma(rgb) / TEST_COLOURS.length;
        }
        all += ratio / 3;
        parts.push(ratio.toFixed(3));
      }
      console.log(`  k ${k.toFixed(2)}: chroma x${parts.join(' / ')}  (mean x${all.toFixed(3)})`);
    }
    const neutral = createFilmChain({ negative, neutralise: 1 });
    const norm = displayNormalisation(neutral);
    console.log('colours, tone-neutral (signal in -> out):');
    for (const [name, rgb] of Object.entries(NAMED)) {
      console.log(`  ${name.padEnd(12)} ${fmt(rgb)} -> ${fmt(norm.display(neutral.render(rgb.map((v) => 0.18 * Math.pow(2, norm.sceneStops(Math.pow(v, 2.4)))))).map(code))}`);
    }
  }
  const reference = value('reference');
  if (reference) compareReference(reference);
}

function compareReference(path: string) {
  const text = readFileSync(path, 'utf8');
  let n = 0;
  const table: number[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('LUT_3D_SIZE')) n = Number(t.split(/\s+/)[1]);
    else if (/^[-0-9.]/.test(t)) {
      const parts = t.split(/\s+/).map(Number);
      if (parts.length === 3) table.push(...parts);
    }
  }
  const sample = (c: number[]) => {
    const p = c.map((v) => Math.min(n - 1, Math.max(0, v * (n - 1))));
    const i = p.map((v) => Math.min(n - 2, Math.floor(v)));
    const f = p.map((v, k) => v - i[k]);
    const result = [0, 0, 0];
    for (let corner = 0; corner < 8; corner += 1) {
      const d = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1];
      const w = (d[0] ? f[0] : 1 - f[0]) * (d[1] ? f[1] : 1 - f[1]) * (d[2] ? f[2] : 1 - f[2]);
      const at = (((i[2] + d[2]) * n + i[1] + d[1]) * n + i[0] + d[0]) * 3;
      for (let k = 0; k < 3; k += 1) result[k] += w * table[at + k];
    }
    return result;
  };
  const chain = createFilmChain({ negative: '5219' });
  const mine = (c: number[]) => chain.printStage(c).map((v) => code(Math.min(1, v)));
  console.log(`\n== print stage against ${path} (Cineon log in, signal out) ==`);
  console.log('neutral scale:        reference            ours');
  for (let v = 0.1; v <= 0.851; v += 0.05) console.log(`  ${v.toFixed(2)}   ${fmt(sample([v, v, v]))}    ${fmt(mine([v, v, v]))}`);
  const g = 445 / 1023;
  const d = 0.12;
  const patches: Record<string, number[]> = {
    red: [g + d, g - d / 2, g - d / 2], green: [g - d / 2, g + d, g - d / 2], blue: [g - d / 2, g - d / 2, g + d],
    cyan: [g - d, g + d / 2, g + d / 2], magenta: [g + d / 2, g - d, g + d / 2], yellow: [g + d / 2, g + d / 2, g - d], skin: [g + 0.08, g + 0.03, g - 0.01],
  };
  console.log('colours around LAD grey:');
  for (const [name, c] of Object.entries(patches)) console.log(`  ${name.padEnd(8)} ${fmt(sample(c))}    ${fmt(mine(c))}`);
}

if (flag('diagnose')) {
  diagnose();
} else {
  mkdirSync(out, { recursive: true });
  for (const { file, ...options } of CUBES) {
    const started = Date.now();
    writeFileSync(join(out, file), buildCube({ ...options, size }));
    console.log(`${file}  ${size}³  ${Date.now() - started} ms`);
  }
  console.log(`written to ${out}`);
}
