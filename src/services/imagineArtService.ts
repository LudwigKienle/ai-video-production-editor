import { MediaItem } from '../types';
import { getVideoDuration } from '../utils/helpers';
import { recordUsage } from '../utils/usageTracker';
import { startTask } from './taskCenter';
import {
  IMAGINEART_BASE_URL,
  IMAGINEART_FRAME_MODEL,
  IMAGINEART_IMAGE_MODEL,
  buildImagineArtFrameInput,
  buildImagineArtImageInput,
  imagineArtOutputUrl,
  isImagineArtTerminal,
  type ImagineArtFrameOptions,
  type ImagineArtGeneration,
} from './imagineArtModels.ts';

export { IMAGINEART_BASE_URL, IMAGINEART_FRAME_MODEL, IMAGINEART_IMAGE_MODEL } from './imagineArtModels.ts';

/**
 * ImagineArt API (https://platform.imagine.art/docs) — image generation with
 * ImagineArt 2.0 and talking-avatar video with Frame 1.0, behind the user's
 * own key. Same async shape as the other hosted providers: POST a generation,
 * then poll /generations/{id}/status until it completes or fails.
 */

export const IMAGINEART_API_KEY_STORAGE_KEY = 'imagineart_api_key';

export const getImagineArtApiKey = (): string | null => {
  try { return localStorage.getItem(IMAGINEART_API_KEY_STORAGE_KEY); } catch { return null; }
};
export const hasImagineArtApiKey = () => Boolean((getImagineArtApiKey() || '').trim());

const authHeader = () => {
  const key = (getImagineArtApiKey() || '').trim();
  if (!key) throw new Error('ImagineArt API key is missing. Add it in Settings.');
  return `Bearer ${key}`;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type ImagineArtEnvelope<T> = { status?: string; data?: T; message?: string; error?: string };

const readEnvelope = async <T>(response: Response, what: string): Promise<T> => {
  const payload = (await response.json().catch(() => null)) as ImagineArtEnvelope<T> | null;
  if (!response.ok || !payload?.data) {
    throw new Error(`ImagineArt ${what} failed (${response.status}): ${payload?.message || payload?.error || response.statusText}`);
  }
  return payload.data;
};

/** Upload one file and return the public asset URL ImagineArt inputs accept. */
export const uploadToImagineArt = async (file: { base64: string; mimeType: string }): Promise<string> => {
  const contentType = file.mimeType || 'image/png';
  const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
  const created = await fetch(`${IMAGINEART_BASE_URL}/assets/files/uploads`, {
    method: 'POST',
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ content_type: contentType, content_length: bytes.byteLength }),
  });
  const upload = await readEnvelope<{ id: string; upload_url: string }>(created, 'upload');
  // The signed storage URL must not receive the ImagineArt key.
  const put = await fetch(upload.upload_url, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes });
  if (!put.ok) throw new Error(`ImagineArt upload failed (${put.status}).`);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await sleep(2000);
    const statusResponse = await fetch(`${IMAGINEART_BASE_URL}/assets/files/${encodeURIComponent(upload.id)}/status`, {
      headers: { Authorization: authHeader() },
    }).catch(() => null);
    // A dropped status read while processing is not a failed upload.
    if (!statusResponse) continue;
    // The docs note the status can briefly answer 500 while processing.
    if (statusResponse.status >= 500) continue;
    const asset = await readEnvelope<{ status?: string }>(statusResponse, 'upload status');
    if (asset.status === 'finished') return `https://asset.imagine.art/processed/${upload.id}`;
    if (asset.status === 'error') throw new Error('ImagineArt could not process the uploaded file.');
  }
  throw new Error('ImagineArt upload is still processing after a minute.');
};

