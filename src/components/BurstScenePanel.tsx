/**
 * Storyboard › "Fill scene with Burst Frame". One frame of the scene (its
 * establishing/first shot, any shot frame or a reference image) becomes a
 * 5-second burst of 20 continuity-locked compositions; the video is split
 * into 20 stills and the user decides which still goes where: fill the
 * scene's empty frames in order, replace a frame explicitly, or create new
 * shots. Nothing is written to the storyboard before "Apply".
 */
import React, { useEffect, useMemo, useState } from 'react';
import type { MediaItem, ReferenceItem, ShotPrompt } from '../types';
import type { BurstLighting, BurstSubjectKind } from '../services/burstFrame';
import { BURST_MODELS, DEFAULT_BURST_MODEL_ID, getBurstModel } from '../services/burstModels';
import { applyBurstStills, defaultBurstSource, sceneCoverageLines, sceneShots, shotFrameUrl, shotHasFrame, type BurstApplyChange, type BurstApplySkip, type BurstAssignment } from '../services/burstStoryboard';
import { cancelBurstJob, markBurstJobApplied, prepareBurstPrompt, startBurstSceneJob, subscribeBurstJobs, type BurstJob } from '../services/burstStoryboardJobs';
import { createBrowserBurstDeps } from '../services/burstStoryboardRuntime';
import { burstModelKeyStatus } from '../services/burstModelRunner';

type Props = {
  sceneNumber: number;
  scenes: Array<{ sceneNumber: number; slugline: string }>;
  onChangeScene: (sceneNumber: number) => void;
  sceneText?: string;
  shotPrompts: ShotPrompt[];
  setShotPrompts: React.Dispatch<React.SetStateAction<ShotPrompt[]>>;
  references: ReferenceItem[];
  addMedia: (items: MediaItem[]) => void;
  analysisReady: boolean;
  formatShotLabel: (shot: ShotPrompt) => string;
  onClose: () => void;
};

type Source = { key: string; label: string; url: string; shot: number | null };
type Target = '' | 'fill' | 'new' | `shot:${number}`;

const SUBJECTS: Array<[BurstSubjectKind, string]> = [
  ['person', 'Person'], ['object', 'Object / product'], ['animal', 'Animal'], ['landscape', 'Landscape'], ['architecture', 'Architecture / room'],
];
const RUNNING = new Set(['analyzing', 'generating', 'splitting']);
const LAST_MODEL_KEY = 'burst_storyboard_model_v1';

const readLastModel = () => {
  try { const id = localStorage.getItem(LAST_MODEL_KEY); return getBurstModel(id)?.id ?? DEFAULT_BURST_MODEL_ID; } catch { return DEFAULT_BURST_MODEL_ID; }
};

