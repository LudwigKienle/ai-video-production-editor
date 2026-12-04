import test from 'node:test';
import assert from 'node:assert/strict';
import { DialogueProcessor, Fft, SpectralCleaner } from './dialogue.ts';
import { bounceMix } from './bounce.ts';
import { limitTruePeak, measureLoudness, truePeakEnvelope } from './loudness.ts';
import { MixEngine, type EngineDocument } from './mixEngine.ts';
import {
  createSoundMix,
  defaultTrackMix,
  DIALOGUE_PRESET_IDS,
  dialoguePresetParams,
  normalizeDialogueParams,
  normalizeSoundMix,
  type DialogueParams,
} from '../model.ts';

const SR = 48000;

// deterministic noise (xorshift32), so the tests never flake
const makeRandom = (seed = 0x9e3779b9) => {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296 * 2 - 1;
  };
};
const noise = (seconds: number, amp: number, seed?: number) => {
  const rnd = makeRandom(seed);
  const out = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < out.length; i++) out[i] = amp * rnd();
  return out;
};
const rmsDb = (x: Float32Array, from = 0, to = x.length) => {
  let q = 0;
  for (let i = from; i < to; i++) q += x[i] * x[i];
  return 10 * Math.log10(q / Math.max(1, to - from) + 1e-30);
};
const flat = (over: Partial<DialogueParams> = {}): DialogueParams =>
  normalizeDialogueParams({
    preset: 'custom', denoiseDb: 0, dereverb: 0, hpfHz: 20, warmthDb: 0, mudDb: 0, presenceDb: 0, airDb: 0,
    deessDb: 0, levelerDb: 0, compression: 0, outputDb: 0, mix: 1, ...over,
  });
const runProc = (proc: DialogueProcessor, input: Float32Array, block = 512) => {
  const L = Float32Array.from(input);
  const R = Float32Array.from(input);
  for (let i = 0; i < L.length; i += block) {
    const n = Math.min(block, L.length - i);
    proc.process(L.subarray(i, i + n), R.subarray(i, i + n), n);
  }
  return L;
};

test('FFT matches a direct DFT and round-trips', () => {
  const n = 32;
  const fft = new Fft(n);
  const rnd = makeRandom(7);
  const re = new Float64Array(n).map(() => rnd());
  const im = new Float64Array(n).map(() => rnd());
  const r0 = re.slice(), i0 = im.slice();
  fft.transform(re, im);
  for (let k = 0; k < n; k++) {
    let dr = 0, di = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      dr += r0[t] * Math.cos(a) - i0[t] * Math.sin(a);
      di += r0[t] * Math.sin(a) + i0[t] * Math.cos(a);
    }
    assert.ok(Math.abs(re[k] - dr) < 1e-9 && Math.abs(im[k] - di) < 1e-9);
  }
  fft.transform(re, im, true);
  for (let t = 0; t < n; t++) assert.ok(Math.abs(re[t] - r0[t]) < 1e-12 && Math.abs(im[t] - i0[t]) < 1e-12);
});

test('neutral dialogue chain is a pure delay of `latency` samples', () => {
  const proc = new DialogueProcessor(SR, flat());
  const input = noise(0.5, 0.3, 3);
  const out = runProc(proc, input, 300);
  for (let i = proc.latency; i < input.length; i++) assert.equal(out[i], input[i - proc.latency]);
});

test('spectral stage with no reduction reconstructs the input (STFT round trip)', () => {
  const cleaner = new SpectralCleaner(SR);
  cleaner.configure(0.06, 0); // enabled, but the floor is ~1 → transparent
  const input = noise(0.5, 0.3, 4);
  const L = Float32Array.from(input), R = Float32Array.from(input);
  cleaner.process(L, R, L.length);
  const lat = cleaner.latency;
  let err = 0;
  for (let i = 2 * lat; i < input.length; i++) err = Math.max(err, Math.abs(L[i] - input[i - lat]));
  assert.ok(err < 0.01, `max error ${err}`);
});

