/**
 * OpenEXR file structure: magic number, version flags and the attribute
 * headers of single-part and multi-part files (OpenEXR 2 layout).
 *
 * Reference: "The OpenEXR File Layout" (openexr.com). All values are little
 * endian. Coordinates follow EXR: y grows downwards, windows are inclusive.
 */

export const EXR_MAGIC = 20000630;

export type ExrPixelType = 'uint' | 'half' | 'float';
export const PIXEL_TYPES: ExrPixelType[] = ['uint', 'half', 'float'];
export const BYTES_PER_SAMPLE: Record<ExrPixelType, number> = { uint: 4, half: 2, float: 4 };

export type ExrCompression = 'none' | 'rle' | 'zips' | 'zip' | 'piz' | 'pxr24' | 'b44' | 'b44a' | 'dwaa' | 'dwab' | 'htj2k256' | 'htj2k32';
export const COMPRESSIONS: ExrCompression[] = ['none', 'rle', 'zips', 'zip', 'piz', 'pxr24', 'b44', 'b44a', 'dwaa', 'dwab', 'htj2k256', 'htj2k32'];
/** Scan lines per chunk for each compression. */
export const LINES_PER_BLOCK: Record<ExrCompression, number> = { none: 1, rle: 1, zips: 1, zip: 16, piz: 32, pxr24: 16, b44: 32, b44a: 32, dwaa: 32, dwab: 256, htj2k256: 256, htj2k32: 32 };
export const COMPRESSION_LABEL: Record<ExrCompression, string> = {
  none: 'None',
  rle: 'RLE',
  zips: 'ZIP (1 scanline)',
  zip: 'ZIP (16 scanlines)',
  piz: 'PIZ',
  pxr24: 'PXR24',
  b44: 'B44',
  b44a: 'B44A',
  dwaa: 'DWAA',
  dwab: 'DWAB',
  htj2k256: 'HTJ2K (256)',
  htj2k32: 'HTJ2K (32)',
};

export type ExrBox = { xMin: number; yMin: number; xMax: number; yMax: number };
export type ExrChannelInfo = { name: string; type: ExrPixelType; pLinear: boolean; xSampling: number; ySampling: number };
export type ExrLineOrder = 'increasing' | 'decreasing' | 'random';
export type ExrTileDesc = { xSize: number; ySize: number; levelMode: 'one' | 'mipmap' | 'ripmap'; roundingMode: 'down' | 'up' };

export type ExrPartHeader = {
  channels: ExrChannelInfo[];
  compression: ExrCompression;
  dataWindow: ExrBox;
  displayWindow: ExrBox;
  lineOrder: ExrLineOrder;
  pixelAspectRatio: number;
  /** Part name / type (multi-part files). */
  name?: string;
  type?: string;
  tiles?: ExrTileDesc;
  chunkCount?: number;
  /** Every attribute as parsed (strings, numbers, boxes, vectors); unknown types keep their size only. */
  attributes: Record<string, unknown>;
};

export type ExrFileInfo = {
  version: number;
  tiled: boolean;
  longNames: boolean;
  deep: boolean;
  multipart: boolean;
  parts: ExrPartHeader[];
  /** Byte offset right after the header(s): start of the offset tables. */
  headerEnd: number;
};

export class ExrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExrError';
  }
}

export class ExrUnsupportedError extends ExrError {
  constructor(message: string) {
    super(message);
    this.name = 'ExrUnsupportedError';
  }
}

export const boxWidth = (box: ExrBox) => box.xMax - box.xMin + 1;
export const boxHeight = (box: ExrBox) => box.yMax - box.yMin + 1;

/** Number of samples of a subsampled channel inside [a, b] (EXR: samples sit where coord % sampling === 0). */
export const sampleCount = (sampling: number, a: number, b: number) => Math.floor(b / sampling) - Math.floor((a - 1) / sampling);

/** Bounds-checked little-endian reader. */
export class ByteReader {
  readonly view: DataView;
  readonly bytes: Uint8Array;
  pos: number;

  constructor(bytes: Uint8Array, pos = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = pos;
  }

  need(n: number) {
    if (this.pos + n > this.bytes.length) throw new ExrError('EXR-Datei ist abgeschnitten (unerwartetes Dateiende).');
  }
  u8() {
    this.need(1);
    return this.bytes[this.pos++];
  }
  i32() {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }
  u32() {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f32() {
    this.need(4);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f64() {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }
  /** uint64 as a JS number (EXR offsets stay far below 2^53). */
  u64() {
    const lo = this.u32();
    const hi = this.u32();
    return hi * 0x100000000 + lo;
  }
  /** Null-terminated string. */
  cstr(maxLength = 256) {
    let end = this.pos;
    while (end < this.bytes.length && this.bytes[end] !== 0) {
      end += 1;
      if (end - this.pos > maxLength) throw new ExrError('EXR-Header beschädigt (Name zu lang).');
    }
    if (end >= this.bytes.length) throw new ExrError('EXR-Datei ist abgeschnitten (Header ohne Ende).');
    const text = latin1(this.bytes.subarray(this.pos, end));
    this.pos = end + 1;
    return text;
  }
}

const latin1 = (bytes: Uint8Array) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
};

const utf8 = (bytes: Uint8Array) => {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return latin1(bytes);
  }
};

