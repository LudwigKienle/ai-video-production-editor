#!/usr/bin/env node
/**
 * Renders Film Emulation stills with the CPU reference (no GPU, no editor).
 *
 *   node scripts/film-emulation-stills.mts <out-dir> <image.png> [more.png …]
 *     [--presets id,id,…] [--frame 7] [--crop x,y,w,h] [--legacy <repo-root>]
 *
 * For every image it writes `<name>__original.png` and one PNG per preset
 * (`<name>__<preset-id>.png`). With --legacy <root> it also renders the same
 * presets through the Film Emulation of another checkout (e.g. main) as
 * `<name>__legacy-<preset-id>.png` for before/after comparisons.
 * PNG support: 8 bit RGB / RGBA, non-interlaced.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

type FloatImage = { width: number; height: number; data: Float32Array };

function readPng(path: string): FloatImage {
  const buf = readFileSync(path);
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const colorType = body[9];
      if (body[8] !== 8 || (colorType !== 2 && colorType !== 6) || body[12] !== 0) throw new Error(`${path}: only 8 bit RGB/RGBA non-interlaced PNG`);
      channels = colorType === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    pos += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const o = y * stride;
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? pixels[o + i - channels] : 0;
      const b = y > 0 ? pixels[o + i - stride] : 0;
      const c = y > 0 && i >= channels ? pixels[o + i - stride - channels] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[o + i] = (line[i] + pred) & 255;
    }
  }
  // Float RGBA, row 0 = bottom.
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const s = ((height - 1 - y) * width + x) * channels;
      const d = (y * width + x) * 4;
      data[d] = pixels[s] / 255;
      data[d + 1] = pixels[s + 1] / 255;
      data[d + 2] = pixels[s + 2] / 255;
      data[d + 3] = channels === 4 ? pixels[s + 3] / 255 : 1;
    }
  }
  return { width, height, data };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  out.set(body, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

/** Writes RGB 8 bit with a little ordered dither (float -> 8 bit without banding). */
function writePng(path: string, image: FloatImage, crop?: [number, number, number, number]) {
  const [cx, cy, cw, ch] = crop ?? [0, 0, image.width, image.height];
  const raw = Buffer.alloc((cw * 3 + 1) * ch);
  for (let y = 0; y < ch; y += 1) {
    const sy = image.height - 1 - (cy + y);
    for (let x = 0; x < cw; x += 1) {
      const s = (sy * image.width + cx + x) * 4;
      const d = y * (cw * 3 + 1) + 1 + x * 3;
      const dither = (((x * 7 + y * 13) % 16) + 0.5) / 16 - 0.5;
      for (let c = 0; c < 3; c += 1) raw[d + c] = Math.max(0, Math.min(255, Math.round(image.data[s + c] * 255 + dither * 0.9)));
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(cw, 0);
  header.writeUInt32BE(ch, 4);
  header.set([8, 2, 0, 0, 0], 8);
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', new Uint8Array())]));
}

type Engine = {
  presets: Array<{ id: string; values: Record<string, number | boolean | string> }>;
  render: (image: FloatImage, params: Record<string, unknown>, frameIndex: number) => FloatImage;
};

async function loadEngine(root: string): Promise<Engine> {
  const dir = join(root, 'src/fx/effects/filmEmulation');
  const load = (file: string) => import(pathToFileURL(join(dir, file)).href);
  const [{ FILM_EMULATION }, model, cpu] = await Promise.all([load('index.ts'), load('model.ts'), load('cpu.ts')]);
  return {
    presets: FILM_EMULATION.presets ?? [],
    render: (image, params, frameIndex) =>
      cpu.renderFilmEmulationCpu(image, model.prepareFilm({ width: image.width, height: image.height, frameIndex }, model.controlsFromParams(params))),
  };
}

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const presetFilter = flag('--presets')?.split(',');
const frameIndex = Number(flag('--frame') ?? 7);
const cropArg = flag('--crop')?.split(',').map(Number) as [number, number, number, number] | undefined;
const legacyRoot = flag('--legacy');
const [outDir, ...inputs] = args;
if (!outDir || inputs.length === 0) {
  console.error('usage: film-emulation-stills.mts <out-dir> <image.png> … [--presets a,b] [--frame n] [--crop x,y,w,h] [--legacy <repo-root>]');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const current = await loadEngine(resolve(import.meta.dirname, '..'));
const legacy = legacyRoot ? await loadEngine(resolve(legacyRoot)) : null;
const suffix = cropArg ? `__crop-${cropArg.join('-')}` : '';

for (const input of inputs) {
  const image = readPng(input);
  const name = basename(input).replace(/\.png$/i, '');
  writePng(join(outDir, `${name}__original${suffix}.png`), image, cropArg);
  for (const [engine, prefix] of [[current, ''], [legacy, 'legacy-']] as Array<[Engine | null, string]>) {
    if (!engine) continue;
    for (const preset of engine.presets) {
      if (presetFilter && !presetFilter.includes(preset.id)) continue;
      const started = Date.now();
      const out = engine.render(image, preset.values, frameIndex);
      const file = join(outDir, `${name}__${prefix}${preset.id}${suffix}.png`);
      writePng(file, out, cropArg);
      console.log(`${file}  (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    }
  }
}
