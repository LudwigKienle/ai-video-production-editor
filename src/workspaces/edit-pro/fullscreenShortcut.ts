/**
 * Fullscreen program monitor key of the Edit page (DaVinci-style "P" = cinema viewer).
 * The key can be changed in the shortcuts sheet (?) and is kept in localStorage.
 * Pure helpers so they can be tested without a DOM.
 */
export const FULLSCREEN_KEY_STORAGE = 'edit_fullscreen_key_v1';
export const DEFAULT_FULLSCREEN_KEY = 'p';

/** Normalises user input to a single key: one character (lower case) or a named key such as F11. */
export function normalizeFullscreenKey(value: string | null | undefined): string | null {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    if (raw.length === 1) return /[\s?]/.test(raw) ? null : raw.toLowerCase();
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
    return null;
}

export function loadFullscreenKey(storage: Pick<Storage, 'getItem'> | null | undefined = globalThis.localStorage): string {
    try {
        return normalizeFullscreenKey(storage?.getItem(FULLSCREEN_KEY_STORAGE)) ?? DEFAULT_FULLSCREEN_KEY;
    } catch {
        return DEFAULT_FULLSCREEN_KEY;
    }
}

export function saveFullscreenKey(key: string, storage: Pick<Storage, 'setItem'> | null | undefined = globalThis.localStorage) {
    try { storage?.setItem(FULLSCREEN_KEY_STORAGE, key); } catch { /* ignore */ }
}

/** True when the key event is the (unmodified) fullscreen key. F11 always works as well. */
export function isFullscreenKeyEvent(
    event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean },
    fullscreenKey: string,
): boolean {
    if (event.key === 'F11') return true;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key.toUpperCase();
    return key === fullscreenKey;
}

/** Display label for the shortcuts sheet ("P", "F11"). */
export const fullscreenKeyLabel = (key: string) => key.toUpperCase();
