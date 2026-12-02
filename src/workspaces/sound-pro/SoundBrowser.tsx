import React, { useMemo, useState } from 'react';
import type { MediaItem, RecentProject, ReferenceItem, ShotPrompt, TimelineClip } from '../../types';
import AudioMasteringPanel, { type AudioMasteringSourceOption } from '../../components/AudioMasteringPanel';
import { AudioIcon, MusicNoteIcon, SparklesIcon, AddIcon, SearchIcon, PlayIcon } from '../../components/icons';
import { generateSpeechWithElevenLabs } from '../../services/elevenLabsService';
import {
  generateMusicWithLyria2,
  generateSpeechWithMinimax,
  separateAudioWithDemucs,
} from '../../services/replicateService';
import { generateMusicWithSonauto, hasSonautoApiKey } from '../../services/sonautoService';
import { SAM_AUDIO_PRESETS, generateSfxWithMirelo, hasFalAudioAccess, separateAudioWithSamAudio } from '../../services/falAudioService';
import type { SamAudioPresetId } from '../../services/falAudioHelpers';
import { fileToBase64, getBase64FromUrl } from '../../utils/helpers';
import type { LibraryAsset } from '../../hooks/useLibraryAssets';
import { formatTimecode } from '../../utils/timecode';

/**
 * Sound browser: AI generation (voice, music, SFX incl. Mirelo video-to-audio,
 * stems incl. SAM Audio prompt separation), project and library
 * audio, and mastering. Moved unchanged in behaviour from the former Sound page;
 * shared by all three sound views.
 */

export interface SoundBrowserProps {
  mediaItems: MediaItem[];
  selectedClip: TimelineClip | null;
  onAddGeneratedMedia: (item: MediaItem) => void;
  onAddToTimeline?: (item: MediaItem) => void;
  apiKeyReady?: boolean;
  references?: ReferenceItem[];
  shotPrompts?: ShotPrompt[];
  recentProjects?: RecentProject[];
  currentProjectName?: string | null;
  currentProjectPath?: string | null;
  library: { assets: LibraryAsset[]; isLoading: boolean; error: string | null };
}

type VoiceProvider = 'elevenlabs' | 'minimax';
type MusicProvider = 'lyria2' | 'sonauto-v3';
type BrowserTab = 'generate' | 'library' | 'master';
type GenerateTool = 'voice' | 'music' | 'sfx' | 'stems';
type SfxModel = 'lyria2' | 'mirelo';
type StemModel = 'demucs' | 'sam-audio';
type SamPreset = SamAudioPresetId | 'custom';

const GENERATE_TOOLS: Array<{ id: GenerateTool; label: string }> = [
  { id: 'voice', label: 'Stimme' },
  { id: 'music', label: 'Musik' },
  { id: 'sfx', label: 'SFX' },
  { id: 'stems', label: 'Stems' },
];


