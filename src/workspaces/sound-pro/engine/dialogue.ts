/**
 * Dialogue processor ("Dialog Pro"): a complete film dialogue chain in one
 * insert, pure TypeScript like the rest of the engine, so the live preview,
 * the offline bounce and the export mixdown sound identical.
 *
 * Signal flow (post-production order):
 *   high-pass (24 dB/oct)
 *   → spectral stage (STFT): noise reduction + late-reverb suppression
 *   → tone EQ (warmth, mud cut, presence, air)
 *   → leveler (slow speech-gated gain riding)
 *   → de-esser (split band, sidechain on the sibilance band)
 *   → compressor (soft knee, RMS-ish detector, auto make-up)
 *   → pause expander (keeps compression from lifting the room tone)
 *   → output gain, dry/wet
 *
 * Spectral stage:
 *  - STFT, periodic sqrt-Hann analysis and synthesis windows, 75 % overlap.
 *    Left and right are packed into one complex FFT (L = real, R = imag);
 *    the gain is real and symmetric, so one FFT and one inverse FFT per hop
 *    process both channels with a linked gain.
 *  - Noise PSD: minimum statistics over ~1.5 s (R. Martin 2001, simplified
 *    to sub-window minima with a fixed bias correction). Silent frames (gaps
 *    between clips) do not update it. The profile survives `reset()` (seek),
 *    so a learned room tone is kept while scrubbing.
 *  - Late reverb PSD: Lebart et al. 2001 / Habets: exponentially decayed
 *    copy of the smoothed spectrum 50 ms earlier, decay from an assumed RT60.
 *  - Gain: decision-directed a-priori SNR (Ephraim & Malah 1984) with a
 *    Wiener rule, floored at the chosen reduction depth and smoothed over
 *    three bins against musical noise.
 *
 * Latency: the STFT delays by its frame length (1024 samples at 48 kHz,
 * 21 ms). The processor reports it in `latency`; the mix engine reads the
 * track ahead by that amount, so picture and sound stay frame accurate.
 * Bypass keeps the latency (delayed dry signal), so A/B never jumps.
 */

import { clamp, dbToGain, type DialogueParams } from '../model.ts';
import { Biquad, biquadCoefficients, compressorGainDb } from './dsp.ts';

/* ─── FFT (iterative radix-2, in place) ─── */

export class Fft {
  readonly size: number;
  private rev: Uint32Array;
  private cos: Float64Array;
  private sin: Float64Array;
  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two');
    this.size = size;
    this.rev = new Uint32Array(size);
    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
  }

  /** In-place complex transform; `inverse` scales by 1/N. */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sign = inverse ? 1 : -1;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step];
          const wi = sign * this.sin[k * step];
          const a = start + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
    if (inverse) {
      const s = 1 / n;
      for (let i = 0; i < n; i++) {
        re[i] *= s;
        im[i] *= s;
      }
    }
  }
}

/* ─── spectral denoise + de-reverb ─── */

const MS_SUBWINDOWS = 8;
const MS_WINDOW_SEC = 1.5;
const MS_BIAS = 2.0;
const MS_SETTLE_FRAMES = 12;
const PSD_SMOOTH = 0.85;
const DD_ALPHA = 0.97;
const REVERB_ONSET_SEC = 0.05;
const SILENT_POWER = 1e-12;

export class SpectralCleaner {
  readonly frameSize: number;
  readonly hop: number;
  private fft: Fft;
  private win: Float64Array;
  private bins: number;
  private inL: Float64Array;
  private inR: Float64Array;
  private outL: Float64Array;
  private outR: Float64Array;
  private fill = 0;
  private re: Float64Array;
  private im: Float64Array;
  /* per-bin state */
  private smooth: Float64Array;
  private noise: Float64Array;
  private subMin: Float64Array[];
  private curMin: Float64Array;
  private subCount = 0;
  private subIndex = 0;
  private subFrames: number;
  private learnedFrames = 0;
  private subDone = 0;
  private prevClean: Float64Array;
  private raw: Float64Array;
  private gain: Float64Array;
  private history: Float64Array[];
  private histPos = 0;
  private reverbDelay: number;
  /* parameters */
  private floor = 1;
  private overSub = 1;
  private reverbWeight = 0;
  private reverbDecay = 0;
  enabled = false;
  /** Average suppression of the last frame in dB (≤ 0), for the meter. */
  reductionDb = 0;

