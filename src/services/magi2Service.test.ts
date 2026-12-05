/**
 * MAGI-2 adapter with a mocked fetch: request bodies for both hosts, uploads, polling,
 * host choice, cost, and that a failed submit is never resent.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;

const {
  buildSandAiBody, buildWaveSpeedRequest, describeMagi2Cost, estimateMagi2CostUsd, magi2Mode, resolveMagi2Host, runMagi2,
  SANDAI_API_KEY_STORAGE_KEY, WAVESPEED_API_KEY_STORAGE_KEY,
} = await import('./magi2Service.ts');

type Call = { url: string; init?: RequestInit };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const mockFetch = (handler: (call: Call, index: number) => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  return { f, calls };
};
const png = { base64: Buffer.from('fake-png').toString('base64'), mimeType: 'image/png' };
const clay = { base64: Buffer.from('fake-mp4').toString('base64'), mimeType: 'video/mp4' };

test('cost and duration: $0.08 per second, 4–30 s', () => {
  assert.equal(estimateMagi2CostUsd(5), 0.4);
  assert.equal(estimateMagi2CostUsd(60), 2.4);
  assert.equal(estimateMagi2CostUsd(1), 0.32);
  assert.equal(describeMagi2Cost(10), '10 s × $0.08 = $0.80');
});

test('host choice follows the preference and the keys', () => {
  assert.equal(resolveMagi2Host('auto', { sandai: 'a', wavespeed: 'b' }), 'sandai');
  assert.equal(resolveMagi2Host('auto', { sandai: '', wavespeed: 'b' }), 'wavespeed');
  assert.equal(resolveMagi2Host('wavespeed', { sandai: 'a', wavespeed: 'b' }), 'wavespeed');
  assert.throws(() => resolveMagi2Host('sandai', { sandai: '', wavespeed: 'b' }), /Sand AI/);
  assert.throws(() => resolveMagi2Host('auto', { sandai: '', wavespeed: '' }), /API key/);
});

test('Sand AI bodies: start frame (+ end frame) or references, never both, no watermark', () => {
  const i2v = buildSandAiBody('p', { image: png, endImage: png, duration: 8, aspectRatio: '9:16' }, { image: 'asset://a', endImage: 'asset://b' });
  assert.deepEqual(i2v.content.map((c) => c.role || c.type), ['text', 'first_frame', 'last_frame']);
  assert.equal(i2v.duration, 8);
  assert.equal(i2v.ratio, '9:16');
  assert.equal('watermark' in i2v, false);
  const ref = buildSandAiBody('p', { image: png, referenceVideo: clay }, { image: 'asset://a', referenceVideo: 'asset://v' });
  assert.deepEqual(ref.content.map((c) => c.role || c.type), ['text', 'reference_image', 'reference_video']);
  assert.equal(magi2Mode({ image: png, referenceVideo: clay }), 'reference');
  assert.equal(magi2Mode({ image: png }), 'image');
  assert.equal(magi2Mode({}), 'text');
});

test('WaveSpeed requests: image-to-video and reference-to-video', () => {
  const i2v = buildWaveSpeedRequest('p', { image: png, aspectRatio: '21:9', duration: 2 }, { image: 'https://w/a.png' });
  assert.equal(i2v.path, 'sand-ai/magi-2/image-to-video');
  assert.equal(i2v.body.duration, 4);
  assert.equal('aspect_ratio' in i2v.body, false, '21:9 is not offered for image-to-video');
  const ref = buildWaveSpeedRequest('p', { referenceVideo: clay, aspectRatio: '21:9' }, { referenceVideo: 'https://w/v.mp4' });
  assert.equal(ref.path, 'sand-ai/magi-2/reference-to-video');
  assert.deepEqual(ref.body.videos, ['https://w/v.mp4']);
  assert.equal(ref.body.aspect_ratio, '21:9');
});

test('Sand AI run: upload, one submit, poll until succeeded', async () => {
  store.clear();
  store.set(SANDAI_API_KEY_STORAGE_KEY, 'sk-test');
  const { f, calls } = mockFetch((call, i) => {
    if (call.url.endsWith('/v1/assets')) return json({ id: `as${i}` });
    if (call.url.endsWith('/tasks') && call.init?.method === 'POST') return json({ id: 'task-1' });
    if (call.url.endsWith('/tasks/task-1')) return calls.filter((c) => c.url.endsWith('/tasks/task-1')).length < 2 ? json({ status: 'running' }) : json({ status: 'succeeded', content: { video_url: 'https://cdn/x.mp4' } });
    return json({}, 404);
  });
  const result = await runMagi2('a dolly in', { image: png, referenceVideo: clay, duration: 6 }, { fetch: f, sleep: async () => {}, pollMs: 0 });
  assert.equal(result.url, 'https://cdn/x.mp4');
  assert.equal(result.host, 'sandai');
  assert.equal(calls.filter((c) => c.url.endsWith('/v1/assets')).length, 2);
  const submit = calls.find((c) => c.init?.method === 'POST' && c.url.endsWith('/tasks'))!;
  const body = JSON.parse(String(submit.init!.body));
  assert.equal(body.model, 'magi-2');
  assert.equal(body.content.find((c: { role?: string }) => c.role === 'reference_video').video_url.url, 'asset://as1');
  assert.equal((submit.init!.headers as Record<string, string>).Authorization, 'Bearer sk-test');
});

test('WaveSpeed run: signed upload without auth, submit, poll outputs', async () => {
  store.clear();
  store.set(WAVESPEED_API_KEY_STORAGE_KEY, 'ws-test');
  const { f, calls } = mockFetch((call) => {
    if (call.url.endsWith('/media/uploads')) return json({ data: { download_url: 'https://w/start.png', upload: { method: 'PUT', url: 'https://signed/put', headers: { 'Content-Type': 'image/png' } } } });
    if (call.url === 'https://signed/put') return new Response(null, { status: 200 });
    if (call.url.endsWith('/image-to-video')) return json({ data: { id: 'pred-9' } });
    if (call.url.endsWith('/predictions/pred-9/result')) return json({ data: { status: 'completed', outputs: ['https://w/out.mp4'] } });
    return json({}, 404);
  });
  const result = await runMagi2('walk', { image: png, duration: 5 }, { fetch: f, sleep: async () => {}, pollMs: 0 });
  assert.equal(result.url, 'https://w/out.mp4');
  assert.equal(result.host, 'wavespeed');
  const put = calls.find((c) => c.url === 'https://signed/put')!;
  assert.equal('Authorization' in ((put.init!.headers || {}) as Record<string, string>), false);
  const submit = JSON.parse(String(calls.find((c) => c.url.endsWith('/image-to-video'))!.init!.body));
  assert.equal(submit.image, 'https://w/start.png');
});

test('a submit that fails in transit is not resent', async () => {
  store.clear();
  store.set(SANDAI_API_KEY_STORAGE_KEY, 'sk-test');
  const { f, calls } = mockFetch((call) => {
    if (call.url.endsWith('/tasks')) throw new Error('socket hang up');
    return json({}, 404);
  });
  await assert.rejects(runMagi2('x', {}, { fetch: f, sleep: async () => {}, pollMs: 0 }), /not sent again/);
  assert.equal(calls.filter((c) => c.url.endsWith('/tasks')).length, 1);
});

test('failed tasks surface the reason', async () => {
  store.clear();
  store.set(WAVESPEED_API_KEY_STORAGE_KEY, 'ws');
  const { f } = mockFetch((call) => {
    if (call.url.endsWith('/text-to-video')) return json({ data: { id: 'p' } });
    return json({ data: { status: 'failed', error: 'content policy' } });
  });
  await assert.rejects(runMagi2('x', {}, { fetch: f, sleep: async () => {}, pollMs: 0 }), /content policy/);
});
