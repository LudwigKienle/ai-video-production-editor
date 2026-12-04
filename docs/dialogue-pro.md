# Dialog Pro: film dialogue processing

Dialog Pro is a complete dialogue chain as one insert of the Sound workspace.
It runs locally (pure TypeScript, no cloud, no credits) in the same mix engine
for the live preview, the offline bounce and the video export, so what you hear
is what gets exported.

## Use it

1. Open **Sound → Studio**.
2. In **Dialog veredeln** pick a preset and click **Auf Dialogspuren legen**.
   It goes on every track with the role *Dialog*; without roles it uses the
   tracks the app recognises as dialogue (name, voice media). It is placed first
   in the insert chain.
3. **A: Original / B: Veredelt** switches all Dialog Pro inserts between bypass
   and active. Timing stays identical, so the comparison is honest.
4. Pick the **Ziel-Loudness** and tick **Video-Export auf … normalisieren**.
   The export then lands on the integrated loudness target with a true-peak
   limit (look-ahead limiter on a 4× oversampled peak estimate).
5. Fine-tune per track in **Pro Tools → Mix**: click the *Dialog* insert.

Agents can do the same through MCP: `sound_dialogue_apply`,
`sound_dialogue_bypass`, `sound_master_set { normalizeOnExport, targetLufs,
truePeakLimitDb }`, and `sound_mixer_set_insert_params` for single values.

## Presets

| Preset | For |
| --- | --- |
| Natürlich | Clean takes, light touch |
| Kino (Hollywood) | Film dialogue: clean, present, warm, even |
| Broadcast / Interview | Dense and forward, TV interview style |
| Podcast nah | Close, full voice-over for −16/−14 LUFS |
| Rettung (laute Location) | Noisy or roomy location sound |
| Telefon / Funk (Effekt) | Creative band-limited phone/radio sound |

## Loudness targets

| Target | True peak | Use |
| --- | --- | --- |
| −24 LKFS | −2 dBTP | Film/TV USA (ATSC A/85) |
| −23 LUFS | −1 dBTP | Broadcast EU (EBU R128) |
| −27 LUFS | −2 dBTP | Netflix dialogue target (measured here as programme loudness, not dialogue-gated) |
| −16 LUFS | −1 dBTP | Podcast |
| −14 LUFS | −1 dBTP | Streaming platforms |

## Signal chain

`src/workspaces/sound-pro/engine/dialogue.ts`

1. High-pass, 24 dB/oct (rumble, handling noise).
2. Spectral stage (STFT, 1024 points at 48 kHz, 75 % overlap, sqrt-Hann):
   - noise reduction: noise spectrum by minimum statistics over ~1.5 s, gain by
     decision-directed a-priori SNR with a Wiener rule, floored at the chosen
     depth and smoothed across bins against musical noise. Silence between clips
     does not disturb the noise estimate; the learned profile survives seeks.
   - de-reverb: late reverberation estimated from the spectrum 50 ms earlier
     with an exponential decay (assumed RT60 grows with the amount).
3. Tone EQ: warmth (160 Hz shelf), mud cut (320 Hz), presence (3.8 kHz), air
   (11 kHz shelf).
4. Leveler: slow, speech-gated gain riding towards an even level (holds in pauses).
5. De-esser: split band; only the band above the sibilance split is lowered
   while sibilance dominates.
6. Compressor: soft knee, RMS-like detector, automatic make-up.
7. Pause expander: pulls the room tone back down that leveling and compression
   would otherwise lift between lines.
8. Output gain and dry/wet.

### Latency

The spectral stage delays by its frame length (1024 samples, 21 ms at 48 kHz).
The mix engine compensates it: every track reads its clips ahead by the delay of
its own inserts plus the busses it feeds, and pre-rolls after a locate, so the
dialogue stays frame accurate with the picture. Bypass keeps the delay so A/B
never jumps. Sends to an aux bus are not compensated.

### Export

`electron/sound/mixdown.js` bounces with the same engine. Before the real pass it
renders up to 8 s once and discards it, so the noise reduction starts with a
learned profile from the first frame. With **normalizeOnExport** the bounce
measures BS.1770 integrated loudness, applies gain, runs the true-peak limiter
and corrects until the target is met within ±0.2 LU.

## Cloud alternative

For badly damaged recordings a neural voice isolator (for example ElevenLabs
Voice Isolator, or SAM Audio, which the Sound browser already offers) separates
voice and background better than any classic DSP chain. It costs credits per
minute and sends the audio to a provider, so Dialog Pro stays the local default.
