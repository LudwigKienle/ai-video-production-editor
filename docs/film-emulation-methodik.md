# Film Emulation v3.1 – Methodik und Grenzen

Stand 2026-12-05. Gilt für den datenbasierten Kern des Effekts `buckswood-post-plugins.film-emulation` (Stocks „Vision3 50D 5203 on 2383 (data)“ und „Vision3 500T 5219 on 2383 (data)“) und für die LUTs unter `luts/film-emulation/`.

**Kurz:** Die Emulation rechnet aus den veröffentlichten Kodak-Datenblättern, nicht aus eigenen Messungen an Filmstreifen. Sie bildet die Kette Negativ → Kopie → Projektion physikalisch nach und liegt in Tonkurve und Farbe in der Nähe etablierter 2383-LUTs, trifft sie aber nicht exakt. Drei Größen sind kalibrierte Annahmen und unten benannt.

## 1. Daten

| Material | Quelle | Datei |
|---|---|---|
| KODAK VISION3 50D 5203 (Negativ, ECN-2) | Kodak-Datenblatt H-1-5203 | `src/fx/effects/filmEmulation/spectral/data/kodak-5203.json` |
| KODAK VISION3 500T 5219 (Negativ, ECN-2) | Kodak-Datenblatt H-1-5219 | `…/data/kodak-5219.json` |
| KODAK VISION Color Print Film 2383 (ECP-2D) | Kodak-Datenblatt H-1-2383 (März 2022) | `…/data/kodak-2383.json` |

Je Material sind drei Kurvensätze erfasst: Kennlinien (Dichte über log Belichtung, Status M beim Negativ, Status A beim Print), spektrale Empfindlichkeit der drei Schichten und spektrale Farbstoffdichten (beim Negativ einschließlich Dmin/Maske). Beim Negativ kommt die rms-Körnigkeit dazu.

**Digitalisierung.** Die Kurven wurden aus den Bitmap-Diagrammen der PDFs per Pixelverfolgung abgelesen, sich kreuzende Kurvenstücke von Hand zugeordnet.

| Größe | Negative | Print 2383 |
|---|---|---|
| Auflösung der Vorlage | 1,2–1,4 px/nm, 180–270 px je Dichteeinheit | 0,6 px/nm, 64 px je Dichteeinheit |
| Dichte | ±0,02 D | ±0,05 D |
| log Belichtung | ±0,02 | ±0,03 |
| Wellenlänge | ±3 nm | ±6 nm |

Die Print-Kennlinien sind eine verallgemeinerte logistische Funktion, an die abgelesenen Punkte angepasst (rms-Fehler 0,011 D). Beim 5203 sind die Achsenbeschriftungen der Empfindlichkeitskurve im PDF versetzt; verwendet wird nur die relative Form je Schicht.

**Nicht enthalten:** Vision3 250D 5207 und Print 2393. Die Datenblätter lagen bei der Erfassung nicht vor.

`scripts/film-emulation-data.mjs` erzeugt aus den JSON-Dateien `spectral/filmData.ts`; ein Test prüft, dass beide übereinstimmen.

## 2. Simulationskette

Code: `src/fx/effects/filmEmulation/spectral/spectral.ts` (Kette) und `lut.ts` (LUT, Farbräume, .cube).

