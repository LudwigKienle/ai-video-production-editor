/**
 * Playhead and playback of the set design animation (one per window, like the command bus).
 *
 * Blender model: while stopped, the stored scene holds the values at the playhead (seeking writes
 * the evaluated values into the scene without an undo step), so the gizmo and the properties edit
 * what you see. While playing, only the viewport shows the evaluated scene (`displayScene`); the
 * project is not written 24 times a second. Stopping writes the pose at the stop frame once.
 *
 * Auto-Key (on by default): when a property that already has a curve is edited, a key is set at
 * the playhead (merged into the edit's undo step). With "alle" every edited transform is keyed.
 */
import type { SetDesignState } from '../types';
import { applyAnimation, continuousAngle, defaultKeyPaths, insertKey, pathComponents, readProperty } from './animation.ts';
import { getAnimation } from './animationCommands.ts';
import { findSceneObject } from './sceneModel.ts';
import type { SetDesignBus } from './bus.ts';
import { DEFAULT_TIMELINE_FPS } from '../utils/timecode.ts';

export type AutoKeyMode = 'off' | 'available' | 'all';

export type PlayerState = {
  frame: number;
  playing: boolean;
  loop: boolean;
  autoKey: AutoKeyMode;
  /** Measured playback rate (frames shown per second), 0 while stopped. */
  measuredFps: number;
};

type Clock = { now: () => number; schedule: (fn: () => void) => unknown; cancel: (handle: unknown) => void };

const defaultClock = (): Clock => ({
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  schedule: (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16)),
  cancel: (handle) => {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle as number);
    else clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
});

const TRANSFORM_KEYS = ['position', 'rotation', 'scale', 'lensMm', 'focusDistance', 'fStop', 'power', 'intensity', 'temperature'] as const;

