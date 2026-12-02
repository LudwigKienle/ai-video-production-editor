import test from 'node:test';
import assert from 'node:assert/strict';

import './imageGenTools.ts';
import { createMcpHarness, createTestContext } from '../mcpHarness.ts';
import { registerLiveCommands } from '../liveCommands.ts';

test('image_gen: references can come from the media bin and switch to the edit variant', async () => {
  const { ctx } = createTestContext();
  const mcp = await createMcpHarness(ctx);
  const calls: Array<{ action: string; args: Record<string, unknown> }> = [];
  const dispose = registerLiveCommands({
    'image_gen.get': () => ({ settings: {}, info: { status: null } }),
    'image_gen.set': () => ({ changed: [], settings: {} }),
    'image_gen.action': (args) => {
      calls.push({ action: String(args.action), args: (args.args ?? {}) as Record<string, unknown> });
      return { result: { id: 'ctx-1', modelId: 'seedream-v55-fal-edit' }, settings: {}, info: { status: null } };
    },
  });
  try {
    const byName = new Map(mcp.list().map((tool) => [tool.name, tool]));
    const addReference = byName.get('image_gen_add_reference')!;
    assert.ok(addReference, 'image_gen_add_reference missing');
    assert.ok('mediaId' in ((addReference.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}), 'mediaId parameter missing');
    assert.match(addReference.description, /edit variant/);
    assert.ok(byName.has('image_gen_switch_to_edit_variant'), 'image_gen_switch_to_edit_variant missing');
    assert.doesNotMatch(byName.get('image_gen_switch_to_edit_variant')!.description, /KOSTET/);

    await mcp.call('image_gen_add_reference', { mediaId: 'media-42' });
    await mcp.call('image_gen_switch_to_edit_variant', {});
    assert.deepEqual(calls.map((call) => call.action), ['add_reference', 'switch_to_edit_variant']);
    assert.equal(calls[0].args.mediaId, 'media-42');
  } finally {
    dispose();
    mcp.dispose();
  }
});
