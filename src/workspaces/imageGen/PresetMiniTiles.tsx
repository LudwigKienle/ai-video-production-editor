import React, { useEffect, useMemo, useRef, useState } from 'react';
import { STYLE_PRESETS } from '../../data/styleData';
import { SHOT_TYPE_PRESETS } from '../../data/shotTypeData';
import { LIGHTING_PRESETS } from '../../data/lightingData';
import { CAMERA_PRESETS, LENS_PRESETS } from '../../data/cameraData';
import { PRESET_KEYS, usePresets, type Preset } from '../../services/presetService';
import { SelectionModal } from '../../components/SelectionModal';

type TileKey = 'style' | 'shot' | 'lighting' | 'camera';

type Props = {
  selectedStyleId: string;
  onStyleChange: (id: string) => void;
  selectedShotTypeId: string | null;
  onShotTypeChange: (id: string | null) => void;
  selectedLightingId: string | null;
  onLightingChange: (id: string | null) => void;
  cameraPresetId: string;
  onCameraChange: (id: string) => void;
  lensPresetId: string;
  onLensChange: (id: string) => void;
  customCameraNote: string;
  onCustomCameraNoteChange: (value: string) => void;
  customLensNote: string;
  onCustomLensNoteChange: (value: string) => void;
};

type GridItem = { id: string; label: string; image?: string; hint?: string };

const Thumb: React.FC<{ src?: string; label: string; contain?: boolean; className?: string }> = ({ src, label, contain, className = '' }) => (
  src ? (
    <img src={src} alt={label} className={`${className} ${contain ? 'object-contain p-1 bg-gray-900/60' : 'object-cover'}`} loading="lazy" />
  ) : (
    <div className={`${className} flex items-center justify-center bg-gray-800 text-[10px] text-gray-500`}>—</div>
  )
);

/** Grid of small selectable thumbnails used inside a tile popover. */
const OptionGrid: React.FC<{
  items: GridItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  automationPrefix: string;
  contain?: boolean;
  columns?: number;
}> = ({ items, selectedId, onSelect, automationPrefix, contain, columns = 5 }) => (
  <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
    {items.map((item) => {
      const active = item.id === selectedId;
      return (
        <button
          key={item.id}
          type="button"
          onClick={() => onSelect(item.id)}
          title={item.hint ? `${item.label} — ${item.hint}` : item.label}
          className={`group flex flex-col items-stretch rounded-lg border p-1 text-left transition-colors ${active ? 'border-indigo-400 bg-indigo-500/15' : 'border-white/8 hover:border-white/30'}`}
          data-automation-id={`${automationPrefix}.option.${item.id}`}
        >
          <Thumb src={item.image} label={item.label} contain={contain} className="aspect-square w-full rounded-md" />
          <span className={`mt-1 truncate text-[10px] leading-tight ${active ? 'text-indigo-100' : 'text-gray-300'}`}>{item.label}</span>
        </button>
      );
    })}
  </div>
);

/**
 * Four small Magnific-style tiles above the prompt: Style, Shot type,
 * Lighting, Camera & lens. Each opens a compact picker.
 */
