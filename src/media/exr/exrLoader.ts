/**
 * EXR media in the app: loading bytes (file://, data:, blob:, http), a small
 * decode cache, 8-bit previews for <img>/<canvas> consumers and the float
 * source the comp renderer reads.
 *
 * The project keeps the EXR itself as the media URL (so saving copies the
 * real file); everything that only shows pictures asks for `exrPreviewUrl`.
 */
import type { FImg } from '../../workspaces/fusion-shared/nk/image.ts';
import { defaultExrLayer, exrPreviewRGBA8, exrToFImg } from './exrImage.ts';
import { describeExr, openExr, type ExrFile } from './exrRead.ts';
import { attachFloatSource, type FloatSource } from './floatSource.ts';

const EXR_RE = /\.exr(?:$|[?#])/i;

export const isExrName = (value?: string | null) => Boolean(value && (EXR_RE.test(value) || /^data:image\/(?:x-)?exr[;,]/i.test(value)));

type MediaLike = { url?: string | null; sourceUrl?: string | null; name?: string | null; type?: string };

/** True for image media whose source is an OpenEXR file. */
export const isExrMedia = (item: MediaLike | null | undefined) =>
  Boolean(item && item.type !== 'video' && item.type !== 'audio' && (isExrName(item.sourceUrl) || isExrName(item.url) || isExrName(item.name)));

/** URL of the EXR bytes of a media item (the original, not a preview). */
export const exrUrlOf = (item: MediaLike) => (isExrName(item.sourceUrl) ? item.sourceUrl! : item.url || item.sourceUrl || '');

type ElectronBridge = { electron?: { project?: { readFile?: (payload: { filePath: string }) => Promise<Uint8Array | ArrayBuffer> } } };

const fileUrlToPath = (url: string) => {
  const parsed = new URL(url);
  let path = decodeURIComponent(parsed.pathname);
  if (/^\/[a-zA-Z]:\//.test(path)) path = path.slice(1); // file:///C:/…
  return parsed.host ? `//${parsed.host}${path}` : path;
};

const xhrBytes = (url: string) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.onload = () => (xhr.response ? resolve(new Uint8Array(xhr.response as ArrayBuffer)) : reject(new Error('Leere Antwort')));
    xhr.onerror = () => reject(new Error(`EXR konnte nicht gelesen werden: ${url}`));
    xhr.send();
  });

export async function loadUrlBytes(url: string): Promise<Uint8Array> {
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    const meta = url.slice(0, comma);
    const body = url.slice(comma + 1);
    if (!/;base64/i.test(meta)) return new TextEncoder().encode(decodeURIComponent(body));
    const binary = atob(body);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }
  if (url.startsWith('file:')) {
    const bridge = (globalThis as unknown as ElectronBridge).electron?.project?.readFile;
    if (bridge) {
      const data = await bridge({ filePath: fileUrlToPath(url) });
      return data instanceof Uint8Array ? data : new Uint8Array(data);
    }
    return xhrBytes(url);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`EXR konnte nicht geladen werden (HTTP ${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

export type LoadedExr = {
  url: string;
  file: ExrFile;
  /** e.g. "1920×1080 · half · PIZ · 4 Layer". */
  description: string;
  defaultLayer: string;
  /** Float RGBA of a layer (decoded on first use, then cached). */
  image(layer?: string): FImg;
  /** 8-bit sRGB preview canvas of the default layer (with the float source attached). */
  canvas(): HTMLCanvasElement;
  /** Object URL of a PNG preview (for <img>). */
  previewUrl(): Promise<string>;
};

function createLoaded(url: string, bytes: Uint8Array): LoadedExr {
  const file = openExr(bytes);
  const defaultLayer = defaultExrLayer(file.layers)?.name ?? 'rgba';
  const images = new Map<string, FImg>();
  const image = (layer?: string) => {
    const name = layer && file.layers.some((entry) => entry.name === layer) ? layer : defaultLayer;
    let img = images.get(name);
    if (!img) {
      const entry = file.layers.find((l) => l.name === name);
      const wanted = new Set([...(entry?.channels ?? [])]);
      const main = file.layers.find((l) => l.name === defaultLayer);
      if (main?.a) wanted.add(main.a);
      const planes = file.channels([...wanted]);
      img = exrToFImg({ width: file.width, height: file.height, planes, channelNames: file.channelNames }, name);
      images.set(name, img);
    }
    return img;
  };
  let canvas: HTMLCanvasElement | null = null;
  let preview: Promise<string> | null = null;
  const source: FloatSource = { layers: file.layers, defaultLayer, image };
  const loaded: LoadedExr = {
    url,
    file,
    description: describeExr(file, file.layers.length),
    defaultLayer,
    image,
    canvas() {
      if (canvas) return canvas;
      const img = image();
      canvas = document.createElement('canvas');
      canvas.width = img.w;
      canvas.height = img.h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const data = ctx.createImageData(img.w, img.h);
        exrPreviewRGBA8(img, data.data);
        ctx.putImageData(data, 0, 0);
      }
      attachFloatSource(canvas, source);
      return canvas;
    },
    previewUrl() {
      preview ??= new Promise<string>((resolve, reject) => {
        loaded.canvas().toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error('Vorschau konnte nicht erzeugt werden.'))), 'image/png');
      });
      return preview;
    },
  };
  return loaded;
}

// Decoded EXRs are large (a 4K RGBA float layer is ~130 MB): keep only a few.
const MAX_ENTRIES = 6;
const cache = new Map<string, Promise<LoadedExr>>();
const settled = new Map<string, LoadedExr>();

export function loadExr(url: string): Promise<LoadedExr> {
  const hit = cache.get(url);
  if (hit) {
    cache.delete(url);
    cache.set(url, hit);
    return hit;
  }
  const promise = loadUrlBytes(url).then((bytes) => {
    const loaded = createLoaded(url, bytes);
    settled.set(url, loaded);
    return loaded;
  });
  promise.catch(() => {
    cache.delete(url);
  });
  cache.set(url, promise);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value as string;
    cache.delete(oldest);
    settled.delete(oldest);
  }
  return promise;
}

/** The decoded EXR if it is already loaded (synchronous). */
export const peekExr = (url: string) => settled.get(url) ?? null;

/** PNG object URL for showing an EXR in <img> elements. */
export const exrPreviewUrl = (url: string) => loadExr(url).then((loaded) => loaded.previewUrl());
