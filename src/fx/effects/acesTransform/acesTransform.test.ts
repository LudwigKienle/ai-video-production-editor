import test from 'node:test';
import assert from 'node:assert/strict';

import {
  acesCctToDisplay,
  acesCctToLin,
  buildAcesLut,
  displayToAcesCct,
  linToAcesCct,
  odt,
  rrt,
  sampleAcesLut,
  splineC5Fwd,
  splineC5Rev,
  splineC9Fwd,
  splineC9Rev,
  AP0_2_AP1,
  type V3,
} from './model.ts';
import { renderAcesTransformCpu } from './cpu.ts';
import { ACES_TRANSFORM, ACES_TRANSFORM_ID } from './index.ts';
import { getFxDefinition } from '../../registry.ts';

const close = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b}`);

test('ACEScct encoding matches the S-2016-001 reference points', () => {
  close(linToAcesCct(0.18), 0.4135884, 1e-6, '18% grey');
  close(linToAcesCct(0), 0.0729055, 1e-6, 'zero');
  close(acesCctToLin(linToAcesCct(3.2)), 3.2, 1e-9, 'round trip');
  close(acesCctToLin(linToAcesCct(0.004)), 0.004, 1e-12, 'linear toe round trip');
});

test('derived AP0→AP1 matrix matches the CTL constants', () => {
  close(AP0_2_AP1[0][0], 1.4514393161, 2e-5, 'm00');
  close(AP0_2_AP1[0][1], -0.2365107469, 2e-5, 'm01');
  close(AP0_2_AP1[1][1], 1.1762296998, 2e-5, 'm11');
  close(AP0_2_AP1[2][2], 0.9977163014, 2e-5, 'm22');
});

test('RRT and ODT splines hit their mid points and invert', () => {
  close(splineC5Fwd(0.18), 4.8, 1e-6, 'c5 mid');
  close(splineC9Fwd(4.8), 4.8, 1e-6, 'c9 mid');
  for (const x of [0.01, 0.18, 0.7, 5, 40]) close(splineC5Rev(splineC5Fwd(x)), x, x * 1e-6, `c5 ${x}`);
  for (const x of [0.05, 1, 4.8, 30, 300]) close(splineC9Rev(splineC9Fwd(x)), x, x * 1e-6, `c9 ${x}`);
});

test('18% grey renders to the ACES 1.3 Rec.709 code value', () => {
  const [r, g, b] = odt(rrt([0.18, 0.18, 0.18]));
  close(r, 0.3895, 2e-3, 'grey');
  close(r, g, 1e-9, 'neutral');
  close(g, b, 1e-9, 'neutral');
});

test('Rec.709 → ACEScct → Rec.709 round-trips the picture', () => {
  const samples: V3[] = [
    [0, 0, 0],
    [1, 1, 1],
    [0.5, 0.5, 0.5],
    [0.2, 0.4, 0.6],
    [0.1, 0.6, 0.3],
    [0.9, 0.85, 0.7],
    [0.05, 0.1, 0.12],
    [0.3, 0.35, 0.4],
  ];
  for (const c of samples) {
    const back = acesCctToDisplay(displayToAcesCct(c));
    for (let i = 0; i < 3; i += 1) close(back[i], c[i], 1e-3, `rgb(${c}) ch${i}`);
  }
  // Saturated reds go through the RRT red modifier, whose CTL inverse is approximate.
  const red = acesCctToDisplay(displayToAcesCct([0.8, 0.3, 0.2]));
  close(red[0], 0.8, 6e-3, 'red');
});

test('baked input LUT stays close to the exact transform and chains to identity', () => {
  const input = buildAcesLut(0);
  assert.deepEqual(input.domain, [0, 1]);
  let worst = 0;
  for (let i = 0; i < 200; i += 1) {
    const c: V3 = [((i * 37) % 101) / 100, ((i * 53) % 97) / 96, ((i * 71) % 89) / 88];
    const exact = displayToAcesCct(c);
    const lut = sampleAcesLut(input, c);
    for (let k = 0; k < 3; k += 1) worst = Math.max(worst, Math.abs(exact[k] - lut[k]));
  }
  assert.ok(worst < 2e-2, `input LUT error ${worst}`);
  const grey = acesCctToDisplay(sampleAcesLut(input, [0.45, 0.45, 0.45]));
  for (const v of grey) close(v, 0.45, 3e-3, 'chained grey');
});

test('effect is registered and the CPU reference round-trips an image', () => {
  assert.equal(getFxDefinition(ACES_TRANSFORM_ID), ACES_TRANSFORM);
  const width = 8;
  const height = 4;
  const data = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = (i % width) / (width - 1);
    data[i * 4 + 1] = 0.3 + 0.1 * Math.floor(i / width);
    data[i * 4 + 2] = 0.5;
    data[i * 4 + 3] = 1;
  }
  const cct = renderAcesTransformCpu({ width, height, data }, 0);
  const back = renderAcesTransformCpu(cct, 1);
  // Saturated gamut corners deviate a little more (the ODT gamut clip is not exactly invertible).
  for (let i = 0; i < data.length; i += 1) close(back.data[i], data[i], 2e-2, `px ${i}`);
});
