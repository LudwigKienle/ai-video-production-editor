/**
 * Shot-Matcher panel (Bild › Shot-Matcher …): pick a reference frame – an
 * image file or another open document – and grade the active document like
 * it with three editable adjustment layers (see shotMatch.ts). Also owns the
 * live command behind the MCP tool photo_shot_match, so the panel and the
 * agent run exactly the same code.
 *
 * Keeps all of its state to itself: the PhotoWorkspace only renders it and
 * passes a host object, so adding it does not change the workspace's hooks.
 */
import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, Wand2, X } from 'lucide-react';
import { loadImage, makeCanvas, ctx2d } from './canvasOps.ts';
import { makeAdjustmentLayer } from './layers.ts';
import type { Layer, PhotoDoc } from './layers.ts';
import { computeShotMatch, isShotMatchLayerName, SHOT_MATCH_LAYER_NAMES, SHOT_MATCH_LIVE } from './shotMatch.ts';
import type { Pixels, ShotMatchResult } from './shotMatch.ts';
import { registerLiveCommand } from '../../mcp/liveCommands';
import './shotMatch.css';

export { SHOT_MATCH_LIVE };
export const SHOT_MATCH_OPEN_EVENT = 'photo-shot-match:open';
export const openShotMatchPanel = () => window.dispatchEvent(new Event(SHOT_MATCH_OPEN_EVENT));

/** Analysis size (long side). Statistics need no more. */
const ANALYSIS_SIDE = 512;

export type ShotMatchHost = {
  /** Active document (committed state). */
  doc: PhotoDoc | null;
  /** Open documents other than the active one. */
  otherDocs: Array<{ id: string; name: string; doc: PhotoDoc }>;
  /** Flattened composite of a document (all visible layers, smart filters), long side ≤ maxSide. */
  flatten: (doc: PhotoDoc, maxSide: number) => Promise<HTMLCanvasElement>;
  /** Replace the active document as one history step. */
  commit: (next: PhotoDoc, label: string) => void;
  say: (message: string) => void;
  newId: (prefix: string) => string;
};

export type ShotMatchArgs = { url?: string; documentId?: string; strength?: number; referenceName?: string };

const pixelsOf = (source: CanvasImageSource & { width: number; height: number }, maxSide = ANALYSIS_SIDE): Pixels => {
  const s = Math.min(1, maxSide / Math.max(source.width, source.height));
  const canvas = makeCanvas(source.width * s, source.height * s);
  const c = ctx2d(canvas, true);
  c.imageSmoothingQuality = 'high';
  c.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { data, width, height } = c.getImageData(0, 0, canvas.width, canvas.height);
  return { data, width, height };
};

/** Runs the match on the host's active document and commits the layers. */
export async function runShotMatch(host: ShotMatchHost, args: ShotMatchArgs) {
  const d = host.doc;
  if (!d) throw new Error('Kein Dokument geöffnet (photo_open oder photo_new_document).');
  const strength = Math.min(1, Math.max(0, args.strength ?? 1));
  // Re-running replaces the previous Shot-Match layers; they are left out of the analysis.
  const removed = d.layers.filter((layer) => layer.kind === 'adjustment' && isShotMatchLayerName(layer.name));
  const base: PhotoDoc = { ...d, layers: d.layers.filter((layer) => !removed.includes(layer)) };
  if (!base.layers.some((layer) => layer.kind !== 'adjustment')) throw new Error('Das Dokument hat keine Bildebene.');

  let reference: Pixels;
  let referenceName = args.referenceName || 'Referenz';
  if (args.documentId) {
    const other = host.otherDocs.find((entry) => entry.id === args.documentId);
    if (!other) throw new Error(`Dokument ${args.documentId} ist nicht geöffnet.`);
    reference = pixelsOf(await host.flatten(other.doc, ANALYSIS_SIDE));
    referenceName = other.name;
  } else if (args.url) {
    const img = await loadImage(args.url);
    reference = pixelsOf(img);
  } else {
    throw new Error('Referenz fehlt (Bild-URL, Datei oder offenes Dokument).');
  }
  const target = pixelsOf(await host.flatten(base, ANALYSIS_SIDE));
  const result = computeShotMatch(target, reference, strength);

  const layers: Layer[] = [
    makeAdjustmentLayer(host.newId('A'), SHOT_MATCH_LAYER_NAMES.curves, result.curves),
    makeAdjustmentLayer(host.newId('A'), SHOT_MATCH_LAYER_NAMES.colorBalance, result.colorBalance),
    makeAdjustmentLayer(host.newId('A'), SHOT_MATCH_LAYER_NAMES.hueSaturation, result.hueSaturation),
  ];
  host.commit({ ...base, layers: [...base.layers, ...layers], activeLayerId: layers[layers.length - 1].id }, `Shot-Match (${referenceName})`);
  host.say(`Shot-Match an „${referenceName}“ angeglichen (${Math.round(strength * 100)} %): ${layers.length} Korrekturebenen oben im Stapel.`);
  return { result, layerIds: layers.map((layer) => layer.id), replacedLayerIds: removed.map((layer) => layer.id), referenceName };
}

const fmtCast = (c: [number, number, number]) => c.map((v) => (v > 0 ? `+${v}` : `${v}`)).join(' / ');

