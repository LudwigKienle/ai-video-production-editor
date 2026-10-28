/**
 * Burst Frame → storyboard (per scene). Pure logic shared by the Storyboard
 * panel and the storyboard_burst_* MCP tools:
 *
 * - which shots belong to a scene, which frame is the source (establishing /
 *   first shot with a frame, or one the user picks)
 * - the scene's planned coverage as camera-only lines, and a deterministic
 *   20-shot list built from it (planned shots first, then missing coverage)
 * - names for new shots from a burst line ("[07] medium close-up from camera-left")
 * - applying chosen stills: fill empty frames in order, replace only frames
 *   the user explicitly chose, create new shots after the scene. Nothing is
 *   overwritten without an explicit choice; a replaced frame stays a version.
 */
import type { ShotPrompt } from '../types';
import { screenOrder, establishingShotOf } from '../utils/shotOrder.ts';
import { BURST_SHOT_LIBRARY, stripLock, type BurstSubjectKind } from './burstFrame.ts';

export const BURST_PROVENANCE = 'Burst Frame';

/** One extracted still of a burst video. */
export type BurstStill = {
  /** 1–20, matches the shot list number. */
  index: number;
  /** Seconds into the burst video. */
  time: number;
  /** Image URL (data: URL or media URL). */
  url: string;
  /** Media bin item that holds the still. */
  mediaId?: string;
  /** The burst shot list line for this still (without number and lock). */
  line: string;
};

export const shotHasFrame = (shot: Pick<ShotPrompt, 'imageUrl' | 'imageVersions'>) =>
  Boolean(shot.imageUrl || (shot.imageVersions && shot.imageVersions.some(Boolean)));

/** Shots of one scene in screen order. */
export const sceneShots = (shots: ShotPrompt[], sceneNumber: number) =>
  screenOrder(shots.filter((shot) => Number(shot.sceneNumber) === sceneNumber));

/** Scene numbers that have shots, plus the script's scenes. */
export const listBurstScenes = (shots: ShotPrompt[], scriptScenes: Array<{ sceneNumber: number; slugline?: string }> = []) => {
  const map = new Map<number, { sceneNumber: number; slugline: string; shotCount: number; emptyCount: number }>();
  for (const scene of scriptScenes) map.set(scene.sceneNumber, { sceneNumber: scene.sceneNumber, slugline: scene.slugline || `SCENE ${scene.sceneNumber}`, shotCount: 0, emptyCount: 0 });
  for (const shot of shots) {
    if (!Number.isFinite(shot.sceneNumber)) continue;
    const n = Number(shot.sceneNumber);
    const entry = map.get(n) ?? { sceneNumber: n, slugline: shot.sceneSlugline || `SCENE ${n}`, shotCount: 0, emptyCount: 0 };
    entry.shotCount += 1;
    if (!shotHasFrame(shot)) entry.emptyCount += 1;
    if (!entry.slugline && shot.sceneSlugline) entry.slugline = shot.sceneSlugline;
    map.set(n, entry);
  }
  return [...map.values()].sort((a, b) => a.sceneNumber - b.sceneNumber);
};

/**
 * Default source frame: the scene's establishing/wide shot if it has a frame,
 * else the first shot with a frame. Null when no shot of the scene has one.
 */
export function defaultBurstSource(shots: ShotPrompt[], sceneNumber: number): ShotPrompt | null {
  const scene = sceneShots(shots, sceneNumber);
  const withFrame = scene.filter(shotHasFrame);
  if (!withFrame.length) return null;
  const first = scene[0];
  const isWide = (shot: ShotPrompt) => /\b(wide|establishing|master|extreme_wide)\b/i.test([shot.shotTypePresetId, shot.description?.slice(0, 40), shot.prompt?.slice(0, 60)].filter(Boolean).join(' '));
  if (first && shotHasFrame(first) && isWide(first)) return first;
  const establishing = first ? establishingShotOf<ShotPrompt>(shots, first.shot, shotHasFrame) : null;
  if (establishing && Number(establishing.sceneNumber) === sceneNumber) return establishing;
  return withFrame[0];
}