  constructor(sampleRate: number) {
    const size = sampleRate > 50000 ? 2048 : 1024;
    this.frameSize = size;
    this.hop = size / 4;
    this.fft = new Fft(size);
    this.win = new Float64Array(size);
    for (let i = 0; i < size; i++) this.win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    this.bins = size / 2 + 1;
    this.inL = new Float64Array(size);
    this.inR = new Float64Array(size);
    this.outL = new Float64Array(size);
    this.outR = new Float64Array(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    const b = this.bins;
    this.smooth = new Float64Array(b);
    this.noise = new Float64Array(b).fill(Infinity);
    this.subMin = Array.from({ length: MS_SUBWINDOWS }, () => new Float64Array(b).fill(Infinity));
    this.curMin = new Float64Array(b).fill(Infinity);
    const framesPerSec = sampleRate / this.hop;
    this.subFrames = Math.max(4, Math.round((MS_WINDOW_SEC * framesPerSec) / MS_SUBWINDOWS));
    this.prevClean = new Float64Array(b);
    this.raw = new Float64Array(b);
    this.gain = new Float64Array(b).fill(1);
    this.reverbDelay = Math.max(1, Math.round(REVERB_ONSET_SEC * framesPerSec));
    this.history = Array.from({ length: this.reverbDelay + 1 }, () => new Float64Array(b));
    this.hopSec = this.hop / sampleRate;
  }

  private hopSec: number;

  /** Latency in samples. */
  get latency(): number {
    return this.frameSize;
  }

  configure(denoiseDb: number, dereverb: number): void {
    const depth = Math.max(denoiseDb, dereverb * 18);
    this.enabled = depth > 0.05;
    this.floor = dbToGain(-depth);
    this.overSub = 1 + denoiseDb / 24;
    this.reverbWeight = dereverb * 1.6;
    // assumed RT60 grows with the amount (0.3 s … 0.9 s); delta = 3 ln10 / RT60
    const rt60 = 0.3 + 0.6 * dereverb;
    const delta = (3 * Math.LN10) / rt60;
    this.reverbDecay = Math.exp(-2 * delta * this.reverbDelay * this.hopSec);
  }

  /** Clears audio buffers; keeps the learned noise profile. */
  reset(): void {
    this.inL.fill(0);
    this.inR.fill(0);
    this.outL.fill(0);
    this.outR.fill(0);
    this.fill = 0;
    this.prevClean.fill(0);
    this.gain.fill(1);
    for (const h of this.history) h.fill(0);
  }

  /** Forgets the noise profile too (new source). */
  forget(): void {
    this.reset();
    this.smooth.fill(0);
    this.noise.fill(Infinity);
    for (const m of this.subMin) m.fill(Infinity);
    this.curMin.fill(Infinity);
    this.subCount = 0;
    this.subIndex = 0;
    this.learnedFrames = 0;
    this.subDone = 0;
  }

  /** Processes in place; output is delayed by `latency` samples. */
  process(left: Float32Array, right: Float32Array, frames: number): void {
    const N = this.frameSize;
    const H = this.hop;
    const base = N - H;
    for (let i = 0; i < frames; i++) {
      this.inL[base + this.fill] = left[i];
      this.inR[base + this.fill] = right[i];
      left[i] = this.outL[this.fill];
      right[i] = this.outR[this.fill];
      this.fill++;
      if (this.fill === H) {
        this.fill = 0;
        this.frame();
      }
    }
  }

  private updateNoise(): void {
    const b = this.bins;
    this.learnedFrames++;
    // the first frames only settle the smoother; their minima would be far too low
    if (this.learnedFrames <= MS_SETTLE_FRAMES) {
      this.noise.set(this.smooth);
      return;
    }
    for (let k = 0; k < b; k++) {
      const s = this.smooth[k];
      if (s < this.curMin[k]) this.curMin[k] = s;
    }
    this.subCount++;
    if (this.subCount >= this.subFrames) {
      this.subMin[this.subIndex].set(this.curMin);
      this.subIndex = (this.subIndex + 1) % MS_SUBWINDOWS;
      this.curMin.fill(Infinity);
      this.subCount = 0;
      this.subDone++;
    }
    if (this.subDone === 0) return; // keep the settled mean until one sub-window is complete
    for (let k = 0; k < b; k++) {
      let m = this.curMin[k];
      for (let w = 0; w < MS_SUBWINDOWS; w++) if (this.subMin[w][k] < m) m = this.subMin[w][k];
      this.noise[k] = m * MS_BIAS;
    }
  }

  private frame(): void {
    const N = this.frameSize;
    const H = this.hop;
    const b = this.bins;
    const re = this.re, im = this.im, win = this.win;
    for (let i = 0; i < N; i++) {
      re[i] = this.inL[i] * win[i];
      im[i] = this.inR[i] * win[i];
    }
    // slide the input
    this.inL.copyWithin(0, H);
    this.inR.copyWithin(0, H);

    if (this.enabled) {
      this.fft.transform(re, im, false);
      // power per bin, both channels: (|Z[k]|² + |Z[N−k]|²) / 2
      let total = 0;
      const P = this.raw;
      const clean = this.prevClean;
      for (let k = 0; k < b; k++) {
        const j = k === 0 ? 0 : N - k;
        const p = 0.5 * (re[k] * re[k] + im[k] * im[k] + re[j] * re[j] + im[j] * im[j]);
        P[k] = p;
        total += p;
      }
      // digital silence (gaps between clips, pre-roll) neither feeds nor drains the noise tracker
      const silent = total / b < SILENT_POWER;
      if (!silent) {
        // cumulative mean at start-up (no ramp from zero), then exponential smoothing
        const a = Math.min(PSD_SMOOTH, this.learnedFrames / (this.learnedFrames + 1));
        for (let k = 0; k < b; k++) this.smooth[k] = a * this.smooth[k] + (1 - a) * P[k];
        this.updateNoise();
      }

      // late reverb estimate from the smoothed spectrum `reverbDelay` frames ago
      const old = this.history[(this.histPos + 1) % this.history.length];
      this.history[this.histPos].set(this.smooth);
      this.histPos = (this.histPos + 1) % this.history.length;

      // warm-up: suppression fades in while the noise tracker has seen < 1 window
      const warm = clamp(this.learnedFrames / (this.subFrames * 2), 0, 1);
      const floor = 1 - warm * (1 - this.floor);
      let sumDb = 0;
      for (let k = 0; k < b; k++) {
        const noise = Number.isFinite(this.noise[k]) ? this.noise[k] * this.overSub : 0;
        const reverb = this.reverbWeight * this.reverbDecay * old[k];
        const interference = noise + reverb + 1e-20;
        const post = P[k] / interference;
        const prior = (DD_ALPHA * clean[k]) / interference + (1 - DD_ALPHA) * Math.max(post - 1, 0);
        let g = prior / (1 + prior);
        if (!(g >= floor)) g = floor;
        if (g > 1) g = 1;
        this.gain[k] = g;
        // a-priori SNR memory: clean power estimate of this frame
        clean[k] = g * g * P[k];
      }
      // 3-bin smoothing of the gain (less musical noise), write back symmetric
      for (let k = 0; k < b; k++) {
        const a = this.gain[k > 0 ? k - 1 : k];
        const c = this.gain[k < b - 1 ? k + 1 : k];
        const g = 0.25 * a + 0.5 * this.gain[k] + 0.25 * c;
        re[k] *= g;
        im[k] *= g;
        if (k > 0 && k < N / 2) {
          re[N - k] *= g;
          im[N - k] *= g;
        }
        sumDb += g;
      }
      this.reductionDb = sumDb > 0 ? 20 * Math.log10(sumDb / b) : -60;
      this.fft.transform(re, im, true);
    } else {
      this.reductionDb = 0;
    }

    // overlap-add: sqrt-Hann² at 75 % overlap sums to 2
    this.outL.copyWithin(0, H);
    this.outR.copyWithin(0, H);
    this.outL.fill(0, N - H);
    this.outR.fill(0, N - H);
    for (let i = 0; i < N; i++) {
      this.outL[i] += 0.5 * re[i] * win[i];
      this.outR[i] += 0.5 * im[i] * win[i];
    }
  }
}

/* ─── dynamics helpers ─── */

const timeCoefficient = (ms: number, sampleRate: number) => Math.exp(-1 / Math.max(1, (ms / 1000) * sampleRate));
const toDb = (x: number) => (x > 1e-10 ? 10 * Math.log10(x) : -100); // power → dB

/** Speech-gated slow gain rider (like a dialogue leveler). */
class Leveler {
  private sampleRate: number;
  private envAtt: number;
  private envRel: number;
  private env = 0;
  private gainDb = 0;
  private upCoef: number;
  private downCoef: number;
  rangeDb = 0;
  targetDb = -20;
  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.envAtt = timeCoefficient(30, sampleRate);
    this.envRel = timeCoefficient(300, sampleRate);
    this.upCoef = timeCoefficient(900, sampleRate);
    this.downCoef = timeCoefficient(350, sampleRate);
  }
  reset(): void {
    this.env = 0;
  }
  process(left: Float32Array, right: Float32Array, frames: number): void {
    if (this.rangeDb <= 0.01) return;
    let env = this.env;
    let gDb = this.gainDb;
    const range = this.rangeDb;
    for (let i = 0; i < frames; i++) {
      const p = 0.5 * (left[i] * left[i] + right[i] * right[i]);
      env = p > env ? p + this.envAtt * (env - p) : p + this.envRel * (env - p);
      const levelDb = toDb(env);
      // only ride while somebody speaks; hold the gain in pauses
      if (levelDb > -50) {
        const want = clamp(this.targetDb - levelDb, -range, range);
        const c = want > gDb ? this.upCoef : this.downCoef;
        gDb = want + c * (gDb - want);
      }
      const g = Math.pow(10, gDb / 20);
      left[i] *= g;
      right[i] *= g;
    }
    this.env = Number.isFinite(env) ? env : 0;
    this.gainDb = Number.isFinite(gDb) ? gDb : 0;
    void this.sampleRate;
  }
}

