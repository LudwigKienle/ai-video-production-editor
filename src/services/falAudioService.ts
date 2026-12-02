/**
 * fal audio endpoints:
 *
 * - SAM Audio (Meta Segment Anything Audio, `fal-ai/sam-audio/separate`):
 *   splits a mix by text prompt into the isolated sound and the rest, e.g. the
 *   music, the sound effects or the dialogue of a Seedance/Veo clip. The
 *   endpoint takes audio only (WAV, MP3, FLAC); for a video the audio track is
 *   decoded in the browser and sent as a WAV.
 * - Mirelo SFX 1.5 (`mirelo-ai/sfx-v1.5/video-to-audio`): sound effects that
 *   follow the picture of a video, 2–8 candidates, up to 10 s each.
 *
 * Local files (blob:, file:, media URLs, base64 payloads) are uploaded to fal
 * storage first when a fal key is set; without one (team BYOK proxy) they go
 * as data URLs, which Mirelo does not accept.
 */
import type { MediaItem } from '../types';
import { recordUsage } from '../utils/usageTracker';
import { runFalQueue, toDataUri } from './falAiService';
import { shouldUseByokProxy } from './byokProxyClient';
import { encodeWav } from '../workspaces/sound-pro/engine/wav';
import {
  MIRELO_SFX_MODEL,
  SAM_AUDIO_MODEL,
  audioExtensionFor,
  buildMireloSfxInput,
  buildSamAudioInput,
  findSamAudioPreset,
  isPublicHttpUrl,
  isVideoSource,
  parseMireloSfxOutput,
  parseSamAudioOutput,
  promptSlug,
  resolveSamAudioPrompt,
  type MireloSfxOptions,
  type SamAudioOptions,
} from './falAudioHelpers';

export { SAM_AUDIO_PRESETS, findSamAudioPreset, samAudioRoleForPrompt } from './falAudioHelpers';

export type FalAudioPayload = { base64: string; mimeType: string };
/** A media source: base64 payload or URL (https, blob:, file:, data:, app media URL). */
export type FalMediaSource = FalAudioPayload | string;

const getFalKey = () => (typeof localStorage !== 'undefined' ? localStorage.getItem('fal_api_key') : null);

/** True when fal calls can run: own key, or the team proxy in the browser. */
export const hasFalAudioAccess = (): boolean => Boolean(getFalKey()) || shouldUseByokProxy('fal');

const proxyUrl = (url: string) => {
  const isElectron = typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes(' electron/');
  return isElectron ? url : `https://corsproxy.io/?${encodeURIComponent(url)}`;
};

const base64ToBlob = (payload: FalAudioPayload): Blob => {
  const match = payload.base64.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  const mime = match?.[1] || payload.mimeType || 'application/octet-stream';
  const data = match ? match[3] : payload.base64;
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
};

const blobToDataUri = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error ?? new Error('Datei konnte nicht gelesen werden.'));
  reader.readAsDataURL(blob);
});

const fetchBlob = async (url: string): Promise<Blob> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Datei konnte nicht geladen werden (${response.status}).`);
  return response.blob();
};

const sourceToBlob = async (source: FalMediaSource): Promise<Blob> => (typeof source === 'string' ? fetchBlob(source) : base64ToBlob(source));

const extFromMime = (mime: string) => {
  const sub = (mime.split('/')[1] || 'bin').split(';')[0].toLowerCase();
  if (sub === 'mpeg') return 'mp3';
  if (sub === 'quicktime') return 'mov';
  if (sub === 'x-wav' || sub === 'wave') return 'wav';
  return sub.replace(/^x-/, '') || 'bin';
};

/** Uploads a file to fal storage (CDN) and returns its public URL. Needs a fal key. */
export const uploadToFalStorage = async (blob: Blob, fileName?: string): Promise<string> => {
  const token = getFalKey();
  if (!token) throw new Error('Für den Upload zu fal fehlt der FAL API-Key (Einstellungen).');
  const contentType = blob.type || 'application/octet-stream';
  const name = fileName || `upload-${Date.now()}.${extFromMime(contentType)}`;
  let initiated: { upload_url?: string; file_url?: string } | null = null;
  let lastError: unknown = null;
  for (const host of ['https://rest.alpha.fal.ai', 'https://rest.fal.ai']) {
    try {
      const response = await fetch(proxyUrl(`${host}/storage/upload/initiate?storage_type=fal-cdn-v3`), {
        method: 'POST',
        headers: { Authorization: `Key ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_type: contentType, file_name: name }),
      });
      if (!response.ok) {
        lastError = new Error(`fal Upload (${response.status}): ${await response.text().catch(() => response.statusText)}`);
        continue;
      }
      initiated = await response.json();
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!initiated?.upload_url || !initiated.file_url) throw lastError instanceof Error ? lastError : new Error('fal Upload konnte nicht gestartet werden.');
  const put = await fetch(initiated.upload_url, { method: 'PUT', headers: { 'Content-Type': contentType }, body: blob });
  if (!put.ok) throw new Error(`fal Upload fehlgeschlagen (${put.status}).`);
  return initiated.file_url;
};

