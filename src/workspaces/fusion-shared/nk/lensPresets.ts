/**
 * Lens looks for the Lens node: a built-in library (own values) plus
 * presets imported at runtime from a local folder of lens-preset JSON files
 * (for example a Glass for Nuke installation). Imported files are read on
 * the user's machine only; nothing from them ships with the app.
 */
import type { NkPreset } from './types.ts';

type P = Record<string, number | string | boolean>;

const vec3 = (key: string, [r, g, b]: [number, number, number]): P => ({ [`${key}_r`]: r, [`${key}_g`]: g, [`${key}_b`]: b });

const look = (id: string, label: string, description: string, params: P): NkPreset => ({ id, label, description, source: 'builtin', params });

/** Anamorphic base: oval bokeh, horizontal CA, blue streak, slight barrel. */
const ANA: P = { bokehSqueeze: 0.62, distSqueeze: 1.6, caAniso: 1.6, k1: -0.03, k2: 0.004, streak: 0.6, flare: 0.5, ...vec3('streakTint', [0.3, 0.55, 1.4]) };

export const BUILTIN_LENS_PRESETS: NkPreset[] = [
  look('neutral', 'Neutral', 'Fast perfekte moderne Optik: nur ein Hauch Vignette.', { vignette: 0.15, vignetteFalloff: 0.4 }),
  look('clean-prime', 'Clean Modern Prime', 'Scharf, kontrastreich, 9 runde Lamellen, kaum Fehler.', { blades: 9, roundness: 0.85, catEye: 0.15, ca: 0.3, vignette: 0.22, vignetteFalloff: 0.35, flare: 0.15, ...vec3('coating', [0.55, 1, 0.7]) }),
  look('warm-classic', 'Warm Classic Prime', 'Weich zeichnende, warme Festbrennweite mit sanftem Glow und runden Bokeh.', { blades: 8, roundness: 0.7, catEye: 0.35, bloom: 0.25, bloomSize: 10, diffusion: 0.12, ...vec3('diffusionTint', [1.08, 1, 0.9]), halation: 0.25, vignette: 0.3, ca: 0.6, flare: 0.35, ...vec3('coating', [1.1, 0.8, 0.5]) }),
  look('swirl-vintage', 'Swirl Vintage 58', 'Osteuropäisches Vintage-Glas: Wirbel-Bokeh, starkes Katzenauge, Farbsäume.', { blades: 8, roundness: 0.2, catEye: 0.7, swirl: 0.85, fieldCurvature: 0.35, ca: 1.4, axialCA: 0.08, bloom: 0.35, vignette: 0.45, vignetteFalloff: 0.7, flare: 0.8, ghosts: 6, ...vec3('coating', [1, 0.75, 0.45]) }),
  look('petzval-dream', 'Petzval Dream', 'Scharfe Mitte, wirbelnder Rand, kräftige Bildfeldwölbung.', { blades: 0, roundness: 1, catEye: 0.55, swirl: 1.2, fieldCurvature: 0.8, bloom: 0.45, bloomSize: 14, vignette: 0.55, vignetteFalloff: 0.9, ca: 1, axialCA: 0.1 }),
  look('triplet-cheap', 'Cheap Triplet', 'Drei-Linser: weich, harte Säume, sechseckige Bokeh, viel Flare.', { blades: 6, roundness: 0, catEye: 0.5, fieldCurvature: 0.5, ca: 2.2, axialCA: 0.12, bloom: 0.4, vignette: 0.5, flare: 1.1, ghosts: 7, flareChroma: 1.2, ...vec3('coating', [1, 0.85, 0.55]) }),
  look('apo-clinical', 'Apo Clinical', 'Apochromatisch: keine Farbfehler, maximal neutral und knackig.', { blades: 11, roundness: 0.95, catEye: 0.1, ca: 0, axialCA: 0, vignette: 0.12, vignetteFalloff: 0.3, flare: 0.08 }),
  look('fast-fifty', 'Fast Fifty f/1.2', 'Offenblendige Lichtstärke: Schleier, Katzenauge, cremige Bokeh.', { blades: 9, roundness: 0.75, catEye: 0.55, bloom: 0.5, bloomSize: 9, axialCA: 0.07, ca: 0.6, vignette: 0.45, vignetteFalloff: 0.8, bokehGain: 0.9 }),
  look('portrait-tele', 'Portrait Tele 85', 'Leicht kissenförmig, sauberes Bokeh, zarte Diffusion für Haut.', { k1: 0.01, blades: 9, roundness: 0.9, catEye: 0.25, diffusion: 0.15, diffusionSize: 35, vignette: 0.2, ca: 0.3 }),
  look('long-tele', 'Long Tele 200', 'Lange Brennweite: Kissenverzeichnung, verdichtete Hintergründe, wenig Vignette.', { k1: 0.02, blades: 9, roundness: 0.8, catEye: 0.1, ca: 0.9, vignette: 0.12, vignetteFalloff: 0.2 }),
  look('wide-retrofocus', 'Retrofocus Wide 28', 'Weitwinkel mit Tonne, Farbquerfehler in den Ecken, Randunschärfe.', { k1: -0.08, k2: 0.012, ca: 1.6, fieldCurvature: 0.4, vignette: 0.5, vignetteFalloff: 1, mechVignette: 0.1, blades: 6, roundness: 0.3 }),
  look('zoom-70s', '70s Cine Zoom', 'Alter Zoom: weich, warm, viele Geister, deutliches Atmen.', { k1: -0.025, breathing: 1, bloom: 0.3, diffusion: 0.15, ...vec3('diffusionTint', [1.05, 1, 0.92]), ca: 1.2, flare: 1.4, ghosts: 9, dispersal: 0.25, halo: 0.6, vignette: 0.35, grain: 0.6 }),
  look('modern-zoom', 'Modern Cine Zoom', 'Moderner Cine-Zoom: sauber, minimal Tonne, kontrolliertes Flare.', { k1: -0.012, breathing: 0.15, blades: 9, roundness: 0.8, ca: 0.4, vignette: 0.2, flare: 0.25 }),
  look('mist-quarter', 'Mist 1/4', 'Leichter Diffusionsfilter: Lichter blühen, Haut wird glatter.', { diffusion: 0.3, diffusionSize: 40, blackLift: 0.35, vignette: 0.2 }),
  look('mist-half', 'Mist 1/2', 'Kräftiger Diffusionsfilter: deutlicher Schleier, flacher Kontrast.', { diffusion: 0.6, diffusionSize: 55, blackLift: 0.6, vignette: 0.2 }),
  look('satin-black', 'Black Satin', 'Diffusion ohne Schwarzanhebung: Glow in den Lichtern, Schwärzen bleiben satt.', { diffusion: 0.45, diffusionSize: 30, blackLift: 0, vignette: 0.2 }),
  look('glamour-halation', 'Glamour Halation', 'Starker roter Lichthof, warme Diffusion — 80er-Hochglanz.', { halation: 1.4, halationSize: 55, diffusion: 0.35, ...vec3('diffusionTint', [1.1, 0.98, 0.92]), vignette: 0.25 }),
  look('film-35', '35mm Film Stock', 'Korn, Halation und leichte Debayer-Weichheit wie gescannter Negativfilm.', { grain: 1, grainSize: 1.1, halation: 0.6, halationSize: 40, debayer: 0.25, vignette: 0.25 }),
  look('super-16', 'Super 16', 'Grobes Korn, weiche Optik, starke Vignette.', { grain: 1.8, grainSize: 1.8, halation: 0.8, bloom: 0.3, ca: 1, vignette: 0.55, vignetteFalloff: 0.9, debayer: 0.3 }),
  look('night-flare', 'Night Flare', 'Für Nacht und Lichter: auffällige Geister, Halo, Schmutz im Gegenlicht.', { flare: 1.6, flareThreshold: 0.8, ghosts: 8, halo: 1, dirt: 0.35, halation: 0.5, vignette: 0.3 }),
  look('ana-blue', 'Anamorphic Blue Streak', 'Klassisches Anamorph-Look: ovale Bokeh, blaue Streifen, Tonne.', { ...ANA, blades: 11, roundness: 0.8, catEye: 0.3, vignette: 0.35 }),
  look('ana-amber', 'Anamorphic Amber', 'Anamorph mit warmen, bernsteinfarbenen Streifen und Glow.', { ...ANA, ...vec3('streakTint', [1.4, 0.7, 0.25]), ...vec3('coating', [1.2, 0.8, 0.4]), bloom: 0.25, halation: 0.3, vignette: 0.4 }),
  look('ana-vintage', 'Anamorphic Vintage C', '60er-Anamorph: starke Verzeichnung, Wirbel am Rand, viel Flare.', { ...ANA, k1: -0.06, swirl: 0.3, fieldCurvature: 0.5, ca: 1.5, flare: 1, streak: 1, bloom: 0.35, vignette: 0.55, vignetteFalloff: 0.8 }),
  look('ana-modern', 'Anamorphic Modern', 'Sauberes modernes Anamorph: dezente Streifen, wenig Verzeichnung.', { ...ANA, k1: -0.015, streak: 0.35, flare: 0.3, ca: 0.5, vignette: 0.25 }),
  look('dirty-vintage', 'Dirty Vintage', 'Altes Glas mit Schmutz, Schleier und warmem Flare.', { bloom: 0.5, dirt: 0.5, dirtScale: 1.3, flare: 0.9, ...vec3('coating', [1.1, 0.8, 0.5]), ca: 1.4, vignette: 0.5, grain: 0.7 }),
];

