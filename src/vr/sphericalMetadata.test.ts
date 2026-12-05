import test from 'node:test';
import assert from 'node:assert/strict';

import { injectSphericalMetadata, readSphericalMetadata } from './sphericalMetadata.ts';

const box = (type: string, ...parts: Uint8Array[]) => {
  const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};
const u32 = (...values: number[]) => {
  const out = new Uint8Array(values.length * 4);
  values.forEach((value, i) => new DataView(out.buffer).setUint32(i * 4, value));
  return out;
};
const text = (s: string) => new TextEncoder().encode(s);

/** ftyp + moov (one H.264 track, stco) + mdat, moov first ("fast start") unless mdatFirst. */
const makeMp4 = (mdatFirst = false) => {
  const payload = text('FRAMEDATA');
  const hdlr = box('hdlr', u32(0, 0), text('vide'), new Uint8Array(12), text('Video\0'));
  const avc1 = box('avc1', new Uint8Array(70), box('avcC', new Uint8Array([1, 2, 3])));
  const stsd = box('stsd', u32(0, 1), avc1);
  const build = (offset: number) => box('moov', box('trak', box('mdia', hdlr, box('minf', box('stbl', stsd, box('stco', u32(0, 1, offset)))))));
  const ftyp = box('ftyp', text('isom'), u32(0));
  const mdat = box('mdat', payload);
  if (mdatFirst) {
    const offset = ftyp.length + 8;
    return { file: concat(ftyp, mdat, build(offset)), payload };
  }
  const moovSize = build(0).length;
  return { file: concat(ftyp, build(ftyp.length + moovSize + 8), mdat), payload };
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
};

/** Reads the first stco entry by scanning for the box. */
const firstChunkOffset = (file: Uint8Array) => {
  for (let i = 0; i < file.length - 16; i += 1) {
    if (String.fromCharCode(...file.subarray(i + 4, i + 8)) === 'stco') return new DataView(file.buffer, file.byteOffset).getUint32(i + 16);
  }
  throw new Error('no stco');
};

test('injects st3d + sv3d and keeps the media reachable (moov before mdat)', () => {
  const { file, payload } = makeMp4();
  assert.equal(readSphericalMetadata(file).projection, null);
  const out = injectSphericalMetadata(file, { stereo: 'top-bottom', yaw: 30, source: 'Test' });
  const info = readSphericalMetadata(out);
  assert.equal(info.projection, 'equirectangular');
  assert.equal(info.stereo, 'top-bottom');
  assert.equal(info.yaw, 30);
  assert.equal(info.source, 'Test');
  const offset = firstChunkOffset(out);
  assert.deepEqual([...out.subarray(offset, offset + payload.length)], [...payload]);
});

test('moov after mdat: offsets stay, payload untouched', () => {
  const { file, payload } = makeMp4(true);
  const out = injectSphericalMetadata(file);
  assert.equal(readSphericalMetadata(out).stereo, 'mono');
  const offset = firstChunkOffset(out);
  assert.equal(offset, firstChunkOffset(file));
  assert.deepEqual([...out.subarray(offset, offset + payload.length)], [...payload]);
});

test('re-injecting replaces the old metadata instead of stacking it', () => {
  const { file } = makeMp4();
  const once = injectSphericalMetadata(file, { stereo: 'mono' });
  const twice = injectSphericalMetadata(once, { stereo: 'left-right' });
  assert.equal(twice.length, once.length);
  assert.equal(readSphericalMetadata(twice).stereo, 'left-right');
});

test('rejects files without a video track', () => {
  assert.throws(() => injectSphericalMetadata(box('ftyp', text('isom'))), /moov/);
});