1. **Szene.** Lineares Rec.709-RGB wird als Reflexion in drei Spektralblöcken gedeutet und mit einem Planck-Strahler in der Lichtart des Negativs beleuchtet (5500 K für 5203, 3200 K für 5219).
2. **Negativ.** Das Spektrum belichtet die drei Schichten über ihre Empfindlichkeitskurven. Die Kennlinie liefert je Schicht die Dichte; daraus werden Farbstoffmengen. 18 % Grau liegt auf dem im Datenblatt markierten Normalbelichtungspunkt.
3. **Interimage-Effekt.** Stärker belichtete Nachbarschichten hemmen die Entwicklung, das erhöht die Farbtrennung. Modelliert als Verstärkung der Belichtungsdifferenzen zwischen den Schichten.
4. **Maskenkuppler.** Die Nebenabsorptionen des Cyan-Farbstoffs unter ca. 565 nm und des Magenta-Farbstoffs unter ca. 485 nm werden entfernt, wie es die orange Maske im Kopierprozess bewirkt.
5. **Kopierbelichtung.** Das Negativ wird mit 3200 K auf 2383 kopiert. Die Kopierlichter werden iterativ so gestellt, dass 18 % Grau die LAD-Zieldichte trifft (Displaysignal 0,402).
6. **Print.** Belichtung der Print-Schichten über deren Empfindlichkeit, Kennlinie, Farbstoffmengen. Negativ und Print nutzen analytische Farbstoffkurven: Die neutrale Dichteskala wird über die inverse Densitometer-Matrix in Farbstoffmengen je Schicht zerlegt.
7. **Projektion.** Spektrale Transmission des Prints mit Projektionslicht, CIE-1931-Integration, Umrechnung nach Rec.709 (Gamma 2,4) oder P3-D65 (Gamma 2,6).
8. **Display-Normalisierung.** Print-Schwarz wird auf 0 gesetzt, die Belichtung 2,5 Blenden über Grau (weiße Karte) auf 1. Farben außerhalb des Zielfarbraums werden ab 0,8 weich in den Farbraum geführt, statt hart zu clippen.

Die 3D-LUT tastet diese Kette ab. Ihre Achsen sind der Signalwert der neutralen Skala (−8 bis +6 Blenden um Grau), interpoliert wird tetraedrisch, damit Grautöne exakt bleiben.

## 3. Annahmen und kalibrierte Größen

Diese Punkte stammen nicht aus den Datenblättern:

- **Interimage-Stärke:** 0,35 (5203) und 0,5 (5219). Kalibriert, bis die mittlere Buntheit von 18 Testfarben bei drei Helligkeiten tonneutral bei 0,93–1,0 liegt. Ohne den Effekt läge sie bei 0,64–0,71.
- **Maskenkuppler:** vollständige Kompensation der genannten Nebenabsorptionen. Reale Masken kompensieren nur näherungsweise.
- **Ausgleich der Kopiergradation:** Aus den Rohdaten ergibt sich je Kanal eine unterschiedliche Gradation (R 1,12 / G 0,93 / B 0,81 je Status-M-Dichte). Unausgeglichen kippt die Grauskala stark von kühlen Schatten zu warmen Lichtern. Die Kette gleicht das standardmäßig aus; ein Rest bleibt (siehe 5.).
- **Lichtarten:** Planck-Strahler statt realer Tageslicht-, Xenon- oder Kopierlicht-Spektren.
- **Blockreflexion** statt gemessener Objektspektren. Metamerie realer Oberflächen bildet das Modell nicht ab.
- **Weißpunkt der Ausgabe:** 2,5 Blenden über Grau gelten als Displayweiß.

## 4. LUTs

`node scripts/film-emulation-luts.mts` schreibt nach `luts/film-emulation/` (65³, je ca. 6,6 MB):

| Datei | Eingang | Ausgang | Zweck |
|---|---|---|---|
| `Vision3_5219_2383_LogC3-AWG3_to_Rec709.cube` | ARRI LogC3 / AWG3 | Rec.709 2,4 | volle Kette, szenenbezogen |
| `Vision3_5203_2383_LogC3-AWG3_to_Rec709.cube` | ARRI LogC3 / AWG3 | Rec.709 2,4 | volle Kette, 50D |
| `Vision3_5219_2383_LogC3-AWG3_to_P3D65.cube` | ARRI LogC3 / AWG3 | P3-D65 2,6 | Kino-Ausgabe |
| `Vision3_5219_2383_Cineon-Rec709_to_Rec709.cube` | Cineon-Log, Rec.709-Primärfarben | Rec.709 2,4 | volle Kette, Cineon-Eingang |
| `Vision3_5219_2383_Rec709.cube` | Rec.709 2,4 | Rec.709 2,4 | Look auf fertigem Bild, 35 % Filmtonkurve |
| `IMAX_65mm_Natural_Rec709.cube` | Rec.709 2,4 | Rec.709 2,4 | Standard-Look: Tonwerte bleiben, nur Farbwiedergabe, leicht warm |
| `IMAX_65mm_Natural_LogC3-AWG3_to_Rec709.cube` | ARRI LogC3 / AWG3 | Rec.709 2,4 | dasselbe für Log-Material |

