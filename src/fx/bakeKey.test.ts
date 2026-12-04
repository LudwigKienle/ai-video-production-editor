import test from 'node:test';
import assert from 'node:assert/strict';

import { exportBakeKey } from './bakeKey.ts';

const project = () => ({
  timelineTracks: [{ id: 'video-1', type: 'video' }],
  mediaItems: [{ id: 'm1', type: 'video', url: 'file:///a.mp4', name: 'a' }, { id: 'unused', type: 'video', url: 'file:///b.mp4', name: 'b' }],
  timelineClips: [
    {
      id: 'c1', mediaId: 'm1', trackId: 'video-1', start: 0, duration: 4, sourceIn: 0, sourceOut: 4, enabled: true,
      fxStack: [{ id: 'fx1', effectId: 'avpe.primary-grade', enabled: true, mix: 1, params: { saturation: 0.66, tint: 5 } }],
    },
  ],
}) as never as Parameters<typeof exportBakeKey>[1];

const range = { start: 0, end: 4 };

test('same project, fps and range give the same key', () => {
  assert.equal(exportBakeKey(25, project(), range), exportBakeKey(25, project(), { end: 4, start: 0 }));
});

test('a changed grade param invalidates the bake at the same fps', () => {
  const changed = project();
  (changed.timelineClips[0].fxStack![0].params as Record<string, number>).tint = 12;
  assert.notEqual(exportBakeKey(25, changed, range), exportBakeKey(25, project(), range));
});

test('mix, enabled effect, clip enable and trim all change the key', () => {
  const base = exportBakeKey(25, project(), range);
  const variants: Array<(p: ReturnType<typeof project>) => void> = [
    (p) => { p.timelineClips[0].fxStack![0].mix = 0.5; },
    (p) => { p.timelineClips[0].fxStack![0].enabled = false; },
    (p) => { (p.timelineClips[0] as { enabled?: boolean }).enabled = false; },
    (p) => { p.timelineClips[0].sourceIn = 1; },
    (p) => { p.timelineClips[0].fxStack!.push({ id: 'fx2', effectId: 'avpe.aces-transform', enabled: true, mix: 1, params: { direction: 1 } } as never); },
  ];
  for (const change of variants) {
    const p = project();
    change(p);
    assert.notEqual(exportBakeKey(25, p, range), base);
  }
});

test('the range and the frame rate are part of the key', () => {
  assert.notEqual(exportBakeKey(25, project(), { start: 0, end: 2 }), exportBakeKey(25, project(), range));
  assert.notEqual(exportBakeKey(24, project(), range), exportBakeKey(25, project(), range));
});

test('media not used by any clip does not change the key', () => {
  const p = project();
  p.mediaItems[1] = { ...p.mediaItems[1], url: 'file:///c.mp4' };
  assert.equal(exportBakeKey(25, p, range), exportBakeKey(25, project(), range));
});

test('the export page keys its bake cache on content, not on fps alone', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../workspaces/ExportWorkspace.tsx', import.meta.url), 'utf8');
  assert.match(source, /const bakeKey = exportBakeKey\(/);
  assert.doesNotMatch(source, /const bakeKey = `\$\{normalizedSettings\.fps\}`/);
});