/** Public URL fal can fetch: public https as is, otherwise uploaded (or a data URL when allowed and no key is set). */
const toFalInputUrl = async (source: FalMediaSource | Blob, opts: { fileName: string; allowDataUri: boolean }): Promise<string> => {
  if (typeof source === 'string' && isPublicHttpUrl(source)) return source;
  if (typeof source === 'string' && source.startsWith('data:') && !getFalKey() && opts.allowDataUri) return source;
  if (!(source instanceof Blob) && typeof source !== 'string' && !getFalKey() && opts.allowDataUri) return toDataUri(source);
  const blob = source instanceof Blob ? source : await sourceToBlob(source);
  if (getFalKey()) return uploadToFalStorage(blob, opts.fileName);
  if (opts.allowDataUri) return blobToDataUri(blob);
  throw new Error('Lokale Dateien brauchen einen FAL API-Key für den Upload (Einstellungen) oder eine öffentliche https-URL.');
};

/**
 * Decodes the audio track of a video (or any audio) in the browser and
 * returns it as a 16-bit WAV, keeping sample rate and up to two channels.
 */
export const extractAudioTrackAsWav = async (source: Blob, opts?: { maxSeconds?: number }): Promise<Blob> => {
  const Ctx = (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as typeof AudioContext | undefined;
  if (!Ctx) throw new Error('Audio-Dekodierung ist hier nicht verfügbar.');
  const ctx = new Ctx();
  try {
    const buffer = await ctx.decodeAudioData(await source.arrayBuffer());
    const maxFrames = Math.floor((opts?.maxSeconds ?? 1800) * buffer.sampleRate);
    const frames = Math.min(buffer.length, maxFrames);
    const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i).subarray(0, frames));
    const bytes = encodeWav(channels, buffer.sampleRate, 'pcm16');
    return new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  } catch (error) {
    throw new Error(`Die Tonspur konnte nicht gelesen werden (hat das Video Ton?): ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    ctx.close().catch(() => undefined);
  }
};

const mimeOf = (source: FalMediaSource) => (typeof source === 'string' ? (source.match(/^data:([^;,]+)/)?.[1] ?? null) : source.mimeType);

export type SamAudioSeparateOptions = SamAudioOptions & {
  /** Also return the residual (everything except the prompt). Default: true. */
  includeResidual?: boolean;
  /** Name stem for the result files. */
  sourceName?: string;
  onStatus?: (message: string) => void;
};

/**
 * Separates one sound from a mix with SAM Audio. `prompt` is a preset
 * (music, sfx, dialogue) or free text ("footsteps", "dog barking").
 * Returns the isolated sound first, then the residual (unless disabled).
 * Video sources are converted to a WAV of their audio track first.
 */
export const separateAudioWithSamAudio = async (
  audio: FalMediaSource,
  prompt: string,
  opts: SamAudioSeparateOptions = {},
): Promise<MediaItem[]> => {
  const resolvedPrompt = resolveSamAudioPrompt(prompt);
  const preset = findSamAudioPreset(prompt);
  const slug = promptSlug(preset?.id ?? resolvedPrompt);
  let input: FalMediaSource | Blob = audio;
  const url = typeof audio === 'string' ? audio : null;
  const videoByName = isVideoSource(mimeOf(audio), url);
  if (videoByName || !(typeof audio === 'string' && isPublicHttpUrl(audio))) {
    // local or video source: load it once, extract the audio track from video
    const blob = await sourceToBlob(audio);
    if (videoByName || isVideoSource(blob.type, url)) {
      opts.onStatus?.('Extracting the audio track…');
      input = await extractAudioTrackAsWav(blob);
    } else {
      input = blob;
    }
  }
  opts.onStatus?.('Uploading audio…');
  const ext = input instanceof Blob ? extFromMime(input.type || 'audio/wav') : 'wav';
  const audioUrl = await toFalInputUrl(input, { fileName: `sam-audio-source-${Date.now()}.${ext}`, allowDataUri: true });
  opts.onStatus?.(`Separating “${resolvedPrompt}” with SAM Audio…`);
  const output = await runFalQueue(SAM_AUDIO_MODEL, buildSamAudioInput(audioUrl, resolvedPrompt, opts), { pollIntervalMs: 3000, maxChecks: 400 });
  const result = parseSamAudioOutput(output);

  recordUsage({
    provider: 'fal',
    model: SAM_AUDIO_MODEL,
    kind: 'audio',
    units: result.duration ?? 1,
    unitLabel: result.duration ? 'second' : 'request',
    note: `SAM Audio separation: ${resolvedPrompt}`,
  });

  const stamp = Date.now();
  const base = opts.sourceName ? `${promptSlug(opts.sourceName.replace(/\.[a-z0-9]+$/i, ''), 24)}_` : '';
  const items: MediaItem[] = [{
    id: `sam-audio-${stamp}-target`,
    name: `${base}sam_${slug}.${audioExtensionFor(result.target, opts.outputFormat ?? 'wav')}`,
    type: 'audio',
    url: result.target.url,
    source: 'generated',
    generatedBy: 'SAM Audio',
    prompt: resolvedPrompt,
    duration: result.duration ?? undefined,
  }];
  if (result.residual && opts.includeResidual !== false) {
    items.push({
      id: `sam-audio-${stamp}-residual`,
      name: `${base}sam_without_${slug}.${audioExtensionFor(result.residual, opts.outputFormat ?? 'wav')}`,
      type: 'audio',
      url: result.residual.url,
      source: 'generated',
      generatedBy: 'SAM Audio (residual)',
      prompt: `everything except: ${resolvedPrompt}`,
      duration: result.duration ?? undefined,
    });
  }
  return items;
};

export type MireloSfxGenerateOptions = MireloSfxOptions & {
  sourceName?: string;
  onStatus?: (message: string) => void;
};

/**
 * Generates sound effects for a video with Mirelo SFX 1.5 (video-to-audio).
 * Returns one MediaItem per candidate (2–8). The audio covers
 * [startOffset, startOffset + duration] of the video, duration ≤ 10 s.
 */
export const generateSfxWithMirelo = async (
  video: FalMediaSource,
  opts: MireloSfxGenerateOptions = {},
): Promise<MediaItem[]> => {
  if (typeof video !== 'string' && !isVideoSource(video.mimeType)) throw new Error('Mirelo SFX braucht ein Video als Quelle.');
  opts.onStatus?.('Uploading video…');
  const ext = typeof video === 'string' ? (video.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1] ?? 'mp4') : extFromMime(video.mimeType);
  const videoUrl = await toFalInputUrl(video, { fileName: `mirelo-source-${Date.now()}.${ext}`, allowDataUri: false });
  const input = buildMireloSfxInput(videoUrl, opts);
  opts.onStatus?.(`Generating ${input.num_samples} SFX candidates with Mirelo…`);
  const output = await runFalQueue(MIRELO_SFX_MODEL, input, { pollIntervalMs: 3000, maxChecks: 200 });
  const files = parseMireloSfxOutput(output);
  if (files.length === 0) throw new Error('Mirelo SFX hat kein Audio geliefert.');
  const duration = input.duration as number;

  recordUsage({
    provider: 'fal',
    model: MIRELO_SFX_MODEL,
    kind: 'audio',
    units: duration * files.length,
    unitLabel: 'second',
    note: `Mirelo SFX 1.5 video-to-audio (${files.length} samples)`,
  });

  const stamp = Date.now();
  const base = opts.sourceName ? `${promptSlug(opts.sourceName.replace(/\.[a-z0-9]+$/i, ''), 24)}_` : '';
  const prompt = typeof input.text_prompt === 'string' ? input.text_prompt : undefined;
  return files.map((file, index) => ({
    id: `mirelo-sfx-${stamp}-${index + 1}`,
    name: `${base}mirelo_sfx_${index + 1}.${audioExtensionFor(file, 'wav')}`,
    type: 'audio' as const,
    url: file.url,
    source: 'generated' as const,
    generatedBy: 'Mirelo SFX 1.5',
    prompt,
    duration,
  }));
};
