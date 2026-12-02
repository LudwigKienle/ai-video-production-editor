/**
 * Inspector section for speed ramps: preset buttons, a draggable speed curve over the clip's
 * source window (log scale 0.1×–10×), ease / audio / fit options. Edits are drafted locally
 * while dragging and committed once on release (one undo step).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { TimelineClip } from '../types';
import {
    applySpeedRamp,
    buildSpeedRampPreset,
    clampRampSpeed,
    clipSourceTimeAt,
    normalizeSpeedRamp,
    SPEED_RAMP_MAX_SPEED,
    SPEED_RAMP_MIN_SPEED,
    SPEED_RAMP_PRESETS,
    speedAtSource,
    type SpeedRamp,
    type SpeedRampFit,
} from '../playback/speedRamp';
import './speedRamp.css';

type Props = {
    clip: TimelineClip;
    mediaDuration?: number;
    playheadPosition: number;
    /** Commit: new ramp (null removes it). The parent recomputes timing and ripples. */
    onApply: (ramp: SpeedRamp | null) => void;
};

const W = 280;
const H = 120;
const PAD = 6;
const GRID = [0.25, 0.5, 1, 2, 4];
const LOG_MIN = Math.log10(SPEED_RAMP_MIN_SPEED);
const LOG_MAX = Math.log10(SPEED_RAMP_MAX_SPEED);

const yOf = (speed: number) => PAD + (H - 2 * PAD) * (1 - (Math.log10(speed) - LOG_MIN) / (LOG_MAX - LOG_MIN));
const speedOfY = (y: number) => 10 ** (LOG_MIN + (1 - (y - PAD) / (H - 2 * PAD)) * (LOG_MAX - LOG_MIN));

