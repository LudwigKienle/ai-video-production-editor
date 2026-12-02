// Disabled clips (Edit page "D") must not reach the FFmpeg render plan.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRenderPlan } = require('./ffmpeg-handler');

test('buildRenderPlan ignores disabled clips (no preflight issue for their media)', () => {
    const project = {
        timelineTracks: [{ id: 'v1', type: 'video', isMuted: false }, { id: 'v2', type: 'video', isMuted: false }],
        mediaItems: [],
        timelineClips: [
            { id: 'off', mediaId: 'missing', trackId: 'v2', start: 0, end: 2, duration: 2, speed: 1, disabled: true },
        ],
    };
    // Only the disabled clip is on the timeline: no "Missing media" error, just an empty plan.
    const plan = buildRenderPlan({ folderPath: '/tmp', project, allowEmptyVisual: true });
    assert.equal(plan.visualEntries.length, 0);
    assert.equal(plan.audioEntries.length, 0);
    project.timelineClips[0].disabled = false;
    assert.throws(() => buildRenderPlan({ folderPath: '/tmp', project, allowEmptyVisual: true }), /Missing media/);
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const { mixdownAudio } = require('./sound/mixdown');
const { encodeWav, decodeWav } = require('../src/workspaces/sound-pro/engine/wav.ts');
const hasFfmpeg = (() => {
    try { const p = require('ffmpeg-static'); return Boolean(p && fs.existsSync(p)); } catch { return false; }
})();

test('mixdownAudio: a disabled audio clip is silent', { skip: !hasFfmpeg && 'ffmpeg-static fehlt' }, async () => {
    const SR = 48000;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avpe-clip-enable-'));
    fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'media', 'tone.wav'), encodeWav([new Float32Array(2 * SR).fill(0.25)], SR, 'float32'));
    const project = (disabled) => ({
        mediaItems: [{ id: 'm', type: 'audio', url: 'media/tone.wav' }],
        timelineTracks: [{ id: 'a1', type: 'audio', isMuted: false }],
        timelineClips: [{ id: 'c', mediaId: 'm', trackId: 'a1', start: 0, end: 2, ...(disabled ? { disabled: true } : {}) }],
    });
    const level = async (disabled) => {
        const result = await mixdownAudio({ folderPath: dir, project: project(disabled), range: { start: 0, end: 2 }, sampleRate: SR, channels: 1 });
        try {
            return Math.abs(decodeWav(new Uint8Array(fs.readFileSync(result.path))).channels[0][SR]);
        } finally {
            fs.rmSync(result.path, { force: true });
        }
    };
    try {
        assert.ok(await level(false) > 0.1, 'enabled clip is audible');
        assert.ok(await level(true) < 1e-4, 'disabled clip is silent');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
