/**
 * Pure helpers for the fal audio endpoints (no browser or network access, so
 * they run under node:test):
 *
 * - SAM Audio (`fal-ai/sam-audio/separate`): isolates one sound described by
 *   a text prompt; returns the target and the residual (everything else).
 * - Mirelo SFX 1.5 (`mirelo-ai/sfx-v1.5/video-to-audio`): sound effects that
 *   follow a video, 2–8 candidates per request.
 */
import type { StemRole } from '../workspaces/sound-pro/model.ts';

export const SAM_AUDIO_MODEL = 'fal-ai/sam-audio/separate';
export const MIRELO_SFX_MODEL = 'mirelo-ai/sfx-v1.5/video-to-audio';

/* ─── SAM Audio ─── */

export type SamAudioPresetId = 'music' | 'sfx' | 'dialogue';

export type SamAudioPreset = { id: SamAudioPresetId; label: string; prompt: string; role: StemRole };

/** Prompt presets for the usual split of a generated clip (Seedance/Veo mix music, effects and speech). */
export const SAM_AUDIO_PRESETS: SamAudioPreset[] = [
  { id: 'music', label: 'Music', prompt: 'music', role: 'music' },
  { id: 'sfx', label: 'Sound effects', prompt: 'sound effects', role: 'effects' },
  { id: 'dialogue', label: 'Dialogue', prompt: 'speech', role: 'dialog' },
];

const PRESET_ALIASES: Record<string, SamAudioPresetId> = {
  music: 'music', musik: 'music', score: 'music', soundtrack: 'music',
  sfx: 'sfx', fx: 'sfx', effects: 'sfx', effekte: 'sfx', 'sound effects': 'sfx', 'sound-effects': 'sfx', soundeffekte: 'sfx', geraeusche: 'sfx', 'geräusche': 'sfx',
  dialogue: 'dialogue', dialog: 'dialogue', speech: 'dialogue', voice: 'dialogue', voices: 'dialogue', vocals: 'dialogue', sprache: 'dialogue', stimme: 'dialogue', stimmen: 'dialogue',
};

export const findSamAudioPreset = (value: string | null | undefined): SamAudioPreset | null => {
  const key = String(value ?? '').trim().toLowerCase();
  const id = PRESET_ALIASES[key];
  return id ? SAM_AUDIO_PRESETS.find((p) => p.id === id) ?? null : null;
};

/** Preset id/label/alias → its prompt; anything else is a free-text prompt ("footsteps", "dog barking"). */
export const resolveSamAudioPrompt = (value: string | null | undefined): string => {
  const preset = findSamAudioPreset(value);
  if (preset) return preset.prompt;
  const text = String(value ?? '').trim();
  if (!text) throw new Error('SAM Audio braucht einen Prompt: music, sfx, dialogue oder eine Beschreibung des Klangs.');
  return text;
};

/** Stem bus for the isolated sound: presets map directly, free text by keyword, otherwise none. */
export const samAudioRoleForPrompt = (value: string | null | undefined): StemRole | null => {
  const preset = findSamAudioPreset(value) ?? SAM_AUDIO_PRESETS.find((p) => p.prompt === String(value ?? '').trim().toLowerCase());
  if (preset) return preset.role;
  const text = String(value ?? '').toLowerCase();
  if (/(speech|speak|dialog|voice|talk|narrat|sprache|stimme)/.test(text)) return 'dialog';
  if (/(music|musik|song|melod|piano|guitar|drum|orchest|choir)/.test(text)) return 'music';
  if (/(ambien|atmo|room tone|wind|rain|crowd|traffic|regen)/.test(text)) return 'ambience';
  if (/(effect|sfx|footstep|explosion|whoosh|impact|door|gun|crash|schritt|tür)/.test(text)) return 'effects';
  return null;
};

export type SamAudioOptions = {
  outputFormat?: 'wav' | 'mp3';
  predictSpans?: boolean;
  rerankingCandidates?: number;
  acceleration?: 'fast' | 'balanced' | 'quality';
  maxChunkDuration?: number;
  chunkOverlap?: number;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Request body for fal-ai/sam-audio/separate (only fields that differ from the endpoint defaults are optional). */
export const buildSamAudioInput = (audioUrl: string, prompt: string, opts: SamAudioOptions = {}): Record<string, unknown> => {
  if (!audioUrl) throw new Error('SAM Audio: audio_url fehlt.');
  const input: Record<string, unknown> = {
    audio_url: audioUrl,
    prompt: resolveSamAudioPrompt(prompt),
    output_format: opts.outputFormat === 'mp3' ? 'mp3' : 'wav',
  };
  if (typeof opts.predictSpans === 'boolean') input.predict_spans = opts.predictSpans;
  if (finite(opts.rerankingCandidates)) input.reranking_candidates = clamp(Math.round(opts.rerankingCandidates), 1, 7);
  if (opts.acceleration === 'fast' || opts.acceleration === 'balanced' || opts.acceleration === 'quality') input.acceleration = opts.acceleration;
  if (finite(opts.maxChunkDuration)) input.max_chunk_duration = clamp(opts.maxChunkDuration, 10, 60);
  if (finite(opts.chunkOverlap)) input.chunk_overlap = clamp(opts.chunkOverlap, 0, 30);
  return input;
};

export type FalFileRef = { url: string; contentType: string | null; fileName: string | null };

const toFileRef = (value: unknown): FalFileRef | null => {
  if (typeof value === 'string' && value) return { url: value, contentType: null, fileName: null };
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.url !== 'string' || !v.url) return null;
  return {
    url: v.url,
    contentType: typeof v.content_type === 'string' ? v.content_type : null,
    fileName: typeof v.file_name === 'string' ? v.file_name : null,
  };
};

