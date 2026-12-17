import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildImagineArtFrameInput,
  buildImagineArtImageInput,
  imagineArtOutputUrl,
  isImagineArtTerminal,
  normalizeImagineArtAspectRatio,
} from './imagineArtModels.ts';

test('ImagineArt image input keeps supported ratios and maps cinema ratios', () => {
  assert.deepEqual(buildImagineArtImageInput('a fox in snow', '9:16'), { prompt: 'a fox in snow', aspect_ratio: '9:16' });
  assert.equal(normalizeImagineArtAspectRatio('235:100'), '21:9');
  assert.equal(normalizeImagineArtAspectRatio('2:1'), '21:9');
  assert.equal(normalizeImagineArtAspectRatio(undefined), '16:9');
  assert.equal(normalizeImagineArtAspectRatio('bogus'), '16:9');
});

test('ImagineArt Frame input requires image and audio URLs', () => {
  assert.deepEqual(
    buildImagineArtFrameInput({ imageUrl: 'https://example.com/a.png', audioUrl: 'https://example.com/a.mp3', prompt: '  hello  ' }),
    { image_url: 'https://example.com/a.png', audio_url: 'https://example.com/a.mp3', resolution: '720p', prompt: 'hello' },
  );
  assert.throws(() => buildImagineArtFrameInput({ imageUrl: '', audioUrl: 'https://example.com/a.mp3' }), /image URL/);
  assert.throws(() => buildImagineArtFrameInput({ imageUrl: 'https://example.com/a.png', audioUrl: '' }), /audio URL/);
});

test('ImagineArt output parsing reads images and videos', () => {
  assert.equal(imagineArtOutputUrl({ status: 'completed', images: [{ url: 'https://cdn.example/a.png' }] }, 'image'), 'https://cdn.example/a.png');
  assert.equal(imagineArtOutputUrl({ status: 'completed', videos: ['https://cdn.example/a.mp4'] }, 'video'), 'https://cdn.example/a.mp4');
  assert.equal(imagineArtOutputUrl({ status: 'processing' }, 'image'), undefined);
  assert.equal(isImagineArtTerminal('completed'), true);
  assert.equal(isImagineArtTerminal('failed'), true);
  assert.equal(isImagineArtTerminal('processing'), false);
});
