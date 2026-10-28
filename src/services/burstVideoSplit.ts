/**
 * Browser side of the Burst Frame split: samples a burst video with one
 * <video> element (sequential seeks), turns each frame into a 32×18 luma
 * signature, runs the cut detection from burstCuts.ts and captures one
 * full-resolution still per shot. Needs a DOM (renderer only).
 */
import { lumaSignature, pickStillTimes, sampleTimes, splitBurstSamples, type BurstSplit, type FrameSample } from './burstCuts';

const SIGNATURE_W = 32;
const SIGNATURE_H = 18;

/** Remote URLs are loaded as blobs first so the canvas is never tainted. */
const toLocalUrl = async (url: string) => {
  if (/^(blob:|data:|file:)/.test(url)) return { url, revoke: () => {} };
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(String(response.status));
    const objectUrl = URL.createObjectURL(await response.blob());
    return { url: objectUrl, revoke: () => URL.revokeObjectURL(objectUrl) };
  } catch {
    return { url, revoke: () => {} };
  }
};

const loadVideo = (url: string) => new Promise<HTMLVideoElement>((resolve, reject) => {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.preload = 'auto';
  video.playsInline = true;
  const timer = setTimeout(() => reject(new Error('The burst video did not load in time.')), 30000);
  video.onloadeddata = () => { clearTimeout(timer); resolve(video); };
  video.onerror = () => { clearTimeout(timer); reject(new Error('Could not load the burst video for splitting.')); };
  video.src = url;
});

const seek = (video: HTMLVideoElement, time: number) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => { video.removeEventListener('seeked', done); reject(new Error(`Seek to ${time.toFixed(2)} s timed out.`)); }, 8000);
  const done = () => { clearTimeout(timer); video.removeEventListener('seeked', done); resolve(); };
  video.addEventListener('seeked', done);
  video.currentTime = time;
});

export type BurstVideoSplitResult = {
  split: BurstSplit;
  stills: Array<{ index: number; time: number; url: string }>;
};

export async function splitBurstVideo(
  videoUrl: string,
  options: { durationSeconds: number; shotCount: number; fps?: number; maxStillWidth?: number; quality?: number },
): Promise<BurstVideoSplitResult> {
  const local = await toLocalUrl(videoUrl);
  try {
    const video = await loadVideo(local.url);
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : options.durationSeconds;
    const small = document.createElement('canvas');
    small.width = SIGNATURE_W;
    small.height = SIGNATURE_H;
    const smallCtx = small.getContext('2d', { willReadFrequently: true });
    if (!smallCtx) throw new Error('Canvas 2D context is not available.');

    const samples: FrameSample[] = [];
    for (const time of sampleTimes(duration, options.fps ?? 24)) {
      await seek(video, time);
      smallCtx.drawImage(video, 0, 0, SIGNATURE_W, SIGNATURE_H);
      samples.push({ time, signature: lumaSignature(smallCtx.getImageData(0, 0, SIGNATURE_W, SIGNATURE_H).data) });
    }
    const split = splitBurstSamples(samples, { durationSeconds: duration, shotCount: options.shotCount });
    const times = pickStillTimes(split.segments, samples, split.diffs);

    const maxWidth = options.maxStillWidth ?? 1920;
    const scale = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
    const big = document.createElement('canvas');
    big.width = Math.max(1, Math.round(video.videoWidth * scale));
    big.height = Math.max(1, Math.round(video.videoHeight * scale));
    const bigCtx = big.getContext('2d');
    if (!bigCtx) throw new Error('Canvas 2D context is not available.');
    const stills: BurstVideoSplitResult['stills'] = [];
    for (const [i, time] of times.entries()) {
      await seek(video, time);
      bigCtx.drawImage(video, 0, 0, big.width, big.height);
      stills.push({ index: i + 1, time, url: big.toDataURL('image/jpeg', options.quality ?? 0.92) });
    }
    video.removeAttribute('src');
    video.load();
    return { split: { method: split.method, segments: split.segments, cuts: split.cuts, expectedCuts: split.expectedCuts, note: split.note }, stills };
  } finally {
    local.revoke();
  }
}
