/**
 * "Referenzen" in the generative fill panel: images (a character sheet, a product) the
 * model reproduces in the selection. Add from a file, from the media library or by
 * dropping a file / media bin item; thumbnails with a remove button. The limit follows
 * the selected model; models without reference input show why the images are unused.
 */
import React, { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { MediaItem } from '../../types';
import { INPAINT_MODELS, inpaintModelInfo, inpaintReferenceLimit } from './inpaintModels.ts';
import { loadInpaintReferenceFromFile, loadInpaintReferenceFromUrl, type InpaintReference } from './inpaintReferences.ts';

type Props = {
  model: string;
  references: InpaintReference[];
  onChange: (next: InpaintReference[]) => void;
  mediaItems?: MediaItem[];
  disabled?: boolean;
  onStatus: (message: string) => void;
};

const REFERENCE_MODELS = INPAINT_MODELS.filter((m) => (m.maxReferences ?? 0) > 0).map((m) => m.label).join(', ');

const InpaintReferencesPanel: React.FC<Props> = ({ model, references, onChange, mediaItems, disabled, onStatus }) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const limit = inpaintReferenceLimit(model);
  const supported = limit > 0;
  const full = references.length >= limit;
  const images = useMemo(() => (mediaItems || []).filter((item) => item.type === 'image' && item.url), [mediaItems]);

  const add = async (loaders: Array<() => Promise<InpaintReference>>) => {
    if (!loaders.length) return;
    const room = Math.max(0, (limit || 0) - references.length);
    if (!supported) { onStatus(`${inpaintModelInfo(model).label} nimmt keine Referenzbilder. Mit Referenzen: ${REFERENCE_MODELS}.`); return; }
    if (room === 0) { onStatus(`Höchstens ${limit} Referenzbilder für ${inpaintModelInfo(model).label}.`); return; }
    setLoading(true);
    try {
      const loaded: InpaintReference[] = [];
      for (const load of loaders.slice(0, room)) loaded.push(await load());
      onChange([...references, ...loaded]);
      if (loaders.length > room) onStatus(`Nur ${room} von ${loaders.length} Bildern übernommen (Grenze ${limit}).`);
    } catch (e) {
      onStatus(`Referenz konnte nicht geladen werden: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  };

  const addFiles = (files: FileList | File[] | null) => {
    const list = Array.from(files || []).filter((file) => file.type.startsWith('image/'));
    void add(list.map((file) => () => loadInpaintReferenceFromFile(file)));
  };
  const addMedia = (item: MediaItem) => {
    setLibraryOpen(false);
    void add([() => loadInpaintReferenceFromUrl(item.url, item.name, 'library')]);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (disabled) return;
    const mediaId = e.dataTransfer.getData('application/x-media-id');
    if (mediaId) {
      const item = (mediaItems || []).find((m) => m.id === mediaId);
      if (!item) { onStatus('Medium nicht gefunden.'); return; }
      if (item.type !== 'image') { onStatus(`${item.name} ist kein Bild.`); return; }
      addMedia(item);
      return;
    }
    if (e.dataTransfer.files?.length) { addFiles(e.dataTransfer.files); return; }
    const uri = e.dataTransfer.getData('text/uri-list').split('\n').find((line) => line && !line.startsWith('#'));
    if (uri) void add([() => loadInpaintReferenceFromUrl(uri.trim(), undefined, 'file')]);
  };
  const accepts = (e: React.DragEvent) => {
    const types = Array.from(e.dataTransfer.types);
    return types.includes('Files') || types.includes('application/x-media-id') || types.includes('text/uri-list');
  };

  return (
    <div
      data-automation-id="photo.gen.references"
      onDragOver={(e) => { if (accepts(e)) { e.preventDefault(); e.stopPropagation(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
      style={{ marginTop: 6, padding: 6, border: `1px dashed ${dragOver ? '#4ea1ff' : '#444'}`, borderRadius: 4, background: dragOver ? 'rgba(78,161,255,0.08)' : undefined }}
    >
      <div className="psx-row" style={{ marginBottom: 4 }}>
        <label style={{ flex: 1 }}>Referenzen {supported ? `(${references.length}/${limit})` : ''}</label>
        <button type="button" className="psx-btn" disabled={disabled || loading || !supported || full} onClick={() => fileRef.current?.click()} title="Bilddatei als Referenz laden" data-automation-id="photo.gen.references.file">Datei …</button>
        <button type="button" className="psx-btn" disabled={disabled || loading || !supported || full || images.length === 0} onClick={() => setLibraryOpen((v) => !v)} title={images.length ? 'Bild aus der Mediathek' : 'Keine Bilder in der Mediathek'} data-automation-id="photo.gen.references.library">Mediathek</button>
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
      {libraryOpen && (
        <div data-automation-id="photo.gen.references.library-list" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, maxHeight: 180, overflowY: 'auto', marginBottom: 6, padding: 4, background: '#1e1e1e', border: '1px solid #333' }}>
          {images.map((item) => (
            <button key={item.id} type="button" onClick={() => addMedia(item)} title={item.name} style={{ padding: 0, border: '1px solid #333', background: 'none', cursor: 'pointer' }}>
              <img src={item.url} alt={item.name} style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', display: 'block' }} />
            </button>
          ))}
        </div>
      )}
      {references.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
          {references.map((ref) => (
            <div key={ref.id} style={{ position: 'relative', opacity: supported ? 1 : 0.4 }} title={ref.name}>
              <img src={ref.url} alt={ref.name} style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', display: 'block', border: '1px solid #444' }} />
              <div className="psx-hint" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ref.name}</div>
              <button
                type="button"
                aria-label={`${ref.name} entfernen`}
                title="Entfernen"
                disabled={disabled}
                onClick={() => onChange(references.filter((r) => r.id !== ref.id))}
                style={{ position: 'absolute', top: 2, right: 2, width: 18, height: 18, padding: 0, display: 'grid', placeItems: 'center', borderRadius: 9, border: 'none', background: 'rgba(0,0,0,0.7)', color: '#fff', cursor: 'pointer' }}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <p className="psx-hint" style={{ marginTop: 4 }}>
        {!supported
          ? (references.length ? `${inpaintModelInfo(model).label} nimmt keine Referenzen – sie werden nicht verwendet. ` : '') + `Referenzen gehen mit: ${REFERENCE_MODELS}.`
          : loading
            ? 'Lädt …'
            : references.length
              ? 'Das Modell übernimmt Person/Objekt aus den Referenzen in die Auswahl. Namen landen im Prompt.'
              : 'Charakterblatt o. Ä. hierher ziehen (Datei oder Mediathek), damit Person/Objekt genau so in die Auswahl kommt.'}
      </p>
    </div>
  );
};

export default InpaintReferencesPanel;
