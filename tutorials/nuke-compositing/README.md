# Fortgeschrittenes Compositing in der Nuke-Ansicht

Dieses Tutorial führt durch die Float-Nodes der Nuke-Ansicht (Fusion-Seite → Ansicht **Nuke**) und durch neun praktische Übungen. Alle Übungen stecken auch direkt in der App: Im Properties Bin rechts den Reiter **Lernen** öffnen, Übung wählen, **Übung laden**, bauen, **Prüfen**.

> Die Nodes sind eine eigene Implementierung nach dem Vorbild von Foundry Nuke (Klassen-Namen und Knob-Namen folgen der Nuke-Konvention, damit Muskelgedächtnis und Tutorials übertragbar sind). Es ist kein Nuke-Code enthalten.

---

## 1. Grundlagen, die du brauchst

### 1.1 Szenenlinear und Float

Die Nodes rechnen mit 32-Bit-Float pro Kanal, **szenenlinear** und **ungeclampt**:

- Werte über 1.0 sind erlaubt (Spitzlichter, Sonne, Glühbirnen) und gehen nicht verloren.
- Negative Werte können entstehen (z. B. durch Grade mit lift < 0) und bleiben erhalten, bis du sie clampst.
- Erst der Viewer rechnet ins Display (sRGB) um. Mit **f/** (Belichtung in Blenden) und **γ** (Gamma) änderst du nur die Anzeige, nicht das Bild.

Warum linear? Weil Licht sich addiert. Zwei Lampen mit je 0.6 ergeben 1.2, nicht „ein bisschen heller“. Merges, Blurs, Defocus und Glows sehen nur in linearem Licht physikalisch richtig aus.

### 1.2 Premultiplied Alpha

Ein Bild ist **vormultipliziert** (premultiplied), wenn RGB bereits mit Alpha multipliziert ist:

```
RGB_premult = RGB × alpha
```

- Außerhalb der Matte (alpha = 0) ist RGB dann **schwarz**.
- An der weichen Kante (alpha = 0.5) ist RGB halb so hell.

Fast alle Merge-Operationen erwarten vormultiplizierte Eingänge. Die Formel für **over** zeigt warum:

```
A over B = A + B × (1 − a)
```

Ist A nicht vormultipliziert, wird außerhalb der Matte die volle Farbe von A auf B **addiert**. Das Ergebnis ist ein heller Schleier über dem Hintergrund.

| Node | Wirkung | Wann |
|---|---|---|
| **Premult** | RGB × alpha | nach Copy/Shuffle einer neuen Alpha, nach Keyern ohne „premultiply result“ |
| **Unpremult** | RGB ÷ alpha | vor Farbkorrekturen auf vormultiplizierten Bildern |
| Häkchen **(un)premult by alpha** (an Grade, ColorCorrect …) | macht Unpremult → Operation → Premult intern | Standard für Farbkorrektur auf CG/Keys |

**Faustregeln**

1. Farbkorrektur auf einem vormultiplizierten Bild immer mit dem Häkchen *(un)premult by alpha*. Sonst verfärben sich die Kanten und lift hellt den transparenten Bereich auf.
2. Nie zweimal premultiplizieren. Das Ergebnis ist ein dunkler Saum an weichen Kanten (Übung 2).
3. Filter (Blur, Defocus, Transform) auf **vormultiplizierten** Bildern rechnen. Dann bluten keine Farben aus transparenten Bereichen.

### 1.3 Merge-Mathematik

A = Vordergrund (Eingang A), B = Hintergrund (Eingang B, die Hauptleitung), a/b = deren Alphas.

| operation | Formel | typischer Einsatz |
|---|---|---|
| over | A + B(1−a) | Standard-Layering |
| under | A(1−b) + B | A hinter B legen |
| plus | A + B | Licht addieren, Glows, Lens-Flares |
| screen | A + B − AB | weiches Aufhellen (nur 0–1 sinnvoll) |
| multiply | A·B | Schatten, Abdunkeln |
| in | A·b | A nur innerhalb von B |
| out | A(1−b) | A nur außerhalb von B |
| mask | B·a | B nur innerhalb von A |
| stencil | B(1−a) | B nur außerhalb von A |
| atop | Ab + B(1−a) | A nur dort, wo B ist, darüber |
| difference | \|A−B\| | Vergleichen, Plate-Differenzen |
| min / max | min(A,B) / max(A,B) | Mattes kombinieren |
| from | B − A | Subtrahieren |
| divide | A ÷ B | Normalisieren |

Alle Operationen gibt es im Tab-Menü auch direkt als Eintrag (z. B. „Merge (plus)“). Er erzeugt einen Merge2 mit voreingestellter operation. **Shift+X** tauscht A und B.

### 1.4 Die Grade-Formel

Der Grade-Node rechnet wie in Nuke:

```
A   = multiply × (gain − lift) / (whitepoint − blackpoint)
B   = offset + lift − A × blackpoint
out = (A × x + B) ^ (1 / gamma)
```

- **blackpoint/whitepoint** sagen, welche Eingangswerte Schwarz/Weiß sind.
- **lift/gain** sagen, wohin Schwarz/Weiß gehen sollen.
- **multiply/offset** sind reine Multiplikation/Addition.
- **gamma** biegt die Mitten.
- **reverse** kehrt die Formel um. So matchst du zwei Plates rückwärts.

Mit dem **4**-Knopf neben einem Regler teilst du ihn auf r/g/b/a auf, mit **1** fasst du die Kanäle wieder zusammen.

---

## 2. Viewer und Bedienung

| Taste | Funktion |
|---|---|
| Tab | Node-Menü (leer = nach Kategorien gruppiert, sonst Suche) |
| M / T / G / B | Merge2 / Transform / Grade / Blur |
| K / C / P / L | Keyer / ColorCorrect / Premult / Lens |
| R / O / . | Read / Roto Radial / Dot |
| D | Node deaktivieren |
| Shift+X | A/B am Merge tauschen |
| 1 / 2 | ausgewählten Node auf Viewer-Eingang A / B |
| F | Graph einpassen |
| ← / → | Frame zurück / vor |

**Viewer-Leiste:** A/B-Eingänge mit Wipe, **f/** (Belichtung, Doppelklick = 0), **γ** (Gamma, Doppelklick = 1), **Clip** (markiert Werte über 1 und unter 0), **Px** (Pixelwerte unter dem Mauszeiger, linear und ungeclampt), die Kanäle **RGB R G B A Y** (Y = Luminanz) und das Schachbrett für Transparenz.

---

## 3. Node-Referenz (Float-Nodes)

Insgesamt 99 Node-Klassen plus Merge-Kurzbefehle für jede operation. `fusion_nk_nodes_list` (MCP) liefert die vollständige Liste mit allen Knobs.

Gemeinsame Knobs fast aller Nodes: **channels** (auf welche Kanäle), **mask** + **maskChannel** + **invert mask**, **mix**, bei Farb-Nodes **(un)premult by alpha**.

- **Image** (4): Constant, CheckerBoard, ColorBars, ColorWheel
- **Draw** (7): Ramp, Radial, Rectangle, Noise, Grain, Grid, Flare
- **Color** (23): Grade, ColorCorrect, Add, Multiply, Gamma, Clamp, Invert, EXPTool, Saturation, HueShift, HSVTool, HueCorrect, ColorMatrix, Colorspace, Log2Lin, Posterize, SoftClip, Toe, Histogram, OCIOCDLTransform, ColorLookup, ClipTest, Expression
- **Channel** (5): Shuffle, ShuffleCopy, Copy, ChannelMerge, Remove
- **Merge** (10): Merge2, KeyMix, Dissolve, Blend, AddMix, Switch, Premult, Unpremult, MergeExpression, CopyRectangle
- **Keyer** (6): Keyer, HueKeyer, ChromaKeyer, IBKKeyer, Difference, Despill
- **Transform** (11): Transform, Crop, Mirror, Position, Tile, CornerPin2D, Reformat, STMap, IDistort, LensDistortion, Shake2D
- **Filter** (22): Blur, Defocus, ZDefocus, DirBlur, VectorBlur, Dilate, FilterErode, ErodeBlur, EdgeDetect, EdgeBlur, Sharpen, Soften, Median, Matrix, Emboss, Laplacian, Bilateral, Glow, Godrays, Glint, LightWrap, EdgeExtend
- **Lens** (11): Lens, LensDefocus, ChromaticAberration, Vignette, Breathing, Halation, Diffusion, LensFlare, AnamorphicStreak, LensDirt, Sensor

Die alten 8-Bit-Ebenen-Nodes gibt es weiter unter eindeutigen Namen: *Merge (Layer)*, *Transform (Layer)*, *Grade (GPU)*, *Blur (GPU)*, *Constant (Layer)*, *Roto Radial/Rectangle*.

### 3.1 Der Lens-Node und Objektiv-Looks

**Lens** ist ein All-in-one-Objektiv. Es arbeitet in dieser Reihenfolge, wie Licht durch ein echtes Objektiv geht:

1. **Geometrie:** Verzeichnung (k1/k2), anamorphotischer Squeeze, Breathing/Fokuszug
2. **Defocus:** optional über eine Tiefen-Matte am Eingang *Depth*. Bokeh-Form über Blendenlamellen, Rundheit, Katzenauge, Swirl, Feldkrümmung und axiale CA.
3. **Chromatische Aberration:** lateral, optional anisotrop
4. **Diffusion** (Pro-Mist-artig) und **Halation** (rotes Glühen um Spitzlichter wie bei Film)
5. **Flare:** Ghosts, Halo, Vergütungsfarbe (coating) und **Streak** (anamorphotischer Lichtstreifen)
6. **Linsenschmutz**, **Vignette** (optisch und mechanisch)
7. **Sensor:** Korn, Rauschen, Debayer-Artefakte

Alle Größen sind in **px bei 1080p** angegeben und skalieren mit der Auflösung.

**Presets:** Im Lens-Panel gibt es 25 eigene Looks, z. B. *Clean Prime*, *Swirl Vintage*, *Petzval Dream*, *Mist ¼/½*, *Glamour Halation*, *Film 35*, *Super 16*, *Anamorphic Blue/Amber/Vintage/Modern*, *Dirty Vintage*.

**Lokale Preset-Bibliotheken:** Der Knopf **Lokale Presets laden** liest Preset-JSON-Dateien aus `~/Downloads/glass/presets` oder `~/.nuke/glass/presets` und rechnet sie in Lens-Knobs um. Die Dateien werden nur lokal gelesen und weder kopiert noch hochgeladen. Sie erscheinen unter „Importiert“. Per MCP: `fusion_lens_preset_from_json` mit dem Dateiinhalt.

Die Einzel-Nodes (ChromaticAberration, Halation, LensFlare …) sind dieselben Bausteine einzeln, wenn du die Reihenfolge selbst bestimmen willst.

### 3.2 OpenEXR lesen und schreiben

EXR ist das Austauschformat des Compositings: szenenlinear, vormultipliziert, Float, Werte über 1 bleiben erhalten. Genau so rechnet auch die Nuke-Ansicht, deshalb gehen EXR-Pixel ohne Umrechnung hinein und wieder hinaus.

**Lesen:** `.exr` wie jedes Bild in den Medienpool laden (oder auf der Medien-Seite importieren). Im Read-/MediaIn-Knoten zeigt das Panel Auflösung, Pixeltyp, Kompression und die Layer an. Unter **Layer** wählst du den Pass:

- Kanäle ohne Punkt (R, G, B, A, Y) bilden `rgba`, ein einzelnes `Z` wird `depth`.
- `diffuse.R/G/B` wird zum Layer `diffuse`, Blenders Multilayer-Passes heißen z. B. `ViewLayer.Combined`, `ViewLayer.Depth`.
- AOV-Layer ohne eigenes Alpha übernehmen das Alpha des Haupt-Layers, einkanalige Layer erscheinen grau.

Unterstützt: Scanline und Tiles, Multipart (Blender „Multi-Layer“), half/float/uint, Kompression NONE, RLE, ZIPS, ZIP, PIZ, PXR24, DWAA, DWAB, Data/Display-Window (Overscan wird beschnitten).
Nicht unterstützt: B44/B44A, HTJ2K, Deep-EXR, gekachelte PIZ/DWA-Dateien und bei DWA Kanäle außer R/G/B/A/Y. Der Knoten sagt dann, welche Kanäle fehlen.

**Schreiben:** **Write EXR** in der Kopfleiste schreibt den aktuellen Frame als EXR (half, ZIP) in den Medienpool, in der Desktop-App neben die anderen Renders im Projektordner. Per MCP: `fusion_render_exr` mit `type` (`half`/`float`), `compression` (`none`, `rle`, `zips`, `zip`, `pxr24`) und optional `nodeId`, um einen einzelnen Knoten zu schreiben.

**Übung:** Lade einen Blender-Multilayer-EXR, stelle den Read-Knoten auf `ViewLayer.Depth` und hänge ihn an den Depth-Eingang des Lens-Knotens, während ein zweiter Read den Combined-Pass liefert. So bekommst du echten Tiefen-Defocus aus dem Renderer statt einer geschätzten Tiefe.

---

## 4. Übungen

Jede Übung legt eine **neue** Komposition an. Deine eigenen Kompositionen bleiben unverändert. **Prüfen** rendert deinen Graph mit dem Float-Renderer und misst echte Pixelwerte. **Messwerte zeigen** verrät, was gemessen wurde. **Lösung zeigen** legt die Musterlösung als eigene Komposition daneben.

### Übung 1 · Premultiplied: Alpha kopieren und vormultiplizieren (Grundlagen)
**Ziel:** Die orange Farbfläche soll nur innerhalb der runden Matte über dem Schachbrett liegen, mit weicher, sauberer Kante.
1. *FG_Farbe* auswählen, Tab → **Copy**. Matte an den A-Eingang des Copy hängen (A.a → a).
2. Nach dem Copy **Premult** einfügen (P).
3. Premult an den A-Eingang des Merge hängen. Der Hintergrund bleibt auf B.
4. Viewer: Kanal **A** prüfen (weißer Kreis), dann **RGB**. In den Ecken ist das Schachbrett zu sehen.

*Lernziel:* Eine Alpha allein stanzt nichts aus. Erst Premult macht RGB außerhalb der Matte schwarz, und erst dann rechnet over richtig.

### Übung 2 · Doppeltes Premult finden (Grundlagen)
**Ziel:** Der Kreis über dem hellen Hintergrund hat einen dunklen Saum. Finde die Ursache und behebe sie, ohne die Kante zu verändern.
1. Viewer auf Premult1 und Premult2 schalten und die Kante vergleichen (**Px** an, Maus auf die Kante).
2. Den überflüssigen Premult deaktivieren (D) oder löschen.
3. Erneut prüfen.

*Lernziel:* Bei alpha 0.5 ergibt doppeltes Premult 0.25 statt 0.5 Farbe, also einen dunklen Rand. Das ist der Klassiker bei CG-Renders, die schon vormultipliziert ankommen.

### Übung 3 · Grade auf vormultiplizierten Bildern (Aufbau)
**Ziel:** Der Grade soll das Element mit lift aufhellen, ohne dass sich die Fläche außerhalb des Kreises über den ganzen Hintergrund legt.
1. Viewer auf den Merge: Die ganze Fläche ist aufgehellt.
2. Im Grade-Panel das Häkchen **(un)premult by alpha** setzen.
3. Vergleichen: Nur der Kreis ist heller, der Hintergrund bleibt unverändert.

*Lernziel:* lift addiert auch dort, wo alpha 0 ist. Unpremult → Grade → Premult beschränkt die Korrektur auf das Element.

### Übung 4 · Merge-Operationen: in, out, stencil, mask (Aufbau)
**Ziel:** Zeige nur den Teil des blauen Rechtecks (A), der innerhalb des Kreises (B) liegt.
1. Merge1 auswählen.
2. operation von **over** auf **in** stellen.
3. Danach **out**, **mask**, **stencil** und **atop** ausprobieren und zum Prüfen wieder **in** einstellen.

*Lernziel:* Holdouts und Mattes kombinierst du mit Merge-Operationen statt mit Roto.

### Übung 5 · Keying-Pipeline: Key → Despill → Premult → Merge (Aufbau)
**Ziel:** Stanze die Person aus dem Greenscreen und setze sie vor den neuen Hintergrund (Verlauf), ohne grünen Rand.
1. Nach *Person* einen **IBKKeyer** einfügen: screen type *green*, pick = Screen-Farbe 0.05 / 0.55 / 0.1, *premultiply result* an.
2. Alternativ: **Keyer** (greenscreen) → **Despill** → **Premult**.
3. Ergebnis an den A-Eingang von Merge1 hängen. *BG_Neu* liegt auf B.
4. Viewer auf **A**: Die Person ist weiß, der Screen schwarz.

*Lernziel:* Die Reihenfolge zählt. Der Keyer liefert die Alpha, Despill entfernt das grüne Streulicht aus RGB, und erst das vormultiplizierte Ergebnis geht in den Merge.

### Übung 6 · Kanäle verschieben mit Shuffle (Aufbau)
**Ziel:** Mache aus dem Rot-Kanal des Verlaufs eine Matte: Alpha = Rot, RGB weiß und vormultipliziert.
1. Nach *Verlauf* einen **Shuffle** einfügen.
2. alpha ← r, red/green/blue ← 1.
3. Danach **Premult**. Viewer auf A prüfen.

*Lernziel:* Mattes kommen oft aus anderen Kanälen (Luminanz, ID-Pässe, Depth). Shuffle ist dafür das Werkzeug.

### Übung 7 · Matte-Kanten: Erode und weiche Kante (Aufbau)
**Ziel:** Die Matte des Rechtecks ist 6 px zu groß. Verkleinere sie um 6 px und gib ihr eine weiche Kante von etwa 4 px.
1. Nach *Matte_zu_gross* einen **FilterErode** einfügen: size 6, channels *alpha*.
2. Danach **Blur** mit size 4 auf alpha.
3. Zum Schluss **Premult**.

*Lernziel:* Erst die Kante schrumpfen, dann weich machen. Umgekehrt wandert die Kante wieder nach außen.

### Übung 8 · Licht ist linear: plus und SoftClip (Profi)
**Ziel:** Zwei Lichter sollen sich addieren wie echtes Licht (heller in der Überlappung), und die Spitzlichter sollen weich unter 1.0 auslaufen.
1. Bei Merge1 und Merge2 die operation auf **plus** stellen.
2. Viewer: Pixelwerte in der Mitte lesen. Sie liegen über 1.0 (**Clip** zeigt es farbig).
3. Nach Merge2 einen **SoftClip** einfügen.

*Lernziel:* Licht wird addiert, nicht gescreent. Über 1.0 ist kein Fehler. Du entscheidest bewusst, wie es in den Displaybereich kommt.

### Übung 9 · Objektiv-Look mit dem Lens-Node (Profi)
**Ziel:** Gib dem sauberen CG-Bild einen anamorphotischen Look: einen horizontalen Lichtstreifen am hellen Licht und abgedunkelte Ecken.
1. Vor dem Write einen **Lens** einfügen (L).
2. preset **Anamorphic Blue Streak** wählen oder streak und vignette selbst setzen.
3. Viewer: **f/** kurz hochziehen und den Streifen ansehen.

*Lernziel:* Objektivfehler machen CG glaubwürdig. Streak, Vignette, Halation und Korn wirken am stärksten, wenn das Bild linear ist und echte Spitzlichter über 1.0 hat.

---

## 5. Weiterüben

- Baue Übung 5 mit **ChromaKeyer** und vergleiche die Kanten mit IBKKeyer (Viewer-Wipe: A = IBK, B = Chroma).
- Lege in Übung 8 einen **Glow** (plus) über das Ergebnis und kontrolliere mit **Clip**, wo Werte über 1 entstehen.
- Gib in Übung 9 eine Tiefen-Matte (Ramp) auf den Depth-Eingang des Lens und stelle *useDepth* an: Der Defocus nimmt dann nach hinten zu.
- Per MCP: `nuke_exercise_list`, `nuke_exercise_load`, `nuke_exercise_check`. Damit kann ein Agent dich durch die Übungen führen und deinen Graph prüfen.
