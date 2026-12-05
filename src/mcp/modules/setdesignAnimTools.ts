/**
 * MCP tool module "setdesign_anim": keyframe animation in the set design workspace.
 *
 * Objects, scene cameras and lights get F-curve style keys on location / rotation / scale, camera
 * lens, focus distance and f-stop, light power, intensity and colour temperature. The tools run
 * the set design commands (src/setdesign/animationCommands.ts) on the shared bus, so the graph
 * editor and dope sheet in the workspace show every change at once; playback and the playhead
 * drive the window's animation player (src/setdesign/animationPlayerInstance.ts).
 *
 * Values use the Blender convention: metres with Z up, degrees, millimetres; times in frames.
 */
import { registerStudioToolModule, type JsonSchema, type StudioTool, type StudioToolContext } from '../toolModules.ts';
import { setDesignBus } from '../../setdesign/bus.ts';
import { animationPlayer } from '../../setdesign/animationPlayerInstance.ts';
import { getCommand } from '../../setdesign/commands.ts';
import { describeChannel, EASING_PRESETS, channelLabel } from '../../setdesign/animation.ts';
import { getAnimation, sampleAnimation } from '../../setdesign/animationCommands.ts';
import { findSceneObject } from '../../setdesign/sceneModel.ts';
import type { ParamSpec } from '../../setdesign/commands.ts';

const PREFIX = 'Set Design animation (keyframes on objects, cameras and lights; Blender convention: Z up, metres, degrees, mm; times in frames): ';

const paramSchema = (spec: ParamSpec): JsonSchema => {
  const out: Record<string, unknown> = { type: spec.type, description: spec.description };
  if (spec.enum) out.enum = spec.enum;
  if (spec.items) out.items = 'description' in spec.items ? paramSchema(spec.items as ParamSpec) : spec.items;
  return out as JsonSchema;
};
const commandSchema = (id: string, extra: Record<string, ParamSpec> = {}) => {
  const command = getCommand(id);
  if (!command) throw new Error(`Missing command ${id}`);
  const params = { ...(command.params || {}), ...extra };
  return {
    type: 'object' as const,
    properties: Object.fromEntries(Object.entries(params).map(([key, spec]) => [key, paramSchema(spec)])),
    ...(command.required?.length ? { required: command.required } : {}),
  };
};

const requireHost = () => {
  if (!setDesignBus.hasHost()) throw new Error('The set design is not connected to the open project yet.');
};

const playheadInfo = () => {
  const anim = getAnimation(setDesignBus.getScene(), animationPlayer.projectFps());
  const s = animationPlayer.getState();
  return {
    frame: s.frame,
    seconds: Number(((s.frame - anim.frameStart) / anim.fps).toFixed(3)),
    playing: s.playing,
    loop: s.loop,
    autoKey: s.autoKey,
    fps: anim.fps,
    useProjectFps: !!anim.useProjectFps,
    projectFps: animationPlayer.projectFps(),
    frameStart: anim.frameStart,
    frameEnd: anim.frameEnd,
    ...(s.playing ? { measuredFps: s.measuredFps } : {}),
  };
};

const commandTool = (name: string, commandId: string, lead: string, extra?: { readResult?: boolean }): StudioTool => ({
  name,
  description: `${PREFIX}${lead} ${getCommand(commandId)?.description || ''}`.trim(),
  writes: true,
  parameters: commandSchema(commandId),
  handler: async (args) => {
    requireHost();
    const result = setDesignBus.run(commandId, args || {});
    return { ...(result && typeof result === 'object' ? result as Record<string, unknown> : { result }), ...(extra?.readResult ? {} : { playhead: animationPlayer.getState().frame }) };
  },
});

const openWorkspace = (ctx: StudioToolContext, show: unknown) => {
  if (show === false) return;
  ctx.actions.setActiveWorkspace('SET_DESIGN');
  if (setDesignBus.getUi().workspaceTab === 'classic') setDesignBus.run('workspace.tab', { tab: 'layout' });
};