const readBox = (r: ByteReader): ExrBox => ({ xMin: r.i32(), yMin: r.i32(), xMax: r.i32(), yMax: r.i32() });

function readChannels(r: ByteReader, end: number): ExrChannelInfo[] {
  const channels: ExrChannelInfo[] = [];
  while (r.pos < end) {
    const name = r.cstr(1024);
    if (!name) break;
    const typeCode = r.i32();
    const pLinear = r.u8() !== 0;
    r.pos += 3;
    const xSampling = r.i32();
    const ySampling = r.i32();
    const type = PIXEL_TYPES[typeCode];
    if (!type) throw new ExrError(`Unbekannter EXR-Pixeltyp ${typeCode} in Kanal ${name}.`);
    channels.push({ name, type, pLinear, xSampling: Math.max(1, xSampling), ySampling: Math.max(1, ySampling) });
  }
  return channels;
}

function readAttribute(r: ByteReader, type: string, size: number): unknown {
  const end = r.pos + size;
  r.need(size);
  let value: unknown;
  switch (type) {
    case 'box2i':
      value = readBox(r);
      break;
    case 'box2f':
      value = { xMin: r.f32(), yMin: r.f32(), xMax: r.f32(), yMax: r.f32() };
      break;
    case 'chlist':
      value = readChannels(r, end);
      break;
    case 'compression': {
      const code = r.u8();
      value = COMPRESSIONS[code] ?? `unknown-${code}`;
      break;
    }
    case 'lineOrder': {
      const code = r.u8();
      value = code === 1 ? 'decreasing' : code === 2 ? 'random' : 'increasing';
      break;
    }
    case 'float':
      value = r.f32();
      break;
    case 'double':
      value = r.f64();
      break;
    case 'int':
      value = r.i32();
      break;
    case 'v2i':
      value = [r.i32(), r.i32()];
      break;
    case 'v2f':
      value = [r.f32(), r.f32()];
      break;
    case 'v3i':
      value = [r.i32(), r.i32(), r.i32()];
      break;
    case 'v3f':
      value = [r.f32(), r.f32(), r.f32()];
      break;
    case 'chromaticities':
      value = { red: [r.f32(), r.f32()], green: [r.f32(), r.f32()], blue: [r.f32(), r.f32()], white: [r.f32(), r.f32()] };
      break;
    case 'm33f':
    case 'm44f': {
      const n = type === 'm33f' ? 9 : 16;
      value = Array.from({ length: n }, () => r.f32());
      break;
    }
    case 'rational':
      value = [r.i32(), r.u32()];
      break;
    case 'timecode':
      value = { timeAndFlags: r.u32(), userData: r.u32() };
      break;
    case 'keycode':
      value = Array.from({ length: 7 }, () => r.i32());
      break;
    case 'tiledesc': {
      const xSize = r.u32();
      const ySize = r.u32();
      const mode = r.u8();
      value = { xSize, ySize, levelMode: (['one', 'mipmap', 'ripmap'] as const)[mode & 0x0f] ?? 'one', roundingMode: mode >> 4 ? 'up' : 'down' } satisfies ExrTileDesc;
      break;
    }
    case 'string':
      value = utf8(r.bytes.subarray(r.pos, end));
      break;
    case 'stringvector': {
      const list: string[] = [];
      while (r.pos + 4 <= end) {
        const len = r.i32();
        list.push(utf8(r.bytes.subarray(r.pos, r.pos + len)));
        r.pos += len;
      }
      value = list;
      break;
    }
    default:
      value = { type, size };
  }
  r.pos = end;
  return value;
}

