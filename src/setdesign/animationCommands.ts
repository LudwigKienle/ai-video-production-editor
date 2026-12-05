/**
 * Set design commands for keyframe animation (`SetDesignState.animation`): insert and edit keys,
 * interpolation, easing presets and bezier handles, frame range and fps, plus conversions from
 * what already existed: the viewport camera move (push-in, orbit, crane …) and the Scene Map
 * blocking tracks become keys on scene cameras and objects.
 *
 * Values use the Blender convention (Z up, metres, degrees, mm). Frames default to the playhead
 * (services.currentFrame, provided by the animation player).
 */
import type { SetDesignAnimHandleType, SetDesignAnimInterpolation, SetDesignAnimPath, SetDesignAnimation, SetDesignCamera, SetDesignCameraObject, SetDesignState } from '../types';
import type { CommandContext, ParamSpec, SetDesignCommand } from './commands.ts';
import { OBJECTS_PARAM, OBJECT_PARAM, asBool, asNumber, asString, ids, requireObject } from './commandArgs.ts';
import {
  ANIM_PATHS,
  AXIS_LABELS,
  EASING_PRESETS,
  HANDLE_TYPES,
  INTERPOLATIONS,
  animatablePaths,
  applyAnimation,
  applyEasing,
  channelId,
  createAnimation,
  deleteKeys,
  describeChannel,
  insertKey,
  keyObject,
  keyRange,
  keysOf,
  moveKeys,
  normalizeAnimation,
  pasteKeys,
  copyKeys,
  pathComponents,
  pruneAnimation,
  recalcHandles,
  setHandle,
  setHandleType,
  setInterpolation,
  setKeyValues,
  type KeyRef,
} from './animation.ts';
import { CAMERA_MOVE_PRESETS, sortKeyframes } from './cameraPath.ts';
import { lensForVerticalFov, verticalFovDeg } from './cameraMath.ts';
import { forwardFromRotation, lookAtRotation, toBlenderLocation, toBlenderRotation } from './coords.ts';
import { findSceneObject, getActiveCamera } from './sceneModel.ts';
import { cameraRotationFromAngles, isPersonAsset, personRotationYFromYaw, PERSON_BASE_HEIGHT_M } from '../scene/setDesignAdapter.ts';
import { normalizeStage } from '../scene/stageModel.ts';

const KEYS_PARAM: ParamSpec = {
  type: 'array',
  description: 'Keys: [{ channel: "objectId|path|index", frame }] or [{ object, path, axis (x/y/z) or index, frame }]. Get channels from setdesign_anim_get.',
  items: { type: 'object' },
};
const PATHS_PARAM: ParamSpec = { type: 'array', description: `Properties: ${ANIM_PATHS.join(', ')} (default: location, rotation, scale; cameras also lens; lights power).`, items: { type: 'string' } };

/** The animation of the scene, normalised (fps follows the project while useProjectFps). */
export const getAnimation = (scene: SetDesignState, projectFps?: number): SetDesignAnimation => {
  const anim = normalizeAnimation(scene.animation, projectFps);
  if (anim.useProjectFps && projectFps && anim.fps !== projectFps) return { ...anim, fps: projectFps };
  return anim;
};

const projectFps = (ctx: CommandContext) => ctx.services.projectFps?.();
const playhead = (ctx: CommandContext, anim: SetDesignAnimation) => ctx.services.currentFrame?.() ?? anim.frameStart;

/** Scene with a new animation; the frame range grows to include every key. */
const withAnimation = (scene: SetDesignState, anim: SetDesignAnimation): SetDesignState => {
  const range = keyRange(anim);
  const next = range ? { ...anim, frameEnd: Math.max(anim.frameEnd, Math.ceil(range.max)), frameStart: Math.min(anim.frameStart, Math.floor(range.min)) } : anim;
  return { ...scene, animation: pruneAnimation(scene, next) };
};