const SoundBrowser: React.FC<SoundBrowserProps> = (props) => {
  const {
    onAddGeneratedMedia,
    onAddToTimeline,
    apiKeyReady,
    mediaItems,
    selectedClip,
    currentProjectPath,
    library,
  } = props;

  const [browserTab, setBrowserTab] = useState<BrowserTab>('generate');
  const [generateTool, setGenerateTool] = useState<GenerateTool>('voice');

  const [voiceProvider, setVoiceProvider] = useState<VoiceProvider>('elevenlabs');
  const [voiceText, setVoiceText] = useState('');
  const [voiceId, setVoiceId] = useState('JBFqnCBsd6RMkjVDRZzb');
  const [voiceModelId, setVoiceModelId] = useState('eleven_v4');
  const [voiceOutputFormat, setVoiceOutputFormat] = useState('mp3_44100_128');
  const [minimaxVoice, setMinimaxVoice] = useState('');
  const [minimaxSpeed, setMinimaxSpeed] = useState(1);

  const [musicPrompt, setMusicPrompt] = useState('');
  const [musicDuration, setMusicDuration] = useState(20);
  const [musicProvider, setMusicProvider] = useState<MusicProvider>('lyria2');
  const [sonautoInstrumental, setSonautoInstrumental] = useState(true);
  const [sfxPrompt, setSfxPrompt] = useState('');
  const [sfxDuration, setSfxDuration] = useState(6);
  const [sfxModel, setSfxModel] = useState<SfxModel>('lyria2');
  const [mireloFile, setMireloFile] = useState<File | null>(null);
  const [mireloUrl, setMireloUrl] = useState('');
  const [mireloSourceName, setMireloSourceName] = useState('');
  const [mireloStart, setMireloStart] = useState(0);
  const [mireloDuration, setMireloDuration] = useState(10);
  const [mireloSamples, setMireloSamples] = useState(2);

  const [demucsFile, setDemucsFile] = useState<File | null>(null);
  const [demucsUrl, setDemucsUrl] = useState('');
  const [stemModel, setStemModel] = useState<StemModel>('demucs');
  const [samPreset, setSamPreset] = useState<SamPreset>('music');
  const [samCustomPrompt, setSamCustomPrompt] = useState('');
  const [samIncludeResidual, setSamIncludeResidual] = useState(true);
  const [samAcceleration, setSamAcceleration] = useState<'fast' | 'balanced' | 'quality'>('balanced');
  const [librarySearch, setLibrarySearch] = useState('');
  const [placeOnTimeline, setPlaceOnTimeline] = useState(true);

  const [isRunning, setIsRunning] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [generated, setGenerated] = useState<MediaItem[]>([]);

  // loaded once by the Sound page (also serves the MCP tool sound_library_list)
  const { assets: libraryAssets, isLoading: libraryLoading, error: libraryError } = library;

  /* Library + mastering sources */
  const filteredLibraryAudio = useMemo(() => {
    const term = librarySearch.trim().toLowerCase();
    return libraryAssets.filter((asset) => {
      if (asset.kind !== 'audio' || !asset.url) return false;
      if (!term) return true;
      return asset.name.toLowerCase().includes(term) || asset.projectName.toLowerCase().includes(term);
    });
  }, [libraryAssets, librarySearch]);

  const projectAudio = useMemo(() => {
    const seen = new Set<string>();
    return [...generated, ...mediaItems.filter((item) => item.type === 'audio')].filter((item) => {
      if (!item.url || seen.has(item.url)) return false;
      seen.add(item.url);
      return true;
    });
  }, [generated, mediaItems]);

  const masteringAudioSources = useMemo<AudioMasteringSourceOption[]>(() => {
    const seen = new Set<string>();
    const sources: AudioMasteringSourceOption[] = [];
    projectAudio.forEach((item, index) => {
      if (seen.has(item.url)) return;
      seen.add(item.url);
      const detail = item.generatedBy || (item.source === 'generated' ? 'Generated audio' : 'Project audio');
      sources.push({ id: `project:${item.id || index}`, name: item.name || `Project audio ${index + 1}`, url: item.url, duration: item.duration, label: `${item.name || `Project audio ${index + 1}`} • ${detail}` });
    });
    libraryAssets.filter((asset) => asset.kind === 'audio' && asset.url).forEach((asset) => {
      if (!asset.url || seen.has(asset.url)) return;
      seen.add(asset.url);
      sources.push({ id: `library:${asset.id}`, name: asset.name, url: asset.url, duration: asset.duration, label: `${asset.name} • Library / ${asset.projectName}` });
    });
    return sources;
  }, [projectAudio, libraryAssets]);

  /* Generation handlers (unchanged behaviour, plus optional placement on the timeline) */
  const handleAddGenerated = (item: MediaItem, label?: string) => {
    const itemWithMeta = { ...item, generatedBy: label || item.generatedBy };
    if (placeOnTimeline && onAddToTimeline) onAddToTimeline(itemWithMeta);
    else onAddGeneratedMedia(itemWithMeta);
    setGenerated((prev) => [itemWithMeta, ...prev].slice(0, 12));
  };

  const handleGenerateVoice = async () => {
    if (!voiceText.trim()) { setStatus('Add voiceover text first.'); return; }
    if (voiceProvider === 'minimax' && apiKeyReady === false) { setStatus('Connect your API keys to generate with Replicate.'); return; }
    setIsRunning(true);
    setStatus('Generating voice…');
    try {
      if (voiceProvider === 'minimax') {
        const item = await generateSpeechWithMinimax(voiceText, { voice: minimaxVoice || undefined, speed: minimaxSpeed });
        handleAddGenerated(item, 'Minimax Speech 02 HD');
      } else {
        const item = await generateSpeechWithElevenLabs(voiceText, { voiceId, modelId: voiceModelId, outputFormat: voiceOutputFormat });
        handleAddGenerated(item, 'ElevenLabs Voiceover');
      }
      setStatus(placeOnTimeline ? 'Voice placed at the playhead.' : 'Voice added to the project.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Voice generation failed.');
    } finally {
      setIsRunning(false);
    }
  };

  const handleGenerateMusic = async (kind: 'music' | 'sfx') => {
    const prompt = kind === 'music' ? musicPrompt : sfxPrompt;
    const duration = kind === 'music' ? musicDuration : sfxDuration;
    if (!prompt.trim()) { setStatus(`Add a ${kind} prompt first.`); return; }
    if (kind === 'music' && musicProvider === 'sonauto-v3' && !hasSonautoApiKey()) { setStatus('Add a Sonauto API key in Settings to generate with Sonauto.'); return; }
    if ((kind !== 'music' || musicProvider === 'lyria2') && apiKeyReady === false) { setStatus('Connect your API keys to generate audio.'); return; }
    setIsRunning(true);
    setStatus(kind === 'music' && musicProvider === 'sonauto-v3' ? 'Generating music with Sonauto…' : `Generating ${kind}…`);
    try {
      const item = kind === 'music' && musicProvider === 'sonauto-v3'
        ? await generateMusicWithSonauto(prompt, { instrumental: sonautoInstrumental, onStatus: (message) => setStatus(message) })
        : await generateMusicWithLyria2(prompt, { duration });
      handleAddGenerated(item, kind === 'music' ? (musicProvider === 'sonauto-v3' ? 'Sonauto v3 Music' : 'Lyria 2 Music') : 'Lyria 2 SFX');
      setStatus(`${kind === 'music' ? 'Music' : 'SFX'} ${placeOnTimeline ? 'placed at the playhead.' : 'added to the project.'}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : `${kind} generation failed.`);
    } finally {
      setIsRunning(false);
    }
  };

  const resolveDemucsPayload = async () => {
    if (demucsFile) {
      const base64 = await fileToBase64(demucsFile);
      return { base64, mimeType: demucsFile.type || 'audio/wav' };
    }
    const url = demucsUrl.trim();
    if (!url) return null;
    return getBase64FromUrl(url);
  };

  const handleDemucs = async () => {
    if (apiKeyReady === false) { setStatus('Connect your API keys to separate stems.'); return; }
    const payload = await resolveDemucsPayload();
    if (!payload) { setStatus('Choose an audio file, a library clip or the selected clip first.'); return; }
    setIsRunning(true);
    setStatus('Separating stems…');
    try {
      const stems = await separateAudioWithDemucs(payload);
      stems.forEach((item) => handleAddGenerated(item, 'Demucs Stem'));
      setStatus(`${stems.length} stems ${placeOnTimeline ? 'placed at the playhead.' : 'added to the project.'}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Stem separation failed.');
    } finally {
      setIsRunning(false);
    }
  };

  /** Candidates: the first goes where results go (timeline or pool), the rest into the pool for auditioning. */
  const handleAddCandidates = (items: MediaItem[], label: string) => {
    items.forEach((item, index) => {
      if (index === 0) { handleAddGenerated(item, label); return; }
      const withMeta = { ...item, generatedBy: label };
      onAddGeneratedMedia(withMeta);
      setGenerated((prev) => [withMeta, ...prev].slice(0, 12));
    });
  };

  /** Local file → object URL (the fal service loads and uploads it); revoked afterwards. */
  const withSourceUrl = async <T,>(file: File | null, url: string, run: (source: string, name: string) => Promise<T>): Promise<T | null> => {
    if (file) {
      const objectUrl = URL.createObjectURL(file);
      try { return await run(objectUrl, file.name); } finally { URL.revokeObjectURL(objectUrl); }
    }
    const trimmed = url.trim();
    if (!trimmed) return null;
    return run(trimmed, trimmed.split(/[?#]/)[0].split('/').pop() || 'source');
  };

  const samPrompt = samPreset === 'custom' ? samCustomPrompt.trim() : samPreset;

  const handleSamAudio = async () => {
    if (!hasFalAudioAccess()) { setStatus('Add a FAL API key in Settings to separate with SAM Audio.'); return; }
    if (!samPrompt) { setStatus('Describe the sound to isolate first (e.g. footsteps).'); return; }
    if (!demucsFile && !demucsUrl.trim()) { setStatus('Choose an audio or video file, a library clip or the selected clip first.'); return; }
    setIsRunning(true);
    setStatus('Separating with SAM Audio…');
    try {
      const items = await withSourceUrl(demucsFile, demucsUrl, (source, name) => separateAudioWithSamAudio(source, samPrompt, {
        includeResidual: samIncludeResidual,
        acceleration: samAcceleration,
        sourceName: name,
        onStatus: (message) => setStatus(message),
      }));
      (items || []).forEach((item) => handleAddGenerated(item, item.generatedBy || 'SAM Audio'));
      const n = items?.length ?? 0;
      setStatus(`${n === 2 ? 'Isolated sound and residual' : 'Isolated sound'} ${placeOnTimeline ? 'placed at the playhead.' : 'added to the project.'}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'SAM Audio separation failed.');
    } finally {
      setIsRunning(false);
    }
  };

  const handleMirelo = async () => {
    if (!hasFalAudioAccess()) { setStatus('Add a FAL API key in Settings to generate with Mirelo.'); return; }
    if (!mireloFile && !mireloUrl.trim()) { setStatus('Choose a video: the selected clip, a file or a URL.'); return; }
    setIsRunning(true);
    setStatus('Generating SFX from video…');
    try {
      const items = await withSourceUrl(mireloFile, mireloUrl, (source, name) => generateSfxWithMirelo(source, {
        textPrompt: sfxPrompt,
        startOffset: mireloStart,
        duration: mireloDuration,
        numSamples: mireloSamples,
        sourceName: mireloSourceName || name,
        onStatus: (message) => setStatus(message),
      }));
      handleAddCandidates(items || [], 'Mirelo SFX 1.5');
      const n = items?.length ?? 0;
      setStatus(`${n} SFX candidate${n === 1 ? '' : 's'}: first ${placeOnTimeline ? 'placed at the playhead' : 'added to the project'}, all in Projekt audio.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Mirelo SFX failed.');
    } finally {
      setIsRunning(false);
    }
  };

  const selectedClipMedia = selectedClip ? mediaItems.find((item) => item.id === selectedClip.mediaId) : null;
  const useSelectedClipForMirelo = () => {
    if (!selectedClip || !selectedClipMedia || selectedClipMedia.type !== 'video') return;
    const inPoint = Math.max(0, selectedClip.sourceIn ?? 0);
    const length = typeof selectedClip.sourceOut === 'number' ? selectedClip.sourceOut - inPoint : selectedClip.end - selectedClip.start;
    setMireloUrl(selectedClipMedia.url);
    setMireloFile(null);
    setMireloSourceName(selectedClipMedia.name);
    setMireloStart(Math.round(inPoint * 100) / 100);
    setMireloDuration(Math.min(10, Math.max(1, Math.round(length * 100) / 100 || 10)));
    setStatus(`Using “${selectedClipMedia.name}” as the video for Mirelo.`);
  };
  const useSelectedClipForStems = () => {
    if (!selectedClipMedia) return;
    setDemucsUrl(selectedClipMedia.url);
    setDemucsFile(null);
    setStatus(`Using “${selectedClipMedia.name}” as the stem source.`);
  };

  /* ─── Browser (left) ─── */

  const generatePanel = (
    <div className="fl-gen">
      <div className="fl-gen__tools" role="tablist" aria-label="Generate">
        {GENERATE_TOOLS.map((tool) => (
          <button key={tool.id} type="button" data-automation-id={`sound-generate-tool-${tool.id}`} role="tab" aria-selected={generateTool === tool.id} className={`fl-gen__tool ${generateTool === tool.id ? 'fl-gen__tool--active' : ''}`} onClick={() => setGenerateTool(tool.id)}>{tool.label}</button>
        ))}
      </div>

      {generateTool === 'voice' && (
        <div className="fl-form">
          <select value={voiceProvider} onChange={(event) => setVoiceProvider(event.target.value as VoiceProvider)} className="app-select">
            <option value="elevenlabs">ElevenLabs</option>
            <option value="minimax">Minimax Speech 02 HD</option>
          </select>
          <textarea value={voiceText} onChange={(event) => setVoiceText(event.target.value)} placeholder="Was soll die Stimme sagen?" rows={5} className="app-textarea" />
          {voiceProvider === 'elevenlabs' ? (
            <details className="fl-form__advanced">
              <summary>Stimmeinstellungen</summary>
              <label>Voice ID<input value={voiceId} onChange={(event) => setVoiceId(event.target.value)} className="app-input" /></label>
              <label>Model<input value={voiceModelId} onChange={(event) => setVoiceModelId(event.target.value)} className="app-input" /></label>
              <label>Output<input value={voiceOutputFormat} onChange={(event) => setVoiceOutputFormat(event.target.value)} className="app-input" /></label>
            </details>
          ) : (
            <details className="fl-form__advanced">
              <summary>Stimmeinstellungen</summary>
              <label>Voice (optional)<input value={minimaxVoice} onChange={(event) => setMinimaxVoice(event.target.value)} className="app-input" /></label>
              <label>Speed · {minimaxSpeed.toFixed(2)}×<input type="range" min={0.5} max={1.5} step={0.05} value={minimaxSpeed} onChange={(event) => setMinimaxSpeed(Number(event.target.value))} /></label>
            </details>
          )}
          <button className="app-button app-primary w-full" data-automation-id="sound-generate-voice" onClick={handleGenerateVoice} disabled={isRunning}>{isRunning ? 'Erzeuge…' : 'Stimme erzeugen'}</button>
        </div>
      )}

      {generateTool === 'music' && (
        <div className="fl-form">
          <select value={musicProvider} onChange={(event) => setMusicProvider(event.target.value as MusicProvider)} className="app-select">
            <option value="lyria2">Google Lyria 2 · short cue</option>
            <option value="sonauto-v3">Sonauto v3 · full song</option>
          </select>
          <textarea value={musicPrompt} onChange={(event) => setMusicPrompt(event.target.value)} placeholder="Stil, Tempo, Stimmung, Instrumente…" rows={4} className="app-textarea" />
          {musicProvider === 'lyria2' ? (
            <label className="fl-form__inline">Dauer<input type="number" min={4} max={120} value={musicDuration} onChange={(event) => setMusicDuration(Number(event.target.value) || 20)} className="app-input" /><span>s</span></label>
          ) : (
            <label className="fl-form__check"><input type="checkbox" checked={sonautoInstrumental} onChange={(event) => setSonautoInstrumental(event.target.checked)} />Instrumental</label>
          )}
          <button className="app-button app-primary w-full" data-automation-id="sound-generate-music" onClick={() => handleGenerateMusic('music')} disabled={isRunning}>{isRunning ? 'Erzeuge…' : 'Musik erzeugen'}</button>
        </div>
      )}

      {generateTool === 'sfx' && (
        <div className="fl-form">
          <select value={sfxModel} onChange={(event) => setSfxModel(event.target.value as SfxModel)} className="app-select" data-automation-id="sound-sfx-model" aria-label="SFX model">
            <option value="lyria2">Google Lyria 2 · from text</option>
            <option value="mirelo">Mirelo SFX 1.5 · from video</option>
          </select>
          {sfxModel === 'lyria2' ? (
            <>
              <textarea value={sfxPrompt} onChange={(event) => setSfxPrompt(event.target.value)} placeholder="Whoosh, Einschlag, Regen auf Blechdach…" rows={4} className="app-textarea" />
              <label className="fl-form__inline">Dauer<input type="number" min={2} max={60} value={sfxDuration} onChange={(event) => setSfxDuration(Number(event.target.value) || 6)} className="app-input" /><span>s</span></label>
              <button className="app-button app-primary w-full" data-automation-id="sound-generate-sfx" onClick={() => handleGenerateMusic('sfx')} disabled={isRunning}>{isRunning ? 'Erzeuge…' : 'SFX erzeugen'}</button>
            </>
          ) : (
            <>
              <p className="fl-form__hint">Sound effects that follow the picture: up to 10 s of the video, 2–8 candidates. The first lands where results go, all appear under Projekt in the library.</p>
              {selectedClipMedia && selectedClipMedia.type === 'video' && (
                <button type="button" className="edit-text-btn edit-text-btn--outline w-full justify-center" onClick={useSelectedClipForMirelo}>Use selected clip · {selectedClipMedia.name}</button>
              )}
              <label className="fl-form__file">
                <span>{mireloFile ? mireloFile.name : mireloUrl && mireloSourceName ? mireloSourceName : 'Choose a video file'}</span>
                <input type="file" accept="video/*" onChange={(event) => { const file = event.target.files?.[0] || null; setMireloFile(file); if (file) { setMireloUrl(''); setMireloSourceName(file.name); } }} />
              </label>
              <input value={mireloUrl} onChange={(event) => { setMireloUrl(event.target.value); setMireloSourceName(''); if (event.target.value) setMireloFile(null); }} placeholder="…or paste a video URL" className="app-input" />
              <textarea value={sfxPrompt} onChange={(event) => setSfxPrompt(event.target.value)} placeholder="Optional: Schritte auf Kies, entfernte Explosionen…" rows={3} className="app-textarea" />
              <label className="fl-form__inline">Start<input type="number" min={0} step={0.1} value={mireloStart} onChange={(event) => setMireloStart(Math.max(0, Number(event.target.value) || 0))} className="app-input" /><span>s</span></label>
              <label className="fl-form__inline">Dauer<input type="number" min={1} max={10} step={0.5} value={mireloDuration} onChange={(event) => setMireloDuration(Math.min(10, Math.max(1, Number(event.target.value) || 10)))} className="app-input" /><span>s</span></label>
              <label className="fl-form__inline">Varianten<input type="number" min={2} max={8} value={mireloSamples} onChange={(event) => setMireloSamples(Math.min(8, Math.max(2, Math.round(Number(event.target.value)) || 2)))} className="app-input" /></label>
              <button className="app-button app-primary w-full" data-automation-id="sound-generate-sfx-mirelo" onClick={handleMirelo} disabled={isRunning}>{isRunning ? 'Erzeuge…' : 'SFX aus Video erzeugen'}</button>
            </>
          )}
        </div>
      )}

      {generateTool === 'stems' && (
        <div className="fl-form">
          <select value={stemModel} onChange={(event) => setStemModel(event.target.value as StemModel)} className="app-select" data-automation-id="sound-stems-model" aria-label="Stem model">
            <option value="demucs">Demucs · vocals, drums, bass, other</option>
            <option value="sam-audio">SAM Audio · separate by prompt</option>
          </select>
          <p className="fl-form__hint">{stemModel === 'demucs'
            ? 'Split a mix into vocals, drums, bass and other with Demucs.'
            : 'Isolate one sound by prompt and keep the rest: e.g. pull music, sound effects or dialogue apart in a Seedance/Veo clip. Video works too (the audio track is extracted).'}</p>
          {stemModel === 'sam-audio' && (
            <>
              <div className="fl-gen__tools" role="radiogroup" aria-label="Sound to isolate">
                {[...SAM_AUDIO_PRESETS.map((preset) => ({ id: preset.id as SamPreset, label: preset.label })), { id: 'custom' as SamPreset, label: 'Custom' }].map((preset) => (
                  <button key={preset.id} type="button" role="radio" aria-checked={samPreset === preset.id} data-automation-id={`sound-sam-preset-${preset.id}`} className={`fl-gen__tool ${samPreset === preset.id ? 'fl-gen__tool--active' : ''}`} onClick={() => setSamPreset(preset.id)}>{preset.label}</button>
                ))}
              </div>
              {samPreset === 'custom' && (
                <input value={samCustomPrompt} onChange={(event) => setSamCustomPrompt(event.target.value)} placeholder="Sound to isolate, e.g. footsteps, dog barking" className="app-input" aria-label="Custom SAM Audio prompt" />
              )}
              <label className="fl-form__check"><input type="checkbox" checked={samIncludeResidual} onChange={(event) => setSamIncludeResidual(event.target.checked)} />Also keep the rest (everything else)</label>
              <details className="fl-form__advanced">
                <summary>SAM Audio settings</summary>
                <label>Quality
                  <select value={samAcceleration} onChange={(event) => setSamAcceleration(event.target.value as 'fast' | 'balanced' | 'quality')} className="app-select">
                    <option value="fast">Fast</option>
                    <option value="balanced">Balanced</option>
                    <option value="quality">Quality</option>
                  </select>
                </label>
              </details>
            </>
          )}
          {selectedClipMedia && (selectedClipMedia.type === 'audio' || selectedClipMedia.type === 'video') && (
            <button type="button" className="edit-text-btn edit-text-btn--outline w-full justify-center" onClick={useSelectedClipForStems}>Use selected clip · {selectedClipMedia.name}</button>
          )}
          <label className="fl-form__file">
            <span>{demucsFile ? demucsFile.name : stemModel === 'sam-audio' ? 'Choose an audio or video file' : 'Choose an audio file'}</span>
            <input type="file" accept={stemModel === 'sam-audio' ? 'audio/*,video/*' : 'audio/*'} onChange={(event) => { setDemucsFile(event.target.files?.[0] || null); if (event.target.files?.[0]) setDemucsUrl(''); }} />
          </label>
          <input value={demucsUrl} onChange={(event) => { setDemucsUrl(event.target.value); if (event.target.value) setDemucsFile(null); }} placeholder={stemModel === 'sam-audio' ? '…or paste an audio or video URL' : '…or paste an audio URL'} className="app-input" />
          {stemModel === 'demucs' ? (
            <button className="app-button app-primary w-full" data-automation-id="sound-generate-stems" onClick={handleDemucs} disabled={isRunning}>{isRunning ? 'Trenne…' : 'Stems trennen'}</button>
          ) : (
            <button className="app-button app-primary w-full" data-automation-id="sound-generate-stems-sam" onClick={handleSamAudio} disabled={isRunning}>{isRunning ? 'Trenne…' : `${samPreset === 'custom' ? 'Sound' : SAM_AUDIO_PRESETS.find((p) => p.id === samPreset)?.label ?? 'Sound'} isolieren`}</button>
          )}
        </div>
      )}

      <label className="fl-form__check fl-gen__place">
        <input type="checkbox" checked={placeOnTimeline} onChange={(event) => setPlaceOnTimeline(event.target.checked)} disabled={!onAddToTimeline} />
        Ergebnis an der Abspielposition in die Timeline legen
      </label>
    </div>
  );

  const libraryPanel = (
    <div className="fl-library">
      <label className="fx-search">
        <SearchIcon className="fx-search__icon" />
        <input type="search" value={librarySearch} onChange={(event) => setLibrarySearch(event.target.value)} placeholder="Audio suchen" aria-label="Search audio" />
      </label>
      {libraryError && <div className="fl-form__hint" style={{ color: 'var(--app-warm)' }}>{libraryError}</div>}
      <div className="fl-library__section">Projekt</div>
      <div className="fl-library__list">
        {projectAudio.map((item) => (
          <div key={item.id} className="fl-library__item">
            <div className="fl-library__item-head">
              <AudioIcon className="w-3.5 h-3.5" />
              <span title={item.name}>{item.name}</span>
              {item.duration ? <small>{formatTimecode(item.duration).slice(3)}</small> : null}
            </div>
            <audio controls preload="none" src={item.url} />
            <div className="fl-library__item-actions">
              {onAddToTimeline && <button type="button" className="edit-text-btn edit-text-btn--primary" onClick={() => onAddToTimeline(item)}><AddIcon className="w-3 h-3" />Timeline</button>}
              <button type="button" className="edit-text-btn edit-text-btn--outline" onClick={() => { setDemucsUrl(item.url); setDemucsFile(null); setBrowserTab('generate'); setGenerateTool('stems'); }}>Stems</button>
            </div>
          </div>
        ))}
        {projectAudio.length === 0 && <div className="fl-form__hint">No audio in this project yet — generate some or import it on the Media page.</div>}
      </div>
      <div className="fl-library__section">Bibliothek</div>
      <div className="fl-library__list">
        {filteredLibraryAudio.map((asset) => (
          <button key={asset.id} type="button" className="fl-library__asset" onClick={() => { if (asset.url) { setDemucsUrl(asset.url); setDemucsFile(null); } }} title="Use as stem source">
            <PlayIcon className="w-3 h-3" />
            <span>
              <strong>{asset.name}</strong>
              <small>{asset.projectName}</small>
            </span>
          </button>
        ))}
        {filteredLibraryAudio.length === 0 && !libraryLoading && <div className="fl-form__hint">No library audio found.</div>}
        {libraryLoading && <div className="fl-form__hint">Loading library…</div>}
      </div>
    </div>
  );

  const left = (
    <div className="fl-browser">
      <div className="fl-browser__tabs edit-seg" role="tablist" aria-label="Sound browser">
        {([
          { id: 'generate', label: 'Erzeugen', icon: SparklesIcon },
          { id: 'library', label: 'Bibliothek', icon: AudioIcon },
          { id: 'master', label: 'Mastering', icon: MusicNoteIcon },
        ] as Array<{ id: BrowserTab; label: string; icon: React.FC<{ className?: string }> }>).map((tab) => (
          <button key={tab.id} type="button" data-automation-id={`sound-browser-tab-${tab.id}`} role="tab" aria-selected={browserTab === tab.id} className={`edit-seg__item ${browserTab === tab.id ? 'edit-seg__item--active' : ''}`} onClick={() => setBrowserTab(tab.id)}>
            <tab.icon className="w-3 h-3" />
            {tab.label}
          </button>
        ))}
      </div>
      <div className="fl-browser__body">
        {browserTab === 'generate' && generatePanel}
        {browserTab === 'library' && libraryPanel}
        {browserTab === 'master' && (
          <div className="fl-master">
            <AudioMasteringPanel audioSources={masteringAudioSources} currentProjectPath={currentProjectPath} onAddGeneratedMedia={handleAddGenerated} />
          </div>
        )}
      </div>
      {status && <div className="fl-browser__status" role="status">{status}</div>}
    </div>
  );

  return left;
};

export default SoundBrowser;
