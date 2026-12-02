import React, { useEffect, useMemo, useRef, useState } from 'react';

export type ReferenceTrayItem = { id: string; url: string; name?: string };
export type ReferencePickSource = { id: string; url: string; name: string; group: string };

type Props = {
  references: ReferenceTrayItem[];
  /** Reference limit of the current model (0 = model ignores references). */
  limit: number;
  modelLabel: string;
  onAddFiles: (files: File[]) => void;
  onAddUrl: (url: string, name: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  pickSources: ReferencePickSource[];
  /** Shown when the model ignores references but has an edit variant. */
  editVariant?: { label: string; onSwitch: () => void } | null;
  /** Extra line under the header (FireRed, ComfyUI …). */
  hint?: string;
  moodboardCount: number;
  onOpenMoodboard: () => void;
};

const isImageFile = (file: File) => file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(file.name);

/** Reference images for the Images page: drop, paste, upload or pick from the media bin. */
export const ReferenceTray: React.FC<Props> = ({
  references, limit, modelLabel, onAddFiles, onAddUrl, onRemove, onClear, pickSources, editVariant, hint, moodboardCount, onOpenMoodboard,
}) => {
  const [dragOver, setDragOver] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const supports = limit > 0;
  const overflow = supports && references.length > limit;

  // Paste images anywhere on the page (Cmd+V); plain text pastes are left alone.
  useEffect(() => {
    const handle = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter(isImageFile);
      if (files.length === 0) return;
      event.preventDefault();
      onAddFiles(files);
    };
    window.addEventListener('paste', handle);
    return () => window.removeEventListener('paste', handle);
  }, [onAddFiles]);

  useEffect(() => {
    if (!pickerOpen) return;
    const handle = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setPickerOpen(false);
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [pickerOpen]);

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const files = Array.from(event.dataTransfer.files ?? []).filter(isImageFile);
    if (files.length > 0) {
      onAddFiles(files);
      return;
    }
    const uri = event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain');
    const url = uri.split('\n').map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
    if (url && /^(https?:|data:image|blob:|file:|media:|app:)/.test(url)) onAddUrl(url, 'dropped');
  };

  const filteredSources = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const used = new Set(references.map((ref) => ref.url));
    return pickSources.filter((source) => !used.has(source.url) && (!q || source.name.toLowerCase().includes(q) || source.group.toLowerCase().includes(q)));
  }, [pickSources, pickerQuery, references]);

  const sourceGroups = useMemo(() => {
    const map = new Map<string, ReferencePickSource[]>();
    for (const source of filteredSources) {
      if (!map.has(source.group)) map.set(source.group, []);
      map.get(source.group)!.push(source);
    }
    return [...map.entries()];
  }, [filteredSources]);

  return (
    <div
      className={`rounded-xl border p-3 space-y-3 transition-colors ${dragOver ? 'border-indigo-400 bg-indigo-500/10' : 'border-white/8 bg-black/10'}`}
      onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false); }}
      onDrop={onDrop}
      data-automation-id="image-gen.references"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs uppercase tracking-[0.12em] text-gray-400">Reference images</span>
          <span
            className={`text-[11px] px-1.5 py-0.5 rounded-full border ${overflow ? 'border-amber-400/50 text-amber-300' : supports ? 'border-white/10 text-gray-300' : 'border-white/10 text-gray-500'}`}
            data-automation-id="image-gen.references.count"
            title={supports ? `${modelLabel} takes up to ${limit} reference images` : `${modelLabel} ignores reference images`}
          >
            {references.length}/{limit}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="app-button app-secondary text-xs" onClick={() => fileInputRef.current?.click()} data-automation-id="image-gen.references.upload">
            Upload
          </button>
          <div ref={pickerRef} className="relative">
            <button
              type="button"
              className="app-button app-secondary text-xs"
              onClick={() => setPickerOpen((prev) => !prev)}
              disabled={pickSources.length === 0}
              title={pickSources.length === 0 ? 'No images in the media bin or project yet' : 'Pick from media bin or project'}
              data-automation-id="image-gen.references.pick"
            >
              From project…
            </button>
            {pickerOpen && (
              <div className="absolute right-0 top-full mt-2 z-30 w-[380px] app-menu border border-indigo-500/20 rounded-2xl shadow-2xl overflow-hidden" data-automation-id="image-gen.references.picker">
                <div className="p-2 border-b border-white/5">
                  <input
                    autoFocus
                    value={pickerQuery}
                    onChange={(event) => setPickerQuery(event.target.value)}
                    placeholder="Search media bin, characters, library…"
                    className="app-input w-full"
                    data-automation-id="image-gen.references.picker.search"
                  />
                </div>
                <div className="max-h-[360px] overflow-y-auto p-2 space-y-3">
                  {sourceGroups.length === 0 && <div className="p-3 text-xs text-gray-500">Nothing found.</div>}
                  {sourceGroups.map(([group, items]) => (
                    <div key={group}>
                      <div className="px-1 pb-1 text-[10px] uppercase tracking-[0.18em] text-gray-500">{group} · {items.length}</div>
                      <div className="grid grid-cols-4 gap-2">
                        {items.slice(0, 80).map((source) => (
                          <button
                            key={source.id}
                            type="button"
                            className="group relative aspect-square rounded-md overflow-hidden border border-white/10 hover:border-indigo-400"
                            title={source.name}
                            onClick={() => onAddUrl(source.url, source.name)}
                            data-automation-id={`image-gen.references.picker.item.${source.id}`}
                          >
                            <img src={source.url} alt={source.name} className="w-full h-full object-cover" loading="lazy" />
                            <span className="absolute inset-x-0 bottom-0 bg-black/70 text-[9px] text-gray-200 px-1 truncate opacity-0 group-hover:opacity-100">{source.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          {references.length > 0 && (
            <button type="button" className="app-button app-tertiary text-xs" onClick={onClear} data-automation-id="image-gen.references.clear">
              Clear
            </button>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*"
          className="hidden"
          data-automation-id="image-gen.references.file-input"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length) onAddFiles(files);
            event.currentTarget.value = '';
          }}
        />
      </div>

      {editVariant && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-100" data-automation-id="image-gen.references.edit-variant-hint">
          <span>{modelLabel} ignores reference images. Use {editVariant.label} to apply them.</span>
          <button type="button" className="app-button app-primary text-xs" onClick={editVariant.onSwitch} data-automation-id="image-gen.references.switch-to-edit">
            Switch to {editVariant.label}
          </button>
        </div>
      )}
      {!editVariant && !supports && references.length > 0 && (
        <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
          {modelLabel} ignores reference images. Pick a model marked “refs” to use them.
        </div>
      )}
      {overflow && <div className="text-[11px] text-amber-300">Only the first {limit} will be used by {modelLabel}.</div>}
      {hint && <div className="text-[11px] text-gray-500">{hint}</div>}

      {references.length === 0 ? (
        <button
          type="button"
          className="w-full rounded-lg border border-dashed border-gray-700 px-3 py-5 text-center text-xs text-gray-500 hover:border-indigo-400/60 hover:text-gray-300"
          onClick={() => fileInputRef.current?.click()}
          data-automation-id="image-gen.references.dropzone"
        >
          Drop images here, paste with ⌘V, or click to upload
          {moodboardCount > 0 && <span className="block mt-1 text-gray-600">Empty → {moodboardCount} moodboard images are used where supported</span>}
        </button>
      ) : (
        <div className="flex flex-wrap gap-2">
          {references.map((ref, index) => {
            const unused = !supports || index >= limit;
            return (
              <div
                key={ref.id}
                className={`relative w-24 h-24 rounded-lg overflow-hidden border ${unused ? 'border-amber-400/50 opacity-50' : 'border-white/15'}`}
                title={`${index + 1}. ${ref.name || 'reference'}${unused ? ' (not used by this model)' : ''}`}
                data-automation-id={`image-gen.references.item.${ref.id}`}
              >
                <img src={ref.url} alt={ref.name || `Reference ${index + 1}`} className="w-full h-full object-cover" />
                <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] text-gray-200">{index + 1}</span>
                <button
                  type="button"
                  className="absolute right-1 top-1 h-5 w-5 rounded-full bg-black/75 text-[12px] leading-none text-white hover:bg-red-500"
                  onClick={() => onRemove(ref.id)}
                  aria-label={`Remove reference ${index + 1}`}
                  data-automation-id={`image-gen.references.remove.${ref.id}`}
                >
                  ×
                </button>
                {ref.name && <span className="absolute inset-x-0 bottom-0 bg-black/60 px-1 text-[9px] text-gray-200 truncate">{ref.name}</span>}
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-gray-500">
        <span>{moodboardCount} moodboard image{moodboardCount === 1 ? '' : 's'}</span>
        <button type="button" className="underline hover:text-gray-300" onClick={onOpenMoodboard} data-automation-id="image-gen.references.open-moodboard">
          Edit moodboard
        </button>
      </div>
    </div>
  );
};
