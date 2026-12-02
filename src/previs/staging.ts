import type { PrevisAction, PrevisActor, PrevisActorBeat, PrevisCamera, PrevisLocation, PrevisProp, PrevisScene, PrevisShot, PrevisShotSize, PrevisState, PrevisVec3 } from './types.ts';

/**
 * Turns storyboard shots into blocked-out previs scenes: actors on a shared line of
 * action, one camera per shot sized from the shot text (ECU…EWS), cameras kept on one
 * side of the line (180° rule), simple moves and actions read from the description.
 * Pure functions — the 3D engine only plays what this produces.
 */

export type StoryboardShotLike = {
  shot: number;
  sceneNumber?: number;
  sceneShotNumber?: number;
  sceneSlugline?: string;
  shotLabel?: string;
  description?: string;
  prompt?: string;
  characters?: string[];
  products?: string[];
  environment?: string | null;
  cameraPresetId?: string;
  cameraAngle?: string;
  voiceoverText?: string;
  voiceCharacterId?: string;
};

export type ReferenceLike = { id: string; name: string; type: string };

const ACTOR_COLORS = ['#c9775a', '#5a8fc9', '#7bb36a', '#c9b25a', '#9c6ac9', '#c95a8a'];

const lower = (s?: string | null) => (s || '').toLowerCase();
const round = (n: number) => Math.round(n * 1000) / 1000;
const v = (x: number, y: number, z: number): PrevisVec3 => [round(x), round(y), round(z)];

/** Shot size from the shot's label, camera preset and description. */
export const detectShotSize = (text: string): PrevisShotSize => {
  const t = ` ${lower(text)} `;
  if (/extreme close|\becu\b|\bxcu\b|detail shot|insert|makro|detailaufnahme/.test(t)) return 'ECU';
  if (/medium close|\bmcu\b/.test(t)) return 'MCU';
  if (/close[- ]?up|\bcu\b|nahaufnahme|großaufnahme/.test(t)) return 'CU';
  if (/medium long|cowboy|american shot|\bmls\b|halbtotale/.test(t)) return 'MLS';
  if (/extreme wide|extreme long|aerial|drone|\bews\b|\bels\b|panorama|establishing/.test(t)) return 'EWS';
  if (/wide|long shot|\bws\b|\bls\b|full shot|totale|two[- ]shot/.test(t)) return 'WS';
  if (/medium|\bms\b|halbnah|waist/.test(t)) return 'MS';
  return 'MS';
};

