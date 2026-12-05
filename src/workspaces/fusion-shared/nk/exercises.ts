/**
 * Hands-on compositing exercises (Nuke workflow). Each one builds a start
 * graph from generated images (no media needed), states the goal, checks the
 * user's result with the float evaluator and can load a reference solution.
 * The tutorial in tutorials/nuke-compositing/ walks through the same tasks.
 */
import type { CompNode, CompParamValue, Composition } from '../compModel.ts';
import { addNode, connect, createComposition, createNode, getNode } from '../compModel.ts';
import { arrangeNuke } from '../compModelExt.ts';
import { nkDefaults } from './framework.ts';
import { evaluateNk, sampleAt } from './evaluate.ts';
import { getNkOp } from './registry.ts';
import { luma } from './image.ts';

export type CheckResult = { ok: boolean; message: string; details: string[] };

export type NkExercise = {
  id: string;
  title: string;
  level: 'Grundlagen' | 'Aufbau' | 'Profi';
  /** What to achieve, one paragraph. */
  goal: string;
  /** Why it matters (short theory). */
  theory: string;
  steps: string[];
  /** Hint shown after a failed check. */
  hint: string;
  build(): Composition;
  solution(): Composition;
  check(comp: Composition): CheckResult;
};

// ── Graph helpers ───────────────────────────────────────────────────────────

const W = 320;
const H = 180;

type G = { comp: Composition; n(op: string, name: string, params?: Record<string, CompParamValue>): string; wire(from: string | null, to: string, port?: string): void; out(from: string): void; done(): Composition };

function graph(name: string): G {
  const g: G = {
    comp: createComposition({ name, width: W, height: H, fps: 24, durationSeconds: 2 }),
    n(op, nodeName, params = {}) {
      const def = getNkOp(op);
      if (!def) throw new Error(`Unknown nk op ${op}`);
      const node = createNode('nk', { name: nodeName, params: { ...nkDefaults(def), op: def.id, ...params }, x: g.comp.nodes.length * 160, y: 0 });
      g.comp = addNode(g.comp, node);
      return node.id;
    },
    wire(from, to, port = 'input') {
      g.comp = connect(g.comp, from, to, port);
    },
    out(from) {
      g.comp = connect(g.comp, from, g.comp.outputNodeId, 'input');
    },
    done() {
      return { ...arrangeNuke(g.comp), name };
    },
  };
  g.comp = { ...g.comp, nodes: g.comp.nodes.map((node) => (node.type === 'output' ? { ...node, name: 'Write1' } : node)) };
  return g;
}

const rgba = (key: string, [r, g, b, a]: [number, number, number, number]) => ({ [`${key}_r`]: r, [`${key}_g`]: g, [`${key}_b`]: b, [`${key}_a`]: a });

const nkNodes = (comp: Composition, op?: string): CompNode[] => comp.nodes.filter((node) => node.type === 'nk' && node.enabled && (!op || String(node.params.op).toLowerCase() === op.toLowerCase()));
const fmt = (v: number) => v.toFixed(3);
const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const result = (details: string[], fails: string[], okMessage: string): CheckResult =>
  fails.length ? { ok: false, message: fails[0], details: [...fails, ...details] } : { ok: true, message: okMessage, details };

/** Renders at the exercise size; wraps evaluation errors into a failed check. */
function render(comp: Composition) {
  return evaluateNk(comp, 0, { width: W, height: H });
}

// ── Shared scene pieces ─────────────────────────────────────────────────────

const ORANGE: [number, number, number, number] = [1, 0.42, 0.08, 1];

function premultScene(g: G) {
  const fg = g.n('Constant', 'FG_Farbe', rgba('color', ORANGE));
  const matte = g.n('Radial', 'Matte', { cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.3, softness: 0.25 });
  const bg = g.n('CheckerBoard', 'BG', { boxsize: 40, lineWidth: 0 });
  return { fg, matte, bg };
}

// ── Exercises ───────────────────────────────────────────────────────────────

