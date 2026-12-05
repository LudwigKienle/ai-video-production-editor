# VR-/360°-Ebene: Plan

Stand: 5. Dezember 2026. Branch `feat/vr-360`.

## Ziel

360°-Material (gedreht, generiert oder aus einem World Model) soll im Editor
wie normales Material laufen: ansehen, umschauen, auf 16:9 oder 21:9
reframen, mit Keyframes für die Blickrichtung, und als 360°-Datei oder als
flacher Clip exportieren.

## Was der Editor schon hat

- **World (Create › World):** World Labs Marble erzeugt aus Text, Bild,
  360°-Panorama oder Video eine Welt. Assets: Gaussian Splats (SPZ),
  Collider-Mesh (GLB), Panorama, Thumbnail. Das Mesh geht nach Set Design.
- **FX-Engine (`src/fx`):** WebGL2, keyframebare Parameter, gleiche Darstellung
  in Vorschau, Foto-Editor und Export.
- **Set Design:** three.js-3D-Bühne mit Kamerafahrten und Frame-Capture.

Es fehlt: Wiedergabe von equirektangulärem Material als Kugel, Reframe,
360°-Metadaten im Export und ein Weg von „Welt“ zu „Clip auf der Timeline“.

## Stufe 1: Kern (wird jetzt gebaut)

1. **360°-Mathematik (`src/vr/`):** Equirekt ↔ Richtungsvektor,
   Yaw/Pitch/Roll-Rotation, rektilineare Projektion, Little Planet, Stereo
   (Mono, Top/Bottom, Side-by-Side; linkes oder rechtes Auge).
2. **Effekt „360° Reframe“:** Rechnet aus einem equirektangulären Bild die
   Ansicht einer virtuellen Kamera. Yaw, Pitch, Roll und FOV sind
   keyframebar wie jeder FX-Parameter. Ausgabe-Seitenverhältnis wahlweise
   Bildformat, 16:9, 1,85:1, 2,39:1, 9:16 oder 1:1 (mit Balken). Für
   gedrehte Kugeln gibt es außerdem eine Horizont-Korrektur.
3. **360°-Viewer:** Fenster mit Maus-Steuerung (Ziehen = Blickrichtung,
   Mausrad = FOV, Doppelklick = zurück). „Keyframe hier setzen“ schreibt
   die aktuelle Blickrichtung als Keyframe des Reframe-Effekts an der
   Abspielposition.
4. **Spherical Video V2-Metadaten:** Eigener MP4-Box-Schreiber in TypeScript
   (`st3d` + `sv3d` im Video-Sample-Entry, Offsets in `stco`/`co64` werden
   angepasst). Damit erkennen YouTube, Quest-Browser und VLC eine Datei als
   360° (mono oder Top/Bottom-Stereo). Ohne Python-Hilfsprogramm.
5. **MCP-Tools (`vr_*`):** Reframe hinzufügen, Blickrichtung setzen oder
   als Keyframe setzen, Reframe lesen, Richtung aus Pixelposition
   berechnen, 360°-Metadaten in eine exportierte MP4 schreiben.

Der Export eines flachen Clips läuft über den normalen Export, weil der
Reframe ein Effekt ist. Der 360°-Export ist der normale Export ohne Reframe
plus Metadaten-Schritt.

## Stufe 2: World Models als Generator-Knoten (Vorschlag, nicht gebaut)

Ablauf: Bild oder Prompt → 360°-Panorama oder begehbare Welt → Kamerafahrt
rendern → Clip auf der Timeline.

| Weg | Stand (geprüft 5.12.2026) | Einbau |
| --- | --- | --- |
| **World Labs Marble** (schon drin) | API mit Credits: 1 $ pro 1.250 Credits, HQ-Mesh-Export 3.500 Credits (2,80 $); jede Welt liefert auch ein Panorama ([Preise](https://docs.worldlabs.ai/api/pricing)). Dritte schätzen ca. 1,20 $ pro Welt mit Marble 1.1, bis ca. 2,50 $ bei 1.1 Plus. | Panorama direkt als 360°-Clip; Splats in einem Splat-Viewer in Set Design laden und dort die Kamerafahrt rendern. |
| **Google Genie 3 / Project Genie** | Nur Web-Prototyp für Ultra-Abonnenten in den USA, Clips bis 60 s, keine öffentliche API ([Google](https://blog.google/innovation-and-ai/models-and-research/google-deepmind/project-genie/)). | Vorerst nicht einbaubar. Höchstens Bildschirmaufnahmen importieren. |
| **Tencent HY-World 2.0** (Open Source) | Seit April/Mai 2026 Code und Gewichte: Panorama (HY-Pano 2.0), Pfadplanung, Welt-Erweiterung, 3DGS ([GitHub](https://github.com/Tencent-Hunyuan/HY-World-2.0)). HY-Pano-2 hat ca. 80 Mrd. Parameter (braucht Cloud-GPU), es gibt eine kleine Variante mit ca. 425 Mio. Die Lizenz schließt die EU aus: vor Nutzung prüfen. HY-World 2.1 Panorama gibt es als API über OpenRouter. | Generator-Knoten „Panorama“ mit wählbarem Anbieter; lokal nur nach Lizenzprüfung. |
| **Panorama aus Bildmodellen** | Viele Bildmodelle können equirektangulär mit passendem Prompt oder LoRA; Nähte am Rand müssen geprüft werden. | Knoten „360°-Panorama“ in Image Gen mit Naht-Check (linker und rechter Rand). |
| **Blender** (lokal, MCP vorhanden) | Cycles rendert equirektangulär und stereo nativ. | Set-Design-Szene → Blender-Skript mit Panorama-Kamera. |

Vorgeschlagene Reihenfolge für Stufe 2:
1. Marble-Panorama mit einem Klick als 360°-Clip auf die Timeline
   (keine Zusatzkosten, das Panorama ist bei jeder Welt dabei).
2. Splat-Viewer in Set Design (SPZ laden, Kamerafahrt mit vorhandenen
   Keyframes, Rendern als Clip).
3. Generator-Knoten „360°-Panorama“ mit Anbieterwahl und Naht-Check.

## Stufe 3: Headset-Vorschau (optional)

Electron hat auf dem Mac keine WebXR-Laufzeitumgebung für Headsets. Der
praktikable Weg: Der Editor startet einen lokalen Server im WLAN, die Quest
öffnet die Seite im Browser und spielt den 360°-Export per WebXR ab. Für die
Vision Pro geht derselbe Weg über Safari. Das ist ein eigener Schritt nach
Stufe 1.

## Grenzen von Stufe 1

- Reframe von 2:1 auf ein anderes Seitenverhältnis: Der Effekt rendert in die
  Bildgröße der Quelle. Für einen sauberen 16:9-Clip den Clip auf der
  16:9-Timeline füllen lassen oder flach exportieren (Export rechnet in der
  Zielgröße).
- Die Metadaten werden in eine fertige MP4 geschrieben, nicht beim Encoden.
- Räumlicher Ton (Ambisonics) ist nicht enthalten.
