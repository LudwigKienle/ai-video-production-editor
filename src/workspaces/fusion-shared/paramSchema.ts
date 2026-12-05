/**
 * Inspector schema for the built-in node params (compModel NODE_DEFAULTS).
 * Fusion inspector and Nuke properties bin render the same controls from it.
 * Labels are German UI text; keys are the stored param ids.
 */
import type { CompNodeType } from './compModel.ts';

export type ParamControl =
  | { key: string; label: string; kind: 'number'; min: number; max: number; step: number; keyframable: boolean; unit?: string }
  | { key: string; label: string; kind: 'color' }
  | { key: string; label: string; kind: 'text'; multiline?: boolean }
  | { key: string; label: string; kind: 'select'; options: { value: string; label: string }[] }
  | { key: string; label: string; kind: 'bool' };

const n = (key: string, label: string, min: number, max: number, step: number, unit?: string): ParamControl => ({ key, label, kind: 'number', min, max, step, keyframable: true, unit });

export const BLEND_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'screen', label: 'Negativ multiplizieren (Screen)' },
  { value: 'multiply', label: 'Multiplizieren' },
  { value: 'overlay', label: 'Ineinanderkopieren (Overlay)' },
  { value: 'soft-light', label: 'Weiches Licht' },
  { value: 'add', label: 'Addieren' },
  { value: 'lighten', label: 'Aufhellen' },
  { value: 'darken', label: 'Abdunkeln' },
  { value: 'difference', label: 'Differenz' },
];

export const FONT_OPTIONS = ['Inter', 'Helvetica', 'Arial', 'Georgia', 'Times New Roman', 'Courier New', 'IBM Plex Mono'].map((font) => ({ value: font, label: font }));

export const FONT3D_OPTIONS = [
  { value: 'helvetiker_bold', label: 'Helvetiker Bold' },
  { value: 'helvetiker_regular', label: 'Helvetiker' },
  { value: 'optimer_bold', label: 'Optimer Bold' },
  { value: 'optimer_regular', label: 'Optimer' },
  { value: 'gentilis_bold', label: 'Gentilis Bold' },
  { value: 'gentilis_regular', label: 'Gentilis' },
];

const TRANSFORM3D: ParamControl[] = [
  n('px', 'Position X', -1000, 1000, 0.01),
  n('py', 'Position Y', -1000, 1000, 0.01),
  n('pz', 'Position Z', -1000, 1000, 0.01),
  n('rx', 'Drehung X', -720, 720, 0.1, '°'),
  n('ry', 'Drehung Y', -720, 720, 0.1, '°'),
  n('rz', 'Drehung Z', -720, 720, 0.1, '°'),
  n('scale', 'Skalierung', 0, 100, 0.01),
];

