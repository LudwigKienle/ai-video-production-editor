/**
 * Open photo documents (sessions with history, active id, per-document views
 * and the pixel store) kept outside React, so they survive PhotoWorkspace
 * unmounting (page switch) and Vite hot reloads of the workspace or of this
 * module. The state lives on `globalThis` under a registry symbol: a hot
 * reload re-executes modules but keeps the page's global object, so the
 * documents come back on the next mount. A full page reload still clears them.
 */

import { PixelStore } from './pixelStore.ts';

export interface PhotoDocsState<S, V> {
  store: PixelStore;
  sessions: S[];
  activeId: string | null;
  views: Record<string, V>;
}

const KEY = Symbol.for('ai-video-production-editor.photoDocs');

type Holder = { [KEY]?: PhotoDocsState<unknown, unknown> };

/** The one shared document state of the photo editor (created on first use). */
export function photoDocs<S, V>(): PhotoDocsState<S, V> {
  const holder = globalThis as unknown as Holder;
  holder[KEY] ??= { store: new PixelStore(), sessions: [], activeId: null, views: {} };
  return holder[KEY] as PhotoDocsState<S, V>;
}

/** Drops all documents (tests only). */
export function resetPhotoDocs() {
  delete (globalThis as unknown as Holder)[KEY];
}