/** Split-band de-esser: only the band above the split is turned down while sibilance dominates. */
class DeEsser {
  private sampleRate: number;
  private split = new Biquad();
  private detect = new Biquad();
  private att: number;
  private rel: number;
  private envBand = 0;
  private envFull = 0;
  private gr = 0;
  private grAtt: number;
  private grRel: number;
  maxDb = 0;
  reductionDb = 0;
  private lowL: Float32Array;
  private lowR: Float32Array;
  private side: Float32Array;
  constructor(sampleRate: number, maxBlock: number) {
    this.sampleRate = sampleRate;
    this.att = timeCoefficient(0.5, sampleRate);
    this.rel = timeCoefficient(40, sampleRate);
    this.grAtt = timeCoefficient(1, sampleRate);
    this.grRel = timeCoefficient(60, sampleRate);
    this.lowL = new Float32Array(maxBlock);
    this.lowR = new Float32Array(maxBlock);
    this.side = new Float32Array(maxBlock);
  }
  configure(maxDb: number, freq: number): void {
    this.maxDb = maxDb;
    const sr = this.sampleRate;
    // split = x − lowpass(x), so low + high always sums back to the input exactly
    this.split.set(biquadCoefficients({ type: 'lowpass', freq: freq * 0.7, gainDb: 0, q: 0.5 }, sr));
    // sidechain: a high-pass just below the sibilance band is a robust detector
    this.detect.set(biquadCoefficients({ type: 'highpass', freq: freq * 0.8, gainDb: 0, q: 0.707 }, sr));
  }
  reset(): void {
    this.split.reset();
    this.detect.reset();
    this.envBand = 0;
    this.envFull = 0;
    this.gr = 0;
  }
  process(left: Float32Array, right: Float32Array, frames: number): void {
    if (this.maxDb <= 0.01) {
      this.reductionDb = 0;
      return;
    }
    if (this.lowL.length < frames) {
      this.lowL = new Float32Array(frames);
      this.lowR = new Float32Array(frames);
      this.side = new Float32Array(frames);
    }
    const lowL = this.lowL, lowR = this.lowR, side = this.side;
    lowL.set(left.subarray(0, frames));
    lowR.set(right.subarray(0, frames));
    this.split.processChannel(lowL, frames, 0);
    this.split.processChannel(lowR, frames, 1);
    for (let i = 0; i < frames; i++) side[i] = 0.5 * (left[i] + right[i]);
    this.detect.processChannel(side, frames, 0);
    let eb = this.envBand, ef = this.envFull, gr = this.gr, maxGr = 0;
    for (let i = 0; i < frames; i++) {
      const s = side[i] * side[i];
      const m = 0.5 * (left[i] + right[i]);
      const f = m * m;
      eb = s > eb ? s + this.att * (eb - s) : s + this.rel * (eb - s);
      ef = f > ef ? f + this.att * (ef - f) : f + this.rel * (ef - f);
      const bandDb = toDb(eb);
      const fullDb = toDb(ef);
      // sibilance: the high band carries (almost) all the energy and is not tiny
      const over = bandDb > -55 ? bandDb - fullDb + 9 : 0;
      const want = clamp(over * 1.4, 0, this.maxDb);
      gr = want > gr ? want + this.grAtt * (gr - want) : want + this.grRel * (gr - want);
      const g = Math.pow(10, -gr / 20);
      const hl = left[i] - lowL[i];
      const hr = right[i] - lowR[i];
      left[i] = lowL[i] + hl * g;
      right[i] = lowR[i] + hr * g;
      if (gr > maxGr) maxGr = gr;
    }
    this.envBand = Number.isFinite(eb) ? eb : 0;
    this.envFull = Number.isFinite(ef) ? ef : 0;
    this.gr = Number.isFinite(gr) ? gr : 0;
    this.reductionDb = -maxGr;
  }
}