const ex1: NkExercise = {
  id: 'premult-basics',
  title: '1 · Premultiplied: Alpha kopieren und vormultiplizieren',
  level: 'Grundlagen',
  goal: 'Die orange Farbfläche soll nur innerhalb der runden Matte über dem Schachbrett liegen – mit weicher, sauberer Kante.',
  theory:
    'Ein Bild ist „premultiplied“, wenn RGB bereits mit Alpha multipliziert ist (rgb ≤ alpha). Merge „over“ rechnet A + B·(1−a) und setzt das voraus. Eine Farbfläche mit nachträglich kopierter Alpha ist NICHT premultiplied – erst der Premult-Node macht sie dazu.',
  steps: [
    'FG_Farbe auswählen, Tab → „Copy“. Matte an den A-Eingang des Copy hängen (Copy: A.a → a).',
    'Nach dem Copy einen „Premult“ einfügen (P).',
    'Premult an den A-Eingang des Merge hängen, BG bleibt auf B.',
    'Viewer: Kanal A prüfen (weißer Kreis), dann RGB: Ecken zeigen das Schachbrett.',
  ],
  hint: 'Ohne Premult bleibt RGB außerhalb des Kreises orange: over addiert dann Orange auf den Hintergrund. Copy → Premult → Merge(A).',
  build() {
    const g = graph('Übung 1 · Premult');
    const { fg, bg } = premultScene(g);
    const merge = g.n('Merge2', 'Merge1');
    g.wire(bg, merge, 'input');
    g.wire(fg, merge, 'a');
    g.out(merge);
    return g.done();
  },
  solution() {
    const g = graph('Übung 1 · Lösung');
    const { fg, matte, bg } = premultScene(g);
    const copy = g.n('Copy', 'Copy1');
    g.wire(fg, copy, 'input');
    g.wire(matte, copy, 'a');
    const pm = g.n('Premult', 'Premult1');
    g.wire(copy, pm, 'input');
    const merge = g.n('Merge2', 'Merge1');
    g.wire(bg, merge, 'input');
    g.wire(pm, merge, 'a');
    g.out(merge);
    return g.done();
  },
  check(comp) {
    const img = render(comp);
    const ref = render(this.solution());
    const details: string[] = [];
    const fails: string[] = [];
    for (const [u, v, what] of [[0.04, 0.06, 'Ecke links oben'], [0.95, 0.9, 'Ecke rechts unten'], [0.5, 0.5, 'Mitte'], [0.5 + 0.3 * (H / W) * 0.9, 0.5, 'Kante']] as Array<[number, number, string]>) {
      const a = sampleAt(img, u, v);
      const b = sampleAt(ref, u, v);
      const diff = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      details.push(`${what}: rgb ${fmt(a[0])} ${fmt(a[1])} ${fmt(a[2])} (Soll ${fmt(b[0])} ${fmt(b[1])} ${fmt(b[2])})`);
      if (diff > 0.03) fails.push(`${what} weicht ab – ${what.startsWith('Ecke') ? 'dort muss das Schachbrett sichtbar sein' : 'Farbe oder Kante stimmen noch nicht'}.`);
    }
    if (!nkNodes(comp, 'Premult').length && !nkNodes(comp, 'Copy').length) fails.push('Es fehlt der Copy- und Premult-Schritt.');
    return result(details, fails, 'Sauber! Copy holt die Alpha, Premult multipliziert RGB damit, Merge over setzt die Kante korrekt.');
  },
};

const ex2: NkExercise = {
  id: 'double-premult',
  title: '2 · Doppeltes Premult finden',
  level: 'Grundlagen',
  goal: 'Der Kreis über dem hellen Hintergrund hat einen dunklen Saum. Finde die Ursache und behebe sie, ohne die Kante zu verändern.',
  theory:
    'Wird ein bereits vormultipliziertes Bild noch einmal premultipliziert, wird RGB an halbtransparenten Stellen mit a² statt a gewichtet: Die Kante wird dunkler als sie sein dürfte – typischer „dunkler Rand“ vor hellem Hintergrund.',
  steps: ['Viewer auf Premult1 und Premult2 schalten und Kante vergleichen (Pixelwerte unten links lesen).', 'Den überflüssigen Premult deaktivieren (D) oder löschen.', 'Erneut prüfen.'],
  hint: 'Es gibt zwei Premult-Nodes hintereinander. Einer muss weg.',
  build() {
    return buildDoublePremult(true);
  },
  solution() {
    return buildDoublePremult(false);
  },
  check(comp) {
    return checkDoublePremult(comp);
  },
};

