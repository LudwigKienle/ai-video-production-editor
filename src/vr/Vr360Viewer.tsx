/**
 * 360° viewer: looks around inside an equirectangular image or video frame.
 * Drag = yaw/pitch, wheel = field of view, double click = straight ahead.
 * Uses the same projection GLSL as the 360° Reframe effect, so what the
 * viewer shows is what the effect renders.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { VR_GLSL, vrUniforms } from './glsl.ts';
import { DEFAULT_REFRAME, clampPitch, wrapDegrees, type VrReframeSettings, type VrView } from './sphere.ts';
import './vr360.css';

const VERTEX = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_size;
uniform vec4 u_region;
out vec4 fragColor;
${VR_GLSL}
void main() {
  vec2 uv;
  if (!vr_lookup(vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y), u_size, uv)) { fragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec2 t = u_region.xy + vec2(fract(uv.x), clamp(uv.y, 0.0, 1.0)) * u_region.zw;
  fragColor = vec4(texture(u_tex, t).rgb, 1.0);
}
`;

export type Vr360Source = { url: string; type: 'image' | 'video'; time?: number };

type Props = {
  source: Vr360Source;
  /** Reframe settings the view starts from (projection, stereo, aspect …). */
  settings?: Partial<VrReframeSettings>;
  onApply?: (view: VrView) => void;
  applyLabel?: string;
  onClose: () => void;
};

const compile = (gl: WebGL2RenderingContext, type: number, source: string) => {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader error');
  return shader;
};

const regionOf = (settings: VrReframeSettings): [number, number, number, number] => {
  if (settings.stereoLayout === 1) return [0, settings.eye === 1 ? 0.5 : 0, 1, 0.5];
  if (settings.stereoLayout === 2) return [settings.eye === 1 ? 0.5 : 0, 0, 0.5, 1];
  return [0, 0, 1, 1];
};

const Vr360Viewer: React.FC<Props> = ({ source, settings, onApply, applyLabel = 'Ansicht übernehmen', onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRef = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const glRef = useRef<{ gl: WebGL2RenderingContext; program: WebGLProgram; texture: WebGLTexture } | null>(null);
  const [view, setView] = useState<VrView>({
    yaw: settings?.yaw ?? DEFAULT_REFRAME.yaw,
    pitch: settings?.pitch ?? DEFAULT_REFRAME.pitch,
    roll: settings?.roll ?? DEFAULT_REFRAME.roll,
    fov: settings?.fov ?? DEFAULT_REFRAME.fov,
  });
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const drag = useRef<{ x: number; y: number; view: VrView } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const draw = useCallback(() => {
    const state = glRef.current;
    const canvas = canvasRef.current;
    const media = mediaRef.current;
    if (!state || !canvas || !media) return;
    const { gl, program, texture } = state;
    const full: VrReframeSettings = { ...DEFAULT_REFRAME, ...settings, ...viewRef.current };
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, media);
    } catch {
      return;
    }
    const uniforms: Record<string, number | number[]> = { ...vrUniforms(full, canvas.width, canvas.height), u_size: [canvas.width, canvas.height], u_region: regionOf(full) };
    for (const [name, value] of Object.entries(uniforms)) {
      const location = gl.getUniformLocation(program, name);
      if (!location) continue;
      if (name === 'vr_projection') gl.uniform1i(location, value as number);
      else if (Array.isArray(value) && value.length === 4) gl.uniform4fv(location, value);
      else if (Array.isArray(value) && value.length === 2) gl.uniform2fv(location, value);
      else gl.uniform1f(location, value as number);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }, [settings]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true });
    if (!gl) { setError('WebGL2 ist nicht verfügbar.'); return; }
    try {
      const program = gl.createProgram()!;
      gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
      gl.bindAttribLocation(program, 0, 'a_pos');
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'link error');
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      glRef.current = { gl, program, texture };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    return () => { glRef.current = null; };
  }, []);

  useEffect(() => {
    setReady(false);
    let cancelled = false;
    if (source.type === 'video') {
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.muted = true;
      video.preload = 'auto';
      video.src = source.url;
      video.onloadeddata = () => { video.currentTime = Math.max(0, source.time ?? 0); };
      video.onseeked = () => { if (!cancelled) { mediaRef.current = video; setReady(true); } };
      video.onerror = () => setError('Video konnte nicht geladen werden.');
      return () => { cancelled = true; video.removeAttribute('src'); video.load(); };
    }
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => { if (!cancelled) { mediaRef.current = image; setReady(true); } };
    image.onerror = () => setError('Bild konnte nicht geladen werden.');
    image.src = source.url;
    return () => { cancelled = true; };
  }, [source.url, source.type, source.time]);

  useEffect(() => { if (ready) draw(); }, [ready, view, draw]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    (event.target as HTMLCanvasElement).setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, view };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const start = drag.current;
    const canvas = canvasRef.current;
    if (!start || !canvas) return;
    // One canvas width of drag = one field of view, like grabbing the picture.
    const perPixel = start.view.fov / canvas.getBoundingClientRect().width;
    setView({
      ...start.view,
      yaw: wrapDegrees(start.view.yaw - (event.clientX - start.x) * perPixel),
      pitch: clampPitch(start.view.pitch + (event.clientY - start.y) * perPixel),
    });
  };
  const onPointerUp = () => { drag.current = null; };
  const onWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    const max = (settings?.projection ?? 0) === 0 ? 170 : 360;
    setView((current) => ({ ...current, fov: Math.min(max, Math.max(10, current.fov * Math.exp(event.deltaY * 0.001))) }));
  };

  return (
    <div className="vr360-backdrop" role="dialog" aria-label="360°-Viewer" data-automation-id="vr360.viewer">
      <div className="vr360-panel">
        <div className="vr360-head">
          <strong>360°-Viewer</strong>
          <span className="vr360-readout" data-automation-id="vr360.readout">
            Yaw {view.yaw.toFixed(1)}° · Pitch {view.pitch.toFixed(1)}° · FOV {view.fov.toFixed(0)}°
          </span>
          <button type="button" className="vr360-close" onClick={onClose} title="Schließen (Esc)" data-automation-id="vr360.close">✕</button>
        </div>
        <canvas
          ref={canvasRef}
          className="vr360-canvas"
          width={1280}
          height={720}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
          onDoubleClick={() => setView((current) => ({ ...current, yaw: 0, pitch: 0, roll: 0 }))}
        />
        {error && <p className="vr360-error">{error}</p>}
        <div className="vr360-foot">
          <span className="vr360-hint">Ziehen: umschauen · Mausrad: Bildwinkel · Doppelklick: geradeaus</span>
          {onApply && (
            <button type="button" className="vr360-apply" onClick={() => onApply(view)} data-automation-id="vr360.apply">{applyLabel}</button>
          )}
        </div>
      </div>
    </div>
  );
};

export default Vr360Viewer;
