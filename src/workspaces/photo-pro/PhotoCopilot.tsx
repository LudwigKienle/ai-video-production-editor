import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, Mic, Send, Sparkles, Square, Volume2, VolumeX, X } from 'lucide-react';
import { runPhotoCopilot, type CopilotHost, type CopilotStep, type CopilotTurn } from './photoCopilot.ts';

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

/** Reads text aloud with the system voice (macOS: German voices are built in). */
const pickVoice = () => {
  const voices = typeof speechSynthesis !== 'undefined' ? speechSynthesis.getVoices() : [];
  return voices.find((v) => v.lang === 'de-DE' && /premium|enhanced|anna|petra|markus|yannick/i.test(v.name))
    || voices.find((v) => v.lang?.startsWith('de'))
    || null;
};
const speakText = (text: string) => new Promise<void>((resolve) => {
  if (typeof speechSynthesis === 'undefined' || !text.trim()) { resolve(); return; }
  const utterance = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, ''));
  const voice = pickVoice();
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang || 'de-DE';
  utterance.rate = 1.05;
  utterance.onend = () => resolve();
  utterance.onerror = () => resolve();
  speechSynthesis.speak(utterance);
});

const readFlag = (key: string, fallback: boolean) => {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === '1'; } catch { return fallback; }
};
const writeFlag = (key: string, value: boolean) => { try { localStorage.setItem(key, value ? '1' : '0'); } catch { /* ignore */ } };

export type CopilotApi = { run: (text: string) => Promise<{ reply: string; steps: CopilotStep[]; said: string[] }> };

const EXAMPLES = ['Mach den Himmel zu einem dramatischen Sonnenuntergang', 'Entferne die Person links im Hintergrund', 'Gib der Jacke eine dunkelrote Lederoptik'];

