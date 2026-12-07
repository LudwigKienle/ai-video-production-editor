/**
 * Opens any EXR the app can handle and decodes channels on demand.
 *
 * - Built-in decoder: NONE, RLE, ZIPS, ZIP, PXR24 — scan-line and tiled,
 *   single- and multi-part, every channel.
 * - PIZ, DWAA, DWAB (scan-line): three.js' EXRLoader. It only knows R G B A / Y,
 *   so each part is re-wrapped as a single-part file with the same compressed
 *   chunks. PIZ does not depend on channel names, so any three channels of one
 *   pixel type are renamed to R G B per pass — every layer is readable. DWA
 *   classifies channels by name, so DWA files give their R G B A / Y only.
 * - Multi-part files (Blender 5 writes one part per pass) are merged into one
 *   channel list like Nuke's Read node, as long as the parts share the format.
 */
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { FloatType } from 'three';
import { decodePartNative, partSize, pickPart, readOffsetTables, canDecodeNatively, type ExrDecodeOptions, type ExrImage } from './exrDecode.ts';
import {
  ByteReader,
  COMPRESSIONS,
  EXR_MAGIC,
  ExrError,
  ExrUnsupportedError,
  isPartDeep,
  isPartTiled,
  readExrInfo,
  type ExrBox,
  type ExrChannelInfo,
  type ExrCompression,
  type ExrFileInfo,
  type ExrPartHeader,
  type ExrPixelType,
} from './exrHeader.ts';
import { exrLayers, type ExrLayer } from './exrImage.ts';

export type ExrDecoderKind = 'native' | 'three';

export type ExrFile = {
  info: ExrFileInfo;
  width: number;
  height: number;
  displayWindow: ExrBox;
  dataWindow: ExrBox;
  pixelAspectRatio: number;
  /** Compression of the first used part (parts may differ). */
  compression: ExrCompression;
  /** Merged channel names of all used parts. */
  channelNames: string[];
  channelTypes: Record<string, ExrPixelType>;
  layers: ExrLayer[];
  /** Parts merged into this view. */
  partIndices: number[];
  decoder: ExrDecoderKind;
  /** Channels that cannot be decoded (e.g. DWA layers, UINT ids via three.js), with the reason. */
  unavailable: Record<string, string>;
  /** Decodes (and caches) channels; returns planes over the display window. */
  channels(names?: string[]): Record<string, Float32Array>;
};

export type ExrReadResult = ExrImage & { decoder: ExrDecoderKind; unavailable: Record<string, string> };

const THREE_CODECS = new Set(['piz', 'dwaa', 'dwab']);

const sameBox = (a: ExrBox, b: ExrBox) => a.xMin === b.xMin && a.yMin === b.yMin && a.xMax === b.xMax && a.yMax === b.yMax;

function unsupportedReason(part: ExrPartHeader): string | null {
  if (canDecodeNatively(part.compression) || THREE_CODECS.has(part.compression)) return null;
  if (part.compression === 'b44' || part.compression === 'b44a') return 'B44/B44A-komprimierte EXRs werden nicht unterstützt. Bitte als ZIP, PIZ oder DWAA speichern.';
  if (part.compression.startsWith('htj2k')) return 'HTJ2K-komprimierte EXRs (OpenEXR 3.4) werden noch nicht unterstützt. Bitte als ZIP, PIZ oder DWAA speichern.';
  return `EXR-Kompression ${part.compression.toUpperCase()} wird nicht unterstützt.`;
}

// ---------------------------------------------------------------- three.js fallback

class Out {
  bytes: number[] = [];
  u8(v: number) {
    this.bytes.push(v & 0xff);
  }
  i32(v: number) {
    for (let k = 0; k < 4; k += 1) this.bytes.push((v >>> (8 * k)) & 0xff);
  }
  f32(v: number) {
    new Uint8Array(Float32Array.of(v).buffer).forEach((b) => this.bytes.push(b));
  }
  str(s: string) {
    for (const c of new TextEncoder().encode(s)) this.bytes.push(c);
    this.bytes.push(0);
  }
  attr(name: string, type: string, fill: (o: Out) => void) {
    const inner = new Out();
    fill(inner);
    this.str(name);
    this.str(type);
    this.i32(inner.bytes.length);
    for (const b of inner.bytes) this.bytes.push(b);
  }
}

