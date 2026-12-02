import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeInpaintReferences } from './photoAiTools.ts';
import { createMcpHarness, createTestContext } from '../mcpHarness.ts';
import { registerLiveCommands } from '../liveCommands.ts';

test('photo_ai tools: markers, confirm rules, page actions', async () => {
  const { ctx } = createTestContext({ activeWorkspace: 'PHOTO' });
  const calls: Array<{ action: string; args: unknown }> = [];
  const dispose = registerLiveCommands({
    'photo_ai.get': () => ({ settings: {}, info: {} }),
    'photo_ai.set': () => ({ settings: {} }),
    'photo_ai.action': (input) => { calls.push({ action: String(input.action), args: input.args }); return { result: { ok: 1 }, info: {} }; },
  });
  const mcp = await createMcpHarness(ctx);
  try {
    const byName = new Map(mcp.list().map((tool) => [tool.name, tool]));
    for (const name of ['photo_ai_get_state', 'photo_ai_set', 'photo_ai_inpaint', 'photo_ai_expand_canvas', 'photo_ai_expand_and_fill', 'photo_ai_set_neural_reference', 'photo_ai_neural_look', 'photo_ai_resize_image', 'photo_ai_export_png']) {
      assert.ok(byName.has(name), `${name} missing`);
    }
    for (const paid of ['photo_ai_inpaint', 'photo_ai_expand_and_fill', 'photo_ai_neural_look']) {
      assert.match(byName.get(paid)!.description, /KOSTET CREDITS/);
      assert.ok((byName.get(paid)!.inputSchema as { properties: Record<string, unknown> }).properties.confirm, `${paid} confirm`);
    }

    const refused = await mcp.call('photo_ai_inpaint', { prompt: 'sky', model: 'flux-2-pro', resolution: '2 MP' });
    assert.equal(refused.ok, false);
    assert.equal(calls.length, 0, 'nothing ran without confirm');
    await mcp.call('photo_ai_inpaint', { prompt: 'sky', model: 'flux-2-pro', resolution: '2 MP', confirm: true });
    assert.deepEqual(calls[0], { action: 'inpaint', args: { prompt: 'sky', model: 'flux-2-pro', resolution: '2 MP' } });

    // Local looks are free, Gemini looks need confirm.
    assert.equal((await mcp.call('photo_ai_neural_look', { preset: 'dehaze' })).ok, true);
    assert.equal((await mcp.call('photo_ai_neural_look', { preset: 'cinematic_pop' })).ok, false);
    assert.equal((await mcp.call('photo_ai_neural_look', { preset: 'cinematic_pop', confirm: true })).ok, true);
    await mcp.call('photo_ai_expand_canvas', { padding: 200 });
    assert.deepEqual(calls.map((call) => call.action), ['inpaint', 'neural_look', 'neural_look', 'expand_canvas']);
  } finally {
    dispose();
    mcp.dispose();
  }
});