export const runImagineArtGeneration = async (
  kind: 'image' | 'video',
  model: string,
  input: Record<string, unknown>,
  opts?: { label?: string; estimatedMs?: number },
): Promise<ImagineArtGeneration> => {
  const task = startTask({ label: opts?.label || `ImagineArt · ${model}`, kind, provider: 'imagineart', estimatedMs: opts?.estimatedMs || 2 * 60 * 1000, message: 'Queued…' });
  try {
    const submit = await fetch(`${IMAGINEART_BASE_URL}/${kind}/generate`, {
      method: 'POST',
      headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input }),
    });
    let generation = await readEnvelope<ImagineArtGeneration>(submit, 'generation');
    if (!generation.id) throw new Error('ImagineArt returned no generation id.');
    // Docs: poll every 3s for images, 5s for video, stop after about 10 minutes.
    const pollIntervalMs = kind === 'image' ? 3000 : 5000;
    const deadline = Date.now() + 10 * 60 * 1000;
    while (!isImagineArtTerminal(generation.status) && Date.now() < deadline) {
      task.update({ message: generation.status === 'processing' ? 'Rendering…' : 'Waiting in queue…' });
      await sleep(pollIntervalMs);
      const poll = await fetch(`${IMAGINEART_BASE_URL}/generations/${encodeURIComponent(generation.id)}/status`, {
        headers: { Authorization: authHeader() },
      }).catch(() => null);
      // A dropped poll is not a failed generation: it is still running
      // (and already paid for) upstream, so keep polling to the deadline.
      if (!poll) continue;
      if (poll.status === 429) {
        const retryAfter = Number(poll.headers.get('Retry-After')) || 3;
        await sleep(retryAfter * 1000);
        continue;
      }
      // A transient server error while polling should not kill a generation
      // that is still running (and already paid for) upstream.
      if (poll.status >= 500) continue;
      generation = await readEnvelope<ImagineArtGeneration>(poll, 'status');
    }
    if (generation.status !== 'completed') {
      throw new Error(generation.status === 'failed'
        ? `ImagineArt generation failed${generation.message || generation.error ? `: ${generation.message || generation.error}` : '.'}`
        : 'ImagineArt generation timed out after 10 minutes.');
    }
    task.complete();
    return generation;
  } catch (error) {
    task.fail(error instanceof Error ? error.message : String(error));
    throw error;
  }
};

export const generateImageWithImagineArt = async (prompt: string, opts?: { aspectRatio?: string }): Promise<MediaItem> => {
  const generation = await runImagineArtGeneration('image', IMAGINEART_IMAGE_MODEL, buildImagineArtImageInput(prompt, opts?.aspectRatio), {
    label: 'ImagineArt 2.0',
    estimatedMs: 60 * 1000,
  });
  const url = imagineArtOutputUrl(generation, 'image');
  if (!url) throw new Error('ImagineArt 2.0 returned no image.');
  recordUsage({ provider: 'imagineart', model: IMAGINEART_IMAGE_MODEL, kind: 'image', units: 1, unitLabel: 'image', note: 'ImagineArt 2.0' });
  return {
    id: `imagineart-${Date.now()}`,
    name: `imagineart_${prompt.slice(0, 15) || 'image'}.png`,
    type: 'image',
    url,
    source: 'generated',
    generatedBy: 'ImagineArt 2.0',
    prompt,
  };
};

export const generateFrameVideoWithImagineArt = async (opts: ImagineArtFrameOptions): Promise<MediaItem> => {
  const generation = await runImagineArtGeneration('video', IMAGINEART_FRAME_MODEL, buildImagineArtFrameInput(opts), {
    label: 'ImagineArt Frame 1.0',
    estimatedMs: 3 * 60 * 1000,
  });
  const url = imagineArtOutputUrl(generation, 'video');
  if (!url) throw new Error('ImagineArt Frame 1.0 returned no video.');
  let duration: number | undefined;
  try { duration = await getVideoDuration(url); } catch { /* duration is optional */ }
  recordUsage({ provider: 'imagineart', model: IMAGINEART_FRAME_MODEL, kind: 'video', units: duration || 1, unitLabel: duration ? 'second' : 'clip', note: 'ImagineArt Frame 1.0' });
  return {
    id: `imagineart-frame-${Date.now()}`,
    name: `imagineart_frame_${Date.now()}.mp4`,
    type: 'video',
    url,
    source: 'generated',
    generatedBy: 'ImagineArt Frame 1.0',
    prompt: opts.prompt || '',
    duration,
  };
};