type Chunk = { y: number; data: Uint8Array };
type Role = 'R' | 'G' | 'B' | 'A' | 'Y';

function readChunks(bytes: Uint8Array, info: ExrFileInfo, partIndex: number, offsets: number[]): Chunk[] {
  return offsets.map((offset) => {
    const r = new ByteReader(bytes, offset);
    if (info.multipart && r.i32() !== partIndex) throw new ExrError('EXR-Chunk gehört zu einem anderen Teil.');
    const y = r.i32();
    const size = r.i32();
    r.need(size);
    return { y, data: bytes.subarray(r.pos, r.pos + size) };
  });
}

/** A single-part scan-line EXR around the original chunks, with renamed channels. */
function synthesize(part: ExrPartHeader, chunks: Chunk[], names: string[]): ArrayBuffer {
  const o = new Out();
  o.i32(EXR_MAGIC);
  o.i32(2);
  o.attr('channels', 'chlist', (c) => {
    part.channels.forEach((ch: ExrChannelInfo, i) => {
      c.str(names[i]);
      c.i32(ch.type === 'uint' ? 0 : ch.type === 'half' ? 1 : 2);
      c.u8(ch.pLinear ? 1 : 0);
      c.u8(0);
      c.u8(0);
      c.u8(0);
      c.i32(ch.xSampling);
      c.i32(ch.ySampling);
    });
    c.u8(0);
  });
  const box = (b: ExrBox) => (c: Out) => [b.xMin, b.yMin, b.xMax, b.yMax].forEach((v) => c.i32(v));
  o.attr('compression', 'compression', (c) => c.u8(COMPRESSIONS.indexOf(part.compression)));
  o.attr('dataWindow', 'box2i', box(part.dataWindow));
  o.attr('displayWindow', 'box2i', box(part.displayWindow));
  o.attr('lineOrder', 'lineOrder', (c) => c.u8(0));
  o.attr('pixelAspectRatio', 'float', (c) => c.f32(part.pixelAspectRatio));
  o.attr('screenWindowCenter', 'v2f', (c) => {
    c.f32(0);
    c.f32(0);
  });
  o.attr('screenWindowWidth', 'float', (c) => c.f32(1));
  o.u8(0);
  // Chunks in increasing y; the synthetic file says INCREASING_Y.
  const ordered = [...chunks].sort((a, b) => a.y - b.y);
  const tableAt = o.bytes.length;
  const total = tableAt + ordered.length * 8 + ordered.reduce((sum, chunk) => sum + 8 + chunk.data.length, 0);
  const out = new Uint8Array(total);
  out.set(o.bytes);
  const view = new DataView(out.buffer);
  let pos = tableAt + ordered.length * 8;
  ordered.forEach((chunk, i) => {
    view.setUint32(tableAt + i * 8, pos, true);
    view.setInt32(pos, chunk.y, true);
    view.setInt32(pos + 4, chunk.data.length, true);
    out.set(chunk.data, pos + 8);
    pos += 8 + chunk.data.length;
  });
  return out.buffer;
}

type ThreeParsed = { width: number; height: number; data: Float32Array };

