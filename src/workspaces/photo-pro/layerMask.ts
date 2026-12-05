/**
 * Ebenenmasken (nicht destruktiv, wie in Photoshop): Canvas-Operationen.
 *
 * Eine Ebenenmaske ist ein Canvas in Ebenengröße (ebenenlokal, x/y der Ebene),
 * weiß auf transparent wie die Auswahl-Masken: Alpha = Sichtbarkeit. Die
 * Auswahl liegt in Dokumentkoordinaten; hier wird sie in den Ebenenraum
 * verschoben. Alle Funktionen geben neue Canvases zurück (copy-on-write).
 */
import { ctx2d, featherMask, fullMask, invertMask, makeCanvas } from './canvasOps.ts';
import { morphMask } from './selectionOps.ts';

/** Befehle für Ebenenmasken (Ebenen-Bedienfeld, Menü, MCP photo_layer_mask). */
export const LAYER_MASK_ACTIONS = [
  'add', 'from_selection', 'add_selection', 'subtract_selection', 'intersect_selection',
  'reveal_all', 'hide_all', 'invert', 'grow', 'feather', 'enable', 'disable', 'toggle', 'apply', 'delete',
] as const;
export type LayerMaskAction = typeof LAYER_MASK_ACTIONS[number];

/** Protokoll-Beschriftung (deutsch) eines Masken-Befehls. */
export function layerMaskLabel(action: LayerMaskAction, amount = 0) {
  switch (action) {
    case 'add': return 'Ebenenmaske hinzufügen';
    case 'from_selection': return 'Ebenenmaske aus Auswahl';
    case 'add_selection': return 'Auswahl zur Ebenenmaske hinzufügen';
    case 'subtract_selection': return 'Auswahl von Ebenenmaske abziehen';
    case 'intersect_selection': return 'Ebenenmaske mit Auswahl schneiden';
    case 'reveal_all': return 'Ebenenmaske: Alles einblenden';
    case 'hide_all': return 'Ebenenmaske: Alles ausblenden';
    case 'invert': return 'Ebenenmaske umkehren';
    case 'grow': return amount < 0 ? 'Ebenenmaske verkleinern' : 'Ebenenmaske erweitern';
    case 'feather': return 'Ebenenmaske weichzeichnen';
    case 'enable': return 'Ebenenmaske aktivieren';
    case 'disable': return 'Ebenenmaske deaktivieren';
    case 'toggle': return 'Ebenenmaske ein/aus';
    case 'apply': return 'Ebenenmaske anwenden';
    case 'delete': return 'Ebenenmaske löschen';
    default: return 'Ebenenmaske';
  }
}

/** Welche Auswahl-Verrechnung ein Befehl braucht (null = keiner). */
export const selectionCombineFor = (action: LayerMaskAction): MaskCombine | null =>
  action === 'from_selection' ? 'replace'
    : action === 'add_selection' ? 'add'
      : action === 'subtract_selection' ? 'subtract'
        : action === 'intersect_selection' ? 'intersect'
          : null;

/**
 * Maske um `amount` px erweitern (> 0) oder verkleinern (< 0) – so lässt sich
 * eine Füllung nachträglich größer oder kleiner zeigen.
 */
export function growLayerMask(mask: HTMLCanvasElement, amount: number) {
  const r = Math.max(-200, Math.min(200, Math.round(amount)));
  if (!r) return cloneSized(mask, mask.width, mask.height);
  const data = ctx2d(mask, true).getImageData(0, 0, mask.width, mask.height);
  const alpha = new Uint8ClampedArray(mask.width * mask.height);
  for (let i = 0; i < alpha.length; i += 1) alpha[i] = data.data[i * 4 + 3];
  const next = morphMask(alpha, mask.width, mask.height, r);
  for (let i = 0; i < next.length; i += 1) {
    data.data[i * 4] = 255; data.data[i * 4 + 1] = 255; data.data[i * 4 + 2] = 255; data.data[i * 4 + 3] = next[i];
  }
  const out = makeCanvas(mask.width, mask.height);
  ctx2d(out).putImageData(data, 0, 0);
  return out;
}

/** Position und Größe einer Pixelebene im Dokument. */
export type LayerBox = { x: number; y: number; width: number; height: number };

/**
 * Wie eine Auswahl mit einer bestehenden Maske verrechnet wird:
 * - replace: Maske = Auswahl
 * - add: Auswahl einblenden (Vereinigung)
 * - subtract: Auswahl ausblenden
 * - intersect: nur die Schnittmenge bleibt sichtbar
 */
export type MaskCombine = 'replace' | 'add' | 'subtract' | 'intersect';

export const MASK_COMBINES: MaskCombine[] = ['replace', 'add', 'subtract', 'intersect'];

/** Maske, die die ganze Ebene zeigt ("Alles einblenden"). */
export const revealAllMask = (width: number, height: number) => fullMask(width, height);

/** Maske, die die ganze Ebene verbirgt ("Alles ausblenden"). */
export const hideAllMask = (width: number, height: number) => makeCanvas(width, height);

/**
 * Auswahl (Dokumentraum) → Maske im Ebenenraum. Ohne Auswahl: alles sichtbar.
 * `feather` weicht die Kante in Pixeln auf.
 */
