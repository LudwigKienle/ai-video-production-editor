import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { MANNEQUIN_BONES, MIXAMO_NAMES, type Mannequin, type MannequinBone } from './mannequin.ts';

/**
 * Bring animation clips from other rigs (Mixamo FBX the user downloaded, GLB
 * characters, Blender exports) onto the previs mannequin with three's
 * SkeletonUtils.retargetClip. Source bones are matched by name, tolerant of
 * prefixes like "mixamorig:" and of left/right spellings. Position tracks are
 * dropped: the previs moves actors through the set itself.
 */

const ALIASES: Record<MannequinBone, string[]> = {
  hips: ['hips', 'hip', 'pelvis', 'root'],
  spine: ['spine', 'spine1', 'spine01', 'spine_01'],
  chest: ['spine2', 'chest', 'spine02', 'spine_02', 'upperchest', 'spine1'],
  neck: ['neck', 'neck1', 'neck_01'],
  head: ['head'],
  shoulderL: ['leftshoulder', 'shoulderl', 'claviclel', 'lshoulder'],
  upperArmL: ['leftarm', 'upperarml', 'leftupperarm', 'larm', 'upperarm_l', 'arml'],
  lowerArmL: ['leftforearm', 'forearml', 'lowerarml', 'leftlowerarm', 'lforearm'],
  handL: ['lefthand', 'handl', 'lhand'],
  shoulderR: ['rightshoulder', 'shoulderr', 'clavicler', 'rshoulder'],
  upperArmR: ['rightarm', 'upperarmr', 'rightupperarm', 'rarm', 'upperarm_r', 'armr'],
  lowerArmR: ['rightforearm', 'forearmr', 'lowerarmr', 'rightlowerarm', 'rforearm'],
  handR: ['righthand', 'handr', 'rhand'],
  upperLegL: ['leftupleg', 'thighl', 'upperlegl', 'leftupperleg', 'lthigh', 'leftthigh'],
  lowerLegL: ['leftleg', 'shinl', 'calfl', 'lowerlegl', 'leftlowerleg', 'lcalf'],
  footL: ['leftfoot', 'footl', 'lfoot'],
  upperLegR: ['rightupleg', 'thighr', 'upperlegr', 'rightupperleg', 'rthigh', 'rightthigh'],
  lowerLegR: ['rightleg', 'shinr', 'calfr', 'lowerlegr', 'rightlowerleg', 'rcalf'],
  footR: ['rightfoot', 'footr', 'rfoot'],
};

/** "mixamorig:LeftArm" → "leftarm", "upper_arm.L" → "upperarml". */
export const normalizeBoneName = (name: string) =>
  name.toLowerCase().replace(/^mixamorig\d*[:_]?/, '').replace(/^(armature|bip0?1|def|org)[_:.\s-]*/, '').replace(/[\s_.:-]/g, '');

/** Mannequin bone → source bone name, for every bone that has a match. */
export const matchSourceBones = (sourceNames: string[]): Partial<Record<MannequinBone, string>> => {
  const byNormal = new Map(sourceNames.map((name) => [normalizeBoneName(name), name]));
  const out: Partial<Record<MannequinBone, string>> = {};
  for (const bone of MANNEQUIN_BONES) {
    const candidates = [normalizeBoneName(MIXAMO_NAMES[bone]), ...ALIASES[bone]];
    const hit = candidates.map((c) => byNormal.get(c)).find(Boolean);
    if (hit) out[bone] = hit;
  }
  return out;
};

const findSkinned = (object: THREE.Object3D): THREE.SkinnedMesh | null => {
  let found: THREE.SkinnedMesh | null = null;
  object.traverse((o) => { if (!found && (o as THREE.SkinnedMesh).isSkinnedMesh) found = o as THREE.SkinnedMesh; });
  return found;
};

export type LoadedRig = { object: THREE.Object3D; clips: THREE.AnimationClip[]; skinned: THREE.SkinnedMesh | null };

/** Loads an FBX/GLB/GLTF file and keeps its animations (unlike the set loader). */
export const loadRig = async (url: string, format?: string): Promise<LoadedRig> => {
  const ext = (format || url.split('?')[0].split('.').pop() || '').toLowerCase();
  if (ext === 'fbx') {
    const object = await new FBXLoader().loadAsync(url);
    return { object, clips: object.animations || [], skinned: findSkinned(object) };
  }
  const gltf = await new GLTFLoader().loadAsync(url);
  return { object: gltf.scene, clips: gltf.animations || [], skinned: findSkinned(gltf.scene) };
};

/** Retargets every clip of a loaded rig onto the mannequin. Returns in-place clips. */
export const retargetOntoMannequin = (mannequin: Mannequin, rig: LoadedRig): THREE.AnimationClip[] => {
  if (!rig.skinned || !rig.clips.length) throw new Error('No skeleton or no animation in this file.');
  const sourceNames = rig.skinned.skeleton.bones.map((b) => b.name);
  const map = matchSourceBones(sourceNames);
  const matched = Object.keys(map).length;
  if (matched < 10) throw new Error(`Only ${matched} of ${MANNEQUIN_BONES.length} bones matched — this rig is not humanoid enough to retarget.`);
  const names: Record<string, string> = {};
  for (const [bone, source] of Object.entries(map)) names[bone] = source!;
  // The source helper is posed by its own mixer inside retargetClip; scale differences
  // (Mixamo is in centimetres) only matter for positions, which are dropped below.
  return rig.clips.map((clip) => {
    const converted = SkeletonUtils.retargetClip(mannequin.skinned, rig.skinned!, clip, { names, hip: map.hips, fps: 30 } as never);
    converted.tracks = converted.tracks.filter((track) => track.name.endsWith('.quaternion'));
    converted.name = clip.name || 'clip';
    return converted;
  });
};
