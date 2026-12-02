import test from 'node:test';
import assert from 'node:assert/strict';

import './playbackTools.ts';
import { createMcpHarness, createTestContext } from '../mcpHarness.ts';
import { registerLiveCommand } from '../liveCommands.ts';
import { EDIT_LIVE } from './timelineTools.ts';
import { addCacheEntry, settingsStore, timelineSnapshotStore, updatePlaybackSettings, DEFAULT_PLAYBACK_SETTINGS } from '../../playback/playbackStore.ts';
import { computeRenderSegments } from '../../playback/renderSegments.ts';
import type { MediaItem, TimelineClip, TimelineTrack } from '../../types.ts';

const media: MediaItem[] = [
    { id: 'a', name: 'A', type: 'video', url: 'file:///clips/a.mp4', source: 'upload', duration: 10 },
    { id: 'b', name: 'B', type: 'video', url: 'file:///proxies/b.mp4', sourceUrl: 'file:///clips/b.mov', source: 'upload', duration: 10 },
];
const tracks = [
    { id: 'v1', name: 'V1', type: 'video' },
    { id: 'v2', name: 'V2', type: 'video' },
] as unknown as TimelineTrack[];
const clips = [
    { id: 'c1', mediaId: 'a', trackId: 'v1', start: 0, end: 4, sourceIn: 0 },
    { id: 'c2', mediaId: 'b', trackId: 'v2', start: 2, end: 4, sourceIn: 0 },
] as unknown as TimelineClip[];

test('playback tools: settings, render bar status and media overview', async () => {
    const { ctx } = createTestContext({ timelineClips: clips, timelineTracks: tracks, mediaItems: media });
    const mcp = await createMcpHarness(ctx);
    const resolutionCalls: unknown[] = [];
    const offState = registerLiveCommand(EDIT_LIVE.state, () => ({ playbackResolution: { program: 'half' } }));
    const offRes = registerLiveCommand(EDIT_LIVE.resolution, (args) => { resolutionCalls.push(args); return { program: (args as { program: string }).program }; });
    try {
        const names = mcp.list().map((tool) => tool.name);
        for (const name of ['playback_get_state', 'playback_settings_set', 'playback_render_cache_status', 'playback_render', 'playback_render_cancel', 'playback_render_cache_clear', 'playback_generate_media', 'playback_measure']) {
            assert.ok(names.includes(name), name);
        }

        const set = await mcp.call('playback_settings_set', { bypassEffects: true, pauseResolution: 'quarter', playResolution: 'eighth' });
        assert.equal((set.settings as { bypassEffects: boolean }).bypassEffects, true);
        assert.equal(settingsStore.get().pauseResolution, 'quarter');
        assert.deepEqual(resolutionCalls, [{ program: 'eighth' }]);
        const bad = await mcp.call('playback_settings_set', { cacheResolution: 'tiny' });
        assert.equal(bad.ok, false);

        const segments = computeRenderSegments(clips, tracks, media, { width: 1920, height: 1080, fps: 24 });
        timelineSnapshotStore.set({ clips, tracks, media, playbackMedia: new Map(media.map((m) => [m.id, m])), width: 1920, height: 1080, fps: 24, segments, inOut: null });
        const layered = segments.find((segment) => segment.start >= 2 && segment.layerCount >= 2)!;
        assert.ok(layered, 'two-layer section exists');
        addCacheEntry({ key: layered.key, url: 'file:///cache/x.mp4', bytes: 10 });

        const status = await mcp.call('playback_render_cache_status');
        const sections = status.sections as Array<{ start: number; status: string }>;
        assert.equal(sections.find((s) => s.start === layered.start)!.status, 'rendered');
        assert.ok((status.summary as { renderedSeconds: number }).renderedSeconds > 0);
        const ranged = await mcp.call('playback_render_cache_status', { start: 0, end: 1 });
        assert.ok((ranged.sections as unknown[]).length < sections.length || sections.length === 1);
        assert.ok((ranged.sections as Array<{ start: number }>).every((s) => s.start < 1));
        const noInOut = await mcp.call('playback_render_cache_status', { range: 'in_out' });
        assert.equal(noInOut.ok, false);
        assert.match(JSON.stringify(noInOut), /In\/Out/);

        const state = await mcp.call('playback_get_state');
        assert.deepEqual(state.playbackResolution, { program: 'half' });
        const overview = state.media as Array<{ mediaId: string; heavySource: boolean; playing: string }>;
        assert.equal(overview.find((m) => m.mediaId === 'b')!.heavySource, true);
        assert.equal(overview.find((m) => m.mediaId === 'b')!.playing, 'proxy');
    } finally {
        offState();
        offRes();
        timelineSnapshotStore.set(null);
        updatePlaybackSettings(DEFAULT_PLAYBACK_SETTINGS);
        mcp.dispose();
    }
});