/** Dialogue compressor: RMS-ish detector, soft knee, auto make-up. */
class DialogueCompressor {
  private att: number;
  private rel: number;
  private detAtt: number;
  private detRel: number;
  private det = 0;
  private env = 0;
  private p = { thresholdDb: -24, ratio: 1, kneeDb: 8 };
  private makeup = 1;
  enabled = false;
  reductionDb = 0;
  constructor(sampleRate: number) {
    this.att = timeCoefficient(6, sampleRate);
    this.rel = timeCoefficient(140, sampleRate);
    this.detAtt = timeCoefficient(2, sampleRate);
    this.detRel = timeCoefficient(40, sampleRate);
  }
  configure(amount: number): void {
    this.enabled = amount > 0.005;
    this.p = { thresholdDb: -20 - 8 * amount, ratio: 1.5 + 3 * amount, kneeDb: 8 };
    // make up for what typical dialogue (≈ −14 dBFS RMS after the leveler peaks) loses
    this.makeup = dbToGain(-compressorGainDb(-16, this.p) * 0.8);
  }
  reset(): void {
    this.det = 0;
    this.env = 0;
  }
  process(left: Float32Array, right: Float32Array, frames: number): void {
    if (!this.enabled) {
      this.reductionDb = 0;
      return;
    }
    let det = this.det, env = this.env, maxGr = 0;
    for (let i = 0; i < frames; i++) {
      const p = Math.max(left[i] * left[i], right[i] * right[i]);
      det = p > det ? p + this.detAtt * (det - p) : p + this.detRel * (det - p);
      const target = -compressorGainDb(toDb(det), this.p);
      env = target > env ? target + this.att * (env - target) : target + this.rel * (env - target);
      const g = Math.pow(10, -env / 20) * this.makeup;
      left[i] *= g;
      right[i] *= g;
      if (env > maxGr) maxGr = env;
    }
    this.det = Number.isFinite(det) ? det : 0;
    this.env = Number.isFinite(env) ? env : 0;
    this.reductionDb = -maxGr;
  }
}