const asPath = (value: unknown): SetDesignAnimPath => {
  const path = asString(value);
  if (!path || !(ANIM_PATHS as string[]).includes(path)) throw new Error(`path must be one of ${ANIM_PATHS.join(', ')}.`);
  return path as SetDesignAnimPath;
};
const asIndex = (entry: Record<string, unknown>) => {
  const axis = asString(entry.axis)?.toLowerCase();
  if (axis) {
    const i = ['x', 'y', 'z'].indexOf(axis);
    if (i < 0) throw new Error('axis must be x, y or z.');
    return i;
  }
  return Math.round(asNumber(entry.index) ?? 0);
};

/** Key references from `keys`, or every key of `objects` (optionally only `paths` / `frames`), or all. */
export const keyRefsFromArgs = (ctx: CommandContext, anim: SetDesignAnimation, args: Record<string, unknown>): KeyRef[] => {
  if (Array.isArray(args.keys) && args.keys.length) {
    return args.keys.map((raw) => {
      const entry = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const frame = asNumber(entry.frame);
      if (frame === undefined) throw new Error('Every key needs a frame.');
      const channel = asString(entry.channel);
      if (channel) return { channel, frame };
      const ref = requireObject(ctx, entry.object);
      return { channel: channelId({ target: ref.object.id, path: asPath(entry.path), index: asIndex(entry) }), frame };
    });
  }
  const objects = ids(args.objects ?? args.object);
  const frames = Array.isArray(args.frames) ? args.frames.map((f) => asNumber(f)).filter((f): f is number => f !== undefined) : asNumber(args.frame) !== undefined ? [asNumber(args.frame)!] : undefined;
  const paths = Array.isArray(args.paths) ? args.paths.map(asPath) : asString(args.path) ? [asPath(args.path)] : undefined;
  if (!objects.length && args.all !== true) {
    if (!ctx.ui.selectedIds.length) throw new Error('Pass keys, objects or all: true.');
    objects.push(...ctx.ui.selectedIds);
  }
  const targets = args.all === true ? undefined : objects.map((key) => {
    const ref = findSceneObject(ctx.scene, key);
    if (!ref) throw new Error(`No object "${key}" in the set.`);
    return ref.object.id;
  });
  return keysOf(anim, { targets, frames }).filter((ref) => !paths || paths.includes(ref.channel.split('|').slice(-2)[0] as SetDesignAnimPath));
};

const summary = (anim: SetDesignAnimation, extra: Record<string, unknown> = {}) => ({
  ...extra,
  fps: anim.fps,
  frameStart: anim.frameStart,
  frameEnd: anim.frameEnd,
  channels: anim.channels.length,
  keys: anim.channels.reduce((sum, c) => sum + c.keys.length, 0),
});

// ── conversions from the existing camera move and blocking ─────────────────

/** Unwrap Euler angles so consecutive keys never jump by 360° (Blender's Euler filter). */
const unwrapRotations = (anim: SetDesignAnimation, target: string): SetDesignAnimation => ({
  ...anim,
  channels: anim.channels.map((c) => {
    if (c.target !== target || c.path !== 'rotation') return c;
    const keys = c.keys.map((k) => ({ ...k }));
    for (let i = 1; i < keys.length; i += 1) {
      let shift = 0;
      while (keys[i].value + shift - keys[i - 1].value > 180) shift -= 360;
      while (keys[i].value + shift - keys[i - 1].value < -180) shift += 360;
      if (shift) keys[i] = { ...keys[i], value: keys[i].value + shift, handleLeft: { ...keys[i].handleLeft, value: keys[i].handleLeft.value + shift }, handleRight: { ...keys[i].handleRight, value: keys[i].handleRight.value + shift } };
    }
    return recalcHandles({ ...c, keys });
  }),
});

type Pose = { frame: number; position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; lensMm?: number; interpolation: SetDesignAnimInterpolation };

