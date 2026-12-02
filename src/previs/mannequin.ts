import * as THREE from 'three';
import type { PrevisAction } from './types.ts';

/**
 * A rigged previs mannequin built in code (no asset download, no licence question):
 * a real THREE.Skeleton in T-pose — the same rest pose as Mixamo rigs, so Mixamo
 * clips can be retargeted onto it — with rigid limbs parented to the bones, and a
 * library of built-in actions as AnimationClips. Faces +Z; its left side is +X.
 */

export const MANNEQUIN_BONES = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'shoulderL', 'upperArmL', 'lowerArmL', 'handL',
  'shoulderR', 'upperArmR', 'lowerArmR', 'handR',
  'upperLegL', 'lowerLegL', 'footL',
  'upperLegR', 'lowerLegR', 'footR',
] as const;
export type MannequinBone = (typeof MANNEQUIN_BONES)[number];

/** Mixamo bone for each mannequin bone (FBXLoader strips the colon: mixamorigHips). */
export const MIXAMO_NAMES: Record<MannequinBone, string> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine2', neck: 'Neck', head: 'Head',
  shoulderL: 'LeftShoulder', upperArmL: 'LeftArm', lowerArmL: 'LeftForeArm', handL: 'LeftHand',
  shoulderR: 'RightShoulder', upperArmR: 'RightArm', lowerArmR: 'RightForeArm', handR: 'RightHand',
  upperLegL: 'LeftUpLeg', lowerLegL: 'LeftLeg', footL: 'LeftFoot',
  upperLegR: 'RightUpLeg', lowerLegR: 'RightLeg', footR: 'RightFoot',
};

type BoneSpec = { parent: MannequinBone | null; offset: [number, number, number] };

// Offsets in metres for a 1.75 m figure; scaled by height.
const SPEC: Record<MannequinBone, BoneSpec> = {
  hips: { parent: null, offset: [0, 0.95, 0] },
  spine: { parent: 'hips', offset: [0, 0.12, 0] },
  chest: { parent: 'spine', offset: [0, 0.2, 0] },
  neck: { parent: 'chest', offset: [0, 0.2, 0] },
  head: { parent: 'neck', offset: [0, 0.1, 0] },
  shoulderL: { parent: 'chest', offset: [0.05, 0.15, 0] },
  upperArmL: { parent: 'shoulderL', offset: [0.13, 0, 0] },
  lowerArmL: { parent: 'upperArmL', offset: [0.28, 0, 0] },
  handL: { parent: 'lowerArmL', offset: [0.25, 0, 0] },
  shoulderR: { parent: 'chest', offset: [-0.05, 0.15, 0] },
  upperArmR: { parent: 'shoulderR', offset: [-0.13, 0, 0] },
  lowerArmR: { parent: 'upperArmR', offset: [-0.28, 0, 0] },
  handR: { parent: 'lowerArmR', offset: [-0.25, 0, 0] },
  upperLegL: { parent: 'hips', offset: [0.1, -0.05, 0] },
  lowerLegL: { parent: 'upperLegL', offset: [0, -0.43, 0] },
  footL: { parent: 'lowerLegL', offset: [0, -0.42, 0] },
  upperLegR: { parent: 'hips', offset: [-0.1, -0.05, 0] },
  lowerLegR: { parent: 'upperLegR', offset: [0, -0.43, 0] },
  footR: { parent: 'lowerLegR', offset: [0, -0.42, 0] },
};

export type Mannequin = {
  root: THREE.Group;
  /** Carries `.skeleton` for SkeletonUtils.retargetClip. */
  skinned: THREE.SkinnedMesh;
  bones: Record<MannequinBone, THREE.Bone>;
  mixer: THREE.AnimationMixer;
};

const limb = (material: THREE.Material, length: number, radius: number, axis: 'x' | 'y', sign: 1 | -1) => {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(0.01, length - radius * 2), 4, 10), material);
  if (axis === 'x') { mesh.rotation.z = Math.PI / 2; mesh.position.x = (sign * length) / 2; } else { mesh.position.y = (sign * length) / 2; }
  mesh.castShadow = true;
  return mesh;
};

