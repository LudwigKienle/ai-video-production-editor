import test from 'node:test';
import assert from 'node:assert/strict';
import { isHeavySource, normalizePlaybackSettings, resolvePlaybackUrl } from './playbackStore.ts';
import type { MediaItem } from '../types.ts';

const prores = { id: 'p', type: 'video', name: 'MAGI.mov', source: 'upload', url: 'file:///cache/magi-proxy.mp4', sourceUrl: 'file:///media/MAGI.mov' } as MediaItem;
const h264 = { id: 'h', type: 'video', name: 'clay.mp4', source: 'upload', url: 'file:///media/clay.mp4' } as MediaItem;

test('proxies on: generated proxy, else the import proxy', () => {
    assert.deepEqual(resolvePlaybackUrl(prores, { useProxies: true }, {}), { url: prores.url, kind: 'proxy' });
    const generated = { '/media/clay.mp4': { proxyUrl: 'file:///cache/clay-proxy.mp4', updatedAt: 1 } };
    assert.deepEqual(resolvePlaybackUrl(h264, { useProxies: true }, generated), { url: 'file:///cache/clay-proxy.mp4', kind: 'proxy' });
});

test('proxies off: Optimized Media, original when browser-decodable, never an undecodable ProRes', () => {
    assert.deepEqual(resolvePlaybackUrl(prores, { useProxies: false }, {}), { url: prores.url, kind: 'proxy' });
    const generated = { '/media/MAGI.mov': { optimizedUrl: 'file:///cache/magi-opt.mp4', updatedAt: 1 } };
    assert.deepEqual(resolvePlaybackUrl(prores, { useProxies: false }, generated), { url: 'file:///cache/magi-opt.mp4', kind: 'optimized' });
    assert.deepEqual(resolvePlaybackUrl(h264, { useProxies: false }, {}), { url: h264.url, kind: 'original' });
    const bigMp4 = { ...h264, url: 'file:///cache/big-proxy.mp4', sourceUrl: 'file:///media/big.mp4' } as MediaItem;
    assert.deepEqual(resolvePlaybackUrl(bigMp4, { useProxies: false }, {}), { url: 'file:///media/big.mp4', kind: 'original' });
});

test('heavy sources and settings normalisation', () => {
    assert.equal(isHeavySource(prores), true);
    assert.equal(isHeavySource(h264), false);
    const settings = normalizePlaybackSettings({ pauseResolution: 'eighth', backgroundRenderDelaySec: 0, useProxies: 'yes' });
    assert.equal(settings.pauseResolution, 'eighth');
    assert.equal(settings.backgroundRenderDelaySec, 1);
    assert.equal(settings.useProxies, true);
});
