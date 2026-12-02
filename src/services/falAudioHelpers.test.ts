import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SAM_AUDIO_PRESETS,
  audioExtensionFor,
  buildMireloSfxInput,
  buildSamAudioInput,
  findSamAudioPreset,
  isPublicHttpUrl,
  isVideoSource,
  parseMireloSfxOutput,
  parseSamAudioOutput,
  promptSlug,
  resolveSamAudioPrompt,
  samAudioRoleForPrompt,
} from './falAudioHelpers.ts';

test('SAM Audio presets: music, sound effects, dialogue with stem roles', () => {
  assert.deepEqual(SAM_AUDIO_PRESETS.map((p) => [p.id, p.label, p.prompt, p.role]), [
    ['music', 'Music', 'music', 'music'],
    ['sfx', 'Sound effects', 'sound effects', 'effects'],
    ['dialogue', 'Dialogue', 'speech', 'dialog'],
  ]);
  for (const alias of ['Musik', 'SFX', 'effects', 'Sound effects', 'dialog', 'Sprache', ' speech ']) {
    assert.ok(findSamAudioPreset(alias), alias);
  }
  assert.equal(findSamAudioPreset('footsteps'), null);
});

test('resolveSamAudioPrompt maps presets and keeps free text', () => {
  assert.equal(resolveSamAudioPrompt('sfx'), 'sound effects');
  assert.equal(resolveSamAudioPrompt('Dialogue'), 'speech');
  assert.equal(resolveSamAudioPrompt('Musik'), 'music');
  assert.equal(resolveSamAudioPrompt('  footsteps on gravel '), 'footsteps on gravel');
  assert.throws(() => resolveSamAudioPrompt('   '), /Prompt/);
  assert.throws(() => resolveSamAudioPrompt(undefined), /Prompt/);
});

test('samAudioRoleForPrompt routes the isolated sound to a stem bus', () => {
  assert.equal(samAudioRoleForPrompt('music'), 'music');
  assert.equal(samAudioRoleForPrompt('sound effects'), 'effects');
  assert.equal(samAudioRoleForPrompt('speech'), 'dialog');
  assert.equal(samAudioRoleForPrompt('a woman talking'), 'dialog');
  assert.equal(samAudioRoleForPrompt('piano playing'), 'music');
  assert.equal(samAudioRoleForPrompt('rain on a tin roof'), 'ambience');
  assert.equal(samAudioRoleForPrompt('footsteps'), 'effects');
  assert.equal(samAudioRoleForPrompt('a cat purring'), null);
});

test('buildSamAudioInput: required fields, wav default, clamped options', () => {
  assert.deepEqual(buildSamAudioInput('https://x/a.wav', 'dialogue'), { audio_url: 'https://x/a.wav', prompt: 'speech', output_format: 'wav' });
  assert.deepEqual(
    buildSamAudioInput('https://x/a.wav', 'footsteps', { outputFormat: 'mp3', predictSpans: true, rerankingCandidates: 12, acceleration: 'quality', maxChunkDuration: 5, chunkOverlap: 40 }),
    { audio_url: 'https://x/a.wav', prompt: 'footsteps', output_format: 'mp3', predict_spans: true, reranking_candidates: 7, acceleration: 'quality', max_chunk_duration: 10, chunk_overlap: 30 },
  );
  assert.throws(() => buildSamAudioInput('', 'music'), /audio_url/);
});

test('parseSamAudioOutput reads target, residual and duration (also wrapped in data)', () => {
  const raw = {
    target: { url: 'https://fal.media/t.wav', content_type: 'audio/wav' },
    residual: { url: 'https://fal.media/r.wav', content_type: 'audio/wav', file_name: 'r.wav' },
    duration: 26.6,
    sample_rate: 48000,
  };
  const parsed = parseSamAudioOutput(raw);
  assert.equal(parsed.target.url, 'https://fal.media/t.wav');
  assert.equal(parsed.residual?.fileName, 'r.wav');
  assert.equal(parsed.duration, 26.6);
  assert.equal(parsed.sampleRate, 48000);
  assert.equal(parseSamAudioOutput({ data: raw }).target.url, 'https://fal.media/t.wav');
  const noResidual = parseSamAudioOutput({ target: { url: 'https://fal.media/t.mp3' } });
  assert.deepEqual([noResidual.residual, noResidual.duration], [null, null]);
  assert.throws(() => parseSamAudioOutput({ residual: { url: 'x' } }), /keine getrennte Spur/);
});

