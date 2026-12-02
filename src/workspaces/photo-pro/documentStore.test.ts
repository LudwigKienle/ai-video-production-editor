import test from 'node:test';
import assert from 'node:assert/strict';

import { photoDocs, resetPhotoDocs } from './documentStore.ts';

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