function buildDoublePremult(double: boolean): Composition {
  {
    const g = graph(double ? 'Übung 2 · Doppeltes Premult' : 'Übung 2 · Lösung');
    const { fg, matte } = premultScene(g);
    const bg = g.n('Constant', 'BG_hell', rgba('color', [0.9, 0.9, 0.9, 1]));
    const copy = g.n('Copy', 'Copy1');
    g.wire(fg, copy, 'input');
    g.wire(matte, copy, 'a');
    const pm = g.n('Premult', 'Premult1');
    g.wire(copy, pm, 'input');
    let last = pm;
    if (double) {
      last = g.n('Premult', 'Premult2');
      g.wire(pm, last, 'input');
    }
    const merge = g.n('Merge2', 'Merge1');
    g.wire(bg, merge, 'input');
    g.wire(last, merge, 'a');
    g.out(merge);
    return g.done();
  }
}

function checkDoublePremult(comp: Composition): CheckResult {
  {
    const img = render(comp);
    const ref = render(buildDoublePremult(false));
    const details: string[] = [];
    const fails: string[] = [];
    // Scan the edge band left of the centre for the largest deviation.
    let worst = 0;
    for (let i = 0; i <= 20; i += 1) {
      const u = 0.5 - 0.3 * (H / W) * (0.6 + i * 0.03);
      const a = sampleAt(img, u, 0.5);
      const b = sampleAt(ref, u, 0.5);
      worst = Math.max(worst, Math.abs(luma(a[0], a[1], a[2]) - luma(b[0], b[1], b[2])));
    }
    details.push(`Größte Abweichung an der Kante: ${fmt(worst)}`);
    if (worst > 0.02) fails.push('Die Kante ist noch zu dunkel – es wird weiterhin doppelt vormultipliziert.');
    if (!nkNodes(comp, 'Merge2').length) fails.push('Der Merge fehlt.');
    return result(details, fails, 'Richtig: Ein Bild darf nur einmal premultipliziert werden. Merke: Premult direkt nach dem Erzeugen der Alpha, danach nie wieder.');
  }
}

const ex3: NkExercise = {
  id: 'grade-premult',
  title: '3 · Grade auf vormultiplizierten Bildern',
  level: 'Grundlagen',
  goal: 'Der Grade soll das Element aufhellen (lift), ohne dass sich die Fläche außerhalb des Kreises über den ganzen Hintergrund legt.',
  theory:
    'Lift/Offset addieren einen Wert – auch dort, wo Alpha 0 ist. Auf einem vormultiplizierten Bild entsteht so Farbe ohne Alpha, die Merge over einfach addiert. Lösung: „(un)premult by alpha“ im Grade aktivieren (teilt vorher durch Alpha und multipliziert danach) – oder den Grade vor den Premult verschieben.',
  steps: ['Viewer auf den Merge: die ganze Fläche ist aufgehellt.', 'Im Grade-Panel „(un)premult by alpha“ einschalten.', 'Vergleiche: Nur der Kreis ist noch heller, der Hintergrund ist unverändert.'],
  hint: 'Schau auf die Ecken: Dort muss exakt der Hintergrund stehen. Der Grade braucht (un)premult by alpha.',
  build() {
    const g = graph('Übung 3 · Grade & Premult');
    const { fg, matte, bg } = premultScene(g);
    const copy = g.n('Copy', 'Copy1');
    g.wire(fg, copy, 'input');
    g.wire(matte, copy, 'a');
    const pm = g.n('Premult', 'Premult1');
    g.wire(copy, pm, 'input');
    const grade = g.n('Grade', 'Grade1', { lift: 0.15, unpremult: false });
    g.wire(pm, grade, 'input');
    const merge = g.n('Merge2', 'Merge1');
    g.wire(bg, merge, 'input');
    g.wire(grade, merge, 'a');
    g.out(merge);
    return g.done();
  },
  solution() {
    const comp = this.build();
    return { ...comp, name: 'Übung 3 · Lösung', nodes: comp.nodes.map((node) => (node.name === 'Grade1' ? { ...node, params: { ...node.params, unpremult: true } } : node)) };
  },
  check(comp) {
    const img = render(comp);
    const ref = render(this.solution());
    const details: string[] = [];
    const fails: string[] = [];
    const corner = sampleAt(img, 0.04, 0.06);
    const cref = sampleAt(ref, 0.04, 0.06);
    details.push(`Ecke: ${fmt(corner[0])} (Soll ${fmt(cref[0])})`);
    if (!close(corner[0], cref[0], 0.01)) fails.push('Außerhalb des Kreises verändert der Grade noch den Hintergrund.');
    const center = sampleAt(img, 0.5, 0.5);
    const plain = render(ex1.solution());
    const c0 = sampleAt(plain, 0.5, 0.5);
    details.push(`Mitte: ${fmt(luma(center[0], center[1], center[2]))} (ohne Grade ${fmt(luma(c0[0], c0[1], c0[2]))})`);
    if (luma(center[0], center[1], center[2]) <= luma(c0[0], c0[1], c0[2]) + 0.01) fails.push('Der Kreis soll durch den Grade heller sein als ohne – Grade nicht deaktivieren.');
    return result(details, fails, 'Genau. Farbkorrekturen auf CG/Keys immer mit (un)premult – oder vor dem Premult.');
  },
};

