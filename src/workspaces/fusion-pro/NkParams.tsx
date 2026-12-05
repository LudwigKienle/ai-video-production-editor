/**
 * Properties of a float (nk) node: class picker, description, presets and
 * every knob of the class from the op registry. Colour/vector knobs show one
 * slider and split into per-channel sliders on demand (like Nuke's "4" button).
 */
import React, { useEffect, useState } from 'react';
import type { CompNode, CompParamValue } from '../fusion-shared/compModel';
import { paramsAt } from '../fusion-shared/compModel';
import { hasKeyframeAt, isAnimated, neighbourKeyframe, setParamAtTime, toggleKeyframe } from '../fusion-shared/compModelExt';
import { CH, allParams, nkDefaults } from '../fusion-shared/nk/framework';
import { NK_CATEGORIES, NK_OPS, getNkOp } from '../fusion-shared/nk/registry';
import { loadLocalLensPresets, onLensPresetsChanged } from '../fusion-shared/nk/lensPresets';
import type { NkOpDef, NkParamDef } from '../fusion-shared/nk/types';
import { NumberRow } from './ParamEditor';

type Props = {
  node: CompNode;
  time: number;
  onNodeChange(next: CompNode, coalesceKey?: string): void;
  onTimeChange?(t: number): void;
  automationId: string;
};

/** Params of a fresh node of class `op` (keeps nothing of the old class). */
export function nkParamsFor(op: NkOpDef, extra: Record<string, CompParamValue> = {}): Record<string, CompParamValue> {
  return { ...nkDefaults(op), op: op.id, ...extra };
}

const withoutKeys = (node: CompNode, keys: string[]): CompNode => {
  const params = { ...node.params };
  const keyframes = { ...(node.keyframes ?? {}) };
  for (const key of keys) {
    delete params[key];
    delete keyframes[key];
  }
  return { ...node, params, keyframes };
};