export const shotFrameUrl = (shot: Pick<ShotPrompt, 'imageUrl' | 'imageVersions' | 'selectedVersionIndex'>): string | null => {
  if (shot.imageUrl) return shot.imageUrl;
  const versions = (shot.imageVersions || []).filter(Boolean);
  if (!versions.length) return null;
  return versions[shot.selectedVersionIndex ?? versions.length - 1] || versions[versions.length - 1];
};

// ------------------------------------------------------------ coverage lines

const FRAMING_BY_PRESET: Record<string, string> = {
  extreme_closeup: 'Extreme close-up of the defining detail',
  closeup: 'Tight close-up of the subject',
  medium: 'Medium shot',
  cowboy: 'Medium-wide cowboy framing',
  full_body: 'Full-body framing',
  ots: 'Over-the-shoulder reverse view inside the visible set',
  wide: 'Wide view of the whole set',
  extreme_wide: 'Extreme wide view of the location',
  establishing: 'Wide establishing view',
  low_angle: 'Low angle looking slightly upward',
  worms_eye: "Worm's-eye view from floor level",
  high_angle: 'High angle looking down',
  overhead: 'Overhead top-down view',
  pov: 'Point-of-view framing',
  b_roll: 'Insert detail of a visible prop',
  dutch: 'Dutch-angle framing',
  rack_focus: 'Shallow-focus framing with the focus on the subject',
};

const FRAMING_WORDS: Array<[RegExp, string]> = [
  [/\b(extreme close[- ]?up|ecu|macro)\b/i, 'Extreme close-up of the defining detail'],
  [/\b(medium close[- ]?up|mcu)\b/i, 'Medium close-up'],
  [/\b(close[- ]?up|closeup|\bcu\b)\b/i, 'Tight close-up of the subject'],
  [/\b(over[- ]the[- ]shoulder|ots|reverse)\b/i, 'Over-the-shoulder reverse view inside the visible set'],
  [/\b(insert|detail)\b/i, 'Insert detail of a visible prop'],
  [/\b(establishing|master|extreme wide|wide|long shot|full shot)\b/i, 'Wide view of the whole set'],
  [/\b(medium|mid[- ]shot|two[- ]shot)\b/i, 'Medium shot'],
  [/\b(low angle|worm)\b/i, 'Low angle looking slightly upward'],
  [/\b(high angle|overhead|top[- ]down|bird)\b/i, 'High angle looking down'],
  [/\b(profile|side view)\b/i, 'Clean side-profile view'],
];

const ANGLE_WORDS: Array<[RegExp, string]> = [
  [/\b(camera[- ]left|from the left|left side|frame left|three[- ]quarter left|3\/4 left)\b/i, 'from camera-left'],
  [/\b(camera[- ]right|from the right|right side|frame right|three[- ]quarter right|3\/4 right)\b/i, 'from camera-right'],
  [/\b(from behind|rear|back view)\b/i, 'from behind'],
  [/\b(frontal|head[- ]on|from the front)\b/i, 'frontal'],
  [/\b(eye[- ]level)\b/i, 'at eye level'],
];

/**
 * A planned storyboard shot as a camera-only line (framing + angle): story
 * actions from the description never reach the burst prompt.
 */
export function coverageLineForShot(shot: Pick<ShotPrompt, 'shotTypePresetId' | 'cameraAngle' | 'description'>): string {
  const text = [shot.cameraAngle, shot.description?.slice(0, 120)].filter(Boolean).join(' ');
  const framing = (shot.shotTypePresetId && FRAMING_BY_PRESET[shot.shotTypePresetId])
    || FRAMING_WORDS.find(([pattern]) => pattern.test(text))?.[1]
    || 'Medium shot';
  const angle = ANGLE_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  return angle && !framing.includes(angle) ? `${framing} ${angle}` : framing;
}

/** Planned coverage of a scene (excluding the source shot), camera-only, in screen order. */
export const sceneCoverageLines = (shots: ShotPrompt[], sceneNumber: number, sourceShot?: number | null) =>
  sceneShots(shots, sceneNumber).filter((shot) => shot.shot !== sourceShot).map(coverageLineForShot);

