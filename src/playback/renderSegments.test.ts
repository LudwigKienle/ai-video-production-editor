import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRenderSegments, segmentAt, segmentsToRender, stableStringify, summarizeSegments } from './renderSegments.ts';
import type { MediaItem, TimelineClip, TimelineTrack } from '../types.ts';

const tracks = [
    { id: 'v1', type: 'video', name: 'V1' },
    { id: 'v2', type: 'video', name: 'V2' },
    { id: 'a1', type: 'audio', name: 'A1' },
] as unknown as TimelineTrack[];
const media = [
    { id: 'm1', type: 'video', url: 'file:///a.mp4', name: 'a', source: 'upload' },
    { id: 'm2', type: 'video', url: 'file:///b.webm', name: 'b', source: 'upload' },
    { id: 'song', type: 'audio', url: 'file:///s.wav', name: 's', source: 'upload' },
] as MediaItem[];
const clip = (id: string, trackId: string, mediaId: string, start: number, end: number, extra: Partial<TimelineClip> = {}) =>
    ({ id, trackId, mediaId, start, end, duration: end - start, speed: 1, sourceIn: 0, effect: null, ...extra }) as TimelineClip;
const opts = { width: 1920, height: 1080, fps: 24, maxSegmentSeconds: 8 };

test('sections follow cut points and layer changes, audio is ignored', () => {
    const clips = [clip('c1', 'v1', 'm1', 0, 10), clip('t1', 'v2', 'm2', 2, 4), clip('s', 'a1', 'song', 0, 20)];
    const segments = computeRenderSegments(clips, tracks, media, opts);
    assert.deepEqual(segments.map((s) => [s.start, s.end, s.layerCount, s.need]), [
        [0, 2, 1, 'realtime'],
        [2, 4, 2, 'light'],
        [4, 10, 1, 'realtime'],
    ]);
    assert.equal(segmentAt(segments, 3)?.start, 2);
    assert.equal(segmentAt(segments, 10), null);
});

test('long sections are chunked so renders are granular', () => {
    const segments = computeRenderSegments([clip('c1', 'v1', 'm1', 0, 20)], tracks, media, opts);
    assert.equal(segments.length, 3);
    assert.equal(segments[2].end, 20);
});

test('keys change only for the sections an edit touches', () => {
    const base = [clip('c1', 'v1', 'm1', 0, 4), clip('c2', 'v1', 'm2', 4, 8)];
    const before = computeRenderSegments(base, tracks, media, opts);
    const graded = [base[0], { ...base[1], filters: { brightness: 120 } } as TimelineClip];
    const after = computeRenderSegments(graded, tracks, media, opts);
    assert.equal(before[0].key, after[0].key);
    assert.notEqual(before[1].key, after[1].key);
    assert.equal(after[1].need, 'light');
});

test('moving a whole section keeps its key, muting a track invalidates', () => {
    const a = computeRenderSegments([clip('c1', 'v1', 'm1', 0, 4, { filters: { grain: 20 } as never })], tracks, media, opts);
    const moved = computeRenderSegments([clip('c1', 'v1', 'm1', 10, 14, { filters: { grain: 20 } as never })], tracks, media, opts);
    assert.equal(a[0].key, moved[0].key);
    assert.equal(a[0].need, 'heavy');
    const muted = computeRenderSegments([clip('c1', 'v1', 'm1', 0, 4)], [{ ...tracks[0], isMuted: true } as TimelineTrack, tracks[1]], media, opts);
    assert.equal(muted.length, 0);
});

test('a different playback source (proxy vs optimized) is a different cache key', () => {
    const clips = [clip('c1', 'v1', 'm1', 0, 4)];
    const proxy = computeRenderSegments(clips, tracks, media, opts);
    const optimized = computeRenderSegments(clips, tracks, media.map((m) => (m.id === 'm1' ? { ...m, url: 'file:///a-opt.mp4' } : m)), opts);
    assert.notEqual(proxy[0].key, optimized[0].key);
});

test('render list, summary and stable stringify', () => {
    const clips = [clip('c1', 'v1', 'm1', 0, 4), clip('t1', 'v2', 'm2', 0, 2, { fxStack: [{ id: 'x' }] as never })];
    const segments = computeRenderSegments(clips, tracks, media, opts);
    assert.deepEqual(segments.map((s) => s.need), ['heavy', 'realtime']);
    const cached = new Set<string>();
    assert.equal(segmentsToRender(segments, cached).length, 1);
    assert.equal(segmentsToRender(segments, cached, { includeRealtime: true }).length, 2);
    assert.equal(segmentsToRender(segments, cached, { start: 2, end: 4 }).length, 0);
    cached.add(segments[0].key);
    const summary = summarizeSegments(segments, cached);
    assert.equal(summary.renderedSeconds, 2);
    assert.equal(summary.renderedPercent, 100);
    assert.equal(stableStringify({ b: 1, a: [1, { d: 2, c: undefined }] }), '{"a":[1,{"d":2}],"b":1}');
});

test('disabled clips are skipped, the track below shows through', () => {
    const clips = [clip('c1', 'v1', 'm1', 0, 10), clip('t1', 'v2', 'm2', 2, 4, { disabled: true })];
    const segments = computeRenderSegments(clips, tracks, media, opts);
    assert.deepEqual(segments.map((s) => [s.start, s.end, s.layerCount]), [[0, 5, 1], [5, 10, 1]]);
});