export function selectionToLayerMask(selection: HTMLCanvasElement | null | undefined, layer: LayerBox, feather = 0) {
  if (!selection) return revealAllMask(layer.width, layer.height);
  const mask = makeCanvas(layer.width, layer.height);
  const ctx = ctx2d(mask);
  if (feather > 0) ctx.filter = `blur(${feather}px)`;
  ctx.drawImage(selection, -Math.round(layer.x), -Math.round(layer.y));
  return mask;
}

/**
 * Verrechnet die Auswahl mit der Maske `current`. Ohne bisherige Maske gilt die
 * Ebene als ganz sichtbar; nur `add` startet dann leer, damit "Auswahl zur Maske
 * hinzufügen" auf einer Ebene ohne Maske genau die Auswahl einblendet.
 */
export function combineLayerMask(
  current: HTMLCanvasElement | null | undefined,
  selection: HTMLCanvasElement | null | undefined,
  layer: LayerBox,
  mode: MaskCombine,
  feather = 0,
) {
  const shaped = selectionToLayerMask(selection, layer, feather);
  if (mode === 'replace' || (mode === 'add' && !current)) return shaped;
  const out = current ? cloneSized(current, layer.width, layer.height) : revealAllMask(layer.width, layer.height);
  const ctx = ctx2d(out);
  ctx.globalCompositeOperation = mode === 'add' ? 'source-over' : mode === 'subtract' ? 'destination-out' : 'destination-in';
  ctx.drawImage(shaped, 0, 0);
  return out;
}

/** Kopie von `source` in genau `width`×`height` (skaliert, falls nötig). */
export function cloneSized(source: HTMLCanvasElement, width: number, height: number) {
  const out = makeCanvas(width, height);
  const ctx = ctx2d(out);
  if (source.width === out.width && source.height === out.height) ctx.drawImage(source, 0, 0);
  else ctx.drawImage(source, 0, 0, out.width, out.height);
  return out;
}

/** Maske umkehren (sichtbar ↔ verborgen). */
export const invertLayerMask = (mask: HTMLCanvasElement) => invertMask(mask);

/** Maske weichzeichnen. */
export const featherLayerMask = (mask: HTMLCanvasElement, radius: number) => (radius > 0 ? featherMask(mask, radius) : cloneSized(mask, mask.width, mask.height));

/**
 * "Maske anwenden": brennt die Maske in die Ebenenpixel (verborgene Pixel
 * werden transparent). Danach hat die Ebene keine Maske mehr.
 */
export function applyMaskToPixels(source: CanvasImageSource & { width: number; height: number }, mask: HTMLCanvasElement) {
  const out = makeCanvas(source.width, source.height);
  const ctx = ctx2d(out);
  ctx.drawImage(source, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0, out.width, out.height);
  return out;
}

/**
 * Zeichnet `source` mit Maske nach `target` (wird auf `width`×`height` gesetzt)
 * – für den Compositor. `target` wird wiederverwendet, damit pro Frame kein
 * neuer Canvas entsteht.
 */
export function drawMasked(
  target: HTMLCanvasElement,
  source: CanvasImageSource,
  mask: CanvasImageSource,
  width: number,
  height: number,
  smoothing: ImageSmoothingQuality = 'high',
) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (target.width !== w) target.width = w;
  if (target.height !== h) target.height = h;
  const ctx = ctx2d(target);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'copy';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = smoothing;
  ctx.drawImage(source, 0, 0, w, h);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0, w, h);
  ctx.restore();
  return target;
}

/**
 * Anteil sichtbarer Fläche (0…1, Mittel der Alphawerte), auf höchstens
 * `maxSide` px verkleinert gemessen – Rückmeldung für MCP-Befehle.
 */
export function maskCoverage(mask: HTMLCanvasElement, maxSide = 256) {
  const scale = Math.min(1, maxSide / Math.max(mask.width, mask.height));
  const w = Math.max(1, Math.round(mask.width * scale));
  const h = Math.max(1, Math.round(mask.height * scale));
  const small = makeCanvas(w, h);
  const ctx = ctx2d(small, true);
  ctx.drawImage(mask, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  let sum = 0;
  for (let i = 3; i < data.length; i += 4) sum += data[i];
  return sum / (255 * w * h);
}

/** Masken-Miniatur: Schwarz = verborgen, Weiß = sichtbar (wie Photoshop). */
export function drawMaskThumb(target: HTMLCanvasElement, mask: CanvasImageSource & { width: number; height: number }, size: number) {
  const scale = Math.min(size / mask.width, size / mask.height);
  target.width = Math.max(1, Math.round(mask.width * scale));
  target.height = Math.max(1, Math.round(mask.height * scale));
  const ctx = ctx2d(target);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, target.width, target.height);
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(mask, 0, 0, target.width, target.height);
  return target;
}

/**
 * Pinselmodus auf der Maske aus der Vordergrundfarbe: hell malt ein
 * (Weiß = hinzufügen), dunkel malt aus (Schwarz = entfernen). Der Radiergummi
 * kehrt das um.
 */
export function maskPaintMode(foreground: string, eraser = false): 'add' | 'erase' {
  const hex = foreground.trim().replace(/^#/, '');
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6);
  const n = Number.parseInt(full, 16);
  const luma = Number.isFinite(n) ? (((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) : 255;
  const add = luma >= 127.5;
  return add !== eraser ? 'add' : 'erase';
}
