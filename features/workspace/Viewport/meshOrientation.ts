import * as THREE from 'three';
import type { MeshOrientationAxis } from './viewportEvents';

const AXIS_DIRECTIONS: Record<MeshOrientationAxis, THREE.Vector3> = {
  'positive-x': new THREE.Vector3(1, 0, 0),
  'negative-x': new THREE.Vector3(-1, 0, 0),
  'positive-y': new THREE.Vector3(0, 1, 0),
  'negative-y': new THREE.Vector3(0, -1, 0),
  'positive-z': new THREE.Vector3(0, 0, 1),
  'negative-z': new THREE.Vector3(0, 0, -1),
};

/**
 * Compute the target quaternion that rotates the selected local axis to face
 * the camera direction. Returns a new quaternion; does not mutate the group.
 * Uses quaternion setFromUnitVectors (no Euler angles) so gimbal lock is impossible.
 */
export function computeTargetQuaternion(
  group: THREE.Group,
  axis: MeshOrientationAxis,
  cameraDirection: THREE.Vector3,
): THREE.Quaternion {
  const targetDirection = cameraDirection.clone().normalize();
  const currentAxisDirection = AXIS_DIRECTIONS[axis]
    .clone()
    .applyQuaternion(group.quaternion)
    .normalize();

  // If the axis already faces the camera (within epsilon), return identity
  const dot = currentAxisDirection.dot(targetDirection);
  if (dot > 0.9999) {
    return new THREE.Quaternion();
  }

  // Quaternion from current axis to target direction — no Euler angles, no gimbal lock
  return new THREE.Quaternion().setFromUnitVectors(currentAxisDirection, targetDirection);
}

/**
 * Reset the mesh group to identity orientation (no rotation applied).
 * Returns the identity quaternion.
 */
export function resetMeshOrientation(): THREE.Quaternion {
  return new THREE.Quaternion();
}

/**
 * Apply a target quaternion to the group around its world-space center,
 * so the mesh doesn't sink or drift when its center is offset from (0,0,0).
 */
export function applyQuaternionAroundCenter(
  group: THREE.Group,
  quaternion: THREE.Quaternion,
): void {
  const boxBefore = new THREE.Box3().setFromObject(group);
  const centerBefore = boxBefore.getCenter(new THREE.Vector3());

  group.quaternion.premultiply(quaternion).normalize();
  group.updateMatrixWorld(true);

  const boxAfter = new THREE.Box3().setFromObject(group);
  const centerAfter = boxAfter.getCenter(new THREE.Vector3());
  group.position.add(centerBefore.sub(centerAfter));
  group.updateMatrixWorld(true);
}

/**
 * Legacy wrapper: orient the selected local axis to face the camera,
 * rotating around the mesh's world-space center.
 * Kept for backward compatibility; new code should use computeTargetQuaternion
 * + applyQuaternionAroundCenter for smooth interpolation.
 */
export function orientMeshAxisToView(
  group: THREE.Group,
  axis: MeshOrientationAxis,
  cameraDirection: THREE.Vector3,
): void {
  const targetQuat = computeTargetQuaternion(group, axis, cameraDirection);
  applyQuaternionAroundCenter(group, targetQuat);
}

// ═════════════════════════════════════════════════════════════════════════════
// Lighting Presets — 3 lighting modes for crisp, detailed mesh viewing
// ══════════════════════════════════════════════════════════════════════════════

export type LightingMode = 'studio' | 'sunset' | 'arctic' | 'noir' | 'cyberpunk' | 'overcast';

export interface LightingPreset {
  mode: LightingMode;
  ambientIntensity: number;
  keyLightIntensity: number;
  keyLightColor: number;
  fillLightIntensity: number;
  fillLightColor: number;
  rimLightIntensity: number;
  rimLightColor: number;
  exposure: number;
  toneMapping: number; // THREE.ToneMapping value
}

/**
 * Studio lighting — balanced, crisp, true-to-life colors. No blown-out whites.
 * Good for accurate mesh inspection.
 */
export const LIGHTING_PRESET_STUDIO: LightingPreset = {
  mode: 'studio',
  ambientIntensity: 0.2,
  keyLightIntensity: 1.35,
  keyLightColor: 0xffffff,
  fillLightIntensity: 0.35,
  fillLightColor: 0xe8e8e8,
  rimLightIntensity: 0.65,
  rimLightColor: 0xffffff,
  exposure: 0.9,
  toneMapping: THREE.ACESFilmicToneMapping,
};

/**
 * Golden Sunset — warm amber key with cool twilight fill for cinematic warmth.
 */
export const LIGHTING_PRESET_SUNSET: LightingPreset = {
  mode: 'sunset',
  ambientIntensity: 0.2,
  keyLightIntensity: 1.48,
  keyLightColor: 0xffcf87,
  fillLightIntensity: 0.34,
  fillLightColor: 0x7aa2f7,
  rimLightIntensity: 0.95,
  rimLightColor: 0xff9e64,
  exposure: 0.92,
  toneMapping: THREE.ACESFilmicToneMapping,
};

/**
 * Arctic Rim — crisp daylight-blue key with sharp cyan rim for edge definition.
 */
export const LIGHTING_PRESET_ARCTIC: LightingPreset = {
  mode: 'arctic',
  ambientIntensity: 0.18,
  keyLightIntensity: 1.4,
  keyLightColor: 0xe8f6ff,
  fillLightIntensity: 0.32,
  fillLightColor: 0x9ad8ff,
  rimLightIntensity: 0.95,
  rimLightColor: 0x38bdf8,
  exposure: 0.89,
  toneMapping: THREE.ACESFilmicToneMapping,
};

