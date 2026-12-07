import test from 'node:test';
import assert from 'node:assert/strict';

import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { FloatType } from 'three';
import { floatToHalf, halfToFloat } from './half.ts';
import { decodeExr } from './exrDecode.ts';
import { encodeExr, WRITE_COMPRESSIONS } from './exrEncode.ts';
import { ExrUnsupportedError, readExrInfo, isExrBytes } from './exrHeader.ts';
import { exrLayers, exrToFImg, fimgToExr, fitFImg } from './exrImage.ts';
import { readFileSync } from 'node:fs';
import { describeExr, openExr, readExr } from './exrRead.ts';
import { solid } from '../../workspaces/fusion-shared/nk/image.ts';

const W = 37;
const H = 21; // not a multiple of the 16/32-line ZIP/PXR24 blocks

/** Smooth HDR ramp with negatives, highlights above 1 and a hard edge (exercises the predictors). */
const plane = (seed: number) => {
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += 1) out[y * W + x] = Math.sin((x + seed) * 0.37) * 3 + y * 0.25 - 0.5 + (x > 20 ? 12.5 : 0);
  return out;
};

const close = (a: number, b: number, rel: number, msg = '') => assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `${msg} ${a} ≉ ${b}`);

test('half precision: exact values, rounding, subnormals, inf', () => {
  for (const v of [0, 1, -2, 0.5, 65504, 1 / 1024, 2 ** -24, -(2 ** -14)]) assert.equal(halfToFloat(floatToHalf(v)), v, String(v));
  assert.equal(halfToFloat(floatToHalf(1e6)), Infinity);
  assert.ok(Number.isNaN(halfToFloat(floatToHalf(Number.NaN))));
  assert.equal(floatToHalf(1 + 2 ** -11), floatToHalf(1)); // ties to even
  for (let h = 0; h < 0x7c00; h += 7) assert.equal(floatToHalf(halfToFloat(h)), h);
});

for (const compression of WRITE_COMPRESSIONS) {
  for (const type of ['half', 'float'] as const) {
    test(`round trip ${compression} / ${type}: rgba + layers keep HDR values`, () => {
      const channels = [
        { name: 'R', data: plane(0) },
        { name: 'G', data: plane(1) },
        { name: 'B', data: plane(2) },
        { name: 'A', data: new Float32Array(W * H).fill(0.75) },
        { name: 'diffuse.R', data: plane(3) },
        { name: 'depth.Z', data: plane(4), type: 'float' as const },
      ];
      const bytes = encodeExr({ width: W, height: H, channels, type, compression, attributes: { software: 'AI Video Production Editor' } });
      assert.ok(isExrBytes(bytes));
      const info = readExrInfo(bytes);
      assert.equal(info.parts[0].compression, compression);
      assert.equal(info.parts[0].attributes.software, 'AI Video Production Editor');
      const image = decodeExr(bytes);
      assert.deepEqual(image.channelNames, ['A', 'B', 'G', 'R', 'depth.Z', 'diffuse.R']);
      assert.equal(image.channelTypes['depth.Z'], 'float');
      // Expected precision: half ≈ 1e-3 relative, PXR24 float ≈ 24-bit, float exact.
      const tol = (name: string) => (image.channelTypes[name] === 'half' ? 1e-3 : compression === 'pxr24' ? 2e-5 : 0);
      for (const ch of channels)
        for (let i = 0; i < W * H; i += 13) close(image.planes[ch.name][i], ch.data[i], tol(ch.name), `${ch.name}[${i}]`);
    });
  }
}

test('three.js EXRLoader reads files written by the encoder (independent check)', () => {
  for (const compression of ['none', 'rle', 'zips', 'zip'] as const) {
    const r = plane(0);
    const bytes = encodeExr({ width: W, height: H, channels: [{ name: 'R', data: r }, { name: 'G', data: plane(1) }, { name: 'B', data: plane(2) }], type: 'float', compression });
    const parsed = new EXRLoader().setDataType(FloatType).parse(bytes.buffer as ArrayBuffer) as unknown as { width: number; height: number; data: Float32Array };
    assert.equal(parsed.width, W);
    // three.js flips rows (bottom-up) and fills alpha with 1.
    const y = 5;
    const x = 30;
    assert.equal(parsed.data[((H - 1 - y) * W + x) * 4], r[y * W + x], compression);
    assert.equal(parsed.data[((H - 1 - y) * W + x) * 4 + 3], 1);
  }
});