export const detectAngle = (text: string): PrevisShot['angle'] => {
  const t = lower(text);
  if (/overhead|top[- ]down|bird'?s[- ]eye|vogelperspektive|aufsicht/.test(t)) return 'overhead';
  if (/low[- ]angle|froschperspektive|untersicht|from below/.test(t)) return 'low';
  if (/high[- ]angle|from above|obersicht/.test(t)) return 'high';
  return 'eye';
};

/** What an actor does in a shot, from the shot text. */
export const detectAction = (text: string, speaks: boolean): PrevisAction => {
  const t = lower(text);
  if (/\b(runs?|running|sprints?|rennt|flieht|flees|chases?)\b/.test(t)) return 'run';
  if (/\b(punch(es)?|hits?|strikes?|fights?|attacks?|schlägt|kämpft|greift an)\b/.test(t)) return 'punch';
  if (/\b(falls?|collapses?|stürzt|fällt|bricht zusammen)\b/.test(t)) return 'fall';
  if (/\b(walks?|walking|steps?|approaches|enters?|geht|läuft|betritt|kommt herein)\b/.test(t)) return 'walk';
  if (/\b(sits?|sitting|seated|setzt sich|sitzt)\b/.test(t)) return 'sit';
  if (/\b(points?|pointing|zeigt)\b/.test(t)) return 'point';
  if (/\b(waves?|winkt)\b/.test(t)) return 'wave';
  if (speaks || /\b(says|speaks|whispers|shouts|sagt|spricht|flüstert|ruft)\b/.test(t)) return 'talk';
  if (/\b(looks?|stares?|glances?|blickt|schaut|starrt)\b/.test(t)) return 'look';
  return 'idle';
};

export type CameraMove = 'static' | 'push' | 'pull' | 'truck' | 'crane' | 'orbit';
export const detectMove = (text: string): CameraMove => {
  const t = lower(text);
  if (/dolly[- ]in|push[- ]in|zoom in|moves? in|fährt heran|ranfahrt/.test(t)) return 'push';
  if (/pull[- ]?(back|out)|dolly[- ]out|zoom out|reveal|rückfahrt/.test(t)) return 'pull';
  if (/crane|jib|rises|kranfahrt/.test(t)) return 'crane';
  if (/orbit|arc|circles|kreisfahrt/.test(t)) return 'orbit';
  if (/track(ing)?|truck|follows?|pans?|seitwärts|begleitet/.test(t)) return 'truck';
  return 'static';
};

/** Seconds for a shot: dialogue at about 2.6 words/s plus a beat, moves take longer. */
export const estimateDuration = (dialogue: string | undefined, action: PrevisAction): number => {
  const words = (dialogue || '').trim().split(/\s+/).filter(Boolean).length;
  const base = words ? words / 2.6 + 1.2 : action === 'walk' || action === 'run' ? 4 : action === 'idle' || action === 'look' ? 2.5 : 3;
  return Math.round(Math.max(1.5, Math.min(10, base)) * 10) / 10;
};

/** Vertical frame height (m) each size shows around the subject, and its field of view. */
const SIZE_FRAME: Record<PrevisShotSize, { frameH: number; fov: number; targetRatio: number }> = {
  ECU: { frameH: 0.16, fov: 22, targetRatio: 0.955 },
  CU: { frameH: 0.4, fov: 26, targetRatio: 0.925 },
  MCU: { frameH: 0.64, fov: 30, targetRatio: 0.87 },
  MS: { frameH: 0.98, fov: 35, targetRatio: 0.72 },
  MLS: { frameH: 1.45, fov: 38, targetRatio: 0.62 },
  WS: { frameH: 2.6, fov: 42, targetRatio: 0.5 },
  EWS: { frameH: 7.5, fov: 50, targetRatio: 0.45 },
};

const deg = (d: number) => (d * Math.PI) / 180;

/**
 * Camera for one shot. Actors share a line of action along x; cameras stay on +z
 * (the same side for every shot of the scene). A single subject is framed from 40°
 * off the line of action, from the partner's side (over the shoulder), so singles cut
 * together as shot/reverse shot and show the face three-quarter.
 */
export const cameraForShot = (
  size: PrevisShotSize,
  angle: PrevisShot['angle'],
  subjects: PrevisActor[],
  others: PrevisActor[],
  aspect = 16 / 9,
): PrevisCamera => {
  const frame = SIZE_FRAME[size];
  const people = subjects.length ? subjects : others.length ? others : [];
  const cx = people.length ? people.reduce((s, a) => s + a.position[0], 0) / people.length : 0;
  const cz = people.length ? people.reduce((s, a) => s + a.position[2], 0) / people.length : 0;
  const height = people.length ? people.reduce((s, a) => s + a.heightM, 0) / people.length : 1.75;
  const spreadX = people.length > 1 ? Math.max(...people.map((a) => a.position[0])) - Math.min(...people.map((a) => a.position[0])) : 0;
  const half = Math.tan(deg(frame.fov) / 2);
  let distance = frame.frameH / 2 / half;
  if (spreadX) distance = Math.max(distance, (spreadX / 2 + 0.6) / (half * aspect));
  const targetY = size === 'WS' || size === 'EWS' ? height * frame.targetRatio : height * frame.targetRatio;
  // Singles: shoot from the partner's side, 40° off the line, so A and B singles mirror each other.
  let dirX = 0;
  if (subjects.length === 1 && others.length) {
    const partnerX = others.reduce((s, a) => s + a.position[0], 0) / others.length;
    // Close shots sit near the line (over the shoulder); wider ones open up so the partner does not block.
    const offLine = size === 'ECU' || size === 'CU' || size === 'MCU' ? 40 : 55;
    dirX = Math.sign(partnerX - cx) * Math.cos(deg(offLine));
  }
  const dirZ = Math.sqrt(1 - dirX * dirX);
  let camY = targetY;
  if (angle === 'low') camY = Math.max(0.35, targetY - distance * 0.35);
  if (angle === 'high') camY = targetY + distance * 0.55;
  if (angle === 'overhead') camY = targetY + distance * 1.4;
  const horizontal = angle === 'overhead' ? distance * 0.25 : distance;
  return {
    position: v(cx + dirX * horizontal, camY, cz + dirZ * horizontal),
    target: v(cx, targetY, cz),
    fov: frame.fov,
  };
};

/** End camera of a move, relative to the start camera. */
export const applyMove = (start: PrevisCamera, move: CameraMove): PrevisCamera => {
  const [px, py, pz] = start.position;
  const [tx, ty, tz] = start.target;
  const dx = px - tx;
  const dz = pz - tz;
  switch (move) {
    case 'push': return { ...start, position: v(tx + dx * 0.7, py, tz + dz * 0.7) };
    case 'pull': return { ...start, position: v(tx + dx * 1.45, py + 0.2, tz + dz * 1.45) };
    case 'crane': return { ...start, position: v(px, py + 1.6, pz), target: v(tx, ty + 0.3, tz) };
    case 'truck': return { ...start, position: v(px + 1.2, py, pz), target: v(tx + 1.2, ty, tz) };
    case 'orbit': {
      const a = deg(35);
      return { ...start, position: v(tx + dx * Math.cos(a) - dz * Math.sin(a), py, tz + dx * Math.sin(a) + dz * Math.cos(a)) };
    }
    default: return { ...start };
  }
};

const nameMatches = (a: string, b: string) => {
  const x = lower(a).trim();
  const y = lower(b).trim();
  return x === y || (x.length > 2 && y.includes(x)) || (y.length > 2 && x.includes(y));
};

const locationFor = (slugline: string): PrevisLocation => {
  const exterior = /^\s*(ext|außen|aussen)\b/i.test(slugline) || /\bext\./i.test(slugline);
  return exterior
    ? { kind: 'exterior', widthM: 30, depthM: 30, wallHeightM: 0, floorColor: '#6f7a5c', wallColor: '#8a8f96', skyColor: '#a9c2d8' }
    : { kind: 'interior', widthM: 9, depthM: 7, wallHeightM: 3, floorColor: '#8a7a68', wallColor: '#c9c1b5', skyColor: '#1d1f24' };
};

/** Actors on one line of action: two face each other, more stand in an arc facing the camera side. */
export const layoutActors = (names: Array<{ name: string; referenceId?: string }>, makeId: (prefix: string) => string): PrevisActor[] => {
  const n = names.length;
  return names.map((entry, i) => {
    const spacing = n === 2 ? 1.4 : 1.1;
    const x = (i - (n - 1) / 2) * spacing;
    const z = n > 2 ? -Math.abs(x) * 0.25 : 0;
    const yaw = n === 2 ? (i === 0 ? 90 : -90) : 0;
    return { id: makeId('actor'), name: entry.name, referenceId: entry.referenceId, color: ACTOR_COLORS[i % ACTOR_COLORS.length], heightM: 1.75, position: v(x, 0, z), yaw };
  });
};

const forward = (yaw: number): [number, number] => [Math.sin(deg(yaw)), Math.cos(deg(yaw))];

export const buildPrevisFromStoryboard = (
  shots: StoryboardShotLike[],
  references: ReferenceLike[],
  makeId: (prefix: string) => string = (() => { let n = 0; return (p: string) => `${p}-${++n}`; })(),
): PrevisState => {
  const ordered = [...shots].sort((a, b) => (a.sceneNumber ?? 9999) - (b.sceneNumber ?? 9999) || (a.sceneShotNumber ?? a.shot) - (b.sceneShotNumber ?? b.shot) || a.shot - b.shot);
  const groups = new Map<string, StoryboardShotLike[]>();
  for (const shot of ordered) {
    const key = shot.sceneNumber !== undefined ? `n${shot.sceneNumber}` : `s${lower(shot.sceneSlugline) || 'scene'}`;
    groups.set(key, [...(groups.get(key) || []), shot]);
  }
  const characterRefs = references.filter((r) => r.type === 'character');
  const scenes: PrevisScene[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    const slugline = first.sceneSlugline || (first.sceneNumber !== undefined ? `Scene ${first.sceneNumber}` : 'Scene');
    const castNames: Array<{ name: string; referenceId?: string }> = [];
    for (const shot of group) {
      for (const name of shot.characters || []) {
        if (castNames.some((c) => nameMatches(c.name, name))) continue;
        const ref = characterRefs.find((r) => nameMatches(r.name, name));
        castNames.push({ name: ref?.name || name, referenceId: ref?.id });
      }
    }
    const actors = layoutActors(castNames, makeId);
    const location = locationFor(slugline);
    const productNames = Array.from(new Set(group.flatMap((s) => s.products || [])));
    const props: PrevisProp[] = productNames.map((name, i) => ({
      id: makeId('prop'), name, kind: 'box', position: v((i - (productNames.length - 1) / 2) * 1.2, 0.45, -1.6), yaw: 0, size: v(0.8, 0.9, 0.6), color: '#7d6b58',
    }));
    // Running positions so a walk in one shot carries into the next.
    const positions = new Map(actors.map((a) => [a.id, [...a.position] as PrevisVec3]));
    const prevShots: PrevisShot[] = group.map((shot, index) => {
      const text = [shot.shotLabel, shot.cameraPresetId, shot.cameraAngle, shot.description, shot.prompt].filter(Boolean).join(' ');
      const subjects = actors.filter((a) => (shot.characters || []).some((name) => nameMatches(a.name, name)));
      const speakerRef = shot.voiceCharacterId ? references.find((r) => r.id === shot.voiceCharacterId) : undefined;
      const speaker = speakerRef ? actors.find((a) => a.referenceId === speakerRef.id || nameMatches(a.name, speakerRef.name)) : subjects.length === 1 && shot.voiceoverText ? subjects[0] : undefined;
      const size = detectShotSize(text);
      const angle = detectAngle(text);
      const beats: PrevisActorBeat[] = actors.map((actor) => {
        const inShot = subjects.some((s) => s.id === actor.id) || !subjects.length;
        const action = inShot ? detectAction(shot.description || shot.prompt || '', speaker?.id === actor.id) : 'idle';
        const from = positions.get(actor.id)!;
        if (action === 'walk' || action === 'run') {
          // Walk away from the others (never into them); alone, walk the way the actor faces.
          const rest = actors.filter((o) => o.id !== actor.id).map((o) => positions.get(o.id)!);
          let [fx, fz] = forward(actor.yaw);
          if (rest.length) {
            const ax = from[0] - rest.reduce((sum, p) => sum + p[0], 0) / rest.length;
            const az = from[2] - rest.reduce((sum, p) => sum + p[2], 0) / rest.length - 0.6;
            const len = Math.hypot(ax, az) || 1;
            [fx, fz] = [ax / len, az / len];
          }
          const dist = action === 'run' ? 4 : 2;
          const to = v(from[0] + fx * dist, 0, from[2] + fz * dist);
          positions.set(actor.id, to);
          return { actorId: actor.id, action, from, to };
        }
        return { actorId: actor.id, action };
      });
      const leadAction = beats.find((b) => subjects.some((s) => s.id === b.actorId))?.action || 'idle';
      const atStart = actors.map((a) => ({ ...a, position: beats.find((b) => b.actorId === a.id)?.from || positions.get(a.id) || a.position }));
      const subjectActors = atStart.filter((a) => subjects.some((s) => s.id === a.id));
      const otherActors = atStart.filter((a) => !subjects.some((s) => s.id === a.id));
      const cameraStart = cameraForShot(size, angle, subjectActors, otherActors);
      return {
        id: makeId('shot'),
        shotNumber: shot.shot,
        label: shot.shotLabel || `${shot.sceneNumber ?? ''}${shot.sceneNumber !== undefined ? '.' : ''}${shot.sceneShotNumber ?? index + 1}`,
        description: shot.description || shot.prompt || '',
        durationS: estimateDuration(shot.voiceoverText, leadAction),
        size,
        angle,
        subjects: subjects.map((s) => s.id),
        cameraStart,
        cameraEnd: applyMove(cameraStart, detectMove(text)),
        beats,
        dialogue: shot.voiceoverText || undefined,
      };
    });
    scenes.push({ id: makeId('scene'), sceneNumber: first.sceneNumber, slugline, location, actors, props, shots: prevShots });
  }
  return { version: 1, scenes, activeSceneId: scenes[0]?.id };
};

/** Total length of a scene's animatic. */
export const sceneDuration = (scene: PrevisScene) => scene.shots.reduce((sum, shot) => sum + shot.durationS, 0);

/** The shot playing at time t (seconds from scene start) and the progress 0..1 inside it. */
export const shotAtTime = (scene: PrevisScene, t: number): { index: number; local: number; start: number } | null => {
  let start = 0;
  for (let i = 0; i < scene.shots.length; i += 1) {
    const d = scene.shots[i].durationS;
    if (t < start + d || i === scene.shots.length - 1) return { index: i, local: d > 0 ? Math.max(0, Math.min(1, (t - start) / d)) : 0, start };
    start += d;
  }
  return null;
};

const ease = (x: number) => x * x * (3 - 2 * x);
const lerp3 = (a: PrevisVec3, b: PrevisVec3, k: number): PrevisVec3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** Camera inside a shot at local progress 0..1 (eased). */
export const cameraAt = (shot: PrevisShot, local: number): PrevisCamera => {
  const k = ease(Math.max(0, Math.min(1, local)));
  return {
    position: lerp3(shot.cameraStart.position, shot.cameraEnd.position, k),
    target: lerp3(shot.cameraStart.target, shot.cameraEnd.target, k),
    fov: shot.cameraStart.fov + (shot.cameraEnd.fov - shot.cameraStart.fov) * k,
  };
};

/** Where an actor stands in a shot at local progress 0..1. */
export const actorPositionAt = (actor: PrevisActor, beat: PrevisActorBeat | undefined, local: number): PrevisVec3 =>
  beat?.from && beat.to ? lerp3(beat.from, beat.to, Math.max(0, Math.min(1, local))) : beat?.from || actor.position;
