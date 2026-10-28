import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BURST_SHOT_LIBRARY,
  buildBurstFramePrompt,
  buildSceneBurstAnalysisInstruction,
  burstShotLines,
  burstShots,
  fitBurstFramePrompt,
  checkBurstFramePrompt,
  nearestAspectRatio,
  parseBurstAnalysis,
} from './burstFrame.ts';

const input = {
  continuity: 'woman in a red wool coat seated on a grey sofa, hands folded, brass lamp to her left',
  style: 'Soft window light from camera left, muted palette, shallow depth of field, photorealistic.',
};

test('every library has exactly 20 shots', () => {
  for (const shots of Object.values(BURST_SHOT_LIBRARY)) assert.equal(shots.length, 20);
});

test('full prompt passes the specification check', () => {
  const prompt = buildBurstFramePrompt(input);
  const check = checkBurstFramePrompt(prompt);
  assert.deepEqual(check.problems, []);
  assert.match(prompt, /^\[01\] Wide establishing view/m);
  assert.match(prompt, /^\[20\] .*still, locked frame\.$/m);
  assert.ok(prompt.indexOf('CONTINUITY LOCK') < prompt.indexOf('SHOT SEQUENCE'));
});

test('compact prompt is shorter and still valid', () => {
  const full = buildBurstFramePrompt(input);
  const compact = buildBurstFramePrompt({ ...input, compact: true });
  assert.ok(compact.length < full.length);
  assert.deepEqual(checkBurstFramePrompt(compact).problems, []);
});

test('custom shot lists are renumbered and locked', () => {
  const shots = Array.from({ length: 20 }, (_, i) => `[${String(i + 1).padStart(2, '0')}] Custom angle ${i + 1}, still, locked frame.`);
  const prompt = buildBurstFramePrompt({ ...input, shots });
  assert.match(prompt, /^\[07\] Custom angle 7, still, locked frame\.$/m);
  assert.equal(checkBurstFramePrompt(prompt).ok, true);
});

test('time-of-day lighting replaces shots 18-20 only', () => {
  const shots = burstShots({ lighting: 'time-of-day' });
  assert.equal(shots.length, 20);
  assert.match(shots[17], /nighttime/);
  assert.match(shots[18], /sunset/);
  assert.equal(shots[16], BURST_SHOT_LIBRARY.person[16]);
});

test('object and place subjects use adapted libraries', () => {
  assert.match(burstShots({ subjectKind: 'object' })[3], /front face/);
  assert.match(burstShots({ subjectKind: 'architecture' })[3], /structural/);
});

test('checker flags broken prompts', () => {
  const broken = buildBurstFramePrompt(input).replace('[20]', '[2O]').replace(/still, locked frame\.$/m, '.');
  const check = checkBurstFramePrompt(broken);
  assert.equal(check.ok, false);
  assert.ok(check.problems.length >= 1);
  assert.equal(checkBurstFramePrompt(buildBurstFramePrompt(input).replace('[05] Extreme', '[05] She turns and smiles, extreme')).ok, false);
});

test('analysis JSON is parsed defensively', () => {
  const parsed = parseBurstAnalysis('```json\n{"subjectKind":"object","continuity":"a red camera","style":"Hard sun.","aspectRatio":"4:3","shots":["a"]}\n```');
  assert.equal(parsed?.subjectKind, 'object');
  assert.equal(parsed?.shots, undefined);
  assert.equal(parseBurstAnalysis('no json here'), null);
});

test('nearest aspect ratio', () => {
  assert.equal(nearestAspectRatio(1920, 1080), '16:9');
  assert.equal(nearestAspectRatio(1080, 1920), '9:16');
  assert.equal(nearestAspectRatio(2560, 1080), '21:9');
  assert.equal(nearestAspectRatio(1360, 768), '16:9');
});

test('duration other than 5 s changes the stated timing and still passes the check', () => {
  const prompt = buildBurstFramePrompt({ ...input, durationSeconds: 6 });
  assert.match(prompt, /Create a 6-second cinematic BURST FRAME/);
  assert.match(prompt, /20 distinct static shots in 6 seconds, approximately 0\.3 seconds each/);
  assert.deepEqual(checkBurstFramePrompt(prompt).problems, []);
  assert.equal(checkBurstFramePrompt(prompt.replace('approximately 0.3 seconds', 'approximately 0.5 seconds')).ok, false, 'inconsistent timing is flagged');
});

test('minimal format keeps all rules with one-clause shot lines', () => {
  const minimal = buildBurstFramePrompt({ ...input, format: 'minimal' });
  const compact = buildBurstFramePrompt({ ...input, format: 'compact' });
  assert.ok(minimal.length < compact.length);
  assert.deepEqual(checkBurstFramePrompt(minimal).problems, []);
  assert.match(minimal, /^\[02\] Three-quarter left, eye level, still, locked frame\.$/m);
});

test('fitBurstFramePrompt steps down formats, then trims text, never the rules', () => {
  assert.equal(fitBurstFramePrompt(input).format, 'full');
  assert.equal(fitBurstFramePrompt(input, 3000).format, 'compact');
  assert.equal(fitBurstFramePrompt(input, 2500).format, 'minimal');
  const tight = fitBurstFramePrompt({ continuity: input.continuity.repeat(4), style: input.style.repeat(4) }, 1900);
  assert.equal(tight.format, 'minimal');
  assert.equal(tight.trimmed, true);
  assert.ok(tight.prompt.length <= 1900, String(tight.prompt.length));
  assert.deepEqual(checkBurstFramePrompt(tight.prompt).problems, []);
  assert.equal(checkBurstFramePrompt(tight.prompt, { maxChars: 1000 }).ok, false);
});

test('hash numbering and lead-in are parsed by the checker and burstShotLines', () => {
  const prompt = buildBurstFramePrompt({ ...input, numbering: 'hash', leadIn: '[Static shot]', format: 'minimal' });
  assert.match(prompt, /^\[Static shot\]\n/);
  assert.equal(checkBurstFramePrompt(prompt).ok, true);
  const lines = burstShotLines(prompt);
  assert.equal(lines.length, 20);
  assert.equal(lines[6].number, 7);
  assert.doesNotMatch(lines[6].text, /locked frame|#07/);
});

test('scene analysis instruction carries the planned coverage, not story actions', () => {
  const text = buildSceneBurstAnalysisInstruction({ slugline: 'INT. KITCHEN - NIGHT', text: 'Mara waits at the table.', plannedShots: ['Tight close-up of the subject', 'Over-the-shoulder reverse view inside the visible set'] });
  assert.match(text, /Slugline: INT\. KITCHEN - NIGHT/);
  assert.match(text, /2\) Tight close-up of the subject; 3\) Over-the-shoulder/);
  assert.match(text, /never write story actions/);
  assert.match(text, /Return strict JSON/);
});
