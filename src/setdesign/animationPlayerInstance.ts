/**
 * The window's animation player: shared by the set design timeline UI and the MCP tools, like
 * `setDesignBus`. The frame rate follows the project sequence (program monitor) when known.
 */
import { setDesignBus } from './bus.ts';
import { createAnimationPlayer, type AnimationPlayer } from './animationPlayer.ts';
import { timelineSnapshotStore } from '../playback/playbackStore.ts';

const globalScope = globalThis as unknown as { __avpeSetDesignPlayer?: AnimationPlayer };

export const animationPlayer: AnimationPlayer = globalScope.__avpeSetDesignPlayer
  || (globalScope.__avpeSetDesignPlayer = createAnimationPlayer(setDesignBus, { projectFps: () => timelineSnapshotStore.get()?.fps || 0 }));
