/**
 * Lossless EXR block codecs (NONE, RLE, ZIPS, ZIP) and PXR24 in both
 * directions. PIZ, B44(A) and DWAA/DWAB are not implemented here; the decoder
 * falls back to three.js' EXRLoader for PIZ/DWA.
 *
 * A block is the uncompressed byte layout of one chunk: for every scan line,
 * for every channel (header order) the channel's samples, little endian.
 */
import { unzlibSync as fflateUnzlib, zlibSync as fflateZlib } from 'three/examples/jsm/libs/fflate.module.js';
import { ExrError, type ExrPixelType } from './exrHeader.ts';

const unzlibSync = fflateUnzlib as unknown as (data: Uint8Array, opts?: { out?: Uint8Array }) => Uint8Array;
const zlibSync = fflateZlib as unknown as (data: Uint8Array, opts?: { level?: number }) => Uint8Array;

/** One run of samples in the block layout. */
export type BlockRun = { type: ExrPixelType; count: number };

export const runBytes = (run: BlockRun) => run.count * (run.type === 'half' ? 2 : 4);
export const layoutBytes = (layout: BlockRun[]) => layout.reduce((sum, run) => sum + runBytes(run), 0);

// ---------------------------------------------------------------- predictor + interleave (ZIP, RLE)

function predictorDecode(t: Uint8Array) {
  for (let i = 1; i < t.length; i += 1) t[i] = (t[i - 1] + t[i] - 128) & 0xff;
}

function interleave(source: Uint8Array): Uint8Array {
  const out = new Uint8Array(source.length);
  let t1 = 0;
  let t2 = (source.length + 1) >> 1;
  let s = 0;
  while (s < source.length) {
    out[s++] = source[t1++];
    if (s < source.length) out[s++] = source[t2++];
  }
  return out;
}

function deinterleaveAndPredict(raw: Uint8Array): Uint8Array {
  const tmp = new Uint8Array(raw.length);
  let t1 = 0;
  let t2 = (raw.length + 1) >> 1;
  for (let i = 0; i < raw.length; i += 1) {
    if (i % 2 === 0) tmp[t1++] = raw[i];
    else tmp[t2++] = raw[i];
  }
  let prev = tmp[0];
  for (let i = 1; i < tmp.length; i += 1) {
    const cur = tmp[i];
    tmp[i] = (cur - prev + 128) & 0xff;
    prev = cur;
  }
  return tmp;
}

// ---------------------------------------------------------------- RLE

function rleDecode(src: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let i = 0;
  let o = 0;
  while (i < src.length) {
    const n = (src[i++] << 24) >> 24;
    if (n < 0) {
      const count = -n;
      if (o + count > expected || i + count > src.length) throw new ExrError('RLE-Daten beschädigt.');
      out.set(src.subarray(i, i + count), o);
      i += count;
      o += count;
    } else {
      const count = n + 1;
      if (o + count > expected || i >= src.length) throw new ExrError('RLE-Daten beschädigt.');
      out.fill(src[i++], o, o + count);
      o += count;
    }
  }
  if (o !== expected) throw new ExrError('RLE-Daten haben die falsche Länge.');
  return out;
}