/** Queue results sometimes arrive wrapped in `data` / `output`. */
const unwrap = (output: unknown): Record<string, unknown> | null => {
  if (!output || typeof output !== 'object') return null;
  const o = output as Record<string, unknown>;
  if (o.target || o.audio || o.residual) return o;
  for (const key of ['data', 'output', 'result']) {
    if (o[key] && typeof o[key] === 'object') return unwrap(o[key]);
  }
  return o;
};

export type SamAudioResult = { target: FalFileRef; residual: FalFileRef | null; duration: number | null; sampleRate: number | null };

/** Output: { target: File, residual: File, duration: number, sample_rate?: number }. */
export const parseSamAudioOutput = (output: unknown): SamAudioResult => {
  const o = unwrap(output);
  const target = toFileRef(o?.target);
  if (!target) throw new Error('SAM Audio hat keine getrennte Spur geliefert.');
  return {
    target,
    residual: toFileRef(o?.residual),
    duration: finite(o?.duration) && (o!.duration as number) > 0 ? (o!.duration as number) : null,
    sampleRate: finite(o?.sample_rate) ? (o!.sample_rate as number) : null,
  };
};

/* ─── Mirelo SFX ─── */

export type MireloSfxOptions = {
  textPrompt?: string;
  startOffset?: number;
  duration?: number;
  numSamples?: number;
  seed?: number;
};

/** Request body for mirelo-ai/sfx-v1.5/video-to-audio: duration 1–10 s (default 10), 2–8 samples (default 2). */
export const buildMireloSfxInput = (videoUrl: string, opts: MireloSfxOptions = {}): Record<string, unknown> => {
  if (!videoUrl) throw new Error('Mirelo SFX: video_url fehlt.');
  if (videoUrl.length > 2083) throw new Error('Mirelo SFX braucht eine Video-URL (max. 2083 Zeichen), keine data-URL.');
  const input: Record<string, unknown> = { video_url: videoUrl };
  const prompt = typeof opts.textPrompt === 'string' ? opts.textPrompt.trim() : '';
  if (prompt) input.text_prompt = prompt;
  if (finite(opts.startOffset) && opts.startOffset > 0) input.start_offset = Math.round(opts.startOffset * 1000) / 1000;
  input.duration = finite(opts.duration) ? clamp(Math.round(opts.duration * 100) / 100, 1, 10) : 10;
  input.num_samples = finite(opts.numSamples) ? clamp(Math.round(opts.numSamples), 2, 8) : 2;
  if (finite(opts.seed) && opts.seed >= 1) input.seed = Math.round(opts.seed);
  return input;
};

/** Output: { model: "sfx-1.5", audio: Audio[] }. */
export const parseMireloSfxOutput = (output: unknown): FalFileRef[] => {
  const o = unwrap(output);
  const list = Array.isArray(o?.audio) ? o!.audio as unknown[] : o?.audio ? [o.audio] : [];
  return list.map(toFileRef).filter((ref): ref is FalFileRef => ref !== null);
};

/* ─── Files ─── */

const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|avi|webm|mpg|mpeg)$/i;
const AUDIO_EXT = /\.(wav|mp3|flac|ogg|oga|m4a|aac|aif|aiff|opus)$/i;

const pathOf = (url: string) => {
  const clean = url.split(/[?#]/)[0];
  return clean.startsWith('data:') ? '' : clean;
};

/** Video by MIME type, else by file extension (.webm counts as video only via MIME video/webm). */
export const isVideoSource = (mimeType: string | null | undefined, url?: string | null): boolean => {
  const mime = String(mimeType ?? '').toLowerCase();
  if (mime.startsWith('video/')) return true;
  if (mime.startsWith('audio/')) return false;
  if (url?.startsWith('data:video/')) return true;
  const path = url ? pathOf(url) : '';
  return VIDEO_EXT.test(path) && !/\.webm$/i.test(path);
};

/** Whether fal can fetch the URL itself: public http(s) only, not localhost, blob:, file:, data:, app protocols. */
export const isPublicHttpUrl = (url: string | null | undefined): boolean => {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host === '0.0.0.0' || host === '[::1]' || host === '::1' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch {
    return false;
  }
};

export const audioExtensionFor = (ref: { contentType?: string | null; fileName?: string | null; url?: string | null }, fallback = 'wav'): string => {
  const fromName = (value?: string | null) => {
    const match = value ? pathOf(value).match(AUDIO_EXT) : null;
    return match ? match[1].toLowerCase() : null;
  };
  const named = fromName(ref.fileName) ?? fromName(ref.url);
  if (named) return named;
  const mime = String(ref.contentType ?? '').toLowerCase();
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('flac')) return 'flac';
  if (mime.includes('ogg')) return 'ogg';
  return fallback;
};

/** File-name slug for a prompt: "Sound effects!" → "sound_effects". */
export const promptSlug = (prompt: string, max = 32): string => {
  const slug = prompt.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return (slug || 'sound').slice(0, max).replace(/_+$/, '');
};
