/**
 * MCP tools: 360° / VR. Reframe of equirectangular clips (360° Reframe
 * effect, keyframeable view), view maths and Spherical Video V2 metadata for
 * exported MP4/MOV files.
 */
import { createFxInstance, resolveParams } from '../../fx/registry.ts';
import { clipLocalTime, fxTrackKey, getTrackPoints, setValueAtTime } from '../../fx/clipAnimation.ts';
import { VR360_REFRAME, VR360_REFRAME_ID, reframeSettings } from '../../fx/effects/vr360Reframe/index.ts';
import type { FxInstance } from '../../fx/types.ts';
import type { TimelineClip } from '../../types.ts';
import { VR_OUTPUT_ASPECTS, VR_PROJECTIONS, VR_STEREO_LAYOUTS, lookAtEquirect } from '../../vr/sphere.ts';
import { injectSphericalMetadata, readSphericalMetadata, type SphericalStereoMode } from '../../vr/sphericalMetadata.ts';
import { findClip, numArg, registerStudioToolModule, str, type StudioToolModule } from '../toolModules.ts';

const VIEW_PARAMS = ['yaw', 'pitch', 'roll', 'fov'] as const;
const STEREO_MODES: SphericalStereoMode[] = ['mono', 'top-bottom', 'left-right'];

const reframeOf = (clip: TimelineClip, instanceId?: unknown): FxInstance => {
  const stack = clip.fxStack ?? [];
  const instance = typeof instanceId === 'string' && instanceId
    ? stack.find((entry) => entry.id === instanceId)
    : stack.find((entry) => entry.effectId === VR360_REFRAME_ID);
  if (!instance || instance.effectId !== VR360_REFRAME_ID) throw new Error(`No 360° Reframe on clip ${clip.id} (add one with vr_reframe_add).`);
  return instance;
};

const choiceIndex = (value: unknown, options: readonly string[], name: string): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return Math.min(options.length - 1, Math.max(0, Math.round(value)));
  const index = options.findIndex((option) => option.toLowerCase() === String(value).toLowerCase());
  if (index < 0) throw new Error(`${name} must be one of ${options.join(', ')}.`);
  return index;
};

const viewArgs = (args: Record<string, unknown>) => {
  const out: Partial<Record<(typeof VIEW_PARAMS)[number], number>> = {};
  for (const key of VIEW_PARAMS) if (typeof args[key] === 'number' && Number.isFinite(args[key])) out[key] = args[key] as number;
  return out;
};

const describe = (clip: TimelineClip, instance: FxInstance) => ({
  clipId: clip.id,
  instanceId: instance.id,
  settings: reframeSettings(resolveParams(instance)),
  projection: VR_PROJECTIONS[reframeSettings(resolveParams(instance)).projection],
  keyframes: Object.fromEntries(VIEW_PARAMS.map((key) => [key, getTrackPoints(clip, fxTrackKey(instance.id, key)).map(({ time, value, easing }) => ({ time, value, easing }))])),
});

type FileApi = {
  readFile?: (payload: { filePath: string }) => Promise<Uint8Array>;
  writeProjectFile?: (payload: { folderPath: string; relativePath: string; data: Uint8Array }) => Promise<{ ok: boolean }>;
};
const fileApi = (): FileApi | undefined => (globalThis as { window?: { electron?: { project?: FileApi } } }).window?.electron?.project;

const splitPath = (filePath: string) => {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return { folder: filePath.slice(0, index), name: filePath.slice(index + 1) };
};