export const PresetMiniTiles: React.FC<Props> = (props) => {
  const [open, setOpen] = useState<TileKey | null>(null);
  const [manage, setManage] = useState<'style' | 'shot' | 'lighting' | null>(null);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const style = usePresets(PRESET_KEYS.STYLE, STYLE_PRESETS as unknown as Preset[]);
  const shot = usePresets(PRESET_KEYS.SHOT_TYPE, SHOT_TYPE_PRESETS as unknown as Preset[]);
  const lighting = usePresets(PRESET_KEYS.LIGHTING, LIGHTING_PRESETS as unknown as Preset[]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(null); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selectedStyle = style.allPresets.find((p) => p.id === props.selectedStyleId);
  const selectedShot = shot.allPresets.find((p) => p.id === props.selectedShotTypeId);
  const selectedLighting = lighting.allPresets.find((p) => p.id === props.selectedLightingId);
  const camera = CAMERA_PRESETS.find((c) => c.id === props.cameraPresetId) ?? CAMERA_PRESETS[0];
  const lens = LENS_PRESETS.find((l) => l.id === props.lensPresetId) ?? LENS_PRESETS[0];
  const cameraIsAuto = props.cameraPresetId === 'auto' && props.lensPresetId === 'auto' && !props.customCameraNote && !props.customLensNote;

  const filter = (items: GridItem[]) => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((item) => item.label.toLowerCase().includes(q) || (item.hint ?? '').toLowerCase().includes(q)) : items;
  };
  const toItems = (presets: Preset[]): GridItem[] => presets.map((p) => ({ id: p.id, label: p.label, image: p.image, hint: p.prompt }));

  const firstImage = (presets: Preset[]) => presets.find((p) => p.image)?.image;
  const tiles: Array<{ key: TileKey; title: string; value: string; image?: string; active: boolean; contain?: boolean }> = [
    { key: 'style', title: 'Style', value: selectedStyle?.label ?? 'None', image: selectedStyle?.image ?? firstImage(style.allPresets), active: Boolean(selectedStyle) },
    { key: 'shot', title: 'Shot', value: selectedShot?.label ?? 'Auto', image: selectedShot?.image ?? firstImage(shot.allPresets), active: Boolean(selectedShot) },
    { key: 'lighting', title: 'Lighting', value: selectedLighting?.label ?? 'Auto', image: selectedLighting?.image ?? firstImage(lighting.allPresets), active: Boolean(selectedLighting) },
    {
      key: 'camera',
      title: 'Camera & lens',
      value: cameraIsAuto ? 'Auto' : [camera.id !== 'auto' ? camera.label : null, lens.id !== 'auto' ? lens.label : null].filter(Boolean).join(' · ') || 'Custom',
      image: lens.id !== 'auto' ? lens.image : camera.image,
      active: !cameraIsAuto,
      contain: true,
    },
  ];

  const clearButton = (label: string, onClear: () => void, automationId: string) => (
    <button type="button" className="text-[11px] text-gray-400 underline hover:text-gray-200" onClick={onClear} data-automation-id={automationId}>
      {label}
    </button>
  );

  const renderPopover = () => {
    if (!open) return null;
    const header = (title: string, extra?: React.ReactNode) => (
      <div className="flex items-center justify-between gap-2 pb-2">
        <span className="text-xs uppercase tracking-[0.14em] text-gray-400">{title}</span>
        <div className="flex items-center gap-3">{extra}</div>
      </div>
    );
    const search = (
      <input
        autoFocus
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search…"
        className="app-input mb-2 w-full py-1 text-xs"
        data-automation-id={`image-gen.preset.${open}.search`}
      />
    );
    let body: React.ReactNode = null;
    if (open === 'style') {
      body = (
        <>
          {header('Visual style', <>
            {clearButton('None', () => { props.onStyleChange(''); setOpen(null); }, 'image-gen.preset.style.clear')}
            {clearButton('Custom…', () => { setManage('style'); setOpen(null); }, 'image-gen.preset.style.manage')}
          </>)}
          {search}
          <OptionGrid items={filter(toItems(style.allPresets))} selectedId={props.selectedStyleId || null} onSelect={(id) => { props.onStyleChange(id); setOpen(null); }} automationPrefix="image-gen.preset.style" />
        </>
      );
    } else if (open === 'shot') {
      body = (
        <>
          {header('Shot type', <>
            {clearButton('Auto', () => { props.onShotTypeChange(null); setOpen(null); }, 'image-gen.preset.shot.clear')}
            {clearButton('Custom…', () => { setManage('shot'); setOpen(null); }, 'image-gen.preset.shot.manage')}
          </>)}
          {search}
          <OptionGrid items={filter(toItems(shot.allPresets))} selectedId={props.selectedShotTypeId} onSelect={(id) => { props.onShotTypeChange(id); setOpen(null); }} automationPrefix="image-gen.preset.shot" />
        </>
      );
    } else if (open === 'lighting') {
      body = (
        <>
          {header('Lighting', <>
            {clearButton('Auto', () => { props.onLightingChange(null); setOpen(null); }, 'image-gen.preset.lighting.clear')}
            {clearButton('Custom…', () => { setManage('lighting'); setOpen(null); }, 'image-gen.preset.lighting.manage')}
          </>)}
          {search}
          <OptionGrid items={filter(toItems(lighting.allPresets))} selectedId={props.selectedLightingId} onSelect={(id) => { props.onLightingChange(id); setOpen(null); }} automationPrefix="image-gen.preset.lighting" />
        </>
      );
    } else {
      body = (
        <>
          {header('Camera & lens', clearButton('Reset to auto', () => {
            props.onCameraChange('auto');
            props.onLensChange('auto');
            props.onCustomCameraNoteChange('');
            props.onCustomLensNoteChange('');
          }, 'image-gen.preset.camera.clear'))}
          {search}
          <div className="space-y-3">
            <div>
              <div className="pb-1 text-[10px] uppercase tracking-[0.14em] text-gray-500">Camera</div>
              <OptionGrid items={filter(CAMERA_PRESETS.map((c) => ({ id: c.id, label: c.label, image: c.image, hint: c.prompt })))} selectedId={props.cameraPresetId} onSelect={props.onCameraChange} automationPrefix="image-gen.preset.camera" contain columns={6} />
            </div>
            <div>
              <div className="pb-1 text-[10px] uppercase tracking-[0.14em] text-gray-500">Lens</div>
              <OptionGrid items={filter(LENS_PRESETS.map((l) => ({ id: l.id, label: l.label, image: l.image, hint: `${l.focalLength} ${l.type} ${l.prompt}` })))} selectedId={props.lensPresetId} onSelect={props.onLensChange} automationPrefix="image-gen.preset.lens" contain columns={6} />
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                value={props.customCameraNote}
                onChange={(event) => props.onCustomCameraNoteChange(event.target.value)}
                placeholder="Camera feel, e.g. handheld"
                className="app-input py-1 text-xs"
                data-automation-id="image-gen.preset.camera.note"
              />
              <input
                value={props.customLensNote}
                onChange={(event) => props.onCustomLensNoteChange(event.target.value)}
                placeholder="Lens feel, e.g. shallow focus"
                className="app-input py-1 text-xs"
                data-automation-id="image-gen.preset.lens.note"
              />
            </div>
          </div>
        </>
      );
    }
    return (
      <div className="absolute left-0 top-full z-30 mt-2 w-[min(560px,90vw)] rounded-2xl border border-indigo-500/20 app-menu p-3 shadow-2xl" data-automation-id={`image-gen.preset.${open}.picker`}>
        <div className="max-h-[420px] overflow-y-auto pr-1">{body}</div>
      </div>
    );
  };

  const managed = manage === 'style' ? style : manage === 'shot' ? shot : manage === 'lighting' ? lighting : null;

  return (
    <div ref={rootRef} className="relative" data-automation-id="image-gen.presets">
      <div className="flex flex-wrap gap-2">
        {tiles.map((tile) => (
          <button
            key={tile.key}
            type="button"
            onClick={() => setOpen((prev) => (prev === tile.key ? null : tile.key))}
            className={`flex w-[118px] items-center gap-2 rounded-xl border p-1.5 text-left transition-colors ${open === tile.key ? 'border-indigo-400 bg-indigo-500/10' : tile.active ? 'border-indigo-400/40 bg-black/20' : 'border-white/10 bg-black/20 hover:border-white/30'}`}
            title={`${tile.title}: ${tile.value}`}
            data-automation-id={`image-gen.preset.${tile.key}`}
          >
            <Thumb src={tile.image} label={tile.value} contain={tile.contain} className={`h-10 w-10 flex-shrink-0 rounded-lg ${tile.active ? '' : 'opacity-40 grayscale'}`} />
            <span className="min-w-0">
              <span className="block text-[9px] uppercase tracking-[0.12em] text-gray-500">{tile.title}</span>
              <span className={`block truncate text-[11px] ${tile.active ? 'text-indigo-100' : 'text-gray-300'}`}>{tile.value}</span>
            </span>
          </button>
        ))}
      </div>
      {renderPopover()}
      {managed && (
        <SelectionModal
          isOpen
          onClose={() => setManage(null)}
          title={manage === 'style' ? 'Visual style' : manage === 'shot' ? 'Shot type' : 'Lighting'}
          presets={managed.allPresets}
          selectedId={manage === 'style' ? props.selectedStyleId || null : manage === 'shot' ? props.selectedShotTypeId : props.selectedLightingId}
          onSelect={(id) => {
            if (manage === 'style') props.onStyleChange(id ?? '');
            else if (manage === 'shot') props.onShotTypeChange(id);
            else props.onLightingChange(id);
          }}
          onAddCustom={managed.addPreset}
          onRemoveCustom={managed.removePreset}
        />
      )}
    </div>
  );
};
