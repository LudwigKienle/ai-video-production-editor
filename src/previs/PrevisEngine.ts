import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { buildActionClips, createMannequin, ONE_SHOT_ACTIONS, type Mannequin } from './mannequin.ts';
import { actorPositionAt, cameraAt, sceneDuration, shotAtTime } from './staging.ts';
import type { PrevisActorBeat, PrevisScene, PrevisVec3 } from './types.ts';

/**
 * Renders a previs scene at any time t: builds the set, the mannequins and props,
 * cuts to the camera of the shot playing at t, moves that camera, and poses every
 * actor with its action clip at the exact time inside the shot (so scrubbing and
 * frame captures are deterministic).
 */

type ActorRig = { mannequin: Mannequin; actions: Map<string, THREE.AnimationAction>; current: string | null; label: THREE.Sprite };

const labelSprite = (text: string, color: string) => {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(15,15,18,0.72)';
  ctx.beginPath();
  ctx.roundRect(4, 8, 248, 48, 14);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillRect(16, 24, 14, 14);
  ctx.fillStyle = '#ffffff';
  ctx.font = '600 26px -apple-system, Helvetica, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(text.slice(0, 16), 40, 32);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
  sprite.scale.set(0.8, 0.2, 1);
  sprite.renderOrder = 10;
  return sprite;
};

const yawTowards = (from: PrevisVec3, to: PrevisVec3) => (Math.atan2(to[0] - from[0], to[2] - from[2]) * 180) / Math.PI;

