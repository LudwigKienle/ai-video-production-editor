import test from 'node:test';
import assert from 'node:assert/strict';
import { FrameMeter } from './frameMeter.ts';

test('counts skipped sequence frames and late frames, ignores seeks', () => {
    const meter = new FrameMeter(24);
    meter.setPlaying(true);
    let now = 0;
    const step = (playhead: number, late = false) => { now += 1000 / 24; meter.record({ now, playhead, drawMs: 5, late }); };
    step(0); step(1 / 24); step(3 / 24); // frame 2 skipped
    step(4 / 24, true); // shown without a decoded picture
    step(10); // seek: not counted
    const snap = meter.snapshot();
    assert.equal(snap.shownFrames, 5);
    assert.equal(snap.droppedFrames, 2);
    assert.equal(snap.avgDrawMs, 5);
});

test('display fps and realtime factor', () => {
    const meter = new FrameMeter(25);
    meter.setPlaying(true);
    for (let i = 0; i <= 25; i += 1) meter.record({ now: i * 40, playhead: i / 25, drawMs: 2 });
    const snap = meter.snapshot();
    assert.equal(snap.displayFps, 25);
    assert.equal(snap.realtimeFactor, 1);
    assert.equal(snap.droppedFrames, 0);
    meter.setPlaying(false);
    assert.equal(meter.snapshot().source, 'idle');
});
