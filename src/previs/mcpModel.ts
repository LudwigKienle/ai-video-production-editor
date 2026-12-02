/**
 * MCP bridge for the 3D Previs (pure part): live-command names and a compact JSON
 * description of the previs. PrevisWorkspace registers the commands;
 * src/mcp/modules/previsTools.ts exposes them as previs_* tools.
 */
import type { PrevisScene, PrevisState } from './types.ts';

export const PREVIS_LIVE = {
  state: 'previs.state',
  build: 'previs.build',
  selectScene: 'previs.scene.select',
  setShot: 'previs.shot.set',
  view: 'previs.view',
  framesToStoryboard: 'previs.frames.storyboard',
  recordAnimatic: 'previs.animatic.record',
} as const;

const round = (n: number) => Math.round(n * 100) / 100;

export function describeScene(scene: PrevisScene) {
  return {
    id: scene.id,
    slugline: scene.slugline,
    location: { kind: scene.location.kind, widthM: scene.location.widthM, depthM: scene.location.depthM },
    actors: scene.actors.map((a) => ({ id: a.id, name: a.name, positionXZ: [round(a.position[0]), round(a.position[2])] })),
    props: scene.props.map((p) => ({ id: p.id, name: p.name })),
    durationS: round(scene.shots.reduce((s, shot) => s + shot.durationS, 0)),
    shots: scene.shots.map((shot, index) => ({
      index,
      id: shot.id,
      shotNumber: shot.shotNumber,
      label: shot.label,
      description: shot.description.slice(0, 240),
      durationS: shot.durationS,
      size: shot.size,
      angle: shot.angle,
      subjects: shot.subjects,
      beats: shot.beats.map((b) => ({ actorId: b.actorId, action: b.action, clipId: b.clipId, moves: Boolean(b.from && b.to) })),
      hasFrame: Boolean(shot.frameUrl),
    })),
  };
}

export function describePrevis(state: PrevisState | null | undefined) {
  const scenes = state?.scenes || [];
  return {
    activeSceneId: state?.activeSceneId || scenes[0]?.id || null,
    sceneCount: scenes.length,
    scenes: scenes.map(describeScene),
    clips: (state?.clips || []).map((c) => ({ id: c.id, name: c.name })),
  };
}
