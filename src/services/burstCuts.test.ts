import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { detectHardCuts, fixedSegments, frameDifferences, lumaSignature, pickStillTimes, sampleTimes, signatureDifference, splitBurstSamples, type FrameSample } from './burstCuts.ts';

/** Deterministic pseudo-random noise. */
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

/** Synthetic burst: `cuts` are the shot boundaries; each shot is a flat-ish frame plus a little noise. */
const synthetic = (cuts: number[], duration = 5, fps = 24, size = 64, noise = 2, levels?: number[]) => {
  const random = rng(7);
  const times = sampleTimes(duration, fps);
  return times.map((time): FrameSample => {
    const shot = cuts.filter((cut) => cut <= time).length;
    const level = levels ? levels[shot % levels.length] : 40 + ((shot * 53) % 170);
    const signature = Array.from({ length: size }, (_, i) => Math.max(0, Math.min(255, level + ((i * shot) % 9) + (random() - 0.5) * 2 * noise)));
    return { time, signature };
  });
};
const evenCuts = (count = 20, duration = 5) => Array.from({ length: count - 1 }, (_, i) => ((i + 1) * duration) / count);

test('signature difference and luma', () => {
  assert.equal(signatureDifference([0, 10, 20], [0, 10, 20]), 0);
  assert.equal(signatureDifference([0, 0], [10, 30]), 20);
  assert.deepEqual([...lumaSignature([255, 255, 255, 255, 0, 0, 0, 255])], [255, 0]);
  assert.deepEqual(frameDifferences([{ time: 0, signature: [1] }, { time: 1, signature: [4] }]), [0, 3]);
});

test('20 even hard cuts are detected exactly', () => {
  const samples = synthetic(evenCuts());
  const split = splitBurstSamples(samples, { durationSeconds: 5 });
  assert.equal(split.method, 'detected');
  assert.equal(split.segments.length, 20);
  split.cuts.forEach((cut, i) => assert.ok(Math.abs(cut - evenCuts()[i]) <= 1 / 24, `cut ${i}: ${cut}`));
});

test('irregular cut times are followed, not the fixed 0.25 s grid', () => {
  const cuts: number[] = [];
  let t = 0;
  const lengths = [0.21, 0.29, 0.25, 0.33, 0.17, 0.25, 0.3, 0.2, 0.26, 0.24, 0.31, 0.19, 0.25, 0.28, 0.22, 0.25, 0.27, 0.23, 0.25];
  for (const length of lengths) { t += length; cuts.push(Number(t.toFixed(3))); }
  const split = splitBurstSamples(synthetic(cuts), { durationSeconds: 5 });
  assert.equal(split.method, 'detected');
  split.cuts.forEach((cut, i) => assert.ok(Math.abs(cut - cuts[i]) <= 1 / 24 + 1e-9, `cut ${i}: ${cut} vs ${cuts[i]}`));
  assert.ok(Math.abs(split.segments[4].end - split.segments[4].start - 0.17) < 0.06);
});

test('similar compositions still cut when the step is far above the noise floor', () => {
  // Neighbouring shots differ by only ~12 luma levels (e.g. two medium framings).
  const levels = Array.from({ length: 20 }, (_, i) => 100 + (i % 2 ? 12 : 0));
  const split = splitBurstSamples(synthetic(evenCuts(), 5, 24, 64, 1.5, levels), { durationSeconds: 5 });
  assert.equal(split.method, 'detected');
});

test('wrong cut count falls back to fixed slicing (duration / 20) and says why', () => {
  const split = splitBurstSamples(synthetic(evenCuts(12)), { durationSeconds: 5 });
  assert.equal(split.method, 'fixed');
  assert.equal(split.cuts.length, 11);
  assert.equal(split.segments.length, 20);
  assert.equal(split.segments[1].start, 0.25);
  assert.match(split.note, /found 11 cuts instead of 19/);
  const six = fixedSegments(6, 20);
  assert.ok(Math.abs(six[1].start - 0.3) < 1e-9);
  assert.equal(six[19].end, 6);
});

test('one cut lighting up two samples counts once; a continuous move is not a cut', () => {
  const times = [0, 0.04, 0.08, 0.12, 0.16, 0.2, 0.24, 0.28];
  assert.deepEqual(detectHardCuts(times, [0, 0.5, 0.4, 30, 28, 0.6, 0.3, 0.5]).length, 1);
  const pan = [0, 3, 3.2, 2.9, 3.1, 3, 3.3, 2.8];
  assert.deepEqual(detectHardCuts(times, pan), []);
});