/** Key a scene camera (or asset) through a list of three.js poses. */
const keyPoses = (anim: SetDesignAnimation, targetId: string, kind: 'camera' | 'mesh', poses: Pose[], easing?: string) => {
  let next = anim;
  for (const pose of poses) {
    const loc = toBlenderLocation(pose.position);
    const rot = toBlenderRotation(pose.rotation, kind);
    [loc.x, loc.y, loc.z].forEach((value, index) => { next = insertKey(next, { target: targetId, path: 'location', index, frame: pose.frame, value, interpolation: pose.interpolation }); });
    [rot.x, rot.y, rot.z].forEach((value, index) => { next = insertKey(next, { target: targetId, path: 'rotation', index, frame: pose.frame, value, interpolation: pose.interpolation }); });
    if (pose.lensMm !== undefined) next = insertKey(next, { target: targetId, path: 'lens', frame: pose.frame, value: pose.lensMm, interpolation: pose.interpolation });
  }
  next = unwrapRotations(next, targetId);
  if (easing) next = applyEasing(next, keysOf(next, { targets: [targetId], frames: poses.map((p) => p.frame) }), easing).anim;
  return next;
};

const cameraPoseFromView = (view: SetDesignCamera, cam: SetDesignCameraObject, aspect: number) => ({
  position: { ...view.position },
  rotation: lookAtRotation(view.position, view.target),
  lensMm: lensForVerticalFov(view.fov || 45, cam, aspect),
});

const viewFromCamera = (cam: SetDesignCameraObject, aspect: number, distance: number): SetDesignCamera => {
  const f = forwardFromRotation(cam.rotation);
  return {
    position: { ...cam.position },
    target: { x: cam.position.x + f.x * distance, y: cam.position.y + f.y * distance, z: cam.position.z + f.z * distance },
    fov: verticalFovDeg(cam, aspect),
  };
};

const requireCamera = (ctx: CommandContext, key: unknown) => {
  const name = asString(key);
  const ref = name ? findSceneObject(ctx.scene, name) : null;
  const cam = ref ? (ref.kind === 'camera' ? ref.object : null) : getActiveCamera(ctx.scene);
  if (!cam) throw new Error(name ? `"${name}" is not a camera.` : 'The set has no camera.');
  return cam;
};

const aspectOf = (scene: SetDesignState) => {
  const output = scene.output || { width: 1920, height: 1080 };
  return output.width / output.height;
};

// ── commands ───────────────────────────────────────────────────────────────

