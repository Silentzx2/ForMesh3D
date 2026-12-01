import type { LightTone } from './MeshViewer';

/**
 * Authoritative Viewport Event Contract.
 * All viewport custom events and their typed payloads are declared here.
 */
export const VIEWPORT_EVENTS = {
  /** Request MeshViewer to schedule a single on-demand render frame. */
  INVALIDATE_RENDER: 'invalidateViewportRender',
  /** Request MeshViewer to snap the camera to a cardinal or perspective preset. */
  SET_CAMERA_PRESET: 'setCameraPreset',
  /** Request the active mesh to orient one of its local axes toward the current view. */
  SET_MESH_ORIENTATION: 'setMeshOrientation',
  /** Request MeshViewer to capture a 1080p PNG snapshot of the mesh. */
  TAKE_SNAPSHOT: 'takeViewportSnapshot',
  /** Update MeshViewer studio lighting tone (key/fill/rim 3-point rig). */
  SET_LIGHTING: 'setViewportLighting',
  /** Update MeshViewer tone-mapping exposure. */
  SET_EXPOSURE: 'setViewportExposure',
  /** Broadcast live camera quaternion [x, y, z, w] for CameraTriad sync. */
  CAMERA_QUATERNION_SYNC: 'viewportCameraQuaternionSync',
  /** Orbit MeshViewer camera from interactive CameraTriad drag. */
  ORBIT_CAMERA_DELTA: 'viewportOrbitCameraDelta',
} as const;

export type CameraPresetKey =
  | 'front'
  | 'back'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'perspective';

export type MeshOrientationAxis =
  | 'positive-x'
  | 'negative-x'
  | 'positive-y'
  | 'negative-y'
  | 'positive-z'
  | 'negative-z';

export const invalidateViewportRender = (): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(VIEWPORT_EVENTS.INVALIDATE_RENDER));
  }
};

export const dispatchCameraPreset = (preset: CameraPresetKey): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<CameraPresetKey>(VIEWPORT_EVENTS.SET_CAMERA_PRESET, {
        detail: preset,
      }),
    );
  }
};

export const dispatchMeshOrientation = (axis: MeshOrientationAxis): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<MeshOrientationAxis>(VIEWPORT_EVENTS.SET_MESH_ORIENTATION, {
        detail: axis,
      }),
    );
  }
};

export const dispatchViewportSnapshot = (): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(VIEWPORT_EVENTS.TAKE_SNAPSHOT));
  }
};

export const dispatchViewportLighting = (tone: LightTone): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<{ tone: LightTone }>(VIEWPORT_EVENTS.SET_LIGHTING, {
        detail: { tone },
      }),
    );
  }
};

export const dispatchCameraQuaternionSync = (quat: [number, number, number, number]): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<[number, number, number, number]>(VIEWPORT_EVENTS.CAMERA_QUATERNION_SYNC, {
        detail: quat,
      }),
    );
  }
};

export const dispatchOrbitCameraDelta = (deltaX: number, deltaY: number): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<{ deltaX: number; deltaY: number }>(VIEWPORT_EVENTS.ORBIT_CAMERA_DELTA, {
        detail: { deltaX, deltaY },
      }),
    );
  }
};

export const dispatchViewportExposure = (exposure: number): void => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<number>(VIEWPORT_EVENTS.SET_EXPOSURE, {
        detail: exposure,
      }),
    );
  }
};
