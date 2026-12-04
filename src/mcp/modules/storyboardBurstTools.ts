/**
 * MCP tools: Storyboard › "Fill scene with Burst Frame". One start frame of a
 * scene becomes a 5-second burst of 20 continuity-locked compositions; the
 * video is split at its hard cuts into 20 stills (project media, provenance
 * "Burst Frame") and the agent/user picks which stills fill the scene's empty
 * frames or become new shots. Generation spends credits (confirm: true);
 * models, scenes, prompt preview, status, cancel and apply are free.
 */
import type { MediaItem, ShotPrompt, StoryBible } from '../../types';
import { guardPaidTools } from '../paidGuard.ts';
import { getExtra, setExtra } from '../projectExtras.ts';
import { mediaInputSchema, pickMediaUrl } from '../mediaInput.ts';
import { createServiceLoader } from '../serviceLoader.ts';
import { numArg, registerStudioToolModule, type JsonSchema, type StudioToolContext, type StudioToolModule } from '../toolModules.ts';
import { splitScriptIntoScenes } from '../../utils/directorScenes.ts';
import { BURST_MODELS, DEFAULT_BURST_MODEL_ID, getBurstModel, nearestBurstDuration, type BurstModelProfile } from '../../services/burstModels.ts';
import {
  applyBurstStills,
  defaultBurstSource,
  listBurstScenes,
  sceneCoverageLines,
  sceneShots,
  shotFrameUrl,
  shotHasFrame,
  type BurstApplySelection,
  type BurstAssignment,
  type BurstStill,
} from '../../services/burstStoryboard.ts';
import {
  cancelBurstJob,
  getBurstJob,
  listBurstJobs,
  markBurstJobApplied,
  prepareBurstPrompt,
  startBurstSceneJob,
  waitForBurstJob,
  type BurstJob,
  type BurstJobDeps,
  type BurstSceneRequest,
} from '../../services/burstStoryboardJobs.ts';
import type { BurstLighting, BurstSubjectKind } from '../../services/burstFrame.ts';

type BurstServices = {
  /** Real job dependencies; `addMedia` goes to the media bin. */
  createDeps: (addMedia: (items: MediaItem[]) => void) => BurstJobDeps;
  keyStatus: (model: BurstModelProfile) => { ready: boolean; hint?: string };
};

export const storyboardBurstServices = createServiceLoader<BurstServices>(async () => {
  const [runtime, runner] = await Promise.all([import('../../services/burstStoryboardRuntime.ts'), import('../../services/burstModelRunner.ts')]);
  return { createDeps: runtime.createBrowserBurstDeps, keyStatus: runner.burstModelKeyStatus };
});

const shotsOf = (ctx: StudioToolContext): ShotPrompt[] => getExtra(ctx, 'shotPrompts') ?? [];
const scriptScenes = (ctx: StudioToolContext) => splitScriptIntoScenes((getExtra(ctx, 'storyBible') as StoryBible | undefined)?.script || '');

const sceneArg = (args: Record<string, unknown>) => {
  const scene = numArg(args, 'sceneNumber');
  if (!Number.isInteger(scene) || scene < 1) throw new Error('sceneNumber must be a positive integer.');
  return scene;
};

/** Source frame: explicit url/path/media id, a shot of the scene, or the scene's establishing/first framed shot. */
const resolveSource = (ctx: StudioToolContext, args: Record<string, unknown>, sceneNumber: number) => {
  const shots = shotsOf(ctx);
  const explicit = pickMediaUrl(ctx, args, 'source');
  if (explicit) return { url: explicit, sourceShot: null as number | null };
  if (args.sourceShot !== undefined) {
    const number = numArg(args, 'sourceShot');
    const shot = shots.find((entry) => entry.shot === number);
    if (!shot) throw new Error(`Shot ${number} not found.`);
    if (Number(shot.sceneNumber) !== sceneNumber) throw new Error(`Shot ${number} is not in scene ${sceneNumber}.`);
    const url = shotFrameUrl(shot);
    if (!url) throw new Error(`Shot ${number} has no frame yet.`);
    return { url, sourceShot: shot.shot };
  }
  const fallback = defaultBurstSource(shots, sceneNumber);
  const url = fallback ? shotFrameUrl(fallback) : null;
  if (!fallback || !url) throw new Error(`No shot of scene ${sceneNumber} has a frame yet. Generate the establishing frame first, or pass sourceUrl/sourceMediaId.`);
  return { url, sourceShot: fallback.shot };
};

