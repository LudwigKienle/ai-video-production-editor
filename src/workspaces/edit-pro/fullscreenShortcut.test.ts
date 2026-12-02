import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_FULLSCREEN_KEY,
    FULLSCREEN_KEY_STORAGE,
    isFullscreenKeyEvent,
    loadFullscreenKey,
    normalizeFullscreenKey,
} from './fullscreenShortcut.ts';

test('P toggles fullscreen by default, F11 always does', () => {
    assert.equal(DEFAULT_FULLSCREEN_KEY, 'p');
    assert.equal(isFullscreenKeyEvent({ key: 'p' }, 'p'), true);
    assert.equal(isFullscreenKeyEvent({ key: 'P' }, 'p'), true);
    assert.equal(isFullscreenKeyEvent({ key: 'F11' }, 'p'), true);
    assert.equal(isFullscreenKeyEvent({ key: 'p', metaKey: true }, 'p'), false);
    assert.equal(isFullscreenKeyEvent({ key: 'P', shiftKey: true }, 'p'), false);
    assert.equal(isFullscreenKeyEvent({ key: 'v' }, 'p'), false);
});

test('custom key is normalised and loaded from storage', () => {
    assert.equal(normalizeFullscreenKey(' G '), 'g');
    assert.equal(normalizeFullscreenKey('f9'), 'F9');
    assert.equal(normalizeFullscreenKey(''), null);
    assert.equal(normalizeFullscreenKey('?'), null);
    assert.equal(normalizeFullscreenKey('Enter'), null);
    const store = new Map<string, string>([[FULLSCREEN_KEY_STORAGE, 'g']]);
    assert.equal(loadFullscreenKey({ getItem: (k: string) => store.get(k) ?? null }), 'g');
    assert.equal(loadFullscreenKey({ getItem: () => null }), 'p');
    assert.equal(isFullscreenKeyEvent({ key: 'g' }, 'g'), true);
    assert.equal(isFullscreenKeyEvent({ key: 'F9' }, 'F9'), true);
});
