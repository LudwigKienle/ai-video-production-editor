// The export must keep the alpha of overlay titles: it prefers the imported alpha master
// over the project's playback copy and decodes VP9 alpha with libvpx.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ffmpegStatic = require('ffmpeg-static');
const { resolveExportSourcePath, needsLibvpxAlphaDecode, inspectVideoStream, renderTimeline } = require('./ffmpeg-handler');

const hasFfmpeg = Boolean(ffmpegStatic) && fs.existsSync(ffmpegStatic);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'avpe-alpha-'));
const touch = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x'); return file; };

test('export prefers the alpha master next to a playback copy', () => {
    const dir = tmp();
    touch(path.join(dir, 'media/videos/title_playback.mp4'));
    const master = touch(path.join(dir, 'media/videos/title_collect.mov'));
    const item = { type: 'video', path: 'media/videos/title_playback.mp4', sourceUrl: `file://${master}` };
    assert.equal(resolveExportSourcePath(dir, item), master);
});

test('export keeps the project copy when there is no different master', () => {
    const dir = tmp();
    const copy = touch(path.join(dir, 'media/videos/shot.mp4'));
    const sameKind = touch(path.join(dir, 'downloads/shot_original.mp4'));
    assert.equal(resolveExportSourcePath(dir, { type: 'video', path: 'media/videos/shot.mp4', sourceUrl: `file://${sameKind}` }), copy);
    assert.equal(resolveExportSourcePath(dir, { type: 'video', path: 'media/videos/shot.mp4', sourceUrl: 'file:///missing/title.mov' }), copy);
    assert.equal(resolveExportSourcePath(dir, { type: 'video', path: 'media/videos/shot.mp4', sourceUrl: 'https://example.com/a.mov' }), copy);
    const image = touch(path.join(dir, 'media/images/still.jpg'));
    const imageMaster = touch(path.join(dir, 'masters/still.png'));
    assert.equal(resolveExportSourcePath(dir, { type: 'image', path: 'media/images/still.jpg', sourceUrl: `file://${imageMaster}` }), image);
});

test('only VP9 with alpha_mode needs the libvpx decoder', () => {
    assert.equal(needsLibvpxAlphaDecode({ codec: 'vp9', alphaMode: true }), true);
    assert.equal(needsLibvpxAlphaDecode({ codec: 'vp9', alphaMode: false }), false);
    assert.equal(needsLibvpxAlphaDecode({ codec: 'prores', alphaMode: false }), false);
    assert.equal(needsLibvpxAlphaDecode(null), false);
});

test('a VP9-alpha overlay stays transparent in the export', { skip: !hasFfmpeg, timeout: 120000 }, async () => {
    const dir = tmp();
    const base = path.join(dir, 'base.mp4');
    const title = path.join(dir, 'title.webm');
    execFileSync(ffmpegStatic, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:s=320x180:r=24:d=1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', base], { stdio: 'pipe' });
    // Fully transparent frame with a small opaque white box in the corner.
    execFileSync(ffmpegStatic, ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=black@0.0:s=320x180:r=24:d=1,format=yuva420p,drawbox=x=0:y=0:w=40:h=40:color=white@1.0:t=fill:replace=1',
        '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', title], { stdio: 'pipe' });
    const info = await inspectVideoStream(title);
    assert.equal(needsLibvpxAlphaDecode(info), true);
    const project = {
        timelineTracks: [{ id: 'v1', type: 'video', name: 'V1' }, { id: 'v2', type: 'video', name: 'V2' }],
        mediaItems: [
            { id: 'm1', type: 'video', name: 'base.mp4', url: '', path: 'base.mp4' },
            { id: 'm2', type: 'video', name: 'title.webm', url: '', path: 'title.webm' },
        ],
        timelineClips: [
            { id: 'c1', mediaId: 'm1', trackId: 'v1', start: 0, end: 1, duration: 1, speed: 1, sourceIn: 0, sourceOut: 1, effect: null },
            { id: 'c2', mediaId: 'm2', trackId: 'v2', start: 0, end: 1, duration: 1, speed: 1, sourceIn: 0, sourceOut: 1, effect: null },
        ],
    };
    const out = await renderTimeline(dir, project, {
        width: 320, height: 180, fps: 24, bitrateKbps: 1500, gpuAcceleration: 'off', videoCodec: 'h264', container: 'mp4', bitDepth: 8, colorProfile: 'rec709',
        filename: 'alpha.mp4', delivery: { outputKind: 'still', range: { start: 0.5 }, imageFormat: 'png' },
    });
    const px = (x, y) => [...execFileSync(ffmpegStatic, ['-hide_banner', '-v', 'error', '-i', out, '-vf', `crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])];
    const centre = px(200, 120);
    assert.ok(centre[2] > 150 && centre[0] < 90, `background must show through, got ${centre}`);
    const box = px(10, 10);
    assert.ok(box[0] > 200 && box[1] > 200, `opaque part of the title must stay, got ${box}`);
});