const category = (line: string) => {
  const text = line.toLowerCase();
  if (/extreme close|macro/.test(text)) return 'ecu';
  if (/insert/.test(text)) return 'insert';
  if (/close-up|portrait/.test(text)) return 'cu';
  if (/over-the-shoulder|rear|reverse/.test(text)) return 'reverse';
  if (/wide|establishing/.test(text)) return 'wide';
  if (/low|floor/.test(text)) return 'low';
  if (/high angle|overhead|looking down/.test(text)) return 'high';
  if (/profile|side/.test(text)) return 'profile';
  return 'medium';
};

/**
 * Deterministic 20-shot list for a scene: [01] matches the start frame, then
 * the scene's planned coverage in order, then library setups for coverage the
 * scene still lacks (each category at most twice), so the stills line up with
 * the scene's shots in order.
 */
export function buildSceneBurstShots(plannedLines: string[], subjectKind: BurstSubjectKind = 'person'): string[] {
  const library = subjectKind === 'object' ? BURST_SHOT_LIBRARY.object : subjectKind === 'landscape' || subjectKind === 'architecture' ? BURST_SHOT_LIBRARY.place : BURST_SHOT_LIBRARY.person;
  const out = [library[0], ...plannedLines.slice(0, 19)];
  const counts = new Map<string, number>();
  for (const line of out) counts.set(category(line), (counts.get(category(line)) ?? 0) + 1);
  const rest = library.slice(1).filter((line) => !out.includes(line));
  for (const line of rest) {
    if (out.length >= 20) break;
    const key = category(line);
    if ((counts.get(key) ?? 0) >= 2) continue;
    out.push(line);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const line of rest) {
    if (out.length >= 20) break;
    if (!out.includes(line)) out.push(line);
  }
  return out.slice(0, 20);
}

// ------------------------------------------------------------ naming

const LABEL_FRAMINGS: Array<[RegExp, string, string]> = [
  [/extreme close-up|macro/i, 'extreme close-up', 'extreme_closeup'],
  [/medium close-up/i, 'medium close-up', 'closeup'],
  [/close-up|portrait/i, 'close-up', 'closeup'],
  [/insert/i, 'insert', 'b_roll'],
  [/over-the-shoulder/i, 'over-the-shoulder', 'ots'],
  [/rear three-quarter|reverse/i, 'reverse', 'ots'],
  [/establishing/i, 'establishing wide', 'establishing'],
  [/extreme wide/i, 'extreme wide', 'extreme_wide'],
  [/\bwide\b/i, 'wide', 'wide'],
  [/full-body/i, 'full shot', 'full_body'],
  [/cowboy/i, 'cowboy', 'cowboy'],
  [/side-profile|profile|side view/i, 'profile', 'medium'],
  [/low (floor-level |ground-level )?angle|floor-level|worm/i, 'low angle', 'low_angle'],
  [/high angle|overhead|looking down/i, 'high angle', 'high_angle'],
  [/telephoto|longer focal length/i, 'medium telephoto', 'medium'],
  [/\bmedium\b|three-quarter/i, 'medium', 'medium'],
  [/deep-focus|rack|focus|sharp.*soft|soft in front/i, 'focus pull frame', 'rack_focus'],
  [/framed through/i, 'foreground frame', 'medium'],
  [/frontal|hero/i, 'frontal medium', 'medium'],
];

/** "[07] medium close-up from camera-left" plus shot type preset and camera angle for a new shot. */
export function burstShotNaming(index: number, line: string): { label: string; framing: string; shotTypePresetId: string; cameraAngle?: string } {
  const text = stripLock(line);
  const hit = LABEL_FRAMINGS.find(([pattern]) => pattern.test(text));
  const framing = hit?.[1] ?? text.split(/[,:]/)[0].split(/\s+/).slice(0, 5).join(' ').toLowerCase();
  const angle = /\bleft\b/i.test(text) ? 'from camera-left' : /\bright\b/i.test(text) ? 'from camera-right' : /\brear\b|behind/i.test(text) ? 'from behind' : undefined;
  const number = String(index).padStart(2, '0');
  return {
    label: `[${number}] ${framing}${angle ? ` ${angle}` : ''}`,
    framing,
    shotTypePresetId: hit?.[2] ?? 'medium',
    cameraAngle: angle ? `${framing} ${angle}` : framing,
  };
}

