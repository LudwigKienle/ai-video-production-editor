import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { EffectType, TimelineClip, MediaItem, TimelineTrack, WaveformCache } from '../types';
import { VideoIcon, AudioIcon, ScissorsIcon, MagnetIcon, LockIcon, UnlockIcon, MuteIcon, WandSparklesIcon, ZoomInIcon, ZoomOutIcon, FitViewIcon, SoloIcon, LayersIcon, TrashIcon, SkipBackIcon, SkipForwardIcon } from './icons';
import { formatTimecode, formatRulerLabel, pickRulerStep } from '../utils/timecode';
import RenderBar from '../playback/RenderBar';
import Waveform from './Waveform';
import { getClipEffectLayers } from '../utils/effects';
import type { LibraryAsset } from '../hooks/useLibraryAssets';
import { Eye, EyeOff, Link2, Link2Off, Bookmark } from 'lucide-react';
import { markerColorHex, markerLabel, type SequenceMarker } from '../workspaces/edit-pro/markers';
import {
  adjacentEditPoint,
  canCreateTrackInDirection,
  clampTrackHeight,
  clipsFrom,
  clipsInMarquee,
  editPoints as computeEditPoints,
  linkedPartners,
  moveClipGroup,
  neighbourTrackId,
  newTrackDropDirection,
  placeClipGroup,
  rippleDeleteClips,
  stepAllTrackHeights,
  trackHeightOf,
  trackIndexAtY,
  trackRowLayout,
  TRACK_HEIGHT_MIN,
} from '../workspaces/edit-pro/editOps';
import { resolveEditShortcut } from '../workspaces/edit-pro/editShortcuts';
import { clipIdsForEnableToggle, toggleClipsEnabled } from '../workspaces/edit-pro/clipEnable';
import TimecodeField from '../workspaces/edit-pro/TimecodeField';
import { registerLiveCommands } from '../mcp/liveCommands';
import { EDIT_LIVE } from '../mcp/modules/timelineTools';
import { clipSourceShift, clipTimelineSpan, clipTimelineTimeAtLocal, hasSpeedRamp, sampleClipSpeedCurve } from '../playback/speedRamp';
import './speedRamp.css';
import MediaImage from '../media/exr/MediaImage';
import { beginTimelineGesture } from '../hooks/timelineGesture';

/** Editing tools of the pro layout's tool strip (see workspaces/edit-pro). */
export type TimelineTool = 'selection' | 'trackForward' | 'ripple' | 'razor' | 'slip' | 'pen' | 'hand' | 'type';
const FX_DRAG_TYPE = 'application/x-fx-id';

interface TimelineProps {
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  mediaItems: MediaItem[];
  selectedClipId: string | null;
  activeTrackId: string | null;
  playheadPosition: number;
  isSnappingEnabled: boolean;
  trimMode: 'normal' | 'ripple' | 'roll' | 'slip' | 'slide';
  onTrimModeChange?: (mode: 'normal' | 'ripple' | 'roll' | 'slip' | 'slide') => void;
  waveformCache: WaveformCache;
  /** Program in/out marks, drawn on the ruler. */
  rangeIn?: number | null;
  rangeOut?: number | null;
  /** Deletes the selected clip (optionally closing the gap). */
  onDeleteClip?: () => void;
  onRippleDeleteClip?: () => void;
  onSelectClip: (clipId: string | null) => void;
  onSetActiveTrack: (trackId: string) => void;
  onUpdateClip: (updatedClip: TimelineClip) => void;
  onBatchUpdateClips?: (updatedClips: TimelineClip[]) => void;
  onPlayheadUpdate: (newPosition: number) => void;
  onSnappingToggle: () => void;
  onSplitClip: (clipId: string, splitAt: number) => void;
  /** Adds a track; may return the new track's id (used to move a clip onto it). */
  onAddTrack: (type: 'video' | 'audio') => void | string;
  onUpdateTrack: (trackId: string, updates: Partial<Omit<TimelineTrack, 'id' | 'type'>>) => void;
  onDropMedia?: (mediaId: string, trackId: string, time: number) => void;
  onDropLibraryAsset?: (asset: LibraryAsset, trackId: string, time: number) => void | Promise<void>;
  onDropEffect?: (clipId: string, effect: EffectType) => void;
  onDropEffectStack?: (clipId: string, stackId: string) => void;
  onSmartFill?: () => void;
  onMatchGap?: (gap: {
    trackId: string;
    start: number;
    end: number;
    duration: number;
    previousClipId?: string | null;
    nextClipId?: string | null;
    suggestedCoverage: 'insert' | 'alt-angle' | 'b-roll';
  }) => void | Promise<void>;
  /** 'pro': NLE-style header (timecode top-left, no trim strip) and video tracks stacked above audio. */
  variant?: 'classic' | 'pro';
  /** Active editing tool (pro layout). Defaults to plain selection behaviour. */
  tool?: TimelineTool;
  /** Video tracks hidden in the program monitor (eye toggle). */
  hiddenTrackIds?: string[];
  onToggleTrackVisibility?: (trackId: string) => void;
  /** Drop of a GPU effect (Buckswood Post Plugins FX definition id) onto a clip. */
  onDropFx?: (clipId: string, fxId: string) => void;
  /** Sequence markers drawn on the ruler (pro layout). */
  markers?: SequenceMarker[];
  selectedMarkerId?: string | null;
  onSelectMarker?: (markerId: string | null) => void;
  onMoveMarker?: (markerId: string, time: number) => void;
  onAddMarker?: () => void;
  /** Linked selection: moving a clip also moves its A/V partner (same media, same span). */
  linkedSelection?: boolean;
  onToggleLinkedSelection?: () => void;
}

const DEFAULT_PIXELS_PER_SECOND = 25;
const MIN_PIXELS_PER_SECOND = 3;
const MAX_PIXELS_PER_SECOND = 400;
const ZOOM_STORAGE_KEY = 'timeline_pixels_per_second_v1';
const MIN_CLIP_DURATION = 0.5;
const DEFAULT_TRACK_HEIGHT = 64;
const TRACK_HEIGHTS = [44, 64, 96] as const;
const TRACK_HEIGHT_STORAGE_KEY = 'timeline_track_height_v1';
const TRACK_HEIGHTS_STORAGE_KEY = 'timeline_track_heights_v1';
const ROW_GAP = 6;
const RULER_HEIGHT = 30;
const TRACK_HEADER_WIDTH = 156;
const SNAP_THRESHOLD = 8;
const EPSILON = 1e-4;
const KEYFRAME_MARKER_COLORS: Record<string, string> = {
  scale: '#60a5fa',
  opacity: '#fbbf24',
  x: '#a78bfa',
  y: '#22d3ee',
  volume: '#34d399',
  effectIntensity: '#fb7185',
};

const classifyCoverageNeed = (duration: number): 'insert' | 'alt-angle' | 'b-roll' => (
  duration >= 3.5 ? 'b-roll' : duration >= 1.75 ? 'alt-angle' : 'insert'
);

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Survives page switches so a clip copied on Edit can be pasted on Trim. */
let timelineClipboard: TimelineClip | null = null;
/** Several copied clips (relative times and tracks kept); replaces the single clipboard. */
let timelineGroupClipboard: TimelineClip[] | null = null;

