/**
 * OpenEXR decoder: scan-line and tiled (level 0) images, single- and
 * multi-part files, any number of channels/layers, HALF/FLOAT/UINT samples,
 * compression NONE, RLE, ZIPS, ZIP and PXR24.
 *
 * The result holds one float plane per channel over the display window
 * (Nuke's "format"); data outside it is cropped, display pixels without data
 * are 0. Rows run top to bottom as in the file.
 */
import { halfToFloat } from './half.ts';
import {
  BYTES_PER_SAMPLE,
  ByteReader,
  ExrError,
  ExrUnsupportedError,
  LINES_PER_BLOCK,
  boxHeight,
  boxWidth,
  chunkCountOf,
  isPartDeep,
  isPartTiled,
  readExrInfo,
  sampleCount,
  type ExrBox,
  type ExrCompression,
  type ExrFileInfo,
  type ExrPartHeader,
  type ExrPixelType,
} from './exrHeader.ts';
import { SUPPORTED_DECODE, decompressBlock, type BlockRun } from './exrCompression.ts';

export type ExrImage = {
  /** Display window size. */
  width: number;
  height: number;
  displayWindow: ExrBox;
  dataWindow: ExrBox;
  pixelAspectRatio: number;
  compression: ExrCompression;
  /** Channel names in file order (sorted, as EXR requires). */
  channelNames: string[];
  /** Pixel type per channel as stored in the file. */
  channelTypes: Record<string, ExrPixelType>;
  /** One plane per channel, width × height, row 0 = top. */
  planes: Record<string, Float32Array>;
  part: ExrPartHeader;
  partIndex: number;
  /** All parts of the file (multi-part EXRs), for choosing another one. */
  parts: { name?: string; type?: string; channels: string[] }[];
  tiled: boolean;
};

export type ExrDecodeOptions = {
  /** Part index or part name (multi-part files); default: first image part. */
  part?: number | string;
  /** Only decode these channels (default: all). */
  channels?: string[];
};

function pickPart(info: ExrFileInfo, choice: number | string | undefined): number {
  if (typeof choice === 'number') {
    if (choice < 0 || choice >= info.parts.length) throw new ExrError(`EXR-Teil ${choice} gibt es nicht (${info.parts.length} Teile).`);
    return choice;
  }
  if (typeof choice === 'string') {
    const index = info.parts.findIndex((part) => part.name === choice);
    if (index < 0) throw new ExrError(`EXR-Teil „${choice}“ nicht gefunden.`);
    return index;
  }
  const image = info.parts.findIndex((part) => !isPartDeep(info, part));
  if (image < 0) throw new ExrUnsupportedError('Deep-EXR-Dateien werden nicht unterstützt.');
  return image;
}

/** Byte offset of every chunk of every part (reconstructs a damaged table by scanning). */
export function readOffsetTables(bytes: Uint8Array, info: ExrFileInfo): number[][] {
  const r = new ByteReader(bytes, info.headerEnd);
  const tables = info.parts.map((part) => {
    const n = chunkCountOf(info, part);
    const table: number[] = [];
    for (let i = 0; i < n; i += 1) table.push(r.u64());
    return table;
  });
  const valid = (offset: number) => offset >= r.pos && offset < bytes.length;
  if (tables.every((table) => table.every(valid))) return tables;
  if (info.multipart) throw new ExrError('EXR-Offset-Tabelle ist beschädigt.');
  // Single part: walk the chunks in file order.
  const part = info.parts[0];
  const tiled = isPartTiled(info, part);
  const walk = new ByteReader(bytes, r.pos);
  const table: number[] = [];
  const n = tables[0].length;
  for (let i = 0; i < n && walk.pos < bytes.length; i += 1) {
    table.push(walk.pos);
    walk.pos += tiled ? 16 : 4;
    const size = walk.i32();
    walk.pos += size;
  }
  return [table];
}

type Target = {
  part: ExrPartHeader;
  width: number;
  height: number;
  planes: (Float32Array | null)[];
};