/**
 * Gentle downward expander for the pauses: compression and leveling lift
 * the room tone between lines ("breathing"); this pulls it back by up to
 * `rangeDb` once the level drops well below speech (post-leveler ≈ −20 dBFS).
 */
class PauseExpander {
  private detAtt: number;
  private detRel: number;
  private open: number;
  private close: number;
  private det = 0;
  private gr = 0;
  rangeDb = 0;
  thresholdDb = -46;
  constructor(sampleRate: number) {
    this.detAtt = timeCoefficient(4, sampleRate);
    this.detRel = timeCoefficient(80, sampleRate);
    this.open = timeCoefficient(4, sampleRate);
    this.close = timeCoefficient(180, sampleRate);
  }
  reset(): void {
    this.det = 0;
    this.gr = 0;
  }
  process(left: Float32Array, right: Float32Array, frames: number): void {
    if (this.rangeDb <= 0.01) return;
    let det = this.det, gr = this.gr;
    for (let i = 0; i < frames; i++) {
      const p = 0.5 * (left[i] * left[i] + right[i] * right[i]);
      det = p > det ? p + this.detAtt * (det - p) : p + this.detRel * (det - p);
      const below = this.thresholdDb - toDb(det);
      const want = below > 0 ? Math.min(this.rangeDb, below) : 0; // 1:2 below the threshold
      gr = want < gr ? want + this.open * (gr - want) : want + this.close * (gr - want);
      const g = Math.pow(10, -gr / 20);
      left[i] *= g;
      right[i] *= g;
    }
    this.det = Number.isFinite(det) ? det : 0;
    this.gr = Number.isFinite(gr) ? gr : 0;
  }
}