// ------------------------------------------------------------ applying stills

export type BurstAssignment = {
  /** Still number 1–20. */
  still: number;
  /** Target storyboard shot number (global `shot`). */
  shot: number;
  /** Required to put the still on a shot that already has a frame (the old frame stays a version). */
  replace?: boolean;
};

export type BurstApplySelection = {
  /** Stills that fill the scene's empty frames, in order. */
  fillEmpty?: number[];
  /** Explicit still → shot choices. */
  assignments?: BurstAssignment[];
  /** Stills that become new shots after the scene's last shot. */
  createShots?: number[];
};

export type BurstApplyChange =
  | { kind: 'filled'; shot: number; still: number }
  | { kind: 'replaced'; shot: number; still: number }
  | { kind: 'created'; shot: number; still: number; label: string };
export type BurstApplySkip = { still: number; shot?: number; reason: string };

export type BurstApplyResult = { shotPrompts: ShotPrompt[]; changes: BurstApplyChange[]; skipped: BurstApplySkip[] };

const versionList = (shot: ShotPrompt) => {
  const list = (shot.imageVersions || []).filter(Boolean);
  return shot.imageUrl && !list.includes(shot.imageUrl) ? [...list, shot.imageUrl] : list;
};

const withFrame = (shot: ShotPrompt, still: BurstStill, note: string): ShotPrompt => {
  const list = versionList(shot);
  const next = list.includes(still.url) ? list : [...list, still.url];
  return {
    ...shot,
    imageUrl: still.url,
    imageVersions: next,
    selectedVersionIndex: next.indexOf(still.url),
    generatedBy: BURST_PROVENANCE,
    analysisNotes: [...(shot.analysisNotes || []).filter((entry) => !entry.startsWith(`${BURST_PROVENANCE}:`)), note],
  };
};

/**
 * Applies the user's choice of stills to a scene. Rules:
 * - fillEmpty goes to the scene's shots without a frame, in screen order;
 * - an assignment to a shot that has a frame needs replace: true (else skipped);
 * - each still and each shot is used once; createShots adds new shots after
 *   the scene's last shot with the next free shot numbers (existing numbers
 *   never change).
 */
