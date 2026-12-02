/**
 * Dropped-frame meter for the program monitor (Premiere "Dropped Frame Indicator").
 *
 * A sequence frame counts as dropped when playback skipped it (the monitor drew frame n and
 * then frame n+2 or later) or when it was shown without a decoded picture for an active
 * layer. Jumps of more than a second (seeks while playing) are not counted.
 */
export type FrameMeterSnapshot = {
    playing: boolean;
    sequenceFps: number;
    /** Sequence frames actually shown per second (last ~1 s). */
    displayFps: number;
    /** displayFps / sequenceFps: 1 = real time. */
    realtimeFactor: number;
    shownFrames: number;
    droppedFrames: number;
    droppedPercent: number;
    avgDrawMs: number;
    maxDrawMs: number;
    /** How the frame was produced last: composited live or played from the render cache. */
    source: 'live' | 'cache' | 'idle';
    renderScale: number;
};

export class FrameMeter {
    sequenceFps: number;
    private lastFrame: number | null = null;
    private shown = 0;
    private dropped = 0;
    private drawTotal = 0;
    private drawCount = 0;
    private drawMax = 0;
    private window: number[] = [];
    private playing = false;
    private source: FrameMeterSnapshot['source'] = 'idle';
    private renderScale = 1;

    constructor(sequenceFps = 24) {
        this.sequenceFps = Math.max(1, sequenceFps);
    }

    reset() {
        this.lastFrame = null;
        this.shown = 0;
        this.dropped = 0;
        this.drawTotal = 0;
        this.drawCount = 0;
        this.drawMax = 0;
        this.window = [];
    }

    setPlaying(playing: boolean) {
        if (playing && !this.playing) this.reset();
        this.playing = playing;
        if (!playing) {
            this.lastFrame = null;
            this.window = [];
            this.source = 'idle';
        }
    }

    record(sample: { now: number; playhead: number; drawMs: number; late?: boolean; source?: 'live' | 'cache'; renderScale?: number }) {
        if (!this.playing) return;
        this.source = sample.source ?? 'live';
        if (sample.renderScale) this.renderScale = sample.renderScale;
        this.drawTotal += sample.drawMs;
        this.drawCount += 1;
        this.drawMax = Math.max(this.drawMax, sample.drawMs);
        const frame = Math.floor(sample.playhead * this.sequenceFps + 1e-6);
        if (this.lastFrame !== null && frame === this.lastFrame) return;
        if (this.lastFrame !== null) {
            const gap = frame - this.lastFrame;
            if (gap > 1 && gap <= this.sequenceFps) this.dropped += gap - 1;
        }
        this.lastFrame = frame;
        this.shown += 1;
        if (sample.late) this.dropped += 1;
        this.window.push(sample.now);
        while (this.window.length > 0 && sample.now - this.window[0] > 1000) this.window.shift();
    }

    snapshot(): FrameMeterSnapshot {
        const span = this.window.length > 1 ? (this.window[this.window.length - 1] - this.window[0]) / 1000 : 0;
        const displayFps = span > 0.25 ? (this.window.length - 1) / span : 0;
        const total = this.shown + this.dropped;
        return {
            playing: this.playing,
            sequenceFps: this.sequenceFps,
            displayFps: Math.round(displayFps * 10) / 10,
            realtimeFactor: Math.round((displayFps / this.sequenceFps) * 100) / 100,
            shownFrames: this.shown,
            droppedFrames: this.dropped,
            droppedPercent: total > 0 ? Math.round((this.dropped / total) * 1000) / 10 : 0,
            avgDrawMs: this.drawCount > 0 ? Math.round((this.drawTotal / this.drawCount) * 100) / 100 : 0,
            maxDrawMs: Math.round(this.drawMax * 100) / 100,
            source: this.source,
            renderScale: this.renderScale,
        };
    }
}