const buildRequest = (ctx: StudioToolContext, args: Record<string, unknown>): BurstSceneRequest => {
  const sceneNumber = sceneArg(args);
  const shots = shotsOf(ctx);
  if (!sceneShots(shots, sceneNumber).length && !scriptScenes(ctx).some((scene) => scene.sceneNumber === sceneNumber)) throw new Error(`Scene ${sceneNumber} not found (no storyboard shots, not in the script).`);
  const modelId = typeof args.modelId === 'string' && args.modelId.trim() ? args.modelId.trim() : DEFAULT_BURST_MODEL_ID;
  if (!getBurstModel(modelId)) throw new Error(`Unknown Burst Frame model "${modelId}". See storyboard_burst_models.`);
  const source = resolveSource(ctx, args, sceneNumber);
  const script = scriptScenes(ctx).find((scene) => scene.sceneNumber === sceneNumber);
  const first = sceneShots(shots, sceneNumber)[0];
  return {
    sceneNumber,
    sceneSlugline: first?.sceneSlugline || script?.slugline,
    sceneText: script?.text,
    sourceShot: source.sourceShot,
    sourceUrl: source.url,
    modelId: getBurstModel(modelId)!.id,
    plannedLines: sceneCoverageLines(shots, sceneNumber, source.sourceShot),
    subjectKind: args.subjectKind as BurstSubjectKind | undefined,
    lighting: args.lighting as BurstLighting | undefined,
    continuity: typeof args.continuity === 'string' ? args.continuity : undefined,
    style: typeof args.style === 'string' ? args.style : undefined,
    shots: Array.isArray(args.shots) ? (args.shots as unknown[]).map(String) : undefined,
    analyze: args.analyze !== false,
    promptOverride: typeof args.prompt === 'string' ? args.prompt : undefined,
  };
};

const jobView = (job: BurstJob, includeUrls = false) => ({
  jobId: job.id,
  sceneNumber: job.sceneNumber,
  sourceShot: job.sourceShot,
  model: { id: job.modelId, label: job.modelLabel },
  status: job.status,
  message: job.message,
  settings: { durationSeconds: job.params.durationSeconds, secondsPerShot: job.params.secondsPerShot, aspectRatio: job.params.aspectRatio, audio: false, promptLimit: job.params.promptLimit ?? null },
  promptFormat: job.promptFormat,
  promptLength: job.prompt.length,
  check: job.check,
  warnings: job.warnings,
  error: job.error ?? null,
  videoMediaId: job.videoMediaId ?? null,
  split: job.split ? { method: job.split.method, cutsFound: job.split.cuts.length, expectedCuts: job.split.expectedCuts, note: job.split.note } : null,
  stills: job.stills.map((still) => ({ still: still.index, time: Number(still.time.toFixed(3)), label: still.label, line: still.line, mediaId: still.mediaId, ...(includeUrls ? { url: still.url } : {}) })),
  applied: Boolean(job.appliedAt),
});

/** Stills of a job: from memory, or rebuilt from media bin items with Burst Frame provenance (after a reload). */
const stillsFor = (ctx: StudioToolContext, jobId: string): { stills: BurstStill[]; sceneNumber?: number; sourceShot?: number | null; modelLabel?: string } => {
  const job = getBurstJob(jobId);
  if (job) {
    if (job.status !== 'ready') throw new Error(`Burst job ${jobId} is ${job.status}${job.status === 'failed' ? `: ${job.error}` : ''}; stills are not ready.`);
    return { stills: job.stills, sceneNumber: job.sceneNumber, sourceShot: job.sourceShot, modelLabel: job.modelLabel };
  }
  const items = ctx.getState().mediaItems.filter((item) => item.provenance?.kind === 'burst-frame' && item.provenance.jobId === jobId && item.provenance.stillIndex);
  if (!items.length) throw new Error(`Burst job ${jobId} not found.`);
  const first = items[0].provenance!;
  return {
    stills: items.map((item) => ({ index: item.provenance!.stillIndex!, time: item.provenance!.time ?? 0, url: item.url, mediaId: item.id, line: item.provenance!.shotLine || item.prompt || '' })),
    sceneNumber: first.sceneNumber,
    sourceShot: first.sourceShot,
    modelLabel: getBurstModel(first.modelId)?.label,
  };
};

const intList = (value: unknown): number[] | undefined => (Array.isArray(value) ? value.map(Number).filter((n) => Number.isInteger(n)) : undefined);

