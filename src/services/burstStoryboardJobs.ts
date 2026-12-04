/**
 * Background jobs for "Fill scene with Burst Frame": analyse the start frame
 * (optional), build the scene-aware burst prompt for the chosen model,
 * generate the burst video, split it into 20 stills, save video and stills
 * as project media with provenance "Burst Frame". The stills then wait for
 * the user's choice (applyBurstStills) — a job never touches shots itself.
 *
 * Provider calls, image loading and frame extraction are injected (`deps`),
 * so the Storyboard panel, the MCP tools and the tests share this flow.
 * Cancel stops the job at the next step and discards the result; a provider
 * request already submitted can still finish on the provider side.
 */
import type { MediaItem } from '../types';
import { buildSceneBurstAnalysisInstruction, burstShotLines, checkBurstFramePrompt, parseBurstAnalysis, type BurstCheck, type BurstLighting, type BurstPromptFormat, type BurstSubjectKind } from './burstFrame.ts';
import { buildBurstPromptForModel, getBurstModel, resolveBurstParams, type BurstParams } from './burstModels.ts';
import { BURST_PROVENANCE, buildSceneBurstShots, burstShotNaming, type BurstStill } from './burstStoryboard.ts';
import type { BurstSplit } from './burstCuts.ts';

export type BurstJobStatus = 'analyzing' | 'generating' | 'splitting' | 'ready' | 'failed' | 'cancelled';

export type BurstSceneRequest = {
  sceneNumber: number;
  sceneSlugline?: string;
  sceneText?: string;
  /** Storyboard shot whose frame is the start frame (null for another reference image). */
  sourceShot?: number | null;
  sourceUrl: string;
  modelId: string;
  /** The scene's planned coverage, camera-only (sceneCoverageLines). */
  plannedLines?: string[];
  subjectKind?: BurstSubjectKind;
  lighting?: BurstLighting;
  /** Continuity/style/shots from the user; without continuity and with analyze, Gemini fills them. */
  continuity?: string;
  style?: string;
  shots?: string[];
  analyze?: boolean;
  /** A prompt the user edited by hand (checked, sent verbatim). */
  promptOverride?: string;
};

export type BurstJobStill = BurstStill & { label: string };

export type BurstJob = {
  id: string;
  sceneNumber: number;
  sceneSlugline?: string;
  sourceShot: number | null;
  sourceUrl: string;
  modelId: string;
  modelLabel: string;
  status: BurstJobStatus;
  message: string;
  params: BurstParams;
  prompt: string;
  promptFormat: BurstPromptFormat | 'custom';
  promptTrimmed: boolean;
  check: BurstCheck;
  shotLines: string[];
  videoUrl?: string;
  videoMediaId?: string;
  split?: Pick<BurstSplit, 'method' | 'cuts' | 'expectedCuts' | 'note'>;
  stills: BurstJobStill[];
  warnings: string[];
  error?: string;
  createdAt: number;
  updatedAt: number;
  /** Set once stills were applied to the storyboard. */
  appliedAt?: number;
};

export type BurstImagePayload = { base64: string; mimeType: string; width?: number; height?: number };

export type BurstJobDeps = {
  loadImage: (url: string) => Promise<BurstImagePayload>;
  /** Vision analysis (Gemini); returns the raw model text. */
  analyze?: (instruction: string, image: BurstImagePayload) => Promise<string>;
  generate: (modelId: string, prompt: string, image: BurstImagePayload, params: BurstParams, onStatus: (message: string) => void) => Promise<MediaItem>;
  split: (videoUrl: string, options: { durationSeconds: number; shotCount: number }) => Promise<{ split: BurstSplit; stills: Array<{ index: number; time: number; url: string }> }>;
  addMedia: (items: MediaItem[]) => void;
  /** Activity center entry; returns handlers to report progress. */
  track?: (label: string, cancel: () => void) => { update: (message: string) => void; complete: (message?: string) => void; fail: (error: unknown) => void; cancelled: () => void };
};