/* ─── the insert ─── */

export class DialogueProcessor {
  private sampleRate: number;
  private hp1 = new Biquad();
  private hp2 = new Biquad();
  private eq: Biquad[] = [new Biquad(), new Biquad(), new Biquad(), new Biquad()];
  private eqActive = [false, false, false, false];
  private cleaner: SpectralCleaner;
  private leveler: Leveler;
  private deesser: DeEsser;
  private comp: DialogueCompressor;
  private expander: PauseExpander;
  private dryL: Float32Array;
  private dryR: Float32Array;
  private dryPos = 0;
  private scratchL: Float32Array;
  private scratchR: Float32Array;
  private p!: DialogueParams;
  private hpOn = false;
  private out = 1;
  /** Largest gain reduction (dB, ≤ 0) of the last block, for the GR meter. */
  reductionDb = 0;
  readonly latency: number;

  constructor(sampleRate: number, params: DialogueParams, maxBlock = 4096) {
    this.sampleRate = sampleRate;
    this.cleaner = new SpectralCleaner(sampleRate);
    this.latency = this.cleaner.latency;
    this.leveler = new Leveler(sampleRate);
    this.deesser = new DeEsser(sampleRate, maxBlock);
    this.comp = new DialogueCompressor(sampleRate);
    this.expander = new PauseExpander(sampleRate);
    this.dryL = new Float32Array(this.latency);
    this.dryR = new Float32Array(this.latency);
    this.scratchL = new Float32Array(maxBlock);
    this.scratchR = new Float32Array(maxBlock);
    this.configure(params);
  }