export function applyBurstStills(
  shots: ShotPrompt[],
  sceneNumber: number,
  stills: BurstStill[],
  selection: BurstApplySelection,
  meta: { modelLabel?: string; sourceShot?: number | null; jobId?: string } = {},
): BurstApplyResult {
  const byIndex = new Map(stills.map((still) => [still.index, still]));
  const changes: BurstApplyChange[] = [];
  const skipped: BurstApplySkip[] = [];
  const usedStills = new Set<number>();
  const usedShots = new Set<number>();
  const next = new Map(shots.map((shot) => [shot.shot, shot]));
  const sceneList = sceneShots(shots, sceneNumber);
  if (!sceneList.length && !(selection.createShots?.length)) throw new Error(`Scene ${sceneNumber} has no storyboard shots.`);
  const note = (still: BurstStill) =>
    `${BURST_PROVENANCE}: still [${String(still.index).padStart(2, '0')}] at ${still.time.toFixed(2)} s${meta.modelLabel ? ` · ${meta.modelLabel}` : ''}${meta.sourceShot ? ` · source shot ${meta.sourceShot}` : ''}${meta.jobId ? ` · ${meta.jobId}` : ''} · ${still.line}`;
  const takeStill = (index: number, shot?: number): BurstStill | null => {
    const still = byIndex.get(index);
    if (!still) { skipped.push({ still: index, shot, reason: 'No such still.' }); return null; }
    if (usedStills.has(index)) { skipped.push({ still: index, shot, reason: 'Still already used.' }); return null; }
    return still;
  };

  for (const assignment of selection.assignments || []) {
    const target = next.get(assignment.shot);
    if (!target || Number(target.sceneNumber) !== sceneNumber) { skipped.push({ still: assignment.still, shot: assignment.shot, reason: `Shot ${assignment.shot} is not in scene ${sceneNumber}.` }); continue; }
    if (usedShots.has(target.shot)) { skipped.push({ still: assignment.still, shot: target.shot, reason: 'Shot already got a still.' }); continue; }
    const hasFrame = shotHasFrame(target);
    if (hasFrame && !assignment.replace) { skipped.push({ still: assignment.still, shot: target.shot, reason: 'Shot already has a frame; pass replace: true to use the still (the old frame stays a version).' }); continue; }
    const still = takeStill(assignment.still, target.shot);
    if (!still) continue;
    next.set(target.shot, withFrame(target, still, note(still)));
    usedStills.add(still.index);
    usedShots.add(target.shot);
    changes.push({ kind: hasFrame ? 'replaced' : 'filled', shot: target.shot, still: still.index });
  }

  const empty = sceneList.filter((shot) => !shotHasFrame(shot) && !usedShots.has(shot.shot));
  for (const index of selection.fillEmpty || []) {
    const target = empty.shift();
    if (!target) { skipped.push({ still: index, reason: `Scene ${sceneNumber} has no empty frame left.` }); continue; }
    const still = takeStill(index, target.shot);
    if (!still) { empty.unshift(target); continue; }
    next.set(target.shot, withFrame(target, still, note(still)));
    usedStills.add(still.index);
    usedShots.add(target.shot);
    changes.push({ kind: 'filled', shot: target.shot, still: still.index });
  }

  const created: Array<{ shot: ShotPrompt; still: BurstStill; label: string }> = [];
  const template = sceneList[sceneList.length - 1];
  let nextNumber = shots.reduce((max, shot) => Math.max(max, shot.shot), 0);
  let nextSceneShot = sceneList.reduce((max, shot, i) => Math.max(max, Number.isFinite(shot.sceneShotNumber) ? Number(shot.sceneShotNumber) : i + 1), 0);
  for (const index of selection.createShots || []) {
    const still = takeStill(index);
    if (!still) continue;
    usedStills.add(still.index);
    const naming = burstShotNaming(still.index, still.line);
    nextNumber += 1;
    nextSceneShot += 1;
    const shot: ShotPrompt = withFrame({
      shot: nextNumber,
      sceneNumber,
      sceneShotNumber: nextSceneShot,
      shotLabel: `${sceneNumber}.${nextSceneShot}`,
      sceneSlugline: template?.sceneSlugline,
      description: `${naming.label} — ${still.line}`,
      prompt: `${still.line}. Same subject, wardrobe, set and light as the scene's start frame.`,
      characters: template?.characters ? [...template.characters] : [],
      environment: template?.environment ?? null,
      products: template?.products ? [...template.products] : [],
      shotTypePresetId: naming.shotTypePresetId,
      cameraAngle: naming.cameraAngle,
      lightingPresetId: template?.lightingPresetId,
      cameraPresetId: template?.cameraPresetId,
      lensPresetId: template?.lensPresetId,
      cameraMovementPreset: 'none',
      contextReferences: [],
    }, still, note(still));
    created.push({ shot, still, label: naming.label });
    changes.push({ kind: 'created', shot: shot.shot, still: still.index, label: naming.label });
  }
  const updated = shots.map((shot) => next.get(shot.shot) ?? shot);
  if (created.length) {
    // New shots get the next free shot numbers (no renumbering, so links to
    // existing shot numbers stay valid) and sit right after the scene's last shot.
    const lastIndex = updated.reduce((last, shot, i) => (Number(shot.sceneNumber) === sceneNumber ? i : last), -1);
    const insertAt = lastIndex >= 0 ? lastIndex + 1 : updated.length;
    return { shotPrompts: [...updated.slice(0, insertAt), ...created.map((entry) => entry.shot), ...updated.slice(insertAt)], changes, skipped };
  }
  return { shotPrompts: updated, changes, skipped };
}