const ex4: NkExercise = {
  id: 'merge-ops',
  title: '4 · Merge-Operationen: in, out, stencil, mask',
  level: 'Aufbau',
  goal: 'Zeige nur den Teil des blauen Rechtecks (A), der innerhalb des Kreises (B) liegt.',
  theory: 'in = A·b (A nur wo B Alpha hat), out = A·(1−b), mask = B·a, stencil = B·(1−a), atop = A·b + B·(1−a). Mit diesen Operationen baust du Mattes, ohne Pixel zu malen.',
  steps: ['Merge1 auswählen.', 'operation von „over“ auf „in“ stellen.', 'Probiere danach out, mask, stencil und atop – und stelle zum Prüfen wieder „in“ ein.'],
  hint: 'A = Rechteck, B = Kreis. Gesucht ist „A in B“.',
  build() {
    return buildMergeOps('over');
  },
  solution() {
    return buildMergeOps('in');
  },
  check(comp) {
    const img = render(comp);
    const ref = render(this.solution());
    const details: string[] = [];
    const fails: string[] = [];
    for (const [u, v, what] of [[0.5, 0.5, 'Überlappung'], [0.78, 0.5, 'Rechteck außerhalb des Kreises'], [0.5, 0.12, 'Kreis außerhalb des Rechtecks']] as Array<[number, number, string]>) {
      const a = sampleAt(img, u, v);
      const b = sampleAt(ref, u, v);
      details.push(`${what}: a ${fmt(a[3])} (Soll ${fmt(b[3])})`);
      if (!close(a[3], b[3], 0.03) || !close(a[2], b[2], 0.03)) fails.push(`${what}: stimmt noch nicht.`);
    }
    return result(details, fails, 'Perfekt – „in“ beschneidet A mit der Alpha von B.');
  },
};

function buildMergeOps(operation: string): Composition {
  const g = graph(operation === 'in' ? 'Übung 4 · Lösung' : 'Übung 4 · Merge-Operationen');
  const rect = g.n('Rectangle', 'A_Rechteck', { x: 0.3, y: 0.3, r: 0.9, t: 0.7, ...rgba('color', [0.1, 0.35, 1, 1]) });
  const circle = g.n('Radial', 'B_Kreis', { rx: 0.38, ry: 0.38, softness: 0, ...rgba('color', [0.9, 0.9, 0.9, 1]) });
  const merge = g.n('Merge2', 'Merge1', { operation });
  g.wire(circle, merge, 'input');
  g.wire(rect, merge, 'a');
  g.out(merge);
  return g.done();
}

/** Synthetic green screen: dark-green screen with an uneven light, a skin-tone subject and a soft edge. */
function greenPlate(g: G) {
  const screen = g.n('Constant', 'Screen', rgba('color', [0.05, 0.55, 0.1, 1]));
  const falloff = g.n('Radial', 'Licht', { rx: 1.4, ry: 1.1, softness: 1, operation: 'over', ...rgba('color', [0.02, 0.05, 0.025, 0]) });
  g.wire(screen, falloff, 'input');
  const subject = g.n('Radial', 'Person', { cx: 0.5, cy: 0.62, rx: 0.32, ry: 0.42, softness: 0.08, ...rgba('color', [0.75, 0.48, 0.36, 1]) });
  g.wire(falloff, subject, 'input');
  return subject;
}