export const PARAM_SCHEMA: Record<CompNodeType, ParamControl[]> = {
  media: [n('opacity', 'Deckkraft', 0, 1, 0.01)],
  solid: [{ key: 'color', label: 'Farbe', kind: 'color' }, n('opacity', 'Deckkraft', 0, 1, 0.01)],
  text: [
    { key: 'text', label: 'Text', kind: 'text', multiline: true },
    { key: 'font', label: 'Schrift', kind: 'select', options: FONT_OPTIONS },
    n('size', 'Größe', 4, 600, 1, 'px'),
    { key: 'color', label: 'Farbe', kind: 'color' },
    n('opacity', 'Deckkraft', 0, 1, 0.01),
  ],
  transform: [
    n('x', 'Position X', -4000, 4000, 1, 'px'),
    n('y', 'Position Y', -4000, 4000, 1, 'px'),
    n('scale', 'Größe', 0, 10, 0.01),
    n('rotation', 'Drehung', -720, 720, 0.1, '°'),
    n('anchorX', 'Ankerpunkt X', -4000, 4000, 1, 'px'),
    n('anchorY', 'Ankerpunkt Y', -4000, 4000, 1, 'px'),
    n('opacity', 'Deckkraft', 0, 1, 0.01),
  ],
  merge: [{ key: 'blend', label: 'Mischmodus', kind: 'select', options: BLEND_OPTIONS }, n('opacity', 'Deckkraft (Mix)', 0, 1, 0.01)],
  fx: [],
  mask: [
    {
      key: 'shape',
      label: 'Form',
      kind: 'select',
      options: [
        { value: 'ellipse', label: 'Ellipse' },
        { value: 'rectangle', label: 'Rechteck' },
      ],
    },
    n('cx', 'Mitte X', -1, 2, 0.001),
    n('cy', 'Mitte Y', -1, 2, 0.001),
    n('w', 'Breite', 0, 3, 0.001),
    n('h', 'Höhe', 0, 3, 0.001),
    n('feather', 'Weiche Kante', 0, 0.5, 0.001),
    { key: 'invert', label: 'Umkehren', kind: 'bool' },
  ],
  output: [],
  text3d: [
    { key: 'text', label: 'Text', kind: 'text', multiline: true },
    { key: 'font', label: 'Schrift (eingebaut)', kind: 'select', options: FONT3D_OPTIONS },
    { key: 'fontFile', label: 'Schriftdatei (.ttf/.otf, Pfad)', kind: 'text' },
    n('size', 'Größe', 0.01, 20, 0.01),
    n('extrude', 'Extrusion (Tiefe)', 0, 5, 0.005),
    n('bevel', 'Fase', 0, 0.5, 0.001),
    n('bevelSegments', 'Fasen-Segmente', 1, 12, 1),
    n('curveSegments', 'Kurven-Segmente', 1, 48, 1),
    n('letterSpacing', 'Laufweite', -0.5, 2, 0.005),
    { key: 'color', label: 'Farbe', kind: 'color' },
    n('metalness', 'Metallisch', 0, 1, 0.01),
    n('roughness', 'Rauheit', 0, 1, 0.01),
    { key: 'emissive', label: 'Leuchtfarbe', kind: 'color' },
    n('emissiveIntensity', 'Leuchtstärke', 0, 20, 0.01),
    ...TRANSFORM3D,
    n('opacity', 'Deckkraft', 0, 1, 0.01),
  ],
  card3d: [n('width', 'Breite (Einheiten)', 0.01, 100, 0.01), ...TRANSFORM3D, n('opacity', 'Deckkraft', 0, 1, 0.01), { key: 'unlit', label: 'Unbeleuchtet (Bild 1:1)', kind: 'bool' }],
  camera3d: [
    n('px', 'Position X', -1000, 1000, 0.01),
    n('py', 'Position Y', -1000, 1000, 0.01),
    n('pz', 'Position Z', -1000, 1000, 0.01),
    n('rx', 'Neigen (Tilt)', -180, 180, 0.1, '°'),
    n('ry', 'Schwenken (Pan)', -180, 180, 0.1, '°'),
    n('rz', 'Rollen', -180, 180, 0.1, '°'),
    n('fov', 'Bildwinkel vertikal', 1, 170, 0.1, '°'),
    n('near', 'Near Clip', 0.001, 100, 0.001),
    n('far', 'Far Clip', 1, 100000, 1),
  ],
  depth: [
    {
      key: 'engine',
      label: 'Verfahren',
      kind: 'select',
      options: [
        { value: 'depth-anything-v2-small', label: 'Depth Anything V2 Small (lokal)' },
        { value: 'gradient', label: 'Verlauf (ohne Modell)' },
      ],
    },
    {
      key: 'mode',
      label: 'Berechnung',
      kind: 'select',
      options: [
        { value: 'frame', label: 'Jedes Bild' },
        { value: 'still', label: 'Einmal (ruhige Kamera)' },
      ],
    },
    { key: 'resolution', label: 'Auflösung', kind: 'select', options: [{ value: '364', label: '364' }, { value: '518', label: '518 (Standard)' }, { value: '756', label: '756' }, { value: '1036', label: '1036' }] },
    { key: 'invert', label: 'Umkehren', kind: 'bool' },
    n('blur', 'Weichzeichnen', 0, 50, 0.1, 'px'),
  ],
  render3d: [
    {
      key: 'output',
      label: 'Ausgabe',
      kind: 'select',
      options: [
        { value: 'comp', label: 'Komposit (Plate + 3D)' },
        { value: 'objects', label: 'Nur 3D-Objekte (mit Holdout)' },
        { value: 'depth', label: 'Tiefe (Kontrolle)' },
        { value: 'plate', label: 'Nur Plate' },
      ],
    },
    {
      key: 'plateMode',
      label: 'Plate',
      kind: 'select',
      options: [
        { value: 'screen', label: 'Bildschirm (fix)' },
        { value: 'displaced', label: 'Tiefen-Displacement (Parallaxe)' },
        { value: 'points', label: 'Punktwolke' },
      ],
    },
    { key: 'occlusion', label: 'Tiefen-Okklusion', kind: 'bool' },
    {
      key: 'depthEncoding',
      label: 'Tiefenkodierung',
      kind: 'select',
      options: [
        { value: 'disparity', label: 'Disparität (Depth Anything, weiß = nah)' },
        { value: 'linear', label: 'Linear (Z-Pass, weiß = nah)' },
      ],
    },
    n('depthNear', 'Tiefe nah (Einheiten)', 0.01, 1000, 0.01),
    n('depthFar', 'Tiefe fern (Einheiten)', 0.1, 100000, 0.1),
    n('softness', 'Kantenweichheit', 0, 10, 0.01),
    n('meshDetail', 'Mesh-Auflösung', 16, 1024, 1),
    n('pointSize', 'Punktgröße', 0.5, 32, 0.1, 'px'),
    n('keyIntensity', 'Führungslicht', 0, 20, 0.01),
    n('keyAzimuth', 'Licht Richtung', -180, 180, 0.5, '°'),
    n('keyElevation', 'Licht Höhe', -90, 90, 0.5, '°'),
    { key: 'keyColor', label: 'Lichtfarbe', kind: 'color' },
    n('ambient', 'Umgebungslicht', 0, 5, 0.01),
    n('rimIntensity', 'Kantenlicht', 0, 20, 0.01),
  ],
  // nk nodes render their knobs from the op registry (nk/registry.ts).
  nk: [],
};

export const clampNumber = (value: number, min: number, max: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min);