test('noise reduction reaches the chosen depth on steady noise', () => {
  for (const depth of [12, 24]) {
    const proc = new DialogueProcessor(SR, flat({ denoiseDb: depth }));
    const input = noise(3, 0.05, 11);
    const out = runProc(proc, input);
    const drop = rmsDb(input, SR, 2.5 * SR) - rmsDb(out, SR + proc.latency, 2.5 * SR + proc.latency);
    assert.ok(drop > depth - 2 && drop < depth + 1, `depth ${depth}: dropped ${drop.toFixed(1)} dB`);
  }
});

test('noise reduction keeps speech-like (syllabic) tones above the noise', () => {
  const proc = new DialogueProcessor(SR, flat({ denoiseDb: 20 }));
  const len = 4 * SR;
  const input = noise(4, 0.01, 5);
  const gate = (i: number) => (i > SR && Math.floor((i / SR) * 4) % 2 === 0 ? 1 : 0); // 125 ms on / off
  for (let i = 0; i < len; i++) input[i] += gate(i) * 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR);
  const out = runProc(proc, input);
  // a syllable in the middle of an "on" stretch keeps its level within 1 dB
  const a = Math.round(3.03 * SR), b = Math.round(3.22 * SR);
  const inDb = rmsDb(input, a, b);
  const outDb = rmsDb(out, a + proc.latency, b + proc.latency);
  assert.ok(Math.abs(inDb - outDb) < 1, `tone ${inDb.toFixed(2)} → ${outDb.toFixed(2)}`);
  // while the pauses lose most of the noise
  const pa = Math.round(3.27 * SR), pb = Math.round(3.47 * SR);
  assert.ok(rmsDb(input, pa, pb) - rmsDb(out, pa + proc.latency, pb + proc.latency) > 12);
});

test('de-esser turns down a sibilant burst far more than a vowel-like tone', () => {
  const measure = (signal: Float32Array) => {
    const dry = runProc(new DialogueProcessor(SR, flat()), signal);
    const wet = runProc(new DialogueProcessor(SR, flat({ deessDb: 10, deessFreq: 6500 })), signal);
    return rmsDb(dry, 0.2 * SR, signal.length) - rmsDb(wet, 0.2 * SR, signal.length);
  };
  // "s": noise above 5 kHz (crude high-pass by differencing twice)
  const raw = noise(1, 0.3, 9);
  const ess = new Float32Array(raw.length);
  for (let i = 2; i < raw.length; i++) ess[i] = (raw[i] - 2 * raw[i - 1] + raw[i - 2]) * 0.25;
  const vowel = new Float32Array(SR);
  for (let i = 0; i < SR; i++) for (let h = 1; h <= 8; h++) vowel[i] += (0.3 / h) * Math.sin((2 * Math.PI * 180 * h * i) / SR);
  const essDrop = measure(ess);
  const vowelDrop = measure(vowel);
  assert.ok(essDrop > 4, `sibilance reduced by ${essDrop.toFixed(1)} dB`);
  assert.ok(vowelDrop < 0.5, `vowel reduced by ${vowelDrop.toFixed(1)} dB`);
});

test('de-reverb shortens a decaying tail', () => {
  // dry burst followed by an exponentially decaying noise tail (RT60 ≈ 0.6 s)
  const len = 4 * SR;
  const sig = noise(4, 0.02, 21);
  const rnd = makeRandom(5);
  for (let rep = 0; rep < 3; rep++) {
    const s = Math.round((0.5 + rep * 1.2) * SR);
    for (let i = 0; i < 0.15 * SR; i++) sig[s + i] += 0.5 * rnd();
    for (let i = 0; i < 0.9 * SR && s + i < len; i++) sig[s + Math.round(0.15 * SR) + i] += 0.5 * rnd() * Math.exp(-11.5 * (i / SR));
  }
  const tailEnergy = (out: Float32Array, lat: number) => {
    const s = Math.round((2.9 + 0.15 + 0.15) * SR) + lat;
    return rmsDb(out, s, s + Math.round(0.4 * SR));
  };
  const plain = new DialogueProcessor(SR, flat({ denoiseDb: 6 }));
  const derev = new DialogueProcessor(SR, flat({ denoiseDb: 6, dereverb: 0.8 }));
  const a = tailEnergy(runProc(plain, sig), plain.latency);
  const b = tailEnergy(runProc(derev, sig), derev.latency);
  assert.ok(a - b > 2, `tail ${a.toFixed(1)} → ${b.toFixed(1)} dB`);
});

