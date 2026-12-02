import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySpeedRamp,
  buildSpeedRampPreset,
  clipLocalSourceTime,
  clipPlaybackDuration,
  clipSourceShift,
  clipSourceTimeAt,
  clipSpeedAt,
  clipTimelineTimeAtLocal,
  normalizeSpeedRamp,
  rampAudioChunks,
  rampFrameKnots,
  rampSetptsExpression,
  rampSourceAfter,
  rampTimelineSpan,
  rippleTrackAfter,
  speedAtSource,
  speedRampFromPoints,
  type RampClip,
  type SpeedRamp,
} from './speedRamp.ts';

const near = (actual: number, expected: number, tolerance = 1e-4, label = '') =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label} expected ${expected}, got ${actual}`);

const ramp = (points: Array<[number, number]>, ease: SpeedRamp['ease'] = 'smooth'): SpeedRamp =>
  normalizeSpeedRamp({ points: points.map(([source, speed]) => ({ source, speed })), ease, audio: 'mute' })!;

const clip = (extra: Partial<RampClip> = {}): RampClip => ({ start: 10, end: 14, duration: 4, speed: 1, sourceIn: 0, sourceOut: 4, ...extra });

test('constant curve behaves like a plain speed factor', () => {
  const r = ramp([[0, 2], [10, 2]]);
  near(rampTimelineSpan(r, 0, 4), 2);
  near(rampSourceAfter(r, 1, 1.5), 4);
  // Outside the points the edge speed holds.
  near(rampTimelineSpan(r, -2, 0), 1);
  near(rampSourceAfter(r, 12, 1), 14);
});

test('linear ramp from 1x to 3x integrates to the analytic log formula', () => {
  // v(s) = 1 + s/2 on [0, 4] → τ(s) = 2 ln(1 + s/2)
  const r = ramp([[0, 1], [4, 3]], 'linear');
  near(rampTimelineSpan(r, 0, 4), 2 * Math.log(3), 1e-6);
  near(rampTimelineSpan(r, 0, 2), 2 * Math.log(2), 1e-6);
  // inverse: s(τ) = 2 (e^{τ/2} - 1)
  near(rampSourceAfter(r, 0, 1), 2 * (Math.exp(0.5) - 1), 1e-5);
});

test('smooth easing has no speed jumps and hits the points', () => {
  const r = ramp([[0, 4], [2, 1], [4, 1]]);
  near(speedAtSource(r, 0), 4);
  near(speedAtSource(r, 2), 1);
  near(speedAtSource(r, 1), 2.5);
  // derivative ~0 at the points (ease in/out)
  near(speedAtSource(r, 0.01), 4, 0.01);
  near(speedAtSource(r, 1.99), 1, 0.01);
  for (let s = 0; s < 4; s += 0.05) {
    assert.ok(Math.abs(speedAtSource(r, s + 0.05) - speedAtSource(r, s)) < 0.15, `jump at ${s}`);
  }
});

test('source ↔ timeline mapping round-trips for a ramped clip', () => {
  const c = clip({ sourceIn: 1, sourceOut: 7, speedRamp: ramp([[1, 0.5], [3, 3], [7, 1]]) });
  const length = clipPlaybackDuration(c);
  for (let t = 0; t <= length; t += length / 37) {
    const local = clipLocalSourceTime(c, c.start + t);
    near(clipTimelineTimeAtLocal(c, local), c.start + t, 1e-5, `t=${t}`);
  }
  near(clipSourceTimeAt(c, c.start), 1);
  near(clipSourceTimeAt(c, c.start + length), 7, 1e-5);
  // clamps outside the clip
  near(clipSourceTimeAt(c, c.start - 5), 1);
  near(clipSourceTimeAt(c, c.start + length + 5), 7);
  near(clipSpeedAt(c, c.start), 0.5);
});

test('constant-speed clips keep the old formulas', () => {
  const c = clip({ speed: 2, sourceIn: 3, sourceOut: 11, end: 14 });
  near(clipLocalSourceTime(c, 11), 2);
  near(clipSourceTimeAt(c, 11.5), 6);
  near(clipTimelineTimeAtLocal(c, 4), 12);
  near(clipPlaybackDuration(c), 4);
  near(clipSourceShift(c, 3, 1), 5);
});

test('applySpeedRamp ripple: end follows the ramp, average speed stored', () => {
  const c = clip();
  const r = buildSpeedRampPreset('ramp-out', 0, 4);
  const next = applySpeedRamp(c, r, { mediaDuration: 10 });
  assert.equal(next.start, 10);
  near(next.sourceOut!, 4);
  near(next.end - next.start, clipPlaybackDuration(next), 1e-9);
  assert.ok(next.end < 14, 'ramp-out is faster on average, clip gets shorter');
  near(next.speed!, 4 / (next.end - next.start), 1e-9);
  assert.equal(next.speedRamp?.preset, 'ramp-out');
});

test('applySpeedRamp keep: length stays, source out moves (capped by media)', () => {
  const c = clip();
  const fast = applySpeedRamp(c, ramp([[0, 2], [4, 2]]), { mediaDuration: 20, fit: 'keep' });
  near(fast.end - fast.start, 4);
  near(fast.sourceOut!, 8, 1e-5);
  const capped = applySpeedRamp(c, ramp([[0, 2], [4, 2]]), { mediaDuration: 6, fit: 'keep' });
  near(capped.sourceOut!, 6);
  near(capped.end - capped.start, 3, 1e-5);
});

test('removing a ramp resets to 100 %', () => {
  const ramped = applySpeedRamp(clip(), buildSpeedRampPreset('hero', 0, 4), { mediaDuration: 10 });
  const plain = applySpeedRamp(ramped, null, { mediaDuration: 10 });
  assert.equal(plain.speedRamp, undefined);
  assert.equal(plain.speed, 1);
  near(plain.end - plain.start, 4);
});

test('ripple moves only later clips on the same track', () => {
  const clips = [
    { id: 'a', trackId: 'v1', start: 0, end: 4 },
    { id: 'b', trackId: 'v1', start: 4, end: 6 },
    { id: 'sfx', trackId: 'a2', start: 5, end: 6 },
  ];
  const moved = rippleTrackAfter(clips, 'v1', 4, -1.5, 'a');
  assert.deepEqual(moved.map((c) => [c.id, c.start, c.end]), [['a', 0, 4], ['b', 2.5, 4.5], ['sfx', 5, 6]]);
});

test('authoring points: time, pos and absolute source', () => {
  const c = clip({ sourceIn: 2, sourceOut: 6 });
  const r = speedRampFromPoints(c, [{ time: 0, speed: 3 }, { pos: 0.5, speed: 0.5 }, { source: 6, speed: 20 }])!;
  assert.deepEqual(r.points.map((p) => p.source), [2, 4, 6]);
  assert.equal(r.points[2].speed, 10, 'speeds are clamped');
  assert.equal(r.preset, 'custom');
  assert.equal(normalizeSpeedRamp({ points: [] }), null);
});

test('frame knots: one per 24p frame, last knot hits sourceOut', () => {
  const c = applySpeedRamp(clip(), buildSpeedRampPreset('montage', 0, 4), { mediaDuration: 10 });
  const knots = rampFrameKnots(c, 24);
  const length = c.end - c.start;
  assert.equal(knots.length, Math.ceil(length * 24 - 1e-6) + 1);
  near(knots[1][0], 1 / 24, 1e-9);
  near(knots[knots.length - 1][0], length, 1e-9);
  near(knots[knots.length - 1][1], 4, 1e-9);
  for (let i = 1; i < knots.length; i += 1) assert.ok(knots[i][1] >= knots[i - 1][1], 'monotonic');
});

test('setpts expression evaluates to the timeline mapping', () => {
  const c = applySpeedRamp(clip(), buildSpeedRampPreset('hero', 0, 4), { mediaDuration: 10 });
  const expr = rampSetptsExpression(c, 24);
  // Evaluate the ffmpeg expression with JS equivalents.
  const fn = new Function('T', 'gte', 'lt', `return ${expr};`) as (T: number, gte: Function, lt: Function) => number;
  const gte = (a: number, b: number) => (a >= b ? 1 : 0);
  const lt = (a: number, b: number) => (a < b ? 1 : 0);
  for (let s = 0; s <= 4; s += 0.173) {
    const expected = clipTimelineTimeAtLocal(c, s) - c.start;
    near(fn(s, gte, lt), expected, 1 / 240, `s=${s}`);
  }
});

test('audio chunks cover the source window and the timeline length', () => {
  const c = applySpeedRamp(clip(), buildSpeedRampPreset('ramp-in', 0, 4), { mediaDuration: 10 });
  const chunks = rampAudioChunks(c, 0.2);
  near(chunks[0].sourceIn, 0);
  near(chunks[chunks.length - 1].sourceOut, 4, 1e-9);
  near(chunks.reduce((sum, chunk) => sum + chunk.duration, 0), c.end - c.start, 1e-9);
  assert.ok(chunks[0].speed > chunks[chunks.length - 1].speed, 'ramp-in starts fast');
});

test('timeline edit: ripple shifts the same track only, keep leaves neighbours alone', async () => {
  const { applySpeedRampToTimeline } = await import('./speedRampTimeline.ts');
  const base = (id: string, trackId: string, start: number, end: number) =>
    ({ id, mediaId: 'm', trackId, start, end, duration: end - start, speed: 1, sourceIn: 0, sourceOut: end - start, effect: null }) as never;
  const clips = [base('a', 'v1', 0, 4), base('b', 'v1', 4, 6), base('sfx', 'a2', 3, 5)];
  const media = () => ({ type: 'video', duration: 20 });
  const slow = normalizeSpeedRamp({ points: [{ source: 0, speed: 0.5 }], audio: 'mute', fit: 'ripple' });
  const rippled = applySpeedRampToTimeline(clips, 'a', slow, media)!;
  assert.deepEqual(rippled.map((c) => [c.id, +c.start.toFixed(3), +c.end.toFixed(3)]), [['a', 0, 8], ['b', 8, 10], ['sfx', 3, 5]]);
  const kept = applySpeedRampToTimeline(clips, 'a', { ...slow!, fit: 'keep' }, media)!;
  assert.deepEqual(kept.map((c) => [c.id, +c.start.toFixed(3), +c.end.toFixed(3)]), [['a', 0, 4], ['b', 4, 6], ['sfx', 3, 5]]);
  near(kept[0].sourceOut!, 2, 1e-6);
  assert.equal(applySpeedRampToTimeline(clips, 'nope', slow, media), null);
});
