/**
 * Renders a Burst Frame with the existing provider services (fal Seedance,
 * the fal/Higgsfield video catalog, MachGen). Audio is always off and prompt
 * expansion/optimisers stay off, so the numbered shot list reaches the model
 * verbatim. Browser only (provider services use fetch + localStorage).
 */
import type { MediaItem } from '../types';
import { generateVideoWithFalSeedance25Image, generateVideoWithFalSeedanceImage } from './falAiService';
import { generateCatalogVideo, resolveCatalogProvider } from './videoCatalogRouter';
import { generateVideoWithMachgen, getMachgenApiKey, type MachgenVideoModelId } from './machgenService';
import { hasHiggsfieldApiKey, higgsfieldHostsVideoModel } from './higgsfieldService';
import { getBurstModel, type BurstModelProfile, type BurstParams } from './burstModels';

const hasFalKey = () => { try { return Boolean(localStorage.getItem('fal_api_key')); } catch { return false; } };

/** Whether the provider key for a model is set (no request is made). */
export function burstModelKeyStatus(model: BurstModelProfile): { ready: boolean; hint?: string } {
  if (model.runner === 'machgen') return getMachgenApiKey() ? { ready: true } : { ready: false, hint: 'MachGen API key missing (Settings → API keys).' };
  if (model.runner === 'fal-catalog') {
    if (hasFalKey()) return { ready: true };
    if (higgsfieldHostsVideoModel(model.target) && hasHiggsfieldApiKey()) return { ready: true };
    return { ready: false, hint: 'fal.ai key missing (Settings → API keys).' };
  }
  return hasFalKey() ? { ready: true } : { ready: false, hint: 'fal.ai key missing (Settings → API keys).' };
}

export async function runBurstModel(
  modelId: string,
  prompt: string,
  image: { base64: string; mimeType: string },
  params: BurstParams,
  onStatus: (message: string) => void = () => {},
): Promise<MediaItem> {
  const model = getBurstModel(modelId);
  if (!model) throw new Error(`Unknown Burst Frame model "${modelId}".`);
  const start = { base64: image.base64, mimeType: image.mimeType || 'image/png' };
  switch (model.runner) {
    case 'seedance-2.5-i2v':
      onStatus('Seedance 2.5 is rendering the burst…');
      return generateVideoWithFalSeedance25Image(prompt, start, { duration: params.durationSeconds, resolution: '1080p', generateAudio: false, highBitrate: true });
    case 'seedance-2.0-i2v':
      onStatus('Seedance 2.0 is rendering the burst…');
      return generateVideoWithFalSeedanceImage(prompt, start, { duration: params.durationSeconds, resolution: '720p', generateAudio: false, aspectRatio: 'auto' });
    case 'fal-catalog':
      onStatus(`${model.label} is rendering the burst (${resolveCatalogProvider(model.target) === 'higgsfield' ? 'Higgsfield' : 'fal.ai'})…`);
      return generateCatalogVideo(model.target, prompt, { image: start, duration: params.durationSeconds, aspectRatio: params.aspectRatio, audio: false });
    case 'machgen':
      onStatus(`${model.label} is rendering the burst…`);
      return generateVideoWithMachgen(model.target as MachgenVideoModelId, prompt, {
        duration: params.durationSeconds,
        aspectRatio: params.aspectRatio,
        startImage: start,
        audio: false,
        enhancePrompt: false,
      });
    default:
      throw new Error(`No runner for ${model.label}.`);
  }
}