test('every preset is stable on loud input (finite, bounded)', () => {
  const input = noise(1, 0.9, 13);
  for (const id of DIALOGUE_PRESET_IDS) {
    const out = runProc(new DialogueProcessor(SR, dialoguePresetParams(id)), input, 128);
    for (let i = 0; i < out.length; i++) assert.ok(Number.isFinite(out[i]) && Math.abs(out[i]) < 8, `${id} @${i}: ${out[i]}`);
  }
});

test('mix engine compensates the dialogue latency: an impulse lands on its timeline frame', () => {
  const impulse = new Float32Array(SR);
  impulse[0] = 1;
  const at = 0.5; // clip start, seconds
  const render = (withDialogue: boolean, bypass = false) => {
    const mix = createSoundMix();
    mix.master.limiter.enabled = false;
    mix.tracks.t1 = defaultTrackMix({
      inserts: withDialogue ? [{ id: 'd', kind: 'dialogue', bypass, params: flat() }] : [],
    });
    const doc: EngineDocument = {
      tracks: [{ id: 't1', type: 'audio', isMuted: false }],
      clips: [{ id: 'c1', mediaId: 'm1', trackId: 't1', start: at, end: at + 1 }],
      media: [{ id: 'm1', type: 'audio' }],
      mix,
    };
    const engine = new MixEngine({ sampleRate: SR, getSource: () => ({ channels: [impulse], sampleRate: SR }), maxBlock: 256 });
    engine.setDocument(doc);
    const L = new Float32Array(SR), R = new Float32Array(SR);
    engine.render(0, SR, L, R);
    let peak = 0;
    for (let i = 1; i < SR; i++) if (Math.abs(L[i]) > Math.abs(L[peak])) peak = i;
    return { peak, engine };
  };
  const dry = render(false);
  const wet = render(true);
  const byp = render(true, true);
  assert.equal(dry.peak, Math.round(at * SR));
  assert.ok(wet.engine.latencyFrames > 0);
  assert.equal(wet.peak, dry.peak, 'processed path is in sync');
  assert.equal(byp.peak, dry.peak, 'bypass keeps the timing');
});

test('latency compensation also holds after a locate (pre-roll)', () => {
  const tone = new Float32Array(2 * SR);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.5 * Math.sin((2 * Math.PI * 300 * i) / SR);
  const mix = createSoundMix();
  mix.master.limiter.enabled = false;
  mix.tracks.t1 = defaultTrackMix({ inserts: [{ id: 'd', kind: 'dialogue', bypass: false, params: flat() }] });
  const doc: EngineDocument = {
    tracks: [{ id: 't1', type: 'audio', isMuted: false }],
    clips: [{ id: 'c1', mediaId: 'm1', trackId: 't1', start: 0, end: 2 }],
    media: [{ id: 'm1', type: 'audio' }],
    mix,
  };
  const engine = new MixEngine({ sampleRate: SR, getSource: () => ({ channels: [tone], sampleRate: SR }), maxBlock: 512 });
  engine.setDocument(doc);
  const start = Math.round(0.7 * SR);
  engine.resetState();
  const L = new Float32Array(2048), R = new Float32Array(2048);
  engine.render(start, 2048, L, R);
  for (let i = 0; i < 2048; i++) assert.ok(Math.abs(L[i] - tone[start + i]) < 1e-5, `frame ${i}: ${L[i]} vs ${tone[start + i]}`);
});

