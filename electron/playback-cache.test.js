const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCacheEncodeArgs } = require('./playback-cache');

test('render cache encode args: JPEG pipe in, short-GOP H.264 out', () => {
    const args = buildCacheEncodeArgs({ fps: 24, outputPath: '/tmp/x.mp4', encoder: 'libx264' });
    assert.deepEqual(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2), ['-f', 'image2pipe']);
    assert.ok(args.includes('pipe:0'));
    assert.equal(args[args.indexOf('-g') + 1], '12');
    assert.equal(args[args.length - 1], '/tmp/x.mp4');
    const vt = buildCacheEncodeArgs({ fps: 25, outputPath: '/tmp/y.mp4', encoder: 'h264_videotoolbox' });
    assert.equal(vt[vt.indexOf('-c:v', vt.indexOf('pipe:0')) + 1], 'h264_videotoolbox');
});