const BurstScenePanel: React.FC<Props> = ({ sceneNumber, scenes, onChangeScene, sceneText, shotPrompts, setShotPrompts, references, addMedia, analysisReady, formatShotLabel, onClose }) => {
  const shots = useMemo(() => sceneShots(shotPrompts, sceneNumber), [shotPrompts, sceneNumber]);
  const slugline = scenes.find((scene) => scene.sceneNumber === sceneNumber)?.slugline || shots[0]?.sceneSlugline || `SCENE ${sceneNumber}`;
  const sources = useMemo<Source[]>(() => {
    const fromShots = shots.filter(shotHasFrame).map((shot) => ({ key: `shot-${shot.shot}`, label: `Shot ${formatShotLabel(shot)}`, url: shotFrameUrl(shot)!, shot: shot.shot }));
    const names = new Set(shots.flatMap((shot) => [shot.environment, ...(shot.characters || [])]).filter(Boolean).map((name) => String(name).toLowerCase()));
    const fromRefs = references
      .filter((ref) => ref.imageUrl && (ref.type === 'environment' || names.has(ref.name.toLowerCase())))
      .map((ref) => ({ key: `ref-${ref.id}`, label: `${ref.type === 'environment' ? 'Location' : 'Ref'}: ${ref.name}`, url: ref.imageUrl!, shot: null }));
    return [...fromShots, ...fromRefs];
  }, [shots, references, formatShotLabel]);

  const defaultSource = useMemo(() => defaultBurstSource(shotPrompts, sceneNumber), [shotPrompts, sceneNumber]);
  const [sourceKey, setSourceKey] = useState<string>('');
  useEffect(() => { setSourceKey(defaultSource ? `shot-${defaultSource.shot}` : sources[0]?.key ?? ''); }, [sceneNumber]); // eslint-disable-line react-hooks/exhaustive-deps
  const source = sources.find((entry) => entry.key === sourceKey) ?? null;
  const [sourceSize, setSourceSize] = useState<{ width?: number; height?: number }>({});
  useEffect(() => {
    if (!source?.url) { setSourceSize({}); return; }
    let alive = true;
    const img = new Image();
    img.onload = () => { if (alive) setSourceSize({ width: img.naturalWidth, height: img.naturalHeight }); };
    img.onerror = () => { if (alive) setSourceSize({}); };
    img.src = source.url;
    return () => { alive = false; };
  }, [source?.url]);

  const [modelId, setModelId] = useState(readLastModel);
  const [analyze, setAnalyze] = useState(analysisReady);
  const [subjectKind, setSubjectKind] = useState<BurstSubjectKind>('person');
  const [lighting, setLighting] = useState<BurstLighting>('continuous');
  const [continuity, setContinuity] = useState('');
  const [editPrompt, setEditPrompt] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [jobs, setJobs] = useState<BurstJob[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  const [targets, setTargets] = useState<Record<number, Target>>({});
  const [result, setResult] = useState<{ changes: BurstApplyChange[]; skipped: BurstApplySkip[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => subscribeBurstJobs(setJobs), []);
  const sceneJobs = jobs.filter((job) => job.sceneNumber === sceneNumber);
  const job = (jobId ? jobs.find((entry) => entry.id === jobId) : null) ?? sceneJobs[0] ?? null;
  useEffect(() => { setTargets({}); setResult(null); }, [job?.id]);

  const model = getBurstModel(modelId)!;
  const keyStatus = burstModelKeyStatus(model);
  const planned = useMemo(() => sceneCoverageLines(shotPrompts, sceneNumber, source?.shot ?? null), [shotPrompts, sceneNumber, source?.shot]);
  const preview = useMemo(() => {
    try {
      return prepareBurstPrompt({ sceneNumber, modelId, plannedLines: planned, subjectKind, lighting, continuity: continuity.trim() || undefined, promptOverride: editPrompt ? promptText : undefined, ...sourceSize });
    } catch {
      return null;
    }
  }, [sceneNumber, modelId, planned, subjectKind, lighting, continuity, editPrompt, promptText, sourceSize]);

  const running = Boolean(job && RUNNING.has(job.status));
  const emptyShots = shots.filter((shot) => !shotHasFrame(shot));

  const start = () => {
    setError(null);
    if (!source) { setError('Pick a source frame first.'); return; }
    try {
      try { localStorage.setItem(LAST_MODEL_KEY, modelId); } catch { /* ignore */ }
      const started = startBurstSceneJob({
        sceneNumber,
        sceneSlugline: slugline,
        sceneText,
        sourceShot: source.shot,
        sourceUrl: source.url,
        modelId,
        plannedLines: planned,
        subjectKind,
        lighting,
        continuity: continuity.trim() || undefined,
        analyze: analyze && analysisReady,
        promptOverride: editPrompt ? promptText : undefined,
      }, createBrowserBurstDeps(addMedia));
      setJobId(started.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const suggest = () => {
    if (!job) return;
    // The shot list follows the scene order: still 1 = start frame, stills 2… = planned shots.
    const next: Record<number, Target> = {};
    const order = shots.filter((shot) => shot.shot !== job.sourceShot);
    order.forEach((shot, i) => {
      const still = i + 2;
      if (still <= job.stills.length && !shotHasFrame(shot)) next[still] = `shot:${shot.shot}`;
    });
    setTargets(next);
  };

  const apply = () => {
    if (!job) return;
    const assignments: BurstAssignment[] = [];
    const fillEmpty: number[] = [];
    const createShots: number[] = [];
    for (const still of job.stills) {
      const target = targets[still.index] || '';
      if (target === 'fill') fillEmpty.push(still.index);
      else if (target === 'new') createShots.push(still.index);
      else if (target.startsWith('shot:')) {
        const shot = Number(target.slice(5));
        const existing = shotPrompts.find((entry) => entry.shot === shot);
        assignments.push({ still: still.index, shot, replace: Boolean(existing && shotHasFrame(existing)) });
      }
    }
    try {
      const out = applyBurstStills(shotPrompts, sceneNumber, job.stills, { assignments, fillEmpty, createShots }, { modelLabel: job.modelLabel, sourceShot: job.sourceShot, jobId: job.id });
      if (out.changes.length) {
        setShotPrompts(out.shotPrompts);
        markBurstJobApplied(job.id);
        setTargets({});
      }
      setResult({ changes: out.changes, skipped: out.skipped });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const chosen = Object.values(targets).filter(Boolean).length;
  const replacing = Object.values(targets).filter((target) => {
    if (!target.startsWith('shot:')) return false;
    const shot = shotPrompts.find((entry) => entry.shot === Number(target.slice(5)));
    return Boolean(shot && shotHasFrame(shot));
  }).length;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-6" data-automation-id="burst-scene.panel">
      <div className="bg-gray-900 border border-gray-700 rounded-2xl shadow-2xl w-full max-w-6xl max-h-[92vh] overflow-hidden flex flex-col">
        <div className="p-4 border-b border-gray-800 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-lg font-bold text-white">Fill scene with Burst Frame</h3>
            <p className="text-xs text-gray-400">One frame → 20 still compositions with hard cuts (same subject, set and light; only the camera changes). You choose which stills go into the storyboard.</p>
          </div>
          <div className="flex items-center gap-3">
            <select className="bg-gray-800 text-white text-xs font-bold py-1 px-2 rounded" value={sceneNumber} onChange={(e) => onChangeScene(Number(e.target.value))} data-automation-id="burst-scene.scene">
              {scenes.map((scene) => <option key={scene.sceneNumber} value={scene.sceneNumber}>Scene {scene.sceneNumber} · {scene.slugline}</option>)}
            </select>
            <button onClick={onClose} className="text-gray-400 hover:text-white text-xl font-bold" aria-label="Close">&times;</button>
          </div>
        </div>

        <div className="overflow-auto p-4 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] gap-4">
          <section className="space-y-4">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-gray-500 mb-2">Source frame</div>
              {sources.length === 0 ? (
                <p className="text-xs text-amber-300">No shot of this scene has a frame yet. Generate the establishing frame first (or add a location reference).</p>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {sources.map((entry) => (
                    <button key={entry.key} type="button" onClick={() => setSourceKey(entry.key)} className={`rounded-lg overflow-hidden border text-left ${entry.key === sourceKey ? 'border-indigo-400 ring-2 ring-indigo-500/40' : 'border-gray-700 hover:border-gray-500'}`} data-automation-id={`burst-scene.source.${entry.key}`}>
                      <img src={entry.url} alt="" className="w-full aspect-video object-cover bg-black" />
                      <span className="block px-1.5 py-1 text-[10px] text-gray-300 truncate">{entry.label}{defaultSource && entry.shot === defaultSource.shot ? ' · default' : ''}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <label className="block text-[10px] uppercase tracking-wide text-gray-500">
              Video model (start frame)
              <select className="mt-1 w-full bg-gray-800 text-white text-xs py-1.5 px-2 rounded normal-case" value={modelId} onChange={(e) => setModelId(e.target.value)} disabled={running} data-automation-id="burst-scene.model">
                {BURST_MODELS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </select>
            </label>
            {preview && (
              <p className="text-[11px] text-gray-400" data-automation-id="burst-scene.settings">
                {preview.params.durationSeconds} s · 20 shots · {Number(preview.params.secondsPerShot.toFixed(3))} s each · audio off · {preview.params.aspectRatio}
                {preview.params.promptLimit ? ` · prompt ≤ ${preview.params.promptLimit} characters` : ''}
                {preview.params.estimatedUsd ? ` · about $${preview.params.estimatedUsd.toFixed(2)}` : ''}
              </p>
            )}
            {model.note && <p className="text-[11px] text-gray-500">{model.note}</p>}
            {!keyStatus.ready && <p className="text-[11px] text-amber-300">{keyStatus.hint}</p>}

            <div className="grid grid-cols-2 gap-2 text-[10px] uppercase tracking-wide text-gray-500">
              <label>Subject
                <select className="mt-1 w-full bg-gray-800 text-white text-xs py-1 px-2 rounded normal-case" value={subjectKind} onChange={(e) => setSubjectKind(e.target.value as BurstSubjectKind)}>
                  {SUBJECTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label>Light
                <select className="mt-1 w-full bg-gray-800 text-white text-xs py-1 px-2 rounded normal-case" value={lighting} onChange={(e) => setLighting(e.target.value as BurstLighting)}>
                  <option value="continuous">Same as source</option>
                  <option value="time-of-day">Time-of-day variants (18–20)</option>
                </select>
              </label>
            </div>
            <label className="flex items-center gap-2 text-xs text-gray-300">
              <input type="checkbox" checked={analyze && analysisReady} disabled={!analysisReady || Boolean(continuity.trim())} onChange={(e) => setAnalyze(e.target.checked)} />
              Describe the source with Gemini first (continuity, style, 20 setups for this scene){!analysisReady ? ' · needs a Gemini key' : ''}
            </label>
            <label className="block text-[10px] uppercase tracking-wide text-gray-500">
              Continuity (optional, skips the analysis)
              <textarea className="mt-1 w-full h-16 bg-gray-950 border border-gray-700 rounded-lg p-2 text-xs text-gray-200 normal-case" value={continuity} onChange={(e) => setContinuity(e.target.value)} placeholder="e.g. woman in a red wool coat at a kitchen table, mug in front of her, pendant lamp above" />
            </label>

            <details className="text-xs text-gray-400">
              <summary className="cursor-pointer">Planned coverage of this scene ({planned.length + 1} of 20 setups)</summary>
              <ol className="mt-2 list-decimal pl-5 space-y-0.5">
                <li>View matching the source frame</li>
                {planned.map((line, i) => <li key={i}>{line}</li>)}
              </ol>
              <p className="mt-1 text-gray-500">The remaining setups add establishing, medium, close-up, reverse and insert coverage.</p>
            </details>
            <details className="text-xs text-gray-400" open={editPrompt}>
              <summary className="cursor-pointer">Prompt preview{preview ? ` · ${preview.prompt.length} characters` : ''}</summary>
              <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={editPrompt} onChange={(e) => { setEditPrompt(e.target.checked); if (e.target.checked && preview) setPromptText(preview.prompt); }} /> Edit by hand (sent verbatim)</label>
              {editPrompt
                ? <textarea className="mt-2 w-full h-56 bg-gray-950 border border-gray-700 rounded-lg p-2 text-[11px] font-mono text-gray-200" value={promptText} onChange={(e) => setPromptText(e.target.value)} />
                : <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap bg-gray-950 border border-gray-800 rounded-lg p-2 text-[11px] text-gray-300">{preview?.prompt}</pre>}
              {preview && (
                <p className={`mt-1 ${preview.check.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {preview.check.ok ? 'Prompt check ok.' : `Prompt check: ${preview.check.problems.join(' ')}`}
                  {!editPrompt && analyze && analysisReady && !continuity.trim() ? ' Continuity and setups are filled in by the analysis.' : ''}
                </p>
              )}
            </details>

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="app-button app-primary" disabled={!source || running || !keyStatus.ready} onClick={start} data-automation-id="burst-scene.generate">
                {running ? 'Running…' : 'Generate burst (spends credits)'}
              </button>
              {running && job && <button type="button" className="app-button app-secondary" onClick={() => cancelBurstJob(job.id)} data-automation-id="burst-scene.cancel">Cancel</button>}
            </div>
            {error && <p className="text-xs text-red-300">{error}</p>}
          </section>

          <section className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[10px] uppercase tracking-wide text-gray-500">Burst stills</div>
              {sceneJobs.length > 1 && (
                <select className="bg-gray-800 text-white text-xs py-1 px-2 rounded" value={job?.id ?? ''} onChange={(e) => setJobId(e.target.value)}>
                  {sceneJobs.map((entry) => <option key={entry.id} value={entry.id}>{new Date(entry.createdAt).toLocaleTimeString()} · {entry.modelLabel} · {entry.status}</option>)}
                </select>
              )}
            </div>
            {!job && <p className="text-sm text-gray-500">No burst for this scene yet. Pick a source frame and a model, then generate.</p>}
            {job && (
              <div className={`text-xs ${job.status === 'failed' ? 'text-red-300' : job.status === 'ready' ? 'text-emerald-300' : 'text-gray-300'}`} data-automation-id="burst-scene.status">
                {job.message}
                {job.warnings.map((warning, i) => <div key={i} className="text-amber-300">{warning}</div>)}
              </div>
            )}
            {job?.status === 'ready' && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <button type="button" className="app-button app-secondary text-xs" onClick={suggest} disabled={!emptyShots.length} title="Stills 2… follow the scene's shot order">Suggest: empty frames in scene order</button>
                  <button type="button" className="app-button app-secondary text-xs" onClick={() => setTargets({})} disabled={!chosen}>Clear choice</button>
                  <span className="text-gray-400">{emptyShots.length} empty frame{emptyShots.length === 1 ? '' : 's'} in this scene</span>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2" data-automation-id="burst-scene.stills">
                  {job.stills.map((still) => {
                    const target = targets[still.index] || '';
                    return (
                      <div key={still.index} className={`rounded-lg overflow-hidden border ${target ? 'border-indigo-400' : 'border-gray-700'} bg-gray-950`}>
                        <img src={still.url} alt={still.label} title={still.line} className="w-full aspect-video object-cover bg-black" />
                        <div className="p-1.5 space-y-1">
                          <div className="text-[10px] text-gray-300 truncate" title={still.line}>{still.label}</div>
                          <select className="w-full bg-gray-800 text-white text-[10px] py-0.5 px-1 rounded" value={target} onChange={(e) => setTargets((prev) => ({ ...prev, [still.index]: e.target.value as Target }))} data-automation-id={`burst-scene.target.${still.index}`}>
                            <option value="">Not used</option>
                            <option value="fill">Next empty frame</option>
                            <option value="new">New shot</option>
                            {shots.map((shot) => (
                              <option key={shot.shot} value={`shot:${shot.shot}`}>
                                Shot {formatShotLabel(shot)}{shotHasFrame(shot) ? ' · replace frame' : ' · empty'}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" className="app-button app-primary" disabled={!chosen} onClick={apply} data-automation-id="burst-scene.apply">Apply {chosen || ''} to storyboard</button>
                  {replacing > 0 && <span className="text-xs text-amber-300">{replacing} existing frame{replacing === 1 ? '' : 's'} will be replaced (kept as a version).</span>}
                </div>
              </>
            )}
            {result && (
              <div className="text-xs text-gray-300 space-y-0.5" data-automation-id="burst-scene.result">
                {result.changes.map((change, i) => (
                  <div key={i}>
                    {change.kind === 'created' ? `New shot ${change.shot} from still ${change.still} (${change.label})` : `${change.kind === 'replaced' ? 'Replaced' : 'Filled'} shot ${change.shot} with still ${change.still}`}
                  </div>
                ))}
                {result.skipped.map((skip, i) => <div key={`s${i}`} className="text-amber-300">Still {skip.still}{skip.shot ? ` → shot ${skip.shot}` : ''}: {skip.reason}</div>)}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

export default BurstScenePanel;