// ── Imported presets (runtime only) ─────────────────────────────────────────

let imported: NkPreset[] = [];
const listeners = new Set<() => void>();

export const allLensPresets = (): NkPreset[] => [...BUILTIN_LENS_PRESETS, ...imported];
export const importedLensPresets = () => imported;
export function setImportedLensPresets(list: NkPreset[]) {
  imported = list;
  for (const fn of listeners) fn();
}
export function onLensPresetsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

type Json = Record<string, unknown>;
const num = (o: unknown, path: string, fallback: number): number => {
  let cur: unknown = o;
  for (const key of path.split('.')) {
    if (!cur || typeof cur !== 'object') return fallback;
    cur = (cur as Json)[key];
  }
  return typeof cur === 'number' && Number.isFinite(cur) ? cur : fallback;
};
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Picks the per-focal-length block closest to `focal` (mm) or the middle one. */
function focalBlock(json: Json, focal?: number): Json {
  const byFocal = json.by_focal;
  if (!byFocal || typeof byFocal !== 'object') return {};
  const keys = Object.keys(byFocal as Json)
    .map((k) => ({ k, mm: Number(k) }))
    .filter((e) => Number.isFinite(e.mm))
    .sort((a, b) => a.mm - b.mm);
  if (!keys.length) return {};
  const target = focal ?? keys[Math.floor((keys.length - 1) / 2)].mm;
  const best = keys.reduce((a, b) => (Math.abs(b.mm - target) < Math.abs(a.mm - target) ? b : a));
  return ((byFocal as Json)[best.k] as Json) ?? {};
}