test('still times sit inside each shot, away from the cut boundaries, on the calmest frame', () => {
  const samples = synthetic(evenCuts());
  const split = splitBurstSamples(samples, { durationSeconds: 5 });
  const times = pickStillTimes(split.segments, samples, split.diffs);
  assert.equal(times.length, 20);
  times.forEach((time, i) => {
    const { start, end } = split.segments[i];
    assert.ok(time > start + 0.04 && time < end - 0.04, `still ${i} at ${time} in [${start}, ${end}]`);
  });
  // Without samples: the middle of the segment.
  assert.deepEqual(pickStillTimes([{ index: 0, start: 1, end: 1.5 }]), [1.25]);
  // A motion blip in a segment pushes the pick to a calm frame.
  const calm: FrameSample[] = [0.05, 0.1, 0.15, 0.2].map((time, i) => ({ time, signature: [i === 2 ? 90 : 10] }));
  const picked = pickStillTimes([{ index: 0, start: 0, end: 0.25 }], calm, undefined, 0.02);
  assert.equal(picked[0], 0.05);
});

// ---------------------------------------------------------------- real encoded video (ffmpeg)

const require = createRequire(import.meta.url);
const ffmpegPath = (() => {
  try { return require('ffmpeg-static') as string; } catch { return null; }
})();

test('cut detection on a real H.264 burst video made with ffmpeg', { skip: !ffmpegPath || !existsSync(ffmpegPath) ? 'ffmpeg-static not available' : false }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'burst-cuts-'));
  try {
    // Shot lengths in frames at 24 fps (6 frames = 0.25 s), some longer/shorter like a real burst.
    const frameCounts = [6, 6, 7, 5, 6, 6, 8, 4, 6, 6, 6, 7, 5, 6, 6, 6, 6, 7, 5, 6];
    const colors = ['0x203040', '0xb08060', '0x506070', '0xd0c0a0', '0x304020', '0x9090b0', '0x402030', '0xc0a080', '0x607050', '0xa0b0c0',
      '0x302020', '0x80a0a0', '0x504030', '0xe0d0b0', '0x203020', '0x908070', '0x405060', '0xb0c090', '0x302040', '0xc0b0a0'];
    const frameSize = 32 * 18;
    const render = (counts: number[], name: string) => {
      const inputs = counts.flatMap((_, i) => ['-f', 'lavfi', '-i', `color=c=${colors[i]}:s=160x90:r=24:d=2`]);
      const parts = counts.map((count, i) => `[${i}:v]trim=end_frame=${count},setpts=PTS-STARTPTS[v${i}]`).join(';');
      const filter = `${parts};${counts.map((_, i) => `[v${i}]`).join('')}concat=n=${counts.length}:v=1:a=0,noise=alls=6:allf=t+u[v]`;
      const file = join(dir, name);
      const encode = spawnSync(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', ...inputs, '-filter_complex', filter, '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '28', '-y', file]);
      assert.equal(encode.status, 0, String(encode.stderr));
      const decode = spawnSync(ffmpegPath!, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', 'scale=32:18,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 64 * 1024 * 1024 });
      assert.equal(decode.status, 0, String(decode.stderr));
      const frames = Math.floor(decode.stdout.length / frameSize);
      return Array.from({ length: frames }, (_, i): FrameSample => ({ time: (i + 0.5) / 24, signature: decode.stdout.subarray(i * frameSize, (i + 1) * frameSize) }));
    };

    const samples = render(frameCounts, 'burst.mp4');
    assert.equal(samples.length, 120);
    const split = splitBurstSamples(samples, { durationSeconds: samples.length / 24 });
    assert.equal(split.method, 'detected', split.note);
    let frame = 0;
    frameCounts.slice(0, -1).forEach((count, i) => {
      frame += count;
      assert.ok(Math.abs(split.cuts[i] - frame / 24) <= 1 / 24, `cut ${i}: ${split.cuts[i]} vs ${frame / 24}`);
    });
    const times = pickStillTimes(split.segments, samples, split.diffs);
    times.forEach((time, i) => assert.ok(time > split.segments[i].start && time < split.segments[i].end));

    // A clip with only 12 shots: detection finds 11 cuts, so the split falls back to the fixed grid.
    const fewer = render([24, 6, 12, 6, 18, 6, 12, 6, 12, 6, 6, 6], 'fewer.mp4');
    const split2 = splitBurstSamples(fewer, { durationSeconds: fewer.length / 24 });
    assert.equal(split2.method, 'fixed');
    assert.equal(split2.cuts.length, 11);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
