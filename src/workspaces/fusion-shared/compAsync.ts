/**
 * Asynchronous node results (depth estimation, font loading) for the
 * synchronous composition evaluator. A node that is still waiting registers
 * its promise here and renders a placeholder; when the promise settles the
 * viewers are told to render again. Exports wait with `settleCompJobs()`.
 */
const pending = new Set<Promise<unknown>>();
const listeners = new Set<() => void>();
let revision = 0;

export function trackCompJob<T>(promise: Promise<T>): Promise<T> {
  pending.add(promise);
  const done = () => {
    pending.delete(promise);
    invalidateComps();
  };
  promise.then(done, done);
  return promise;
}

export const hasPendingCompJobs = () => pending.size > 0;

/** Waits until no async node job is running (bounded, so a stuck model cannot hang a render). */
export async function settleCompJobs(timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (pending.size && Date.now() < deadline) {
    await Promise.race([Promise.allSettled([...pending]), new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now())))]);
  }
}

export function invalidateComps(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

export const compRevision = () => revision;

export function onCompInvalidate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