Im Plugin steckt dieselbe Kette als 33³-Textur im Shader. Belichtung, Kopierlichter und Korn wirken davor, Sättigung, Vibrance, Bleach-Bypass und Schwarzweiß danach. Der Regler „Contrast“ blendet zwischen „Tonwerte behalten“ (1,0) und voller Filmtonkurve (1,6).

In DaVinci Resolve wurden die .cube-Dateien nicht geladen; geprüft ist nur das Format (Kopf, Reihenfolge R am schnellsten, Wertebereich) per Test.

## 5. Validierung

**Mittelgrau.** 18 % Grau landet in der vollen Kette auf Signal 0,402 (LAD-Ziel), in den szenenbezogenen LUTs nach der Display-Normalisierung auf 0,43. In den Rec.709-Looks mit „Tonwerte behalten“ bleiben Schwarz, Grau und Weiß exakt stehen.

**Neutrale Skala, 5219 auf 2383 (Signal R G B):**

| Blenden | −4 | −2 | −1 | 0 | +1 | +2 | +3 | +4 |
|---|---|---|---|---|---|---|---|---|
| R | 0,049 | 0,124 | 0,232 | 0,402 | 0,607 | 0,782 | 0,895 | 0,954 |
| G | 0,050 | 0,130 | 0,237 | 0,402 | 0,585 | 0,743 | 0,854 | 0,921 |
| B | 0,041 | 0,128 | 0,244 | 0,402 | 0,565 | 0,704 | 0,808 | 0,877 |

Die Lichter laufen also warm (R−B bis 0,08 bei +2 bis +4 Blenden). Das ist der Rest der ungleichen Kopiergradation. Die Plugin-Stocks und die IMAX-LUTs neutralisieren die Grauskala kanalweise; die szenenbezogenen LUTs lassen diesen Charakter stehen. Systemgamma um Grau: 1,58 (5219) und 1,64 (5203).

**Farben, tonneutral (Signal ein → aus, 5219):** helle Haut 0,78/0,60/0,50 → 0,78/0,60/0,48; dunkle Haut 0,45/0,32/0,26 → 0,45/0,32/0,25; Himmel 0,45/0,60/0,80 → 0,43/0,60/0,79; Laub 0,35/0,45/0,25 → 0,39/0,42/0,26. Haut bleibt praktisch stehen und wird minimal wärmer, Grün wird gedämpft und gelblicher.

**Neon.** Neonrot 1,00/0,10/0,30 → 0,82/0,14/0,24, Neonorange 1,00/0,60/0,10 → 0,97/0,55/0,13, Neonpink 1,00/0,30/0,80 → 0,89/0,37/0,70. Kein Kanal clippt, die Farben werden etwas dichter. Schwachpunkt: Neoncyan 0,05/0,97/0,95 → 0,27/0,89/0,96 beim 5219 – der Rotkanal steigt deutlich, Cyan wird blasser als auf echtem Material zu erwarten.

**Startframes (2048×858, mittlere Helligkeit 0–255 / Sättigung / R−B):**

| Bild | Original | IMAX 65mm – Natural | Vision3 500T/2383 (Daten) | Kodak 2383 (parametrisch) |
|---|---|---|---|---|
| MS002 Shot 4 | 46,1 / 95,8 / 20,3 | 46,3 / 103,4 / 22,6 | 38,5 / 116,3 / 21,0 | 43,9 / 103,7 / 21,5 |
| MS002 Shot 3 | 43,5 / 101,5 / 18,9 | 43,8 / 109,7 / 21,1 | 36,4 / 121,8 / 19,6 | 41,5 / 108,3 / 19,9 |

