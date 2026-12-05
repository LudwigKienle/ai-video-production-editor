/**
 * "Lernen" tab of the Nuke Properties Bin: practical compositing exercises.
 * Each exercise loads a start comp (a new composition, the user's comps are
 * never touched), explains goal, theory and steps, checks the user's graph by
 * rendering it with the float evaluator, and can load the solution as a
 * separate comp for comparison.
 */
import React, { useEffect, useState } from 'react';
import type { Composition } from '../fusion-shared/compModel';
import { NK_EXERCISES, checkExercise, exerciseOf, getExercise, withExerciseTag, type CheckResult, type NkExercise } from '../fusion-shared/nk/exercises';

type Props = {
  comp: Composition;
  onAddComp?(next: Composition): void;
};

const fresh = (ex: NkExercise, built: Composition, suffix: string): Composition =>
  withExerciseTag({ ...built, id: `nk-ex-${ex.id}-${suffix}-${Date.now().toString(36)}` }, ex.id);

const NukeLearnPanel: React.FC<Props> = ({ comp, onAddComp }) => {
  const tagged = exerciseOf(comp);
  const [selectedId, setSelectedId] = useState<string>(tagged?.id ?? NK_EXERCISES[0].id);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const ex = getExercise(selectedId) ?? NK_EXERCISES[0];

  // Follow the active comp when it belongs to an exercise.
  useEffect(() => {
    if (tagged) setSelectedId(tagged.id);
    setResult(null);
  }, [comp.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const isOwnComp = tagged?.id === ex.id;

  return (
    <div className="nk-learn" data-automation-id="nuke-learn">
      <label className="nk-learn__pick">
        <span>Übung</span>
        <select
          value={ex.id}
          onChange={(event) => {
            setSelectedId(event.target.value);
            setResult(null);
          }}
          data-automation-id="nuke-learn-select"
        >
          {NK_EXERCISES.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.title}
            </option>
          ))}
        </select>
      </label>
      <div className="nk-learn__meta">
        <span className={`nk-learn__level nk-learn__level--${ex.level}`}>{ex.level}</span>
        {isOwnComp ? <span className="nk-learn__state">aktive Komposition</span> : <span className="nk-learn__state">noch nicht geladen</span>}
      </div>
      <h4 className="nk-learn__title">{ex.title}</h4>
      <p className="nk-learn__goal">{ex.goal}</p>
      <details className="nk-learn__theory" open>
        <summary>Warum?</summary>
        <p>{ex.theory}</p>
      </details>
      <ol className="nk-learn__steps">
        {ex.steps.map((step, index) => (
          <li key={index}>{step}</li>
        ))}
      </ol>
      <div className="nk-learn__actions">
        <button type="button" className="nk-btn" disabled={!onAddComp} onClick={() => onAddComp?.(fresh(ex, ex.build(), 'start'))} title="Startgraph als neue Komposition anlegen" data-automation-id="nuke-learn-load">
          Übung laden
        </button>
        <button
          type="button"
          className="nk-btn nk-btn--on"
          onClick={() => {
            setResult(checkExercise(ex, comp));
            setShowDetails(false);
          }}
          title="Prüft die aktive Komposition"
          data-automation-id="nuke-learn-check"
        >
          Prüfen
        </button>
        <button type="button" className="nk-btn" disabled={!onAddComp} onClick={() => onAddComp?.(fresh(ex, { ...ex.solution(), name: `${ex.title.split('·')[0].trim()} · Lösung` }, 'solution'))} title="Lösung als eigene Komposition anlegen" data-automation-id="nuke-learn-solution">
          Lösung zeigen
        </button>
      </div>
      {!isOwnComp && result === null && <p className="pe-hint">Tipp: „Übung laden“ legt eine neue Komposition an – deine eigenen Kompositionen bleiben unverändert.</p>}
      {result && (
        <div className={`nk-learn__result ${result.ok ? 'nk-learn__result--ok' : 'nk-learn__result--fail'}`} data-automation-id="nuke-learn-result" role="status">
          <strong>{result.ok ? '✓ Geschafft' : '✗ Noch nicht'}</strong>
          <span>{result.message}</span>
          {!result.ok && <em>Hinweis: {ex.hint}</em>}
          {result.details.length > 0 && (
            <button type="button" className="nk-learn__more" onClick={() => setShowDetails(!showDetails)} data-automation-id="nuke-learn-details">
              {showDetails ? 'Messwerte ausblenden' : 'Messwerte zeigen'}
            </button>
          )}
          {showDetails && (
            <ul className="nk-learn__details">
              {result.details.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};

export default NukeLearnPanel;