function layoutFor(part: ExrPartHeader, x0: number, x1: number, y0: number, y1: number): BlockRun[] {
  const layout: BlockRun[] = [];
  for (let y = y0; y <= y1; y += 1)
    for (const ch of part.channels) {
      if (y % ch.ySampling !== 0) continue;
      const count = sampleCount(ch.xSampling, x0, x1);
      if (count > 0) layout.push({ type: ch.type, count });
    }
  return layout;
}

/** Writes the samples of one decoded block into the display-window planes. */
function scatter(target: Target, raw: Uint8Array, x0: number, x1: number, y0: number, y1: number) {
  const { part, width, height, planes } = target;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dx = part.displayWindow.xMin;
  const dy = part.displayWindow.yMin;
  let o = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let c = 0; c < part.channels.length; c += 1) {
      const ch = part.channels[c];
      if (y % ch.ySampling !== 0) continue;
      const bytes = BYTES_PER_SAMPLE[ch.type];
      const first = Math.ceil(x0 / ch.xSampling) * ch.xSampling;
      const count = sampleCount(ch.xSampling, x0, x1);
      const plane = planes[c];
      if (!plane) {
        o += count * bytes;
        continue;
      }
      for (let k = 0; k < count; k += 1, o += bytes) {
        const value = ch.type === 'half' ? halfToFloat(view.getUint16(o, true)) : ch.type === 'float' ? view.getFloat32(o, true) : view.getUint32(o, true);
        const sx = first + k * ch.xSampling;
        // Subsampled channels cover xSampling × ySampling pixels (nearest).
        for (let yy = y; yy < y + ch.ySampling; yy += 1) {
          const py = yy - dy;
          if (py < 0 || py >= height) continue;
          for (let xx = sx; xx < sx + ch.xSampling; xx += 1) {
            const px = xx - dx;
            if (px < 0 || px >= width) continue;
            plane[py * width + px] = value;
          }
        }
      }
    }
  }
}

function decodeScanlines(bytes: Uint8Array, offsets: number[], target: Target, multipart: boolean, partIndex: number) {
  const { part } = target;
  const dw = part.dataWindow;
  const lines = LINES_PER_BLOCK[part.compression];
  for (const offset of offsets) {
    const r = new ByteReader(bytes, offset);
    if (multipart && r.i32() !== partIndex) throw new ExrError('EXR-Chunk gehört zu einem anderen Teil.');
    const y0 = r.i32();
    const size = r.i32();
    if (size < 0) throw new ExrError('EXR-Chunk beschädigt.');
    r.need(size);
    const y1 = Math.min(dw.yMax, y0 + lines - 1);
    if (y0 < dw.yMin || y0 > dw.yMax) throw new ExrError('EXR-Chunk liegt außerhalb des Datenfensters.');
    const layout = layoutFor(part, dw.xMin, dw.xMax, y0, y1);
    const raw = decompressBlock(part.compression, bytes.subarray(r.pos, r.pos + size), layout);
    scatter(target, raw, dw.xMin, dw.xMax, y0, y1);
  }
}

function decodeTiles(bytes: Uint8Array, offsets: number[], target: Target, multipart: boolean, partIndex: number) {
  const { part } = target;
  const dw = part.dataWindow;
  const tiles = part.tiles;
  if (!tiles) throw new ExrError('Gekachelte EXR-Datei ohne tiles-Attribut.');
  if (part.channels.some((ch) => ch.xSampling !== 1 || ch.ySampling !== 1)) throw new ExrError('Gekachelte EXR-Dateien dürfen keine Unterabtastung haben.');
  for (const offset of offsets) {
    const r = new ByteReader(bytes, offset);
    if (multipart && r.i32() !== partIndex) throw new ExrError('EXR-Chunk gehört zu einem anderen Teil.');
    const tx = r.i32();
    const ty = r.i32();
    const lx = r.i32();
    const ly = r.i32();
    const size = r.i32();
    if (lx !== 0 || ly !== 0) continue; // only the full-resolution level
    if (size < 0) throw new ExrError('EXR-Kachel beschädigt.');
    r.need(size);
    const x0 = dw.xMin + tx * tiles.xSize;
    const y0 = dw.yMin + ty * tiles.ySize;
    const x1 = Math.min(dw.xMax, x0 + tiles.xSize - 1);
    const y1 = Math.min(dw.yMax, y0 + tiles.ySize - 1);
    if (x0 > dw.xMax || y0 > dw.yMax) throw new ExrError('EXR-Kachel liegt außerhalb des Datenfensters.');
    const layout = layoutFor(part, x0, x1, y0, y1);
    const raw = decompressBlock(part.compression, bytes.subarray(r.pos, r.pos + size), layout);
    scatter(target, raw, x0, x1, y0, y1);
  }
}

