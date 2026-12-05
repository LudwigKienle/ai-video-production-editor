/**
 * Spherical Video V2 metadata for MP4/MOV files: writes `st3d` (stereo mode)
 * and `sv3d` (equirectangular projection) into the first video sample entry,
 * so YouTube, headset players and VLC play the file as 360°.
 *
 * Spec: github.com/google/spatial-media/blob/master/docs/spherical-video-v2-rfc.md
 *
 * The `moov` box is rebuilt; when it sits before `mdat` (fast start), every
 * chunk offset (`stco` / `co64`) moves by the size change.
 */

export type SphericalStereoMode = 'mono' | 'top-bottom' | 'left-right';

export type SphericalOptions = {
  stereo?: SphericalStereoMode;
  /** Initial view (degrees), written to `prhd`. */
  yaw?: number;
  pitch?: number;
  roll?: number;
  /** Written to `svhd`. */
  source?: string;
};

export type SphericalInfo = {
  stereo: SphericalStereoMode | null;
  projection: 'equirectangular' | 'other' | null;
  yaw: number;
  pitch: number;
  roll: number;
  source: string | null;
};

type Box = {
  type: string;
  /** Raw payload (after the header) for leaf boxes. */
  payload?: Uint8Array;
  /** Bytes before the children (FullBox fields, sample-entry fields). */
  prefix?: Uint8Array;
  children?: Box[];
};

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'sv3d', 'proj']);
const VIDEO_ENTRIES = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp08', 'vp09', 'mp4v', 'dvh1', 'dvhe', 'apch', 'apcn', 'apcs', 'apco', 'ap4h', 'ap4x']);
/** Fixed fields of a VisualSampleEntry after the 8-byte header. */
const VISUAL_ENTRY_FIELDS = 70;

const STEREO_CODES: Record<SphericalStereoMode, number> = { mono: 0, 'top-bottom': 1, 'left-right': 2 };