test('buildMireloSfxInput: defaults, limits, prompt only when set', () => {
  assert.deepEqual(buildMireloSfxInput('https://x/v.mp4'), { video_url: 'https://x/v.mp4', duration: 10, num_samples: 2 });
  assert.deepEqual(
    buildMireloSfxInput('https://x/v.mp4', { textPrompt: ' boots on gravel ', startOffset: 3.25, duration: 14, numSamples: 9, seed: 42.4 }),
    { video_url: 'https://x/v.mp4', text_prompt: 'boots on gravel', start_offset: 3.25, duration: 10, num_samples: 8, seed: 42 },
  );
  assert.deepEqual(buildMireloSfxInput('https://x/v.mp4', { duration: 0.2, numSamples: 1, textPrompt: '  ', seed: 0 }), { video_url: 'https://x/v.mp4', duration: 1, num_samples: 2 });
  assert.throws(() => buildMireloSfxInput(`data:video/mp4;base64,${'A'.repeat(3000)}`), /2083/);
});

test('parseMireloSfxOutput returns every candidate', () => {
  const files = parseMireloSfxOutput({
    model: 'sfx-1.5',
    audio: [
      { url: 'https://fal.media/1.wav', content_type: 'audio/wav', file_name: 'generated_audio_1.wav' },
      { url: 'https://fal.media/2.wav', content_type: 'audio/wav', file_name: 'generated_audio_2.wav' },
      { nope: true },
    ],
  });
  assert.deepEqual(files.map((f) => f.url), ['https://fal.media/1.wav', 'https://fal.media/2.wav']);
  assert.deepEqual(parseMireloSfxOutput({ data: { audio: [{ url: 'https://fal.media/x.wav' }] } }).length, 1);
  assert.deepEqual(parseMireloSfxOutput(null), []);
});

test('isVideoSource / isPublicHttpUrl / audioExtensionFor / promptSlug', () => {
  assert.equal(isVideoSource('video/mp4'), true);
  assert.equal(isVideoSource('audio/webm', 'clip.webm'), false);
  assert.equal(isVideoSource(null, 'file:///p/shot_01.MOV?x=1'), true);
  assert.equal(isVideoSource(null, 'file:///p/take.wav'), false);
  assert.equal(isVideoSource(null, 'blob:abc'), false);
  assert.equal(isVideoSource(null, 'data:video/mp4;base64,AAAA'), true);

  assert.equal(isPublicHttpUrl('https://v3b.fal.media/files/a.wav'), true);
  for (const url of ['http://localhost:5173/a.wav', 'http://127.0.0.1/a.wav', 'file:///a.wav', 'blob:https://x/1', 'data:audio/wav;base64,AA', 'http://192.168.1.2/a.wav', 'not a url']) {
    assert.equal(isPublicHttpUrl(url), false, url);
  }

  assert.equal(audioExtensionFor({ fileName: 'x.MP3' }), 'mp3');
  assert.equal(audioExtensionFor({ url: 'https://fal.media/abc.flac?sig=1' }), 'flac');
  assert.equal(audioExtensionFor({ url: 'https://fal.media/abc', contentType: 'audio/mpeg' }), 'mp3');
  assert.equal(audioExtensionFor({ url: 'https://fal.media/abc' }), 'wav');

  assert.equal(promptSlug('Sound effects!'), 'sound_effects');
  assert.equal(promptSlug('Schritte auf Kies – nah'), 'schritte_auf_kies_nah');
  assert.equal(promptSlug('***'), 'sound');
});