export const createAnimationPlayer = (bus: SetDesignBus, options: { clock?: Clock; projectFps?: () => number } = {}) => {
  const clock = options.clock || defaultClock();
  const projectFps = () => {
    const fps = options.projectFps?.();
    return fps && Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_TIMELINE_FPS;
  };
  let state: PlayerState = { frame: 1, playing: false, loop: true, autoKey: 'available', measuredFps: 0 };
  const listeners = new Set<() => void>();
  let handle: unknown = null;
  let started = { at: 0, frame: 1 };
  let shownFrames = 0;
  let baking = false;
  let lastSeen: SetDesignState | null = null;

  const emit = () => { for (const fn of [...listeners]) fn(); };
  const set = (patch: Partial<PlayerState>) => { state = { ...state, ...patch }; emit(); };
  const animation = () => getAnimation(bus.getScene(), projectFps());

  /** Write the pose at the playhead into the stored scene (no undo step). */
  const bake = () => {
    const scene = bus.getScene();
    if (!scene.animation?.channels?.length) { lastSeen = scene; return; }
    const next = applyAnimation(scene, state.frame);
    if (next !== scene) {
      baking = true;
      try { bus.update(next); } finally { baking = false; }
    }
    lastSeen = bus.getScene();
  };

  const tick = () => {
    handle = null;
    if (!state.playing) return;
    const anim = animation();
    const elapsed = (clock.now() - started.at) / 1000;
    let frame = Math.floor(started.frame + elapsed * anim.fps);
    if (frame > anim.frameEnd) {
      if (state.loop) {
        const span = anim.frameEnd - anim.frameStart + 1;
        frame = anim.frameStart + ((frame - anim.frameStart) % span);
      } else {
        state = { ...state, frame: anim.frameEnd };
        stop();
        return;
      }
    }
    if (frame !== state.frame) {
      shownFrames += 1;
      state = { ...state, frame, measuredFps: elapsed > 0.5 ? Math.round((shownFrames / elapsed) * 10) / 10 : anim.fps };
      emit();
    }
    handle = clock.schedule(tick);
  };

  const play = () => {
    if (state.playing) return;
    const anim = animation();
    const from = state.frame >= anim.frameEnd || state.frame < anim.frameStart ? anim.frameStart : state.frame;
    started = { at: clock.now(), frame: from };
    shownFrames = 0;
    set({ playing: true, frame: from, measuredFps: 0 });
    handle = clock.schedule(tick);
  };

  function stop() {
    if (handle !== null) clock.cancel(handle);
    handle = null;
    state = { ...state, playing: false, measuredFps: 0 };
    bake();
    emit();
  }

  const seek = (frame: number) => {
    const anim = animation();
    const f = Math.round(Math.min(anim.frameEnd, Math.max(anim.frameStart, frame)));
    if (state.playing) {
      started = { at: clock.now(), frame: f };
      shownFrames = 0;
      set({ frame: f });
      return;
    }
    state = { ...state, frame: f };
    bake();
    emit();
  };

  /** Keys at changed, animated properties (Auto-Key), merged into the last undo step. */
  const autoKey = (prev: SetDesignState, scene: SetDesignState) => {
    if (state.autoKey === 'off') return;
    let anim = getAnimation(scene, projectFps());
    const animated = new Set(anim.channels.map((c) => `${c.target}|${c.path}`));
    let keyed = 0;
    const all = [...scene.assets, ...(scene.cameras || []), ...scene.lights];
    for (const object of all) {
      const before = findSceneObject(prev, object.id);
      const now = findSceneObject(scene, object.id);
      if (!before || !now || before.object === now.object) continue;
      const a = before.object as unknown as Record<string, unknown>;
      const b = now.object as unknown as Record<string, unknown>;
      if (!TRANSFORM_KEYS.some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))) continue;
      const paths = state.autoKey === 'all' ? defaultKeyPaths(now) : defaultKeyPaths(now).concat(['focus_distance', 'fstop', 'temperature', 'intensity', 'power']).filter((p, i, list) => list.indexOf(p) === i && animated.has(`${object.id}|${p}`));
      for (const path of paths) {
        for (let index = 0; index < pathComponents(path); index += 1) {
          const value = readProperty(now, path, index);
          const old = readProperty(before, path, index);
          if (value === null) continue;
          // "available": only components whose value changed; "all": the whole property.
          if (state.autoKey === 'available' && old !== null && Math.abs(old - value) < 1e-6) continue;
          anim = insertKey(anim, { target: object.id, path, index, frame: state.frame, value: path === 'rotation' ? continuousAngle(anim, object.id, index, state.frame, value) : value });
          keyed += 1;
        }
      }
    }
    if (!keyed) return;
    baking = true;
    try { bus.update({ ...bus.getScene(), animation: anim }); } finally { baking = false; }
  };

  const onBusChange = () => {
    if (baking || state.playing || bus.inInteraction()) return;
    const scene = bus.getScene();
    if (scene === lastSeen) return;
    const prev = lastSeen;
    lastSeen = scene;
    if (!prev) return;
    if (scene.animation !== prev.animation) {
      // Curves changed (edit, undo, agent): show their value at the playhead.
      bake();
      return;
    }
    autoKey(prev, scene);
    lastSeen = bus.getScene();
  };

  let unsubscribe: (() => void) | null = null;
  const ensureSubscribed = () => {
    if (unsubscribe) return;
    lastSeen = bus.getScene();
    unsubscribe = bus.subscribe(onBusChange);
  };

  // Commands read the playhead and project fps (anim.key_insert, anim.camera_move …).
  bus.provideServices({ currentFrame: () => state.frame, projectFps });

  return {
    getState: () => state,
    subscribe(fn: () => void) {
      ensureSubscribed();
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    /** Start watching scene edits for Auto-Key (the workspace calls this when it mounts). */
    attach: ensureSubscribed,
    projectFps,
    play,
    pause: () => { if (state.playing) stop(); },
    stop: () => { if (state.playing) stop(); },
    toggle: () => (state.playing ? stop() : play()),
    seek,
    step: (delta: number) => seek(state.frame + delta),
    jumpStart: () => seek(animation().frameStart),
    jumpEnd: () => seek(animation().frameEnd),
    /** Next/previous frame that has a key on any channel (or on the given objects). */
    jumpKey: (direction: 1 | -1, targets?: string[]) => {
      const frames = [...new Set(animation().channels.filter((c) => !targets || targets.includes(c.target)).flatMap((c) => c.keys.map((k) => k.frame)))].sort((a, b) => a - b);
      const next = direction > 0 ? frames.find((f) => f > state.frame + 1e-6) : [...frames].reverse().find((f) => f < state.frame - 1e-6);
      if (next !== undefined) seek(next);
      return next ?? null;
    },
    setLoop: (loop: boolean) => set({ loop }),
    setAutoKey: (autoKey: AutoKeyMode) => set({ autoKey }),
    /** What the viewport should show: the evaluated scene while playing, the stored one otherwise. */
    displayScene: (scene: SetDesignState) => (state.playing ? applyAnimation(scene, state.frame) : scene),
    dispose() {
      if (handle !== null) clock.cancel(handle);
      unsubscribe?.();
      unsubscribe = null;
      listeners.clear();
    },
  };
};

export type AnimationPlayer = ReturnType<typeof createAnimationPlayer>;