export const createMannequin = (color: string, heightM = 1.75): Mannequin => {
  const scale = heightM / 1.75;
  const root = new THREE.Group();
  root.name = 'mannequin';
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.05 });
  const joint = new THREE.MeshStandardMaterial({ color: '#2b2b30', roughness: 0.8 });
  const bones = {} as Record<MannequinBone, THREE.Bone>;
  for (const name of MANNEQUIN_BONES) {
    const bone = new THREE.Bone();
    bone.name = name;
    const [x, y, z] = SPEC[name].offset;
    bone.position.set(x * scale, y * scale, z * scale);
    bones[name] = bone;
    const parent = SPEC[name].parent;
    if (parent) bones[parent].add(bone);
  }
  root.add(bones.hips);
  const r = 0.055 * scale;
  // Torso, pelvis, head
  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.3 * scale, 0.16 * scale, 0.18 * scale), material);
  bones.hips.add(pelvis);
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36 * scale, 0.42 * scale, 0.2 * scale), material);
  torso.position.y = 0.06 * scale;
  bones.chest.add(torso);
  const belly = new THREE.Mesh(new THREE.BoxGeometry(0.3 * scale, 0.2 * scale, 0.18 * scale), material);
  belly.position.y = 0.06 * scale;
  bones.spine.add(belly);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.11 * scale, 18, 14), material);
  head.position.y = 0.11 * scale;
  head.scale.set(0.9, 1.1, 1);
  bones.head.add(head);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.04 * scale, 0.04 * scale, 0.06 * scale), joint);
  nose.position.set(0, 0.1 * scale, 0.1 * scale);
  bones.head.add(nose);
  bones.neck.add(limb(material, 0.1 * scale, 0.045 * scale, 'y', 1));
  // Arms along ±X, legs along -Y
  for (const side of ['L', 'R'] as const) {
    const sign = side === 'L' ? 1 : -1;
    bones[`upperArm${side}`].add(limb(material, 0.28 * scale, r, 'x', sign));
    bones[`lowerArm${side}`].add(limb(material, 0.25 * scale, r * 0.85, 'x', sign));
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.1 * scale, 0.03 * scale, 0.08 * scale), joint);
    hand.position.x = sign * 0.05 * scale;
    bones[`hand${side}`].add(hand);
    bones[`upperLeg${side}`].add(limb(material, 0.43 * scale, r * 1.35, 'y', -1));
    bones[`lowerLeg${side}`].add(limb(material, 0.42 * scale, r * 1.1, 'y', -1));
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.1 * scale, 0.06 * scale, 0.24 * scale), joint);
    foot.position.set(0, -0.03 * scale, 0.06 * scale);
    bones[`foot${side}`].add(foot);
  }
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true; });
  root.updateMatrixWorld(true);
  // Invisible skinned mesh that owns the skeleton (bind pose = T-pose) for retargeting.
  const skeleton = new THREE.Skeleton(MANNEQUIN_BONES.map((name) => bones[name]));
  const skinned = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ visible: false }));
  skinned.bind(skeleton);
  // Only carries the skeleton for retargeting; never rendered (it has no geometry).
  skinned.visible = false;
  root.add(skinned);
  return { root, skinned, bones, mixer: new THREE.AnimationMixer(root) };
};

/* ─── Built-in actions ─── */

type Euler3 = [number, number, number];
type Pose = Partial<Record<MannequinBone, Euler3>> & { hipY?: number };
const D = Math.PI / 180;

// Arms down from the T-pose.
const REST: Pose = { upperArmL: [0, 0, -78], upperArmR: [0, 0, 78], lowerArmL: [0, 0, -6], lowerArmR: [0, 0, 6] };
const with_ = (pose: Pose): Pose => ({ ...REST, ...pose });

const clipFromPoses = (name: string, keys: Array<{ t: number; pose: Pose }>, heightScale = 1): THREE.AnimationClip => {
  const times = keys.map((k) => k.t);
  const tracks: THREE.KeyframeTrack[] = [];
  for (const bone of MANNEQUIN_BONES) {
    if (!keys.some((k) => k.pose[bone])) continue;
    const values: number[] = [];
    for (const k of keys) {
      const [x, y, z] = k.pose[bone] || [0, 0, 0];
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(x * D, y * D, z * D, 'XYZ'));
      values.push(q.x, q.y, q.z, q.w);
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, times, values));
  }
  if (keys.some((k) => k.pose.hipY !== undefined)) {
    tracks.push(new THREE.VectorKeyframeTrack('hips.position', times, keys.flatMap((k) => [0, (k.pose.hipY ?? 0.95) * heightScale, 0])));
  }
  return new THREE.AnimationClip(name, times[times.length - 1], tracks);
};