Der Standard-Look hält die Helligkeit (+0,2), hebt die Sättigung um etwa 8 % und ist eine Spur wärmer. Der Anteil geclippter Pixel bleibt unter 0,1 %.

**Abgleich mit Referenz-LUTs.** Beide Referenzen wurden nur gelesen und auf dieselben Bilder angewandt; nichts daraus steckt im Plugin oder im Repository.

- *Juan Melara, Rec709_Kodak_2383_D65 (Cineon-Log → Rec.709), gegen die Print-Stufe allein:* Grün liegt auf der Grauskala innerhalb von etwa 0,01 Signal (Schatten bis 0,015). Blau weicht bis 0,04 ab, Rot ist in den Lichtern bis 0,08 steiler. Melaras Schatten sind bläulich, die eigenen neutral bis leicht grünlich-warm.
- *Derselbe Vergleich mit der vollen Kette* (Negativ + Print, 400 zufällige Szenenfarben): mittlere Abweichung 0,07 / 0,05 / 0,05 (R/G/B), 95 %-Wert 0,18. Die volle Kette ist gesättigter, weil Melaras LUT nur die Print-Stufe enthält.
- *Nico Fink, ArriLogC3AWG3_Kodak2383:* Diese LUT gibt wieder LogC3/AWG3 aus, kein Displaybild. Für den Vergleich wurde ihr Ergebnis mit der Umkehrung der Eingangskodierung zurückgerechnet. Sie hebt Schwarz auf etwa 0,12 Signal (Grunddichte des Prints, die die eigene Kette auf 0 normalisiert), senkt Grün in den Mitten um etwa 0,05 gegenüber Rot und Blau und entsättigt deutlich. Gegen die eigene Rec.709-LUT: mittlere Abweichung 0,05 / 0,03 / 0,06, 95 %-Wert 0,12. Wegen der fehlenden Display-Transformation ist das ein Vergleich des Charakters, kein Maß für Genauigkeit.

**Automatische Tests.** `spectral.test.ts` (12 Tests: Daten = JSON, Farbmetrik, Grau auf LAD, Grauskala und Gamma, Neutralisierung, Identität im Display-Modus, Buntheit/Haut/Grün, Neon, Gamut-Kompression, LUT gegen Kette p99 < 0,012, Print-Stufe, .cube-Format) und `filmEmulation.test.ts`. WebGL-Shader gegen CPU-Referenz: maximal 0,1 % Abweichung in den acht Fällen des Daten-Kerns.

## 6. Grenzen

- Datenblattwerte beschreiben typische Emulsionen. Charge, Entwicklung, Alterung und das konkrete Kopierwerk sind nicht abgebildet.
- Kein Abgleich mit gemessenen Filmstreifen oder einem gescannten Testchart. Die Aussage „liegt nah an 2383“ stützt sich allein auf die Datenblätter und den Vergleich mit zwei fremden LUTs.
- Die warmen Lichter der szenenbezogenen LUTs sind stärker als bei Melara; ob das echtem 2383 näher kommt, ist ohne Messung offen.
- Sehr gesättigtes Cyan und Grün verlieren mehr Buntheit als auf Film zu erwarten.
- Die LogC3- und Cineon-LUTs erwarten szenenbezogenes Material. Auf fertig gegradeten oder KI-Bildern dunkeln sie stark ab (im Test von Helligkeit 46 auf 24); dafür sind die Rec.709-LUTs und das Plugin gedacht.
- Korn, Halation und Bildstand kommen aus dem parametrischen Teil des Effekts, nicht aus den Daten.
- Der portierte C++-Kern (OFX) kennt die Daten-Stocks noch nicht.