/** Runs three.js on a synthetic file and copies the wanted R G B A (or Y) outputs into display-window planes. */
function threePass(part: ExrPartHeader, chunks: Chunk[], roles: Map<number, Role>, target: Record<string, Float32Array>, keep: (role: Role) => string | undefined) {
  const names = part.channels.map((_, i) => roles.get(i) ?? `_c${i}`);
  const parsed = new EXRLoader().setDataType(FloatType).parse(synthesize(part, chunks, names)) as unknown as ThreeParsed;
  const { width, height } = partSize(part);
  const dw = part.dataWindow;
  const disp = part.displayWindow;
  const stride = parsed.data.length === parsed.width * parsed.height ? 1 : 4;
  const slots: [number, string][] = [];
  const roleOrder: Role[] = stride === 1 ? ['Y'] : ['R', 'G', 'B', 'A'];
  roleOrder.forEach((role, k) => {
    const name = keep(role);
    if (name) slots.push([k, name]);
  });
  for (const [, name] of slots) target[name] = new Float32Array(width * height);
  for (let ty = 0; ty < parsed.height; ty += 1) {
    const srcRow = (parsed.height - 1 - ty) * parsed.width; // three.js stores rows bottom-up
    const py = dw.yMin + ty - disp.yMin;
    if (py < 0 || py >= height) continue;
    for (let tx = 0; tx < parsed.width; tx += 1) {
      const px = dw.xMin + tx - disp.xMin;
      if (px < 0 || px >= width) continue;
      const s = (srcRow + tx) * stride;
      const o = py * width + px;
      for (const [k, name] of slots) target[name][o] = parsed.data[s + k];
    }
  }
}

