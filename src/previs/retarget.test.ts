import test from 'node:test';
import assert from 'node:assert/strict';

import { matchSourceBones, normalizeBoneName } from './retarget.ts';

const MIXAMO = ['mixamorigHips', 'mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2', 'mixamorigNeck', 'mixamorigHead',
  'mixamorigLeftShoulder', 'mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand',
  'mixamorigRightShoulder', 'mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand',
  'mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot', 'mixamorigRightUpLeg', 'mixamorigRightLeg', 'mixamorigRightFoot'];

test('normalizes Mixamo, colon and Blender spellings', () => {
  assert.equal(normalizeBoneName('mixamorig:LeftArm'), 'leftarm');
  assert.equal(normalizeBoneName('mixamorigLeftForeArm'), 'leftforearm');
  assert.equal(normalizeBoneName('upper_arm.L'), 'upperarml');
  assert.equal(normalizeBoneName('DEF-thigh.R'), 'thighr');
});

test('maps every mannequin bone onto a Mixamo rig', () => {
  const map = matchSourceBones(MIXAMO);
  assert.equal(Object.keys(map).length, 19);
  assert.equal(map.chest, 'mixamorigSpine2');
  assert.equal(map.upperArmL, 'mixamorigLeftArm');
  assert.equal(map.lowerLegR, 'mixamorigRightLeg');
});

test('maps a generic/Blender humanoid', () => {
  const map = matchSourceBones(['pelvis', 'spine_01', 'spine_02', 'neck_01', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'thigh_l', 'calf_l', 'foot_l']);
  assert.equal(map.hips, 'pelvis');
  assert.equal(map.upperArmL, 'upperarm_l');
  assert.equal(map.lowerLegL, 'calf_l');
});
