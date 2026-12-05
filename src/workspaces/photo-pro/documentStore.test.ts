import test from 'node:test';
import assert from 'node:assert/strict';

import { applyPendingCommits, onPendingCommit, pendingPixelKeys, photoDocs, queueDocCommit, resetPhotoDocs, takePendingCommits, type PendingDocCommit } from './documentStore.ts';
import { commit, createHistory, currentState, type History } from './history.ts';

test('documents persist across calls (remount) and module re-execution (HMR)', async () => {
  resetPhotoDocs();
  const a = photoDocs<{ id: string }, { zoom: number }>();
  a.sessions = [{ id: 'doc-1' }];
  a.activeId = 'doc-1';
  a.views = { 'doc-1': { zoom: 2 } };
  const key = a.store.newKey('px');

  // Same module, new "mount".
  const b = photoDocs<{ id: string }, { zoom: number }>();
  assert.equal(b, a);

  // Fresh module instance, as after a hot reload.
  const fresh = await import(`./documentStore.ts?reload=${Date.now()}`);
  const c = fresh.photoDocs();
  assert.deepEqual(c.sessions, [{ id: 'doc-1' }]);
  assert.equal(c.activeId, 'doc-1');
  assert.deepEqual(c.views, { 'doc-1': { zoom: 2 } });
  assert.equal(c.store, a.store);
  assert.notEqual(c.store.newKey('px'), key, 'key counter keeps counting, no collisions');

  resetPhotoDocs();
  assert.deepEqual(photoDocs().sessions, []);
});

// Generative fill bug (2026-12-05): the fill finished ("fertig … eingefügt") but the layer
// never reached the document, because the page remounted while the model ran and the
// result went into the unmounted instance's React state. Results now go through the
// shared queue, by document id.
type Doc = { name: string; layers: string[] };
type Sess = { id: string; history: History<Doc> };
type Add = { type: 'add'; layer: string };
const step = (session: Sess, c: PendingDocCommit<Add>): Sess =>
  ({ ...session, history: commit(session.history, { ...currentState(session.history), layers: [...currentState(session.history).layers, c.action.layer] }, c.label) });
const layersOf = (sessions: Sess[], id: string) => currentState(sessions.find((s) => s.id === id)!.history).layers;

test('a fill result queued after the page unmounted reaches its document on the next mount', () => {
  resetPhotoDocs();
  const shared = photoDocs<Sess, unknown>();
  shared.sessions = [
    { id: 'v3', history: createHistory({ name: 'Startframe v3', layers: ['Hintergrund'] }) },
    { id: 'v3b', history: createHistory({ name: 'Startframe v3b', layers: ['Hintergrund'] }) },
  ];
  shared.activeId = 'v3b';

  // Page A is mounted when the fill starts, then unmounts (page switch / remount).
  let aCalls = 0;
  const unsubscribeA = onPendingCommit(shared, () => { aCalls += 1; });
  unsubscribeA();

  queueDocCommit<Add>(shared, { docId: 'v3b', action: { type: 'add', layer: 'Generative Füllung' }, label: 'Generative Füllung', pixelKeys: ['px-9'] });
  assert.equal(aCalls, 0, 'the unmounted page is not called');
  assert.deepEqual(pendingPixelKeys(shared), ['px-9'], 'pixels stay protected from GC until applied');

  // Page B mounts and applies the queue (what PhotoWorkspace does in its state initializer).
  const queued = takePendingCommits<Add>(shared);
  const { sessions, applied, dropped } = applyPendingCommits(shared.sessions, queued, step);
  assert.equal(applied.length, 1);
  assert.equal(dropped.length, 0);
  assert.deepEqual(layersOf(sessions, 'v3b'), ['Hintergrund', 'Generative Füllung']);
  assert.deepEqual(layersOf(sessions, 'v3'), ['Hintergrund'], 'the other document is untouched');
  assert.equal(sessions.find((s) => s.id === 'v3b')!.history.entries.at(-1)!.label, 'Generative Füllung');
  assert.deepEqual(pendingPixelKeys(shared), []);
  resetPhotoDocs();
});

test('a mounted page is notified; the result goes to the start document even if another tab is active', () => {
  resetPhotoDocs();
  const shared = photoDocs<Sess, unknown>();
  let sessions: Sess[] = [
    { id: 'v3', history: createHistory({ name: 'v3', layers: ['Hintergrund'] }) },
    { id: 'v3b', history: createHistory({ name: 'v3b', layers: ['Hintergrund'] }) },
  ];
  const stop = onPendingCommit(shared, () => { sessions = applyPendingCommits(sessions, takePendingCommits<Add>(shared), step).sessions; });
  shared.activeId = 'v3'; // user switched tabs while the model ran
  queueDocCommit<Add>(shared, { docId: 'v3b', action: { type: 'add', layer: 'Fill' }, label: 'Generative Füllung', pixelKeys: ['k'] });
  assert.deepEqual(layersOf(sessions, 'v3b'), ['Hintergrund', 'Fill']);
  assert.deepEqual(layersOf(sessions, 'v3'), ['Hintergrund']);
  stop();

  // A document closed meanwhile: the step is dropped, nothing else changes.
  queueDocCommit<Add>(shared, { docId: 'closed', action: { type: 'add', layer: 'x' }, label: 'Generative Füllung', pixelKeys: [] });
  const result = applyPendingCommits(sessions, takePendingCommits<Add>(shared), step);
  assert.equal(result.dropped.length, 1);
  assert.equal(result.sessions, sessions);
  resetPhotoDocs();
});
