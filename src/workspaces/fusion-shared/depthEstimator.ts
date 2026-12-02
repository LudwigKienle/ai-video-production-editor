/**
 * Local monocular depth estimation (Nuke "DepthGenerator"-style) for the
 * DepthMap node: Depth Anything V2 Small (Apache-2.0) as ONNX, run in the
 * renderer through onnxruntime-web — WebGPU when available, WASM otherwise.
 * No provider credits: the model (~99 MB) is fetched once from Hugging Face
 * and kept in the Cache Storage of the app.
 *
 * Output: a grayscale canvas at model resolution, white = near (relative
 * inverse depth, normalised per frame).
 */
import { depthInputSize, normalizeDepth } from './scene3d.ts';

export const DEPTH_MODEL = {
  id: 'depth-anything-v2-small',
  label: 'Depth Anything V2 Small (Apache-2.0)',
  url: 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx',
  bytes: 99_060_839,
  mean: [0.485, 0.456, 0.406],
  std: [0.229, 0.224, 0.225],
} as const;

const CACHE_NAME = 'avpe-models-v1';

export type DepthBackend = 'webgpu' | 'wasm';
export type DepthStatus = {
  state: 'idle' | 'downloading' | 'loading' | 'ready' | 'error';
  model: string;
  backend: DepthBackend | null;
  /** 0..1 while downloading. */
  progress: number;
  error: string | null;
  lastInferenceMs: number | null;
  runs: number;
};

type OrtModule = typeof import('onnxruntime-web');
type Session = import('onnxruntime-web').InferenceSession;

const status: DepthStatus = { state: 'idle', model: DEPTH_MODEL.id, backend: null, progress: 0, error: null, lastInferenceMs: null, runs: 0 };
const statusListeners = new Set<(s: DepthStatus) => void>();
const emit = (patch: Partial<DepthStatus>) => {
  Object.assign(status, patch);
  for (const listener of [...statusListeners]) listener({ ...status });
};

export const getDepthStatus = (): DepthStatus => ({ ...status });
export function onDepthStatus(listener: (s: DepthStatus) => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

let ortPromise: Promise<OrtModule> | null = null;
async function loadOrt(): Promise<OrtModule> {
  if (!ortPromise) {
    ortPromise = (async () => {
      const ort = (await import('onnxruntime-web/webgpu')) as unknown as OrtModule & { default?: OrtModule };
      const mod = (ort.default ?? ort) as OrtModule;
      // Vite serves/copies the WASM binary; point ORT at it explicitly so pre-bundling cannot break the path.
      const wasmUrl = (await import('onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url')).default as string;
      mod.env.wasm.wasmPaths = { wasm: wasmUrl };
      mod.env.wasm.numThreads = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
      return mod;
    })();
    ortPromise.catch(() => {
      ortPromise = null;
    });
  }
  return ortPromise;
}

async function fetchModelBytes(): Promise<ArrayBuffer> {
  const cache = typeof caches !== 'undefined' ? await caches.open(CACHE_NAME).catch(() => null) : null;
  const cached = cache ? await cache.match(DEPTH_MODEL.url) : undefined;
  if (cached) return cached.arrayBuffer();
  emit({ state: 'downloading', progress: 0 });
  const response = await fetch(DEPTH_MODEL.url);
  if (!response.ok || !response.body) throw new Error(`Modell-Download fehlgeschlagen (HTTP ${response.status}).`);
  const total = Number(response.headers.get('content-length')) || DEPTH_MODEL.bytes;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let lastEmit = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    if (received - lastEmit > 2_000_000) {
      lastEmit = received;
      emit({ progress: Math.min(0.999, received / total) });
    }
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (cache) await cache.put(DEPTH_MODEL.url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => undefined);
  emit({ progress: 1 });
  return bytes.buffer;
}

let sessionPromise: Promise<{ ort: OrtModule; session: Session; backend: DepthBackend }> | null = null;
function loadSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      try {
        const ort = await loadOrt();
        const bytes = await fetchModelBytes();
        emit({ state: 'loading' });
        const hasGpu = typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(await (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu?.requestAdapter().catch(() => null));
        let session: Session | null = null;
        let backend: DepthBackend = 'wasm';
        if (hasGpu) {
          try {
            session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' });
            backend = 'webgpu';
          } catch (error) {
            console.warn('[depth] WebGPU session failed, falling back to WASM', error);
          }
        }
        if (!session) session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
        emit({ state: 'ready', backend, error: null });
        return { ort, session, backend };
      } catch (error) {
        emit({ state: 'error', error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    })();
    sessionPromise.catch(() => {
      sessionPromise = null;
    });
  }
  return sessionPromise;
}

/** Downloads/initialises the model without running it (MCP "prepare"). */
export async function prepareDepthModel(): Promise<DepthStatus> {
  await loadSession();
  return getDepthStatus();
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs the model on `source` (any canvas-drawable image of the given size).
 * Calls are serialised — one inference at a time.
 */
export function estimateDepth(source: CanvasImageSource, sourceWidth: number, sourceHeight: number, options: { resolution?: number; invert?: boolean } = {}): Promise<HTMLCanvasElement> {
  const run = async () => {
    const { ort, session } = await loadSession();
    const size = depthInputSize(sourceWidth, sourceHeight, options.resolution ?? 518);
    const scratch = document.createElement('canvas');
    scratch.width = size.width;
    scratch.height = size.height;
    const sctx = scratch.getContext('2d', { willReadFrequently: true })!;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(source, 0, 0, size.width, size.height);
    const rgba = sctx.getImageData(0, 0, size.width, size.height).data;
    const plane = size.width * size.height;
    const input = new Float32Array(plane * 3);
    for (let i = 0; i < plane; i += 1) {
      input[i] = (rgba[i * 4] / 255 - DEPTH_MODEL.mean[0]) / DEPTH_MODEL.std[0];
      input[plane + i] = (rgba[i * 4 + 1] / 255 - DEPTH_MODEL.mean[1]) / DEPTH_MODEL.std[1];
      input[plane * 2 + i] = (rgba[i * 4 + 2] / 255 - DEPTH_MODEL.mean[2]) / DEPTH_MODEL.std[2];
    }
    const started = performance.now();
    const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, size.height, size.width]) };
    const results = await session.run(feeds);
    const output = results[session.outputNames[0]];
    const dims = output.dims;
    const outH = Number(dims[dims.length - 2]);
    const outW = Number(dims[dims.length - 1]);
    const values = new Float32Array((await output.getData()) as Float32Array);
    output.dispose?.();
    normalizeDepth(values, options.invert === true);
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d')!;
    const image = ctx.createImageData(outW, outH);
    for (let i = 0; i < outW * outH; i += 1) {
      const v = Math.round(values[i] * 255);
      image.data[i * 4] = v;
      image.data[i * 4 + 1] = v;
      image.data[i * 4 + 2] = v;
      image.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    emit({ lastInferenceMs: Math.round(performance.now() - started), runs: status.runs + 1 });
    return canvas;
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