/**
 * Translates a lens-preset JSON (Glass-style schema: finishing.*, by_focal.*)
 * into Lens node knobs. Unknown or missing fields fall back to neutral values.
 */
export function lensPresetFromJson(json: Json, fileName: string, focal?: number): NkPreset | null {
  if (!json || typeof json !== 'object' || !json.finishing) return null;
  const fb = focalBlock(json, focal);
  const fin = json.finishing as Json;
  const anamorphic = String(json.type ?? '').toLowerCase().includes('ana');
  const squeeze = anamorphic ? num(json, 'squeeze', num(fb, 'distortion.squeeze', 2)) : 1;
  const coating = num(fin, 'lensflare.coating', 0.5);
  const halTint = Array.isArray((fin.diffusion as Json | undefined)?.halation_tint) ? ((fin.diffusion as Json).halation_tint as number[]) : null;
  const label = typeof json.name === 'string' && json.name.trim() ? json.name.trim() : fileName.replace(/\.json$/i, '');
  const p: P = {
    // Geometry
    k1: round(num(fb, 'distortion.k1', 0) * 2),
    k2: round(num(fb, 'distortion.k2', 0) * 2),
    distSqueeze: anamorphic ? round(1 + (squeeze - 1) * 0.6) : 1,
    breathing: round(clampN(num(fin, 'breathing.amount', 0) * 1.5, 0, 2)),
    // Aberrations
    ca: round(clampN(num(fb, 'ca.amount', 0) * 1500, 0, 10), 2),
    caAniso: round(anamorphic ? num(fb, 'aberration.ca_aniso', 1.5) : 1, 2),
    bloom: round(clampN(num(fb, 'aberration.spherical', 0) * 1.6, 0, 1.5)),
    // Bokeh
    blades: Math.round(num(fin, 'aperture.blades', 9)),
    roundness: round(clampN(num(fin, 'aperture.roundness', 0.6), -0.3, 1)),
    rotation: round(num(fin, 'aperture.rotation', 0), 1),
    catEye: round(clampN(num(fb, 'defocus.cateye', 0.3), 0, 1)),
    swirl: round(clampN(num(fb, 'aberration.swirl', 0), 0, 1.5)),
    bokehSqueeze: anamorphic ? round(1 / clampN(num(fb, 'defocus.aspect', squeeze), 1, 2.5)) : 1,
    fieldCurvature: round(clampN(num(fb, 'defocus.field_curvature', 0) * 1.5, 0, 1)),
    axialCA: round(clampN(num(fb, 'defocus.axial_ca', 0) * 0.8, 0, 0.4)),
    // Diffusion and halation
    diffusion: round(clampN(num(fin, 'diffusion.amount', 0), 0, 1.5)),
    diffusionSize: round(num(fin, 'diffusion.size', 40), 1),
    blackLift: round(clampN((num(fin, 'diffusion.black_lift', 1) - 1) * 2, 0, 2)),
    halation: round(clampN(num(fin, 'sensor.halation_amount', 0) * 0.6, 0, 3)),
    halationSize: round(num(fin, 'sensor.halation_size', 40), 1),
    ...(halTint && halTint.length >= 3 ? vec3('halationTint', [halTint[0], halTint[1], halTint[2]]) : {}),
    // Flare: low coating values give more and warmer ghosts.
    flare: round(0.15 + (1 - coating) * 0.9),
    ...vec3('coating', coating > 0.5 ? [0.55, 1, 0.75] : [1.1, 0.8, 0.5]),
    streak: anamorphic ? round(0.4 * num(fin, 'flare.bloom_squeeze', 1.3)) : 0,
    // Dirt, vignette, sensor
    dirt: round(clampN(num(fin, 'dirt.amount', 0) * 3, 0, 1)),
    vignette: round(clampN(num(fb, 'vignette.amount', 0) * (0.2 + num(fb, 'vignette.optical', 0.3) * 0.5), 0, 1)),
    vignetteFalloff: round(clampN(num(fb, 'vignette.falloff', 0.4) * 1.4, 0.05, 2)),
    vignetteAspect: round(num(fb, 'vignette.aspect', 1.3), 2),
    grain: round(num(fin, 'sensor.grain_amount', 0) * 0.6),
    grainSize: round(num(fin, 'sensor.grain_size', 1), 2),
    noise: round(num(fin, 'sensor.noise_amount', 0) * 1.5),
    debayer: round(num(fin, 'sensor.debayer_amount', 0)),
  };
  return { id: `import:${fileName}`, label, description: `Importiert aus ${fileName}${anamorphic ? ' · anamorph' : ''}`, source: 'import', params: p };
}