export const canDecodeNatively = (compression: string) => SUPPORTED_DECODE.has(compression);

export { pickPart };

/** Checks the windows of a part and returns its display size. */
export function partSize(part: ExrPartHeader) {
  const width = boxWidth(part.displayWindow);
  const height = boxHeight(part.displayWindow);
  if (width <= 0 || height <= 0 || boxWidth(part.dataWindow) <= 0 || boxHeight(part.dataWindow) <= 0) throw new ExrError('EXR-Bildfenster ist leer.');
  if (width * height > 16384 * 16384) throw new ExrError(`EXR ist zu groß (${width}×${height}).`);
  return { width, height };
}

/** Decodes the wanted channels (all when null) of one part with the built-in codecs. */
export function decodePartNative(bytes: Uint8Array, info: ExrFileInfo, partIndex: number, offsets: number[], wanted: Set<string> | null): Record<string, Float32Array> {
  const part = info.parts[partIndex];
  if (isPartDeep(info, part)) throw new ExrUnsupportedError('Deep-EXR-Dateien werden nicht unterstützt.');
  if (!canDecodeNatively(part.compression))
    throw new ExrUnsupportedError(`EXR-Kompression ${part.compression.toUpperCase()} wird vom eingebauten Decoder nicht gelesen.`);
  const { width, height } = partSize(part);
  const planes = part.channels.map((ch) => (!wanted || wanted.has(ch.name) ? new Float32Array(width * height) : null));
  const out: Record<string, Float32Array> = {};
  if (planes.every((plane) => !plane)) return out;
  const target: Target = { part, width, height, planes };
  if (isPartTiled(info, part)) decodeTiles(bytes, offsets, target, info.multipart, partIndex);
  else decodeScanlines(bytes, offsets, target, info.multipart, partIndex);
  part.channels.forEach((ch, index) => {
    const plane = planes[index];
    if (plane) out[ch.name] = plane;
  });
  return out;
}

/** Decodes one part (default: the first image part) with the built-in codecs. */
export function decodeExr(input: Uint8Array | ArrayBuffer, options: ExrDecodeOptions = {}): ExrImage {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const info = readExrInfo(bytes);
  const partIndex = pickPart(info, options.part);
  const part = info.parts[partIndex];
  const { width, height } = partSize(part);
  const wanted = options.channels ? new Set(options.channels) : null;
  const out = decodePartNative(bytes, info, partIndex, readOffsetTables(bytes, info)[partIndex], wanted);
  const tiled = isPartTiled(info, part);
  const types: Record<string, ExrPixelType> = {};
  part.channels.forEach((ch) => {
    types[ch.name] = ch.type;
  });
  return {
    width,
    height,
    displayWindow: part.displayWindow,
    dataWindow: part.dataWindow,
    pixelAspectRatio: part.pixelAspectRatio,
    compression: part.compression,
    channelNames: part.channels.map((ch) => ch.name),
    channelTypes: types,
    planes: out,
    part,
    partIndex,
    parts: info.parts.map((p) => ({ name: p.name, type: p.type, channels: p.channels.map((ch) => ch.name) })),
    tiled,
  };
}
