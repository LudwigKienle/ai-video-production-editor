/**
 * 3D Previs: one blocked-out scene per script scene, actors (rigged mannequins or
 * imported rigs), simple props, and the scene's shots — each shot is a camera move
 * with a duration plus what every actor does in it. Played in order, the shots cut
 * from camera to camera like an animatic. Units: metres, yaw in degrees (0 = facing +Z).
 */

export type PrevisVec3 = [number, number, number];

export type PrevisAction = 'idle' | 'walk' | 'run' | 'talk' | 'sit' | 'point' | 'punch' | 'fall' | 'wave' | 'look';

export const PREVIS_ACTIONS: PrevisAction[] = ['idle', 'walk', 'run', 'talk', 'sit', 'point', 'punch', 'fall', 'wave', 'look'];

export type PrevisActor = {
  id: string;
  name: string;
  /** Cast reference this actor stands in for. */
  referenceId?: string;
  color: string;
  heightM: number;
  position: PrevisVec3;
  yaw: number;
  /** Optional rigged model (GLB/FBX) to use instead of the mannequin. */
  modelUrl?: string;
};

export type PrevisProp = {
  id: string;
  name: string;
  kind: 'box' | 'cylinder' | 'model';
  position: PrevisVec3;
  yaw: number;
  size: PrevisVec3;
  color: string;
  modelUrl?: string;
};

export type PrevisCamera = { position: PrevisVec3; target: PrevisVec3; fov: number };

export type PrevisShotSize = 'ECU' | 'CU' | 'MCU' | 'MS' | 'MLS' | 'WS' | 'EWS';

export type PrevisActorBeat = {
  actorId: string;
  action: PrevisAction;
  /** Start and end of a move in this shot (walk/run); omitted = stays where it is. */
  from?: PrevisVec3;
  to?: PrevisVec3;
  yaw?: number;
  /** Clip id from the imported library instead of a built-in action. */
  clipId?: string;
};

export type PrevisShot = {
  id: string;
  /** Storyboard shot number this previs shot stands for. */
  shotNumber?: number;
  label: string;
  description: string;
  durationS: number;
  size: PrevisShotSize;
  angle: 'eye' | 'low' | 'high' | 'overhead';
  /** Which actors the camera frames. */
  subjects: string[];
  cameraStart: PrevisCamera;
  cameraEnd: PrevisCamera;
  beats: PrevisActorBeat[];
  dialogue?: string;
  frameUrl?: string;
};

export type PrevisLocation = {
  kind: 'interior' | 'exterior';
  widthM: number;
  depthM: number;
  wallHeightM: number;
  floorColor: string;
  wallColor: string;
  skyColor: string;
};

export type PrevisScene = {
  id: string;
  sceneNumber?: number;
  slugline: string;
  location: PrevisLocation;
  actors: PrevisActor[];
  props: PrevisProp[];
  shots: PrevisShot[];
};

export type PrevisClip = { id: string; name: string; url: string; source: 'mixamo' | 'glb' | 'fbx' };

export type PrevisState = {
  version: 1;
  scenes: PrevisScene[];
  activeSceneId?: string;
  /** Animation clips the user imported (Mixamo FBX etc.), retargeted onto the mannequin. */
  clips?: PrevisClip[];
};

export const emptyPrevisState = (): PrevisState => ({ version: 1, scenes: [] });
