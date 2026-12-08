import test from 'node:test';
import assert from 'node:assert/strict';

import {
    adjacentEditPoint,
    canCreateTrackInDirection,
    clipsFrom,
    clipsInMarquee,
    editPoints,
    extractRange,
    liftRange,
    linkedPartners,
    moveClipGroup,
    placeClipGroup,
    rippleDeleteClips,
    neighbourTrackId,
    newTrackDropDirection,
    rangeEditTracks,
    splitClipAt,
    stepAllTrackHeights,
    trackIndexAtY,
    trackRowLayout,
    TRACK_HEIGHT_MAX,
} from './editOps.ts';

const clip = (id: string, trackId: string, start: number, end: number, extra: Record<string, unknown> = {}) => ({
    id, trackId, start, end, sourceIn: 0, sourceOut: end - start, speed: 1, duration: end - start, mediaId: `media-${id}`, ...extra,
});

let n = 0;
const makeId = () => `new-${++n}`;

test('splitClipAt keeps source continuity and speed', () => {
    const c = clip('a', 'v1', 2, 6, { sourceIn: 1, sourceOut: 9, speed: 2, keyframes: [{ id: 'k1', time: 1 }, { id: 'k2', time: 6 }] });
    const parts = splitClipAt(c, 4, 'b');
    assert.ok(parts);
    const [left, right] = parts!;
    assert.equal(left.end, 4);
    assert.equal(left.sourceOut, 5);
    assert.equal(right.start, 4);
    assert.equal(right.sourceIn, 5);
    assert.equal(right.sourceOut, 9);
    assert.equal(right.id, 'b');
    assert.deepEqual(left.keyframes?.map((k) => k.id), ['k1']);
    assert.deepEqual(right.keyframes?.map((k) => k.time), [2]);
    assert.equal(splitClipAt(c, 2, 'x'), null);
});

test('rangeEditTracks prefers targeted unlocked tracks', () => {
    const tracks = [
        { id: 'v1', type: 'video' as const, isLocked: false, isTargeted: true },
        { id: 'v2', type: 'video' as const, isLocked: false },
        { id: 'a1', type: 'audio' as const, isLocked: true, isTargeted: true },
    ];
    assert.deepEqual(rangeEditTracks(tracks), ['v1']);
    assert.deepEqual(rangeEditTracks(tracks.map((t) => ({ ...t, isTargeted: false }))), ['v1', 'v2']);
});

test('liftRange splits a spanning clip and leaves a gap', () => {
    const clips = [clip('a', 'v1', 0, 10), clip('b', 'v2', 0, 10)];
    const result = liftRange(clips, ['v1'], 2, 5, { makeId });
    assert.equal(result.changed, true);
    const v1 = result.clips.filter((c) => c.trackId === 'v1').sort((x, y) => x.start - y.start);
    assert.deepEqual(v1.map((c) => [c.start, c.end, c.sourceIn, c.sourceOut]), [[0, 2, 0, 2], [5, 10, 5, 10]]);
    assert.equal(v1[0].id, 'a');
    assert.equal(result.addedIds.length, 1);
    assert.equal(result.clips.find((c) => c.id === 'b')?.end, 10);
});

test('liftRange removes clips fully inside and trims edges', () => {
    const clips = [clip('a', 'v1', 0, 3), clip('b', 'v1', 3, 4), clip('c', 'v1', 4, 8)];
    const result = liftRange(clips, ['v1'], 2, 6, { makeId });
    assert.deepEqual(result.removedIds, ['b']);
    assert.deepEqual(result.clips.map((c) => [c.id, c.start, c.end, c.sourceIn]), [['a', 0, 2, 0], ['c', 6, 8, 2]]);
});

test('extractRange closes the gap on the affected tracks only', () => {
    const clips = [clip('a', 'v1', 0, 4), clip('b', 'v1', 6, 9), clip('c', 'a1', 6, 9)];
    const result = extractRange(clips, ['v1'], 4, 6, { makeId });
    assert.deepEqual(result.clips.map((c) => [c.id, c.start, c.end]), [['a', 0, 4], ['b', 4, 7], ['c', 6, 9]]);
    assert.equal(result.changed, true);
});

test('empty range is a no-op', () => {
    const clips = [clip('a', 'v1', 0, 4)];
    assert.equal(liftRange(clips, ['v1'], 2, 2, { makeId }).clips, clips);
    assert.equal(extractRange(clips, ['v1'], 5, 7, { makeId }).changed, false);
});

test('edit points and navigation', () => {
    const points = editPoints([clip('a', 'v1', 1, 3), clip('b', 'a1', 3, 5)]);
    assert.deepEqual(points, [0, 1, 3, 5]);
    assert.deepEqual(editPoints([clip('a', 'v1', 1, 3), clip('b', 'a1', 3, 5)], ['a1']), [0, 3, 5]);
    assert.equal(adjacentEditPoint(points, 3, 1), 5);
    assert.equal(adjacentEditPoint(points, 3, -1), 1);
    assert.equal(adjacentEditPoint(points, 5, 1), null);
});

