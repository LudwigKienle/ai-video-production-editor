import type { MediaItem } from '../types';
import { recordUsage } from '../utils/usageTracker';
import { startTask } from './taskCenter';
import { clampMagi2Duration, describeMagi2Cost, MAGI2_MODEL_ID, runMagi2, type Magi2Options } from './magi2Service';

export * from './magi2Service';

/** Editor entry point: runs the job in the Activity center and returns a media item. */
export const generateVideoWithMagi2 = async (prompt: string, opts: Magi2Options = {}, onStatus?: (message: string) => void): Promise<MediaItem> => {
  const duration = clampMagi2Duration(opts.duration);
  const task = startTask({ label: `MAGI-2 · ${describeMagi2Cost(duration)}`, kind: 'video', provider: 'magi2', estimatedMs: 4 * 60 * 1000, message: 'Queued…' });
  try {
    const result = await runMagi2(prompt, opts, { onStatus: (message) => { task.update({ message }); onStatus?.(message); } });
    task.complete();
    recordUsage({ provider: result.host, model: MAGI2_MODEL_ID, kind: 'video', units: result.duration, unitLabel: 'second', note: `MAGI-2 ${result.mode} via ${result.host === 'sandai' ? 'Sand AI' : 'WaveSpeed'}` });
    return {
      id: `magi2-${Date.now()}`,
      name: `magi2_${prompt.slice(0, 15).replace(/[^a-z0-9]+/gi, '_') || 'clip'}.mp4`,
      type: 'video',
      url: result.url,
      source: 'generated',
      duration: result.duration,
      generatedBy: `MAGI-2 (${result.host === 'sandai' ? 'Sand AI' : 'WaveSpeed Preview'})`,
      prompt,
    } as MediaItem;
  } catch (error) {
    task.fail(error instanceof Error ? error.message : String(error));
    throw error;
  }
};