export class PrevisEngine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.05, 500);
  private setGroup = new THREE.Group();
  private actorRigs = new Map<string, ActorRig>();
  private propGroup = new THREE.Group();
  private current: PrevisScene | null = null;
  private importedClips = new Map<string, THREE.AnimationClip>();
  private gltf = new GLTFLoader();
  showLabels = true;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.add(this.setGroup, this.propGroup);
  }

  resize(width: number, height: number) {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /** Clips imported by the user (retargeted, keyed by clip id). */
  setImportedClips(clips: Map<string, THREE.AnimationClip>) {
    this.importedClips = clips;
    for (const rig of this.actorRigs.values()) for (const [id, clip] of clips) if (!rig.actions.has(id)) rig.actions.set(id, rig.mannequin.mixer.clipAction(clip));
  }

  /** Shots, cameras and beats changed but not the set or cast: no rebuild needed. */
  updateShots(scene: PrevisScene) {
    if (this.current && this.current.id === scene.id) this.current = scene;
  }

  setScene(scene: PrevisScene) {
    this.current = scene;
    this.buildSet(scene);
    this.buildActors(scene);
    this.buildProps(scene);
  }

  private clearGroup(group: THREE.Group) {
    while (group.children.length) {
      const child = group.children.pop()!;
      child.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose?.();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose()); else mat?.dispose?.();
      });
    }
  }

  private buildSet(scene: PrevisScene) {
    this.clearGroup(this.setGroup);
    const loc = scene.location;
    this.scene.background = new THREE.Color(loc.skyColor);
    this.scene.fog = loc.kind === 'exterior' ? new THREE.Fog(loc.skyColor, 25, 90) : null;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(loc.widthM, loc.depthM), new THREE.MeshStandardMaterial({ color: loc.floorColor, roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.setGroup.add(floor);
    const grid = new THREE.GridHelper(Math.max(loc.widthM, loc.depthM), Math.round(Math.max(loc.widthM, loc.depthM)), 0x000000, 0x000000);
    (grid.material as THREE.Material).opacity = 0.08;
    (grid.material as THREE.Material).transparent = true;
    grid.position.y = 0.002;
    this.setGroup.add(grid);
    if (loc.kind === 'interior') {
      const wallMat = new THREE.MeshStandardMaterial({ color: loc.wallColor, roughness: 0.9, side: THREE.DoubleSide });
      const back = new THREE.Mesh(new THREE.PlaneGeometry(loc.widthM, loc.wallHeightM), wallMat);
      back.position.set(0, loc.wallHeightM / 2, -loc.depthM / 2);
      const left = new THREE.Mesh(new THREE.PlaneGeometry(loc.depthM, loc.wallHeightM), wallMat);
      left.rotation.y = Math.PI / 2;
      left.position.set(-loc.widthM / 2, loc.wallHeightM / 2, 0);
      const right = left.clone();
      right.position.x = loc.widthM / 2;
      [back, left, right].forEach((w) => { w.receiveShadow = true; this.setGroup.add(w); });
      const ceilingLight = new THREE.PointLight(0xfff1dd, 18, 14, 1.6);
      ceilingLight.position.set(0, loc.wallHeightM - 0.2, 0);
      ceilingLight.castShadow = true;
      this.setGroup.add(ceilingLight, new THREE.HemisphereLight(0xfff6ea, 0x4a4036, 0.9));
    } else {
      const sun = new THREE.DirectionalLight(0xfff3e0, 2.4);
      sun.position.set(8, 14, 6);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15 });
      this.setGroup.add(sun, new THREE.HemisphereLight(0xcfe3ff, 0x5a5a3a, 1.1));
    }
    const key = new THREE.DirectionalLight(0xffffff, loc.kind === 'interior' ? 0.9 : 0.3);
    key.position.set(-4, 6, 6);
    this.setGroup.add(key);
  }

  private buildActors(scene: PrevisScene) {
    for (const rig of this.actorRigs.values()) { rig.mannequin.mixer.stopAllAction(); this.scene.remove(rig.mannequin.root); }
    this.actorRigs.clear();
    const builtIn = buildActionClips();
    for (const actor of scene.actors) {
      const mannequin = createMannequin(actor.color, actor.heightM);
      const actions = new Map<string, THREE.AnimationAction>();
      for (const [name, clip] of Object.entries(builtIn)) actions.set(name, mannequin.mixer.clipAction(clip));
      for (const [id, clip] of this.importedClips) actions.set(id, mannequin.mixer.clipAction(clip));
      const label = labelSprite(actor.name, actor.color);
      label.position.y = actor.heightM + 0.32;
      mannequin.root.add(label);
      mannequin.root.position.set(...actor.position);
      mannequin.root.rotation.y = (actor.yaw * Math.PI) / 180;
      this.scene.add(mannequin.root);
      this.actorRigs.set(actor.id, { mannequin, actions, current: null, label });
    }
  }

  private buildProps(scene: PrevisScene) {
    this.clearGroup(this.propGroup);
    for (const prop of scene.props) {
      if (prop.kind === 'model' && prop.modelUrl) {
        const holder = new THREE.Group();
        holder.position.set(...prop.position);
        holder.rotation.y = (prop.yaw * Math.PI) / 180;
        this.propGroup.add(holder);
        this.gltf.loadAsync(prop.modelUrl).then((gltf) => {
          const object = gltf.scene;
          const box = new THREE.Box3().setFromObject(object);
          const size = box.getSize(new THREE.Vector3());
          const fit = Math.min(prop.size[0] / Math.max(1e-3, size.x), prop.size[1] / Math.max(1e-3, size.y), prop.size[2] / Math.max(1e-3, size.z));
          object.scale.setScalar(fit);
          const fitted = new THREE.Box3().setFromObject(object);
          object.position.y -= fitted.min.y;
          object.traverse((o) => { if ((o as THREE.Mesh).isMesh) { (o as THREE.Mesh).castShadow = true; (o as THREE.Mesh).receiveShadow = true; } });
          holder.add(object);
        }).catch(() => { holder.add(new THREE.Mesh(new THREE.BoxGeometry(...prop.size), new THREE.MeshStandardMaterial({ color: '#b04040' }))); });
        continue;
      }
      const geometry = prop.kind === 'cylinder' ? new THREE.CylinderGeometry(prop.size[0] / 2, prop.size[0] / 2, prop.size[1], 24) : new THREE.BoxGeometry(...prop.size);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: prop.color, roughness: 0.8 }));
      mesh.position.set(...prop.position);
      mesh.rotation.y = (prop.yaw * Math.PI) / 180;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.propGroup.add(mesh);
    }
  }

  /** Poses the whole scene at time t (seconds from the start of the scene). Returns the shot index. */
  evaluate(t: number): number {
    const scene = this.current;
    if (!scene || !scene.shots.length) return -1;
    const at = shotAtTime(scene, t)!;
    const shot = scene.shots[at.index];
    const localSeconds = Math.max(0, t - at.start);
    const cam = cameraAt(shot, at.local);
    // Follow moving subjects (walks, runs): the camera travels with their centre.
    const subjects = scene.actors.filter((a) => shot.subjects.includes(a.id));
    let follow: PrevisVec3 = [0, 0, 0];
    if (subjects.length) {
      const centre = (k: number) => subjects.reduce<PrevisVec3>((acc, a) => {
        const p = actorPositionAt(a, shot.beats.find((b) => b.actorId === a.id), k);
        return [acc[0] + p[0] / subjects.length, 0, acc[2] + p[2] / subjects.length];
      }, [0, 0, 0]);
      const now = centre(at.local);
      const begin = centre(0);
      follow = [now[0] - begin[0], 0, now[2] - begin[2]];
    }
    this.camera.position.set(cam.position[0] + follow[0], cam.position[1], cam.position[2] + follow[2]);
    this.camera.fov = cam.fov;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(cam.target[0] + follow[0], cam.target[1], cam.target[2] + follow[2]);
    for (const actor of scene.actors) {
      const rig = this.actorRigs.get(actor.id);
      if (!rig) continue;
      const beat: PrevisActorBeat | undefined = shot.beats.find((b) => b.actorId === actor.id);
      const pos = actorPositionAt(actor, beat, at.local);
      rig.mannequin.root.position.set(pos[0], pos[1], pos[2]);
      const moving = beat?.from && beat.to && (beat.action === 'walk' || beat.action === 'run');
      const yaw = moving ? yawTowards(beat!.from!, beat!.to!) : beat?.yaw ?? this.facingYaw(scene, actor.id, pos, actor.yaw);
      rig.mannequin.root.rotation.y = (yaw * Math.PI) / 180;
      const actionName = beat?.clipId && rig.actions.has(beat.clipId) ? beat.clipId : beat?.action || 'idle';
      const action = rig.actions.get(actionName) || rig.actions.get('idle')!;
      if (rig.current !== actionName) {
        rig.mannequin.mixer.stopAllAction();
        rig.mannequin.skinned.skeleton.pose();
        const oneShot = ONE_SHOT_ACTIONS.includes(actionName as never);
        action.setLoop(oneShot ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
        action.clampWhenFinished = oneShot;
        action.play();
        rig.current = actionName;
      }
      const duration = action.getClip().duration || 1;
      const oneShot = action.loop === THREE.LoopOnce;
      action.time = oneShot ? Math.min(localSeconds, duration - 1e-3) : localSeconds % duration;
      rig.mannequin.mixer.update(0);
      rig.label.visible = this.showLabels;
    }
    return at.index;
  }

  /** Talking/idle actors turn toward the nearest other actor (keeps eyelines). */
  private facingYaw(scene: PrevisScene, actorId: string, pos: PrevisVec3, fallback: number) {
    const others = scene.actors.filter((a) => a.id !== actorId);
    if (!others.length) return fallback;
    const nearest = others.reduce((best, a) => (Math.hypot(a.position[0] - pos[0], a.position[2] - pos[2]) < Math.hypot(best.position[0] - pos[0], best.position[2] - pos[2]) ? a : best));
    return yawTowards(pos, nearest.position);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  /** One frame of a shot as a JPEG data URL, at the given size. */
  captureShot(shotIndex: number, at = 0.5, width = 1280, height = 720): string {
    const scene = this.current;
    if (!scene) throw new Error('No scene.');
    const start = scene.shots.slice(0, shotIndex).reduce((s, shot) => s + shot.durationS, 0);
    const previous = new THREE.Vector2();
    this.renderer.getSize(previous);
    const labels = this.showLabels;
    this.showLabels = false;
    this.resize(width, height);
    this.evaluate(start + scene.shots[shotIndex].durationS * at);
    this.render();
    const url = this.renderer.domElement.toDataURL('image/jpeg', 0.9);
    this.showLabels = labels;
    this.resize(previous.x, previous.y);
    return url;
  }

  /** Records the whole scene as a WebM animatic in real time. */
  async recordAnimatic(onProgress?: (t: number, total: number) => void, signal?: { cancelled: boolean }): Promise<Blob> {
    const scene = this.current;
    if (!scene) throw new Error('No scene.');
    const total = sceneDuration(scene);
    const stream = this.renderer.domElement.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const done = new Promise<Blob>((resolve) => { recorder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' })); });
    const labels = this.showLabels;
    this.showLabels = false;
    recorder.start(250);
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const tick = () => {
        const t = (performance.now() - started) / 1000;
        if (t >= total || signal?.cancelled) { resolve(); return; }
        this.evaluate(t);
        this.render();
        onProgress?.(t, total);
        window.setTimeout(tick, 1000 / 30);
      };
      tick();
    });
    recorder.stop();
    this.showLabels = labels;
    return done;
  }

  dispose() {
    for (const rig of this.actorRigs.values()) rig.mannequin.mixer.stopAllAction();
    this.clearGroup(this.setGroup);
    this.clearGroup(this.propGroup);
    this.renderer.dispose();
  }
}