const Timeline: React.FC<TimelineProps> = (props) => {
  const {
    tracks,
    clips,
    mediaItems,
    selectedClipId,
    activeTrackId,
    playheadPosition,
    isSnappingEnabled,
    trimMode,
    onTrimModeChange,
    waveformCache,
    onSelectClip,
    onSetActiveTrack,
    onUpdateClip,
    onBatchUpdateClips,
    onPlayheadUpdate,
    onSnappingToggle,
    onSplitClip,
    onAddTrack,
    onUpdateTrack,
    onDropMedia,
    onDropLibraryAsset,
    onDropEffect,
    onDropEffectStack,
    onSmartFill,
    onMatchGap,
    rangeIn = null,
    rangeOut = null,
    onDeleteClip,
    onRippleDeleteClip,
    variant = 'classic',
    tool = 'selection',
    hiddenTrackIds,
    onToggleTrackVisibility,
    onDropFx,
    markers,
    selectedMarkerId = null,
    onSelectMarker,
    onMoveMarker,
    onAddMarker,
    linkedSelection = false,
    onToggleLinkedSelection,
  } = props;
  const isPro = variant === 'pro';

  /** Display order: pro stacks V(n)..V1 above A1..A(n); classic keeps the array order. */
  const displayTracks = useMemo(() => {
    if (!isPro) return tracks;
    const video = tracks.filter((track) => track.type === 'video').reverse();
    const audio = tracks.filter((track) => track.type === 'audio');
    return [...video, ...audio];
  }, [isPro, tracks]);
  const trackLabels = useMemo(() => {
    const labels: Record<string, { label: string; number: number }> = {};
    let v = 0;
    let a = 0;
    tracks.forEach((track) => {
      const number = track.type === 'video' ? ++v : ++a;
      labels[track.id] = { label: `${track.type === 'video' ? 'V' : 'A'}${number}`, number };
    });
    return labels;
  }, [tracks]);

  const timelineContainerRef = useRef<HTMLDivElement>(null);
  const tracksAreaRef = useRef<HTMLDivElement>(null);
  const [pxPerSec, setPxPerSec] = useState<number>(() => {
    if (typeof window === 'undefined') return DEFAULT_PIXELS_PER_SECOND;
    try {
      const raw = window.localStorage.getItem(ZOOM_STORAGE_KEY);
      const parsed = raw ? Number(raw) : NaN;
      return Number.isFinite(parsed) ? clamp(parsed, MIN_PIXELS_PER_SECOND, MAX_PIXELS_PER_SECOND) : DEFAULT_PIXELS_PER_SECOND;
    } catch {
      return DEFAULT_PIXELS_PER_SECOND;
    }
  });
  const [hoveredClipId, setHoveredClipId] = useState<string | null>(null);
  const [trackHeight, setTrackHeight] = useState<number>(() => {
    if (typeof window === 'undefined') return DEFAULT_TRACK_HEIGHT;
    try {
      const raw = Number(window.localStorage.getItem(TRACK_HEIGHT_STORAGE_KEY));
      return TRACK_HEIGHTS.includes(raw as (typeof TRACK_HEIGHTS)[number]) ? raw : DEFAULT_TRACK_HEIGHT;
    } catch { return DEFAULT_TRACK_HEIGHT; }
  });
  /** Per-track heights (pro: drag the header's bottom edge, Shift+= / Shift+-). Missing ids use `trackHeight`. */
  const [trackHeights, setTrackHeights] = useState<Record<string, number>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const parsed = JSON.parse(window.localStorage.getItem(TRACK_HEIGHTS_STORAGE_KEY) || '{}');
      if (!parsed || typeof parsed !== 'object') return {};
      return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'number' && Number.isFinite(value)).map(([key, value]) => [key, clampTrackHeight(value as number)]));
    } catch { return {}; }
  });
  useEffect(() => {
    try { window.localStorage.setItem(TRACK_HEIGHTS_STORAGE_KEY, JSON.stringify(trackHeights)); } catch { /* ignore */ }
  }, [trackHeights]);
  const heightOf = (trackId: string) => trackHeightOf(trackHeights, trackId, trackHeight);
  const rowLayout = useMemo(
    () => trackRowLayout(displayTracks.map((track) => track.id), trackHeights, trackHeight, ROW_GAP),
    [displayTracks, trackHeights, trackHeight],
  );
  const [clipMenu, setClipMenu] = useState<{ x: number; y: number; clipId: string } | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(() => (typeof window === 'undefined' ? 1200 : window.innerWidth));
  const getMediaForItem = (mediaId: string) => mediaItems.find((media) => media.id === mediaId);
  const getMediaDuration = (mediaId: string, fallback = 5) => Math.max(MIN_CLIP_DURATION, getMediaForItem(mediaId)?.duration || fallback);

  const [trimmingState, setTrimmingState] = useState<{
    clipId: string;
    handle: 'start' | 'end';
    initialX: number;
    initialClip: TimelineClip;
    initialClips: TimelineClip[];
    mode: 'normal' | 'ripple' | 'roll' | 'slip' | 'slide';
  } | null>(null);

  const [draggingState, setDraggingState] = useState<{
    clipId: string;
    initialX: number;
    initialY: number;
    initialClip: TimelineClip;
    initialClips: TimelineClip[];
    /** Multi-selection drag: all these clips move together. */
    groupIds?: string[];
    /** Click (no drag) on a clip of the group: select only this clip on release. */
    collapseTo?: string;
  } | null>(null);
  const dragMovedRef = useRef(false);

  const [isDraggingPlayhead, setIsDraggingPlayhead] = useState(false);
  const [snapLinePosition, setSnapLinePosition] = useState<number | null>(null);

  /** Markers and program In/Out are snap targets too (besides 0, playhead and clip edges). */
  const extraSnapPoints = (): number[] => [
    ...(markers ?? []).map((marker) => marker.time),
    ...(rangeIn !== null ? [rangeIn] : []),
    ...(rangeOut !== null ? [rangeOut] : []),
  ];

  const applyClipSet = (nextClips: TimelineClip[]) => {
    if (onBatchUpdateClips) {
      onBatchUpdateClips(nextClips);
      return;
    }
    nextClips.forEach((clip) => onUpdateClip(clip));
  };

  const normalizeClip = (clip: TimelineClip): TimelineClip => {
    const mediaDuration = getMediaDuration(clip.mediaId, clip.duration || 5);
    const speed = Math.max(0.05, clip.speed || 1);
    const sourceIn = clamp(clip.sourceIn ?? 0, 0, mediaDuration);
    const rawSourceOut = clip.sourceOut ?? (sourceIn + Math.max(MIN_CLIP_DURATION * speed, clip.duration || (clip.end - clip.start) * speed));
    const sourceOut = clamp(rawSourceOut, sourceIn + MIN_CLIP_DURATION * speed, mediaDuration);
    const start = Math.max(0, clip.start);
    const end = Math.max(start + MIN_CLIP_DURATION, clip.end);

    return {
      ...clip,
      speed,
      start,
      end,
      sourceIn,
      sourceOut,
      duration: Math.max(MIN_CLIP_DURATION * speed, sourceOut - sourceIn),
      // Ramped clips: `speed` mirrors the average so constant-speed code stays close.
      ...(hasSpeedRamp(clip) && end - start > 0 ? { speed: Math.max(0.05, (sourceOut - sourceIn) / (end - start)) } : {}),
    };
  };

  const getTrackClips = (allClips: TimelineClip[], trackId: string) =>
    allClips
      .filter((clip) => clip.trackId === trackId)
      .sort((a, b) => (a.start === b.start ? a.id.localeCompare(b.id) : a.start - b.start));

  const resolveTrackCollisions = (allClips: TimelineClip[], trackId: string) => {
    const next = allClips.map((clip) => ({ ...clip }));
    const sortedIds = getTrackClips(next, trackId).map((clip) => clip.id);
    let cursor = 0;
    sortedIds.forEach((clipId) => {
      const index = next.findIndex((clip) => clip.id === clipId);
      if (index < 0) return;
      const clip = next[index];
      const length = Math.max(MIN_CLIP_DURATION, clip.end - clip.start);
      if (clip.start < cursor) {
        clip.start = cursor;
        clip.end = cursor + length;
      }
      if (clip.start < 0) {
        clip.end -= clip.start;
        clip.start = 0;
      }
      cursor = Math.max(cursor, clip.end);
      next[index] = normalizeClip(clip);
    });
    return next;
  };

  const getAdjacentClips = (allClips: TimelineClip[], clip: TimelineClip) => {
    const trackClips = getTrackClips(allClips, clip.trackId);
    const index = trackClips.findIndex((entry) => entry.id === clip.id);
    return {
      previous: index > 0 ? trackClips[index - 1] : null,
      next: index >= 0 && index < trackClips.length - 1 ? trackClips[index + 1] : null,
    };
  };

  /**
   * Moves a clip one track up (-1) or down (+1) in the displayed order, keeping
   * its time. Without a free neighbour it creates a new track where appending
   * shows one (pro: above the top video track / below the last audio track).
   */
  const moveClipToNeighbourTrack = (clipId: string, direction: -1 | 1, mode: 'auto' | 'new' = 'auto'): boolean => {
    const clip = clips.find((entry) => entry.id === clipId);
    const from = clip ? tracks.find((entry) => entry.id === clip.trackId) : undefined;
    if (!clip || !from || from.isLocked) return false;
    let target = mode === 'new' ? null : neighbourTrackId(displayTracks, from.id, direction);
    if (!target && canCreateTrackInDirection(isPro, from.type, direction)) {
      const created = onAddTrack(from.type);
      if (typeof created === 'string') target = created;
    }
    if (!target) return false;
    const moved = clips.map((entry) => (entry.id === clipId ? { ...entry, trackId: target as string } : entry));
    applyClipSet(resolveTrackCollisions(moved, target));
    onSetActiveTrack(target);
    return true;
  };
  const moveClipRef = useRef(moveClipToNeighbourTrack);
  moveClipRef.current = moveClipToNeighbourTrack;
  /** While dragging a clip past the top/bottom row: the new track the drop creates (-1 above, +1 below). */
  const [newTrackHint, setNewTrackHint] = useState<-1 | 1 | 0>(0);
  const newTrackHintRef = useRef<-1 | 1 | 0>(0);

  /* ─── Multi-selection: Shift/⌘-click, marquee, ⌘A; the app keeps the primary clip ─── */
  const [multiIds, setMultiIds] = useState<string[]>([]);
  /** Selected clips: the multi-selection while it contains the app's selected clip, else just that clip. */
  const selectedIds = useMemo(() => {
    const present = new Set(clips.map((clip) => clip.id));
    const ids = new Set(selectedClipId && multiIds.includes(selectedClipId) ? multiIds.filter((id) => present.has(id)) : []);
    if (selectedClipId && present.has(selectedClipId)) ids.add(selectedClipId);
    return ids;
  }, [multiIds, selectedClipId, clips]);
  const lockedTrackIds = useMemo(() => new Set(tracks.filter((track) => track.isLocked).map((track) => track.id)), [tracks]);
  /** Selected clips that may be edited (not on locked tracks). */
  const editableSelection = () => clips.filter((clip) => selectedIds.has(clip.id) && !lockedTrackIds.has(clip.trackId));
  const selectClips = (ids: string[], primary?: string | null) => {
    const unique = [...new Set(ids)];
    const main = primary && unique.includes(primary) ? primary : unique[unique.length - 1] ?? null;
    setMultiIds(unique);
    onSelectClip(main);
    const owner = main ? clips.find((clip) => clip.id === main)?.trackId : undefined;
    if (owner) onSetActiveTrack(owner);
  };
  const [marquee, setMarquee] = useState<{ t0: number; t1: number; y0: number; y1: number } | null>(null);
  const suppressClickRef = useRef(false);

  /** Moves the selection one track up/down (a group keeps its shape; one track creates a new one at the edge). */
  const moveSelectionToNeighbourTrack = (direction: -1 | 1): boolean => {
    const group = editableSelection();
    if (group.length <= 1) return group[0] ? moveClipToNeighbourTrack(group[0].id, direction) : false;
    const ids = group.map((clip) => clip.id);
    let moved = moveClipGroup(clips, ids, 0, direction, displayTracks);
    let targets = new Set(moved.clips.filter((clip) => ids.includes(clip.id)).map((clip) => clip.trackId));
    if (!moved.rowDelta) {
      // All on one track at the edge: put them on a new track.
      const sameTrack = new Set(group.map((clip) => clip.trackId));
      const from = tracks.find((track) => track.id === group[0].trackId);
      if (sameTrack.size !== 1 || !from || !canCreateTrackInDirection(isPro, from.type, direction) || neighbourTrackId(displayTracks, from.id, direction)) return false;
      const created = onAddTrack(from.type);
      if (typeof created !== 'string') return false;
      moved = { ...moved, clips: clips.map((clip) => (ids.includes(clip.id) ? { ...clip, trackId: created } : clip)) };
      targets = new Set([created]);
    }
    let resolved = moved.clips;
    targets.forEach((trackId) => { resolved = resolveTrackCollisions(resolved, trackId); });
    applyClipSet(resolved);
    return true;
  };

  const deleteSelection = (ripple: boolean) => {
    const ids = editableSelection().map((clip) => clip.id);
    if (!ids.length) return;
    applyClipSet(ripple ? rippleDeleteClips(clips, ids) : clips.filter((clip) => !ids.includes(clip.id)));
    selectClips([], null);
  };

  const copySelection = () => {
    const group = clips.filter((clip) => selectedIds.has(clip.id)).map((clip) => ({ ...clip }));
    if (group.length > 1) { timelineGroupClipboard = group; timelineClipboard = null; }
    else if (group[0]) { timelineClipboard = group[0]; timelineGroupClipboard = null; }
  };

  /** Copies of a clip group on their own tracks, the earliest starting at `at`. */
  const placeGroupCopies = (group: TimelineClip[], at: number) => {
    const usable = group.filter((clip) => {
      const owner = tracks.find((track) => track.id === clip.trackId);
      return owner && !owner.isLocked;
    });
    if (!usable.length) return;
    const copies = placeClipGroup(usable.map(cloneClip), at, (clip) => clip.id);
    let next = [...clips, ...copies];
    new Set(copies.map((clip) => clip.trackId)).forEach((trackId) => { next = resolveTrackCollisions(next, trackId); });
    applyClipSet(next);
    selectClips(copies.map((clip) => clip.id), copies[0].id);
  };

  const duplicateSelection = () => {
    const group = editableSelection();
    if (group.length <= 1) { if (group[0]) duplicateClip(group[0]); return; }
    placeGroupCopies(group, Math.max(...group.map((clip) => clip.end)));
  };

  const toggleSelectionEnabled = () => {
    const ids = editableSelection().map((clip) => clip.id);
    if (!ids.length) return;
    const { clips: next } = toggleClipsEnabled(clips, ids);
    if (next !== clips) applyClipSet(next);
  };

  /** Marquee on empty lane space (selection tool); Shift/⌘ adds to the selection. */
  const startMarquee = (e: React.MouseEvent) => {
    const area = tracksAreaRef.current;
    if (!area) return;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const base = additive ? [...selectedIds] : [];
    const startX = e.clientX;
    const startY = e.clientY;
    const startTime = timeAtClientX(startX);
    const rowIds = displayTracks.map((track) => track.id);
    let moved = false;
    let lastKey = '';
    const move = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 5) return;
      moved = true;
      const rect = area.getBoundingClientRect();
      const t1 = timeAtClientX(ev.clientX);
      const y0 = startY - rect.top;
      const y1 = ev.clientY - rect.top;
      setMarquee({ t0: startTime, t1, y0, y1 });
      const hit = clipsInMarquee(clips, rowIds, rowLayout, startTime, t1, y0, y1);
      const merged = [...new Set([...base, ...hit])];
      const key = merged.join('|');
      if (key !== lastKey) {
        lastKey = key;
        setMultiIds(merged);
        onSelectClip(merged.length ? (selectedClipId && merged.includes(selectedClipId) ? selectedClipId : merged[merged.length - 1]) : null);
      }
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setMarquee(null);
      if (moved) suppressClickRef.current = true;
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /** Timeline time under a viewport x coordinate. */
  const timeAtClientX = (clientX: number) => {
    const container = timelineContainerRef.current;
    if (!container) return 0;
    const rect = container.getBoundingClientRect();
    return Math.max(0, (clientX - rect.left + container.scrollLeft - TRACK_HEADER_WIDTH) / pxPerSec);
  };

  /* ─── Tool behaviours (pro layout) ─── */

  const [groupDragState, setGroupDragState] = useState<{
    trackId: string;
    initialX: number;
    initialClips: TimelineClip[];
    groupIds: string[];
    groupStart: number;
    minStart: number;
  } | null>(null);
  const [razorX, setRazorX] = useState<number | null>(null);
  const [slipDragState, setSlipDragState] = useState<{ clipId: string; initialX: number; initialClip: TimelineClip } | null>(null);
  const panRef = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);

  const razorTimeAt = (clientX: number) => {
    let time = timeAtClientX(clientX);
    if (isSnappingEnabled && Math.abs((time - playheadPosition) * pxPerSec) < SNAP_THRESHOLD) time = playheadPosition;
    return time;
  };

  const razorSplit = (e: React.MouseEvent, clip: TimelineClip) => {
    const owner = tracks.find((entry) => entry.id === clip.trackId);
    onSelectClip(clip.id);
    onSetActiveTrack(clip.trackId);
    if (owner?.isLocked) return;
    const time = razorTimeAt(e.clientX);
    if (time > clip.start + EPSILON && time < clip.end - EPSILON) onSplitClip(clip.id, time);
  };

  /** Track-select-forward: grab every clip on the track at/after the click and slide them together. */
  const startGroupDrag = (e: React.MouseEvent, trackId: string, fromTime: number, clickedClipId?: string) => {
    const owner = tracks.find((entry) => entry.id === trackId);
    if (!owner || owner.isLocked) return;
    const trackClips = getTrackClips(clips, trackId);
    const group = trackClips.filter((clip) => clip.start >= fromTime - EPSILON);
    if (group.length === 0) return;
    const groupStart = group[0].start;
    const minStart = trackClips.filter((clip) => clip.end <= groupStart + EPSILON && !group.includes(clip)).reduce((max, clip) => Math.max(max, clip.end), 0);
    onSelectClip(clickedClipId ?? group[0].id);
    onSetActiveTrack(trackId);
    document.body.style.cursor = 'grabbing';
    setGroupDragState({
      trackId,
      initialX: e.clientX,
      initialClips: clips.map((clip) => ({ ...clip })),
      groupIds: group.map((clip) => clip.id),
      groupStart,
      minStart,
    });
  };

  const handleLaneMouseDown = (e: React.MouseEvent, track: TimelineTrack) => {
    if (e.button !== 0) return;
    if (tool === 'trackForward') {
      e.stopPropagation();
      startGroupDrag(e, track.id, timeAtClientX(e.clientX));
      return;
    }
    if (tool === 'selection' && !(e.target as HTMLElement).closest('.clip-item')) startMarquee(e);
  };

  const handleScrollMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (tool !== 'hand' || e.button !== 0) return;
    const container = timelineContainerRef.current;
    if (!container) return;
    if ((e.target as HTMLElement).closest('.track-header, .tl-ruler')) return;
    e.preventDefault();
    panRef.current = { x: e.clientX, y: e.clientY, left: container.scrollLeft, top: container.scrollTop, moved: false };
    document.body.style.cursor = 'grabbing';
    const move = (ev: MouseEvent) => {
      const pan = panRef.current;
      if (!pan || !timelineContainerRef.current) return;
      if (Math.abs(ev.clientX - pan.x) + Math.abs(ev.clientY - pan.y) > 2) pan.moved = true;
      timelineContainerRef.current.scrollLeft = pan.left - (ev.clientX - pan.x);
      timelineContainerRef.current.scrollTop = pan.top - (ev.clientY - pan.y);
    };
    const up = () => {
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      window.setTimeout(() => { panRef.current = null; }, 0);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  useEffect(() => {
    if (!groupDragState) return;
    const move = (e: MouseEvent) => {
      const { initialX, initialClips, groupIds, groupStart, minStart } = groupDragState;
      const delta = Math.max(minStart - groupStart, (e.clientX - initialX) / pxPerSec);
      const ids = new Set(groupIds);
      applyClipSet(initialClips.map((clip) => (ids.has(clip.id) ? { ...clip, start: clip.start + delta, end: clip.end + delta } : clip)));
    };
    const up = () => {
      document.body.style.cursor = 'default';
      setGroupDragState(null);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [groupDragState, pxPerSec]);

  /** Slip: dragging the clip body shifts its source window; position and length stay. */
  useEffect(() => {
    if (!slipDragState) return;
    const move = (e: MouseEvent) => {
      const { initialClip, initialX } = slipDragState;
      const speed = Math.max(0.05, initialClip.speed || 1);
      const mediaDuration = getMediaDuration(initialClip.mediaId, initialClip.duration || 5);
      const sourceIn = initialClip.sourceIn ?? 0;
      const sourceOut = initialClip.sourceOut ?? (sourceIn + (initialClip.end - initialClip.start) * speed);
      const span = sourceOut - sourceIn;
      const shift = clamp(-((e.clientX - initialX) / pxPerSec) * speed, -sourceIn, Math.max(0, mediaDuration - sourceOut));
      onUpdateClip({ ...initialClip, sourceIn: sourceIn + shift, sourceOut: sourceIn + shift + span });
    };
    const up = () => {
      document.body.style.cursor = 'default';
      setSlipDragState(null);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [slipDragState, pxPerSec, onUpdateClip]);

  useEffect(() => { if (tool !== 'razor') setRazorX(null); }, [tool]);

  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    if (tool === 'hand') return;
    const target = e.target as HTMLElement;
    if (target.closest('.clip-item') || target.closest('.track-header')) return;
    // Click on empty lane space (not the ruler) clears the selection, as in other NLEs.
    if (target.closest('.tl-track__lane') && !e.shiftKey && !e.metaKey && !e.ctrlKey && selectedIds.size) selectClips([], null);
    if (!timelineContainerRef.current) return;
    const rect = timelineContainerRef.current.getBoundingClientRect();
    const scrollLeft = timelineContainerRef.current.scrollLeft;
    const x = e.clientX - rect.left + scrollLeft - TRACK_HEADER_WIDTH;
    const newTime = x / pxPerSec;
    onPlayheadUpdate(Math.max(0, newTime));
  };

  const handlePlayheadMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsDraggingPlayhead(true);
    document.body.style.cursor = 'ew-resize';
  };

  const handleTrimMouseDown = (e: React.MouseEvent, clip: TimelineClip, handle: 'start' | 'end') => {
    e.stopPropagation();
    if (clip.id !== selectedClipId) onSelectClip(clip.id);
    onSetActiveTrack(clip.trackId);
    document.body.style.cursor = 'ew-resize';
    setTrimmingState({
      clipId: clip.id,
      handle,
      initialX: e.clientX,
      initialClip: { ...clip },
      initialClips: clips.map((entry) => ({ ...entry })),
      mode: trimMode,
    });
  };

  const handleClipMouseDown = (e: React.MouseEvent, clip: TimelineClip) => {
    if (trimmingState) return;
    if (tool === 'hand') return; // let the scroll area pan
    if (tool === 'razor') { e.stopPropagation(); razorSplit(e, clip); return; }
    if (tool === 'trackForward') { e.stopPropagation(); startGroupDrag(e, clip.trackId, clip.start, clip.id); return; }
    if (tool === 'slip') {
      e.stopPropagation();
      onSelectClip(clip.id);
      onSetActiveTrack(clip.trackId);
      if (tracks.find((entry) => entry.id === clip.trackId)?.isLocked) return;
      document.body.style.cursor = 'ew-resize';
      setSlipDragState({ clipId: clip.id, initialX: e.clientX, initialClip: { ...clip } });
      return;
    }
    e.stopPropagation();
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      // Shift/⌘-click: add the clip to / remove it from the selection.
      if (selectedIds.has(clip.id)) {
        const rest = [...selectedIds].filter((id) => id !== clip.id);
        selectClips(rest, selectedClipId === clip.id ? rest[rest.length - 1] : selectedClipId);
      } else {
        selectClips([...selectedIds, clip.id], clip.id);
      }
      return;
    }
    const inGroup = selectedIds.has(clip.id) && selectedIds.size > 1;
    if (!inGroup) setMultiIds([clip.id]);
    onSelectClip(clip.id);
    onSetActiveTrack(clip.trackId);
    document.body.style.cursor = 'grabbing';
    dragMovedRef.current = false;
    setDraggingState({
      clipId: clip.id,
      initialX: e.clientX,
      initialY: e.clientY,
      initialClip: { ...clip },
      initialClips: clips.map((entry) => ({ ...entry })),
      groupIds: inGroup ? [...selectedIds].filter((id) => !lockedTrackIds.has(clips.find((entry) => entry.id === id)?.trackId ?? '')) : undefined,
      collapseTo: inGroup ? clip.id : undefined,
    });
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const effectId = e.dataTransfer.getData('application/x-effect-id');
    const stackId = e.dataTransfer.getData('application/x-effect-stack-id');
    if (effectId || stackId) return;
    const mediaId = e.dataTransfer.getData('application/x-media-id');
    const libraryAssetRaw = e.dataTransfer.getData('application/x-library-asset');
    if (!mediaId && !libraryAssetRaw) return;
    if (!timelineContainerRef.current) return;

    const rect = timelineContainerRef.current.getBoundingClientRect();
    const scrollLeft = timelineContainerRef.current.scrollLeft;
    const tracksRect = tracksAreaRef.current?.getBoundingClientRect();

    const x = e.clientX - rect.left + scrollLeft - TRACK_HEADER_WIDTH;
    const y = tracksRect ? e.clientY - tracksRect.top : -1;
    const time = Math.max(0, x / pxPerSec);

    const trackIndex = trackIndexAtY(rowLayout, y);
    if (trackIndex >= 0 && trackIndex < displayTracks.length) {
      if (mediaId && onDropMedia) {
        onDropMedia(mediaId, displayTracks[trackIndex].id, time);
      } else if (libraryAssetRaw && onDropLibraryAsset) {
        try {
          const asset = JSON.parse(libraryAssetRaw) as LibraryAsset;
          void onDropLibraryAsset(asset, displayTracks[trackIndex].id, time);
        } catch (error) {
          console.error('Failed to parse dropped library asset', error);
        }
      }
      onSetActiveTrack(displayTracks[trackIndex].id);
    }
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isDraggingPlayhead && timelineContainerRef.current) {
        const rect = timelineContainerRef.current.getBoundingClientRect();
        const scrollLeft = timelineContainerRef.current.scrollLeft;
        const x = e.clientX - rect.left + scrollLeft - TRACK_HEADER_WIDTH;
        const newTime = x / pxPerSec;
        onPlayheadUpdate(Math.max(0, newTime));
        return;
      }

      const activeClipId = trimmingState?.clipId || draggingState?.clipId;
      const currentClip = clips.find((clip) => clip.id === activeClipId);
      if (!currentClip) return;

      const trackOfClip = tracks.find((track) => track.id === currentClip.trackId);
      if (trackOfClip?.isLocked) return;

      if (trimmingState) {
        const { initialClip, initialX, handle, initialClips, mode } = trimmingState;
        const deltaX = e.clientX - initialX;
        let deltaTime = deltaX / pxPerSec;

        setSnapLinePosition(null);
        if (isSnappingEnabled && mode !== 'slip') {
          const snapPoints = [0, playheadPosition, ...extraSnapPoints()];
          initialClips.forEach((clip) => {
            if (clip.id !== initialClip.id) {
              snapPoints.push(clip.start, clip.end);
            }
          });
          const targetTime = handle === 'start'
            ? initialClip.start + deltaTime
            : initialClip.end + deltaTime;
          for (const point of snapPoints) {
            if (Math.abs((targetTime - point) * pxPerSec) < SNAP_THRESHOLD) {
              deltaTime = point - (handle === 'start' ? initialClip.start : initialClip.end);
              setSnapLinePosition(point * pxPerSec + TRACK_HEADER_WIDTH);
              break;
            }
          }
        }

        const working = initialClips.map((clip) => ({ ...clip }));
        const clipIndex = working.findIndex((clip) => clip.id === initialClip.id);
        if (clipIndex < 0) return;

        const activeClip = normalizeClip({ ...working[clipIndex] });
        const mediaDuration = getMediaDuration(activeClip.mediaId, activeClip.duration || 5);
        const speed = Math.max(0.05, activeClip.speed || 1);
        const sourceIn = activeClip.sourceIn ?? 0;
        const sourceOut = activeClip.sourceOut ?? (sourceIn + activeClip.duration);
        const { previous, next } = getAdjacentClips(initialClips, initialClip);

        const setActiveClip = (updated: TimelineClip) => {
          working[clipIndex] = normalizeClip(updated);
        };

        if (mode === 'roll') {
          if (handle === 'start' && previous) {
            const prevIndex = working.findIndex((clip) => clip.id === previous.id);
            if (prevIndex >= 0) {
              const prevClip = normalizeClip({ ...working[prevIndex] });
              const prevSourceIn = prevClip.sourceIn ?? 0;
              const prevSourceOut = prevClip.sourceOut ?? (prevSourceIn + prevClip.duration);
              const prevMediaDuration = getMediaDuration(prevClip.mediaId, prevClip.duration || 5);
              const prevTail = clipTimelineSpan(prevClip, prevSourceOut, prevMediaDuration);
              const currentHead = clipTimelineSpan(activeClip, 0, sourceIn);

              const minBoundary = Math.max(prevClip.start + MIN_CLIP_DURATION, initialClip.start - currentHead);
              const maxBoundary = Math.min(initialClip.end - MIN_CLIP_DURATION, initialClip.start + prevTail);
              const boundary = clamp(initialClip.start + deltaTime, minBoundary, maxBoundary);
              const appliedDelta = boundary - initialClip.start;

              working[prevIndex] = normalizeClip({
                ...prevClip,
                end: boundary,
                sourceOut: clipSourceShift(prevClip, prevSourceOut, appliedDelta),
              });

              setActiveClip({
                ...activeClip,
                start: boundary,
                sourceIn: clipSourceShift(activeClip, sourceIn, appliedDelta),
              });
            }
          } else if (handle === 'end' && next) {
            const nextIndex = working.findIndex((clip) => clip.id === next.id);
            if (nextIndex >= 0) {
              const nextClip = normalizeClip({ ...working[nextIndex] });
              const nextSourceIn = nextClip.sourceIn ?? 0;
              const nextSourceOut = nextClip.sourceOut ?? (nextSourceIn + nextClip.duration);
              const currentTail = clipTimelineSpan(activeClip, sourceOut, mediaDuration);
              const nextHead = clipTimelineSpan(nextClip, 0, nextSourceIn);

              const minBoundary = Math.max(initialClip.start + MIN_CLIP_DURATION, initialClip.end - nextHead);
              const maxBoundary = Math.min(nextClip.end - MIN_CLIP_DURATION, initialClip.end + currentTail);
              const boundary = clamp(initialClip.end + deltaTime, minBoundary, maxBoundary);
              const appliedDelta = boundary - initialClip.end;

              setActiveClip({
                ...activeClip,
                end: boundary,
                sourceOut: clipSourceShift(activeClip, sourceOut, appliedDelta),
              });

              working[nextIndex] = normalizeClip({
                ...nextClip,
                start: boundary,
                sourceIn: clipSourceShift(nextClip, nextSourceIn, appliedDelta),
              });
            }
          } else {
            const fallbackMode = handle === 'start' ? 'normal' : 'normal';
            setTrimmingState((prevState) => prevState ? { ...prevState, mode: fallbackMode } : prevState);
            return;
          }
        } else if (mode === 'slip') {
          const sourceShift = deltaTime * speed;
          const maxForward = mediaDuration - sourceOut;
          const maxBackward = sourceIn;
          const applied = clamp(sourceShift, -maxBackward, maxForward);
          setActiveClip({
            ...activeClip,
            sourceIn: sourceIn + applied,
            sourceOut: sourceOut + applied,
          });
        } else if (mode === 'slide') {
          const clipLength = initialClip.end - initialClip.start;
          let minDelta = -initialClip.start;
          let maxDelta = Number.POSITIVE_INFINITY;

          if (previous) {
            const prevClip = normalizeClip(previous);
            const prevSourceIn = prevClip.sourceIn ?? 0;
            const prevSourceOut = prevClip.sourceOut ?? (prevSourceIn + prevClip.duration);
            const prevMediaDuration = getMediaDuration(prevClip.mediaId, prevClip.duration || 5);
            const prevShrink = prevClip.end - (prevClip.start + MIN_CLIP_DURATION);
            const prevTail = clipTimelineSpan(prevClip, prevSourceOut, prevMediaDuration);
            minDelta = Math.max(minDelta, -prevShrink);
            maxDelta = Math.min(maxDelta, prevTail);
          }

          if (next) {
            const nextClip = normalizeClip(next);
            const nextSourceIn = nextClip.sourceIn ?? 0;
            const nextShrink = nextClip.end - (nextClip.start + MIN_CLIP_DURATION);
            const nextExpand = clipTimelineSpan(nextClip, 0, nextSourceIn);
            maxDelta = Math.min(maxDelta, nextShrink);
            minDelta = Math.max(minDelta, -nextExpand);
          }

          const appliedDelta = clamp(deltaTime, minDelta, maxDelta);
          setActiveClip({
            ...activeClip,
            start: initialClip.start + appliedDelta,
            end: initialClip.start + appliedDelta + clipLength,
          });

          if (previous) {
            const prevIndex = working.findIndex((clip) => clip.id === previous.id);
            if (prevIndex >= 0) {
              const prevClip = normalizeClip({ ...working[prevIndex] });
              const prevSourceIn = prevClip.sourceIn ?? 0;
              const prevSourceOut = prevClip.sourceOut ?? (prevSourceIn + prevClip.duration);
              working[prevIndex] = normalizeClip({
                ...prevClip,
                end: initialClip.start + appliedDelta,
                sourceOut: clipSourceShift(prevClip, prevSourceOut, appliedDelta),
              });
            }
          }

          if (next) {
            const nextIndex = working.findIndex((clip) => clip.id === next.id);
            if (nextIndex >= 0) {
              const nextClip = normalizeClip({ ...working[nextIndex] });
              const nextSourceIn = nextClip.sourceIn ?? 0;
              working[nextIndex] = normalizeClip({
                ...nextClip,
                start: initialClip.end + appliedDelta,
                sourceIn: clipSourceShift(nextClip, nextSourceIn, appliedDelta),
              });
            }
          }

          applyClipSet(resolveTrackCollisions(working, initialClip.trackId));
          return;
        } else if (mode === 'ripple') {
          if (handle === 'start') {
            const minBySource = initialClip.start - clipTimelineSpan(activeClip, 0, sourceIn);
            const maxByDuration = initialClip.end - MIN_CLIP_DURATION;
            const proposedStart = clamp(initialClip.start + deltaTime, minBySource, maxByDuration);
            const appliedDelta = proposedStart - initialClip.start;
            setActiveClip({
              ...activeClip,
              start: proposedStart,
              sourceIn: clipSourceShift(activeClip, sourceIn, appliedDelta),
            });

            working.forEach((clip, index) => {
              if (clip.id === initialClip.id || clip.trackId !== initialClip.trackId) return;
              if (clip.end <= initialClip.start + EPSILON) {
                const length = clip.end - clip.start;
                working[index] = normalizeClip({
                  ...clip,
                  start: clip.start + appliedDelta,
                  end: clip.start + appliedDelta + length,
                });
              }
            });
          } else {
            const maxBySource = initialClip.end + clipTimelineSpan(activeClip, sourceOut, mediaDuration);
            const minByDuration = initialClip.start + MIN_CLIP_DURATION;
            const proposedEnd = clamp(initialClip.end + deltaTime, minByDuration, maxBySource);
            const appliedDelta = proposedEnd - initialClip.end;

            setActiveClip({
              ...activeClip,
              end: proposedEnd,
              sourceOut: clipSourceShift(activeClip, sourceOut, appliedDelta),
            });

            working.forEach((clip, index) => {
              if (clip.id === initialClip.id || clip.trackId !== initialClip.trackId) return;
              if (clip.start >= initialClip.end - EPSILON) {
                const length = clip.end - clip.start;
                working[index] = normalizeClip({
                  ...clip,
                  start: clip.start + appliedDelta,
                  end: clip.start + appliedDelta + length,
                });
              }
            });
          }
        } else {
          if (handle === 'start') {
            const minByNeighbor = previous ? previous.end : 0;
            const minBySource = initialClip.start - clipTimelineSpan(activeClip, 0, sourceIn);
            const maxByDuration = initialClip.end - MIN_CLIP_DURATION;
            const proposedStart = clamp(initialClip.start + deltaTime, Math.max(minByNeighbor, minBySource), maxByDuration);
            const appliedDelta = proposedStart - initialClip.start;
            setActiveClip({
              ...activeClip,
              start: proposedStart,
              sourceIn: clipSourceShift(activeClip, sourceIn, appliedDelta),
            });
          } else {
            const maxByNeighbor = next ? next.start : Number.POSITIVE_INFINITY;
            const maxBySource = initialClip.end + clipTimelineSpan(activeClip, sourceOut, mediaDuration);
            const minByDuration = initialClip.start + MIN_CLIP_DURATION;
            const proposedEnd = clamp(initialClip.end + deltaTime, minByDuration, Math.min(maxByNeighbor, maxBySource));
            const appliedDelta = proposedEnd - initialClip.end;
            setActiveClip({
              ...activeClip,
              end: proposedEnd,
              sourceOut: clipSourceShift(activeClip, sourceOut, appliedDelta),
            });
          }
        }

        applyClipSet(resolveTrackCollisions(working, initialClip.trackId));
        return;
      }

      if (draggingState) {
        const { initialClip, initialX, initialY, initialClips, groupIds } = draggingState;
        if (Math.abs(e.clientX - initialX) + Math.abs(e.clientY - initialY) > 3) dragMovedRef.current = true;
        if (!dragMovedRef.current) return;
        const deltaX = e.clientX - initialX;
        let deltaTime = deltaX / pxPerSec;

        let newStart = Math.max(0, initialClip.start + deltaTime);
        let newTrackId = initialClip.trackId;
        setSnapLinePosition(null);

        if (isSnappingEnabled) {
          const clipDuration = initialClip.end - initialClip.start;
          const snapPoints = [0, playheadPosition, ...extraSnapPoints()];
          initialClips.forEach((clip) => {
            if (clip.id !== initialClip.id && !groupIds?.includes(clip.id)) {
              snapPoints.push(clip.start, clip.end);
            }
          });

          const candidatePoints = [newStart, newStart + clipDuration];
          let bestAdjustment: number | null = null;
          let bestDistance = Number.POSITIVE_INFINITY;
          let bestSnapPoint: number | null = null;

          candidatePoints.forEach((candidate) => {
            snapPoints.forEach((snapPoint) => {
              const distance = Math.abs((candidate - snapPoint) * pxPerSec);
              if (distance < SNAP_THRESHOLD && distance < bestDistance) {
                bestDistance = distance;
                bestAdjustment = snapPoint - candidate;
                bestSnapPoint = snapPoint;
              }
            });
          });

          if (bestAdjustment !== null && bestSnapPoint !== null) {
            newStart = Math.max(0, newStart + bestAdjustment);
            setSnapLinePosition(bestSnapPoint * pxPerSec + TRACK_HEADER_WIDTH);
          }
        }

        const tracksRect = tracksAreaRef.current?.getBoundingClientRect();
        if (tracksRect) {
          const yPosInTimeline = e.clientY - tracksRect.top;
          const trackIndex = trackIndexAtY(rowLayout, yPosInTimeline);
          const targetTrack = displayTracks[trackIndex];
          const media = getMediaForItem(initialClip.mediaId);
          const sourceType = tracks.find((entry) => entry.id === initialClip.trackId)?.type;
          const beyond = trackIndex < 0 && yPosInTimeline > -RULER_HEIGHT - 40 ? newTrackDropDirection(rowLayout, yPosInTimeline) : 0;
          const hint = !groupIds && beyond && sourceType && canCreateTrackInDirection(isPro, sourceType, beyond) ? beyond : 0;
          if (newTrackHintRef.current !== hint) {
            newTrackHintRef.current = hint;
            setNewTrackHint(hint);
          }
          if (
            targetTrack &&
            !targetTrack.isLocked &&
            (media?.type === 'audio' ? targetTrack.type === 'audio' : targetTrack.type === 'video')
          ) {
            newTrackId = targetTrack.id;
          }
        }

        if (groupIds && groupIds.length > 1) {
          // Multi-selection: the whole group moves (time and rows) and keeps its shape.
          const fromIndex = displayTracks.findIndex((track) => track.id === initialClip.trackId);
          const toIndex = displayTracks.findIndex((track) => track.id === newTrackId);
          const moved = moveClipGroup(initialClips, groupIds, newStart - initialClip.start, fromIndex >= 0 && toIndex >= 0 ? toIndex - fromIndex : 0, displayTracks);
          let resolved = moved.clips.map((clip) => (groupIds.includes(clip.id) ? normalizeClip(clip) : clip));
          const touched = new Set<string>();
          initialClips.forEach((clip) => { if (groupIds.includes(clip.id)) touched.add(clip.trackId); });
          resolved.forEach((clip) => { if (groupIds.includes(clip.id)) touched.add(clip.trackId); });
          touched.forEach((trackId) => { resolved = resolveTrackCollisions(resolved, trackId); });
          applyClipSet(resolved);
          return;
        }

        const working = initialClips.map((clip) => ({ ...clip }));
        const clipIndex = working.findIndex((clip) => clip.id === initialClip.id);
        if (clipIndex < 0) return;
        const clipLength = initialClip.end - initialClip.start;
        working[clipIndex] = normalizeClip({
          ...working[clipIndex],
          start: newStart,
          end: newStart + clipLength,
          trackId: newTrackId,
        });

        const partnerTracks = new Set<string>();
        if (linkedSelection && newTrackId === initialClip.trackId) {
          const delta = newStart - initialClip.start;
          linkedPartners(initialClips, initialClip).forEach((partner) => {
            const partnerIndex = working.findIndex((clip) => clip.id === partner.id);
            if (partnerIndex < 0 || tracks.find((entry) => entry.id === partner.trackId)?.isLocked) return;
            const partnerStart = Math.max(0, partner.start + delta);
            working[partnerIndex] = normalizeClip({ ...partner, start: partnerStart, end: partnerStart + (partner.end - partner.start) });
            partnerTracks.add(partner.trackId);
          });
        }

        let resolved = resolveTrackCollisions(working, newTrackId);
        if (newTrackId !== initialClip.trackId) {
          resolved = resolveTrackCollisions(resolved, initialClip.trackId);
        }
        partnerTracks.forEach((trackId) => { resolved = resolveTrackCollisions(resolved, trackId); });
        applyClipSet(resolved);
      }
    };

    const handleMouseUp = () => {
      document.body.style.cursor = 'default';
      if (draggingState?.collapseTo && !dragMovedRef.current) setMultiIds([draggingState.collapseTo]);
      if (draggingState && newTrackHintRef.current) {
        // Dropped above the top / below the bottom row: new track for the clip.
        moveClipRef.current(draggingState.initialClip.id, newTrackHintRef.current, 'new');
      }
      newTrackHintRef.current = 0;
      setNewTrackHint(0);
      setTrimmingState(null);
      setDraggingState(null);
      setIsDraggingPlayhead(false);
      setSnapLinePosition(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [
    trimmingState,
    draggingState,
    isDraggingPlayhead,
    clips,
    tracks,
    displayTracks,
    isSnappingEnabled,
    playheadPosition,
    pxPerSec,
    rowLayout,
    markers,
    rangeIn,
    rangeOut,
    linkedSelection,
    onPlayheadUpdate,
    onUpdateClip,
    onBatchUpdateClips,
    onSetActiveTrack,
  ]);

  const contentDuration = clips.reduce((max, clip) => Math.max(max, clip.end), 0);
  const totalDuration = Math.max(10, contentDuration + 8);
  const timelineWidth = Math.max(totalDuration * pxPerSec, containerWidth - TRACK_HEADER_WIDTH - 24);
  const clipAtPlayhead = clips.find((clip) => playheadPosition >= clip.start && playheadPosition <= clip.end);
  const videoGapsByTrack = tracks.reduce<Record<string, Array<{
    trackId: string;
    start: number;
    end: number;
    duration: number;
    previousClipId: string | null;
    nextClipId: string | null;
    suggestedCoverage: 'insert' | 'alt-angle' | 'b-roll';
  }>>>((acc, track) => {
    if (track.type !== 'video') return acc;
    const trackClips = getTrackClips(clips, track.id);
    const gaps: Array<{
      trackId: string;
      start: number;
      end: number;
      duration: number;
      previousClipId: string | null;
      nextClipId: string | null;
      suggestedCoverage: 'insert' | 'alt-angle' | 'b-roll';
    }> = [];
    let cursor = 0;
    trackClips.forEach((clip, index) => {
      if (clip.start - cursor >= 0.75) {
        gaps.push({
          trackId: track.id,
          start: cursor,
          end: clip.start,
          duration: clip.start - cursor,
          previousClipId: index > 0 ? trackClips[index - 1].id : null,
          nextClipId: clip.id,
          suggestedCoverage: classifyCoverageNeed(clip.start - cursor),
        });
      }
      cursor = Math.max(cursor, clip.end);
    });
    acc[track.id] = gaps;
    return acc;
  }, {});
  const coverageTrackId = (() => {
    const activeTrack = activeTrackId ? tracks.find((track) => track.id === activeTrackId && track.type === 'video') : null;
    if (activeTrack) return activeTrack.id;
    return tracks.find((track) => track.type === 'video')?.id || null;
  })();
  const coverageHeatmapGaps = coverageTrackId ? (videoGapsByTrack[coverageTrackId] || []) : [];


  /* ─── Clip actions: duplicate, copy, paste, edit-point navigation ─── */

  const cloneClip = (clip: TimelineClip): TimelineClip => ({
    ...clip,
    id: `clip-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    keyframes: clip.keyframes?.map((frame) => ({ ...frame, id: `kf-${Date.now()}-${Math.random().toString(16).slice(2, 6)}` })),
  });

  /** Finds the first free spot for a clip on a track at or after `desiredStart`. */
  const placeOnTrack = (clip: TimelineClip, trackId: string, desiredStart: number): TimelineClip => {
    const length = Math.max(MIN_CLIP_DURATION, clip.end - clip.start);
    const others = getTrackClips(clips, trackId).filter((entry) => entry.id !== clip.id);
    let start = Math.max(0, desiredStart);
    for (let guard = 0; guard < 100; guard += 1) {
      const hit = others.find((entry) => entry.start < start + length - EPSILON && entry.end > start + EPSILON);
      if (!hit) break;
      start = hit.end;
    }
    return { ...clip, trackId, start, end: start + length };
  };

  const trackAcceptsClip = (track: TimelineTrack, clip: TimelineClip) => {
    const media = getMediaForItem(clip.mediaId);
    const wantsAudio = media?.type === 'audio';
    return !track.isLocked && (wantsAudio ? track.type === 'audio' : track.type === 'video');
  };

  const duplicateClip = useCallback((clip: TimelineClip) => {
    const copy = placeOnTrack(cloneClip(clip), clip.trackId, clip.end);
    applyClipSet([...clips, copy]);
    onSelectClip(copy.id);
  }, [clips, onSelectClip, applyClipSet]);

  const copyClip = useCallback((clip: TimelineClip) => { timelineClipboard = { ...clip }; timelineGroupClipboard = null; }, []);

  const pasteClip = useCallback(() => {
    if (!timelineClipboard) return;
    const source = timelineClipboard;
    const target = tracks.find((track) => track.id === activeTrackId && trackAcceptsClip(track, source))
      || tracks.find((track) => track.id === source.trackId && trackAcceptsClip(track, source))
      || tracks.find((track) => trackAcceptsClip(track, source));
    if (!target) return;
    const copy = placeOnTrack(cloneClip(source), target.id, playheadPosition);
    applyClipSet([...clips, copy]);
    onSelectClip(copy.id);
    onSetActiveTrack(target.id);
  }, [clips, tracks, activeTrackId, playheadPosition, onSelectClip, onSetActiveTrack, applyClipSet]);

  const editPoints = useMemo(() => computeEditPoints(clips), [clips]);

  const goToEditPoint = useCallback((direction: -1 | 1) => {
    const target = adjacentEditPoint(editPoints, playheadPosition, direction, EPSILON);
    if (target !== null) onPlayheadUpdate(target);
  }, [editPoints, playheadPosition, onPlayheadUpdate]);

  /** Clip enable / disable (D): selected clip plus linked partners when linked selection is on. Locked tracks are left alone. */
  const toggleClipEnabled = useCallback((clipId: string) => {
    const lockedTracks = new Set(tracks.filter((entry) => entry.isLocked).map((entry) => entry.id));
    const ids = clipIdsForEnableToggle(clips, [clipId], linkedSelection)
      .filter((id) => !lockedTracks.has(clips.find((clip) => clip.id === id)?.trackId ?? ''));
    if (ids.length === 0) return;
    const { clips: next } = toggleClipsEnabled(clips, ids);
    if (next !== clips) applyClipSet(next);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips, tracks, linkedSelection, onBatchUpdateClips, onUpdateClip]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      const selected = clips.find((clip) => clip.id === selectedClipId) || null;
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'c' && selected) { event.preventDefault(); copyClip(selected); }
        else if (key === 'x' && selected) { event.preventDefault(); copyClip(selected); onDeleteClip?.(); }
        else if (key === 'v') { event.preventDefault(); pasteClip(); }
        else if (key === 'd' && selected) { event.preventDefault(); duplicateClip(selected); }
        return;
      }
      if (event.altKey) return;
      if (!event.shiftKey && event.key.toLowerCase() === 'd') {
        if (selected) { event.preventDefault(); toggleClipEnabled(selected.id); }
        return;
      }
      if (event.key === 'ArrowUp') { event.preventDefault(); goToEditPoint(-1); return; }
      if (event.key === 'ArrowDown') { event.preventDefault(); goToEditPoint(1); return; }
      // Zoom (= / - / backslash) and track heights (Shift+= / Shift+-), layout-aware.
      const action = resolveEditShortcut(event, null);
      if (action?.kind === 'zoom') {
        event.preventDefault();
        if (action.direction === 'fit') zoomToFitRef.current();
        else zoomStepRef.current(action.direction === 'in' ? 1 : -1);
      } else if (action?.kind === 'trackHeight') {
        event.preventDefault();
        setTrackHeights((prev) => stepAllTrackHeights(prev, tracks.map((track) => track.id), trackHeight, action.direction));
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [clips, tracks, trackHeight, selectedClipId, copyClip, pasteClip, duplicateClip, goToEditPoint, onDeleteClip, toggleClipEnabled]);

  /**
   * Selection keys (capture phase, so they win over page/app shortcuts):
   * Alt+↑/↓ move the selection one track, ⌘A / ⌘⇧A select all / none; with
   * several clips selected also Delete (⇧/⌥ = ripple), D, ⌘C/⌘X/⌘D, and ⌘V
   * for a copied group.
   */
  const selectionKeyRef = useRef<(event: KeyboardEvent) => boolean>(() => false);
  selectionKeyRef.current = (event) => {
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.altKey && !event.shiftKey && !mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      if (!selectedIds.size) return false; // Alt+↑/↓ without a clip: the app switches the active track
      moveSelectionToNeighbourTrack(event.key === 'ArrowUp' ? -1 : 1);
      return true;
    }
    if (mod && !event.altKey && key === 'a') {
      if (event.shiftKey) selectClips([], null);
      else selectClips(clips.filter((clip) => !lockedTrackIds.has(clip.trackId)).map((clip) => clip.id), selectedClipId);
      return true;
    }
    if (mod && !event.altKey && !event.shiftKey && key === 'v' && timelineGroupClipboard?.length) {
      placeGroupCopies(timelineGroupClipboard, playheadPosition);
      return true;
    }
    if (selectedIds.size < 2) return false;
    if (!mod && (event.key === 'Delete' || event.key === 'Backspace')) {
      deleteSelection(event.shiftKey || event.altKey);
      return true;
    }
    if (!mod && !event.altKey && !event.shiftKey && key === 'd') { toggleSelectionEnabled(); return true; }
    if (mod && !event.altKey && !event.shiftKey) {
      if (key === 'c') { copySelection(); return true; }
      if (key === 'x') { copySelection(); deleteSelection(false); return true; }
      if (key === 'd') { duplicateSelection(); return true; }
    }
    return false;
  };
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (event.repeat && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (selectionKeyRef.current(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, []);

  useEffect(() => {
    if (!clipMenu) return;
    const close = () => setClipMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [clipMenu]);

  const track = (clip: TimelineClip) => tracks.find((entry) => entry.id === clip.trackId);

  const openClipMenu = (event: React.MouseEvent, clip: TimelineClip) => {
    event.preventDefault();
    event.stopPropagation();
    if (!selectedIds.has(clip.id)) setMultiIds([clip.id]);
    if (clip.id !== selectedClipId) onSelectClip(clip.id);
    onSetActiveTrack(clip.trackId);
    setClipMenu({ x: event.clientX, y: event.clientY, clipId: clip.id });
  };

  const cycleTrackHeight = () => {
    const index = TRACK_HEIGHTS.indexOf(trackHeight as (typeof TRACK_HEIGHTS)[number]);
    const next = TRACK_HEIGHTS[(index + 1) % TRACK_HEIGHTS.length];
    setTrackHeight(next);
    setTrackHeights({});
    try { window.localStorage.setItem(TRACK_HEIGHT_STORAGE_KEY, String(next)); } catch { /* ignore */ }
  };

  /* ─── Zoom ─── */

  const applyZoom = useCallback((next: number, anchorClientX?: number) => {
    const container = timelineContainerRef.current;
    const clamped = clamp(next, MIN_PIXELS_PER_SECOND, MAX_PIXELS_PER_SECOND);
    if (container && anchorClientX !== undefined) {
      const rect = container.getBoundingClientRect();
      const laneX = anchorClientX - rect.left + container.scrollLeft - TRACK_HEADER_WIDTH;
      const anchorTime = Math.max(0, laneX / pxPerSec);
      setPxPerSec(clamped);
      requestAnimationFrame(() => {
        if (!timelineContainerRef.current) return;
        timelineContainerRef.current.scrollLeft = Math.max(0, anchorTime * clamped - (anchorClientX - rect.left - TRACK_HEADER_WIDTH));
      });
    } else {
      setPxPerSec(clamped);
    }
    try { window.localStorage.setItem(ZOOM_STORAGE_KEY, String(clamped)); } catch { /* ignore */ }
  }, [pxPerSec]);

  const zoomStep = (direction: -1 | 1) => applyZoom(pxPerSec * (direction > 0 ? 1.35 : 1 / 1.35));
  const zoomStepRef = useRef(zoomStep);
  zoomStepRef.current = zoomStep;

  const zoomToFit = () => {
    const container = timelineContainerRef.current;
    if (!container) return;
    const available = container.clientWidth - TRACK_HEADER_WIDTH - 32;
    const span = Math.max(1, contentDuration > 0 ? contentDuration : 10);
    applyZoom(available / span);
    requestAnimationFrame(() => { if (timelineContainerRef.current) timelineContainerRef.current.scrollLeft = 0; });
  };
  const zoomToFitRef = useRef(zoomToFit);
  zoomToFitRef.current = zoomToFit;

  /* ─── MCP live commands: zoom and track heights (timeline_zoom / timeline_track_height) ─── */
  const viewLiveRef = useRef<{ zoom: (args: Record<string, unknown>) => unknown; trackHeight: (args: Record<string, unknown>) => unknown }>({ zoom: () => null, trackHeight: () => null });
  viewLiveRef.current = {
    zoom: (args) => {
      if (typeof args.pixelsPerSecond === 'number' && Number.isFinite(args.pixelsPerSecond)) applyZoom(args.pixelsPerSecond);
      else if (args.direction === 'fit') zoomToFit();
      else if (args.direction === 'in' || args.direction === 'out') zoomStep(args.direction === 'in' ? 1 : -1);
      else throw new Error('Pass direction (in/out/fit) or pixelsPerSecond.');
      return { requested: args.pixelsPerSecond ?? args.direction, previousPixelsPerSecond: pxPerSec };
    },
    trackHeight: (args) => {
      const ids = tracks.map((entry) => entry.id);
      let next: Record<string, number>;
      if (args.reset === true) next = {};
      else if (args.step === 1 || args.step === -1) next = stepAllTrackHeights(trackHeights, ids, trackHeight, args.step);
      else if (typeof args.height === 'number' && Number.isFinite(args.height)) {
        const targets = typeof args.trackId === 'string' && args.trackId ? [args.trackId] : ids;
        if (typeof args.trackId === 'string' && args.trackId && !ids.includes(args.trackId)) throw new Error(`Track ${args.trackId} not found.`);
        next = { ...trackHeights };
        targets.forEach((id) => { next[id] = clampTrackHeight(args.height as number); });
      } else throw new Error('Pass height, step (1/-1) or reset.');
      setTrackHeights(next);
      return { heights: Object.fromEntries(ids.map((id) => [id, trackHeightOf(next, id, trackHeight)])) };
    },
  };
  useEffect(() => registerLiveCommands({
    [EDIT_LIVE.zoom]: (args) => viewLiveRef.current.zoom(args ?? {}),
    [EDIT_LIVE.trackHeight]: (args) => viewLiveRef.current.trackHeight(args ?? {}),
  }), []);

  /* ─── Per-track height drag (bottom edge of a track header) ─── */

  const startTrackResize = (event: React.MouseEvent, trackId: string) => {
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startHeight = heightOf(trackId);
    document.body.style.cursor = 'row-resize';
    const move = (ev: MouseEvent) => {
      const next = clampTrackHeight(startHeight + (ev.clientY - startY));
      setTrackHeights((prev) => (prev[trackId] === next ? prev : { ...prev, [trackId]: next }));
    };
    const up = () => {
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  /* ─── Marker drag on the ruler: click selects + seeks, drag moves ─── */

  const startMarkerDrag = (event: React.MouseEvent, marker: SequenceMarker) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.button !== 0) return;
    onSelectMarker?.(marker.id);
    const startX = event.clientX;
    let moved = false;
    const move = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      moved = true;
      onMoveMarker?.(marker.id, Math.max(0, marker.time + (ev.clientX - startX) / pxPerSec));
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (!moved) onPlayheadUpdate(marker.time);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  useEffect(() => {
    const container = timelineContainerRef.current;
    if (!container) return;
    const handleWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      applyZoom(pxPerSec * factor, event.clientX);
    };
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [applyZoom, pxPerSec]);

  useEffect(() => {
    const container = timelineContainerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (Number.isFinite(width)) setContainerWidth(width);
    });
    observer.observe(container);
    setContainerWidth(container.clientWidth);
    return () => observer.disconnect();
  }, []);

  // Keep the playhead in view while playing or scrubbing from the keyboard.
  useEffect(() => {
    const container = timelineContainerRef.current;
    if (!container || isDraggingPlayhead) return;
    const playheadX = playheadPosition * pxPerSec + TRACK_HEADER_WIDTH;
    const viewStart = container.scrollLeft + TRACK_HEADER_WIDTH;
    const viewEnd = container.scrollLeft + container.clientWidth;
    if (playheadX < viewStart + 8 || playheadX > viewEnd - 8) {
      container.scrollLeft = Math.max(0, playheadX - TRACK_HEADER_WIDTH - container.clientWidth * 0.3);
    }
  }, [playheadPosition, pxPerSec, isDraggingPlayhead]);

  /* ─── Ruler ─── */

  const rulerStep = pickRulerStep(pxPerSec);
  const rulerTicks = useMemo(() => {
    const ticks: Array<{ time: number; major: boolean }> = [];
    const minor = rulerStep / 5;
    const count = Math.ceil(totalDuration / minor) + 1;
    for (let i = 0; i <= count; i += 1) {
      const time = i * minor;
      ticks.push({ time, major: i % 5 === 0 });
    }
    return ticks;
  }, [rulerStep, totalDuration]);

  const handleRulerMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!timelineContainerRef.current) return;
    const rect = timelineContainerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left + timelineContainerRef.current.scrollLeft - TRACK_HEADER_WIDTH;
    onPlayheadUpdate(Math.max(0, x / pxPerSec));
    setIsDraggingPlayhead(true);
    document.body.style.cursor = 'ew-resize';
  };

  const trimModes: Array<{ mode: 'normal' | 'ripple' | 'roll' | 'slip' | 'slide'; label: string; key: string; hint: string }> = [
    { mode: 'normal', label: 'Trim', key: 'V', hint: 'Trim a clip edge without touching its neighbors' },
    { mode: 'ripple', label: 'Ripple', key: 'R', hint: 'Trim and shift everything after the edit' },
    { mode: 'roll', label: 'Roll', key: 'O', hint: 'Move the cut between two clips' },
    { mode: 'slip', label: 'Slip', key: 'Y', hint: 'Change the source frames without moving the clip' },
    { mode: 'slide', label: 'Slide', key: 'U', hint: 'Move a clip while trimming its neighbors' },
  ];

  const modeLabel = trimModes.find((entry) => entry.mode === trimMode)?.label ?? 'Trim';
  const zoomPercent = Math.round((pxPerSec / DEFAULT_PIXELS_PER_SECOND) * 100);
  const playheadX = playheadPosition * pxPerSec + TRACK_HEADER_WIDTH;
  const hasClips = clips.length > 0;
  const tracksHeight = rowLayout.total;

  const linkedIds = useMemo(() => {
    if (!linkedSelection || !selectedClipId) return new Set<string>();
    const selected = clips.find((clip) => clip.id === selectedClipId);
    return new Set(selected ? linkedPartners(clips, selected).map((clip) => clip.id) : []);
  }, [linkedSelection, selectedClipId, clips]);

  const trimToolActive = tool === 'selection' || tool === 'ripple' || tool === 'slip' || tool === 'pen' || tool === 'type';

  return (
    <div
      className={`tl-root select-none tl-root--${variant} tl-root--tool-${tool}`}
      data-automation-id="pp.timeline"
      onMouseDownCapture={(event) => { if (event.button === 0) beginTimelineGesture(); }}
    >
      {/* Header: trim modes · timecode · tools */}
      <div className="tl-header">
        {isPro && (
          <div className="tl-header__group tl-header__tc-pro" title="Abspielposition">
            <TimecodeField value={playheadPosition} onCommit={onPlayheadUpdate} automationId="pp.timeline.timecode" />
          </div>
        )}
        <div className="tl-header__group">
          {isPro ? null : onTrimModeChange ? (
            <div className="edit-seg" role="tablist" aria-label="Trim mode">
              {trimModes.map((entry) => (
                <button
                  key={entry.mode}
                  type="button"
                  role="tab"
                  aria-selected={trimMode === entry.mode}
                  className={`edit-seg__item ${trimMode === entry.mode ? 'edit-seg__item--active' : ''}`}
                  onClick={() => onTrimModeChange(entry.mode)}
                  title={`${entry.hint} (${entry.key})`}
                >
                  {entry.label}
                  <kbd className="edit-seg__key">{entry.key}</kbd>
                </button>
              ))}
            </div>
          ) : (
            <span className="edit-chip">{modeLabel}</span>
          )}
        </div>

        <div className={`edit-timecode tl-header__timecode ${isPro ? 'tl-header__timecode--pro' : ''}`} title="Playhead position / sequence duration">
          <span className="edit-timecode__now">{formatTimecode(playheadPosition)}</span>
          <span className="edit-timecode__sep">/</span>
          <span className="edit-timecode__total">{formatTimecode(contentDuration)}</span>
        </div>

        <div className="tl-header__group tl-header__group--end">
          <button
            type="button"
            className="edit-icon-btn"
            title={isPro ? 'Clip an der Abspielposition teilen (Cmd/Ctrl+K)' : 'Split clip at playhead (C)'}
            data-automation-id="pp.timeline.split"
            onClick={() => clipAtPlayhead && onSplitClip(clipAtPlayhead.id, playheadPosition)}
            disabled={!clipAtPlayhead}
          >
            <ScissorsIcon className="w-4 h-4" />
          </button>
          <button
            type="button"
            className={`edit-icon-btn ${isSnappingEnabled ? 'edit-icon-btn--accent' : ''}`}
            title={`Snapping ${isSnappingEnabled ? 'on' : 'off'} (N)`}
            aria-pressed={isSnappingEnabled}
            data-automation-id="pp.timeline.snap"
            onClick={onSnappingToggle}
          >
            <MagnetIcon className="w-4 h-4" />
          </button>
          {onToggleLinkedSelection && (
            <button
              type="button"
              className={`edit-icon-btn ${linkedSelection ? 'edit-icon-btn--accent' : ''}`}
              title={`Verknüpfte Auswahl ${linkedSelection ? 'an' : 'aus'}: Bild- und Tonclip desselben Mediums gemeinsam verschieben`}
              aria-pressed={linkedSelection}
              data-automation-id="pp.timeline.linked"
              onClick={onToggleLinkedSelection}
            >
              {linkedSelection ? <Link2 className="w-4 h-4" /> : <Link2Off className="w-4 h-4" />}
            </button>
          )}
          {onAddMarker && (
            <button
              type="button"
              className="edit-icon-btn"
              title="Marke an der Abspielposition hinzufügen (M)"
              data-automation-id="pp.timeline.add-marker"
              onClick={onAddMarker}
            >
              <Bookmark className="w-4 h-4" />
            </button>
          )}
          {onSmartFill && (
            <button type="button" className="edit-icon-btn" title="Gap fill assistant" onClick={onSmartFill}>
              <WandSparklesIcon className="w-4 h-4" />
            </button>
          )}
          <span className="edit-divider" />
          <button type="button" className="edit-text-btn" title="Add video track (Alt+V)" data-automation-id="pp.timeline.add-video" onClick={() => onAddTrack('video')}>
            <VideoIcon className="w-3.5 h-3.5" />
            <span>Video</span>
          </button>
          <button type="button" className="edit-text-btn" title="Add audio track (Alt+A)" data-automation-id="pp.timeline.add-audio" onClick={() => onAddTrack('audio')}>
            <AudioIcon className="w-3.5 h-3.5" />
            <span>Audio</span>
          </button>
          <button type="button" className="edit-icon-btn" title={`Track height: ${trackHeight <= TRACK_HEIGHTS[0] ? 'small' : trackHeight >= TRACK_HEIGHTS[2] ? 'large' : 'medium'} (click to change)`} data-automation-id="pp.timeline.track-height" onClick={cycleTrackHeight}>
            <LayersIcon className="w-4 h-4" />
          </button>
          <span className="edit-divider" />
          <div className="tl-zoom" title="Zoom (Ctrl/Cmd + scroll wheel)">
            <button type="button" className="edit-icon-btn" onClick={() => zoomStep(-1)} disabled={pxPerSec <= MIN_PIXELS_PER_SECOND} title="Zoom out" data-automation-id="pp.timeline.zoom-out">
              <ZoomOutIcon className="w-4 h-4" />
            </button>
            <input
              type="range"
              className="tl-zoom__slider"
              min={Math.log(MIN_PIXELS_PER_SECOND)}
              max={Math.log(MAX_PIXELS_PER_SECOND)}
              step={0.01}
              value={Math.log(pxPerSec)}
              onChange={(event) => applyZoom(Math.exp(Number(event.target.value)))}
              aria-label="Timeline zoom"
              data-automation-id="pp.timeline.zoom"
            />
            <button type="button" className="edit-icon-btn" onClick={() => zoomStep(1)} disabled={pxPerSec >= MAX_PIXELS_PER_SECOND} title="Zoom in" data-automation-id="pp.timeline.zoom-in">
              <ZoomInIcon className="w-4 h-4" />
            </button>
            <button type="button" className="edit-icon-btn" onClick={zoomToFit} title="Fit sequence to view" data-automation-id="pp.timeline.zoom-fit">
              <FitViewIcon className="w-4 h-4" />
            </button>
            <span className="tl-zoom__value">{zoomPercent}%</span>
          </div>
        </div>
      </div>

      {/* Scrollable ruler + tracks */}
      <div
        className="tl-scroll"
        ref={timelineContainerRef}
        onClick={handleTimelineClick}
        onMouseDown={handleScrollMouseDown}
        onMouseMove={tool === 'razor' ? (event) => {
          const container = timelineContainerRef.current;
          if (!container) return;
          const overLane = (event.target as HTMLElement).closest('.tl-track__lane');
          setRazorX(overLane ? razorTimeAt(event.clientX) * pxPerSec + TRACK_HEADER_WIDTH : null);
        } : undefined}
        onMouseLeave={tool === 'razor' ? () => setRazorX(null) : undefined}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <div className="tl-canvas" style={{ width: `${timelineWidth + TRACK_HEADER_WIDTH}px` }}>
          {/* Ruler row */}
          <div className="tl-ruler-row" style={{ height: `${RULER_HEIGHT}px` }}>
            <div className="tl-corner" style={{ width: `${TRACK_HEADER_WIDTH}px` }}>
              <span className="tl-corner__label" data-automation-id="pp.timeline.selection-count">
                {selectedIds.size > 1 ? `${selectedIds.size} Clips ausgewählt` : `${tracks.length} track${tracks.length === 1 ? '' : 's'}`}
              </span>
            </div>
            <div className="tl-ruler" style={{ left: `${TRACK_HEADER_WIDTH}px` }} onMouseDown={handleRulerMouseDown}>
              {rulerTicks.map((tick) => (
                <div
                  key={tick.time}
                  className={`tl-tick ${tick.major ? 'tl-tick--major' : ''}`}
                  style={{ left: `${tick.time * pxPerSec}px` }}
                >
                  {tick.major && <span className="tl-tick__label">{formatRulerLabel(tick.time, rulerStep)}</span>}
                </div>
              ))}
              {contentDuration > 0 && (
                <div className="tl-ruler__content" style={{ width: `${contentDuration * pxPerSec}px` }} />
              )}
              {(rangeIn !== null || rangeOut !== null) && (
                <div
                  className="tl-ruler__range"
                  style={{ left: `${(rangeIn ?? 0) * pxPerSec}px`, width: `${Math.max(2, ((rangeOut ?? Math.max(contentDuration, rangeIn ?? 0)) - (rangeIn ?? 0)) * pxPerSec)}px` }}
                  title="Program in/out range"
                />
              )}
              {(() => {
                const selected = clips.find((clip) => clip.id === selectedClipId);
                return selected ? <div className="tl-ruler__clipmark" style={{ left: `${selected.start * pxPerSec}px`, width: `${Math.max(2, (selected.end - selected.start) * pxPerSec)}px` }} /> : null;
              })()}
              {(markers ?? []).map((marker, index) => (
                <div
                  key={marker.id}
                  className={`tl-ruler__marker ${marker.id === selectedMarkerId ? 'tl-ruler__marker--selected' : ''}`}
                  style={{ left: `${marker.time * pxPerSec}px`, ['--marker-color' as string]: markerColorHex(marker.color) }}
                  onMouseDown={(event) => startMarkerDrag(event, marker)}
                  onClick={(event) => event.stopPropagation()}
                  title={`${markerLabel(marker, index)} · ${formatTimecode(marker.time)}${marker.comment ? `\n${marker.comment}` : ''}`}
                  data-automation-id={`pp.timeline.marker.${marker.id}`}
                >
                  {marker.duration > 0 && <span className="tl-ruler__marker-span" style={{ width: `${marker.duration * pxPerSec}px` }} />}
                </div>
              ))}
              <RenderBar pxPerSec={pxPerSec} />
              <div className="tl-ruler__playhead" style={{ left: `${playheadPosition * pxPerSec}px` }} onMouseDown={handlePlayheadMouseDown} />
            </div>
          </div>

          {/* Coverage strip (only when gaps exist on the active video lane) */}
          {coverageHeatmapGaps.length > 0 && (
            <div className="tl-coverage-row">
              <div className="tl-coverage-row__header" style={{ width: `${TRACK_HEADER_WIDTH}px` }}>
                <span>Coverage</span>
              </div>
              <div className="tl-coverage-row__lane" style={{ left: `${TRACK_HEADER_WIDTH}px` }}>
                {coverageHeatmapGaps.map((gap) => (
                  <button
                    key={`heatmap-${gap.trackId}-${gap.start}-${gap.end}`}
                    type="button"
                    onClick={(event) => { event.stopPropagation(); onPlayheadUpdate(gap.start); }}
                    className={`tl-coverage-gap tl-coverage-gap--${gap.suggestedCoverage}`}
                    style={{ left: `${gap.start * pxPerSec}px`, width: `${Math.max(8, gap.duration * pxPerSec)}px` }}
                    title={`${gap.suggestedCoverage} needed around ${gap.start.toFixed(1)}s`}
                  >
                    {gap.duration * pxPerSec > 80 ? `Need ${gap.suggestedCoverage}` : ''}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Tracks */}
          <div className="tl-tracks" ref={tracksAreaRef} style={{ height: `${tracksHeight}px` }}>
            {displayTracks.map((track, rowIndex) => {
              const laneHeight = heightOf(track.id);
              const trackClips = clips.filter((clip) => clip.trackId === track.id);
              const trackGaps = videoGapsByTrack[track.id] || [];
              const trackNumber = trackLabels[track.id]?.number ?? 1;
              const targetLabel = trackLabels[track.id]?.label ?? `${track.type === 'video' ? 'V' : 'A'}${trackNumber}`;
              const isActiveTrack = activeTrackId === track.id;
              const isVideo = track.type === 'video';
              const isHiddenTrack = Boolean(hiddenTrackIds?.includes(track.id));
              return (
                <div
                  key={track.id}
                  className={`tl-track ${isActiveTrack ? 'tl-track--active' : ''} ${track.isLocked ? 'tl-track--locked' : ''} ${isHiddenTrack ? 'tl-track--hidden' : ''}`}
                  data-automation-id={`pp.timeline.track.${targetLabel}`}
                  style={{ height: `${rowLayout.rows[rowIndex] ?? laneHeight + ROW_GAP}px` }}
                >
                  <div
                    className={`track-header tl-track__header ${isActiveTrack ? 'tl-track__header--active' : ''}`}
                    style={{ width: `${TRACK_HEADER_WIDTH}px` }}
                    onClick={() => onSetActiveTrack(track.id)}
                  >
                    <div className="tl-track__title">
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onUpdateTrack(track.id, { isTargeted: !(track.isTargeted ?? false) });
                          onSetActiveTrack(track.id);
                        }}
                        className={`tl-track__badge ${isVideo ? 'tl-track__badge--video' : 'tl-track__badge--audio'} ${track.isTargeted ? 'tl-track__badge--targeted' : ''}`}
                        title={track.isTargeted ? `${targetLabel} is a target track. Click to release.` : `Target ${targetLabel} for inserts and overwrites`}
                        data-automation-id={`pp.timeline.track.${targetLabel}.target`}
                      >
                        {targetLabel}
                      </button>
                      <span className="tl-track__name">{track.name || `${isVideo ? 'Video' : 'Audio'} ${trackNumber}`}</span>
                    </div>
                    <div className="tl-track__controls">
                      {isVideo && onToggleTrackVisibility && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            onToggleTrackVisibility(track.id);
                          }}
                          className={`tl-toggle ${isHiddenTrack ? 'tl-toggle--hidden' : ''}`}
                          title={isHiddenTrack ? 'Spur im Programmmonitor einblenden' : 'Spur im Programmmonitor ausblenden (nur Vorschau, nicht Export)'}
                          aria-pressed={!isHiddenTrack}
                          data-automation-id={`pp.timeline.track.${targetLabel}.eye`}
                        >
                          {isHiddenTrack ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onUpdateTrack(track.id, { isSolo: !(track.isSolo ?? false) });
                          onSetActiveTrack(track.id);
                        }}
                        className={`tl-toggle ${track.isSolo ? 'tl-toggle--solo' : ''}`}
                        title={track.isSolo ? 'Solo on (Alt+S)' : 'Solo track (Alt+S)'}
                        aria-pressed={Boolean(track.isSolo)}
                        data-automation-id={`pp.timeline.track.${targetLabel}.solo`}
                      >
                        <SoloIcon className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onUpdateTrack(track.id, { isMuted: !track.isMuted });
                          onSetActiveTrack(track.id);
                        }}
                        className={`tl-toggle ${track.isMuted ? 'tl-toggle--muted' : ''}`}
                        title={track.isMuted ? 'Unmute track (Alt+M)' : 'Mute track (Alt+M)'}
                        aria-pressed={track.isMuted}
                        data-automation-id={`pp.timeline.track.${targetLabel}.mute`}
                      >
                        {track.isMuted ? <MuteIcon className="w-3.5 h-3.5" /> : <AudioIcon className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onUpdateTrack(track.id, { isLocked: !track.isLocked });
                          onSetActiveTrack(track.id);
                        }}
                        className={`tl-toggle ${track.isLocked ? 'tl-toggle--locked' : ''}`}
                        title={track.isLocked ? 'Unlock track (Alt+L)' : 'Lock track (Alt+L)'}
                        aria-pressed={track.isLocked}
                        data-automation-id={`pp.timeline.track.${targetLabel}.lock`}
                      >
                        {track.isLocked ? <LockIcon className="w-3.5 h-3.5" /> : <UnlockIcon className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    <div
                      className="tl-track__resize"
                      onMouseDown={(event) => startTrackResize(event, track.id)}
                      onClick={(event) => event.stopPropagation()}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        setTrackHeights((prev) => {
                          const next = { ...prev };
                          if (laneHeight > TRACK_HEIGHT_MIN + 4) next[track.id] = TRACK_HEIGHT_MIN; else delete next[track.id];
                          return next;
                        });
                      }}
                      title="Ziehen: Spurhöhe ändern · Doppelklick: minimieren / zurücksetzen"
                      data-automation-id={`pp.timeline.track.${targetLabel}.resize`}
                    />
                  </div>

                  <div
                    className={`tl-track__lane ${isVideo ? 'tl-track__lane--video' : 'tl-track__lane--audio'}`}
                    style={{ left: `${TRACK_HEADER_WIDTH}px` }}
                    onMouseDown={(event) => handleLaneMouseDown(event, track)}
                  >
                    {trackGaps.map((gap) => {
                      const width = Math.max(16, gap.duration * pxPerSec);
                      const label = gap.suggestedCoverage === 'b-roll'
                        ? 'Need B-roll'
                        : gap.suggestedCoverage === 'alt-angle'
                          ? 'Need alt angle'
                          : 'Need insert';
                      return (
                        <div
                          key={`gap-${track.id}-${gap.start}-${gap.end}`}
                          className={`tl-gap tl-gap--${gap.suggestedCoverage} group/gap`}
                          style={{ left: `${gap.start * pxPerSec}px`, width: `${width}px` }}
                        >
                          <span className="tl-gap__label">{width > 90 ? label : ''}</span>
                          {onMatchGap && width > 110 && (
                            <button
                              type="button"
                              onClick={(event) => { event.stopPropagation(); void onMatchGap(gap); }}
                              className="tl-gap__action opacity-0 group-hover/gap:opacity-100"
                            >
                              Match gap
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {trackClips.map((clip) => {
                      const media = getMediaForItem(clip.mediaId);
                      if (!media) return null;
                      const isSelected = selectedIds.has(clip.id);
                      const isHovered = hoveredClipId === clip.id;
                      const clipWidth = Math.max(4, (clip.end - clip.start) * pxPerSec);
                      const effectCount = getClipEffectLayers(clip).length;
                      const timelineDuration = Math.max(MIN_CLIP_DURATION, clip.end - clip.start);
                      const keyframeMarkers = (clip.keyframes || [])
                        .map((frame) => {
                          const timelineOffset = clipTimelineTimeAtLocal(clip, frame.time) - clip.start;
                          const ratio = timelineOffset / timelineDuration;
                          if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) return null;
                          return { id: frame.id, leftPct: ratio * 100, color: KEYFRAME_MARKER_COLORS[frame.property] || '#94a3b8' };
                        })
                        .filter(Boolean) as Array<{ id: string; leftPct: number; color: string }>;
                      const kind = media.type === 'audio' ? 'audio' : media.type === 'image' ? 'image' : clip.textConfig ? 'title' : 'video';
                      const showLabel = clipWidth > 56;
                      const ramped = hasSpeedRamp(clip);
                      const speedLabel = ramped
                        ? `Ramp Ø${(clip.speed || 1).toFixed(2)}×`
                        : clip.speed && Math.abs(clip.speed - 1) > 0.01 ? `${clip.speed.toFixed(2)}×` : null;
                      // Speed curve over the clip's timeline span (log scale 0.1×–10×).
                      const rampSpark = ramped && clipWidth > 24
                        ? sampleClipSpeedCurve(clip, Math.min(64, Math.max(8, Math.round(clipWidth / 6))))
                          .map((point, index, all) => {
                            const x = (point.t / Math.max(0.001, all[all.length - 1].t)) * 100;
                            const y = 14 - ((Math.log10(point.speed) + 1) / 2) * 14;
                            return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
                          }).join(' ')
                        : null;

                      return (
                        <div
                          key={clip.id}
                          onMouseDown={(e) => { if (e.button === 2) return; handleClipMouseDown(e, clip); }}
                          onContextMenu={(e) => openClipMenu(e, clip)}
                          onMouseEnter={() => setHoveredClipId(clip.id)}
                          onMouseLeave={() => setHoveredClipId((current) => (current === clip.id ? null : current))}
                          onDragOver={(event) => {
                            // getData() is empty during dragover in Chromium; check the advertised types instead.
                            const types = Array.from(event.dataTransfer.types);
                            if (types.includes('application/x-effect-id') || types.includes('application/x-effect-stack-id') || (onDropFx && types.includes(FX_DRAG_TYPE))) {
                              event.preventDefault();
                              event.dataTransfer.dropEffect = 'copy';
                            }
                          }}
                          onDrop={(event) => {
                            const droppedFxId = event.dataTransfer.getData(FX_DRAG_TYPE);
                            if (droppedFxId && onDropFx) {
                              event.preventDefault();
                              event.stopPropagation();
                              onDropFx(clip.id, droppedFxId);
                              onSelectClip(clip.id);
                              onSetActiveTrack(clip.trackId);
                              return;
                            }
                            const droppedEffectId = event.dataTransfer.getData('application/x-effect-id');
                            const droppedStackId = event.dataTransfer.getData('application/x-effect-stack-id');
                            if (!droppedEffectId && !droppedStackId) return;
                            event.preventDefault();
                            event.stopPropagation();
                            if (droppedStackId && onDropEffectStack) {
                              onDropEffectStack(clip.id, droppedStackId);
                              onSelectClip(clip.id);
                              onSetActiveTrack(clip.trackId);
                              return;
                            }
                            if (droppedEffectId && onDropEffect) {
                              onDropEffect(clip.id, droppedEffectId as EffectType);
                              onSelectClip(clip.id);
                              onSetActiveTrack(clip.trackId);
                            }
                          }}
                          style={{ width: `${clipWidth}px`, left: `${clip.start * pxPerSec}px`, height: `${laneHeight}px` }}
                          className={`clip-item tl-clip tl-clip--${kind} ${isSelected ? 'tl-clip--selected' : ''} ${linkedIds.has(clip.id) ? 'tl-clip--linked' : ''} ${track.isLocked ? 'tl-clip--locked' : ''} ${clip.disabled ? 'tl-clip--disabled' : ''} ${laneHeight < 40 ? 'tl-clip--compact' : ''}`}
                          data-automation-id={`pp.timeline.clip.${clip.id}`}
                          title={`${media.name} · ${formatTimecode(clip.start)} → ${formatTimecode(clip.end)}${clip.disabled ? ' · deaktiviert (D)' : ''}`}
                        >
                          <div className="tl-clip__media">
                            {media.type === 'image' ? (
                              <MediaImage item={media} className="w-full h-full object-cover" draggable={false} alt="" />
                            ) : media.type === 'video' ? (
                              <video src={media.url} className="w-full h-full object-cover" muted preload="metadata" />
                            ) : (
                              waveformCache[media.id] && <Waveform data={waveformCache[media.id]} width={clipWidth} height={laneHeight} />
                            )}
                          </div>
                          <div className="tl-clip__scrim" />
                          {rampSpark && (
                            <svg className="clip-ramp-spark" viewBox="0 0 100 14" preserveAspectRatio="none" aria-hidden="true">
                              <path d={rampSpark} />
                            </svg>
                          )}
                          {showLabel && (
                            <div className="tl-clip__label">
                              <span className="tl-clip__name">{clip.textConfig?.content || media.name}</span>
                              <span className="tl-clip__meta">
                                {speedLabel && <span>{speedLabel}</span>}
                                {effectCount > 0 && <span>FX {effectCount}</span>}
                                {(clip.fxStack?.length ?? 0) > 0 && <span className="tl-clip__gpu" title="GPU-Effekte">GPU {clip.fxStack?.length}</span>}
                                {clip.transitionOut && <span>{clip.transitionOut.type} {clip.transitionOut.duration.toFixed(1)}s</span>}
                              </span>
                            </div>
                          )}
                          {keyframeMarkers.map((marker) => (
                            <div key={marker.id} className="tl-clip__keyframe" style={{ left: `${marker.leftPct}%`, background: marker.color }} />
                          ))}
                          {!track.isLocked && trimToolActive && (isSelected || isHovered) && (
                            <>
                              <div className="tl-clip__handle tl-clip__handle--start" onMouseDown={(e) => handleTrimMouseDown(e, clip, 'start')} />
                              <div className="tl-clip__handle tl-clip__handle--end" onMouseDown={(e) => handleTrimMouseDown(e, clip, 'end')} />
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {!hasClips && (
              <div className="tl-empty" style={{ left: `${TRACK_HEADER_WIDTH}px` }}>
                <div className="tl-empty__card">
                  <p className="tl-empty__title">Your sequence is empty</p>
                  <p className="tl-empty__hint">Drag clips from the Browser onto a track, or load a clip into the Source monitor and press Insert.</p>
                </div>
              </div>
            )}
          </div>

          {/* Playhead spanning ruler + tracks */}
          <div className="tl-playhead" style={{ left: `${playheadX}px` }} onMouseDown={handlePlayheadMouseDown}>
            <div className="tl-playhead__hit" />
            <div className="tl-playhead__line" />
          </div>
          {snapLinePosition !== null && (
            <div className="tl-snapline" style={{ left: `${snapLinePosition}px` }} />
          )}
          {marquee && (
            <div
              className="tl-marquee"
              style={{
                left: `${TRACK_HEADER_WIDTH + Math.min(marquee.t0, marquee.t1) * pxPerSec}px`,
                width: `${Math.abs(marquee.t1 - marquee.t0) * pxPerSec}px`,
                top: `${(tracksAreaRef.current?.offsetTop ?? RULER_HEIGHT) + Math.min(marquee.y0, marquee.y1)}px`,
                height: `${Math.abs(marquee.y1 - marquee.y0)}px`,
              }}
              data-automation-id="pp.timeline.marquee"
              aria-hidden
            />
          )}
          {newTrackHint !== 0 && draggingState && (
            <div
              className="tl-newtrack-hint"
              style={{ left: `${TRACK_HEADER_WIDTH}px`, top: `${(tracksAreaRef.current?.offsetTop ?? RULER_HEIGHT) + (newTrackHint < 0 ? 0 : rowLayout.total) - 1}px` }}
              data-automation-id="pp.timeline.new-track-hint"
              aria-hidden
            >
              <span>{newTrackHint < 0 ? 'Neue Videospur' : 'Neue Audiospur'}</span>
            </div>
          )}
          {tool === 'razor' && razorX !== null && (
            <div className="tl-razorline" style={{ left: `${razorX}px`, top: `${RULER_HEIGHT}px` }} aria-hidden />
          )}
        </div>
      </div>

      {clipMenu && (() => {
        const clip = clips.find((entry) => entry.id === clipMenu.clipId);
        if (!clip) return null;
        const inClip = playheadPosition > clip.start + EPSILON && playheadPosition < clip.end - EPSILON;
        const media = getMediaForItem(clip.mediaId);
        const left = Math.min(clipMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 0) - 240);
        const top = Math.min(clipMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 0) - 320);
        const item = (label: string, action: () => void, options?: { disabled?: boolean; danger?: boolean; icon?: React.ReactNode; shortcut?: string }) => (
          <button
            key={label}
            type="button"
            className={`tl-menu__item ${options?.danger ? 'tl-menu__item--danger' : ''}`}
            disabled={options?.disabled}
            onClick={() => { setClipMenu(null); action(); }}
          >
            {options?.icon}
            <span>{label}</span>
            {options?.shortcut && <kbd className="edit-seg__key">{options.shortcut}</kbd>}
          </button>
        );
        if (selectedIds.size > 1 && selectedIds.has(clip.id)) {
          const editable = editableSelection();
          const anyEnabled = editable.some((entry) => !entry.disabled);
          return (
            <div className="tl-menu" style={{ left, top }} onMouseDown={(event) => event.stopPropagation()} role="menu" data-automation-id="pp.timeline.group-menu">
              <div className="tl-menu__title">{selectedIds.size} Clips ausgewählt</div>
              {item('Eine Spur nach oben', () => moveSelectionToNeighbourTrack(-1), { disabled: !editable.length, shortcut: 'Alt+↑' })}
              {item('Eine Spur nach unten', () => moveSelectionToNeighbourTrack(1), { disabled: !editable.length, shortcut: 'Alt+↓' })}
              <div className="tl-menu__sep" />
              {item(anyEnabled ? 'Clips deaktivieren' : 'Clips aktivieren', () => toggleSelectionEnabled(), { disabled: !editable.length, shortcut: 'D' })}
              {item('Duplizieren', () => duplicateSelection(), { disabled: !editable.length, shortcut: 'Ctrl+D' })}
              {item('Kopieren', () => copySelection(), { shortcut: 'Ctrl+C' })}
              {item('Ausschneiden', () => { copySelection(); deleteSelection(false); }, { disabled: !editable.length, shortcut: 'Ctrl+X' })}
              {item('Auswahl aufheben', () => selectClips([], null), { shortcut: 'Ctrl+Shift+A' })}
              <div className="tl-menu__sep" />
              {item('Löschen', () => deleteSelection(false), { danger: true, disabled: !editable.length, icon: <TrashIcon className="w-3.5 h-3.5" />, shortcut: 'Del' })}
              {item('Ripple-Löschen', () => deleteSelection(true), { danger: true, disabled: !editable.length, shortcut: 'Shift+Del' })}
            </div>
          );
        }
        return (
          <div className="tl-menu" style={{ left, top }} onMouseDown={(event) => event.stopPropagation()} role="menu">
            <div className="tl-menu__title">{clip.textConfig?.content || media?.name || 'Clip'}</div>
            {item('Split at playhead', () => onSplitClip(clip.id, playheadPosition), { disabled: !inClip, icon: <ScissorsIcon className="w-3.5 h-3.5" />, shortcut: 'C' })}
            {item('Go to start', () => onPlayheadUpdate(clip.start), { icon: <SkipBackIcon className="w-3.5 h-3.5" /> })}
            {item('Go to end', () => onPlayheadUpdate(clip.end), { icon: <SkipForwardIcon className="w-3.5 h-3.5" /> })}
            {item('Zoom to clip', () => {
              const container = timelineContainerRef.current;
              if (!container) return;
              const available = container.clientWidth - TRACK_HEADER_WIDTH - 48;
              applyZoom(available / Math.max(0.5, clip.end - clip.start));
              requestAnimationFrame(() => { if (timelineContainerRef.current) timelineContainerRef.current.scrollLeft = Math.max(0, clip.start * (available / Math.max(0.5, clip.end - clip.start)) - 24); });
            }, { icon: <FitViewIcon className="w-3.5 h-3.5" /> })}
            <div className="tl-menu__sep" />
            {item(clip.disabled ? 'Clip aktivieren' : 'Clip deaktivieren', () => toggleClipEnabled(clip.id), { disabled: track(clip)?.isLocked, shortcut: 'D' })}
            {(() => {
              const from = track(clip);
              const can = (direction: -1 | 1) =>
                Boolean(from && !from.isLocked && (neighbourTrackId(displayTracks, from.id, direction) || canCreateTrackInDirection(isPro, from.type, direction)));
              return (
                <>
                  {item('Eine Spur nach oben', () => moveClipToNeighbourTrack(clip.id, -1), { disabled: !can(-1), shortcut: 'Alt+↑' })}
                  {item('Eine Spur nach unten', () => moveClipToNeighbourTrack(clip.id, 1), { disabled: !can(1), shortcut: 'Alt+↓' })}
                </>
              );
            })()}
            {item('Duplicate', () => duplicateClip(clip), { disabled: track(clip)?.isLocked, shortcut: 'Ctrl+D' })}
            {item('Copy', () => copyClip(clip), { shortcut: 'Ctrl+C' })}
            {item('Paste at playhead', () => (timelineGroupClipboard?.length ? placeGroupCopies(timelineGroupClipboard, playheadPosition) : pasteClip()), { disabled: !timelineClipboard && !timelineGroupClipboard?.length, shortcut: 'Ctrl+V' })}
            <div className="tl-menu__sep" />
            {item('Clips ab hier auswählen (Spur)', () => selectClips(clipsFrom(clips, clip.start, clip.trackId), clip.id))}
            {item('Clips ab hier auswählen (alle Spuren)', () => selectClips(clipsFrom(clips, clip.start).filter((id) => !lockedTrackIds.has(clips.find((entry) => entry.id === id)?.trackId ?? '')), clip.id))}
            {item('Alle Clips dieser Spur', () => selectClips(clips.filter((entry) => entry.trackId === clip.trackId).map((entry) => entry.id), clip.id))}
            {item('Alle Clips auswählen', () => selectClips(clips.filter((entry) => !lockedTrackIds.has(entry.trackId)).map((entry) => entry.id), clip.id), { shortcut: 'Ctrl+A' })}
            <div className="tl-menu__sep" />
            {onDeleteClip && item('Delete', () => onDeleteClip(), { danger: true, disabled: track(clip)?.isLocked, icon: <TrashIcon className="w-3.5 h-3.5" />, shortcut: 'Del' })}
            {onRippleDeleteClip && item('Ripple delete', () => onRippleDeleteClip(), { danger: true, disabled: track(clip)?.isLocked, shortcut: 'Shift+Del' })}
          </div>
        );
      })()}
    </div>
  );
};

export default Timeline;