export const SETDESIGN_ANIM_TOOLS: StudioTool[] = [
  {
    name: 'setdesign_anim_get',
    description: `${PREFIX}read the animation: frame range, fps (and whether it follows the project), playhead, every channel (id "objectId|path|index", object, property, axis) with its keys (frame, value, interpolation, easing, bezier handles with type), and the animated values at a frame (default: the playhead). objects narrows it down; sampleFrames returns values at several frames (for checking a move).`,
    parameters: {
      type: 'object',
      properties: {
        objects: { type: 'array', description: 'Only these objects (ids or names).', items: { type: 'string' } },
        frame: { type: 'number', description: 'Frame for the values (default: playhead).' },
        sampleFrames: { type: 'array', description: 'Also return the values at these frames.', items: { type: 'number' } },
      },
    },
    handler: async (args) => {
      requireHost();
      const scene = setDesignBus.getScene();
      const anim = getAnimation(scene, animationPlayer.projectFps());
      const wanted = Array.isArray(args.objects) ? (args.objects as unknown[]).map((key) => findSceneObject(scene, String(key))?.object.id).filter(Boolean) as string[] : null;
      const channels = anim.channels.filter((c) => !wanted || wanted.includes(c.target));
      const frame = typeof args.frame === 'number' ? args.frame : animationPlayer.getState().frame;
      const pick = (list: ReturnType<typeof sampleAnimation>) => list.filter((entry) => !wanted || wanted.includes(entry.object));
      return {
        playhead: playheadInfo(),
        channels: channels.map((c) => ({ label: channelLabel(scene, c), ...describeChannel(c) })),
        valuesAt: { frame, objects: pick(sampleAnimation(scene, frame)) },
        ...(Array.isArray(args.sampleFrames) ? { samples: (args.sampleFrames as unknown[]).filter((f): f is number => typeof f === 'number').slice(0, 200).map((f) => ({ frame: f, objects: pick(sampleAnimation(scene, f)) })) } : {}),
        easingPresets: EASING_PRESETS.map((p) => ({ id: p.id, label: p.label })),
      };
    },
  },
  {
    name: 'setdesign_anim_set_keyframe',
    description: `${PREFIX}set keyframes. With value: one key on object.path[.axis] at frame (default: the playhead) — e.g. { object: "Kamera", path: "lens", frame: 48, value: 85 }. Without value: keys the object's current values of paths (default location, rotation, scale; cameras also lens; lights power), like pressing I in Blender. Keys already at that frame are replaced.`,
    writes: true,
    parameters: commandSchema('anim.key_set', {
      objects: { type: 'array', description: 'Key the current values of these objects (instead of object + value).', items: { type: 'string' } },
      paths: { type: 'array', description: 'Properties to key from current values.', items: { type: 'string' } },
    }),
    handler: async (args) => {
      requireHost();
      if (typeof args.value === 'number') return setDesignBus.run('anim.key_set', args) as Record<string, unknown>;
      const objects = Array.isArray(args.objects) ? args.objects : args.object ? [args.object] : undefined;
      const paths = Array.isArray(args.paths) ? args.paths : args.path ? [args.path] : undefined;
      return setDesignBus.run('anim.key_insert', { objects, paths, frame: args.frame, interpolation: args.interpolation }) as Record<string, unknown>;
    },
  },
  commandTool('setdesign_anim_delete_keyframes', 'anim.key_delete', 'delete keyframes.'),
  commandTool('setdesign_anim_move_keyframes', 'anim.key_move', 'move keyframes in time and value.'),
  commandTool('setdesign_anim_edit_keyframes', 'anim.key_edit', 'edit single keys.'),
  commandTool('setdesign_anim_copy_keyframes', 'anim.key_copy', 'copy and paste keyframes.'),
  commandTool('setdesign_anim_set_interpolation', 'anim.interpolation', 'interpolation, easing presets and bezier handle types.'),
  commandTool('setdesign_anim_set_handle', 'anim.handle', 'bezier tangent of one key.'),
  commandTool('setdesign_anim_settings', 'anim.settings', 'frame range and frame rate.'),
  commandTool('setdesign_anim_clear', 'anim.clear', 'remove animation.'),
  commandTool('setdesign_anim_camera_move', 'anim.camera_move', 'camera move preset as editable keys.'),
  {
    name: 'setdesign_anim_import',
    description: `${PREFIX}turn existing moves into keys: source "camera_path" converts the classic page's viewport camera move (push-in, orbit, crane presets) onto a scene camera; source "blocking" converts the Scene Map blocking tracks (cameras and characters).`,
    writes: true,
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'What to convert.', enum: ['camera_path', 'blocking'] },
        camera: { type: 'string', description: 'camera_path: target camera (default: active camera).' },
        startFrame: { type: 'number', description: 'Frame of time 0 (default: frameStart).' },
      },
      required: ['source'],
    },
    handler: async (args) => {
      requireHost();
      if (args.source === 'camera_path') return setDesignBus.run('anim.import_camera_path', { camera: args.camera, startFrame: args.startFrame }) as Record<string, unknown>;
      if (args.source === 'blocking') return setDesignBus.run('anim.import_blocking', { startFrame: args.startFrame }) as Record<string, unknown>;
      throw new Error('source must be camera_path or blocking.');
    },
  },
  {
    name: 'setdesign_anim_playback',
    description: `${PREFIX}playback in the 3D viewport: action play, pause, stop, toggle, step (frames, default 1; negative = back), next_key / prev_key, start, end. Also loop (true/false) and autoKey ("off", "available" = key edits of animated properties, "all"). Playback runs at the animation fps (project frame rate by default) and opens the set design workspace unless show is false. Returns the playhead.`,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Transport action.', enum: ['play', 'pause', 'stop', 'toggle', 'step', 'next_key', 'prev_key', 'start', 'end'] },
        frames: { type: 'number', description: 'step: frames to move.' },
        loop: { type: 'boolean', description: 'Loop playback.' },
        autoKey: { type: 'string', description: 'Auto-Key mode.', enum: ['off', 'available', 'all'] },
        show: { type: 'boolean', description: 'Open the workspace (default true for play).' },
      },
    },
    handler: async (args, ctx) => {
      requireHost();
      animationPlayer.attach();
      if (typeof args.loop === 'boolean') animationPlayer.setLoop(args.loop);
      if (args.autoKey === 'off' || args.autoKey === 'available' || args.autoKey === 'all') animationPlayer.setAutoKey(args.autoKey);
      const action = typeof args.action === 'string' ? args.action : '';
      if (action === 'play' || action === 'toggle') openWorkspace(ctx, args.show);
      if (action === 'play') animationPlayer.play();
      else if (action === 'pause' || action === 'stop') animationPlayer.stop();
      else if (action === 'toggle') animationPlayer.toggle();
      else if (action === 'step') animationPlayer.step(typeof args.frames === 'number' ? Math.round(args.frames) : 1);
      else if (action === 'next_key') animationPlayer.jumpKey(1);
      else if (action === 'prev_key') animationPlayer.jumpKey(-1);
      else if (action === 'start') animationPlayer.jumpStart();
      else if (action === 'end') animationPlayer.jumpEnd();
      else if (action) throw new Error('action must be play, pause, stop, toggle, step, next_key, prev_key, start or end.');
      return playheadInfo();
    },
  },
  {
    name: 'setdesign_anim_set_playhead',
    description: `${PREFIX}move the playhead to a frame (or seconds from frameStart). While stopped the set shows that pose (the scene stores the values at the playhead, as in Blender). Returns the playhead and the animated values there.`,
    writes: true,
    parameters: {
      type: 'object',
      properties: {
        frame: { type: 'number', description: 'Frame.' },
        seconds: { type: 'number', description: 'Seconds from frameStart (instead of frame).' },
      },
    },
    handler: async (args) => {
      requireHost();
      animationPlayer.attach();
      const anim = getAnimation(setDesignBus.getScene(), animationPlayer.projectFps());
      const frame = typeof args.frame === 'number' ? args.frame : typeof args.seconds === 'number' ? anim.frameStart + args.seconds * anim.fps : null;
      if (frame === null) throw new Error('Pass frame or seconds.');
      animationPlayer.seek(frame);
      return { playhead: playheadInfo(), values: sampleAnimation(setDesignBus.getScene(), animationPlayer.getState().frame) };
    },
  },
  {
    name: 'setdesign_anim_get_playhead',
    description: `${PREFIX}playhead frame, seconds, playing, loop, Auto-Key, fps and frame range.`,
    parameters: { type: 'object', properties: {} },
    handler: async () => playheadInfo(),
  },
];

registerStudioToolModule({ id: 'setdesign_anim', label: 'Set Design Animation', tools: SETDESIGN_ANIM_TOOLS });
