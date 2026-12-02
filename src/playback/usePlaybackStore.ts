import { useSyncExternalStore } from 'react';

type Store<T> = { get: () => T; subscribe: (listener: () => void) => () => void };

/** Subscribe a React component to one of the playback stores (src/playback/playbackStore.ts). */
export function usePlaybackStore<T>(store: Store<T>): T {
    return useSyncExternalStore(store.subscribe, store.get, store.get);
}