const ex5: NkExercise = {
  id: 'keying',
  title: '5 · Keying-Pipeline: Key → Despill → Premult → Merge',
  level: 'Aufbau',
  goal: 'Stanze die Person aus dem Greenscreen und setze sie vor den neuen Hintergrund (Verlauf) – ohne grünen Rand.',
  theory:
    'Eine Keying-Pipeline in Nuke: Keyer erzeugt die Alpha, Despill entfernt grünes Streulicht aus RGB, Premult (bzw. „premultiply result“) macht das Bild vormultipliziert, Merge over setzt es auf den Hintergrund. Reihenfolge zählt!',
  steps: [
    'Nach „Person“ einen IBKKeyer einfügen (screen type green; pick = Screen-Farbe 0.05/0.55/0.1; premultiply result an).',
    'Alternativ: Keyer (operation greenscreen keyer) → Despill → Premult.',
    'Ergebnis an den A-Eingang von Merge1 hängen; BG_Neu liegt auf B.',
    'Viewer auf A-Kanal: Person weiß, Screen schwarz.',
  ],
  hint: 'In den Ecken muss genau der neue Hintergrund stehen, in der Mitte die Person ohne Grünstich.',
  build() {
    const g = graph('Übung 5 · Keying');
    const plate = greenPlate(g);
    const bg = g.n('Ramp', 'BG_Neu', { p0x: 0, p0y: 0.5, p1x: 1, p1y: 0.5, ...rgba('color', [0.9, 0.55, 0.3, 1]) });
    const merge = g.n('Merge2', 'Merge1');
    g.wire(bg, merge, 'input');
    g.out(merge);
    void plate;
    return g.done();
  },
  solution() {
    const g = graph('Übung 5 · Lösung');
    const plate = greenPlate(g);
    const key = g.n('IBKKeyer', 'IBKKeyer1', { screenType: 'green' });
    g.wire(plate, key, 'input');
    const bg = g.n('Ramp', 'BG_Neu', { p0x: 0, p0y: 0.5, p1x: 1, p1y: 0.5, ...rgba('color', [0.9, 0.55, 0.3, 1]) });
    const merge = g.n('Merge2', 'Merge1');
    g.wire(bg, merge, 'input');
    g.wire(key, merge, 'a');
    g.out(merge);
    return g.done();
  },
  check(comp) {
    const img = render(comp);
    const bgOnly = evaluateNk(comp, 0, { width: W, height: H, nodeId: comp.nodes.find((node) => node.name === 'BG_Neu')?.id });
    const details: string[] = [];
    const fails: string[] = [];
    for (const [u, v] of [[0.05, 0.08], [0.95, 0.08], [0.05, 0.92]] as Array<[number, number]>) {
      const a = sampleAt(img, u, v);
      const b = sampleAt(bgOnly, u, v);
      details.push(`Ecke ${u}/${v}: g ${fmt(a[1])} (BG ${fmt(b[1])})`);
      if (Math.abs(a[1] - b[1]) > 0.06 || Math.abs(a[0] - b[0]) > 0.06) {
        fails.push('In den Ecken ist noch Greenscreen zu sehen – der Key ist nicht sauber oder hängt nicht am Merge.');
        break;
      }
    }
    const c = sampleAt(img, 0.5, 0.62);
    details.push(`Person: rgb ${fmt(c[0])} ${fmt(c[1])} ${fmt(c[2])}`);
    if (c[1] > c[0]) fails.push('Die Person hat einen Grünstich (Despill fehlt?).');
    if (Math.abs(c[0] - 0.75) > 0.12 || Math.abs(c[2] - 0.36) > 0.12) fails.push('Die Person fehlt im Ergebnis oder ist verfärbt – A-Eingang des Merge prüfen.');
    return result(details, fails, 'Sauberer Key! Alpha vom Keyer, Spill raus, premultipliziert und over den neuen Hintergrund.');
  },
};

