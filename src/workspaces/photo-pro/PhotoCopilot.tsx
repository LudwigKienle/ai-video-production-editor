import React, { useEffect, useRef, useState } from 'react';
import { Mic, Send, Sparkles, Square, X } from 'lucide-react';
import { runPhotoCopilot, type CopilotHost, type CopilotStep } from './photoCopilot.ts';

/**
 * Photo Copilot panel: hold the mic (or type), the agent plans with Gemini and runs
 * the editor — SAM 3 selects, the selection brush paints, image models fill.
 */

type LogEntry = { id: number; who: 'you' | 'copilot' | 'step'; text: string; ok?: boolean };

/** Records the microphone and returns 16 kHz mono WAV (base64). */
const encodeWav = (samples: Float32Array, sampleRate: number) => {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

const toWav = async (blob: Blob) => {
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return { base64: encodeWav(rendered.getChannelData(0), rate), mimeType: 'audio/wav' };
  } finally {
    void ctx.close();
  }
};

const EXAMPLES = ['Mach den Himmel zu einem dramatischen Sonnenuntergang', 'Entferne die Person links im Hintergrund', 'Gib der Jacke eine dunkelrote Lederoptik'];

const PhotoCopilot: React.FC<{ host: CopilotHost; hasDoc: boolean; onClose: () => void }> = ({ host, hasDoc, onClose }) => {
  const [text, setText] = useState('');
  const [log, setLog] = useState<LogEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const signalRef = useRef({ cancelled: false });
  const idRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const push = (entry: Omit<LogEntry, 'id'>) => setLog((prev) => [...prev, { ...entry, id: (idRef.current += 1) }]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [log]);
  useEffect(() => () => { recorderRef.current?.stream.getTracks().forEach((t) => t.stop()); }, []);

  const run = async (request: { text?: string; audio?: { base64: string; mimeType: string } }) => {
    if (!hasDoc) { push({ who: 'copilot', text: 'Öffne zuerst ein Bild.' }); return; }
    signalRef.current = { cancelled: false };
    setRunning(true);
    try {
      const reply = await runPhotoCopilot(host, request, {
        signal: signalRef.current,
        onStep: (step: CopilotStep) => push({ who: 'step', text: step.ok ? step.label : `${step.label}: ${step.detail}`, ok: step.ok }),
      });
      push({ who: 'copilot', text: reply });
    } catch (error) {
      push({ who: 'copilot', text: `Fehler: ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      setRunning(false);
    }
  };

  const sendText = () => {
    const value = text.trim();
    if (!value || running) return;
    push({ who: 'you', text: value });
    setText('');
    void run({ text: value });
  };

  const startRecording = async () => {
    if (running || recording) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 2000) { push({ who: 'copilot', text: 'Zu kurz – halte die Taste, während du sprichst.' }); return; }
        push({ who: 'you', text: '🎙 Sprachauftrag' });
        try { await run({ audio: await toWav(blob) }); } catch (error) { push({ who: 'copilot', text: `Aufnahme konnte nicht gelesen werden: ${error instanceof Error ? error.message : String(error)}` }); }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (error) {
      push({ who: 'copilot', text: `Kein Mikrofon: ${error instanceof Error ? error.message : String(error)}` });
    }
  };

  const stopRecording = () => {
    if (!recorderRef.current || recorderRef.current.state === 'inactive') return;
    recorderRef.current.stop();
    setRecording(false);
  };

  return (
    <div className="psx-copilot" onPointerDown={(e) => e.stopPropagation()} data-automation-id="photo.copilot">
      <div className="psx-copilot__head">
        <Sparkles size={14} />
        <strong>Copilot</strong>
        <span className="psx-copilot__sub">Gemini plant · SAM 3 wählt aus · Bildmodelle füllen</span>
        <button type="button" className="psx-copilot__close" onClick={onClose} aria-label="Copilot schließen"><X size={14} /></button>
      </div>
      <div className="psx-copilot__log" ref={listRef}>
        {log.length === 0 && (
          <div className="psx-copilot__empty">
            Sag oder schreib, was sich ändern soll. Ich wähle die Stelle selbst aus, male sie lila und fülle sie mit dem passenden Modell.
            {EXAMPLES.map((example) => (
              <button key={example} type="button" className="psx-copilot__example" onClick={() => { setText(example); }}>{example}</button>
            ))}
          </div>
        )}
        {log.map((entry) => (
          <div key={entry.id} className={`psx-copilot__msg psx-copilot__msg--${entry.who}${entry.ok === false ? ' psx-copilot__msg--error' : ''}`}>{entry.who === 'step' ? `→ ${entry.text}` : entry.text}</div>
        ))}
        {running && <div className="psx-copilot__msg psx-copilot__msg--step"><span className="psx-spinner" /> arbeitet …</div>}
      </div>
      <div className="psx-copilot__input">
        <button
          type="button"
          className={`psx-copilot__mic${recording ? ' psx-copilot__mic--on' : ''}`}
          onPointerDown={() => void startRecording()}
          onPointerUp={stopRecording}
          onPointerLeave={stopRecording}
          disabled={running}
          title="Gedrückt halten und sprechen"
          data-automation-id="photo.copilot.mic"
        >
          <Mic size={14} />
        </button>
        <input
          className="psx-input"
          value={text}
          placeholder={recording ? 'Ich höre zu …' : 'Was soll ich ändern?'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') sendText(); }}
          disabled={running}
          data-automation-id="photo.copilot.text"
        />
        {running ? (
          <button type="button" className="psx-btn" onClick={() => { signalRef.current.cancelled = true; }} title="Nach dem aktuellen Schritt stoppen"><Square size={12} /></button>
        ) : (
          <button type="button" className="psx-btn psx-btn--primary" onClick={sendText} disabled={!text.trim()} data-automation-id="photo.copilot.send"><Send size={12} /></button>
        )}
      </div>
    </div>
  );
};

export default PhotoCopilot;