function rleEncode(src: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < src.length) {
    let run = 1;
    while (i + run < src.length && src[i + run] === src[i] && run < 128) run += 1;
    if (run >= 3) {
      out.push(run - 1, src[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < src.length && i - start < 127) {
      if (i + 2 < src.length && src[i] === src[i + 1] && src[i] === src[i + 2]) break;
      i += 1;
    }
    out.push((-(i - start)) & 0xff);
    for (let k = start; k < i; k += 1) out.push(src[k]);
  }
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------- PXR24

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** float32 bits → 24-bit float (OpenEXR floatToFloat24: round, keep inf/nan). */
function floatToFloat24(value: number): number {
  f32[0] = value;
  const i = u32[0];
  const s = i & 0x80000000;
  const e = i & 0x7f800000;
  const m = i & 0x007fffff;
  let out: number;
  if (e === 0x7f800000) {
    if (m) {
      const mm = m >>> 8;
      out = (e >>> 8) | mm | (mm === 0 ? 1 : 0);
    } else out = e >>> 8;
  } else {
    out = ((e | m) + (m & 0x80)) >>> 8;
    if (out >= 0x7f8000) out = (e | m) >>> 8;
  }
  return ((s >>> 8) | out) >>> 0;
}

function pxr24Decode(src: Uint8Array, layout: BlockRun[], expected: number): Uint8Array {
  const tmp = unzlibSync(src);
  const out = new Uint8Array(expected);
  const view = new DataView(out.buffer);
  let t = 0;
  let o = 0;
  for (const run of layout) {
    const n = run.count;
    let pixel = 0;
    if (run.type === 'uint') {
      if (t + 4 * n > tmp.length) throw new ExrError('PXR24-Daten beschädigt.');
      for (let j = 0; j < n; j += 1) {
        const diff = ((tmp[t + j] << 24) | (tmp[t + n + j] << 16) | (tmp[t + 2 * n + j] << 8) | tmp[t + 3 * n + j]) >>> 0;
        pixel = (pixel + diff) >>> 0;
        view.setUint32(o, pixel, true);
        o += 4;
      }
      t += 4 * n;
    } else if (run.type === 'half') {
      if (t + 2 * n > tmp.length) throw new ExrError('PXR24-Daten beschädigt.');
      for (let j = 0; j < n; j += 1) {
        const diff = (tmp[t + j] << 8) | tmp[t + n + j];
        pixel = (pixel + diff) & 0xffff;
        view.setUint16(o, pixel, true);
        o += 2;
      }
      t += 2 * n;
    } else {
      if (t + 3 * n > tmp.length) throw new ExrError('PXR24-Daten beschädigt.');
      for (let j = 0; j < n; j += 1) {
        const diff = ((tmp[t + j] << 24) | (tmp[t + n + j] << 16) | (tmp[t + 2 * n + j] << 8)) >>> 0;
        pixel = (pixel + diff) >>> 0;
        view.setUint32(o, pixel, true);
        o += 4;
      }
      t += 3 * n;
    }
  }
  return out;
}

function pxr24Encode(raw: Uint8Array, layout: BlockRun[]): Uint8Array {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const size = layout.reduce((sum, run) => sum + run.count * (run.type === 'uint' ? 4 : run.type === 'half' ? 2 : 3), 0);
  const tmp = new Uint8Array(size);
  let t = 0;
  let o = 0;
  for (const run of layout) {
    const n = run.count;
    let prev = 0;
    if (run.type === 'uint') {
      for (let j = 0; j < n; j += 1) {
        const pixel = view.getUint32(o, true);
        o += 4;
        const diff = (pixel - prev) >>> 0;
        prev = pixel;
        tmp[t + j] = diff >>> 24;
        tmp[t + n + j] = (diff >>> 16) & 0xff;
        tmp[t + 2 * n + j] = (diff >>> 8) & 0xff;
        tmp[t + 3 * n + j] = diff & 0xff;
      }
      t += 4 * n;
    } else if (run.type === 'half') {
      for (let j = 0; j < n; j += 1) {
        const pixel = view.getUint16(o, true);
        o += 2;
        const diff = (pixel - prev) & 0xffff;
        prev = pixel;
        tmp[t + j] = diff >>> 8;
        tmp[t + n + j] = diff & 0xff;
      }
      t += 2 * n;
    } else {
      for (let j = 0; j < n; j += 1) {
        const pixel = floatToFloat24(view.getFloat32(o, true));
        o += 4;
        const diff = (pixel - prev) >>> 0;
        prev = pixel;
        tmp[t + j] = (diff >>> 16) & 0xff;
        tmp[t + n + j] = (diff >>> 8) & 0xff;
        tmp[t + 2 * n + j] = diff & 0xff;
      }
      t += 3 * n;
    }
  }
  return zlibSync(tmp, { level: 6 });
}

// ---------------------------------------------------------------- public

export type ExrCodecId = 'none' | 'rle' | 'zips' | 'zip' | 'pxr24';
export const SUPPORTED_DECODE = new Set<string>(['none', 'rle', 'zips', 'zip', 'pxr24']);

/** Decompresses one chunk to its raw block bytes. Data that did not shrink is stored raw by every writer. */
export function decompressBlock(codec: string, data: Uint8Array, layout: BlockRun[]): Uint8Array {
  const expected = layoutBytes(layout);
  if (codec === 'none' || data.length === expected) {
    if (data.length < expected) throw new ExrError('Unkomprimierter EXR-Block ist zu kurz.');
    return data.subarray(0, expected);
  }
  switch (codec) {
    case 'zip':
    case 'zips': {
      const inflated = unzlibSync(data);
      if (inflated.length !== expected) throw new ExrError('ZIP-Block hat die falsche Länge.');
      predictorDecode(inflated);
      return interleave(inflated);
    }
    case 'rle': {
      const t = rleDecode(data, expected);
      predictorDecode(t);
      return interleave(t);
    }
    case 'pxr24':
      return pxr24Decode(data, layout, expected);
    default:
      throw new ExrError(`Kompression ${codec} wird hier nicht dekodiert.`);
  }
}

/** Compresses raw block bytes; returns the raw bytes when compression would not shrink them (as OpenEXR does). */
export function compressBlock(codec: ExrCodecId, raw: Uint8Array, layout: BlockRun[]): Uint8Array {
  let packed: Uint8Array;
  switch (codec) {
    case 'none':
      return raw;
    case 'zip':
    case 'zips':
      packed = zlibSync(deinterleaveAndPredict(raw), { level: 6 });
      break;
    case 'rle':
      packed = rleEncode(deinterleaveAndPredict(raw));
      break;
    case 'pxr24':
      packed = pxr24Encode(raw, layout);
      break;
  }
  return packed.length < raw.length ? packed : raw;
}