export const ANIMATION_COMMANDS: SetDesignCommand[] = [
  {
    id: 'anim.key_insert',
    label: 'Keyframe einfügen',
    menu: ['Objekt', 'Animation'],
    shortcut: 'I',
    description: 'Insert keyframes with the current values of objects (default: the selection) at a frame (default: the playhead). paths picks the properties (default location, rotation, scale; cameras also lens; lights power). Existing keys at that frame are replaced.',
    params: {
      objects: OBJECTS_PARAM,
      paths: PATHS_PARAM,
      frame: { type: 'number', description: 'Frame (default: playhead).' },
      interpolation: { type: 'string', description: 'Interpolation of new keys.', enum: INTERPOLATIONS },
    },
    run: (ctx, args) => {
      let anim = getAnimation(ctx.scene, projectFps(ctx));
      const frame = asNumber(args.frame) ?? playhead(ctx, anim);
      const targets = ids(args.objects).length ? ids(args.objects) : ctx.ui.selectedIds;
      if (!targets.length) throw new Error('Nothing selected: pass objects.');
      const paths = Array.isArray(args.paths) ? args.paths.map(asPath) : null;
      const interpolation = asString(args.interpolation) as SetDesignAnimInterpolation | undefined;
      if (interpolation && !INTERPOLATIONS.includes(interpolation)) throw new Error(`interpolation must be ${INTERPOLATIONS.join(', ')}.`);
      const done: Array<{ object: string; keys: number }> = [];
      for (const target of targets) {
        const out = keyObject(ctx.scene, anim, target, paths, frame, interpolation);
        anim = out.anim;
        done.push({ object: out.target, keys: out.keys });
      }
      return { scene: withAnimation(ctx.scene, anim), result: summary(anim, { frame, keyed: done }) };
    },
  },
  {
    id: 'anim.key_set',
    label: 'Keyframe setzen',
    menu: ['Objekt', 'Animation'],
    description: 'Set one keyframe to an explicit value: object, path (location, rotation, scale, lens, focus_distance, fstop, power, intensity, temperature), axis x/y/z (or index 0-2) for vector properties, frame and value (Blender convention: metres Z up, degrees, mm). Replaces a key at that frame.',
    params: {
      object: OBJECT_PARAM,
      path: { type: 'string', description: 'Property.', enum: ANIM_PATHS },
      axis: { type: 'string', description: 'Component of location/rotation/scale.', enum: ['x', 'y', 'z'] },
      index: { type: 'number', description: 'Component index 0-2 (instead of axis).' },
      frame: { type: 'number', description: 'Frame (default: playhead).' },
      value: { type: 'number', description: 'Value.' },
      interpolation: { type: 'string', description: 'Interpolation of the segment starting at this key.', enum: INTERPOLATIONS },
    },
    required: ['path', 'value'],
    run: (ctx, args) => {
      const ref = requireObject(ctx, args.object);
      const path = asPath(args.path);
      if (!animatablePaths(ref).includes(path)) throw new Error(`${ref.object.name || ref.object.id} has no ${path} (keyable: ${animatablePaths(ref).join(', ')}).`);
      let anim = getAnimation(ctx.scene, projectFps(ctx));
      const frame = asNumber(args.frame) ?? playhead(ctx, anim);
      const value = asNumber(args.value);
      if (value === undefined) throw new Error('value must be a number.');
      const index = asIndex(args);
      if (index >= pathComponents(path) || index < 0) throw new Error(`${path} has ${pathComponents(path)} component(s).`);
      const interpolation = asString(args.interpolation) as SetDesignAnimInterpolation | undefined;
      if (interpolation && !INTERPOLATIONS.includes(interpolation)) throw new Error(`interpolation must be ${INTERPOLATIONS.join(', ')}.`);
      anim = insertKey(anim, { target: ref.object.id, path, index, frame, value, interpolation });
      return { scene: withAnimation(ctx.scene, anim), result: { channel: channelId({ target: ref.object.id, path, index }), frame, value } };
    },
  },
  {
    id: 'anim.key_delete',
    label: 'Keyframes löschen',
    menu: ['Objekt', 'Animation'],
    description: 'Delete keyframes: keys, or every key of objects (optionally only paths / frames), or all: true.',
    params: { keys: KEYS_PARAM, objects: OBJECTS_PARAM, paths: PATHS_PARAM, frames: { type: 'array', description: 'Only keys at these frames.', items: { type: 'number' } }, all: { type: 'boolean', description: 'Every key of the set.' } },
    run: (ctx, args) => {
      const anim = getAnimation(ctx.scene, projectFps(ctx));
      const refs = keyRefsFromArgs(ctx, anim, args);
      const out = deleteKeys(anim, refs);
      return { scene: withAnimation(ctx.scene, out.anim), result: summary(out.anim, { deleted: out.touched }) };
    },
  },
  {
    id: 'anim.key_move',
    label: 'Keyframes verschieben',
    menu: ['Objekt', 'Animation'],
    description: 'Move keys by deltaFrame (time) and deltaValue, with their handles. Keys already at the target frame are replaced. Pass keys, or objects (+ frames) to move whole poses.',
    params: { keys: KEYS_PARAM, objects: OBJECTS_PARAM, frames: { type: 'array', description: 'Only keys at these frames.', items: { type: 'number' } }, deltaFrame: { type: 'number', description: 'Frames to move (negative = earlier).' }, deltaValue: { type: 'number', description: 'Value offset.' } },
    run: (ctx, args) => {
      const anim = getAnimation(ctx.scene, projectFps(ctx));
      const refs = keyRefsFromArgs(ctx, anim, args);
      const out = moveKeys(anim, refs, asNumber(args.deltaFrame) ?? 0, asNumber(args.deltaValue) ?? 0);
      return { scene: withAnimation(ctx.scene, out.anim), result: summary(out.anim, { moved: out.touched }) };
    },
  },
  {
    id: 'anim.key_edit',
    label: 'Keyframe bearbeiten',
    menu: ['Objekt', 'Animation'],
    description: 'Set frame and/or value of single keys: edits [{ channel, frame, newFrame?, value? }].',
    params: { edits: { type: 'array', description: 'Edits [{ channel, frame, newFrame, value }].', items: { type: 'object' } } },
    required: ['edits'],
    run: (ctx, args) => {
      const anim = getAnimation(ctx.scene, projectFps(ctx));
      const edits = (Array.isArray(args.edits) ? args.edits : []).map((raw) => {
        const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const channel = asString(e.channel); const frame = asNumber(e.frame);
        if (!channel || frame === undefined) throw new Error('Every edit needs channel and frame.');
        return { channel, frame, newFrame: asNumber(e.newFrame), value: asNumber(e.value) };
      });
      const next = setKeyValues(anim, edits);
      return { scene: withAnimation(ctx.scene, next), result: summary(next, { edited: edits.length }) };
    },
  },
  {
    id: 'anim.interpolation',
    label: 'Interpolation / Easing',
    menu: ['Objekt', 'Animation'],
    shortcut: 'T',
    description: `Set the interpolation (constant, linear, bezier), an easing preset (${EASING_PRESETS.map((p) => p.id).join(', ')}) or the bezier handle type (${HANDLE_TYPES.join(', ')}) of keys. Interpolation and easing apply to the segment that starts at each key.`,
    params: {
      keys: KEYS_PARAM,
      objects: OBJECTS_PARAM,
      paths: PATHS_PARAM,
      all: { type: 'boolean', description: 'Every key of the set.' },
      interpolation: { type: 'string', description: 'Interpolation.', enum: INTERPOLATIONS },
      easing: { type: 'string', description: 'Easing preset.', enum: EASING_PRESETS.map((p) => p.id) },
      handleType: { type: 'string', description: 'Bezier handle type.', enum: HANDLE_TYPES },
    },
    run: (ctx, args) => {
      let anim = getAnimation(ctx.scene, projectFps(ctx));
      const refs = keyRefsFromArgs(ctx, anim, args);
      if (!refs.length) throw new Error('No keys matched.');
      const interpolation = asString(args.interpolation);
      const easing = asString(args.easing);
      const handleType = asString(args.handleType);
      if (!interpolation && !easing && !handleType) throw new Error('Pass interpolation, easing or handleType.');
      if (interpolation) {
        if (!INTERPOLATIONS.includes(interpolation as SetDesignAnimInterpolation)) throw new Error(`interpolation must be ${INTERPOLATIONS.join(', ')}.`);
        anim = setInterpolation(anim, refs, interpolation as SetDesignAnimInterpolation).anim;
      }
      if (handleType) {
        if (!HANDLE_TYPES.includes(handleType as SetDesignAnimHandleType)) throw new Error(`handleType must be ${HANDLE_TYPES.join(', ')}.`);
        anim = setHandleType(anim, refs, handleType as SetDesignAnimHandleType).anim;
      }
      if (easing) anim = applyEasing(anim, refs, easing).anim;
      return { scene: withAnimation(ctx.scene, anim), result: summary(anim, { changed: refs.length, interpolation, easing, handleType }) };
    },
  },
  {
    id: 'anim.handle',
    label: 'Bezier-Tangente setzen',
    menu: ['Objekt', 'Animation'],
    description: 'Move the left or right bezier handle of one key to an absolute point (handleFrame, handleValue). Auto handles become aligned (the opposite handle stays on one line), vector handles free.',
    params: {
      channel: { type: 'string', description: 'Channel id "objectId|path|index".' },
      frame: { type: 'number', description: 'Frame of the key.' },
      side: { type: 'string', description: 'Which handle.', enum: ['left', 'right'] },
      handleFrame: { type: 'number', description: 'Handle position in frames.' },
      handleValue: { type: 'number', description: 'Handle value.' },
    },
    required: ['channel', 'frame', 'side', 'handleFrame', 'handleValue'],
    run: (ctx, args) => {
      const anim = getAnimation(ctx.scene, projectFps(ctx));
      const side = asString(args.side);
      if (side !== 'left' && side !== 'right') throw new Error('side must be left or right.');
      const next = setHandle(anim, { channel: asString(args.channel)!, frame: asNumber(args.frame)! }, side, { frame: asNumber(args.handleFrame)!, value: asNumber(args.handleValue)! });
      const channel = next.channels.find((c) => channelId(c) === args.channel);
      return { scene: withAnimation(ctx.scene, next), result: channel ? describeChannel(channel).keys.find((k) => k.frame === asNumber(args.frame)) : null };
    },
  },
  {
    id: 'anim.key_copy',
    label: 'Keyframes kopieren und einfügen',
    menu: ['Objekt', 'Animation'],
    description: 'Copy keys and paste them so the earliest lands on frame (default: playhead). With toObject the keys go onto another object (same property and axis).',
    params: { keys: KEYS_PARAM, objects: OBJECTS_PARAM, frames: { type: 'array', description: 'Only keys at these frames.', items: { type: 'number' } }, frame: { type: 'number', description: 'Paste frame (default: playhead).' }, toObject: { type: 'string', description: 'Paste onto this object (id or name).' } },
    run: (ctx, args) => {
      const anim = getAnimation(ctx.scene, projectFps(ctx));
      const refs = keyRefsFromArgs(ctx, anim, { ...args, frame: undefined });
      if (!refs.length) throw new Error('No keys matched.');
      const toKey = asString(args.toObject);
      const to = toKey ? findSceneObject(ctx.scene, toKey) : null;
      if (toKey && !to) throw new Error(`No object "${toKey}" in the set.`);
      const out = pasteKeys(anim, copyKeys(anim, refs), asNumber(args.frame) ?? playhead(ctx, anim), to?.object.id);
      return { scene: withAnimation(ctx.scene, out.anim), result: summary(out.anim, { pasted: out.pasted.length, keys: out.pasted }) };
    },
  },
  {
    id: 'anim.settings',
    label: 'Animation: Einstellungen',
    menu: ['Objekt', 'Animation'],
    description: 'Frame range (frameStart, frameEnd), fps, and whether fps follows the project (useProjectFps). mute mutes/unmutes channels.',
    params: {
      frameStart: { type: 'number', description: 'First frame.' },
      frameEnd: { type: 'number', description: 'Last frame.' },
      fps: { type: 'number', description: 'Frames per second (turns off useProjectFps).' },
      useProjectFps: { type: 'boolean', description: 'Follow the project frame rate.' },
      mute: { type: 'array', description: 'Channel ids to mute.', items: { type: 'string' } },
      unmute: { type: 'array', description: 'Channel ids to unmute.', items: { type: 'string' } },
    },
    run: (ctx, args) => {
      const anim = getAnimation(ctx.scene, projectFps(ctx));
      const next = { ...anim };
      const start = asNumber(args.frameStart); const end = asNumber(args.frameEnd);
      if (start !== undefined) next.frameStart = Math.round(start);
      if (end !== undefined) next.frameEnd = Math.round(end);
      if (next.frameEnd <= next.frameStart) throw new Error('frameEnd must be after frameStart.');
      const fps = asNumber(args.fps);
      if (fps !== undefined) { next.fps = Math.min(240, Math.max(1, fps)); next.useProjectFps = false; }
      const useProject = asBool(args.useProjectFps);
      if (useProject !== undefined) { next.useProjectFps = useProject; if (useProject && projectFps(ctx)) next.fps = projectFps(ctx)!; }
      const mute = new Set(ids(args.mute)); const unmute = new Set(ids(args.unmute));
      if (mute.size || unmute.size) next.channels = next.channels.map((c) => (mute.has(channelId(c)) ? { ...c, mute: true } : unmute.has(channelId(c)) ? { ...c, mute: undefined } : c));
      return { scene: { ...ctx.scene, animation: next }, result: summary(next, { useProjectFps: !!next.useProjectFps }) };
    },
  },
  {
    id: 'anim.clear',
    label: 'Animation entfernen',
    menu: ['Objekt', 'Animation'],
    shortcut: 'Alt+I',
    description: 'Remove all animation of objects (default: the selection), or of the whole set with all: true.',
    params: { objects: OBJECTS_PARAM, all: { type: 'boolean', description: 'Remove every channel.' } },
    run: (ctx, args) => {
      const anim = getAnimation(ctx.scene, projectFps(ctx));
      const targets = new Set((ids(args.objects).length ? ids(args.objects) : ctx.ui.selectedIds).map((key) => findSceneObject(ctx.scene, key)?.object.id).filter(Boolean));
      if (args.all !== true && !targets.size) throw new Error('Pass objects or all: true.');
      const channels = args.all === true ? [] : anim.channels.filter((c) => !targets.has(c.target));
      const next = { ...anim, channels };
      return { scene: { ...ctx.scene, animation: next }, result: summary(next, { removed: anim.channels.length - channels.length }) };
    },
  },
  {
    id: 'anim.camera_move',
    label: 'Kamerafahrt als Keyframes',
    menu: ['Objekt', 'Animation'],
    description: `Key a camera move preset (${CAMERA_MOVE_PRESETS.map((p) => p.id).join(', ')}) on a scene camera (default: the active camera), starting at its current pose. frames = length (default 96), startFrame default the playhead. The keys are editable in the graph editor.`,
    params: {
      camera: { type: 'string', description: 'Camera id or name (default: active camera).' },
      preset: { type: 'string', description: 'Move.', enum: CAMERA_MOVE_PRESETS.map((p) => p.id) },
      frames: { type: 'number', description: 'Length in frames.' },
      startFrame: { type: 'number', description: 'First frame (default: playhead).' },
      easing: { type: 'string', description: 'Easing of the move (default ease_in_out).', enum: EASING_PRESETS.map((p) => p.id) },
    },
    required: ['preset'],
    run: (ctx, args) => {
      const cam = requireCamera(ctx, args.camera);
      const preset = CAMERA_MOVE_PRESETS.find((p) => p.id === asString(args.preset));
      if (!preset) throw new Error(`preset must be one of ${CAMERA_MOVE_PRESETS.map((p) => p.id).join(', ')}.`);
      let anim = getAnimation(ctx.scene, projectFps(ctx));
      const start = Math.round(asNumber(args.startFrame) ?? playhead(ctx, anim));
      const length = Math.max(2, Math.round(asNumber(args.frames) ?? 96));
      const aspect = aspectOf(ctx.scene);
      const views = preset.build(viewFromCamera(cam, aspect, cam.focusDistance || 5));
      const poses: Pose[] = views.map((view, i) => ({ frame: start + Math.round((length * i) / Math.max(1, views.length - 1)), ...cameraPoseFromView(view, cam, aspect), interpolation: 'bezier' }));
      anim = keyPoses(anim, cam.id, 'camera', poses, views.length === 2 ? (asString(args.easing) || 'ease_in_out') : asString(args.easing));
      return { scene: withAnimation(ctx.scene, anim), result: summary(anim, { camera: cam.name, preset: preset.id, from: start, to: start + length }) };
    },
  },
  {
    id: 'anim.import_camera_path',
    label: 'Kamerafahrt (Klassisch) übernehmen',
    menu: ['Objekt', 'Animation'],
    description: 'Convert the viewport camera move of the classic page (cameraPath keyframes, seconds) into keys on a scene camera (default: the active camera): location, rotation (aimed at the target) and lens from the field of view.',
    params: { camera: { type: 'string', description: 'Camera id or name (default: active camera).' }, startFrame: { type: 'number', description: 'Frame of the first keyframe (default: frameStart).' } },
    run: (ctx, args) => {
      const path = ctx.scene.cameraPath;
      if (!path || !path.keyframes.length) throw new Error('The classic camera move has no keyframes.');
      const cam = requireCamera(ctx, args.camera);
      let anim = getAnimation(ctx.scene, projectFps(ctx));
      const start = Math.round(asNumber(args.startFrame) ?? anim.frameStart);
      const aspect = aspectOf(ctx.scene);
      const interpolation: SetDesignAnimInterpolation = path.easing === 'linear' ? 'linear' : 'bezier';
      const poses: Pose[] = sortKeyframes(path.keyframes).map((kf) => ({ frame: start + Math.round(kf.time * anim.fps), ...cameraPoseFromView(kf.camera, cam, aspect), interpolation }));
      anim = keyPoses(anim, cam.id, 'camera', poses);
      return { scene: withAnimation(ctx.scene, anim), result: summary(anim, { camera: cam.name, keyframes: poses.length }) };
    },
  },
  {
    id: 'anim.import_blocking',
    label: 'Blocking (Scene Map) übernehmen',
    menu: ['Objekt', 'Animation'],
    description: 'Convert the Scene Map blocking tracks (cameras and characters walking, seconds) into keys: cameras get location, rotation and lens, person stand-ins location and turn. Hold segments become constant, linear stays linear, smooth becomes bezier ease in/out.',
    params: { startFrame: { type: 'number', description: 'Frame for blocking time 0 (default: frameStart).' } },
    run: (ctx, args) => {
      const stage = normalizeStage(ctx.scene.stage);
      let anim = getAnimation(ctx.scene, projectFps(ctx));
      const start = Math.round(asNumber(args.startFrame) ?? anim.frameStart);
      const done: string[] = [];
      for (const [id, keys] of Object.entries(stage.animation.tracks)) {
        const ref = findSceneObject(ctx.scene, id);
        if (!ref || ref.object.id !== id || ref.kind === 'light') continue;
        const ease = (e?: string): SetDesignAnimInterpolation => (e === 'hold' ? 'constant' : e === 'linear' ? 'linear' : 'bezier');
        if (ref.kind === 'camera') {
          const cam = ref.object;
          const poses: Pose[] = keys.map((k) => ({ frame: start + Math.round(k.timeS * anim.fps), position: k.position, rotation: cameraRotationFromAngles(k.yawDeg, k.pitchDeg ?? 0), lensMm: k.focalLengthMm ?? cam.lensMm, interpolation: ease(k.easing) }));
          anim = keyPoses(anim, id, 'camera', poses);
        } else {
          const asset = ref.object;
          const person = isPersonAsset(asset);
          const height = PERSON_BASE_HEIGHT_M * Math.abs(asset.scale.y || 1);
          const poses: Pose[] = keys.map((k) => ({
            frame: start + Math.round(k.timeS * anim.fps),
            position: person ? { x: k.position.x, y: k.position.y + height / 2, z: k.position.z } : k.position,
            rotation: { x: asset.rotation.x, y: person ? personRotationYFromYaw(k.yawDeg) : k.yawDeg, z: asset.rotation.z },
            interpolation: ease(k.easing),
          }));
          anim = keyPoses(anim, id, 'mesh', poses);
        }
        const smooth = keysOf(anim, { targets: [id] }).filter((r) => keys.some((k) => (k.easing || 'smooth') === 'smooth' && start + Math.round(k.timeS * anim.fps) === r.frame));
        if (smooth.length) anim = applyEasing(anim, smooth, 'smooth').anim;
        done.push(ref.object.name || id);
      }
      if (!done.length) throw new Error('The Scene Map blocking has no animated cameras or characters.');
      return { scene: withAnimation(ctx.scene, anim), result: summary(anim, { imported: done }) };
    },
  },
];