type ElectronLike = {
  mediaBrowse?: { places?: () => Promise<{ home?: string; sep?: string }>; listDir?: (payload: unknown) => Promise<{ ok?: boolean; entries?: Array<{ name: string; path: string; isDir: boolean }> }> };
  project?: { readFile?: (payload: { filePath: string }) => Promise<ArrayBuffer | Uint8Array> };
};

/** Folders that are searched for preset JSON files (relative to the home folder). */
export const LENS_PRESET_FOLDERS = ['Downloads/glass/presets', '.nuke/glass/presets', '.nuke/Glass/presets'];

/**
 * Loads preset JSON files from the local folders (Electron only). Returns the
 * number of presets found; the list is kept in memory for this session.
 */
export async function loadLocalLensPresets(extraFolder?: string): Promise<{ count: number; folders: string[] }> {
  const api = (globalThis as unknown as { electron?: ElectronLike }).electron;
  if (!api?.mediaBrowse?.listDir || !api.project?.readFile) return { count: 0, folders: [] };
  const places = await api.mediaBrowse.places?.().catch(() => null);
  const home = places?.home;
  const sep = places?.sep ?? '/';
  const folders = [...(extraFolder ? [extraFolder] : []), ...(home ? LENS_PRESET_FOLDERS.map((rel) => [home, ...rel.split('/')].join(sep)) : [])];
  const found: NkPreset[] = [];
  const seen = new Set<string>();
  const used: string[] = [];
  for (const folder of folders) {
    const listing = await api.mediaBrowse.listDir({ dirPath: folder }).catch(() => null);
    if (!listing?.ok || !listing.entries) continue;
    used.push(folder);
    for (const entry of listing.entries) {
      if (entry.isDir || !/\.json$/i.test(entry.name) || seen.has(entry.name)) continue;
      try {
        const raw = await api.project.readFile({ filePath: entry.path });
        const text = new TextDecoder().decode(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
        const preset = lensPresetFromJson(JSON.parse(text), entry.name);
        if (preset) {
          found.push(preset);
          seen.add(entry.name);
        }
      } catch {
        /* skip unreadable files */
      }
    }
  }
  found.sort((a, b) => a.label.localeCompare(b.label));
  setImportedLensPresets(found);
  return { count: found.length, folders: used };
}
