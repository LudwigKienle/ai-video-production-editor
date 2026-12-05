/**
 * Animation area of the set design workspace (Blender's Timeline / Dope Sheet / Graph Editor):
 *
 *   - transport bar: play/pause, loop, frame steps, key jumps, frame number, range, fps, Auto-Key
 *   - Dope Sheet: keys as diamonds per object and channel; select, box select, drag in time
 *   - Graph Editor: the F-curves per channel with bezier handles; drag keys and tangents,
 *     interpolation, easing presets, handle types, zoom and pan, normalised view
 *
 * Edits go through the set design bus (undo/redo), playback through the window's animation
 * player, so the MCP tools (setdesign_anim_*) and this editor always show the same state.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, Eye, EyeOff, KeyRound, Maximize2, Pause, Play, Repeat, SkipBack, SkipForward,
  StepBack, StepForward, Trash2, VolumeX,
} from 'lucide-react';
import type { SetDesignAnimChannel, SetDesignAnimHandleType, SetDesignAnimInterpolation, SetDesignAnimation, SetDesignState } from '../../types';
import {
  AXIS_LABELS, EASING_PRESETS, HANDLE_TYPES, PATH_LABELS, PATH_UNITS,
  applyEasing, channelColor, channelId, copyKeys, deleteKeys, evaluateChannel, keyRefId, keysOf, moveKeys, pasteKeys,
  pathComponents, segmentControlPoints, setHandle, setHandleType, setInterpolation,
  type KeyClipboard, type KeyRef,
} from '../../setdesign/animation.ts';
import { getAnimation } from '../../setdesign/animationCommands.ts';
import { animationPlayer } from '../../setdesign/animationPlayerInstance.ts';
import { findSceneObject } from '../../setdesign/sceneModel.ts';
import { setDesignBus } from '../../setdesign/bus.ts';
import { ObjectIcon, Popup, runCommand, type PopupItem } from './ui.tsx';
import './animationEditor.css';

// ---------------------------------------------------------------------------
// Player hook and shared state

export const usePlayer = () => useSyncExternalStore(animationPlayer.subscribe, animationPlayer.getState, animationPlayer.getState);

/** Pointer over the animation area: the workspace leaves its keys to the editor then. */
export const animationEditorHover = { current: false };

let clipboard: KeyClipboard | null = null;

const ROW = 20;
const RULER = 22;
const LIST_W = 210;

type Mode = 'dopesheet' | 'graph';
type View = { start: number; end: number; vMin: number; vMax: number };
type Row =
  | { kind: 'summary'; id: string }
  | { kind: 'object'; id: string; target: string; name: string; icon: string; channels: SetDesignAnimChannel[] }
  | { kind: 'channel'; id: string; channel: SetDesignAnimChannel; label: string };

type Drag =
  | { kind: 'pan'; x: number; y: number; view: View }
  | { kind: 'scrub' }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; additive: boolean }
  | { kind: 'keys'; x: number; y: number; refs: KeyRef[]; anim: SetDesignAnimation; moved: boolean; lockAxis: boolean }
  | { kind: 'handle'; ref: KeyRef; side: 'left' | 'right'; anim: SetDesignAnimation; moved: boolean };

const iconOf = (scene: SetDesignState, target: string) => {
  const ref = findSceneObject(scene, target);
  if (!ref) return 'box';
  if (ref.kind === 'camera') return 'camera';
  if (ref.kind === 'light') return ref.object.type === 'directional' ? 'sun' : ref.object.type;
  return ref.object.kind === 'model' ? 'model' : ref.object.kind === 'group' ? 'group' : ref.object.primitive || 'box';
};

const shortChannelLabel = (c: SetDesignAnimChannel) => `${PATH_LABELS[c.path]}${pathComponents(c.path) > 1 ? ` ${AXIS_LABELS[c.index]}` : ''}`;

const niceStep = (span: number, px: number, minPx: number) => {
  const raw = (span * minPx) / Math.max(1, px);
  const pow = 10 ** Math.floor(Math.log10(Math.max(1e-9, raw)));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
};

const writeAnim = (anim: SetDesignAnimation, label?: string) => {
  setDesignBus.update({ ...setDesignBus.getScene(), animation: anim }, label);
};

// ---------------------------------------------------------------------------

type Props = { open: boolean; onToggleOpen: () => void; height: number; onResize: (height: number) => void; onToast: (text: string) => void; scene: SetDesignState; selectedIds: string[] };