function decodePartThree(bytes: Uint8Array, info: ExrFileInfo, partIndex: number, offsets: number[], wanted: string[], unavailable: Record<string, string>): Record<string, Float32Array> {
  const part = info.parts[partIndex];
  const out: Record<string, Float32Array> = {};
  if (isPartTiled(info, part)) {
    for (const name of wanted) unavailable[name] = `Gekachelte ${part.compression.toUpperCase()}-EXRs werden nicht unterstützt.`;
    return out;
  }
  const chunks = readChunks(bytes, info, partIndex, offsets);
  const index = new Map(part.channels.map((ch, i) => [ch.name, i]));
  const run = (roles: Map<number, Role>, keep: (role: Role) => string | undefined) => {
    try {
      threePass(part, chunks, roles, out, keep);
    } catch (error) {
      throw new ExrError(`EXR (${part.compression.toUpperCase()}) konnte nicht gelesen werden: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (part.compression === 'piz') {
    for (const type of ['half', 'float'] as const) {
      const list = wanted.filter((name) => part.channels[index.get(name)!]?.type === type);
      while (list.length >= 3) {
        const group = list.splice(0, 3);
        const roles = new Map<number, Role>(group.map((name, k) => [index.get(name)!, (['R', 'G', 'B'] as const)[k]]));
        run(roles, (role) => group[['R', 'G', 'B'].indexOf(role)]);
      }
      for (const name of list) run(new Map<number, Role>([[index.get(name)!, 'Y']]), (role) => (role === 'Y' ? name : undefined));
    }
    for (const name of wanted) if (part.channels[index.get(name)!]?.type === 'uint') unavailable[name] = 'UINT-Kanäle in PIZ-EXRs werden nicht unterstützt.';
    return out;
  }
  // DWAA / DWAB classify channels by name: names must stay as they are.
  const roles = new Map<number, Role>();
  part.channels.forEach((ch, i) => {
    if (['R', 'G', 'B', 'A', 'Y'].includes(ch.name)) roles.set(i, ch.name as Role);
  });
  const hasRgb = ['R', 'G', 'B'].every((name) => index.has(name));
  if (hasRgb || index.has('Y')) run(roles, (role) => (wanted.includes(role) && index.has(role) ? role : undefined));
  for (const name of wanted) if (!out[name]) unavailable[name] = hasRgb || index.has('Y') ? 'In DWA-EXRs sind nur R, G, B, A und Y lesbar.' : 'DWA-EXRs ohne R/G/B-Kanäle werden nicht unterstützt.';
  return out;
}

// ---------------------------------------------------------------- open / read

export function openExr(input: Uint8Array | ArrayBuffer, options: Pick<ExrDecodeOptions, 'part'> = {}): ExrFile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const info = readExrInfo(bytes);
  const first = pickPart(info, options.part);
  const base = info.parts[first];
  const { width, height } = partSize(base);
  const partIndices =
    options.part !== undefined || !info.multipart
      ? [first]
      : info.parts
          .map((part, i) => ({ part, i }))
          .filter(({ part }) => !isPartDeep(info, part) && sameBox(part.displayWindow, base.displayWindow))
          .map(({ i }) => i);
  const problem = unsupportedReason(base);
  if (problem && partIndices.every((i) => unsupportedReason(info.parts[i]))) throw new ExrUnsupportedError(problem);
  const offsets = readOffsetTables(bytes, info);
  // Merged names; on a clash the part name is prepended.
  const origin = new Map<string, { part: number; name: string }>();
  const channelTypes: Record<string, ExrPixelType> = {};
  const unavailable: Record<string, string> = {};
  for (const i of partIndices) {
    const part = info.parts[i];
    const reason = unsupportedReason(part);
    for (const ch of part.channels) {
      const merged = origin.has(ch.name) ? `${part.name ?? `part${i}`}.${ch.name}` : ch.name;
      origin.set(merged, { part: i, name: ch.name });
      channelTypes[merged] = ch.type;
      if (reason) unavailable[merged] = reason;
    }
  }
  const channelNames = [...origin.keys()];
  const cache: Record<string, Float32Array> = {};
  const channels = (names = channelNames) => {
    const byPart = new Map<number, string[]>();
    for (const name of names) {
      if (!origin.has(name) || cache[name] || unavailable[name]) continue;
      const { part } = origin.get(name)!;
      byPart.set(part, [...(byPart.get(part) ?? []), name]);
    }
    for (const [partIndex, merged] of byPart) {
      const part = info.parts[partIndex];
      const toMerged = new Map(merged.map((name) => [origin.get(name)!.name, name]));
      const original = [...toMerged.keys()];
      const reasons: Record<string, string> = {};
      const decoded = canDecodeNatively(part.compression)
        ? decodePartNative(bytes, info, partIndex, offsets[partIndex], new Set(original))
        : decodePartThree(bytes, info, partIndex, offsets[partIndex], original, reasons);
      for (const [name, plane] of Object.entries(decoded)) cache[toMerged.get(name) ?? name] = plane;
      for (const [name, reason] of Object.entries(reasons)) unavailable[toMerged.get(name) ?? name] = reason;
    }
    const out: Record<string, Float32Array> = {};
    for (const name of names) if (cache[name]) out[name] = cache[name];
    return out;
  };
  return {
    info,
    width,
    height,
    displayWindow: base.displayWindow,
    dataWindow: base.dataWindow,
    pixelAspectRatio: base.pixelAspectRatio,
    compression: base.compression,
    channelNames,
    channelTypes,
    layers: exrLayers(channelNames),
    partIndices,
    decoder: partIndices.some((i) => THREE_CODECS.has(info.parts[i].compression)) ? 'three' : 'native',
    unavailable,
    channels,
  };
}

/** Decodes the wanted channels (default all) of an EXR in one go. */
export function readExr(input: Uint8Array | ArrayBuffer, options: ExrDecodeOptions = {}): ExrReadResult {
  const file = openExr(input, { part: options.part });
  const planes = file.channels(options.channels ?? file.channelNames);
  const part = file.info.parts[file.partIndices[0]];
  return {
    width: file.width,
    height: file.height,
    displayWindow: file.displayWindow,
    dataWindow: file.dataWindow,
    pixelAspectRatio: file.pixelAspectRatio,
    compression: file.compression,
    channelNames: file.channelNames,
    channelTypes: file.channelTypes,
    planes,
    part,
    partIndex: file.partIndices[0],
    parts: file.info.parts.map((p) => ({ name: p.name, type: p.type, channels: p.channels.map((ch) => ch.name) })),
    tiled: isPartTiled(file.info, part),
    decoder: file.decoder,
    unavailable: file.unavailable,
  };
}

/** Short description for bins and inspectors, e.g. "1920×1080 · half · ZIP · 3 Layer". */
export function describeExr(image: Pick<ExrImage, 'width' | 'height' | 'channelTypes' | 'compression'>, layerCount: number): string {
  const types = [...new Set(Object.values(image.channelTypes))].join('/');
  return `${image.width}×${image.height} · ${types} · ${image.compression.toUpperCase()} · ${layerCount} Layer`;
}
