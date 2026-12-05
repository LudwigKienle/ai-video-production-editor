/**
 * MCP test over the real renderer → MCP bridge: every setdesign_anim_* tool is published and
 * answers; keys, interpolation, easing, handles, copy/paste, playhead and playback round-trip.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import './setdesignTools.ts';
import './setdesignAnimTools.ts';
import { SETDESIGN_ANIM_TOOLS } from './setdesignAnimTools.ts';
import { createMcpHarness, createTestContext } from '../mcpHarness.ts';
import { setDesignBus } from '../../setdesign/bus.ts';
import { animationPlayer } from '../../setdesign/animationPlayerInstance.ts';
import type { SetDesignState } from '../../types.ts';

test('setdesign_anim tools key, shape and play an animation over the MCP bridge', async () => {
  let stored: SetDesignState | null = null;
  const detachHost = setDesignBus.attachHost({ getScene: () => stored, setScene: (next) => { stored = next; } });
  const { ctx, state } = createTestContext();
  const mcp = await createMcpHarness(ctx);
  try {
    const listed = mcp.list().filter((tool) => tool.name.startsWith('setdesign_anim_'));
    assert.equal(listed.length, SETDESIGN_ANIM_TOOLS.length);
    for (const tool of listed) assert.equal((tool.inputSchema as { type: string }).type, 'object', tool.name);

    await mcp.call('setdesign_add_primitive', { primitive: 'box', name: 'Kiste', location: [0, 0, 0.5] });
    await mcp.call('setdesign_add_camera', { name: 'A', location: [4, -5, 1.6], lookAtPoint: [0, 0, 1], lensMm: 35 });

    // Keys: explicit values and "insert from current values".
    await mcp.call('setdesign_anim_set_keyframe', { object: 'Kiste', path: 'location', axis: 'z', frame: 1, value: 0.5 });
    await mcp.call('setdesign_anim_set_keyframe', { object: 'Kiste', path: 'location', axis: 'z', frame: 49, value: 2.5 });
    const inserted = await mcp.call('setdesign_anim_set_keyframe', { objects: ['A'], frame: 1 });
    assert.equal((inserted.keyed as Array<{ keys: number }>)[0].keys, 7);
    await mcp.call('setdesign_anim_set_keyframe', { object: 'A', path: 'lens', frame: 49, value: 85 });

    // Interpolation and easing.
    await mcp.call('setdesign_anim_set_interpolation', { objects: ['Kiste'], interpolation: 'linear' });
    let read = await mcp.call('setdesign_anim_get', { objects: ['Kiste'], sampleFrames: [25] });
    const z = (read.samples as Array<{ objects: Array<{ location: { z: number } }> }>)[0].objects[0].location.z;
    assert.ok(Math.abs(z - 1.5) < 1e-3, `linear half way: ${z}`);
    await mcp.call('setdesign_anim_set_interpolation', { objects: ['A'], paths: ['lens'], easing: 'ease_in' });
    read = await mcp.call('setdesign_anim_get', { objects: ['A'] });
    const lens = (read.channels as Array<{ path: string; keys: Array<{ easing?: string; handleRight: { type: string } }> }>).find((c) => c.path === 'lens')!;
    assert.equal(lens.keys[0].easing, 'ease_in');
    assert.equal(lens.keys[0].handleRight.type, 'free');

    // Handle, move, copy, delete.
    const channel = 'Kiste';
    const kisteZ = (read = await mcp.call('setdesign_anim_get', { objects: [channel] }), (read.channels as Array<{ channel: string }>)[0].channel);
    await mcp.call('setdesign_anim_set_interpolation', { keys: [{ channel: kisteZ, frame: 1 }], interpolation: 'bezier' });
    const handle = await mcp.call('setdesign_anim_set_handle', { channel: kisteZ, frame: 1, side: 'right', handleFrame: 10, handleValue: 0.5 });
    assert.equal((handle.handleRight as { type: string }).type, 'aligned');
    await mcp.call('setdesign_anim_move_keyframes', { keys: [{ channel: kisteZ, frame: 49 }], deltaFrame: 11 });
    await mcp.call('setdesign_anim_copy_keyframes', { keys: [{ object: 'Kiste', path: 'location', axis: 'z', frame: 60 }], frame: 80 });
    read = await mcp.call('setdesign_anim_get', { objects: [channel] });
    assert.deepEqual((read.channels as Array<{ keys: Array<{ frame: number }> }>)[0].keys.map((k) => k.frame), [1, 60, 80]);
    await mcp.call('setdesign_anim_delete_keyframes', { keys: [{ channel: kisteZ, frame: 80 }] });

    // Settings follow the project fps until set explicitly.
    const settings = await mcp.call('setdesign_anim_settings', { frameEnd: 72, fps: 25 });
    assert.equal(settings.fps, 25);
    assert.equal(settings.frameEnd, 72);

    // Camera move presets and the classic camera path become keys.
    await mcp.call('setdesign_anim_camera_move', { camera: 'A', preset: 'push-in', startFrame: 1, frames: 48 });
    await mcp.call('setdesign_add_camera_keyframe', {});
    await mcp.call('setdesign_add_camera_keyframe', { location: [2, -6, 1.6] });
    const imported = await mcp.call('setdesign_anim_import', { source: 'camera_path', camera: 'A' });
    assert.equal(imported.keyframes, 2);

    // Playhead and playback.
    const at = await mcp.call('setdesign_anim_set_playhead', { frame: 30 });
    assert.equal((at.playhead as { frame: number }).frame, 30);
    const kiste = stored!.assets.find((a) => a.name === 'Kiste')!;
    assert.ok(kiste.position.y > 0.5, 'stored scene shows the pose at the playhead');
    let playback = await mcp.call('setdesign_anim_playback', { action: 'play', loop: false });
    assert.equal(playback.playing, true);
    assert.equal(state.activeWorkspace, 'SET_DESIGN');
    playback = await mcp.call('setdesign_anim_playback', { action: 'pause' });
    assert.equal(playback.playing, false);
    playback = await mcp.call('setdesign_anim_playback', { action: 'step', frames: -5 });
    assert.equal(typeof playback.frame, 'number');
    await mcp.call('setdesign_anim_playback', { action: 'start', autoKey: 'off' });
    assert.equal((await mcp.call('setdesign_anim_get_playhead', {})).autoKey, 'off');
    await mcp.call('setdesign_anim_playback', { action: 'next_key' });

    const cleared = await mcp.call('setdesign_anim_clear', { all: true });
    assert.equal(cleared.channels, 0);
    const failed = await mcp.call('setdesign_anim_import', { source: 'blocking' });
    assert.equal(failed.ok, false);
    assert.match(String(failed.message), /no animated cameras/);
  } finally {
    animationPlayer.dispose();
    mcp.dispose();
    detachHost();
  }
});