const SpeedRampEditor: React.FC<Props> = ({ clip, mediaDuration, playheadPosition, onApply }) => {
    const committed = clip.speedRamp ?? null;
    const [draft, setDraft] = useState<SpeedRamp | null>(committed);
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const svgRef = useRef<SVGSVGElement | null>(null);
    useEffect(() => { if (dragIndex === null) setDraft(committed); }, [committed, dragIndex]);

    const sIn = clip.sourceIn ?? 0;
    const sOut = clip.sourceOut ?? sIn + clip.duration;
    const range = Math.max(0.01, sOut - sIn);
    const xOf = (source: number) => PAD + ((source - sIn) / range) * (W - 2 * PAD);
    const sourceOfX = (x: number) => sIn + ((x - PAD) / (W - 2 * PAD)) * range;

    const preview = useMemo(
        () => (draft ? applySpeedRamp(clip, draft, { mediaDuration, fit: draft.fit }) : null),
        [clip, draft, mediaDuration],
    );
    const curvePath = useMemo(() => {
        if (!draft) return '';
        const steps = 96;
        return Array.from({ length: steps + 1 }, (_, i) => {
            const source = sIn + (i / steps) * range;
            return `${i === 0 ? 'M' : 'L'}${xOf(source).toFixed(1)},${yOf(speedAtSource(draft, source)).toFixed(1)}`;
        }).join(' ');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [draft, sIn, range]);

    const playheadInside = playheadPosition >= clip.start && playheadPosition <= clip.end;
    const playheadX = playheadInside ? xOf(clipSourceTimeAt(clip, playheadPosition)) : null;

    const update = (next: Partial<SpeedRamp>) => {
        const base = draft ?? buildSpeedRampPreset('ramp-in', sIn, sOut);
        const merged = normalizeSpeedRamp({ ...base, ...next });
        setDraft(merged);
        return merged;
    };
    const commit = (ramp: SpeedRamp | null) => onApply(ramp);

    const pointerToSvg = (event: React.PointerEvent | React.MouseEvent) => {
        const rect = svgRef.current?.getBoundingClientRect();
        if (!rect) return { x: 0, y: 0 };
        return { x: ((event.clientX - rect.left) / rect.width) * W, y: ((event.clientY - rect.top) / rect.height) * H };
    };

    const onPointDown = (event: React.PointerEvent, index: number) => {
        event.stopPropagation();
        (event.target as Element).setPointerCapture?.(event.pointerId);
        setDragIndex(index);
    };
    const onPointerMove = (event: React.PointerEvent) => {
        if (dragIndex === null || !draft) return;
        const { x, y } = pointerToSvg(event);
        const points = draft.points.map((p) => ({ ...p }));
        const prev = points[dragIndex - 1];
        const next = points[dragIndex + 1];
        let source = Math.min(sOut, Math.max(sIn, sourceOfX(x)));
        if (prev) source = Math.max(source, prev.source + 0.01);
        if (next) source = Math.min(source, next.source - 0.01);
        let speed = clampRampSpeed(speedOfY(y));
        if (Math.abs(Math.log10(speed)) < 0.025) speed = 1; // snap to 100 %
        points[dragIndex] = { source, speed: Math.round(speed * 100) / 100 };
        setDraft({ ...draft, points, preset: 'custom' });
    };
    const onPointerUp = () => {
        if (dragIndex === null) return;
        setDragIndex(null);
        if (draft) commit(draft);
    };
    const onBackgroundDoubleClick = (event: React.MouseEvent) => {
        if (!draft) return;
        const { x, y } = pointerToSvg(event);
        const source = Math.min(sOut, Math.max(sIn, sourceOfX(x)));
        const next = update({ points: [...draft.points, { source, speed: clampRampSpeed(speedOfY(y)) }], preset: 'custom' });
        if (next) commit(next);
    };
    const onPointDoubleClick = (event: React.MouseEvent, index: number) => {
        event.stopPropagation();
        if (!draft || draft.points.length <= 1) return;
        const next = update({ points: draft.points.filter((_, i) => i !== index), preset: 'custom' });
        if (next) commit(next);
    };

    const applyPreset = (id: (typeof SPEED_RAMP_PRESETS)[number]['id']) => {
        const ramp = buildSpeedRampPreset(id, sIn, sOut, {
            ease: draft?.ease ?? 'smooth',
            audio: draft?.audio ?? 'mute',
            fit: draft?.fit ?? 'ripple',
        });
        setDraft(ramp);
        commit(ramp);
    };
    const setOption = (patch: Partial<SpeedRamp>) => {
        const next = update(patch);
        if (next) commit(next);
    };

    const oldLength = clip.end - clip.start;
    const newLength = preview ? preview.end - preview.start : oldLength;
    const visiblePoints = draft?.points
        .map((point, index) => ({ point, index }))
        .filter(({ point }) => point.source >= sIn - 1e-6 && point.source <= sOut + 1e-6) ?? [];

    return (
        <div className="pk-card speed-ramp" data-automation-id="speed-ramp">
            <div className="speed-ramp__head">
                <strong>Speed Ramp</strong>
                {draft
                    ? <button type="button" className="pk-chip" onClick={() => { setDraft(null); commit(null); }} title="Ramp entfernen, Clip wieder 100 %">Entfernen</button>
                    : <span className="pk-hint">Preset wählen oder Kurve anlegen</span>}
            </div>
            <div className="pk-chips speed-ramp__presets">
                {SPEED_RAMP_PRESETS.map((preset) => (
                    <button
                        key={preset.id}
                        type="button"
                        className={`pk-chip ${draft?.preset === preset.id ? 'pk-chip--accent' : ''}`}
                        title={preset.hint}
                        data-automation-id={`speed-ramp-preset-${preset.id}`}
                        onClick={() => applyPreset(preset.id)}
                    >
                        {preset.label}
                    </button>
                ))}
            </div>
            {draft && (
                <>
                    <svg
                        ref={svgRef}
                        className="speed-ramp__graph"
                        viewBox={`0 0 ${W} ${H}`}
                        preserveAspectRatio="none"
                        onPointerMove={onPointerMove}
                        onPointerUp={onPointerUp}
                        onPointerCancel={onPointerUp}
                        onDoubleClick={onBackgroundDoubleClick}
                    >
                        {GRID.map((speed) => (
                            <g key={speed}>
                                <line x1={PAD} x2={W - PAD} y1={yOf(speed)} y2={yOf(speed)} className={speed === 1 ? 'speed-ramp__grid speed-ramp__grid--one' : 'speed-ramp__grid'} />
                                <text x={W - PAD - 2} y={yOf(speed) - 2} className="speed-ramp__label">{speed}×</text>
                            </g>
                        ))}
                        {playheadX !== null && <line x1={playheadX} x2={playheadX} y1={0} y2={H} className="speed-ramp__playhead" />}
                        <path d={curvePath} className="speed-ramp__curve" />
                        {visiblePoints.map(({ point, index }) => (
                            <circle
                                key={index}
                                cx={xOf(point.source)}
                                cy={yOf(point.speed)}
                                r={dragIndex === index ? 5.5 : 4.5}
                                className="speed-ramp__point"
                                onPointerDown={(event) => onPointDown(event, index)}
                                onDoubleClick={(event) => onPointDoubleClick(event, index)}
                            >
                                <title>{`${point.speed.toFixed(2)}× bei ${(point.source - sIn).toFixed(2)} s (Quelle)`}</title>
                            </circle>
                        ))}
                    </svg>
                    <p className="pk-hint">Punkte ziehen · Doppelklick ins Feld = Punkt setzen · Doppelklick auf Punkt = löschen. X = Quellmaterial, Y = Tempo.</p>
                    <div className="speed-ramp__options">
                        <label className="pk-field">
                            <span>Übergang</span>
                            <select value={draft.ease} onChange={(e) => setOption({ ease: e.target.value as SpeedRamp['ease'] })}>
                                <option value="smooth">Weich (Ease)</option>
                                <option value="linear">Linear</option>
                            </select>
                        </label>
                        <label className="pk-field">
                            <span>Ton</span>
                            <select value={draft.audio} onChange={(e) => setOption({ audio: e.target.value as SpeedRamp['audio'] })}>
                                <option value="mute">Stumm (SFX auf eigenen Spuren)</option>
                                <option value="pitch">Mitziehen, Tonhöhe erhalten</option>
                            </select>
                        </label>
                        <label className="pk-field">
                            <span>Länge</span>
                            <select value={draft.fit ?? 'ripple'} onChange={(e) => setOption({ fit: e.target.value as SpeedRampFit })}>
                                <option value="ripple">Ripple (Folgeclips rücken)</option>
                                <option value="keep">Clipdauer beibehalten</option>
                            </select>
                        </label>
                    </div>
                    <p className="pk-hint pk-mono">
                        Auf Timeline {newLength.toFixed(2)} s{Math.abs(newLength - oldLength) > 0.005 ? ` (jetzt ${oldLength.toFixed(2)} s)` : ''} · bei 100 % {range.toFixed(2)} s · Ø {preview?.speed?.toFixed(2) ?? '1.00'}×
                    </p>
                </>
            )}
        </div>
    );
};

export default SpeedRampEditor;