test('photo_ai_inpaint: referenceImages are documented, resolved and checked', async () => {
  const sheet = '/Users/x/generiert/charaktere/Rolando Sheet.png';
  const { ctx } = createTestContext({
    activeWorkspace: 'PHOTO',
    mediaItems: [
      { id: 'm1', name: 'Rolando Porträt', type: 'image', url: 'blob:rolando', source: 'generated' },
      { id: 'v1', name: 'Clip', type: 'video', url: 'blob:clip', source: 'upload' },
    ],
  });
  const calls: Array<{ action: string; args: Record<string, unknown> }> = [];
  const dispose = registerLiveCommands({
    'photo_ai.get': () => ({ settings: {}, info: { inpaintModel: 'flux-pro-fill-fal' } }),
    'photo_ai.set': () => ({ settings: {} }),
    'photo_ai.action': (input) => { calls.push({ action: String(input.action), args: input.args as Record<string, unknown> }); return { result: { ok: 1 }, info: {} }; },
  });
  const mcp = await createMcpHarness(ctx);
  try {
    const schema = mcp.list().find((tool) => tool.name === 'photo_ai_inpaint')!.inputSchema as { properties: Record<string, any> };
    const refSchema = schema.properties.referenceImages;
    assert.equal(refSchema.type, 'array');
    assert.deepEqual(Object.keys(refSchema.items.properties).sort(), ['mediaId', 'name', 'path', 'url']);
    assert.match(refSchema.description, /at most 6/);
    assert.match(mcp.list().find((tool) => tool.name === 'photo_ai_inpaint')!.description, /seedream-v55-fal/);

    // Path, url and media bin id are resolved for the page, in order.
    const ok = await mcp.call('photo_ai_inpaint', {
      prompt: 'Rolando sitzt am Fenster', model: 'seedream-v55-fal', confirm: true,
      referenceImages: [{ path: sheet, name: 'Rolando Sheet E' }, { url: 'https://example.com/a.png' }, { mediaId: 'm1' }],
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(calls[0], {
      action: 'inpaint',
      args: {
        prompt: 'Rolando sitzt am Fenster', model: 'seedream-v55-fal',
        referenceImages: [
          { url: 'file:///Users/x/generiert/charaktere/Rolando%20Sheet.png', name: 'Rolando Sheet E' },
          { url: 'https://example.com/a.png', name: undefined },
          { url: 'blob:rolando', name: 'Rolando Porträt' },
        ],
      },
    });

    // A bare path takes its file name as the reference name.
    await mcp.call('photo_ai_inpaint', { model: 'nano-banana-21-fal', confirm: true, referenceImages: [{ path: sheet }] });
    assert.deepEqual((calls[1].args.referenceImages as unknown[])[0], { url: 'file:///Users/x/generiert/charaktere/Rolando%20Sheet.png', name: 'Rolando Sheet' });

    // Without referenceImages the arguments pass through untouched (old behaviour).
    await mcp.call('photo_ai_inpaint', { prompt: 'sky', model: 'seedream-v55-fal', confirm: true });
    assert.deepEqual(calls[2].args, { prompt: 'sky', model: 'seedream-v55-fal' });
    // [] clears the panel's references for any model.
    await mcp.call('photo_ai_inpaint', { prompt: 'sky', model: 'flux-pro-fill-fal', confirm: true, referenceImages: [] });
    assert.deepEqual(calls[3].args.referenceImages, []);

    const refusals: Array<[Record<string, unknown>, RegExp]> = [
      [{ model: 'seedream-v55-fal', referenceImages: [{ path: sheet }] }, /confirm/i], // unpaid call
      [{ model: 'flux-kontext-inpaint-fal', referenceImages: [{ path: sheet }] }, /takes no reference images/],
      [{ referenceImages: [{ path: sheet }] }, /FLUX Pro Fill takes no reference images/], // page's current model
      [{ model: 'seedream-v55-fal', heal: true, referenceImages: [{ path: sheet }] }, /not heal/],
      [{ model: 'seedream-v55-fal', referenceImages: Array.from({ length: 7 }, () => ({ path: sheet })) }, /at most 6/],
      [{ model: 'seedream-v55-fal', referenceImages: [{ path: 'relative/sheet.png' }] }, /absolute/],
      [{ model: 'seedream-v55-fal', referenceImages: [{ path: sheet, url: 'https://example.com/a.png' }] }, /exactly one of/],
      [{ model: 'seedream-v55-fal', referenceImages: [{ url: 'javascript:alert(1)' }] }, /https, data:image/],
      [{ model: 'seedream-v55-fal', referenceImages: [{ mediaId: 'nope' }] }, /not found/],
      [{ model: 'seedream-v55-fal', referenceImages: [{ mediaId: 'v1' }] }, /not an image/],
      [{ model: 'seedream-v55-fal', referenceImages: 'x' }, /must be an array/],
    ];
    for (const [args, message] of refusals) {
      const result = await mcp.call('photo_ai_inpaint', { confirm: !(message.source === 'confirm'), ...args });
      assert.equal(result.ok, false, JSON.stringify(args));
      assert.match(JSON.stringify(result), message, JSON.stringify(args));
    }
    assert.equal(calls.length, 4, 'refused calls never reach the page');
  } finally {
    dispose();
    mcp.dispose();
  }
});

test('normalizeInpaintReferences: missing argument means "use the panel"', () => {
  assert.equal(normalizeInpaintReferences(undefined, { model: 'seedream-v55-fal' }), undefined);
  assert.deepEqual(normalizeInpaintReferences(['/tmp/a.jpg'], { model: 'seedream-v55-fal' }), [{ url: 'file:///tmp/a.jpg', name: 'a' }]);
});