test('per-track heights layout and hit testing', () => {
    const layout = trackRowLayout(['v1', 'a1', 'a2'], { a1: 100 }, 64, 6);
    assert.deepEqual(layout.tops, [0, 70, 176]);
    assert.equal(layout.total, 246);
    assert.equal(trackIndexAtY(layout, 69), 0);
    assert.equal(trackIndexAtY(layout, 70), 1);
    assert.equal(trackIndexAtY(layout, 500), -1);
    const grown = stepAllTrackHeights({ v1: TRACK_HEIGHT_MAX }, ['v1', 'a1'], 64, 1);
    assert.equal(grown.v1, TRACK_HEIGHT_MAX);
    assert.equal(grown.a1, 80);
});

test('linked partners: same media, same span, other track', () => {
    const v = { ...clip('v', 'v1', 1, 4), mediaId: 'm' };
    const a = { ...clip('a', 'a1', 1, 4), mediaId: 'm' };
    const other = { ...clip('o', 'a2', 2, 4), mediaId: 'm' };
    assert.deepEqual(linkedPartners([v, a, other], v).map((c) => c.id), ['a']);
});

test('rippleDeleteClip closes the gap on the same track only', async () => {
    const { rippleDeleteClip } = await import('./editOps.ts');
    const clips = [clip('a', 'v1', 0, 2), clip('b', 'v1', 2, 5), clip('c', 'v1', 5, 6), clip('d', 'a1', 5, 6)];
    const next = rippleDeleteClip(clips, 'b');
    assert.deepEqual(next.map((c) => [c.id, c.start, c.end]), [['a', 0, 2], ['c', 2, 3], ['d', 5, 6]]);
    assert.equal(rippleDeleteClip(clips, 'zz'), clips);
});

test('neighbourTrackId: one row up/down within the same track type, skipping locked tracks', () => {
    // Pro display order: V3, V2, V1, A1, A2
    const display = [
        { id: 'v3', type: 'video' as const },
        { id: 'v2', type: 'video' as const, isLocked: true },
        { id: 'v1', type: 'video' as const },
        { id: 'a1', type: 'audio' as const },
        { id: 'a2', type: 'audio' as const },
    ];
    assert.equal(neighbourTrackId(display, 'v1', -1), 'v3'); // V2 locked → V3
    assert.equal(neighbourTrackId(display, 'v3', -1), null); // top: needs a new track
    assert.equal(neighbourTrackId(display, 'v1', 1), null); // never into audio
    assert.equal(neighbourTrackId(display, 'a1', -1), null);
    assert.equal(neighbourTrackId(display, 'a1', 1), 'a2');
    assert.equal(neighbourTrackId(display, 'missing', 1), null);
});

test('new tracks only where appending shows them (pro: above V, below A)', () => {
    assert.equal(canCreateTrackInDirection(true, 'video', -1), true);
    assert.equal(canCreateTrackInDirection(true, 'video', 1), false);
    assert.equal(canCreateTrackInDirection(true, 'audio', 1), true);
    assert.equal(canCreateTrackInDirection(false, 'video', -1), false);
    assert.equal(canCreateTrackInDirection(false, 'video', 1), true);
    const layout = trackRowLayout(['v1', 'a1'], {}, 40, 4);
    assert.equal(newTrackDropDirection(layout, -10), -1);
    assert.equal(newTrackDropDirection(layout, 20), 0);
    assert.equal(newTrackDropDirection(layout, layout.total + 5), 1);
});

test('multi-select: marquee, select forward, group move, group ripple delete, group paste', () => {
    const clips = [clip('a', 'v2', 0, 2), clip('b', 'v1', 1, 3), clip('c', 'v1', 4, 6), clip('d', 'a1', 0, 6)];
    const layout = trackRowLayout(['v2', 'v1', 'a1'], {}, 40, 4); // rows 0–44, 44–88, 88–132
    assert.deepEqual(clipsInMarquee(clips, ['v2', 'v1', 'a1'], layout, 3.5, 0.5, 10, 60), ['a', 'b']);
    assert.deepEqual(clipsInMarquee(clips, ['v2', 'v1', 'a1'], layout, 4.5, 5, 50, 100), ['c', 'd']);
    assert.deepEqual(clipsFrom(clips, 1), ['b', 'c']);
    assert.deepEqual(clipsFrom(clips, 1, 'v1'), ['b', 'c']);
    assert.deepEqual(clipsFrom(clips, 0, 'v2'), ['a']);

    const display = [{ id: 'v3', type: 'video' as const }, { id: 'v2', type: 'video' as const }, { id: 'v1', type: 'video' as const }, { id: 'a1', type: 'audio' as const }];
    const up = moveClipGroup(clips, ['a', 'b'], 1, -1, display);
    assert.equal(up.rowDelta, -1);
    assert.deepEqual(up.clips.filter((c) => c.id === 'a' || c.id === 'b').map((c) => [c.trackId, c.start]), [['v3', 1], ['v2', 2]]);
    const blocked = moveClipGroup(clips, ['b', 'd'], -5, -1, display); // d would leave audio
    assert.equal(blocked.rowDelta, 0);
    assert.equal(blocked.deltaTime, 0, 'group never starts before 0');

    const rippled = rippleDeleteClips(clips, ['b', 'a']);
    assert.deepEqual(rippled.map((c) => [c.id, c.start]), [['c', 2], ['d', 0]]);

    let n = 0;
    const pasted = placeClipGroup([clips[1], clips[2]], 10, () => `p${(n += 1)}`);
    assert.deepEqual(pasted.map((c) => [c.id, c.trackId, c.start, c.end]), [['p1', 'v1', 10, 12], ['p2', 'v1', 13, 15]]);
});
