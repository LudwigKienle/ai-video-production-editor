import test from 'node:test';
import assert from 'node:assert/strict';

import { clipIdsForEnableToggle, enabledClips, isClipEnabled, setClipsEnabled, toggleClipsEnabled } from './clipEnable.ts';

type C = { id: string; mediaId: string; trackId: string; start: number; end: number; disabled?: boolean };
const clips: C[] = [
    { id: 'v', mediaId: 'm1', trackId: 'v1', start: 0, end: 4 },
    { id: 'a', mediaId: 'm1', trackId: 'a1', start: 0, end: 4 },
    { id: 'b', mediaId: 'm2', trackId: 'v2', start: 1, end: 3 },
];

test('missing flag means enabled; enabledClips keeps the array when nothing is disabled', () => {
    assert.equal(isClipEnabled(clips[0]), true);
    assert.equal(isClipEnabled({ disabled: true }), false);
    assert.equal(isClipEnabled(null), false);
    assert.equal(enabledClips(clips), clips);
    assert.deepEqual(enabledClips([...clips, { ...clips[2], id: 'x', disabled: true }]).map((c) => c.id), ['v', 'a', 'b']);
});

test('toggle disables, a second toggle enables again and drops the flag', () => {
    const off = toggleClipsEnabled(clips, ['b']);
    assert.equal(off.enabled, false);
    assert.equal(off.clips.find((c) => c.id === 'b')!.disabled, true);
    assert.equal(off.clips[0], clips[0], 'untouched clips keep their identity');
    const on = toggleClipsEnabled(off.clips, ['b']);
    assert.equal(on.enabled, true);
    assert.ok(!('disabled' in on.clips.find((c) => c.id === 'b')!));
});

test('mixed selection: any enabled clip → all disabled', () => {
    const mixed = setClipsEnabled(clips, ['v'], false);
    const res = toggleClipsEnabled(mixed, ['v', 'b']);
    assert.equal(res.enabled, false);
    assert.deepEqual(res.clips.filter((c) => c.disabled).map((c) => c.id), ['v', 'b']);
});

test('setClipsEnabled returns the same array when nothing changes', () => {
    assert.equal(setClipsEnabled(clips, ['v'], true), clips);
    assert.equal(setClipsEnabled(clips, ['nope'], false), clips);
});

test('linked partners only with linked selection', () => {
    assert.deepEqual(clipIdsForEnableToggle(clips, ['v'], false), ['v']);
    assert.deepEqual(clipIdsForEnableToggle(clips, ['v'], true).sort(), ['a', 'v']);
    assert.deepEqual(clipIdsForEnableToggle(clips, ['missing'], true), []);
});
