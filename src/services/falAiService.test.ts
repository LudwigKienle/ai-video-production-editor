import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

test('Meshy 7.5 submits a textured GLB request and reads both fal GLB output fields', async (t) => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null } });
  t.after(() => vite.close());
  const { generate3dWithFalMeshyV75 } = await vite.ssrLoadModule('/src/services/falAiService.ts');
  const { subscribeUsage } = await vite.ssrLoadModule('/src/utils/usageTracker.ts');
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key: string) => key === 'fal_api_key' ? 'test-key' : null },
  });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const endpoint = 'https://queue.fal.run/meshy/v7.5/image-to-3d';
  const resultUrl = 'https://queue.fal.run/meshy/v7.5/requests/test-request';
  const meshUrl = 'https://fal.media/test-model.glb';
  const thumbnailUrl = 'https://fal.media/test-thumbnail.png';
  const usage: Array<{ provider: string; model: string; kind: string; units: number }> = [];
  t.after(subscribeUsage((entry) => usage.push(entry)));

  for (const mesh of [{ model_glb: { url: meshUrl } }, { model_urls: { glb: { url: meshUrl } } }]) {
    const fetchMock = t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
      const url = decodeURIComponent(input.split('?')[1]);
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Key test-key');
      if (url === endpoint) {
        assert.equal(init?.method, 'POST');
        assert.deepEqual(JSON.parse(String(init?.body)), {
          image_url: 'data:image/png;base64,AA==',
          should_texture: true,
          texture_resolution: '2k',
          should_remesh: true,
          target_polycount: 30000,
          target_formats: ['glb'],
        });
        return Response.json({ request_id: 'test-request', status: 'COMPLETED', response_url: resultUrl });
      }
      assert.equal(url, resultUrl);
      return Response.json({ ...mesh, thumbnail: { url: thumbnailUrl } });
    });
    const result = await generate3dWithFalMeshyV75({ base64: 'AA==', mimeType: 'image/png' }, { name: 'Test prop' });
    assert.equal(fetchMock.mock.callCount(), 2);
    assert.equal(result.engine, 'meshy-v7.5');
    assert.equal(result.name, 'Test_prop.glb');
    assert.equal(result.format, 'glb');
    assert.equal(result.meshUrl, meshUrl);
    assert.equal(result.thumbnailUrl, thumbnailUrl);
    fetchMock.mock.restore();
  }
  assert.deepEqual(usage.map(({ provider, model, kind, units }) => [provider, model, kind, units]), [
    ['fal', 'meshy/v7.5/image-to-3d', 'edit', 1],
    ['fal', 'meshy/v7.5/image-to-3d', 'edit', 1],
  ]);
});