const ex6: NkExercise = {
  id: 'shuffle',
  title: '6 · Kanäle verschieben mit Shuffle',
  level: 'Aufbau',
  goal: 'Mache aus dem Rot-Kanal des Verlaufs eine Matte: Alpha soll gleich Rot sein, RGB weiß und vormultipliziert.',
  theory: 'Nuke denkt in Kanälen: Shuffle ordnet sie neu (r → a, 1 → rgb …). So baust du aus Luminanz-, Rot- oder Depth-Kanälen Mattes für Grades und Merges.',
  steps: ['Nach „Verlauf“ einen Shuffle einfügen.', 'alpha ← r, red/green/blue ← 1.', 'Danach Premult einfügen. Viewer auf A prüfen.'],
  hint: 'Alpha muss links 0 und rechts 1 sein, RGB = Alpha (weiß × alpha).',
  build() {
    const g = graph('Übung 6 · Shuffle');
    const ramp = g.n('Ramp', 'Verlauf', { p0x: 0, p0y: 0.5, p1x: 1, p1y: 0.5, ...rgba('color', [1, 0.3, 0.1, 1]) });
    g.out(ramp);
    return g.done();
  },
  solution() {
    const g = graph('Übung 6 · Lösung');
    const ramp = g.n('Ramp', 'Verlauf', { p0x: 0, p0y: 0.5, p1x: 1, p1y: 0.5, ...rgba('color', [1, 0.3, 0.1, 1]) });
    const sh = g.n('Shuffle', 'Shuffle1', { outR: '1', outG: '1', outB: '1', outA: 'r' });
    g.wire(ramp, sh, 'input');
    const pm = g.n('Premult', 'Premult1');
    g.wire(sh, pm, 'input');
    g.out(pm);
    return g.done();
  },
  check(comp) {
    const img = render(comp);
    const ref = render(this.solution());
    const details: string[] = [];
    const fails: string[] = [];
    for (const u of [0.1, 0.5, 0.9]) {
      const a = sampleAt(img, u, 0.5);
      const b = sampleAt(ref, u, 0.5);
      details.push(`x ${u}: rgba ${a.map(fmt).join(' ')} (Soll ${b.map(fmt).join(' ')})`);
      if (a.some((value, c) => Math.abs(value - b[c]) > 0.03)) {
        fails.push(`Bei x = ${u} stimmen die Kanäle noch nicht (Soll: alpha = rot des Verlaufs, rgb = alpha).`);
        break;
      }
    }
    return result(details, fails, 'Genau so: Kanäle sind nur Zahlen – Shuffle macht aus jedem Kanal eine Matte.');
  },
};

const ex7: NkExercise = {
  id: 'edges',
  title: '7 · Matte-Kanten: Erode und weiche Kante',
  level: 'Profi',
  goal: 'Die Matte des Rechtecks ist 6 px zu groß. Verkleinere sie um 6 px und gib ihr eine weiche Kante (ca. 4 px).',
  theory: 'Keys haben oft zu große, harte Kanten. FilterErode/Dilate (negativ) schrumpft die Matte, Blur nur auf Alpha (channels alpha) oder ErodeBlur macht sie weich. Danach Premult!',
  steps: ['Nach „Matte_zu_gross“ einen FilterErode einfügen (size 6, channels alpha).', 'Danach Blur mit size 4 auf alpha.', 'Zum Schluss Premult.'],
  hint: 'Innen 15 px vom Original-Rand muss Alpha 1 sein, 1 px innerhalb der zu großen Kante deutlich unter 0.5.',
  build() {
    const g = graph('Übung 7 · Kanten');
    const m = g.n('Rectangle', 'Matte_zu_gross', { x: 0.25 - 6 / W, y: 0.25 - 6 / H, r: 0.75 + 6 / W, t: 0.75 + 6 / H });
    g.out(m);
    return g.done();
  },
  solution() {
    const g = graph('Übung 7 · Lösung');
    const m = g.n('Rectangle', 'Matte_zu_gross', { x: 0.25 - 6 / W, y: 0.25 - 6 / H, r: 0.75 + 6 / W, t: 0.75 + 6 / H });
    const er = g.n('FilterErode', 'FilterErode1', { size: 6, channels: 'alpha' });
    g.wire(m, er, 'input');
    const bl = g.n('Blur', 'Blur1', { size: 4, channels: 'alpha' });
    g.wire(er, bl, 'input');
    const pm = g.n('Premult', 'Premult1');
    g.wire(bl, pm, 'input');
    g.out(pm);
    return g.done();
  },
  check(comp) {
    const img = render(comp);
    const details: string[] = [];
    const fails: string[] = [];
    const y = 0.5;
    const at = (px: number) => sampleAt(img, (0.25 * W + px) / W, y)[3];
    const outer = at(-4);
    const edge = at(0);
    const inner = at(15);
    details.push(`Alpha 4 px außerhalb des Soll-Rands: ${fmt(outer)}, am Rand: ${fmt(edge)}, 15 px innen: ${fmt(inner)}`);
    if (outer > 0.15) fails.push('Die Matte ist noch zu groß.');
    if (inner < 0.95) fails.push('Die Matte ist zu stark geschrumpft oder zu weich.');
    if (edge > 0.85 || edge < 0.15) fails.push('Am Soll-Rand sollte Alpha ungefähr 0.5 sein (weiche Kante).');
    const rgb = sampleAt(img, 0.25 + 1 / W, y);
    if (rgb[0] > rgb[3] + 0.02) fails.push('RGB ist größer als Alpha – Premult fehlt am Ende.');
    return result(details, fails, 'Gute Kante! Erst schrumpfen, dann weich machen, dann premultiplizieren.');
  },
};