test('data window inside a larger display window: overscan is cropped, rest stays 0', () => {
  const data = new Float32Array(4 * 3).fill(2);
  const bytes = encodeExr({ width: 4, height: 3, origin: { x: 2, y: 1 }, displayWindow: { xMin: 0, yMin: 0, xMax: 4, yMax: 4 }, channels: [{ name: 'Y', data }], compression: 'zips' });
  const image = decodeExr(bytes);
  assert.equal(image.width, 5);
  assert.equal(image.height, 5);
  const y = image.planes.Y;
  assert.equal(y[0], 0);
  assert.equal(y[1 * 5 + 2], 2); // first data pixel
  assert.equal(y[3 * 5 + 4], 2); // inside data, at the display edge (x 5 is cropped)
  assert.equal(y[4 * 5 + 2], 0); // below the data window
});

test('layers: Nuke-style grouping, AOVs take the main alpha, depth is grey', () => {
  const layers = exrLayers(['A', 'B', 'G', 'R', 'Z', 'diffuse.B', 'diffuse.G', 'diffuse.R', 'N.X', 'N.Y', 'N.Z']);
  assert.deepEqual(
    layers.map((layer) => layer.name),
    ['rgba', 'depth', 'diffuse', 'N'],
  );
  assert.equal(layers.find((l) => l.name === 'N')!.g, 'N.Y');
  const n = 4;
  const planes: Record<string, Float32Array> = {
    R: new Float32Array(n).fill(0.5),
    G: new Float32Array(n).fill(0.25),
    B: new Float32Array(n).fill(0.125),
    A: new Float32Array(n).fill(0.5),
    Z: new Float32Array(n).fill(42),
    'diffuse.R': new Float32Array(n).fill(4),
    'diffuse.G': new Float32Array(n).fill(5),
    'diffuse.B': new Float32Array(n).fill(6),
  };
  const image = { width: 2, height: 2, planes, channelNames: Object.keys(planes) };
  assert.deepEqual([...exrToFImg(image).d.slice(0, 4)], [0.5, 0.25, 0.125, 0.5]);
  assert.deepEqual([...exrToFImg(image, 'diffuse').d.slice(0, 4)], [4, 5, 6, 0.5]);
  assert.deepEqual([...exrToFImg(image, 'depth').d.slice(0, 4)], [42, 42, 42, 1]);
  // Luminance-only files are grey and opaque.
  const luma = { width: 1, height: 1, planes: { Y: Float32Array.of(3) }, channelNames: ['Y'] };
  assert.deepEqual([...exrToFImg(luma).d], [3, 3, 3, 1]);
});

test('FImg → EXR → FImg keeps premultiplied linear values above 1', () => {
  const img = solid(8, 4, [6, 2.5, 0.1, 0.5]);
  const bytes = fimgToExr(img, { type: 'float', layers: { depth: solid(8, 4, [9, 9, 9, 1]) } });
  const back = readExr(bytes);
  assert.equal(back.decoder, 'native');
  assert.deepEqual([...exrToFImg(back).d.slice(0, 4)], [6, 2.5, Math.fround(0.1), 0.5]);
  assert.ok(back.channelNames.includes('depth.R'));
  assert.match(describeExr(back, exrLayers(back.channelNames).length), /8×4 · float · ZIP · 2 Layer/);
});

test('fitFImg letterboxes, keeps HDR values and averages when shrinking', () => {
  const src = solid(40, 10, [5, 5, 5, 1]);
  const out = fitFImg(src, 20, 20, 0.5);
  const centre = (10 * 20 + 10) * 4;
  close(out.d[centre], 2.5, 1e-6);
  close(out.d[centre + 3], 0.5, 1e-6);
  assert.equal(out.d[0], 0); // letterbox bar
});