function readPartHeader(r: ByteReader): ExrPartHeader | null {
  const attributes: Record<string, unknown> = {};
  let count = 0;
  for (;;) {
    const name = r.cstr();
    if (!name) break;
    const type = r.cstr();
    const size = r.i32();
    if (size < 0) throw new ExrError(`EXR-Header beschädigt (Attribut ${name}).`);
    attributes[name] = readAttribute(r, type, size);
    count += 1;
  }
  if (count === 0) return null;
  const channels = attributes.channels as ExrChannelInfo[] | undefined;
  const dataWindow = attributes.dataWindow as ExrBox | undefined;
  if (!channels || !dataWindow) throw new ExrError('EXR-Header ohne Pflichtattribute (channels/dataWindow).');
  const compression = attributes.compression as ExrCompression | undefined;
  if (compression && !COMPRESSIONS.includes(compression)) throw new ExrUnsupportedError(`Unbekannte EXR-Kompression (${String(compression)}).`);
  return {
    channels,
    compression: compression ?? 'none',
    dataWindow,
    displayWindow: (attributes.displayWindow as ExrBox | undefined) ?? dataWindow,
    lineOrder: (attributes.lineOrder as ExrLineOrder | undefined) ?? 'increasing',
    pixelAspectRatio: typeof attributes.pixelAspectRatio === 'number' && attributes.pixelAspectRatio > 0 ? attributes.pixelAspectRatio : 1,
    name: typeof attributes.name === 'string' ? attributes.name : undefined,
    type: typeof attributes.type === 'string' ? attributes.type : undefined,
    tiles: attributes.tiles as ExrTileDesc | undefined,
    chunkCount: typeof attributes.chunkCount === 'number' ? attributes.chunkCount : undefined,
    attributes,
  };
}

export const isExrBytes = (bytes: Uint8Array) =>
  bytes.length >= 8 && new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true) === EXR_MAGIC;

/** Parses magic, version and all part headers (no pixel data). */
export function readExrInfo(bytes: Uint8Array): ExrFileInfo {
  const r = new ByteReader(bytes);
  if (bytes.length < 8 || r.i32() !== EXR_MAGIC) throw new ExrError('Keine OpenEXR-Datei (Magic Number fehlt).');
  const versionField = r.u32();
  const version = versionField & 0xff;
  if (version !== 2) throw new ExrUnsupportedError(`EXR-Version ${version} wird nicht unterstützt.`);
  const tiled = Boolean(versionField & 0x200);
  const longNames = Boolean(versionField & 0x400);
  const deep = Boolean(versionField & 0x800);
  const multipart = Boolean(versionField & 0x1000);
  const parts: ExrPartHeader[] = [];
  if (multipart) {
    for (;;) {
      const part = readPartHeader(r);
      if (!part) break;
      parts.push(part);
    }
  } else {
    const part = readPartHeader(r);
    if (!part) throw new ExrError('EXR-Header ist leer.');
    parts.push(part);
  }
  if (!parts.length) throw new ExrError('EXR-Datei enthält keine Bildteile.');
  return { version, tiled, longNames, deep, multipart, parts, headerEnd: r.pos };
}

export const isPartTiled = (info: ExrFileInfo, part: ExrPartHeader) =>
  part.type ? part.type === 'tiledimage' || part.type === 'deeptile' : info.tiled;
export const isPartDeep = (info: ExrFileInfo, part: ExrPartHeader) =>
  part.type ? part.type.startsWith('deep') : info.deep;

/** Tiles per axis of level 0. */
export const tileCounts = (part: ExrPartHeader) => {
  const t = part.tiles!;
  return { x: Math.ceil(boxWidth(part.dataWindow) / t.xSize), y: Math.ceil(boxHeight(part.dataWindow) / t.ySize) };
};

const levelSize = (size: number, level: number, up: boolean) => Math.max(1, up ? Math.ceil(size / 2 ** level) : Math.floor(size / 2 ** level));

/** Chunks in a part (offset table length). */
export function chunkCountOf(info: ExrFileInfo, part: ExrPartHeader): number {
  if (part.chunkCount !== undefined) return part.chunkCount;
  if (!isPartTiled(info, part)) return Math.ceil(boxHeight(part.dataWindow) / LINES_PER_BLOCK[part.compression]);
  const t = part.tiles!;
  const w = boxWidth(part.dataWindow);
  const h = boxHeight(part.dataWindow);
  const up = t.roundingMode === 'up';
  const levels = (size: number) => (up ? Math.ceil(Math.log2(size)) : Math.floor(Math.log2(size))) + 1;
  let total = 0;
  if (t.levelMode === 'one') return Math.ceil(w / t.xSize) * Math.ceil(h / t.ySize);
  if (t.levelMode === 'mipmap') {
    const n = levels(Math.max(w, h));
    for (let l = 0; l < n; l += 1) total += Math.ceil(levelSize(w, l, up) / t.xSize) * Math.ceil(levelSize(h, l, up) / t.ySize);
    return total;
  }
  const nx = levels(w);
  const ny = levels(h);
  for (let ly = 0; ly < ny; ly += 1)
    for (let lx = 0; lx < nx; lx += 1) total += Math.ceil(levelSize(w, lx, up) / t.xSize) * Math.ceil(levelSize(h, ly, up) / t.ySize);
  return total;
}
