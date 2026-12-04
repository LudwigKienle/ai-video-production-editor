/**
 * Real (browser) dependencies for Burst Frame scene jobs: image loading,
 * Gemini vision analysis, provider rendering, video split, Activity center.
 * The Storyboard panel and the MCP tools pass `addMedia` (media bin) and get
 * the rest from here; tests use fakes instead.
 */
import type { MediaItem } from '../types';
import { analyzeImage } from './geminiService';
import { runBurstModel } from './burstModelRunner';
import { splitBurstVideo } from './burstVideoSplit';
import { startTask } from './taskCenter';
import type { BurstImagePayload, BurstJobDeps } from './burstStoryboardJobs';

const imageSize = (src: string) => new Promise<{ width: number; height: number }>((resolve) => {
  const img = new Image();
  img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
  img.onerror = () => resolve({ width: 0, height: 0 });
  img.src = src;
});

const blobToBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(new Error('Could not read the source frame.'));
  reader.readAsDataURL(blob);
});

export async function loadBurstImage(url: string): Promise<BurstImagePayload> {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (match) {
    const size = await imageSize(url);
    return { base64: match[2], mimeType: match[1], width: size.width || undefined, height: size.height || undefined };
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load the source frame (${response.status}).`);
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const size = await imageSize(objectUrl);
    return { base64: await blobToBase64(blob), mimeType: blob.type || 'image/png', width: size.width || undefined, height: size.height || undefined };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function createBrowserBurstDeps(addMedia: (items: MediaItem[]) => void): BurstJobDeps {
  return {
    loadImage: loadBurstImage,
    analyze: (instruction, image) => analyzeImage(instruction, { base64: image.base64, mimeType: image.mimeType }),
    generate: (modelId, prompt, image, params, onStatus) => runBurstModel(modelId, prompt, image, params, onStatus),
    split: (videoUrl, options) => splitBurstVideo(videoUrl, options),
    addMedia,
    track: (label, cancel) => {
      const task = startTask({ label, kind: 'video', provider: 'burst-frame', estimatedMs: 4 * 60 * 1000, message: 'Starting…', cancel });
      return {
        update: (message) => task.update({ message }),
        complete: (message) => task.complete(message),
        fail: (error) => task.fail(error),
        cancelled: () => task.update({ status: 'cancelled', message: 'Cancelled' }),
      };
    },
  };
}