test('unsupported files fail with a clear message', () => {
  const bytes = encodeExr({ width: 2, height: 2, channels: [{ name: 'Y', data: new Float32Array(4) }], compression: 'none' });
  // Patch the compression attribute to B44 (code 6).
  const marker = new TextEncoder().encode('compression\0compression\0');
  const at = bytes.findIndex((_, i) => marker.every((b, k) => bytes[i + k] === b));
  bytes[at + marker.length + 4] = 6;
  assert.throws(() => readExr(bytes), (error: unknown) => error instanceof ExrUnsupportedError && /B44/.test(error.message));
  assert.throws(() => readExr(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), /Keine OpenEXR-Datei/);
  assert.throws(() => readExr(bytes.slice(0, 40)), /abgeschnitten/);
});

// ---------------------------------------------------------------- hand-built multi-part and tiled files

class Bytes {
  out: number[] = [];
  u8(v: number) {
    this.out.push(v & 0xff);
    return this;
  }
  i32(v: number) {
    for (let k = 0; k < 4; k += 1) this.out.push((v >>> (8 * k)) & 0xff);
    return this;
  }
  u64(v: number) {
    return this.i32(v).i32(0);
  }
  f32(v: number) {
    const b = new Uint8Array(Float32Array.of(v).buffer);
    b.forEach((x) => this.out.push(x));
    return this;
  }
  raw(s: string) {
    for (const c of s) this.out.push(c.charCodeAt(0));
    return this;
  }
  str(s: string) {
    return this.raw(s).u8(0);
  }
  attr(name: string, type: string, body: Bytes) {
    this.str(name).str(type).i32(body.out.length);
    this.out.push(...body.out);
    return this;
  }
}

const box = (x1: number, y1: number) => new Bytes().i32(0).i32(0).i32(x1).i32(y1);
const chlist = (name: string, type: number) => new Bytes().str(name).i32(type).i32(0).i32(1).i32(1).u8(0);
const common = (b: Bytes, w: number, h: number, channel: string, type: number) =>
  b
    .attr('channels', 'chlist', chlist(channel, type))
    .attr('compression', 'compression', new Bytes().u8(0))
    .attr('dataWindow', 'box2i', box(w - 1, h - 1))
    .attr('displayWindow', 'box2i', box(w - 1, h - 1))
    .attr('lineOrder', 'lineOrder', new Bytes().u8(0))
    .attr('pixelAspectRatio', 'float', new Bytes().f32(1))
    .attr('screenWindowCenter', 'v2f', new Bytes().f32(0).f32(0))
    .attr('screenWindowWidth', 'float', new Bytes().f32(1));

test('multi-part files: parts by index or name, chunks carry the part number', () => {
  const b = new Bytes().i32(20000630).i32(2 | 0x1000);
  common(b, 2, 2, 'R', 2).attr('name', 'string', new Bytes().raw('beauty')).attr('type', 'string', new Bytes().raw('scanlineimage')).attr('chunkCount', 'int', new Bytes().i32(2)).u8(0);
  common(b, 2, 2, 'A', 2).attr('name', 'string', new Bytes().raw('matte')).attr('type', 'string', new Bytes().raw('scanlineimage')).attr('chunkCount', 'int', new Bytes().i32(2)).u8(0);
  b.u8(0);
  const tableAt = b.out.length;
  for (let i = 0; i < 4; i += 1) b.u64(0);
  const offsets: number[] = [];
  const chunk = (part: number, y: number, a: number, c: number) => {
    offsets.push(b.out.length);
    b.i32(part).i32(y).i32(8).f32(a).f32(c);
  };
  chunk(0, 0, 1, 2);
  chunk(0, 1, 3, 4);
  chunk(1, 0, 0.1, 0.2);
  chunk(1, 1, 0.3, 0.4);
  const bytes = Uint8Array.from(b.out);
  const view = new DataView(bytes.buffer);
  offsets.forEach((offset, i) => view.setUint32(tableAt + i * 8, offset, true));
  const info = readExrInfo(bytes);
  assert.equal(info.multipart, true);
  assert.equal(info.parts.length, 2);
  const first = decodeExr(bytes);
  assert.deepEqual([...first.planes.R], [1, 2, 3, 4]);
  const matte = decodeExr(bytes, { part: 'matte' });
  assert.deepEqual([...matte.planes.A].map((v) => Math.round(v * 10) / 10), [0.1, 0.2, 0.3, 0.4]);
  assert.equal(matte.parts.length, 2);
});