test('true-peak limiter holds the ceiling without touching quiet passages', () => {
  const sig = new Float32Array(SR);
  for (let i = 0; i < SR; i++) sig[i] = (i > SR / 2 ? 1.4 : 0.1) * Math.sin((2 * Math.PI * 997 * i) / SR + 0.3);
  const L = Float32Array.from(sig), R = Float32Array.from(sig);
  const red = limitTruePeak(L, R, SR, -1);
  assert.ok(red < -3);
  const env = truePeakEnvelope(L, R);
  let max = 0;
  for (const v of env) max = Math.max(max, v);
  assert.ok(20 * Math.log10(max) <= -0.95, `true peak ${20 * Math.log10(max)}`);
  // quiet half (well before the look-ahead) is untouched
  for (let i = 0; i < SR / 2 - 200; i++) assert.ok(Math.abs(L[i] - sig[i]) < 1e-6);
});

test('bounce normalises dialogue to the delivery target with true-peak limiting', () => {
  // speech-like: 180 Hz harmonics, syllable envelope, loud peaks
  const len = 6 * SR;
  const src = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.max(0, Math.sin(2 * Math.PI * 2.5 * t)) ** 2;
    let v = 0;
    for (let h = 1; h <= 10; h++) v += Math.sin(2 * Math.PI * 180 * h * t) / h;
    src[i] = 0.25 * env * v;
  }
  for (const target of [-24, -14]) {
    const mix = createSoundMix();
    mix.master.targetLufs = target;
    mix.master.truePeakLimitDb = -2;
    mix.tracks.t1 = defaultTrackMix({ inserts: [{ id: 'd', kind: 'dialogue', bypass: false, params: dialoguePresetParams('cinema') }] });
    const doc: EngineDocument = {
      tracks: [{ id: 't1', type: 'audio', isMuted: false }],
      clips: [{ id: 'c1', mediaId: 'm1', trackId: 't1', start: 0, end: 6 }],
      media: [{ id: 'm1', type: 'audio' }],
      mix,
    };
    const res = bounceMix(doc, () => ({ channels: [src], sampleRate: SR }), { sampleRate: SR, start: 0, end: 6, normalize: true });
    const check = measureLoudness(res.channels[0], res.channels[1], SR);
    // −14 on this very peaky test tone needs > 10 dB of limiting; real dialogue lands within ±0.2
    const tolerance = target === -24 ? 0.3 : 0.75;
    assert.ok(Math.abs(check.integratedLufs - target) < tolerance, `target ${target}: ${check.integratedLufs.toFixed(2)} LUFS`);
    assert.ok(check.truePeakDb <= -1.9, `true peak ${check.truePeakDb.toFixed(2)}`);
  }
});

test('model: dialogue params and normalizeOnExport are clamped and survive normalisation', () => {
  const p = normalizeDialogueParams({ preset: 'rescue', denoiseDb: 99, mix: -1, deessFreq: 2 });
  assert.equal(p.preset, 'rescue');
  assert.equal(p.denoiseDb, 30);
  assert.equal(p.mix, 0);
  assert.equal(p.deessFreq, 3000);
  assert.equal(normalizeDialogueParams({ preset: 'nonsense' }).preset, 'cinema');
  const mix = normalizeSoundMix({
    master: { normalizeOnExport: true, targetLufs: -24 },
    tracks: { t: { inserts: [{ id: 'x', kind: 'dialogue', params: { preset: 'broadcast' } }] } },
  });
  assert.equal(mix.master.normalizeOnExport, true);
  const slot = mix.tracks.t.inserts[0];
  assert.equal(slot.kind, 'dialogue');
  if (slot.kind === 'dialogue') assert.deepEqual(slot.params, dialoguePresetParams('broadcast'));
  assert.equal(normalizeSoundMix({}).master.normalizeOnExport, false);
});
