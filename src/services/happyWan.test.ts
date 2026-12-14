import test from 'node:test';
import assert from 'node:assert/strict';
import { getFalVideoCatalogEntry, pickCatalogDuration } from './falVideoCatalog.ts';
import { buildHiggsfieldVideoInput, higgsfieldHostsVideoModel } from './higgsfieldVideoModels.ts';

test('HappyWan is in the fal catalog with fal field names and 2–45 s', () => {
  const entry = getFalVideoCatalogEntry('happy-wan-fal');
  assert.ok(entry);
  assert.equal(entry.paths.text, 'alibaba/happy-wan/text-to-video');
  assert.equal(entry.paths.image, 'alibaba/happy-wan/image-to-video');
  assert.equal(entry.imageField, 'start_image_url');
  assert.equal(entry.audioField?.name, 'audio');
  assert.equal(pickCatalogDuration(entry, 45), 45);
  assert.equal(pickCatalogDuration(entry, 60), 45);
  assert.equal(getFalVideoCatalogEntry('happy-wan-prime-fal')?.paths.image, 'alibaba/happy-wan/prime/image-to-video');
});

test('HappyWan on Higgsfield uses image_url and generate_audio', () => {
  assert.equal(higgsfieldHostsVideoModel('happy-wan-fal'), true);
  assert.equal(higgsfieldHostsVideoModel('happy-wan-prime-fal'), false);
  const { input, duration } = buildHiggsfieldVideoInput('happy-wan-fal', 'a fox in snow', {
    imageUrl: 'https://example.com/a.png', endImageUrl: 'https://example.com/b.png', duration: 30, audio: false, resolution: '720p', aspectRatio: '16:9',
  });
  assert.equal(duration, 30);
  assert.deepEqual(input, {
    prompt: 'a fox in snow', image_url: 'https://example.com/a.png', end_image_url: 'https://example.com/b.png',
    resolution: '720p', duration: 30, generate_audio: false,
  });
  const text = buildHiggsfieldVideoInput('happy-wan-fal', 'a fox', { aspectRatio: '21:9' }).input;
  assert.equal(text.aspect_ratio, '21:9');
  assert.equal(text.generate_audio, true);
  assert.equal('start_image_url' in text, false);
});