test('tiled files: level-0 tiles land at the right place, partial edge tiles too', () => {
  const b = new Bytes().i32(20000630).i32(2 | 0x200);
  common(b, 3, 3, 'Y', 2).attr('tiles', 'tiledesc', new Bytes().i32(2).i32(2).u8(0)).u8(0);
  const tableAt = b.out.length;
  for (let i = 0; i < 4; i += 1) b.u64(0);
  const offsets: number[] = [];
  const tile = (tx: number, ty: number, values: number[]) => {
    offsets.push(b.out.length);
    b.i32(tx).i32(ty).i32(0).i32(0).i32(values.length * 4);
    values.forEach((v) => b.f32(v));
  };
  tile(0, 0, [1, 2, 4, 5]);
  tile(1, 0, [3, 6]);
  tile(0, 1, [7, 8]);
  tile(1, 1, [9]);
  const bytes = Uint8Array.from(b.out);
  const view = new DataView(bytes.buffer);
  offsets.forEach((offset, i) => view.setUint32(tableAt + i * 8, offset, true));
  const image = decodeExr(bytes);
  assert.equal(image.tiled, true);
  assert.deepEqual([...image.planes.Y], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

// ---------------------------------------------------------------- files written by Blender 5.3 (synthetic 16×8 pattern, see fixtures/)

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const expected = (x: number, y: number) => [x * 0.5, y * 0.25, x >= 8 ? 4 : 0.125, x < 12 ? 1 : 0.5];

test('PIZ (half and float) via the three.js fallback, rows top-down', () => {
  for (const name of ['piz_half.exr', 'piz_float.exr']) {
    const image = readExr(fixture(name));
    assert.equal(image.decoder, 'three');
    assert.equal(image.width, 16);
    for (const [x, y] of [[0, 0], [9, 3], [13, 7], [15, 1]])
      assert.deepEqual(['R', 'G', 'B', 'A'].map((c) => image.planes[c][y * 16 + x]), expected(x, y), `${name} @${x},${y}`);
  }
});

test('DWAA is lossy but close', () => {
  const image = readExr(fixture('dwaa_half.exr'));
  for (const [x, y] of [[0, 0], [9, 3], [13, 7]])
    ['R', 'G', 'B', 'A'].forEach((c, k) => close(image.planes[c][y * 16 + x], expected(x, y)[k], 0.02, `${c}@${x},${y}`));
});

test('multi-part multilayer (Blender passes): parts merge into layers, PIZ equals ZIP bit for bit', () => {
  const piz = openExr(fixture('multipart_piz.exr'));
  const zip = openExr(fixture('multipart_zip.exr'));
  assert.deepEqual(piz.partIndices, [0, 1]);
  assert.deepEqual(
    piz.layers.map((layer) => layer.name),
    ['ViewLayer.Combined', 'ViewLayer.Depth'],
  );
  const a = piz.channels();
  const b = zip.channels();
  assert.equal(Object.keys(a).length, 5);
  for (const name of zip.channelNames) assert.deepEqual(a[name], b[name], name);
  assert.equal(piz.channelTypes['ViewLayer.Depth.Z'], 'float');
  // Lazy decoding: asking for one layer only decodes its channels.
  const lazy = openExr(fixture('multipart_piz.exr'));
  assert.deepEqual(Object.keys(lazy.channels(['ViewLayer.Depth.Z'])), ['ViewLayer.Depth.Z']);
});