const NkParams: React.FC<Props> = ({ node, time, onNodeChange, onTimeChange, automationId }) => {
  const op = getNkOp(node.params.op);
  const values = paramsAt(node, time);
  const [, setPresetRevision] = useState(0);
  const [importNote, setImportNote] = useState<string | null>(null);
  useEffect(() => onLensPresetsChanged(() => setPresetRevision((v) => v + 1)), []);
  const id = `${automationId}-${node.name}`;

  const classPicker = (
    <label className="pe-row" data-automation-id={`${id}-class`}>
      <span className="pe-key pe-key--off" />
      <span className="pe-label">class</span>
      <select
        className="pe-select"
        value={op?.id ?? ''}
        onChange={(event) => {
          const next = getNkOp(event.target.value);
          if (next) onNodeChange({ ...node, params: nkParamsFor(next), keyframes: {} });
        }}
      >
        {!op && <option value="">{String(node.params.op ?? '?')} (unbekannt)</option>}
        {NK_CATEGORIES.map(({ cat, label }) => {
          const ops = NK_OPS.filter((entry) => entry.cat === cat);
          return ops.length ? (
            <optgroup key={cat} label={label}>
              {ops.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </optgroup>
          ) : null;
        })}
      </select>
    </label>
  );
  if (!op) return <div className="pe-group">{classPicker}</div>;

  const numberRow = (key: string, label: string, def: { min: number; max: number; step?: number; unit?: string; hint?: string }, fallback: number, rowId: string) => {
    const raw = values[key];
    const value = typeof raw === 'number' ? raw : fallback;
    const keyState = hasKeyframeAt(node, key, time) ? 'key' : isAnimated(node, key) ? 'animated' : 'none';
    return (
      <div key={key} title={def.hint}>
        <NumberRow
          label={label}
          value={value}
          min={def.min}
          max={def.max}
          step={def.step ?? 0.01}
          unit={def.unit}
          keyState={keyState}
          onKey={() => onNodeChange(toggleKeyframe(node, key, time, value))}
          onPrevKey={() => {
            const t = neighbourKeyframe(node, time, -1);
            if (t !== null) onTimeChange?.(t);
          }}
          onNextKey={() => {
            const t = neighbourKeyframe(node, time, 1);
            if (t !== null) onTimeChange?.(t);
          }}
          onChange={(next) => onNodeChange(setParamAtTime(node, key, time, next), `${node.id}:${key}`)}
          automationId={rowId}
        />
      </div>
    );
  };

  const knob = (def: NkParamDef) => {
    const rowId = `${id}-${def.key}`;
    switch (def.t) {
      case 'f':
        return numberRow(def.key, def.label, def, def.def, rowId);
      case 'i':
        return numberRow(def.key, def.label, { ...def, step: 1 }, def.def, rowId);
      case 'v': {
        const channelKeys = CH.slice(0, def.n).map((c) => `${def.key}_${c}`);
        const split = channelKeys.some((key) => key in node.params) || Array.isArray(def.def);
        const defAt = (c: number) => (Array.isArray(def.def) ? def.def[c] ?? 0 : def.def);
        const all = typeof values[def.key] === 'number' ? Number(values[def.key]) : defAt(0);
        return (
          <div key={def.key} className="pe-vec" title={def.hint}>
            {split
              ? channelKeys.map((key, c) => numberRow(key, `${def.label}.${CH[c]}`, def, typeof values[key] === 'number' ? Number(values[key]) : typeof values[def.key] === 'number' ? all : defAt(c), `${rowId}-${CH[c]}`))
              : numberRow(def.key, def.label, def, all, rowId)}
            <button
              type="button"
              className="pe-vec__split"
              title={split ? 'Kanäle zusammenfassen' : 'Pro Kanal einstellen (r, g, b, a)'}
              data-automation-id={`${rowId}-split`}
              onClick={() => {
                if (split) {
                  const first = typeof values[channelKeys[0]] === 'number' ? Number(values[channelKeys[0]]) : all;
                  onNodeChange({ ...withoutKeys(node, channelKeys), params: { ...withoutKeys(node, channelKeys).params, [def.key]: first } });
                } else onNodeChange({ ...node, params: { ...node.params, ...Object.fromEntries(channelKeys.map((key) => [key, all])) } });
              }}
            >
              {split ? '1' : def.n}
            </button>
          </div>
        );
      }
      case 'b':
        return (
          <label key={def.key} className="pe-row pe-row--bool" data-automation-id={rowId} title={def.hint}>
            <span className="pe-key pe-key--off" />
            <span className="pe-label">{def.label}</span>
            <input type="checkbox" checked={typeof values[def.key] === 'boolean' ? Boolean(values[def.key]) : def.def} onChange={(event) => onNodeChange(setParamAtTime(node, def.key, time, event.target.checked))} />
          </label>
        );
      case 'e':
        return (
          <label key={def.key} className="pe-row" data-automation-id={rowId} title={def.hint}>
            <span className="pe-key pe-key--off" />
            <span className="pe-label">{def.label}</span>
            <select className="pe-select" value={String(values[def.key] ?? def.def)} onChange={(event) => onNodeChange(setParamAtTime(node, def.key, time, event.target.value))}>
              {def.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        );
      case 's':
        return (
          <label key={def.key} className="pe-row pe-row--text" data-automation-id={rowId} title={def.hint}>
            <span className="pe-key pe-key--off" />
            <span className="pe-label">{def.label}</span>
            {def.multiline ? (
              <textarea className="pe-text" rows={3} value={String(values[def.key] ?? def.def)} onChange={(event) => onNodeChange(setParamAtTime(node, def.key, time, event.target.value), `${node.id}:${def.key}`)} />
            ) : (
              <input className="pe-text" value={String(values[def.key] ?? def.def)} onChange={(event) => onNodeChange(setParamAtTime(node, def.key, time, event.target.value), `${node.id}:${def.key}`)} />
            )}
          </label>
        );
      default:
        return null;
    }
  };

  const presets = op.presets?.() ?? [];
  const applied = typeof node.params._preset === 'string' ? node.params._preset : '';
  const own = op.params.map(knob);
  const shared = allParams(op).slice(op.params.length).map(knob);

  return (
    <>
      <div className="pe-group">
        <div className="pe-group__title">{op.label}</div>
        {classPicker}
        <p className="pe-hint">{op.description}</p>
        {presets.length > 0 && (
          <label className="pe-row" data-automation-id={`${id}-preset`}>
            <span className="pe-key pe-key--off" />
            <span className="pe-label">preset</span>
            <select
              className="pe-select"
              value={applied}
              onChange={(event) => {
                const preset = presets.find((entry) => entry.id === event.target.value);
                if (preset) onNodeChange({ ...node, params: nkParamsFor(op, { ...preset.params, _preset: preset.id }), keyframes: {} });
              }}
            >
              <option value="">– Preset wählen –</option>
              {(['builtin', 'import'] as const).map((source) => {
                const list = presets.filter((entry) => (entry.source ?? 'builtin') === source);
                return list.length ? (
                  <optgroup key={source} label={source === 'builtin' ? 'Looks' : 'Importiert'}>
                    {list.map((entry) => (
                      <option key={entry.id} value={entry.id} title={entry.description}>
                        {entry.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null;
              })}
            </select>
          </label>
        )}
        {op.id === 'Lens' && (
          <div className="pe-preset-import">
            <button
              type="button"
              className="pe-btn pe-btn--wide"
              data-automation-id={`${id}-import-presets`}
              title="Liest Preset-JSONs aus ~/Downloads/glass/presets und ~/.nuke/glass/presets (nur lokal, nichts wird hochgeladen)."
              onClick={async () => {
                setImportNote('Suche …');
                const result = await loadLocalLensPresets();
                setImportNote(result.count ? `${result.count} Presets importiert` : 'Keine Preset-Ordner gefunden');
              }}
            >
              Lokale Presets laden
            </button>
            {importNote && <span className="pe-unit">{importNote}</span>}
          </div>
        )}
        {own}
      </div>
      {shared.length > 0 && (
        <div className="pe-group">
          <div className="pe-group__title">node</div>
          {shared}
        </div>
      )}
    </>
  );
};

export default NkParams;
