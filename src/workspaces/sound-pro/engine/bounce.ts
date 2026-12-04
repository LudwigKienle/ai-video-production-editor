/**
 * Offline bounce: renders a range of the mix with the same engine that plays
 * it live. Used by the renderer (mixdown / stems / loudness analysis) and by
 * the Node export hook (electron/sound/mixdown.js).
 */

import { MIN_DB, normalizeSoundMix, trackMixOf, type SoundMix } from '../model.ts';
import { limitTruePeak, LoudnessMeter, type LoudnessSummary } from './loudness.ts';
import { MixEngine, type EngineDocument, type EngineSource } from './mixEngine.ts';

export type BounceOptions = {
  sampleRate: number;
  start: number;
  end: number;
  /** Normalise the result to the master target (integrated LUFS, true-peak limited). */
  normalize?: boolean;
  /**
   * Seconds rendered (and discarded) before the real pass so adaptive inserts
   * (Dialog Pro noise tracking) start with a learned profile. Default: up to
   * 8 s when the mix contains such inserts, 0 otherwise.
   */
  learnSec?: number;
  /** Called with 0..1 between blocks; return false to abort. */
  onProgress?: (fraction: number) => boolean | void;
  blockSize?: number;
};

export type BounceResult = {
  channels: [Float32Array, Float32Array];
  sampleRate: number;
  loudness: LoudnessSummary;
  appliedGainDb: number;
  /** Largest true-peak limiter reduction during normalisation, dB (≤ 0). */
  limiterDb: number;
  aborted: boolean;
};

const MAX_BOUNCE_SEC = 4 * 60 * 60;

export const bounceMix = (
  doc: EngineDocument,
  getSource: (mediaId: string) => EngineSource | null,
  options: BounceOptions,
): BounceResult => {
  const sampleRate = options.sampleRate > 0 ? Math.round(options.sampleRate) : 48000;
  const start = Math.max(0, Number.isFinite(options.start) ? options.start : 0);
  const end = Math.min(start + MAX_BOUNCE_SEC, Math.max(start, Number.isFinite(options.end) ? options.end : start));
  const startFrame = Math.round(start * sampleRate);
  const frames = Math.max(0, Math.round(end * sampleRate) - startFrame);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const engine = new MixEngine({ sampleRate, getSource, maxBlock: options.blockSize ?? 4096 });
  engine.setDocument(doc);
  if (frames > 0 && engine.latencyFrames > 0) {
    const learnSec = options.learnSec ?? 8;
    const learnFrames = Math.min(frames, Math.round(Math.max(0, learnSec) * sampleRate));
    if (learnFrames > 0) engine.learn(startFrame, learnFrames);
  }
  const meter = new LoudnessMeter(sampleRate);
  const block = options.blockSize ?? 4096;
  let aborted = false;
  for (let done = 0; done < frames; done += block) {
    const n = Math.min(block, frames - done);
    const l = left.subarray(done, done + n);
    const r = right.subarray(done, done + n);
    engine.render(startFrame + done, n, l, r);
    meter.push(l, r, n);
    if (options.onProgress && options.onProgress(frames ? (done + n) / frames : 1) === false) {
      aborted = true;
      break;
    }
  }
  let loudness = meter.summary();
  let appliedGainDb = 0;
  let limiterDb = 0;
  if (options.normalize && !aborted && Number.isFinite(loudness.integratedLufs)) {
    const mix = engine.document;
    const ceiling = mix.master.truePeakLimitDb;
    const normalizeTo = (gainDb: number) => {
      const g = Math.pow(10, gainDb / 20);
      for (let i = 0; i < frames; i++) {
        left[i] *= g;
        right[i] *= g;
      }
      // a little margin: the limiter works on a 4× estimate, the meter on its own interpolator
      limiterDb = Math.min(limiterDb, limitTruePeak(left, right, sampleRate, ceiling - 0.2));
      const after = new LoudnessMeter(sampleRate);
      after.push(left, right, frames);
      return after.summary();
    };
    const wanted = mix.master.targetLufs - loudness.integratedLufs;
    if (Math.abs(wanted) > 0.01 || loudness.truePeakDb > ceiling) {
      appliedGainDb = wanted;
      loudness = normalizeTo(wanted);
      // limiting costs loudness on peaky material; a few correction passes land within ±0.2 LU
      for (let pass = 0; pass < 8; pass++) {
        const miss = mix.master.targetLufs - loudness.integratedLufs;
        if (!Number.isFinite(miss) || Math.abs(miss) <= 0.2) break;
        // the limiter eats part of every boost, so push a bit further; cuts are exact
        const step = miss > 0 ? miss * 1.6 : miss;
        appliedGainDb += step;
        loudness = normalizeTo(step);
      }
      // safety: never deliver above the true-peak limit
      if (loudness.truePeakDb > ceiling) {
        const trim = ceiling - loudness.truePeakDb - 0.05;
        const g = Math.pow(10, trim / 20);
        for (let i = 0; i < frames; i++) {
          left[i] *= g;
          right[i] *= g;
        }
        appliedGainDb += trim;
        const after = new LoudnessMeter(sampleRate);
        after.push(left, right, frames);
        loudness = after.summary();
      }
    }
  }
  return { channels: [left, right], sampleRate, loudness, appliedGainDb, limiterDb, aborted };
};

/**
 * Mix variant that only lets one sub/aux bus through (stem export).
 * Tracks routed straight to a main bus are silenced; master limiter stays off
 * so the stems sum back to the mix.
 */
export const stemMix = (raw: SoundMix | unknown, busId: string, trackIds: string[]): SoundMix => {
  const mix = normalizeSoundMix(raw);
  const mainIds = new Set(mix.buses.filter((b) => b.kind === 'main').map((b) => b.id));
  const tracks: SoundMix['tracks'] = {};
  for (const id of new Set([...trackIds, ...Object.keys(mix.tracks)])) {
    const t = trackMixOf(mix, id);
    tracks[id] = mainIds.has(t.outputBusId) ? { ...t, gainDb: MIN_DB, automationMode: 'off', sends: [] } : t;
  }
  return {
    ...mix,
    tracks,
    buses: mix.buses.map((b) => ({ ...b, solo: b.id === busId, mute: b.kind === 'main' ? false : b.mute })),
    master: { ...mix.master, limiter: { ...mix.master.limiter, enabled: false } },
  };
};
