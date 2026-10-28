/**
 * Splitting a Burst Frame video into its shots, as pure logic on sampled
 * frames: a frame is a small luma signature (e.g. 32×18 grey values), the
 * video is a list of signatures at known times.
 *
 * 1. Hard cuts are spikes in the frame-to-frame difference: a local maximum
 *    well above the noise floor of the clip (static shots barely change).
 * 2. When detection finds exactly shotCount − 1 cuts, the shots are the
 *    detected segments; otherwise the clip is sliced into equal parts
 *    (5 s / 20 = 0.25 s) and the result says why.
 * 3. One still per shot: the calmest sampled frame in the middle of the
 *    segment, never within a guard band of a cut (avoids blended/boundary frames).
 */

export type FrameSample = { time: number; signature: ArrayLike<number> };
export type BurstSegment = { index: number; start: number; end: number };
export type BurstSplit = {
  method: 'detected' | 'fixed';
  segments: BurstSegment[];
  /** Cut times found by detection (also when the count was wrong). */
  cuts: number[];
  expectedCuts: number;
  /** Plain-language note for the UI/MCP. */
  note: string;
};

/** Mean absolute difference of two signatures (0–255 for 8-bit luma). */
export function signatureDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const length = Math.min(a.length, b.length);
  if (!length) return 0;
  let total = 0;
  for (let i = 0; i < length; i += 1) total += Math.abs(a[i] - b[i]);
  return total / length;
}

/** diffs[i] = difference between frame i−1 and frame i (diffs[0] = 0). */
export function frameDifferences(samples: FrameSample[]): number[] {
  return samples.map((sample, i) => (i === 0 ? 0 : signatureDifference(samples[i - 1].signature, sample.signature)));
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export type CutDetectionOptions = {
  /** Absolute floor for a cut (8-bit luma). */
  minDifference?: number;
  /** A cut must exceed noiseFloor × this. */
  noiseFactor?: number;
  /** Minimum time between two cuts in seconds. */
  minGapSeconds?: number;
};

/**
 * Times of hard cuts. A cut at sample i is placed halfway between sample i−1
 * and i (the change happened somewhere in that interval).
 */
export function detectHardCuts(times: number[], diffs: number[], options: CutDetectionOptions = {}): number[] {
  const inner = diffs.slice(1);
  const noise = median(inner);
  const threshold = Math.max(options.minDifference ?? 6, noise * (options.noiseFactor ?? 4));
  const minGap = options.minGapSeconds ?? 0.12;
  const peaks: Array<{ index: number; score: number }> = [];
  for (let i = 1; i < diffs.length; i += 1) {
    const value = diffs[i];
    if (value < threshold) continue;
    const left = diffs[i - 1] ?? 0;
    const right = diffs[i + 1] ?? 0;
    if (value < left || value < right) continue;
    peaks.push({ index: i, score: value });
  }
  // Strongest first, then drop peaks too close to a stronger one (one cut can light up two samples).
  const kept: typeof peaks = [];
  for (const peak of [...peaks].sort((a, b) => b.score - a.score)) {
    const t = (times[peak.index - 1] + times[peak.index]) / 2;
    if (kept.every((other) => Math.abs((times[other.index - 1] + times[other.index]) / 2 - t) >= minGap)) kept.push(peak);
  }
  return kept
    .map((peak) => (times[peak.index - 1] + times[peak.index]) / 2)
    .sort((a, b) => a - b);
}

/** Equal slices: duration / shotCount. */
export function fixedSegments(durationSeconds: number, shotCount: number): BurstSegment[] {
  const step = durationSeconds / shotCount;
  return Array.from({ length: shotCount }, (_, index) => ({ index, start: index * step, end: index === shotCount - 1 ? durationSeconds : (index + 1) * step }));
}

const segmentsFromCuts = (cuts: number[], durationSeconds: number): BurstSegment[] => {
  const bounds = [0, ...cuts, durationSeconds];
  return bounds.slice(0, -1).map((start, index) => ({ index, start, end: bounds[index + 1] }));
};

/** Detected segments when the cut count is right, fixed slicing otherwise. */
export function splitBurstSamples(
  samples: FrameSample[],
  options: CutDetectionOptions & { durationSeconds: number; shotCount?: number },
): BurstSplit & { diffs: number[] } {
  const shotCount = options.shotCount ?? 20;
  const expectedCuts = shotCount - 1;
  const diffs = frameDifferences(samples);
  const times = samples.map((sample) => sample.time);
  const minGapSeconds = options.minGapSeconds ?? Math.max(0.08, (options.durationSeconds / shotCount) * 0.45);
  const cuts = samples.length > 2 ? detectHardCuts(times, diffs, { ...options, minGapSeconds }) : [];
  if (cuts.length === expectedCuts) {
    return { method: 'detected', segments: segmentsFromCuts(cuts, options.durationSeconds), cuts, expectedCuts, diffs, note: `${cuts.length} hard cuts detected.` };
  }
  return {
    method: 'fixed',
    segments: fixedSegments(options.durationSeconds, shotCount),
    cuts,
    expectedCuts,
    diffs,
    note: `Detection found ${cuts.length} cuts instead of ${expectedCuts}; sliced into ${shotCount} equal parts of ${Number((options.durationSeconds / shotCount).toFixed(3))} s.`,
  };
}

/**
 * Still time per segment: the sampled frame with the least change to its
 * neighbours inside the middle of the segment (guard band at both ends);
 * ties go to the frame closest to the middle. Without samples: the middle.
 */
export function pickStillTimes(segments: BurstSegment[], samples: FrameSample[] = [], diffs: number[] = frameDifferences(samples), guardSeconds = 0.06): number[] {
  return segments.map((segment) => {
    const middle = (segment.start + segment.end) / 2;
    const guard = Math.min(guardSeconds, (segment.end - segment.start) / 3);
    let best: { time: number; motion: number; distance: number } | null = null;
    for (let i = 0; i < samples.length; i += 1) {
      const sample = samples[i];
      if (sample.time < segment.start + guard || sample.time > segment.end - guard) continue;
      const motion = (diffs[i] ?? 0) + (diffs[i + 1] ?? 0);
      const distance = Math.abs(sample.time - middle);
      if (!best || motion < best.motion - 0.25 || (Math.abs(motion - best.motion) <= 0.25 && distance < best.distance)) best = { time: sample.time, motion, distance };
    }
    return best ? best.time : middle;
  });
}

/** Sample times for a clip: every 1/fps seconds, offset half a frame so seeks land inside frames. */
export function sampleTimes(durationSeconds: number, fps = 24): number[] {
  const count = Math.max(2, Math.floor(durationSeconds * fps));
  return Array.from({ length: count }, (_, i) => Math.min(durationSeconds - 0.001, (i + 0.5) / fps));
}

/** 8-bit luma signature from RGBA pixels (canvas ImageData). */
export function lumaSignature(rgba: ArrayLike<number>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(Math.floor(rgba.length / 4));
  for (let i = 0; i < out.length; i += 1) out[i] = Math.round(rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114);
  return out;
}
