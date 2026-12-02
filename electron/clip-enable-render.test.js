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