/**
 * Rim Noir — high-contrast sculpted silhouette lighting with low ambient fill.
 */
export const LIGHTING_PRESET_NOIR: LightingPreset = {
  mode: 'noir',
  ambientIntensity: 0.12,
  keyLightIntensity: 1.45,
  keyLightColor: 0xf8fafc,
  fillLightIntensity: 0.18,
  fillLightColor: 0x94a3b8,
  rimLightIntensity: 1.15,
  rimLightColor: 0xffffff,
  exposure: 0.88,
  toneMapping: THREE.ACESFilmicToneMapping,
};

/**
 * Neon Dual-Tone — stylized cyan key and magenta rim for sci-fi/character showcase.
 */
export const LIGHTING_PRESET_CYBERPUNK: LightingPreset = {
  mode: 'cyberpunk',
  ambientIntensity: 0.16,
  keyLightIntensity: 1.25,
  keyLightColor: 0x67e8f9,
  fillLightIntensity: 0.42,
  fillLightColor: 0xc084fc,
  rimLightIntensity: 1.1,
  rimLightColor: 0xf472b6,
  exposure: 0.9,
  toneMapping: THREE.ACESFilmicToneMapping,
};

/**
 * Daylight Overcast — soft diffused outdoor illumination for even PBR inspection.
 */
export const LIGHTING_PRESET_OVERCAST: LightingPreset = {
  mode: 'overcast',
  ambientIntensity: 0.26,
  keyLightIntensity: 1.22,
  keyLightColor: 0xf8fafc,
  fillLightIntensity: 0.48,
  fillLightColor: 0xdbeafe,
  rimLightIntensity: 0.55,
  rimLightColor: 0xe2e8f0,
  exposure: 0.91,
  toneMapping: THREE.ACESFilmicToneMapping,
};

/**
 * Lookup table for all 6 studio lighting presets.
 */
export const LIGHTING_PRESETS: Record<LightingMode, LightingPreset> = {
  studio: LIGHTING_PRESET_STUDIO,
  sunset: LIGHTING_PRESET_SUNSET,
  arctic: LIGHTING_PRESET_ARCTIC,
  noir: LIGHTING_PRESET_NOIR,
  cyberpunk: LIGHTING_PRESET_CYBERPUNK,
  overcast: LIGHTING_PRESET_OVERCAST,
};

/**
 * Quality / performance tiers. Low-end devices use smaller shadow maps,
 * lower pixel ratio, and simpler tone mapping.
 */
export type QualityTier = 'low' | 'medium' | 'high';

export interface QualityConfig {
  tier: QualityTier;
  pixelRatio: number;
  antialias: boolean;
  toneMapping: number;
}

export const QUALITY_CONFIGS: Record<QualityTier, QualityConfig> = {
  low: {
    tier: 'low',
    pixelRatio: 1,
    antialias: false,
    toneMapping: THREE.LinearToneMapping,
  },
  medium: {
    tier: 'medium',
    pixelRatio: 1.5,
    antialias: true,
    toneMapping: THREE.ACESFilmicToneMapping,
  },
  high: {
    tier: 'high',
    pixelRatio: 1.5,
    antialias: true,
    toneMapping: THREE.ACESFilmicToneMapping,
  },
};

/**
 * Clamp the renderer's device pixel ratio to the selected quality tier.
 */
export function getTargetPixelRatio(devicePixelRatio: number, tier: QualityTier): number {
  const safeDeviceRatio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
    ? devicePixelRatio
    : 1;
  return Math.min(safeDeviceRatio, QUALITY_CONFIGS[tier].pixelRatio);
}

/**
 * Reduce render resolution under sustained slow frames and restore it gradually
 * when frame pacing recovers. The source mesh geometry is never modified.
 */
export function adaptPixelRatioForFrameTime(
  currentPixelRatio: number,
  targetPixelRatio: number,
  averageFrameTimeMs: number,
): number {
  if (
    !Number.isFinite(currentPixelRatio) ||
    !Number.isFinite(targetPixelRatio) ||
    !Number.isFinite(averageFrameTimeMs) ||
    currentPixelRatio <= 0 ||
    targetPixelRatio <= 0
  ) return currentPixelRatio;

  const minimumPixelRatio = Math.min(targetPixelRatio, 0.75);
  if (averageFrameTimeMs > 21) {
    return Math.max(minimumPixelRatio, currentPixelRatio - 0.125);
  }
  if (averageFrameTimeMs < 17.5) {
    return Math.min(targetPixelRatio, currentPixelRatio + 0.0625);
  }
  return currentPixelRatio;
}

/**
 * Detect device capability and return appropriate quality tier.
 * Reuses a caller-owned WebGL probe when supplied; otherwise releases its
 * temporary probe context after reading the device limits.
 */
export function detectQualityTier(
  providedContext?: WebGLRenderingContext | WebGL2RenderingContext | null,
): QualityTier {
  if (
    providedContext === undefined &&
    (typeof window === 'undefined' || typeof navigator === 'undefined')
  ) return 'medium';

  let canvas: HTMLCanvasElement | null = null;
  const gl = providedContext === undefined
    ? ((canvas = document.createElement('canvas')),
      canvas.getContext('webgl') || canvas.getContext('webgl2'))
    : providedContext;
  if (!gl) return 'low';

  try {
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const hardwareConcurrency = navigator.hardwareConcurrency || 2;

    if (maxTextureSize < 2048 || hardwareConcurrency <= 2) return 'low';
    if (maxTextureSize >= 4096 && hardwareConcurrency >= 4) return 'high';
    return 'medium';
  } finally {
    if (canvas) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