const AnimationEditor: React.FC<Props> = ({ open, onToggleOpen, height, onResize, onToast, scene, selectedIds }) => {
  const player = usePlayer();
  const anim = useMemo(() => getAnimation(scene, animationPlayer.projectFps()), [scene]);
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('sdx.anim.mode') as Mode) || 'dopesheet');
  const [onlySelected, setOnlySelected] = useState(true);
  const [normalize, setNormalize] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [view, setView] = useState<View>(() => ({ start: anim.frameStart - 4, end: anim.frameEnd + 4, vMin: -1, vMax: 1 }));
  const [menu, setMenu] = useState<{ x: number; y: number; title: string; items: PopupItem[] } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [size, setSize] = useState({ w: 600, h: 200 });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => { localStorage.setItem('sdx.anim.mode', mode); }, [mode]);
  useEffect(() => { animationPlayer.attach(); }, []);
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setSize({ w: Math.max(50, el.clientWidth), h: Math.max(40, el.clientHeight) }));
    observer.observe(el);
    setSize({ w: Math.max(50, el.clientWidth), h: Math.max(40, el.clientHeight) });
    return () => observer.disconnect();
  }, [open, mode]);

  // ----------------------------------------------------------------- rows

  const visibleTargets = useMemo(() => {
    const targets = [...new Set(anim.channels.map((c) => c.target))];
    const selected = selectedIds.filter((id) => targets.includes(id));
    return onlySelected && selectedIds.length ? selected : targets;
  }, [anim.channels, selectedIds, onlySelected]);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [{ kind: 'summary', id: 'summary' }];
    for (const target of visibleTargets) {
      const channels = anim.channels.filter((c) => c.target === target);
      const ref = findSceneObject(scene, target);
      out.push({ kind: 'object', id: `obj:${target}`, target, name: ref?.object.name || target, icon: iconOf(scene, target), channels });
      if (!collapsed.has(target)) for (const channel of channels) out.push({ kind: 'channel', id: channelId(channel), channel, label: shortChannelLabel(channel) });
    }
    return out;
  }, [anim.channels, visibleTargets, collapsed, scene]);

  const graphChannels = useMemo(() => rows.filter((r): r is Extract<Row, { kind: 'channel' }> => r.kind === 'channel').map((r) => r.channel).filter((c) => !hidden.has(channelId(c))), [rows, hidden]);

  // Normalised view: each curve mapped to −1…1 by its own range (Blender "Normalize").
  const norm = useMemo(() => {
    const map = new Map<string, { mid: number; half: number }>();
    for (const c of graphChannels) {
      let min = Infinity; let max = -Infinity;
      for (const k of c.keys) { min = Math.min(min, k.value, k.handleLeft.value, k.handleRight.value); max = Math.max(max, k.value, k.handleLeft.value, k.handleRight.value); }
      const half = Math.max(1e-6, (max - min) / 2);
      map.set(channelId(c), { mid: (max + min) / 2, half: max - min < 1e-9 ? 1 : half });
    }
    return map;
  }, [graphChannels]);
  const toDisplay = useCallback((id: string, value: number) => {
    if (!normalize) return value;
    const n = norm.get(id);
    return n ? (value - n.mid) / n.half : value;
  }, [normalize, norm]);
  const valueScale = useCallback((id: string) => (normalize ? norm.get(id)?.half ?? 1 : 1), [normalize, norm]);

  // ----------------------------------------------------------------- mapping

  const plotH = Math.max(20, size.h - RULER);
  const fx = useCallback((frame: number) => ((frame - view.start) / Math.max(1e-6, view.end - view.start)) * size.w, [view.start, view.end, size.w]);
  const xf = useCallback((x: number) => view.start + (x / size.w) * (view.end - view.start), [view.start, view.end, size.w]);
  const vy = useCallback((value: number) => RULER + ((view.vMax - value) / Math.max(1e-9, view.vMax - view.vMin)) * plotH, [view.vMax, view.vMin, plotH]);
  const yv = useCallback((y: number) => view.vMax - ((y - RULER) / plotH) * (view.vMax - view.vMin), [view.vMax, view.vMin, plotH]);

  const frameAll = useCallback((onlySel = false) => {
    let fMin = Infinity; let fMax = -Infinity; let vMin = Infinity; let vMax = -Infinity;
    for (const c of graphChannels) {
      const id = channelId(c);
      for (const k of c.keys) {
        if (onlySel && !selection.has(keyRefId({ channel: id, frame: k.frame }))) continue;
        fMin = Math.min(fMin, k.frame); fMax = Math.max(fMax, k.frame);
        for (const v of [k.value, k.handleLeft.value, k.handleRight.value]) { const d = toDisplay(id, v); vMin = Math.min(vMin, d); vMax = Math.max(vMax, d); }
      }
    }
    if (!Number.isFinite(fMin)) { fMin = anim.frameStart; fMax = anim.frameEnd; }
    if (fMax - fMin < 10) { fMin -= 5; fMax += 5; }
    if (!Number.isFinite(vMin)) { vMin = -1; vMax = 1; }
    if (vMax - vMin < 1e-3) { vMin -= 1; vMax += 1; }
    const fp = (fMax - fMin) * 0.06; const vp = (vMax - vMin) * 0.12;
    setView({ start: fMin - fp, end: fMax + fp, vMin: vMin - vp, vMax: vMax + vp });
  }, [graphChannels, selection, toDisplay, anim.frameStart, anim.frameEnd]);

  // Fit the curves once when the graph opens or normalisation toggles.
  const fitted = useRef('');
  useEffect(() => {
    const key = `${mode}|${normalize}|${graphChannels.length}`;
    if (mode === 'graph' && open && fitted.current !== key) { fitted.current = key; frameAll(); }
  }, [mode, open, normalize, graphChannels.length, frameAll]);

  // ----------------------------------------------------------------- selection helpers

  const selectedRefs = useCallback((): KeyRef[] => keysOf(anim).filter((ref) => selection.has(keyRefId(ref))), [anim, selection]);
  const refsForRow = useCallback((row: Row, frame?: number): KeyRef[] => {
    const channels = row.kind === 'channel' ? [row.channel] : row.kind === 'object' ? row.channels : rows.filter((r): r is Extract<Row, { kind: 'channel' }> => r.kind === 'channel').map((r) => r.channel).concat(rows.filter((r): r is Extract<Row, { kind: 'object' }> => r.kind === 'object' && collapsed.has(r.target)).flatMap((r) => r.channels));
    const out: KeyRef[] = [];
    for (const c of channels) for (const k of c.keys) if (frame === undefined || Math.abs(k.frame - frame) < 1e-6) out.push({ channel: channelId(c), frame: k.frame });
    return out;
  }, [rows, collapsed]);

  // Drop selected keys that no longer exist.
  useEffect(() => {
    const existing = new Set(keysOf(anim).map(keyRefId));
    setSelection((prev) => {
      const next = new Set([...prev].filter((id) => existing.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [anim]);

  // ----------------------------------------------------------------- editing actions

  const apply = useCallback((fn: (a: SetDesignAnimation, refs: KeyRef[]) => SetDesignAnimation, label: string, needSelection = true) => {
    const refs = selectedRefs();
    if (needSelection && !refs.length) { onToast('Keine Keyframes ausgewählt.'); return; }
    writeAnim(fn(anim, refs), label);
  }, [anim, selectedRefs, onToast]);

  const deleteSelected = () => apply((a, refs) => deleteKeys(a, refs).anim, 'Keyframes löschen');
  const copySelected = () => {
    const refs = selectedRefs();
    if (!refs.length) { onToast('Keine Keyframes ausgewählt.'); return; }
    clipboard = copyKeys(anim, refs);
    onToast(`${refs.length} Keyframes kopiert.`);
  };
  const pasteAtPlayhead = () => {
    if (!clipboard?.entries.length) { onToast('Zwischenablage ist leer (Strg+C auf Keyframes).'); return; }
    const sameTarget = new Set(clipboard.entries.map((e) => e.channel.split('|')[0]));
    const toTarget = sameTarget.size === 1 && selectedIds.length === 1 && !sameTarget.has(selectedIds[0]) ? selectedIds[0] : undefined;
    const out = pasteKeys(anim, clipboard, animationPlayer.getState().frame, toTarget);
    writeAnim(out.anim, 'Keyframes einfügen');
    setSelection(new Set(out.pasted.map(keyRefId)));
  };
  const setInterp = (interp: SetDesignAnimInterpolation) => apply((a, refs) => setInterpolation(a, refs, interp).anim, 'Interpolation');
  const setEasing = (id: string) => apply((a, refs) => applyEasing(a, refs, id).anim, 'Easing');
  const setHandles = (type: SetDesignAnimHandleType) => apply((a, refs) => setHandleType(a, refs, type).anim, 'Tangententyp');
  const insertKey = () => runCommand('anim.key_insert', {}, onToast);

  const interpolationItems = (): PopupItem[] => [
    { kind: 'section', label: 'Interpolation' },
    { label: 'Konstant', onSelect: () => setInterp('constant') },
    { label: 'Linear', onSelect: () => setInterp('linear') },
    { label: 'Bezier', onSelect: () => setInterp('bezier') },
    { kind: 'section', label: 'Easing' },
    ...EASING_PRESETS.filter((p) => p.bezier || p.id === 'auto').map((p) => ({ label: p.label, onSelect: () => setEasing(p.id) })),
  ];
  const handleItems = (): PopupItem[] => [
    { kind: 'section', label: 'Tangenten' },
    ...HANDLE_TYPES.map((t) => ({ label: HANDLE_LABELS[t], onSelect: () => setHandles(t) })),
  ];

  // ----------------------------------------------------------------- keyboard (when hovered)

  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandler.current = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    if (!animationEditorHover.current || menu) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    let handled = true;
    if (mod && key === 'c') copySelected();
    else if (mod && key === 'v') pasteAtPlayhead();
    else if (mod && key === 'z') runCommand(event.shiftKey ? 'edit.redo' : 'edit.undo', {}, onToast);
    else if (mod) handled = false;
    else if (key === ' ') animationPlayer.toggle();
    else if (key === 'Delete' || key === 'Backspace' || key === 'x') deleteSelected();
    else if (key === 'ArrowLeft') (event.shiftKey ? animationPlayer.jumpStart() : animationPlayer.step(-1));
    else if (key === 'ArrowRight') (event.shiftKey ? animationPlayer.jumpEnd() : animationPlayer.step(1));
    else if (key === 'ArrowUp') animationPlayer.jumpKey(1);
    else if (key === 'ArrowDown') animationPlayer.jumpKey(-1);
    else if (key === 'a' && event.altKey) setSelection(new Set());
    else if (key === 'a') setSelection(new Set(keysOf(anim, { targets: visibleTargets }).map(keyRefId)));
    else if (key === 'i') insertKey();
    else if (key === 'Home' || key === 'f') frameAll(false);
    else if (key === 'NumpadDecimal' || key === '.') frameAll(true);
    else if (key === 't') setMenu({ x: lastPointer.current.x, y: lastPointer.current.y, title: 'Interpolation', items: interpolationItems() });
    else if (key === 'v') setMenu({ x: lastPointer.current.x, y: lastPointer.current.y, title: 'Tangenten', items: handleItems() });
    else handled = false;
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  };
  useEffect(() => {
    const fn = (event: KeyboardEvent) => keyHandler.current(event);
    window.addEventListener('keydown', fn, true);
    return () => window.removeEventListener('keydown', fn, true);
  }, []);
  useEffect(() => () => { animationEditorHover.current = false; }, []);
  const lastPointer = useRef({ x: 0, y: 0 });

  // ----------------------------------------------------------------- hit testing

  type Hit = { kind: 'key'; ref: KeyRef; refs: KeyRef[] } | { kind: 'handle'; ref: KeyRef; side: 'left' | 'right' } | null;

  const hitTest = (x: number, y: number): Hit => {
    if (mode === 'graph') {
      let best: Hit = null; let bestD = 8;
      for (const c of graphChannels) {
        const id = channelId(c);
        for (const k of c.keys) {
          const ref = { channel: id, frame: k.frame };
          const sel = selection.has(keyRefId(ref));
          const d = Math.hypot(fx(k.frame) - x, vy(toDisplay(id, k.value)) - y);
          if (d < bestD) { bestD = d; best = { kind: 'key', ref, refs: [ref] }; }
          if (sel && k.interpolation === 'bezier' || sel) {
            for (const side of ['left', 'right'] as const) {
              const h = side === 'left' ? k.handleLeft : k.handleRight;
              const dh = Math.hypot(fx(h.frame) - x, vy(toDisplay(id, h.value)) - y);
              if (dh < bestD) { bestD = dh; best = { kind: 'handle', ref, side }; }
            }
          }
        }
      }
      return best;
    }
    const rowIndex = Math.floor((y - RULER + scrollTop) / ROW);
    const row = rows[rowIndex];
    if (!row || y < RULER) return null;
    const refs = refsForRow(row);
    let best: KeyRef | null = null; let bestD = 7;
    for (const ref of refs) { const d = Math.abs(fx(ref.frame) - x); if (d < bestD) { bestD = d; best = ref; } }
    return best ? { kind: 'key', ref: best, refs: refsForRow(row, best.frame) } : null;
  };

  // ----------------------------------------------------------------- pointer

  const local = (event: React.PointerEvent | React.WheelEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onPointerDown = (event: React.PointerEvent) => {
    const p = local(event);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    if (event.button === 1 || (event.button === 0 && event.altKey)) { setDrag({ kind: 'pan', x: p.x, y: p.y, view }); return; }
    if (event.button === 2) {
      setMenu({ x: event.clientX, y: event.clientY, title: 'Keyframes', items: [
        { label: 'Keyframe einfügen', shortcut: 'I', onSelect: insertKey },
        { label: 'Kopieren', shortcut: 'Strg+C', onSelect: copySelected },
        { label: 'Am Abspielkopf einfügen', shortcut: 'Strg+V', onSelect: pasteAtPlayhead },
        { label: 'Löschen', shortcut: 'X', onSelect: deleteSelected },
        { kind: 'separator' },
        ...interpolationItems(),
        ...(mode === 'graph' ? handleItems() : []),
      ] });
      return;
    }
    if (p.y < RULER) { setDrag({ kind: 'scrub' }); animationPlayer.seek(Math.round(xf(p.x))); return; }
    const hit = hitTest(p.x, p.y);
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    if (hit?.kind === 'handle') {
      setDrag({ kind: 'handle', ref: hit.ref, side: hit.side, anim, moved: false });
      return;
    }
    if (hit?.kind === 'key') {
      const ids = hit.refs.map(keyRefId);
      const allSelected = ids.every((id) => selection.has(id));
      let next = new Set(selection);
      if (additive) { if (allSelected) ids.forEach((id) => next.delete(id)); else ids.forEach((id) => next.add(id)); } else if (!allSelected) next = new Set(ids);
      setSelection(next);
      const refs = keysOf(anim).filter((ref) => next.has(keyRefId(ref)));
      if (refs.length) setDrag({ kind: 'keys', x: p.x, y: p.y, refs, anim, moved: false, lockAxis: false });
      return;
    }
    setDrag({ kind: 'box', x0: p.x, y0: p.y, x1: p.x, y1: p.y, additive });
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const p = local(event);
    lastPointer.current = { x: event.clientX, y: event.clientY };
    if (!drag) return;
    if (drag.kind === 'pan') {
      const df = ((p.x - drag.x) / size.w) * (drag.view.end - drag.view.start);
      const dv = mode === 'graph' ? ((p.y - drag.y) / plotH) * (drag.view.vMax - drag.view.vMin) : 0;
      setView({ start: drag.view.start - df, end: drag.view.end - df, vMin: drag.view.vMin + dv, vMax: drag.view.vMax + dv });
      if (mode === 'dopesheet' && scrollRef.current) scrollRef.current.scrollTop -= event.movementY;
    } else if (drag.kind === 'scrub') {
      animationPlayer.seek(Math.round(xf(p.x)));
    } else if (drag.kind === 'box') {
      setDrag({ ...drag, x1: p.x, y1: p.y });
    } else if (drag.kind === 'keys') {
      let df = Math.round(xf(p.x) - xf(drag.x));
      const dyPx = p.y - drag.y;
      let dvDisplay = mode === 'graph' ? -(dyPx / plotH) * (view.vMax - view.vMin) : 0;
      if (event.shiftKey) { if (Math.abs(p.x - drag.x) > Math.abs(dyPx)) dvDisplay = 0; else df = 0; }
      if (!drag.moved && Math.abs(p.x - drag.x) < 3 && Math.abs(dyPx) < 3) return;
      if (!drag.moved) setDesignBus.beginInteraction('Keyframes verschieben');
      // Value offsets per channel (normalised curves move by their own scale).
      let next = drag.anim;
      const byChannel = new Map<string, KeyRef[]>();
      for (const ref of drag.refs) byChannel.set(ref.channel, [...(byChannel.get(ref.channel) || []), ref]);
      for (const [id, refs] of byChannel) next = moveKeys(next, refs, df, dvDisplay * valueScale(id)).anim;
      writeAnim(next);
      setSelection(new Set(drag.refs.map((ref) => keyRefId({ channel: ref.channel, frame: ref.frame + df }))));
      if (!drag.moved) setDrag({ ...drag, moved: true });
    } else if (drag.kind === 'handle') {
      const key = drag.anim.channels.find((c) => channelId(c) === drag.ref.channel)?.keys.find((k) => k.frame === drag.ref.frame);
      if (!key) return;
      if (!drag.moved) setDesignBus.beginInteraction('Tangente');
      const n = normalize ? norm.get(drag.ref.channel) : null;
      const value = n ? yv(p.y) * n.half + n.mid : yv(p.y);
      writeAnim(setHandle(drag.anim, drag.ref, drag.side, { frame: xf(p.x), value }));
      if (!drag.moved) setDrag({ ...drag, moved: true });
    }
  };

  const onPointerUp = () => {
    if (!drag) return;
    if ((drag.kind === 'keys' || drag.kind === 'handle') && drag.moved) setDesignBus.endInteraction(true);
    if (drag.kind === 'box') {
      const [xa, xb] = [Math.min(drag.x0, drag.x1), Math.max(drag.x0, drag.x1)];
      const [ya, yb] = [Math.min(drag.y0, drag.y1), Math.max(drag.y0, drag.y1)];
      const next = drag.additive ? new Set(selection) : new Set<string>();
      if (xb - xa > 2 || yb - ya > 2) {
        if (mode === 'graph') {
          for (const c of graphChannels) {
            const id = channelId(c);
            for (const k of c.keys) {
              const x = fx(k.frame); const y = vy(toDisplay(id, k.value));
              if (x >= xa && x <= xb && y >= ya && y <= yb) next.add(keyRefId({ channel: id, frame: k.frame }));
            }
          }
        } else {
          rows.forEach((row, i) => {
            const top = RULER + i * ROW - scrollTop;
            if (top + ROW < ya || top > yb) return;
            for (const ref of refsForRow(row)) { const x = fx(ref.frame); if (x >= xa && x <= xb) next.add(keyRefId(ref)); }
          });
        }
      }
      setSelection(next);
    }
    setDrag(null);
  };

  const onWheel = (event: React.WheelEvent) => {
    const p = local(event);
    const factor = Math.exp(event.deltaY * 0.0015);
    if (event.shiftKey && !event.ctrlKey) {
      const df = ((event.deltaY + event.deltaX) / size.w) * (view.end - view.start);
      setView({ ...view, start: view.start + df, end: view.end + df });
      return;
    }
    const f = xf(p.x); const v = yv(p.y);
    const zoomX = !event.ctrlKey || mode === 'dopesheet';
    const zoomY = mode === 'graph' && !event.altKey;
    if (mode === 'dopesheet' && !event.ctrlKey && Math.abs(event.deltaX) < Math.abs(event.deltaY) && !event.altKey) {
      // Plain wheel in the dope sheet zooms time; trackpads scroll rows with two fingers sideways.
    }
    setView({
      start: zoomX ? f - (f - view.start) * factor : view.start,
      end: zoomX ? f + (view.end - f) * factor : view.end,
      vMin: zoomY ? v - (v - view.vMin) * factor : view.vMin,
      vMax: zoomY ? v + (view.vMax - v) * factor : view.vMax,
    });
  };

  // ----------------------------------------------------------------- drawing

  const frameStep = niceStep(view.end - view.start, size.w, 60);
  const frameTicks = useMemo(() => {
    const out: number[] = [];
    const first = Math.ceil(view.start / frameStep) * frameStep;
    for (let f = first; f <= view.end && out.length < 400; f += frameStep) out.push(Math.round(f * 1000) / 1000);
    return out;
  }, [view.start, view.end, frameStep]);
  const valueStep = niceStep(view.vMax - view.vMin, plotH, 36);
  const valueTicks = useMemo(() => {
    if (mode !== 'graph') return [];
    const out: number[] = [];
    const first = Math.ceil(view.vMin / valueStep) * valueStep;
    for (let v = first; v <= view.vMax && out.length < 200; v += valueStep) out.push(Number(v.toFixed(6)));
    return out;
  }, [mode, view.vMin, view.vMax, valueStep]);

  const curves = useMemo(() => {
    if (mode !== 'graph') return [];
    return graphChannels.map((c) => {
      const id = channelId(c);
      const pts: string[] = [];
      const step = Math.max(1, Math.round(size.w / 600));
      for (let x = 0; x <= size.w; x += step) {
        const v = evaluateChannel(c, xf(x));
        if (v !== null) pts.push(`${x},${vy(toDisplay(id, v)).toFixed(1)}`);
      }
      return { id, color: channelColor(c), d: pts.length ? `M${pts.join('L')}` : '', muted: !!c.mute, channel: c };
    });
  }, [mode, graphChannels, size.w, xf, vy, toDisplay]);

  const fps = anim.fps;
  const frame = player.frame;
  const seconds = (frame - anim.frameStart) / fps;
  const timecode = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}+${String(Math.round((seconds % 1) * fps)).padStart(2, '0')}`;
  const selCount = selection.size;
  const selectedKey = useMemo(() => {
    if (selection.size !== 1) return null;
    const [id] = [...selection];
    const ref = keysOf(anim).find((r) => keyRefId(r) === id);
    const channel = ref ? anim.channels.find((c) => channelId(c) === ref.channel) : null;
    const key = channel?.keys.find((k) => k.frame === ref!.frame);
    return key && channel ? { key, channel, ref: ref! } : null;
  }, [selection, anim]);

  const setRange = (patch: { frameStart?: number; frameEnd?: number; fps?: number; useProjectFps?: boolean }) => runCommand('anim.settings', patch, onToast);

  // ----------------------------------------------------------------- render

  const transport = (
    <div className="sdx-anim__transport" data-automation-id="setdesign-anim-transport">
      <button type="button" className="sdx-btn sdx-btn--icon" onClick={onToggleOpen} title={open ? 'Animationseditor einklappen' : 'Dope Sheet / Graph-Editor öffnen'} data-automation-id="setdesign-anim-toggle">
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <div className="sdx-seg" title="Editor">
          <button type="button" className={mode === 'dopesheet' ? 'is-on' : ''} onClick={() => setMode('dopesheet')} data-automation-id="setdesign-anim-mode-dopesheet">Dope Sheet</button>
          <button type="button" className={mode === 'graph' ? 'is-on' : ''} onClick={() => setMode('graph')} data-automation-id="setdesign-anim-mode-graph">Graph-Editor</button>
        </div>
      )}
      <span className="sdx-anim__sep" />
      <button type="button" className="sdx-btn sdx-btn--icon" title="Zum Anfang (Shift+←)" onClick={() => animationPlayer.jumpStart()}><SkipBack size={13} /></button>
      <button type="button" className="sdx-btn sdx-btn--icon" title="Vorheriger Keyframe (↓)" onClick={() => animationPlayer.jumpKey(-1)}><ChevronsLeft size={13} /></button>
      <button type="button" className="sdx-btn sdx-btn--icon" title="Frame zurück (←)" onClick={() => animationPlayer.step(-1)}><StepBack size={13} /></button>
      <button type="button" className={`sdx-btn sdx-btn--icon${player.playing ? ' sdx-btn--on' : ''}`} title={player.playing ? 'Pause (Leertaste)' : 'Abspielen (Leertaste)'} onClick={() => animationPlayer.toggle()} data-automation-id="setdesign-anim-play">
        {player.playing ? <Pause size={13} /> : <Play size={13} />}
      </button>
      <button type="button" className="sdx-btn sdx-btn--icon" title="Frame vor (→)" onClick={() => animationPlayer.step(1)}><StepForward size={13} /></button>
      <button type="button" className="sdx-btn sdx-btn--icon" title="Nächster Keyframe (↑)" onClick={() => animationPlayer.jumpKey(1)}><ChevronsRight size={13} /></button>
      <button type="button" className="sdx-btn sdx-btn--icon" title="Zum Ende (Shift+→)" onClick={() => animationPlayer.jumpEnd()}><SkipForward size={13} /></button>
      <button type="button" className={`sdx-btn sdx-btn--icon${player.loop ? ' sdx-btn--on' : ''}`} title="Schleife" onClick={() => animationPlayer.setLoop(!player.loop)} data-automation-id="setdesign-anim-loop"><Repeat size={13} /></button>
      <label className="sdx-anim__field" title="Aktueller Frame">
        <input className="sdx-input sdx-anim__num" type="number" value={frame} onChange={(e) => animationPlayer.seek(Number(e.target.value) || 0)} onKeyDown={(e) => e.stopPropagation()} data-automation-id="setdesign-anim-frame" />
      </label>
      <span className="sdx-anim__meta" title="Zeit ab Startframe">{timecode}</span>
      <span className="sdx-anim__sep" />
      <label className="sdx-anim__field">Start <input className="sdx-input sdx-anim__num" type="number" value={anim.frameStart} onChange={(e) => setRange({ frameStart: Number(e.target.value) })} onKeyDown={(e) => e.stopPropagation()} /></label>
      <label className="sdx-anim__field">Ende <input className="sdx-input sdx-anim__num" type="number" value={anim.frameEnd} onChange={(e) => setRange({ frameEnd: Number(e.target.value) })} onKeyDown={(e) => e.stopPropagation()} /></label>
      <label className="sdx-anim__field" title={anim.useProjectFps ? `Folgt dem Projekt (${animationPlayer.projectFps()} fps)` : 'Eigene Bildrate'}>
        <select className="sdx-input" value={anim.useProjectFps ? 'project' : String(anim.fps)} onChange={(e) => (e.target.value === 'project' ? setRange({ useProjectFps: true }) : setRange({ fps: Number(e.target.value) }))} data-automation-id="setdesign-anim-fps">
          <option value="project">Projekt ({animationPlayer.projectFps()} fps)</option>
          {[23.976, 24, 25, 29.97, 30, 48, 50, 60].map((f) => <option key={f} value={String(f)}>{f} fps</option>)}
          {!anim.useProjectFps && ![23.976, 24, 25, 29.97, 30, 48, 50, 60].includes(anim.fps) && <option value={String(anim.fps)}>{anim.fps} fps</option>}
        </select>
      </label>
      {player.playing && <span className="sdx-anim__meta">{player.measuredFps ? `${player.measuredFps} fps` : ''}</span>}
      <span style={{ flex: 1 }} />
      <button type="button" className="sdx-btn" title="Keyframe für die Auswahl einfügen (I)" onClick={insertKey} disabled={!selectedIds.length} data-automation-id="setdesign-anim-insert"><KeyRound size={12} /> Keyframe</button>
      <button
        type="button"
        className={`sdx-btn${player.autoKey !== 'off' ? ' sdx-anim__autokey--on' : ''}`}
        title={player.autoKey === 'off' ? 'Auto-Key aus' : player.autoKey === 'all' ? 'Auto-Key: jede Transformation wird gekeyt' : 'Auto-Key: Änderungen an animierten Eigenschaften werden gekeyt'}
        onClick={() => animationPlayer.setAutoKey(player.autoKey === 'off' ? 'available' : player.autoKey === 'available' ? 'all' : 'off')}
        data-automation-id="setdesign-anim-autokey"
      >
        <span className="sdx-anim__dot" /> Auto-Key{player.autoKey === 'all' ? ' (alle)' : ''}
      </button>
    </div>
  );

  if (!open) {
    return (
      <div className="sdx-anim sdx-anim--collapsed" ref={rootRef} data-anim-editor onPointerEnter={() => { animationEditorHover.current = true; }} onPointerLeave={() => { animationEditorHover.current = false; }}>
        {transport}
        <MiniTimeline anim={anim} frame={frame} />
      </div>
    );
  }

  const playheadX = fx(frame);
  const showList = rows.length > 1 || mode === 'dopesheet';
  const box = drag?.kind === 'box' ? drag : null;

  return (
    <div className="sdx-anim" ref={rootRef} style={{ height }} data-anim-editor data-automation-id="setdesign-anim-editor"
      onPointerEnter={() => { animationEditorHover.current = true; }}
      onPointerLeave={() => { animationEditorHover.current = false; }}
    >
      <div className="sdx-anim__resize" onPointerDown={(event) => {
        const startY = event.clientY; const startH = height;
        const move = (e: PointerEvent) => onResize(Math.min(600, Math.max(120, startH - (e.clientY - startY))));
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }} />
      {transport}
      <div className="sdx-anim__tools">
        <label className="sdx-check"><input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} /> Nur Auswahl</label>
        {mode === 'graph' && <label className="sdx-check"><input type="checkbox" checked={normalize} onChange={(e) => setNormalize(e.target.checked)} /> Normalisieren</label>}
        <span className="sdx-anim__sep" />
        <div className="sdx-seg" title="Interpolation der ausgewählten Keys (T)">
          {(['constant', 'linear', 'bezier'] as const).map((i) => (
            <button key={i} type="button" disabled={!selCount} className={selectedKey?.key.interpolation === i ? 'is-on' : ''} onClick={() => setInterp(i)} data-automation-id={`setdesign-anim-interp-${i}`}>{i === 'constant' ? 'Konstant' : i === 'linear' ? 'Linear' : 'Bezier'}</button>
          ))}
        </div>
        <select className="sdx-input" value="" disabled={!selCount} onChange={(e) => { if (e.target.value) setEasing(e.target.value); }} title="Easing-Preset auf die Segmente ab den ausgewählten Keys" data-automation-id="setdesign-anim-easing">
          <option value="">Easing …</option>
          {EASING_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        {mode === 'graph' && (
          <select className="sdx-input" value="" disabled={!selCount} onChange={(e) => { if (e.target.value) setHandles(e.target.value as SetDesignAnimHandleType); }} title="Tangententyp (V)" data-automation-id="setdesign-anim-handles">
            <option value="">Tangenten …</option>
            {HANDLE_TYPES.map((t) => <option key={t} value={t}>{HANDLE_LABELS[t]}</option>)}
          </select>
        )}
        <button type="button" className="sdx-btn sdx-btn--icon" title="Ausgewählte Keys löschen (X)" disabled={!selCount} onClick={deleteSelected}><Trash2 size={12} /></button>
        <button type="button" className="sdx-btn sdx-btn--icon" title="Alles zeigen (Home)" onClick={() => frameAll(false)}><Maximize2 size={12} /></button>
        <span style={{ flex: 1 }} />
        {selectedKey ? (
          <span className="sdx-anim__keyinfo">
            Frame <NumberInput value={selectedKey.key.frame} onCommit={(v) => runCommand('anim.key_edit', { edits: [{ channel: selectedKey.ref.channel, frame: selectedKey.ref.frame, newFrame: Math.round(v) }] }, onToast)} />
            Wert <NumberInput value={Number(selectedKey.key.value.toFixed(4))} onCommit={(v) => runCommand('anim.key_edit', { edits: [{ channel: selectedKey.ref.channel, frame: selectedKey.ref.frame, value: v }] }, onToast)} />
            <span className="sdx-anim__meta">{PATH_UNITS[selectedKey.channel.path] || ''}</span>
          </span>
        ) : <span className="sdx-anim__meta">{selCount ? `${selCount} Keys ausgewählt` : 'Klick: Key wählen · Ziehen: Rahmen · Alt/Mitte: Verschieben · Rad: Zoom · T: Interpolation'}</span>}
      </div>
      <div className="sdx-anim__body">
        {showList && (
          <div className="sdx-anim__list" style={{ width: LIST_W }}>
            <div className="sdx-anim__listhead" style={{ height: RULER }}>{anim.channels.length ? `${visibleTargets.length} Objekte` : 'Keine Animation'}</div>
            <div className="sdx-anim__listrows" onScroll={(e) => { setScrollTop(e.currentTarget.scrollTop); if (scrollRef.current && scrollRef.current !== e.currentTarget) scrollRef.current.scrollTop = e.currentTarget.scrollTop; }} ref={mode === 'dopesheet' ? scrollRef : undefined}>
              {rows.map((row) => (
                <div key={row.id} className={`sdx-anim__row sdx-anim__row--${row.kind}${row.kind === 'object' && selectedIds.includes(row.target) ? ' is-selected' : ''}`} style={{ height: ROW }}
                  onClick={() => {
                    if (row.kind === 'object') runCommand('select.set', { objects: [row.target] }, onToast);
                    const refs = refsForRow(row);
                    setSelection(new Set(refs.map(keyRefId)));
                  }}
                >
                  {row.kind === 'summary' && <span>Übersicht</span>}
                  {row.kind === 'object' && (
                    <>
                      <button type="button" className="sdx-anim__twisty" onClick={(e) => { e.stopPropagation(); setCollapsed((prev) => { const n = new Set(prev); if (n.has(row.target)) n.delete(row.target); else n.add(row.target); return n; }); }}>
                        {collapsed.has(row.target) ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                      </button>
                      <ObjectIcon type={row.icon} size={12} />
                      <span className="sdx-anim__rowname">{row.name}</span>
                    </>
                  )}
                  {row.kind === 'channel' && (
                    <>
                      <span className="sdx-anim__swatch" style={{ background: channelColor(row.channel) }} />
                      <span className="sdx-anim__rowname">{row.label}</span>
                      {row.channel.mute && <VolumeX size={11} className="sdx-anim__muted" />}
                      {mode === 'graph' && (
                        <button type="button" className="sdx-anim__eye" title="Kurve ein-/ausblenden" onClick={(e) => { e.stopPropagation(); setHidden((prev) => { const n = new Set(prev); if (n.has(row.id)) n.delete(row.id); else n.add(row.id); return n; }); }}>
                          {hidden.has(row.id) ? <EyeOff size={11} /> : <Eye size={11} />}
                        </button>
                      )}
                      <button type="button" className="sdx-anim__eye" title={row.channel.mute ? 'Stummschaltung aufheben' : 'Kanal stummschalten'} onClick={(e) => { e.stopPropagation(); runCommand('anim.settings', row.channel.mute ? { unmute: [row.id] } : { mute: [row.id] }, onToast); }}>
                        <VolumeX size={11} />
                      </button>
                    </>
                  )}
                </div>
              ))}
              {!anim.channels.length && (
                <div className="sdx-anim__empty">Objekt wählen und <b>I</b> drücken (Keyframe), Abspielkopf versetzen, Objekt bewegen: Auto-Key setzt den nächsten Key.<br />Oder im Kamera-Tab eine Kamerafahrt als Keyframes anlegen.</div>
              )}
            </div>
          </div>
        )}
        <div className="sdx-anim__canvas" ref={canvasRef}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onWheel={onWheel} onContextMenu={(e) => e.preventDefault()}
          data-automation-id={`setdesign-anim-${mode}`}
        >
          <svg width={size.w} height={size.h} className="sdx-anim__svg">
            {/* frame range */}
            <rect x={Math.min(size.w, Math.max(0, fx(anim.frameStart)))} y={RULER} width={Math.max(0, Math.min(size.w, fx(anim.frameEnd)) - Math.max(0, fx(anim.frameStart)))} height={size.h - RULER} className="sdx-anim__range" />
            {frameTicks.map((f) => <line key={`g${f}`} x1={fx(f)} x2={fx(f)} y1={RULER} y2={size.h} className="sdx-anim__grid" />)}
            {mode === 'graph' && valueTicks.map((v) => (
              <g key={`v${v}`}>
                <line x1={0} x2={size.w} y1={vy(v)} y2={vy(v)} className={v === 0 ? 'sdx-anim__grid sdx-anim__grid--zero' : 'sdx-anim__grid'} />
                <text x={4} y={vy(v) - 3} className="sdx-anim__label">{normalize ? v.toFixed(2) : Number(v.toFixed(4))}</text>
              </g>
            ))}

            {mode === 'dopesheet' && rows.map((row, i) => {
              const top = RULER + i * ROW - scrollTop;
              if (top + ROW < RULER || top > size.h) return null;
              const refs = refsForRow(row);
              const frames = [...new Set(refs.map((r) => r.frame))];
              return (
                <g key={row.id}>
                  <rect x={0} y={top} width={size.w} height={ROW} className={`sdx-anim__band sdx-anim__band--${row.kind}`} />
                  {frames.map((f) => {
                    const atFrame = refs.filter((r) => r.frame === f);
                    const selected = atFrame.every((r) => selection.has(keyRefId(r)));
                    const x = fx(f); const cy = top + ROW / 2; const r = row.kind === 'channel' ? 4.5 : 5.5;
                    if (x < -10 || x > size.w + 10) return null;
                    return <path key={f} d={`M${x},${cy - r}L${x + r},${cy}L${x},${cy + r}L${x - r},${cy}Z`} className={`sdx-anim__diamond${selected ? ' is-selected' : ''}${row.kind !== 'channel' ? ' is-summary' : ''}`} />;
                  })}
                </g>
              );
            })}

            {mode === 'graph' && curves.map((curve) => (
              <path key={curve.id} d={curve.d} stroke={curve.color} className={`sdx-anim__curve${curve.muted ? ' is-muted' : ''}`} />
            ))}
            {mode === 'graph' && graphChannels.map((c) => {
              const id = channelId(c);
              return c.keys.map((k, i) => {
                const ref = { channel: id, frame: k.frame };
                const sel = selection.has(keyRefId(ref));
                const x = fx(k.frame); const y = vy(toDisplay(id, k.value));
                if (x < -40 || x > size.w + 40) return null;
                const next = c.keys[i + 1];
                const prev = c.keys[i - 1];
                // Draw the handles as the bezier evaluation uses them (shortened if needed).
                const right = next && k.interpolation === 'bezier' ? segmentControlPoints(k, next).p1 : k.handleRight;
                const left = prev && prev.interpolation === 'bezier' ? segmentControlPoints(prev, k).p2 : k.handleLeft;
                return (
                  <g key={`${id}@${k.frame}`}>
                    {sel && (
                      <>
                        {(prev ? prev.interpolation === 'bezier' : true) && <line x1={x} y1={y} x2={fx(left.frame)} y2={vy(toDisplay(id, left.value))} className="sdx-anim__handleline" />}
                        {(k.interpolation === 'bezier') && <line x1={x} y1={y} x2={fx(right.frame)} y2={vy(toDisplay(id, right.value))} className="sdx-anim__handleline" />}
                        {(prev ? prev.interpolation === 'bezier' : true) && <circle cx={fx(left.frame)} cy={vy(toDisplay(id, left.value))} r={3.2} className={`sdx-anim__handle sdx-anim__handle--${k.handleLeftType}`} />}
                        {(k.interpolation === 'bezier') && <circle cx={fx(right.frame)} cy={vy(toDisplay(id, right.value))} r={3.2} className={`sdx-anim__handle sdx-anim__handle--${k.handleRightType}`} />}
                      </>
                    )}
                    <rect x={x - 3.5} y={y - 3.5} width={7} height={7} className={`sdx-anim__key${sel ? ' is-selected' : ''}`} transform={`rotate(45 ${x} ${y})`} />
                  </g>
                );
              });
            })}

            {/* ruler */}
            <rect x={0} y={0} width={size.w} height={RULER} className="sdx-anim__ruler" />
            {frameTicks.map((f) => (
              <g key={`t${f}`}>
                <line x1={fx(f)} x2={fx(f)} y1={RULER - 6} y2={RULER} className="sdx-anim__tick" />
                <text x={fx(f) + 3} y={13} className="sdx-anim__label">{Number(f.toFixed(2))}</text>
              </g>
            ))}
            {box && <rect x={Math.min(box.x0, box.x1)} y={Math.min(box.y0, box.y1)} width={Math.abs(box.x1 - box.x0)} height={Math.abs(box.y1 - box.y0)} className="sdx-anim__box" />}
            {playheadX >= -2 && playheadX <= size.w + 2 && (
              <g className="sdx-anim__playhead">
                <line x1={playheadX} x2={playheadX} y1={0} y2={size.h} />
                <rect x={playheadX - 16} y={2} width={32} height={16} rx={3} />
                <text x={playheadX} y={14} textAnchor="middle">{frame}</text>
              </g>
            )}
          </svg>
        </div>
      </div>
      {menu && <Popup x={menu.x} y={menu.y} title={menu.title} items={menu.items} onClose={() => setMenu(null)} automationId="setdesign-anim-menu" />}
    </div>
  );
};

const HANDLE_LABELS: Record<SetDesignAnimHandleType, string> = {
  auto_clamped: 'Automatisch begrenzt',
  auto: 'Automatisch',
  vector: 'Vektor (gerade)',
  aligned: 'Ausgerichtet',
  free: 'Frei',
};

/** Number input that commits on Enter/blur (keys stay in the field). */
const NumberInput: React.FC<{ value: number; onCommit: (value: number) => void }> = ({ value, onCommit }) => {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const commit = () => { const n = Number(text.replace(',', '.')); if (Number.isFinite(n) && n !== value) onCommit(n); else setText(String(value)); };
  return <input className="sdx-input sdx-anim__num" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); }} />;
};

/** Collapsed state: a thin strip with the range, key ticks and the playhead (click to seek). */
const MiniTimeline: React.FC<{ anim: SetDesignAnimation; frame: number }> = ({ anim, frame }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const span = Math.max(1, anim.frameEnd - anim.frameStart);
  const frames = useMemo(() => [...new Set(anim.channels.flatMap((c) => c.keys.map((k) => k.frame)))], [anim.channels]);
  const seekAt = (clientX: number) => {
    const rect = ref.current!.getBoundingClientRect();
    animationPlayer.seek(Math.round(anim.frameStart + ((clientX - rect.left) / rect.width) * span));
  };
  return (
    <div className="sdx-anim__mini" ref={ref}
      onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); seekAt(e.clientX); }}
      onPointerMove={(e) => { if (e.buttons & 1) seekAt(e.clientX); }}
      data-automation-id="setdesign-anim-mini"
    >
      {frames.map((f) => <span key={f} className="sdx-anim__minikey" style={{ left: `${((f - anim.frameStart) / span) * 100}%` }} />)}
      <span className="sdx-anim__minihead" style={{ left: `${((Math.min(anim.frameEnd, Math.max(anim.frameStart, frame)) - anim.frameStart) / span) * 100}%` }} />
    </div>
  );
};

export default AnimationEditor;
