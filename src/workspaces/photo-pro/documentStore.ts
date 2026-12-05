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
  /**
   * Results of async work (generative fill …) waiting to be committed to a document
   * by id. Kept here, not in React state, so a result that arrives after the page
   * unmounted or remounted still reaches the document (see queueDocCommit).
   */
  pending?: PendingDocCommit<unknown>[];
  /** Mounted pages that apply pending commits right away. */
  listeners?: Set<() => void>;
}

/** One deferred history step for document `docId`. */
export type PendingDocCommit<A> = { docId: string; action: A; label: string; pixelKeys: string[] };

const KEY = Symbol.for('ai-video-production-editor.photoDocs');

type Holder = { [KEY]?: PhotoDocsState<unknown, unknown> };

/** The one shared document state of the photo editor (created on first use). */
export function photoDocs<S, V>(): PhotoDocsState<S, V> {
  const holder = globalThis as unknown as Holder;
  holder[KEY] ??= { store: new PixelStore(), sessions: [], activeId: null, views: {} };
  return holder[KEY] as PhotoDocsState<S, V>;
}

/**
 * Queues a history step for document `docId` and tells the mounted page. The page
 * applies it with takePendingCommits; with no page mounted it waits for the next mount.
 * `pixelKeys` stay referenced (no GC) until the step is applied.
 */
export function queueDocCommit<A>(state: PhotoDocsState<unknown, unknown>, commit: PendingDocCommit<A>): void {
  (state.pending ??= []).push(commit as PendingDocCommit<unknown>);
  for (const listener of [...(state.listeners ?? [])]) listener();
}

/** Removes and returns every queued step. */
export function takePendingCommits<A>(state: PhotoDocsState<unknown, unknown>): PendingDocCommit<A>[] {
  const list = (state.pending ?? []) as PendingDocCommit<A>[];
  state.pending = [];
  return list;
}

/** Pixel keys of queued steps (the page's GC must keep them). */
export function pendingPixelKeys(state: PhotoDocsState<unknown, unknown>): string[] {
  return (state.pending ?? []).flatMap((commit) => commit.pixelKeys);
}

/** A mounted page listens for queued steps; returns the unsubscribe function. */
export function onPendingCommit(state: PhotoDocsState<unknown, unknown>, listener: () => void): () => void {
  (state.listeners ??= new Set()).add(listener);
  return () => { state.listeners?.delete(listener); };
}

/**
 * Applies queued steps to their documents (by id, not the active one). Steps for a
 * document that was closed meanwhile are dropped. Pure; `apply` commits one step.
 */
export function applyPendingCommits<S extends { id: string }, A>(
  sessions: S[],
  commits: PendingDocCommit<A>[],
  apply: (session: S, commit: PendingDocCommit<A>) => S,
): { sessions: S[]; applied: PendingDocCommit<A>[]; dropped: PendingDocCommit<A>[] } {
  const applied: PendingDocCommit<A>[] = [];
  const dropped: PendingDocCommit<A>[] = [];
  let next = sessions;
  for (const commit of commits) {
    const index = next.findIndex((session) => session.id === commit.docId);
    if (index < 0) { dropped.push(commit); continue; }
    next = next.slice();
    next[index] = apply(next[index], commit);
    applied.push(commit);
  }
  return { sessions: next, applied, dropped };
}

/** Drops all documents (tests only). */
export function resetPhotoDocs() {
  delete (globalThis as unknown as Holder)[KEY];
}