function lightsGraph(g: G, operation: string, softclip: boolean) {
  const bg = g.n('Constant', 'Nacht', rgba('color', [0.01, 0.012, 0.02, 1]));
  const l1 = g.n('Radial', 'Licht_1', { cx: 0.42, rx: 0.22, ry: 0.22, softness: 0.8, ...rgba('color', [2, 1.4, 0.8, 1]) });
  const l2 = g.n('Radial', 'Licht_2', { cx: 0.58, rx: 0.22, ry: 0.22, softness: 0.8, ...rgba('color', [0.8, 1.2, 2, 1]) });
  const m1 = g.n('Merge2', 'Merge1', { operation });
  g.wire(bg, m1, 'input');
  g.wire(l1, m1, 'a');
  const m2 = g.n('Merge2', 'Merge2', { operation });
  g.wire(m1, m2, 'input');
  g.wire(l2, m2, 'a');
  let last = m2;
  if (softclip) {
    last = g.n('SoftClip', 'SoftClip1', { softclipMin: 0.6, softclipMax: 1 });
    g.wire(m2, last, 'input');
  }
  g.out(last);
}

const ex8: NkExercise = {
  id: 'linear-light',
  title: '8 · Licht ist linear: plus und SoftClip',
  level: 'Profi',
  goal: 'Zwei Lichter sollen sich addieren wie echtes Licht (heller in der Überlappung) und die Spitzlichter weich unter 1.0 auslaufen.',
  theory:
    'Im linearen Licht addieren sich Lichtquellen: Merge „plus“ statt „over“. Werte über 1.0 sind erlaubt (Viewer: Exposure runter, Clip-Warnung an). Für die Ausgabe komprimiert SoftClip die Lichter weich, statt sie hart abzuschneiden.',
  steps: ['Bei Merge1 und Merge2 die operation auf „plus“ stellen.', 'Viewer: Pixelwerte in der Mitte lesen – über 1.0!', 'Nach Merge2 einen SoftClip einfügen.'],
  hint: 'Die Überlappung muss heller sein als ein Licht allein, aber kein Kanal darf über 1.0 liegen.',
  build() {
    const g = graph('Übung 8 · Lineares Licht');
    lightsGraph(g, 'over', false);
    return g.done();
  },
  solution() {
    const g = graph('Übung 8 · Lösung');
    lightsGraph(g, 'plus', true);
    return g.done();
  },
  check(comp) {
    const img = render(comp);
    const details: string[] = [];
    const fails: string[] = [];
    const merges = nkNodes(comp, 'Merge2');
    if (merges.length < 2 || merges.some((node) => node.params.operation !== 'plus')) fails.push('Beide Merges sollen „plus“ verwenden.');
    let max = 0;
    for (let i = 0; i < img.d.length; i += 4) max = Math.max(max, img.d[i], img.d[i + 1], img.d[i + 2]);
    details.push(`Höchster Wert im Bild: ${fmt(max)}`);
    if (max > 1.001) fails.push('Es gibt noch Werte über 1.0 – SoftClip fehlt.');
    const mid = sampleAt(img, 0.5, 0.5);
    const side = sampleAt(img, 0.3, 0.5);
    details.push(`Überlappung ${fmt(luma(mid[0], mid[1], mid[2]))}, einzelnes Licht ${fmt(luma(side[0], side[1], side[2]))}`);
    if (luma(mid[0], mid[1], mid[2]) <= luma(side[0], side[1], side[2])) fails.push('Die Überlappung ist nicht heller als ein einzelnes Licht.');
    return result(details, fails, 'Genau: Licht addiert sich linear, und SoftClip bringt es weich in den Ausgaberaum.');
  },
};