const PhotoCopilot: React.FC<{ host: CopilotHost; hasDoc: boolean; onClose: () => void; apiRef?: React.MutableRefObject<CopilotApi | null> }> = ({ host, hasDoc, onClose, apiRef }) => {
  const [text, setText] = useState('');
  const [log, setLog] = useState<LogEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const signalRef = useRef({ cancelled: false });
  const idRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [speak, setSpeak] = useState(() => readFlag('photo_copilot_speak', true));
  const [live, setLive] = useState(() => readFlag('photo_copilot_live', false));
  const [listening, setListening] = useState(false);
  const speakRef = useRef(speak);
  const liveRef = useRef(live);
  speakRef.current = speak;
  liveRef.current = live;
  const historyRef = useRef<CopilotTurn[]>([]);
  const vadRef = useRef<{ stop: (send: boolean) => void } | null>(null);
  const runningRef = useRef(false);

  const push = (entry: Omit<LogEntry, 'id'>) => setLog((prev) => [...prev, { ...entry, id: (idRef.current += 1) }]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [log]);
  useEffect(() => {
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.getVoices();
    return () => {
      recorderRef.current?.stream.getTracks().forEach((t) => t.stop());
      vadRef.current?.stop(false);
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    };
  }, []);

  const say = (value: string) => { if (speakRef.current) void speakText(value); };

  const run = async (request: { text?: string; audio?: { base64: string; mimeType: string } }) => {
    const steps: CopilotStep[] = [];
    const said: string[] = [];
    if (!hasDoc) { const msg = 'Öffne zuerst ein Bild.'; push({ who: 'copilot', text: msg }); say(msg); return { reply: msg, steps, said }; }
    signalRef.current = { cancelled: false };
    setRunning(true);
    runningRef.current = true;
    let reply = '';
    try {
      reply = await runPhotoCopilot(host, request, {
        signal: signalRef.current,
        history: historyRef.current.slice(-8),
        onSay: (value) => { said.push(value); push({ who: 'copilot', text: value }); say(value); },
        onStep: (step: CopilotStep) => { steps.push(step); push({ who: 'step', text: step.ok ? step.label : `${step.label}: ${step.detail}`, ok: step.ok }); },
      });
      push({ who: 'copilot', text: reply });
      historyRef.current.push({ role: 'user', text: request.text?.trim() || '(Sprachauftrag)' }, { role: 'model', text: [...said, reply].join(' ') });
    } catch (error) {
      reply = `Fehler: ${error instanceof Error ? error.message : String(error)}`;
      push({ who: 'copilot', text: reply });
    } finally {
      setRunning(false);
      runningRef.current = false;
    }
    if (speakRef.current) await speakText(reply);
    if (liveRef.current) void startListening();
    return { reply, steps, said };
  };

  useEffect(() => {
    if (!apiRef) return undefined;
    apiRef.current = {
      run: async (value: string) => {
        push({ who: 'you', text: value });
        return run({ text: value });
      },
    };
    return () => { apiRef.current = null; };
  });

  /** Live mode: listen, stop by itself after a pause, send, answer aloud, listen again. */
  const startListening = async () => {
    if (runningRef.current || vadRef.current) return;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      push({ who: 'copilot', text: `Kein Mikrofon: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const audioCtx = new AudioContext();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    audioCtx.createMediaStreamSource(stream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    let heard = false;
    let lastVoice = performance.now();
    const started = performance.now();
    let send = false;
    let timer = 0;
    const finish = (shouldSend: boolean) => {
      send = shouldSend;
      window.clearInterval(timer);
      vadRef.current = null;
      setListening(false);
      if (recorder.state !== 'inactive') recorder.stop();
    };
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      void audioCtx.close();
      if (!send) return;
      push({ who: 'you', text: '🎙 …' });
      try { await run({ audio: await toWav(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })) }); } catch (error) { push({ who: 'copilot', text: `Aufnahme konnte nicht gelesen werden: ${error instanceof Error ? error.message : String(error)}` }); }
    };
    timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / data.length);
      const now = performance.now();
      if (rms > 0.018) { if (!heard && typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); heard = true; lastVoice = now; }
      if (heard && now - lastVoice > 1300) finish(true);
      else if (!heard && now - started > 12000) finish(false);
      else if (now - started > 45000) finish(true);
    }, 80);
    vadRef.current = { stop: finish };
    recorder.start();
    setListening(true);
  };

  const toggleLive = () => {
    const next = !live;
    setLive(next);
    liveRef.current = next;
    writeFlag('photo_copilot_live', next);
    if (next) { if (!speak) { setSpeak(true); speakRef.current = true; writeFlag('photo_copilot_speak', true); } void startListening(); }
    else vadRef.current?.stop(false);
  };

  const toggleSpeak = () => {
    const next = !speak;
    setSpeak(next);
    speakRef.current = next;
    writeFlag('photo_copilot_speak', next);
    if (!next && typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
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
    if (live) { if (vadRef.current) vadRef.current.stop(true); else void startListening(); return; }
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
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
    if (live) return;
    if (!recorderRef.current || recorderRef.current.state === 'inactive') return;
    recorderRef.current.stop();
    setRecording(false);
  };

  return (
    <div className="psx-copilot" onPointerDown={(e) => e.stopPropagation()} data-automation-id="photo.copilot">
      <div className="psx-copilot__head">
        <Sparkles size={14} />
        <strong>Copilot</strong>
        <span className="psx-copilot__sub">{listening ? 'hört zu …' : 'Gemini plant · SAM 3 wählt aus · Bildmodelle füllen'}</span>
        <button type="button" className={`psx-copilot__toggle${live ? ' psx-copilot__toggle--on' : ''}`} onClick={toggleLive} title="Live-Gespräch: freihändig sprechen, er antwortet und hört wieder zu" data-automation-id="photo.copilot.live"><AudioLines size={13} /> Live</button>
        <button type="button" className={`psx-copilot__toggle${speak ? ' psx-copilot__toggle--on' : ''}`} onClick={toggleSpeak} title={speak ? 'Antworten werden vorgelesen' : 'Antworten nur als Text'} aria-label="Sprachausgabe" data-automation-id="photo.copilot.speak">{speak ? <Volume2 size={13} /> : <VolumeX size={13} />}</button>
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
          className={`psx-copilot__mic${recording || listening ? ' psx-copilot__mic--on' : ''}`}
          onPointerDown={() => void startRecording()}
          onPointerUp={stopRecording}
          onPointerLeave={stopRecording}
          disabled={running}
          title={live ? (listening ? 'Jetzt senden' : 'Zuhören starten') : 'Gedrückt halten und sprechen'}
          data-automation-id="photo.copilot.mic"
        >
          <Mic size={14} />
        </button>
        <input
          className="psx-input"
          value={text}
          placeholder={recording || listening ? 'Ich höre zu …' : live ? 'Live: einfach sprechen …' : 'Was soll ich ändern?'}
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