const walkCycle = (name: string, period: number, swing: number, lean: number, bounce: number) => clipFromPoses(name, [0, 0.25, 0.5, 0.75, 1].map((p) => {
  const s = Math.sin(p * Math.PI * 2);
  const c = Math.cos(p * Math.PI * 2);
  return {
    t: p * period,
    pose: with_({
      spine: [lean, s * 4, 0],
      upperLegL: [-s * swing, 0, 0], upperLegR: [s * swing, 0, 0],
      lowerLegL: [Math.max(0, c) * swing * 1.2, 0, 0], lowerLegR: [Math.max(0, -c) * swing * 1.2, 0, 0],
      upperArmL: [s * swing * 0.8, 0, -78], upperArmR: [-s * swing * 0.8, 0, 78],
      lowerArmL: [0, -15 - swing * 0.3, -6], lowerArmR: [0, 15 + swing * 0.3, 6],
      hipY: 0.95 - Math.abs(c) * bounce,
    }),
  };
}));

export const buildActionClips = (heightScale = 1): Record<PrevisAction, THREE.AnimationClip> => ({
  idle: clipFromPoses('idle', [0, 1.5, 3].map((t, i) => ({ t, pose: with_({ chest: [i === 1 ? -2 : 0, 0, 0], head: [i === 1 ? 2 : 0, 0, 0] }) }))),
  walk: walkCycle('walk', 1.05, 28, 3, 0.02),
  run: walkCycle('run', 0.66, 48, 12, 0.05),
  talk: clipFromPoses('talk', [0, 0.5, 1, 1.5, 2].map((t, i) => ({
    t,
    pose: with_({
      head: [i % 2 ? 4 : -2, i % 2 ? 6 : -4, 0],
      upperArmR: [0, -25, 60 + (i % 2 ? -12 : 0)], lowerArmR: [0, 70 + (i % 2 ? 20 : 0), 0],
      upperArmL: [0, 10, -72], lowerArmL: [0, -30, -6],
    }),
  }))),
  sit: clipFromPoses('sit', [0, 1].map((t) => ({ t, pose: with_({ upperLegL: [-88, 0, 0], upperLegR: [-88, 0, 0], lowerLegL: [88, 0, 0], lowerLegR: [88, 0, 0], spine: [6, 0, 0], hipY: 0.5 }) })), heightScale),
  point: clipFromPoses('point', [0, 0.4, 2].map((t, i) => ({ t, pose: with_({ upperArmR: i ? [0, 85, 0] : [0, 0, 78], lowerArmR: [0, 0, 0], head: [0, i ? -10 : 0, 0] }) }))),
  punch: clipFromPoses('punch', [0, 0.15, 0.3, 0.6].map((t, i) => ({
    t,
    pose: with_({
      spine: [5, i === 1 ? -20 : 10, 0],
      upperArmR: i === 1 ? [0, 88, 0] : [0, 40, 60], lowerArmR: i === 1 ? [0, 0, 0] : [0, 110, 0],
      upperArmL: [0, -40, -60], lowerArmL: [0, -110, 0],
      upperLegL: [-20, 0, 0], upperLegR: [15, 0, 0],
    }),
  }))),
  fall: clipFromPoses('fall', [0, 0.5, 1].map((t, i) => ({ t, pose: with_({ hips: [i === 0 ? 0 : i === 1 ? -45 : -88, 0, 0], hipY: i === 0 ? 0.95 : i === 1 ? 0.6 : 0.18, upperArmL: [0, 0, -40], upperArmR: [0, 0, 40] }) })), heightScale),
  wave: clipFromPoses('wave', [0, 0.3, 0.6, 0.9, 1.2].map((t, i) => ({ t, pose: with_({ upperArmR: [0, 0, -10], lowerArmR: [0, 0, i % 2 ? -40 : -75] }) }))),
  look: clipFromPoses('look', [0, 1, 2, 3].map((t, i) => ({ t, pose: with_({ head: [0, [0, 35, -35, 0][i], 0], neck: [0, [0, 10, -10, 0][i], 0] }) }))),
});

/** Built-in actions that play once and hold the last pose. */
export const ONE_SHOT_ACTIONS: PrevisAction[] = ['sit', 'fall', 'point'];