const ShotMatchPanel: React.FC<{ host: ShotMatchHost }> = ({ host }) => {
  const hostRef = useRef(host);
  hostRef.current = host;
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState<{ kind: 'url'; url: string; name: string } | { kind: 'doc'; id: string; name: string } | null>(null);
  const [strength, setStrength] = useState(100);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<ShotMatchResult | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(SHOT_MATCH_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(SHOT_MATCH_OPEN_EVENT, onOpen);
  }, []);

  useEffect(() => registerLiveCommand(SHOT_MATCH_LIVE, async (args) => {
    const out = await runShotMatch(hostRef.current, args as ShotMatchArgs);
    setLast(out.result);
    return out;
  }), []);

  // A reference document that was closed disappears from the choice.
  const refDocGone = ref?.kind === 'doc' && !host.otherDocs.some((entry) => entry.id === ref.id);
  useEffect(() => { if (refDocGone) setRef(null); }, [refDocGone]);

  if (!open) return null;

  const pickFile = (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    if (ref?.kind === 'url' && ref.url.startsWith('blob:')) URL.revokeObjectURL(ref.url);
    setRef({ kind: 'url', url: URL.createObjectURL(file), name: file.name });
    setError(null);
  };

  const run = async () => {
    if (!ref) return;
    setRunning(true);
    setError(null);
    try {
      const out = await runShotMatch(hostRef.current, ref.kind === 'doc'
        ? { documentId: ref.id, strength: strength / 100 }
        : { url: ref.url, referenceName: ref.name, strength: strength / 100 });
      setLast(out.result);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      className={`psx-shotmatch${dragOver ? ' psx-shotmatch--drop' : ''}`}
      onPointerDown={(e) => e.stopPropagation()}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); setDragOver(true); } }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); pickFile(e.dataTransfer.files[0]); } setDragOver(false); }}
      data-automation-id="photo.shotmatch"
    >
      <div className="psx-shotmatch__head">
        <Wand2 size={14} />
        <strong>Shot-Matcher</strong>
        <span className="psx-shotmatch__sub">Grading an Referenz angleichen · lokal, kostenlos</span>
        <button type="button" className="psx-shotmatch__close" onClick={() => setOpen(false)} aria-label="Shot-Matcher schließen"><X size={14} /></button>
      </div>
      <div className="psx-shotmatch__body">
        <div className="psx-shotmatch__label">Referenz</div>
        <div className="psx-shotmatch__ref">
          {ref?.kind === 'url' ? <img src={ref.url} alt="" className="psx-shotmatch__thumb" /> : <div className="psx-shotmatch__thumb psx-shotmatch__thumb--empty">{ref ? 'Dok.' : 'Bild hierher ziehen'}</div>}
          <div className="psx-shotmatch__refside">
            <div className="psx-shotmatch__refname" title={ref?.name}>{ref?.name ?? 'Keine Referenz gewählt'}</div>
            <button type="button" className="psx-btn" onClick={() => fileRef.current?.click()} data-automation-id="photo.shotmatch.file"><FolderOpen size={12} /> Datei …</button>
            {host.otherDocs.length > 0 && (
              <select
                className="psx-input psx-shotmatch__select"
                value={ref?.kind === 'doc' ? ref.id : ''}
                onChange={(e) => {
                  const entry = host.otherDocs.find((other) => other.id === e.target.value);
                  if (entry) { setRef({ kind: 'doc', id: entry.id, name: entry.name }); setError(null); }
                }}
                data-automation-id="photo.shotmatch.doc"
              >
                <option value="">Offenes Dokument …</option>
                {host.otherDocs.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
              </select>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        <label className="psx-shotmatch__label psx-shotmatch__strength">
          Stärke
          <input type="range" min={0} max={100} value={strength} onChange={(e) => setStrength(Number(e.target.value))} data-automation-id="photo.shotmatch.strength" />
          <span>{strength} %</span>
        </label>
        <button type="button" className="psx-btn psx-btn--primary psx-btn--block" disabled={!ref || !host.doc || running} onClick={() => void run()} data-automation-id="photo.shotmatch.run">
          {running ? <><span className="psx-spinner" /> gleicht an …</> : 'Angleichen'}
        </button>
        <p className="psx-shotmatch__hint">Legt drei Korrekturebenen oben in den Stapel (Kurve, Farbbalance, Sättigung). Sie bleiben editierbar; erneutes Angleichen ersetzt sie.</p>
        {error && <div className="psx-shotmatch__error">{error}</div>}
        {last && (
          <table className="psx-shotmatch__stats">
            <thead><tr><th /><th>vorher</th><th>Referenz</th><th>nachher</th></tr></thead>
            <tbody>
              <tr><td>Mittl. Helligkeit</td><td>{last.stats.target.meanLuma}</td><td>{last.stats.reference.meanLuma}</td><td>{last.stats.matched.meanLuma}</td></tr>
              <tr><td>Schwarz / Weiß</td><td>{last.stats.target.quantiles[0]} / {last.stats.target.quantiles[8]}</td><td>{last.stats.reference.quantiles[0]} / {last.stats.reference.quantiles[8]}</td><td>{last.stats.matched.quantiles[0]} / {last.stats.matched.quantiles[8]}</td></tr>
              <tr><td>Stich Mitten R/G/B</td><td>{fmtCast(last.stats.target.cast[1])}</td><td>{fmtCast(last.stats.reference.cast[1])}</td><td>{fmtCast(last.stats.matched.cast[1])}</td></tr>
              <tr><td>Sättigung</td><td>{last.stats.target.saturation}</td><td>{last.stats.reference.saturation}</td><td>{last.stats.matched.saturation}</td></tr>
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export default ShotMatchPanel;
