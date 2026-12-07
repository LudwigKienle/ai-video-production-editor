/**
 * React helpers for EXR media: a displayable URL for <img> elements and the
 * loaded file (layers, description) for inspectors.
 */
import { useEffect, useState } from 'react';
import { exrUrlOf, isExrMedia, isExrName, loadExr, peekExr, type LoadedExr } from './exrLoader.ts';

type MediaLike = { url?: string | null; sourceUrl?: string | null; name?: string | null; type?: string };

/**
 * URL to put into <img src>: the media URL itself, or for EXR media a PNG
 * preview once decoded ('' while loading or when decoding failed).
 */
export function useDisplayImageUrl(item: MediaLike | null | undefined): string {
  const exr = isExrMedia(item);
  const source = item ? (exr ? exrUrlOf(item) : item.url || '') : '';
  const [preview, setPreview] = useState<{ source: string; url: string }>({ source: '', url: '' });
  useEffect(() => {
    if (!exr || !source) return;
    let alive = true;
    loadExr(source)
      .then((loaded) => loaded.previewUrl())
      .then((url) => {
        if (alive) setPreview({ source, url });
      })
      .catch(() => {
        if (alive) setPreview({ source, url: '' });
      });
    return () => {
      alive = false;
    };
  }, [exr, source]);
  if (!exr) return source;
  return preview.source === source ? preview.url : '';
}

/** Same for a bare URL plus optional file name (e.g. media browser entries). */
export const useDisplayUrl = (url: string | null | undefined, name?: string | null) =>
  useDisplayImageUrl(url ? { url, name: name ?? undefined, type: isExrName(url) || isExrName(name) ? 'image' : undefined } : null);

export type ExrState = { loaded: LoadedExr | null; error: string | null };

/** Loads an EXR (cached) for inspectors: layers, description, errors. */
export function useExr(url: string | null | undefined): ExrState {
  const [state, setState] = useState<ExrState & { url: string }>(() => ({ url: url ?? '', loaded: url ? peekExr(url) : null, error: null }));
  useEffect(() => {
    if (!url) return;
    let alive = true;
    loadExr(url)
      .then((loaded) => alive && setState({ url, loaded, error: null }))
      .catch((error: unknown) => alive && setState({ url, loaded: null, error: error instanceof Error ? error.message : String(error) }));
    return () => {
      alive = false;
    };
  }, [url]);
  if (!url) return { loaded: null, error: null };
  if (state.url !== url) return { loaded: peekExr(url), error: null };
  return { loaded: state.loaded, error: state.error };
}