const jobs = new Map<string, BurstJob>();
const cancelled = new Set<string>();
const trackers = new Map<string, ReturnType<NonNullable<BurstJobDeps['track']>>>();
const listeners = new Set<(jobs: BurstJob[]) => void>();
let counter = 0;

const snapshot = () => [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
const emit = () => listeners.forEach((listener) => { try { listener(snapshot()); } catch { /* listener errors stay local */ } });
const patch = (id: string, next: Partial<BurstJob>) => {
  const job = jobs.get(id);
  if (!job) return;
  jobs.set(id, { ...job, ...next, updatedAt: Date.now() });
  emit();
};

export const listBurstJobs = () => snapshot();
export const getBurstJob = (id: string) => jobs.get(id) ?? null;
export const subscribeBurstJobs = (listener: (jobs: BurstJob[]) => void) => {
  listeners.add(listener);
  listener(snapshot());
  return () => { listeners.delete(listener); };
};
export const markBurstJobApplied = (id: string) => patch(id, { appliedAt: Date.now() });
/** Tests only. */
export const resetBurstJobs = () => { jobs.clear(); cancelled.clear(); trackers.clear(); emit(); };

class BurstCancelled extends Error {}

export function cancelBurstJob(id: string): BurstJob | null {
  const job = jobs.get(id);
  if (!job) return null;
  if (job.status === 'ready' || job.status === 'failed' || job.status === 'cancelled') return job;
  cancelled.add(id);
  trackers.get(id)?.cancelled();
  trackers.delete(id);
  patch(id, { status: 'cancelled', message: 'Cancelled. A provider request already sent may still finish and be billed; its result is discarded.' });
  return jobs.get(id) ?? null;
}

/** The prompt a request would send, without spending anything (used for preview and by the job). */
export function prepareBurstPrompt(request: Omit<BurstSceneRequest, 'sourceUrl'> & { width?: number; height?: number }, analysis?: { continuity: string; style: string; shots?: string[]; subjectKind?: BurstSubjectKind }) {
  const model = getBurstModel(request.modelId);
  if (!model) throw new Error(`Unknown Burst Frame model "${request.modelId}".`);
  const subjectKind = analysis?.subjectKind ?? request.subjectKind ?? 'person';
  const shots = request.shots?.length ? request.shots : analysis?.shots ?? buildSceneBurstShots(request.plannedLines ?? [], subjectKind);
  const continuity = request.continuity?.trim() || analysis?.continuity || '';
  const style = request.style?.trim() || analysis?.style || '';
  const source = { width: request.width, height: request.height };
  if (request.promptOverride?.trim()) {
    const params = resolveBurstParams(model.id, source);
    const prompt = request.promptOverride.trim();
    return { model, params, prompt, format: 'custom' as const, trimmed: false, check: checkBurstFramePrompt(prompt, { maxChars: params.promptLimit }) };
  }
  const fit = buildBurstPromptForModel(model.id, { continuity, style, shots, subjectKind, lighting: request.lighting }, source);
  return { model, params: fit.params, prompt: fit.prompt, format: fit.format, trimmed: fit.trimmed, check: checkBurstFramePrompt(fit.prompt, { maxChars: fit.params.promptLimit }) };
}

/** Starts a job and returns it at once; progress arrives through subscribeBurstJobs / getBurstJob. */
export function startBurstSceneJob(request: BurstSceneRequest, deps: BurstJobDeps): BurstJob {
  const model = getBurstModel(request.modelId);
  if (!model) throw new Error(`Unknown Burst Frame model "${request.modelId}".`);
  if (!request.sourceUrl) throw new Error('A source frame is required (a shot frame or reference image of the scene).');
  const preview = prepareBurstPrompt(request);
  const id = `burst-${Date.now().toString(36)}-${(counter += 1).toString(36)}`;
  const now = Date.now();
  const job: BurstJob = {
    id,
    sceneNumber: request.sceneNumber,
    sceneSlugline: request.sceneSlugline,
    sourceShot: request.sourceShot ?? null,
    sourceUrl: request.sourceUrl,
    modelId: model.id,
    modelLabel: model.label,
    status: request.analyze && deps.analyze && !request.continuity ? 'analyzing' : 'generating',
    message: 'Starting…',
    params: preview.params,
    prompt: preview.prompt,
    promptFormat: preview.format,
    promptTrimmed: preview.trimmed,
    check: preview.check,
    shotLines: burstShotLines(preview.prompt).map((entry) => entry.text),
    stills: [],
    warnings: [],
    createdAt: now,
    updatedAt: now,
  };
  jobs.set(id, job);
  emit();
  const tracker = deps.track?.(`Burst Frame · scene ${request.sceneNumber}`, () => { cancelBurstJob(id); });
  if (tracker) trackers.set(id, tracker);
  void runJob(id, request, deps, tracker).catch(() => { /* recorded on the job */ });
  return job;
}

async function runJob(id: string, request: BurstSceneRequest, deps: BurstJobDeps, tracker: ReturnType<NonNullable<BurstJobDeps['track']>> | undefined) {
  const guard = () => { if (cancelled.has(id)) throw new BurstCancelled(); };
  const say = (message: string, status?: BurstJobStatus) => {
    if (cancelled.has(id)) return;
    patch(id, { message, ...(status ? { status } : {}) });
    tracker?.update(message);
  };
  const warnings: string[] = [];
  try {
    const image = await deps.loadImage(request.sourceUrl);
    guard();
    let analysis: Parameters<typeof prepareBurstPrompt>[1];
    if (request.analyze && deps.analyze && !request.continuity) {
      say('Analysing the start frame…', 'analyzing');
      try {
        const instruction = buildSceneBurstAnalysisInstruction({ slugline: request.sceneSlugline, text: request.sceneText, plannedShots: request.plannedLines });
        const parsed = parseBurstAnalysis(await deps.analyze(instruction, image));
        if (parsed) analysis = { continuity: parsed.continuity, style: parsed.style, shots: parsed.shots, subjectKind: parsed.subjectKind };
        else warnings.push('Image analysis returned no usable result; used the scene coverage list and default continuity text.');
      } catch (error) {
        warnings.push(`Image analysis failed (${error instanceof Error ? error.message : String(error)}); used the scene coverage list.`);
      }
      guard();
    }
    const prepared = prepareBurstPrompt({ ...request, width: image.width, height: image.height }, analysis);
    if (prepared.params.promptLimit && prepared.prompt.length > prepared.params.promptLimit) {
      throw new Error(`The prompt has ${prepared.prompt.length} characters; ${prepared.model.label} allows ${prepared.params.promptLimit}. Shorten it or let the app build it.`);
    }
    if (prepared.format === 'custom' && !prepared.check.ok) warnings.push(`Edited prompt: ${prepared.check.problems.join(' ')}`);
    if (prepared.trimmed) warnings.push(`Continuity/style text was shortened to fit ${prepared.model.label}'s ${prepared.params.promptLimit}-character limit.`);
    if (prepared.params.durationSeconds !== 5) warnings.push(`${prepared.model.label} has no 5 s option: the burst runs ${prepared.params.durationSeconds} s (${Number(prepared.params.secondsPerShot.toFixed(3))} s per shot).`);
    patch(id, {
      params: prepared.params,
      prompt: prepared.prompt,
      promptFormat: prepared.format,
      promptTrimmed: prepared.trimmed,
      check: prepared.check,
      shotLines: burstShotLines(prepared.prompt).map((entry) => entry.text),
      warnings: [...warnings],
    });
    say(`Generating ${prepared.params.durationSeconds} s burst with ${prepared.model.label}…`, 'generating');
    const video = await deps.generate(prepared.model.id, prepared.prompt, image, prepared.params, (message) => say(message));
    guard();
    const videoMediaId = video.id || `${id}-video`;
    const videoItem: MediaItem = {
      ...video,
      id: videoMediaId,
      name: video.name || `burst_scene_${request.sceneNumber}.mp4`,
      generatedBy: `${BURST_PROVENANCE} (${prepared.model.label})`,
      prompt: prepared.prompt,
      analysisNotes: [...(video.analysisNotes || []), `${BURST_PROVENANCE}: scene ${request.sceneNumber}${request.sourceShot ? `, start frame from shot ${request.sourceShot}` : ''}`],
      provenance: { kind: 'burst-frame', jobId: id, sceneNumber: request.sceneNumber, sourceShot: request.sourceShot ?? null, modelId: prepared.model.id, prompt: prepared.prompt },
    };
    deps.addMedia([videoItem]);
    patch(id, { videoUrl: video.url, videoMediaId });
    say('Splitting the burst into 20 stills…', 'splitting');
    const durationSeconds = typeof video.duration === 'number' && video.duration > 0 ? video.duration : prepared.params.durationSeconds;
    const { split, stills: raw } = await deps.split(video.url, { durationSeconds, shotCount: prepared.params.shotCount });
    guard();
    if (split.method === 'fixed') warnings.push(split.note);
    const lines = burstShotLines(prepared.prompt).map((entry) => entry.text);
    const stills: BurstJobStill[] = raw.map((still) => {
      const line = lines[still.index - 1] || `Shot ${still.index}`;
      const nn = String(still.index).padStart(2, '0');
      return { ...still, line, label: burstShotNaming(still.index, line).label, mediaId: `${id}-still-${nn}` };
    });
    deps.addMedia(stills.map((still) => ({
      id: still.mediaId!,
      name: `burst_scene${request.sceneNumber}_${String(still.index).padStart(2, '0')}.jpg`,
      type: 'image',
      url: still.url,
      source: 'generated',
      generatedBy: `${BURST_PROVENANCE} (${prepared.model.label})`,
      prompt: still.line,
      analysisNotes: [`${BURST_PROVENANCE}: still ${still.label} at ${still.time.toFixed(2)} s of ${videoItem.name}${request.sourceShot ? `, source shot ${request.sourceShot}` : ''}`],
      provenance: { kind: 'burst-frame', jobId: id, sceneNumber: request.sceneNumber, sourceShot: request.sourceShot ?? null, modelId: prepared.model.id, stillIndex: still.index, time: still.time, shotLine: still.line, videoMediaId },
    } satisfies MediaItem)));
    patch(id, { stills, split: { method: split.method, cuts: split.cuts, expectedCuts: split.expectedCuts, note: split.note }, warnings: [...warnings], status: 'ready', message: `${stills.length} stills ready (${split.method === 'detected' ? 'cuts detected' : 'fixed slicing'}). Pick which stills fill the scene.` });
    tracker?.complete(`${stills.length} stills ready`);
    trackers.delete(id);
  } catch (error) {
    if (error instanceof BurstCancelled || cancelled.has(id)) return;
    const message = error instanceof Error ? error.message : String(error);
    patch(id, { status: 'failed', error: message, message, warnings: [...warnings] });
    tracker?.fail(error);
    trackers.delete(id);
  }
}

/** Wait until a job leaves its running states (tests and MCP "wait" option). */
export function waitForBurstJob(id: string, timeoutMs = 10 * 60 * 1000): Promise<BurstJob> {
  return new Promise((resolve, reject) => {
    const done = (job: BurstJob | null | undefined) => job && (job.status === 'ready' || job.status === 'failed' || job.status === 'cancelled');
    const current = jobs.get(id);
    if (!current) { reject(new Error(`Burst job ${id} not found.`)); return; }
    if (done(current)) { resolve(current); return; }
    const timer = setTimeout(() => { unsubscribe(); reject(new Error(`Burst job ${id} is still running.`)); }, timeoutMs);
    const unsubscribe = subscribeBurstJobs(() => {
      const job = jobs.get(id);
      if (done(job)) { clearTimeout(timer); unsubscribe(); resolve(job!); }
    });
  });
}