  configure(p: DialogueParams): void {
    this.p = p;
    const sr = this.sampleRate;
    this.hpOn = p.hpfHz > 20.5;
    const hp = biquadCoefficients({ type: 'highpass', freq: p.hpfHz, gainDb: 0, q: 0.707 }, sr);
    this.hp1.set(hp);
    this.hp2.set(hp);
    const bands = [
      { type: 'lowshelf' as const, freq: 160, gainDb: p.warmthDb, q: 0.707 },
      { type: 'peaking' as const, freq: 320, gainDb: p.mudDb, q: 1.1 },
      { type: 'peaking' as const, freq: 3800, gainDb: p.presenceDb, q: 0.8 },
      { type: 'highshelf' as const, freq: 11000, gainDb: p.airDb, q: 0.707 },
    ];
    bands.forEach((band, i) => {
      this.eq[i].set(biquadCoefficients(band, sr));
      this.eqActive[i] = Math.abs(band.gainDb) > 0.01;
    });
    this.cleaner.configure(p.denoiseDb, p.dereverb);
    this.leveler.rangeDb = p.levelerDb;
    this.deesser.configure(p.deessDb, p.deessFreq);
    this.comp.configure(p.compression);
    // the expander only makes sense once there is leveling/compression to undo in the pauses
    this.expander.rangeDb = p.denoiseDb > 0 && (p.compression > 0 || p.levelerDb > 0) ? Math.min(10, 2 + p.denoiseDb * 0.35 + p.compression * 4) : 0;
    this.out = dbToGain(p.outputDb);
  }

  reset(): void {
    this.hp1.reset();
    this.hp2.reset();
    this.eq.forEach((f) => f.reset());
    this.cleaner.reset();
    this.leveler.reset();
    this.deesser.reset();
    this.comp.reset();
    this.expander.reset();
    this.dryL.fill(0);
    this.dryR.fill(0);
    this.dryPos = 0;
  }

  /** Delayed dry copy (same latency as the wet path). Writes the delayed input into dL/dR. */
  private delayDry(left: Float32Array, right: Float32Array, frames: number, dL: Float32Array, dR: Float32Array): void {
    const size = this.latency;
    let pos = this.dryPos;
    for (let i = 0; i < frames; i++) {
      dL[i] = this.dryL[pos];
      dR[i] = this.dryR[pos];
      this.dryL[pos] = left[i];
      this.dryR[pos] = right[i];
      pos = pos + 1 === size ? 0 : pos + 1;
    }
    this.dryPos = pos;
  }

  private ensureScratch(frames: number): void {
    if (this.scratchL.length < frames) {
      this.scratchL = new Float32Array(frames);
      this.scratchR = new Float32Array(frames);
    }
  }

  /** Full chain. `bypass` keeps every state running but outputs the delayed dry signal. */
  process(left: Float32Array, right: Float32Array, frames: number, bypass = false): void {
    this.ensureScratch(frames);
    const dL = this.scratchL, dR = this.scratchR;
    this.delayDry(left, right, frames, dL, dR);

    if (this.hpOn) {
      this.hp1.processChannel(left, frames, 0);
      this.hp1.processChannel(right, frames, 1);
      this.hp2.processChannel(left, frames, 0);
      this.hp2.processChannel(right, frames, 1);
    }
    this.cleaner.process(left, right, frames);
    for (let i = 0; i < 4; i++) {
      if (!this.eqActive[i]) continue;
      this.eq[i].processChannel(left, frames, 0);
      this.eq[i].processChannel(right, frames, 1);
    }
    this.leveler.process(left, right, frames);
    this.deesser.process(left, right, frames);
    this.comp.process(left, right, frames);
    this.expander.process(left, right, frames);

    if (bypass) {
      left.set(dL.subarray(0, frames));
      right.set(dR.subarray(0, frames));
      this.reductionDb = 0;
      return;
    }
    const wet = clamp(this.p.mix, 0, 1) * this.out;
    const dry = 1 - clamp(this.p.mix, 0, 1);
    for (let i = 0; i < frames; i++) {
      const l = left[i] * wet + dL[i] * dry;
      const r = right[i] * wet + dR[i] * dry;
      left[i] = Number.isFinite(l) ? l : 0;
      right[i] = Number.isFinite(r) ? r : 0;
    }
    this.reductionDb = Math.min(this.comp.reductionDb, this.deesser.reductionDb);
  }
}
