/**
 * OpenEXR writer: single-part scan-line files with any channels (layers as
 * "layer.R" …), HALF or FLOAT samples and NONE / RLE / ZIPS / ZIP / PXR24
 * compression. Planes are row-major, row 0 = top (EXR's y-down).
 */
import { floatToHalf } from './half.ts';
import { COMPRESSIONS, EXR_MAGIC, LINES_PER_BLOCK, type ExrBox } from './exrHeader.ts';
import { compressBlock, type BlockRun, type ExrCodecId } from './exrCompression.ts';

export type ExrWriteType = 'half' | 'float';
export type ExrWriteCompression = ExrCodecId;
export const WRITE_COMPRESSIONS: ExrWriteCompression[] = ['none', 'rle', 'zips', 'zip', 'pxr24'];

export type ExrWriteChannel = { name: string; data: Float32Array; type?: ExrWriteType };

export type ExrWriteOptions = {
  width: number;
  height: number;
  channels: ExrWriteChannel[];
  /** Default pixel type for channels without their own (default half, like Nuke's Write). */
  type?: ExrWriteType;
  /** Default zip (16 scan lines). */
  compression?: ExrWriteCompression;
  pixelAspectRatio?: number;
  /** Extra string attributes (e.g. software, comments, owner). */
  attributes?: Record<string, string>;
  /** Optional data window offset (default: data = display window at 0,0). */
  origin?: { x: number; y: number };
  /** Display window (format) when it differs from the data window (overscan / crop). */
  displayWindow?: ExrBox;
};

class ByteWriter {
  private buf = new Uint8Array(1 << 16);
  private view = new DataView(this.buf.buffer);
  length = 0;

  private grow(n: number) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }
  u8(v: number) {
    this.grow(1);
    this.buf[this.length++] = v;
  }
  i32(v: number) {
    this.grow(4);
    this.view.setInt32(this.length, v, true);
    this.length += 4;
  }
  f32(v: number) {
    this.grow(4);
    this.view.setFloat32(this.length, v, true);
    this.length += 4;
  }
  u64At(pos: number, v: number) {
    this.view.setUint32(pos, v % 0x100000000, true);
    this.view.setUint32(pos + 4, Math.floor(v / 0x100000000), true);
  }
  bytes(data: Uint8Array) {
    this.grow(data.length);
    this.buf.set(data, this.length);
    this.length += data.length;
  }
  cstr(text: string) {
    this.bytes(new TextEncoder().encode(text));
    this.u8(0);
  }
  reserve(n: number) {
    this.grow(n);
    const at = this.length;
    this.length += n;
    return at;
  }
  result() {
    return this.buf.slice(0, this.length);
  }
}

const attr = (w: ByteWriter, name: string, type: string, body: (inner: ByteWriter) => void) => {
  const inner = new ByteWriter();
  body(inner);
  const data = inner.result();
  w.cstr(name);
  w.cstr(type);
  w.i32(data.length);
  w.bytes(data);
};

const box = (inner: ByteWriter, b: ExrBox) => {
  inner.i32(b.xMin);
  inner.i32(b.yMin);
  inner.i32(b.xMax);
  inner.i32(b.yMax);
};

/** EXR sorts channels by name (byte order). */
const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export function encodeExr(options: ExrWriteOptions): Uint8Array {
  const width = Math.round(options.width);
  const height = Math.round(options.height);
  if (!(width > 0 && height > 0)) throw new Error('EXR: Breite und Höhe müssen positiv sein.');
  if (!options.channels.length) throw new Error('EXR: mindestens ein Kanal nötig.');
  const compression = options.compression ?? 'zip';
  const defaultType = options.type ?? 'half';
  const channels = [...options.channels].sort(byName).map((ch) => ({ ...ch, type: ch.type ?? defaultType }));
  const names = new Set<string>();
  for (const ch of channels) {
    if (!ch.name || ch.name.length > 255) throw new Error(`EXR: ungültiger Kanalname „${ch.name}“.`);
    if (names.has(ch.name)) throw new Error(`EXR: Kanal „${ch.name}“ doppelt.`);
    names.add(ch.name);
    if (ch.data.length < width * height) throw new Error(`EXR: Kanal „${ch.name}“ hat zu wenige Werte.`);
  }
  const ox = Math.round(options.origin?.x ?? 0);
  const oy = Math.round(options.origin?.y ?? 0);
  const window: ExrBox = { xMin: ox, yMin: oy, xMax: ox + width - 1, yMax: oy + height - 1 };
  const longNames = channels.some((ch) => ch.name.length > 31) || Object.keys(options.attributes ?? {}).some((key) => key.length > 31);

  const w = new ByteWriter();
  w.i32(EXR_MAGIC);
  w.i32(2 | (longNames ? 0x400 : 0));
  attr(w, 'channels', 'chlist', (inner) => {
    for (const ch of channels) {
      inner.cstr(ch.name);
      inner.i32(ch.type === 'half' ? 1 : 2);
      inner.u8(0);
      inner.u8(0);
      inner.u8(0);
      inner.u8(0);
      inner.i32(1);
      inner.i32(1);
    }
    inner.u8(0);
  });
  attr(w, 'compression', 'compression', (inner) => inner.u8(COMPRESSIONS.indexOf(compression)));
  attr(w, 'dataWindow', 'box2i', (inner) => box(inner, window));
  attr(w, 'displayWindow', 'box2i', (inner) => box(inner, options.displayWindow ?? window));
  attr(w, 'lineOrder', 'lineOrder', (inner) => inner.u8(0));
  attr(w, 'pixelAspectRatio', 'float', (inner) => inner.f32(options.pixelAspectRatio ?? 1));
  attr(w, 'screenWindowCenter', 'v2f', (inner) => {
    inner.f32(0);
    inner.f32(0);
  });
  attr(w, 'screenWindowWidth', 'float', (inner) => inner.f32(1));
  for (const [key, value] of Object.entries(options.attributes ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!key || ['channels', 'compression', 'dataWindow', 'displayWindow', 'lineOrder', 'pixelAspectRatio', 'screenWindowCenter', 'screenWindowWidth'].includes(key)) continue;
    attr(w, key, 'string', (inner) => inner.bytes(new TextEncoder().encode(value)));
  }
  w.u8(0);

  const lines = LINES_PER_BLOCK[compression];
  const chunkCount = Math.ceil(height / lines);
  const table = w.reserve(chunkCount * 8);
  const lineBytes = channels.reduce((sum, ch) => sum + width * (ch.type === 'half' ? 2 : 4), 0);
  for (let chunk = 0; chunk < chunkCount; chunk += 1) {
    const y0 = chunk * lines;
    const y1 = Math.min(height - 1, y0 + lines - 1);
    const raw = new Uint8Array(lineBytes * (y1 - y0 + 1));
    const view = new DataView(raw.buffer);
    const layout: BlockRun[] = [];
    let o = 0;
    for (let y = y0; y <= y1; y += 1) {
      for (const ch of channels) {
        layout.push({ type: ch.type, count: width });
        const row = y * width;
        if (ch.type === 'half') {
          for (let x = 0; x < width; x += 1, o += 2) view.setUint16(o, floatToHalf(ch.data[row + x]), true);
        } else {
          for (let x = 0; x < width; x += 1, o += 4) view.setFloat32(o, ch.data[row + x], true);
        }
      }
    }
    const packed = compressBlock(compression, raw, layout);
    w.u64At(table + chunk * 8, w.length);
    w.i32(oy + y0);
    w.i32(packed.length);
    w.bytes(packed);
  }
  return w.result();
}