export const VR_TOOL_MODULE: StudioToolModule = {
  id: 'vr',
  label: '360° / VR',
  tools: [
    {
      name: 'vr_reframe_add',
      description: 'Add the 360° Reframe effect to a clip with equirectangular (360°) footage: a virtual camera with yaw (right +), pitch (up +), roll and horizontal field of view, giving a flat shot. Optional preset (flat-16x9, scope-239, vertical-9x16, little-planet, fisheye-180, rotate-sphere), projection, outputAspect and stereoLayout.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          clipId: { type: 'string' },
          preset: { type: 'string', enum: (VR360_REFRAME.presets ?? []).map((preset) => preset.id) },
          yaw: { type: 'number', description: 'Degrees, right is positive.' },
          pitch: { type: 'number', description: 'Degrees, up is positive (−90 … 90).' },
          roll: { type: 'number' },
          fov: { type: 'number', description: 'Horizontal field of view in degrees (default 90).' },
          projection: { type: 'string', enum: [...VR_PROJECTIONS] },
          outputAspect: { type: 'string', enum: [...VR_OUTPUT_ASPECTS] },
          stereoLayout: { type: 'string', enum: [...VR_STEREO_LAYOUTS] },
          eye: { type: 'string', enum: ['Left', 'Right'] },
        },
      },
      handler: (args, ctx) => {
        const clip = findClip(ctx, args.clipId);
        const preset = typeof args.preset === 'string' ? VR360_REFRAME.presets?.find((entry) => entry.id === args.preset) : undefined;
        if (typeof args.preset === 'string' && !preset) throw new Error(`Unknown preset ${args.preset}.`);
        const overrides: Record<string, number> = { ...(preset?.values as Record<string, number> | undefined), ...viewArgs(args) };
        const projection = choiceIndex(args.projection, VR_PROJECTIONS, 'projection');
        const aspect = choiceIndex(args.outputAspect, VR_OUTPUT_ASPECTS, 'outputAspect');
        const layout = choiceIndex(args.stereoLayout, VR_STEREO_LAYOUTS, 'stereoLayout');
        const eye = choiceIndex(args.eye, ['Left', 'Right'], 'eye');
        if (projection !== undefined) overrides.projection = projection;
        if (aspect !== undefined) overrides.outputAspect = aspect;
        if (layout !== undefined) overrides.stereoLayout = layout;
        if (eye !== undefined) overrides.eye = eye;
        const instance = createFxInstance(VR360_REFRAME_ID, overrides);
        // Reframe first: everything after it (grade, film look) works on the flat picture.
        const next = { ...clip, fxStack: [instance, ...(clip.fxStack ?? [])] };
        ctx.actions.updateClip(next);
        return { ...describe(next, instance), message: '360° Reframe added as the first effect.' };
      },
    },
    {
      name: 'vr_reframe_get',
      description: 'Read the 360° Reframe of a clip: current settings and the yaw/pitch/roll/fov keyframes (clip-local seconds).',
      parameters: { type: 'object', properties: { clipId: { type: 'string' }, instanceId: { type: 'string' } } },
      handler: (args, ctx) => {
        const clip = findClip(ctx, args.clipId);
        return describe(clip, reframeOf(clip, args.instanceId));
      },
    },
    {
      name: 'vr_reframe_set_view',
      description: 'Aim the 360° Reframe. With `time` (clip-local seconds, or `timelineTime`) it writes keyframes for the given values, building a camera move; without, it sets constant values (only for params that are not animated). Pass u/v (0..1 in the equirect) instead of yaw/pitch to look at a point of the 360° image.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          clipId: { type: 'string' },
          instanceId: { type: 'string' },
          yaw: { type: 'number' },
          pitch: { type: 'number' },
          roll: { type: 'number' },
          fov: { type: 'number' },
          u: { type: 'number', minimum: 0, maximum: 1, description: 'Horizontal position in the 360° image (0 = left edge, 0.5 = straight ahead).' },
          v: { type: 'number', minimum: 0, maximum: 1, description: 'Vertical position (0 = top).' },
          time: { type: 'number', description: 'Clip-local seconds from the source in-point.' },
          timelineTime: { type: 'number', description: 'Timeline seconds (converted to clip-local time).' },
        },
      },
      handler: (args, ctx) => {
        const clip = findClip(ctx, args.clipId);
        const instance = reframeOf(clip, args.instanceId);
        const values = viewArgs(args);
        if (typeof args.u === 'number' || typeof args.v === 'number') {
          const target = lookAtEquirect(typeof args.u === 'number' ? args.u : 0.5, typeof args.v === 'number' ? args.v : 0.5);
          values.yaw = target.yaw;
          values.pitch = target.pitch;
        }
        if (Object.keys(values).length === 0) throw new Error('Pass yaw, pitch, roll, fov or u/v.');
        let time: number | null = null;
        if (typeof args.time === 'number') time = Math.max(0, numArg(args, 'time'));
        else if (typeof args.timelineTime === 'number') time = Math.max(0, clipLocalTime(clip, numArg(args, 'timelineTime')));
        let next: TimelineClip = clip;
        for (const [key, value] of Object.entries(values)) {
          const trackKey = fxTrackKey(instance.id, key);
          if (time === null) {
            if (getTrackPoints(next, trackKey).length) throw new Error(`${key} is animated: pass time (or timelineTime) to set a keyframe.`);
            next = setValueAtTime(next, trackKey, 0, value);
            continue;
          }
          const points = getTrackPoints(next, trackKey);
          next = points.length
            ? setValueAtTime(next, trackKey, time, value)
            : {
                ...next,
                fxStack: (next.fxStack ?? []).map((entry) => entry.id === instance.id
                  ? { ...entry, keyframes: { ...entry.keyframes, [key]: [{ id: `kf-${Date.now().toString(36)}-${key}`, time, value, easing: 'ease-in-out' as const }] } }
                  : entry),
              };
        }
        ctx.actions.updateClip(next);
        return { ...describe(next, reframeOf(next, instance.id)), keyed: time !== null, time };
      },
    },
    {
      name: 'vr_look_at',
      description: 'View maths only (no change): yaw/pitch that centre a point of a 360° image. Give u/v (0..1) or pixel x/y with the image width/height.',
      parameters: {
        type: 'object',
        properties: { u: { type: 'number' }, v: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
      },
      handler: (args) => {
        let u = typeof args.u === 'number' ? args.u : NaN;
        let v = typeof args.v === 'number' ? args.v : NaN;
        if (typeof args.x === 'number' && typeof args.width === 'number') u = (numArg(args, 'x') + 0.5) / numArg(args, 'width');
        if (typeof args.y === 'number' && typeof args.height === 'number') v = (numArg(args, 'y') + 0.5) / numArg(args, 'height');
        if (!Number.isFinite(u) || !Number.isFinite(v)) throw new Error('Pass u and v, or x/width and y/height.');
        return { u, v, ...lookAtEquirect(u, v) };
      },
    },
    {
      name: 'vr_spherical_metadata',
      description: 'Desktop app: write Spherical Video V2 metadata (360° equirectangular, mono / top-bottom / left-right stereo) into an exported MP4/MOV so YouTube, headset players and VLC show it as 360°. Writes a new file (default "<name>_360.<ext>" next to the input). With inspectOnly it just reads the current metadata.',
      writes: true,
      parameters: {
        type: 'object',
        properties: {
          inputPath: { type: 'string', description: 'Absolute path of the exported file.' },
          outputPath: { type: 'string', description: 'Absolute output path (must differ from the input).' },
          stereo: { type: 'string', enum: STEREO_MODES },
          yaw: { type: 'number', description: 'Initial view yaw in degrees.' },
          pitch: { type: 'number' },
          roll: { type: 'number' },
          inspectOnly: { type: 'boolean' },
        },
        required: ['inputPath'],
      },
      handler: async (args) => {
        const api = fileApi();
        if (!api?.readFile) throw new Error('Only available in the desktop app.');
        const inputPath = str(args, 'inputPath');
        const bytes = new Uint8Array(await api.readFile({ filePath: inputPath }));
        if (args.inspectOnly) return { inputPath, metadata: readSphericalMetadata(bytes) };
        if (!api.writeProjectFile) throw new Error('Writing files is only available in the desktop app.');
        const stereo = (typeof args.stereo === 'string' ? args.stereo : 'mono') as SphericalStereoMode;
        if (!STEREO_MODES.includes(stereo)) throw new Error(`stereo must be ${STEREO_MODES.join(', ')}.`);
        const dot = inputPath.lastIndexOf('.');
        const outputPath = typeof args.outputPath === 'string' && args.outputPath ? args.outputPath : `${dot > 0 ? inputPath.slice(0, dot) : inputPath}_360${dot > 0 ? inputPath.slice(dot) : '.mp4'}`;
        if (outputPath === inputPath) throw new Error('outputPath must differ from inputPath.');
        const out = injectSphericalMetadata(bytes, {
          stereo,
          yaw: typeof args.yaw === 'number' ? args.yaw : 0,
          pitch: typeof args.pitch === 'number' ? args.pitch : 0,
          roll: typeof args.roll === 'number' ? args.roll : 0,
        });
        const { folder, name } = splitPath(outputPath);
        await api.writeProjectFile({ folderPath: folder, relativePath: name, data: out });
        return { outputPath, bytes: out.length, metadata: readSphericalMetadata(out) };
      },
    },
  ],
};

registerStudioToolModule(VR_TOOL_MODULE);