/** Values of every animated property at a frame, for agents (Blender convention). */
export const sampleAnimation = (scene: SetDesignState, frame: number) => {
  const at = applyAnimation(scene, frame);
  const anim = scene.animation;
  if (!anim) return [];
  const targets = [...new Set(anim.channels.map((c) => c.target))];
  return targets.map((target) => {
    const ref = findSceneObject(at, target);
    if (!ref) return { object: target, missing: true };
    const o = ref.object as unknown as Record<string, unknown>;
    const kind = ref.kind === 'asset' ? 'mesh' : ref.kind;
    return {
      object: target,
      name: ref.object.name,
      location: o.position ? toBlenderLocation(o.position as never) : undefined,
      rotation: o.rotation ? toBlenderRotation(o.rotation as never, kind) : undefined,
      ...(ref.kind === 'asset' ? { scale: { x: ref.object.scale.x, y: ref.object.scale.z, z: ref.object.scale.y } } : {}),
      ...(ref.kind === 'camera' ? { lensMm: Number(ref.object.lensMm.toFixed(3)), focusDistance: ref.object.focusDistance, fStop: ref.object.fStop } : {}),
      ...(ref.kind === 'light' ? { power: ref.object.power, intensity: ref.object.intensity, temperature: ref.object.temperature } : {}),
    };
  });
};

export { AXIS_LABELS, createAnimation };