const ascii = (bytes: Uint8Array, offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

type RawBox = { type: string; start: number; headerSize: number; end: number };

function* readBoxes(bytes: Uint8Array, start: number, end: number): Generator<RawBox> {
  const dv = view(bytes);
  let offset = start;
  while (offset + 8 <= end) {
    let size = dv.getUint32(offset);
    const type = ascii(bytes, offset + 4);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > end) throw new Error(`Truncated ${type} box.`);
      size = Number(dv.getBigUint64(offset + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) throw new Error(`Invalid ${type} box size at ${offset}.`);
    yield { type, start: offset, headerSize, end: offset + size };
    offset += size;
  }
}

const parse = (bytes: Uint8Array, raw: RawBox): Box => {
  const body = raw.start + raw.headerSize;
  if (CONTAINERS.has(raw.type)) {
    return { type: raw.type, children: [...readBoxes(bytes, body, raw.end)].map((child) => parse(bytes, child)) };
  }
  if (raw.type === 'stsd') {
    return { type: raw.type, prefix: bytes.slice(body, body + 8), children: [...readBoxes(bytes, body + 8, raw.end)].map((child) => parse(bytes, child)) };
  }
  if (VIDEO_ENTRIES.has(raw.type) && raw.end - body >= VISUAL_ENTRY_FIELDS) {
    return {
      type: raw.type,
      prefix: bytes.slice(body, body + VISUAL_ENTRY_FIELDS),
      children: [...readBoxes(bytes, body + VISUAL_ENTRY_FIELDS, raw.end)].map((child) => parse(bytes, child)),
    };
  }
  return { type: raw.type, payload: bytes.slice(body, raw.end) };
};

const boxSize = (box: Box): number => {
  const inner = (box.prefix?.length ?? 0) + (box.payload?.length ?? 0) + (box.children ?? []).reduce((sum, child) => sum + boxSize(child), 0);
  return inner + 8 > 0xffffffff ? inner + 16 : inner + 8;
};

const write = (box: Box, out: Uint8Array, offset: number): number => {
  const size = boxSize(box);
  const dv = view(out);
  let at = offset;
  if (size > 0xffffffff) {
    dv.setUint32(at, 1);
    for (let i = 0; i < 4; i += 1) out[at + 4 + i] = box.type.charCodeAt(i);
    dv.setBigUint64(at + 8, BigInt(size));
    at += 16;
  } else {
    dv.setUint32(at, size);
    for (let i = 0; i < 4; i += 1) out[at + 4 + i] = box.type.charCodeAt(i);
    at += 8;
  }
  if (box.prefix) { out.set(box.prefix, at); at += box.prefix.length; }
  if (box.payload) { out.set(box.payload, at); at += box.payload.length; }
  for (const child of box.children ?? []) at = write(child, out, at);
  return at;
};

const serialize = (box: Box) => {
  const out = new Uint8Array(boxSize(box));
  write(box, out, 0);
  return out;
};

const child = (box: Box | undefined, type: string) => box?.children?.find((entry) => entry.type === type);

const handlerOf = (trak: Box) => {
  const hdlr = child(child(trak, 'mdia'), 'hdlr');
  return hdlr?.payload && hdlr.payload.length >= 12 ? ascii(hdlr.payload, 8) : '';
};

const fullBox = (type: string, body: Uint8Array): Box => {
  const payload = new Uint8Array(4 + body.length);
  payload.set(body, 4);
  return { type, payload };
};

const fixed16 = (degrees: number) => Math.round(Math.max(-180, Math.min(180, degrees)) * 65536) | 0;

export function buildSphericalBoxes(options: SphericalOptions = {}): Box[] {
  const st3d = fullBox('st3d', new Uint8Array([STEREO_CODES[options.stereo ?? 'mono']]));
  const source = new TextEncoder().encode(`${options.source ?? 'AI Video Production Editor'}\0`);
  const prhdBody = new Uint8Array(12);
  const pv = view(prhdBody);
  pv.setInt32(0, fixed16(options.yaw ?? 0));
  pv.setInt32(4, fixed16(options.pitch ?? 0));
  pv.setInt32(8, fixed16(options.roll ?? 0));
  const sv3d: Box = {
    type: 'sv3d',
    children: [
      fullBox('svhd', source),
      { type: 'proj', children: [fullBox('prhd', prhdBody), fullBox('equi', new Uint8Array(16))] },
    ],
  };
  return [st3d, sv3d];
}

const findVideoEntry = (moov: Box) => {
  for (const trak of moov.children ?? []) {
    if (trak.type !== 'trak' || handlerOf(trak) !== 'vide') continue;
    const stsd = child(child(child(child(trak, 'mdia'), 'minf'), 'stbl'), 'stsd');
    const entry = stsd?.children?.find((candidate) => VIDEO_ENTRIES.has(candidate.type) && candidate.children);
    if (entry) return entry;
  }
  return null;
};

const shiftChunkOffsets = (moov: Box, delta: number) => {
  for (const trak of moov.children ?? []) {
    if (trak.type !== 'trak') continue;
    const stbl = child(child(child(trak, 'mdia'), 'minf'), 'stbl');
    for (const table of stbl?.children ?? []) {
      if ((table.type !== 'stco' && table.type !== 'co64') || !table.payload) continue;
      const dv = view(table.payload);
      const count = dv.getUint32(4);
      for (let i = 0; i < count; i += 1) {
        if (table.type === 'stco') {
          const at = 8 + i * 4;
          const next = dv.getUint32(at) + delta;
          if (next > 0xffffffff || next < 0) throw new Error('Chunk offset out of 32-bit range; re-export with a co64 table.');
          dv.setUint32(at, next);
        } else {
          const at = 8 + i * 8;
          dv.setBigUint64(at, dv.getBigUint64(at) + BigInt(delta));
        }
      }
    }
  }
};

/** Returns a copy of `file` with Spherical Video V2 metadata (existing st3d/sv3d are replaced). */
export function injectSphericalMetadata(file: Uint8Array, options: SphericalOptions = {}): Uint8Array {
  const top = [...readBoxes(file, 0, file.length)];
  const moovRaw = top.find((box) => box.type === 'moov');
  if (!moovRaw) throw new Error('No moov box: not an MP4/MOV file.');
  const moov = parse(file, moovRaw);
  const entry = findVideoEntry(moov);
  if (!entry) throw new Error('No video track with a supported codec (H.264, HEVC, AV1, VP9, ProRes) found.');
  entry.children = [...(entry.children ?? []).filter((box) => box.type !== 'st3d' && box.type !== 'sv3d'), ...buildSphericalBoxes(options)];

  const oldSize = moovRaw.end - moovRaw.start;
  let rebuilt = serialize(moov);
  const delta = rebuilt.length - oldSize;
  const mediaAfterMoov = top.some((box) => box.type === 'mdat' && box.start > moovRaw.start);
  if (delta !== 0 && mediaAfterMoov) {
    shiftChunkOffsets(moov, delta);
    rebuilt = serialize(moov);
  }
  const out = new Uint8Array(file.length + delta);
  out.set(file.subarray(0, moovRaw.start), 0);
  out.set(rebuilt, moovRaw.start);
  out.set(file.subarray(moovRaw.end), moovRaw.start + rebuilt.length);
  return out;
}

/** Reads Spherical Video V2 metadata (null fields when absent). */
export function readSphericalMetadata(file: Uint8Array): SphericalInfo {
  const info: SphericalInfo = { stereo: null, projection: null, yaw: 0, pitch: 0, roll: 0, source: null };
  const moovRaw = [...readBoxes(file, 0, file.length)].find((box) => box.type === 'moov');
  if (!moovRaw) return info;
  const entry = findVideoEntry(parse(file, moovRaw));
  if (!entry) return info;
  const st3d = child(entry, 'st3d');
  if (st3d?.payload && st3d.payload.length >= 5) {
    const code = st3d.payload[4];
    info.stereo = (Object.keys(STEREO_CODES) as SphericalStereoMode[]).find((key) => STEREO_CODES[key] === code) ?? null;
  }
  const sv3d = child(entry, 'sv3d');
  if (sv3d) {
    const svhd = child(sv3d, 'svhd');
    if (svhd?.payload) info.source = new TextDecoder().decode(svhd.payload.subarray(4)).replace(/\0+$/, '');
    const proj = child(sv3d, 'proj');
    const prhd = child(proj, 'prhd');
    if (prhd?.payload && prhd.payload.length >= 16) {
      const dv = view(prhd.payload);
      info.yaw = dv.getInt32(4) / 65536;
      info.pitch = dv.getInt32(8) / 65536;
      info.roll = dv.getInt32(12) / 65536;
    }
    info.projection = child(proj, 'equi') ? 'equirectangular' : proj ? 'other' : null;
  }
  return info;
}
