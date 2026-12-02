import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Clapperboard, Film, Pause, Play, Sparkles, Upload, Wand2 } from 'lucide-react';
import * as THREE from 'three';
import type { MediaItem, ReferenceItem, ShotPrompt } from '../types';
import { PrevisEngine } from '../previs/PrevisEngine.ts';
import { applyMove, buildPrevisFromStoryboard, cameraForShot, detectMove, sceneDuration, shotAtTime, type CameraMove } from '../previs/staging.ts';
import { createMannequin } from '../previs/mannequin.ts';
import { loadRig, retargetOntoMannequin } from '../previs/retarget.ts';
import { PREVIS_ACTIONS, emptyPrevisState, type PrevisAction, type PrevisScene, type PrevisShot, type PrevisShotSize, type PrevisState } from '../previs/types.ts';
import { generate3dWithFalTrellis2 } from '../services/falAiService';
import { registerLiveCommands } from '../mcp/liveCommands';
import { PREVIS_LIVE, describePrevis, describeScene } from '../previs/mcpModel.ts';
import { fileToBase64 } from '../utils/helpers';

/**
 * 3D Previs: builds every script scene in 3D from the storyboard (set, mannequins,
 * one camera per shot), plays it as an animatic that cuts camera to camera, and
 * sends frames back to the storyboard or records the animatic as a video.
 */

type Props = {
  previs: PrevisState | null;
  onChange: (next: PrevisState) => void;
  shotPrompts: ShotPrompt[];
  references: ReferenceItem[];
  setShotPrompts: (update: (prev: ShotPrompt[]) => ShotPrompt[]) => void;
  onAddMedia: (item: MediaItem) => void;
};

const SIZES: PrevisShotSize[] = ['ECU', 'CU', 'MCU', 'MS', 'MLS', 'WS', 'EWS'];
const SIZE_LABEL: Record<PrevisShotSize, string> = { ECU: 'Detail', CU: 'Groß', MCU: 'Nah', MS: 'Halbnah', MLS: 'Amerikanisch', WS: 'Totale', EWS: 'Weite Totale' };
const ACTION_LABEL: Record<PrevisAction, string> = { idle: 'Steht', walk: 'Geht', run: 'Rennt', talk: 'Spricht', sit: 'Setzt sich', point: 'Zeigt', punch: 'Schlägt', fall: 'Fällt', wave: 'Winkt', look: 'Schaut sich um' };
const MOVES: Array<{ id: CameraMove; label: string }> = [
  { id: 'static', label: 'Statisch' }, { id: 'push', label: 'Ranfahrt' }, { id: 'pull', label: 'Rückfahrt' },
  { id: 'truck', label: 'Seitwärts' }, { id: 'crane', label: 'Kran hoch' }, { id: 'orbit', label: 'Kreisfahrt' },
];

const formatTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const PrevisWorkspace: React.FC<Props> = ({ previs, onChange, shotPrompts, references, setShotPrompts, onAddMedia }) => {
  const state = previs || emptyPrevisState();
  const scene = state.scenes.find((s) => s.id === state.activeSceneId) || state.scenes[0] || null;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PrevisEngine | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [clipMap, setClipMap] = useState<Map<string, THREE.AnimationClip>>(new Map());
  const recordSignal = useRef({ cancelled: false });
  const total = scene ? sceneDuration(scene) : 0;
  const current = scene && scene.shots.length ? shotAtTime(scene, time) : null;
  const selectedShot = scene?.shots.find((s) => s.id === selectedShotId) || (current ? scene!.shots[current.index] : null);

  const update = useCallback((next: PrevisState) => onChange(next), [onChange]);
  const updateScene = useCallback((patch: (s: PrevisScene) => PrevisScene) => {
    if (!scene) return;
    update({ ...state, scenes: state.scenes.map((s) => (s.id === scene.id ? patch(s) : s)) });
  }, [scene, state, update]);
  const updateShot = (shotId: string, patch: (s: PrevisShot) => PrevisShot) => updateScene((s) => ({ ...s, shots: s.shots.map((shot) => (shot.id === shotId ? patch(shot) : shot)) }));

  // Engine lifecycle
  useEffect(() => {
    if (!canvasRef.current) return;
    const engine = new PrevisEngine(canvasRef.current);
    engineRef.current = engine;
    const resize = () => {
      const host = hostRef.current;
      if (!host) return;
      const width = host.clientWidth;
      const height = Math.round((width * 9) / 16);
      engine.resize(width, height);
      engine.render();
    };
    resize();
    const observer = new ResizeObserver(resize);
    if (hostRef.current) observer.observe(hostRef.current);
    return () => { observer.disconnect(); engine.dispose(); engineRef.current = null; };
  }, []);

  // Imported clips (retargeted once onto a reference mannequin; bone names are shared).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const map = new Map<string, THREE.AnimationClip>();
      for (const clip of state.clips || []) {
        try {
          const rig = await loadRig(clip.url, clip.source === 'fbx' || clip.source === 'mixamo' ? 'fbx' : 'glb');
          const [first] = retargetOntoMannequin(createMannequin('#888'), rig);
          if (first) map.set(clip.id, first);
        } catch (error) {
          console.warn('Previs clip failed', clip.name, error);
        }
      }
      if (!cancelled) setClipMap(map);
    };
    void load();
    return () => { cancelled = true; };
  }, [state.clips]);

  useEffect(() => { engineRef.current?.setImportedClips(clipMap); }, [clipMap]);

  // Rebuild the 3D scene when the scene's structure changes.
  const structureKey = scene ? JSON.stringify({ id: scene.id, loc: scene.location, actors: scene.actors, props: scene.props }) : '';
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !scene) return;
    engine.setScene(scene);
    engine.evaluate(time);
    engine.render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureKey]);

  // Draw on every time / shot change.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !scene) return;
    engine.updateShots(scene);
    engine.evaluate(time);
    engine.render();
  }, [time, scene]);

  // Playback clock
  useEffect(() => {
    if (!playing || !scene) return;
    const started = performance.now() - time * 1000;
    let handle = 0;
    const tick = () => {
      const t = (performance.now() - started) / 1000;
      if (t >= total) { setTime(0); setPlaying(false); return; }
      setTime(t);
      handle = window.setTimeout(tick, 1000 / 30);
    };
    tick();
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, scene?.id, total]);

  const buildFromStoryboard = (skipConfirm = false) => {
    if (!shotPrompts.length) { setStatus('Das Storyboard hat noch keine Shots. Lege Shots im Project Space an.'); return null; }
    if (!skipConfirm && state.scenes.length && !window.confirm('Den Previs aus dem Storyboard neu bauen? Bisherige Previs-Szenen werden ersetzt.')) return null;
    const built = buildPrevisFromStoryboard(shotPrompts, references, uid);
    update({ ...built, clips: state.clips });
    setTime(0);
    setSelectedShotId(null);
    setStatus(`${built.scenes.length} Szenen mit ${built.scenes.reduce((n, s) => n + s.shots.length, 0)} Shots gebaut.`);
    return built;
  };

  const recomputeCamera = (shot: PrevisShot, patch: Partial<PrevisShot>, move?: CameraMove) => {
    if (!scene) return;
    const next = { ...shot, ...patch };
    const subjects = scene.actors.filter((a) => next.subjects.includes(a.id));
    const others = scene.actors.filter((a) => !next.subjects.includes(a.id));
    const cameraStart = cameraForShot(next.size, next.angle, subjects, others);
    updateShot(shot.id, () => ({ ...next, cameraStart, cameraEnd: applyMove(cameraStart, move ?? detectMove(next.description)) }));
  };

  const jumpToShot = (index: number) => {
    if (!scene) return;
    const start = scene.shots.slice(0, index).reduce((s, shot) => s + shot.durationS, 0);
    setTime(start + 0.001);
    setSelectedShotId(scene.shots[index].id);
  };

  const framesToStoryboard = async () => {
    const engine = engineRef.current;
    if (!engine || !scene) return;
    setBusy('Frames werden gerendert …');
    try {
      const frames = scene.shots.map((shot, index) => ({ shot, url: engine.captureShot(index, 0.5) }));
      updateScene((s) => ({ ...s, shots: s.shots.map((shot) => ({ ...shot, frameUrl: frames.find((f) => f.shot.id === shot.id)?.url })) }));
      setShotPrompts((prev) => prev.map((sp) => {
        const frame = frames.find((f) => f.shot.shotNumber === sp.shot);
        return frame ? { ...sp, sketchUrl: frame.url, analysisNotes: [...(sp.analysisNotes || []).filter((n) => !n.startsWith('Previs:')), `Previs: ${frame.shot.size} ${SIZE_LABEL[frame.shot.size]}, ${frame.shot.durationS}s`] } : sp;
      }));
      setStatus(`${frames.length} Previs-Frames als Skizzen ins Storyboard gelegt.`);
    } finally {
      setBusy(null);
      engine.evaluate(time);
      engine.render();
    }
  };

  const recordAnimatic = async () => {
    const engine = engineRef.current;
    if (!engine || !scene) return;
    setPlaying(false);
    recordSignal.current = { cancelled: false };
    setBusy('Animatic wird aufgenommen (Echtzeit) …');
    try {
      const blob = await engine.recordAnimatic((t, all) => setTime(Math.min(t, all)), recordSignal.current);
      const url = URL.createObjectURL(blob);
      onAddMedia({ id: uid('previs'), name: `previs_${scene.slugline.replace(/[^a-z0-9]+/gi, '_').slice(0, 30)}.webm`, type: 'video', url, source: 'generated', generatedBy: '3D Previs', duration: total });
      setStatus('Animatic liegt in den Medien.');
    } catch (error) {
      setStatus(`Aufnahme fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const importClip = async (file: File) => {
    setBusy(`${file.name} wird übertragen …`);
    try {
      const base64 = await fileToBase64(file);
      const ext = file.name.split('.').pop()?.toLowerCase() || 'fbx';
      const url = `data:${ext === 'fbx' ? 'application/octet-stream' : 'model/gltf-binary'};base64,${base64}`;
      const rig = await loadRig(url, ext);
      const clips = retargetOntoMannequin(createMannequin('#888'), rig);
      if (!clips.length) throw new Error('Keine Animation in der Datei.');
      const entry = { id: uid('clip'), name: file.name.replace(/\.[^.]+$/, ''), url, source: (ext === 'fbx' ? 'mixamo' : 'glb') as 'mixamo' | 'glb' };
      update({ ...state, clips: [...(state.clips || []), entry] });
      setStatus(`„${entry.name}“ auf die Puppe übertragen — jetzt in jeder Aktion wählbar.`);
    } catch (error) {
      setStatus(`Import fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const propFromImage = async (file: File) => {
    if (!scene) return;
    setBusy('Trellis 2 baut das 3D-Modell …');
    try {
      const base64 = await fileToBase64(file);
      const result = await generate3dWithFalTrellis2({ base64, mimeType: file.type || 'image/png' }, { name: file.name });
      updateScene((s) => ({ ...s, props: [...s.props, { id: uid('prop'), name: file.name.replace(/\.[^.]+$/, ''), kind: 'model', modelUrl: result.meshUrl, position: [0, 0, -1.5], yaw: 0, size: [1, 1, 1], color: '#888888' }] }));
      onAddMedia(result);
      setStatus('3D-Prop aus Trellis 2 steht im Set.');
    } catch (error) {
      setStatus(`Trellis fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  // ---------- MCP live commands (src/mcp/modules/previsTools.ts) ----------
  const settle = () => new Promise((r) => setTimeout(r, 160));
  const liveRef = useRef<Record<string, (args: Record<string, any>) => unknown>>({});
  const latest = useRef({ state, scene });
  latest.current = { state, scene };
  const pickShotIndex = (sc: PrevisScene, args: Record<string, any>) => {
    const byNumber = args.shotNumber !== undefined ? sc.shots.findIndex((s) => s.shotNumber === Number(args.shotNumber)) : -1;
    const index = byNumber >= 0 ? byNumber : args.index !== undefined ? Number(args.index) : args.shotId ? sc.shots.findIndex((s) => s.id === args.shotId) : -1;
    if (!(index >= 0 && index < sc.shots.length)) throw new Error('Shot nicht gefunden (shotNumber, index oder shotId).');
    return index;
  };
  const requireScene = () => {
    const sc = latest.current.scene;
    if (!sc) throw new Error('Noch kein Previs. Erst previs_build_from_storyboard.');
    return sc;
  };
  liveRef.current = {
    [PREVIS_LIVE.state]: () => describePrevis(latest.current.state),
    [PREVIS_LIVE.build]: async () => {
      const built = buildFromStoryboard(true);
      if (!built) throw new Error('Das Storyboard hat noch keine Shots.');
      await settle();
      return describePrevis(built);
    },
    [PREVIS_LIVE.selectScene]: async (args) => {
      const st = latest.current.state;
      const target = st.scenes.find((s) => s.id === args.sceneId) || st.scenes[Number(args.index)];
      if (!target) throw new Error('Szene nicht gefunden.');
      update({ ...st, activeSceneId: target.id });
      setTime(0);
      await settle();
      return describeScene(target);
    },
    [PREVIS_LIVE.setShot]: async (args) => {
      const sc = requireScene();
      const index = pickShotIndex(sc, args);
      const shot = sc.shots[index];
      const patch: Partial<PrevisShot> = {};
      if (args.durationS !== undefined) patch.durationS = Math.max(0.5, Math.min(30, Number(args.durationS)));
      if (args.size) patch.size = args.size;
      if (args.angle) patch.angle = args.angle;
      if (typeof args.description === 'string') patch.description = args.description;
      if (Array.isArray(args.subjects)) patch.subjects = args.subjects.map(String);
      if (Array.isArray(args.beats)) {
        patch.beats = shot.beats.map((beat) => {
          const change = args.beats.find((b: any) => b.actorId === beat.actorId);
          if (!change) return beat;
          const action = String(change.action || beat.action);
          return action.startsWith('clip:') ? { ...beat, action: 'idle', clipId: action.slice(5) } : { ...beat, action: action as PrevisAction, clipId: undefined };
        });
      }
      const next = { ...shot, ...patch };
      const needsCamera = Boolean(patch.size || patch.angle || patch.subjects || args.move);
      let updated = next;
      if (needsCamera) {
        const subjects = sc.actors.filter((a) => next.subjects.includes(a.id));
        const others = sc.actors.filter((a) => !next.subjects.includes(a.id));
        const cameraStart = cameraForShot(next.size, next.angle, subjects, others);
        updated = { ...next, cameraStart, cameraEnd: applyMove(cameraStart, (args.move as CameraMove) || detectMove(next.description)) };
      }
      const st = latest.current.state;
      update({ ...st, scenes: st.scenes.map((s) => (s.id === sc.id ? { ...s, shots: s.shots.map((x) => (x.id === shot.id ? updated : x)) } : s)) });
      jumpToShot(index);
      await settle();
      return describeScene(latest.current.scene!).shots[index];
    },
    [PREVIS_LIVE.view]: async (args) => {
      const sc = requireScene();
      const engine = engineRef.current;
      if (!engine) throw new Error('3D-Ansicht nicht bereit.');
      engine.updateShots(sc);
      const index = pickShotIndex(sc, args);
      const at = args.at !== undefined ? Math.max(0, Math.min(1, Number(args.at))) : 0.5;
      const url = engine.captureShot(index, at, 1024, 576);
      engine.evaluate(time);
      engine.render();
      const shot = sc.shots[index];
      return { url, label: `Shot ${shot.shotNumber ?? index + 1} · ${shot.size} · ${shot.durationS}s · ${shot.label}` };
    },
    [PREVIS_LIVE.framesToStoryboard]: async () => {
      requireScene();
      await framesToStoryboard();
      await settle();
      return { ok: true, shots: latest.current.scene?.shots.length || 0 };
    },
    [PREVIS_LIVE.recordAnimatic]: async () => {
      requireScene();
      await recordAnimatic();
      return { ok: true };
    },
  };
  useEffect(() => registerLiveCommands(Object.fromEntries(
    Object.values(PREVIS_LIVE).map((name) => [name, (args: Record<string, unknown>) => liveRef.current[name](args)]),
  )), []);

  const shotStrip = useMemo(() => (scene ? scene.shots.map((shot, index) => ({ shot, index, width: total ? (shot.durationS / total) * 100 : 0 })) : []), [scene, total]);
  const actionOptions = [...PREVIS_ACTIONS.map((a) => ({ id: a, label: ACTION_LABEL[a] })), ...(state.clips || []).map((c) => ({ id: `clip:${c.id}`, label: `Mixamo · ${c.name}` }))];

  return (
    <div className="flex h-full min-h-0 bg-[#141417] text-gray-100" data-automation-id="previs.workspace">
      <aside className="w-60 shrink-0 border-r border-white/5 p-3 space-y-3 overflow-y-auto">
        <div className="flex items-center gap-2 text-sm font-semibold"><Clapperboard size={16} /> 3D Previs</div>
        <button type="button" className="w-full rounded-lg bg-violet-600 hover:bg-violet-500 px-3 py-2 text-xs font-semibold flex items-center justify-center gap-2" onClick={() => buildFromStoryboard()} data-automation-id="previs.build">
          <Wand2 size={14} /> Aus Storyboard bauen
        </button>
        <p className="text-[11px] text-gray-500 leading-snug">Baut jede Szene in 3D: Raum aus der Slugline, Figuren aus dem Cast, pro Shot eine Kamera (Einstellungsgröße, Winkel, Fahrt) und die Aktionen aus der Beschreibung.</p>
        <div className="text-[10px] uppercase tracking-wide text-gray-500 pt-2">Szenen</div>
        {state.scenes.length === 0 && <div className="text-xs text-gray-500">Noch keine Szene.</div>}
        {state.scenes.map((s) => (
          <button key={s.id} type="button" onClick={() => { update({ ...state, activeSceneId: s.id }); setTime(0); setSelectedShotId(null); }}
            className={`w-full text-left rounded-lg px-3 py-2 text-xs ${s.id === scene?.id ? 'bg-white/10' : 'hover:bg-white/5'}`}>
            <div className="font-medium truncate">{s.slugline}</div>
            <div className="text-gray-500">{s.shots.length} Shots · {formatTime(sceneDuration(s))}</div>
          </button>
        ))}
        <div className="text-[10px] uppercase tracking-wide text-gray-500 pt-2">Animationen</div>
        <label className="w-full rounded-lg bg-white/5 hover:bg-white/10 px-3 py-2 text-xs flex items-center gap-2 cursor-pointer">
          <Upload size={13} /> Mixamo-FBX / GLB importieren
          <input type="file" accept=".fbx,.glb,.gltf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importClip(f); }} />
        </label>
        {(state.clips || []).map((c) => <div key={c.id} className="text-[11px] text-gray-400 truncate">• {c.name}</div>)}
        <p className="text-[10px] text-gray-600 leading-snug">Eingebaut: Stehen, Gehen, Rennen, Sprechen, Sitzen, Zeigen, Schlagen, Fallen, Winken, Umschauen. Eigene Mixamo-Clips werden auf die Puppe übertragen (Retargeting).</p>
        <div className="text-[10px] uppercase tracking-wide text-gray-500 pt-2">Set</div>
        <label className={`w-full rounded-lg bg-white/5 hover:bg-white/10 px-3 py-2 text-xs flex items-center gap-2 ${scene ? 'cursor-pointer' : 'opacity-40 pointer-events-none'}`}>
          <Box size={13} /> Prop aus Bild (Trellis 2)
          <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void propFromImage(f); }} />
        </label>
      </aside>

      <main className="flex-1 min-w-0 flex flex-col p-4 gap-3">
        <div ref={hostRef} className="relative w-full rounded-xl overflow-hidden bg-black" style={{ aspectRatio: '16 / 9', maxHeight: 'calc(100vh - 260px)' }}>
          <canvas ref={canvasRef} className="w-full h-full block" />
          {!scene && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center text-sm text-gray-400 gap-2 p-6">
              <Clapperboard size={28} />
              Baue den Previs aus dem Storyboard. Jede Szene wird in 3D aufgebaut und Shot für Shot als Animatic abgespielt.
            </div>
          )}
          {scene && current && (
            <div className="absolute left-3 top-3 rounded-md bg-black/60 px-2 py-1 text-[11px] font-medium">
              {scene.shots[current.index].label} · {SIZE_LABEL[scene.shots[current.index].size]} · {formatTime(time)} / {formatTime(total)}
            </div>
          )}
          {busy && <div className="absolute inset-x-0 bottom-0 bg-black/70 px-3 py-2 text-xs flex items-center gap-2"><span className="psx-spinner" /> {busy}</div>}
        </div>

        {scene && (
          <>
            <div className="flex items-center gap-3">
              <button type="button" className="rounded-full bg-white text-black w-9 h-9 grid place-items-center" onClick={() => setPlaying((p) => !p)} disabled={Boolean(busy)} data-automation-id="previs.play">
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <input type="range" min={0} max={Math.max(0.01, total)} step={0.01} value={time} onChange={(e) => { setPlaying(false); setTime(Number(e.target.value)); }} className="flex-1" />
              <button type="button" className="rounded-lg bg-white/10 hover:bg-white/15 px-3 py-2 text-xs flex items-center gap-2" onClick={() => void framesToStoryboard()} disabled={Boolean(busy)} data-automation-id="previs.frames">
                <Sparkles size={13} /> Frames → Storyboard
              </button>
              <button type="button" className="rounded-lg bg-white/10 hover:bg-white/15 px-3 py-2 text-xs flex items-center gap-2" onClick={() => void recordAnimatic()} disabled={Boolean(busy)} data-automation-id="previs.record">
                <Film size={13} /> Animatic aufnehmen
              </button>
            </div>
            <div className="flex w-full h-12 rounded-lg overflow-hidden gap-px bg-white/5">
              {shotStrip.map(({ shot, index, width }) => (
                <button key={shot.id} type="button" onClick={() => jumpToShot(index)} style={{ width: `${width}%` }}
                  className={`relative h-full px-1 text-left overflow-hidden ${current?.index === index ? 'bg-violet-600/70' : 'bg-white/5 hover:bg-white/10'}`} title={shot.description}>
                  {shot.frameUrl && <img src={shot.frameUrl} alt="" className="absolute inset-0 w-full h-full object-cover opacity-40" />}
                  <span className="relative text-[10px] font-semibold">{shot.label}</span>
                  <span className="relative block text-[9px] text-gray-300">{shot.size} · {shot.durationS}s</span>
                </button>
              ))}
            </div>
          </>
        )}
        {status && <div className="text-xs text-gray-400">{status}</div>}
      </main>

      <aside className="w-72 shrink-0 border-l border-white/5 p-3 space-y-3 overflow-y-auto">
        {selectedShot && scene ? (
          <>
            <div className="text-[10px] uppercase tracking-wide text-gray-500">Shot {selectedShot.label}</div>
            <p className="text-xs text-gray-300 leading-snug">{selectedShot.description || '—'}</p>
            {selectedShot.dialogue && <p className="text-xs text-violet-300">„{selectedShot.dialogue}“</p>}
            <label className="block text-[11px] text-gray-400">Dauer (s)
              <input type="number" min={0.5} max={30} step={0.1} value={selectedShot.durationS} onChange={(e) => updateShot(selectedShot.id, (s) => ({ ...s, durationS: Math.max(0.5, Number(e.target.value) || 1) }))} className="mt-1 w-full rounded-md bg-black/30 border border-white/10 px-2 py-1 text-xs" />
            </label>
            <label className="block text-[11px] text-gray-400">Einstellungsgröße
              <select value={selectedShot.size} onChange={(e) => recomputeCamera(selectedShot, { size: e.target.value as PrevisShotSize })} className="mt-1 w-full rounded-md bg-black/30 border border-white/10 px-2 py-1 text-xs">
                {SIZES.map((s) => <option key={s} value={s}>{s} · {SIZE_LABEL[s]}</option>)}
              </select>
            </label>
            <label className="block text-[11px] text-gray-400">Kamerawinkel
              <select value={selectedShot.angle} onChange={(e) => recomputeCamera(selectedShot, { angle: e.target.value as PrevisShot['angle'] })} className="mt-1 w-full rounded-md bg-black/30 border border-white/10 px-2 py-1 text-xs">
                <option value="eye">Augenhöhe</option><option value="low">Untersicht</option><option value="high">Aufsicht</option><option value="overhead">Top-down</option>
              </select>
            </label>
            <label className="block text-[11px] text-gray-400">Kamerafahrt
              <select defaultValue={detectMove(selectedShot.description)} onChange={(e) => recomputeCamera(selectedShot, {}, e.target.value as CameraMove)} className="mt-1 w-full rounded-md bg-black/30 border border-white/10 px-2 py-1 text-xs">
                {MOVES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
            <div className="text-[10px] uppercase tracking-wide text-gray-500 pt-2">Im Bild</div>
            {scene.actors.map((actor) => {
              const beat = selectedShot.beats.find((b) => b.actorId === actor.id);
              const value = beat?.clipId ? `clip:${beat.clipId}` : beat?.action || 'idle';
              return (
                <div key={actor.id} className="space-y-1">
                  <label className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={selectedShot.subjects.includes(actor.id)} onChange={(e) => recomputeCamera(selectedShot, { subjects: e.target.checked ? [...selectedShot.subjects, actor.id] : selectedShot.subjects.filter((id) => id !== actor.id) })} />
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: actor.color }} /> {actor.name}
                  </label>
                  <select value={value} onChange={(e) => {
                    const v = e.target.value;
                    updateShot(selectedShot.id, (s) => ({ ...s, beats: s.beats.map((b) => (b.actorId === actor.id ? (v.startsWith('clip:') ? { ...b, action: 'idle', clipId: v.slice(5) } : { ...b, action: v as PrevisAction, clipId: undefined }) : b)) }));
                  }} className="w-full rounded-md bg-black/30 border border-white/10 px-2 py-1 text-xs">
                    {actionOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </div>
              );
            })}
          </>
        ) : (
          <div className="text-xs text-gray-500">Wähle einen Shot in der Leiste unter dem Bild.</div>
        )}
      </aside>
    </div>
  );
};

export default PrevisWorkspace;
