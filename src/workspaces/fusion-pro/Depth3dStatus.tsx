/**
 * Inspector status line for the DepthMap node (model download, backend,
 * timing, errors) and a hint line for the 3D nodes.
 */
import React, { useEffect, useState } from 'react';
import type { CompNode, Composition } from '../fusion-shared/compModel';
import { onCompInvalidate } from '../fusion-shared/compAsync';
import { DEPTH_MODEL, getDepthStatus, onDepthStatus, prepareDepthModel } from '../fusion-shared/depthEstimator';
import { clearDepthCache, depthNodeState } from '../fusion-shared/depthNode';

const HINTS: Partial<Record<CompNode['type'], string>> = {
  text3d: 'Text3D an einen Renderer3D (Objekt-Eingang) anschließen. Schriftdatei: Pfad zu .ttf/.otf, z. B. ~/Library/Fonts/… (voller Pfad).',
  card3d: 'Bildebene im 3D-Raum: Eingang = beliebiger 2D-Zweig, Ausgang an einen Objekt-Eingang des Renderer3D.',
  camera3d: 'Kamera an den Kamera-Eingang des Renderer3D. Bei „Tiefen-Displacement“ projiziert die Grundstellung (ohne Keyframes) die Plate.',
  render3d: 'Plate → Hintergrund, DepthMap → Tiefe. Okklusion: Objekte verschwinden, wo die Plate näher ist. Tiefe nah/fern auf die Szene abstimmen (Ausgabe „Tiefe“ zur Kontrolle).',
};

export const Node3dHint: React.FC<{ node: CompNode }> = ({ node }) => (HINTS[node.type] ? <p className="pe-hint">{HINTS[node.type]}</p> : null);

export const DepthStatusPanel: React.FC<{ comp: Composition; node: CompNode; time: number; automationId: string }> = ({ comp, node, time, automationId }) => {
  const [status, setStatus] = useState(getDepthStatus);
  const [, setTick] = useState(0);
  useEffect(() => onDepthStatus(setStatus), []);
  useEffect(() => onCompInvalidate(() => setTick((value) => value + 1)), []);
  const state = depthNodeState(comp, node, time);
  const mb = Math.round(DEPTH_MODEL.bytes / 1e6);
  let text: string;
  if (state.engine === 'gradient') text = 'Verlauf – kein Modell nötig.';
  else if (status.state === 'downloading') text = `Lade Modell (${mb} MB, einmalig, kostenlos) … ${Math.round(status.progress * 100)} %`;
  else if (status.state === 'loading') text = 'Initialisiere Modell …';
  else if (state.error) text = `Fehler: ${state.error}`;
  else if (state.computing) text = 'Berechne Tiefe …';
  else if (state.ready) text = `Bereit (${status.backend ?? '–'}${status.lastInferenceMs ? `, ${status.lastInferenceMs} ms/Bild` : ''}).`;
  else text = `${DEPTH_MODEL.label}, lokal. Wird bei Bedarf geladen (${mb} MB einmalig).`;
  return (
    <div className="pe-group" data-automation-id={`${automationId}-depth-status`}>
      <div className="pe-group__title">Tiefenschätzung</div>
      <p className="pe-hint">{text}</p>
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="pe-select" onClick={() => void prepareDepthModel().catch(() => undefined)} data-automation-id={`${automationId}-depth-prepare`}>
          Modell laden
        </button>
        <button type="button" className="pe-select" onClick={() => clearDepthCache(node.id)} data-automation-id={`${automationId}-depth-clear`}>
          Neu berechnen
        </button>
      </div>
    </div>
  );
};