const SOURCE_PROPS: Record<string, JsonSchema> = {
  sourceShot: { type: 'number', description: 'Storyboard shot number of the scene whose frame is the start frame (default: the establishing/first shot with a frame).' },
  ...mediaInputSchema('source', 'Start frame instead of a shot frame (e.g. a reference image of the scene)'),
};
const PROMPT_PROPS: Record<string, JsonSchema> = {
  modelId: { type: 'string', enum: BURST_MODELS.map((model) => model.id), description: `Start-frame video model (default ${DEFAULT_BURST_MODEL_ID}). MiniMax models get the compact 2000-character format and their nearest valid length.` },
  subjectKind: { type: 'string', enum: ['person', 'object', 'animal', 'landscape', 'architecture'] },
  lighting: { type: 'string', enum: ['continuous', 'time-of-day'] },
  continuity: { type: 'string', description: "Completes 'Preserve exactly the same …' (subject, wardrobe, props, set). Without it and with analyze, Gemini describes the start frame." },
  style: { type: 'string', description: 'Light, palette, texture, lens.' },
  shots: { type: 'array', items: { type: 'string' }, description: 'Custom list of 20 camera setups (default: the scene coverage + missing coverage).' },
};

export const STORYBOARD_BURST_TOOL_MODULE: StudioToolModule = guardPaidTools({
  id: 'storyboard_burst',
  label: 'Storyboard: Burst Frame per scene',
  tools: [
    {
      name: 'storyboard_burst_models',
      description: 'List the start-frame video models that can render a Burst Frame: burst length on that model (5 s or the nearest valid length), aspect ratios, prompt limit, rough cost and whether the provider key is set.',
      parameters: { type: 'object', properties: {} },
      handler: async () => {
        let keyStatus: BurstServices['keyStatus'] | null = null;
        try { keyStatus = (await storyboardBurstServices.get()).keyStatus; } catch { keyStatus = null; }
        return {
          defaultModelId: DEFAULT_BURST_MODEL_ID,
          models: BURST_MODELS.map((model) => {
            const durationSeconds = nearestBurstDuration(model.durations);
            const key = keyStatus ? keyStatus(model) : null;
            return {
              id: model.id, label: model.label, provider: model.provider, family: model.family,
              burstSeconds: durationSeconds, secondsPerShot: Number((durationSeconds / 20).toFixed(3)), aspectRatios: model.aspectRatios,
              promptLimit: model.promptLimit ?? null, estimatedUsd: model.usdPerSecond ? Math.round(model.usdPerSecond * durationSeconds * 100) / 100 : null,
              keyReady: key ? key.ready : null, keyHint: key?.hint ?? null, note: model.note ?? null,
            };
          }),
        };
      },
    },
    {
      name: 'storyboard_burst_scenes',
      description: 'Scenes of the storyboard for Burst Frame: shot count, empty frames, the default source shot (establishing/first framed shot) and the planned coverage lines.',
      parameters: { type: 'object', properties: {} },
      handler: (_args, ctx) => {
        const shots = shotsOf(ctx);
        return {
          scenes: listBurstScenes(shots, scriptScenes(ctx)).map((scene) => {
            const source = defaultBurstSource(shots, scene.sceneNumber);
            return {
              ...scene,
              defaultSourceShot: source?.shot ?? null,
              shots: sceneShots(shots, scene.sceneNumber).map((shot) => ({ shot: shot.shot, label: shot.shotLabel ?? null, hasFrame: shotHasFrame(shot), description: shot.description?.slice(0, 120) ?? '' })),
            };
          }),
        };
      },
    },
    {
      name: 'storyboard_burst_prepare',
      description: 'Preview the Burst Frame for a scene without spending credits: resolved source frame, model settings (length, aspect, audio off, prompt limit), the 20-shot prompt built from the scene coverage, and the specification check. No image analysis here (that runs inside storyboard_burst_scene).',
      parameters: { type: 'object', properties: { sceneNumber: { type: 'number' }, ...SOURCE_PROPS, ...PROMPT_PROPS }, required: ['sceneNumber'] },
      handler: (args, ctx) => {
        const request = buildRequest(ctx, args);
        const prepared = prepareBurstPrompt(request);
        return {
          sceneNumber: request.sceneNumber,
          sourceShot: request.sourceShot,
          model: { id: prepared.model.id, label: prepared.model.label },
          settings: { durationSeconds: prepared.params.durationSeconds, secondsPerShot: prepared.params.secondsPerShot, aspectRatio: prepared.params.aspectRatio, audio: false, promptLimit: prepared.params.promptLimit ?? null },
          estimatedUsd: prepared.params.estimatedUsd ?? null,
          plannedCoverage: request.plannedLines,
          promptFormat: prepared.format,
          promptLength: prepared.prompt.length,
          prompt: prepared.prompt,
          check: prepared.check,
        };
      },
    },
    {
      name: 'storyboard_burst_scene',
      description: 'Fill a scene with Burst Frame: starts a background job that analyses the start frame (Gemini, unless continuity is given or analyze: false), builds the scene-aware 20-shot prompt, renders the burst (5 s or nearest valid length, audio off, aspect of the start frame) with the chosen model, splits it at the hard cuts (fixed slicing if the cut count is wrong) and saves video + 20 stills to the media bin. Returns jobId; poll storyboard_burst_status, then pick stills with storyboard_burst_apply. Shots are never changed by this tool.',
      writes: true,
      cost: 'paid',
      parameters: {
        type: 'object',
        properties: {
          sceneNumber: { type: 'number' },
          ...SOURCE_PROPS,
          ...PROMPT_PROPS,
          analyze: { type: 'boolean', description: 'Describe the start frame with Gemini first (default true when continuity is not given).' },
          prompt: { type: 'string', description: 'Send this edited burst prompt verbatim (checked against the model limit).' },
          wait: { type: 'boolean', description: 'Wait until the stills are ready (default false).' },
        },
        required: ['sceneNumber'],
      },
      handler: async (args, ctx) => {
        const request = buildRequest(ctx, args);
        const deps = (await storyboardBurstServices.get()).createDeps((items) => items.forEach((item) => ctx.actions.addMediaItem(item)));
        const job = startBurstSceneJob(request, deps);
        if (args.wait === true) return jobView(await waitForBurstJob(job.id));
        return jobView(job);
      },
    },
    {
      name: 'storyboard_burst_status',
      description: 'Status of Burst Frame jobs (all, or one jobId): step, message, settings, warnings, split method (detected cuts or fixed slicing) and, when ready, the 20 stills with label ("[07] medium close-up from camera-left"), shot-list line and media bin id.',
      parameters: { type: 'object', properties: { jobId: { type: 'string' }, includeUrls: { type: 'boolean', description: 'Include still image URLs (large data URLs).' } } },
      handler: (args) => {
        if (typeof args.jobId === 'string' && args.jobId) {
          const job = getBurstJob(args.jobId);
          if (!job) throw new Error(`Burst job ${args.jobId} not found.`);
          return jobView(job, args.includeUrls === true);
        }
        return { jobs: listBurstJobs().map((job) => jobView(job, false)) };
      },
    },
    {
      name: 'storyboard_burst_cancel',
      description: 'Cancel a running Burst Frame job. A provider request already submitted may still finish and be billed; its result is discarded.',
      writes: true,
      parameters: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'] },
      handler: (args) => {
        const job = cancelBurstJob(String(args.jobId));
        if (!job) throw new Error(`Burst job ${String(args.jobId)} not found.`);
        return jobView(job);
      },
    },
    {
      name: 'storyboard_burst_apply',
      description: "Put chosen burst stills into the scene. fillEmpty: still numbers that fill the scene's empty frames in order. assignments: explicit {still, shot}; a shot that already has a frame needs replace: true (the old frame stays a version). createShots: still numbers that become new shots after the scene's last shot, named from the shot-list line. Nothing else changes.",
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          jobId: { type: 'string' },
          fillEmpty: { type: 'array', items: { type: 'number' } },
          assignments: { type: 'array', items: { type: 'object', properties: { still: { type: 'number' }, shot: { type: 'number' }, replace: { type: 'boolean' } }, required: ['still', 'shot'] } },
          createShots: { type: 'array', items: { type: 'number' } },
        },
        required: ['jobId'],
      },
      handler: (args, ctx) => {
        const jobId = String(args.jobId);
        const source = stillsFor(ctx, jobId);
        if (!source.sceneNumber) throw new Error(`Burst job ${jobId} has no scene.`);
        const assignments = Array.isArray(args.assignments)
          ? (args.assignments as Array<Record<string, unknown>>).map((entry): BurstAssignment => ({ still: Number(entry.still), shot: Number(entry.shot), replace: entry.replace === true }))
          : undefined;
        const selection: BurstApplySelection = { fillEmpty: intList(args.fillEmpty), assignments, createShots: intList(args.createShots) };
        if (!selection.fillEmpty?.length && !selection.assignments?.length && !selection.createShots?.length) throw new Error('Choose stills: fillEmpty, assignments or createShots.');
        const result = applyBurstStills(shotsOf(ctx), source.sceneNumber, source.stills, selection, { modelLabel: source.modelLabel, sourceShot: source.sourceShot, jobId });
        if (result.changes.length) {
          setExtra(ctx, 'shotPrompts', result.shotPrompts);
          markBurstJobApplied(jobId);
        }
        return { sceneNumber: source.sceneNumber, changes: result.changes, skipped: result.skipped };
      },
    },
  ],
});

registerStudioToolModule(STORYBOARD_BURST_TOOL_MODULE);