const ex9: NkExercise = {
  id: 'lens-look',
  title: '9 · Objektiv-Look mit dem Lens-Node',
  level: 'Profi',
  goal: 'Gib dem sauberen CG-Bild einen anamorphotischen Look: horizontaler Lichtstreifen am hellen Licht und abgedunkelte Ecken.',
  theory:
    'CG ist „zu perfekt“. Echte Objektive verzeichnen, vignettieren, streuen Licht (Flare, Halation) und haben Bokeh mit Blendenform. Der Lens-Node bündelt das; Presets setzen alle Regler. Immer am Ende des Comps, auf das fertige Bild – und linear, damit Lichter korrekt blühen.',
  steps: ['Vor dem Write einen „Lens“ einfügen (L).', 'preset „Anamorphic Blue Streak“ wählen – oder streak und vignette selbst setzen.', 'Viewer: Exposure kurz hochziehen und den Streifen ansehen.'],
  hint: 'Gesucht: streak > 0 und vignette > 0 im Lens-Node, eingefügt zwischen CG und Write.',
  build() {
    const g = graph('Übung 9 · Lens');
    const cg = lensScene(g);
    g.out(cg);
    return g.done();
  },
  solution() {
    const g = graph('Übung 9 · Lösung');
    const cg = lensScene(g);
    const lens = g.n('Lens', 'Lens1', { _preset: 'ana-blue', streak: 0.8, streakLength: 1500, vignette: 0.4, bokehSqueeze: 0.62, distSqueeze: 1.6, k1: -0.03 });
    g.wire(cg, lens, 'input');
    g.out(lens);
    return g.done();
  },
  check(comp) {
    const details: string[] = [];
    const fails: string[] = [];
    const lens = nkNodes(comp, 'Lens')[0];
    if (!lens) return result(details, ['Es gibt noch keinen aktiven Lens-Node.'], '');
    const img = render(comp);
    const raw = evaluateNk(comp, 0, { width: W, height: H, nodeId: lens.inputs.input ?? undefined });
    const corner = luma(...(sampleAt(img, 0.03, 0.05).slice(0, 3) as [number, number, number]));
    const cornerRaw = luma(...(sampleAt(raw, 0.03, 0.05).slice(0, 3) as [number, number, number]));
    const streak = sampleAt(img, 0.5, 0.4);
    const streakRaw = sampleAt(raw, 0.5, 0.4);
    details.push(`Ecke: ${fmt(corner)} (vorher ${fmt(cornerRaw)}) · Streifen-Blau: ${fmt(streak[2])} (vorher ${fmt(streakRaw[2])})`);
    if (corner >= cornerRaw * 0.97) fails.push('Die Ecken sind nicht dunkler – vignette erhöhen.');
    if (streak[2] <= streakRaw[2] + 0.005) fails.push('Kein horizontaler Lichtstreifen auf Höhe des Lichts – streak erhöhen.');
    return result(details, fails, 'Schöner Look! Objektivfehler machen CG glaubwürdig – sparsam dosieren.');
  },
};

function lensScene(g: G) {
  const bg = g.n('Ramp', 'Himmel', { p0x: 0.5, p0y: 1, p1x: 0.5, p1y: 0, ...rgba('color', [0.18, 0.2, 0.26, 1]) });
  const grid = g.n('Grid', 'Gitter', { operation: 'over' });
  g.wire(bg, grid, 'input');
  const light = g.n('Radial', 'Lampe', { cx: 0.62, cy: 0.4, rx: 0.025, ry: 0.025, softness: 0.4, operation: 'plus', ...rgba('color', [6, 5, 4, 1]) });
  g.wire(grid, light, 'input');
  return light;
}

export const NK_EXERCISES: NkExercise[] = [ex1, ex2, ex3, ex4, ex5, ex6, ex7, ex8, ex9];

export const getExercise = (id: string) => NK_EXERCISES.find((ex) => ex.id === id) ?? null;

/** Exercise id stored on comps created by an exercise (so the panel can check the right one). */
export const EXERCISE_TAG = 'nkExercise';

export function withExerciseTag(comp: Composition, id: string): Composition {
  return { ...comp, [EXERCISE_TAG]: id } as Composition;
}

export const exerciseOf = (comp: Composition): NkExercise | null => {
  const id = (comp as Composition & Record<string, unknown>)[EXERCISE_TAG];
  return typeof id === 'string' ? getExercise(id) : null;
};

/** Safe check (never throws). */
export function checkExercise(ex: NkExercise, comp: Composition): CheckResult {
  try {
    return ex.check(comp);
  } catch (error) {
    return { ok: false, message: `Prüfung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`, details: [] };
  }
}

export { getNode };
