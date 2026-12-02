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

export type LightingMode = 'studio' | 'warm' | 'cool' | 'neutral';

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
  shadowMapSize: number; // 512, 1024, 1080
  shadowBias: number;
  shadowNormalBias: number;
  shadowDarkness: number;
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
  shadowMapSize: 1080,
  shadowBias: -0.0002,
  shadowNormalBias: 0.015,
  shadowDarkness: 0.6,
};

/**
 * Warm lighting — cinematic, golden hour feel. Good for architectural/vase renders.
 * Slightly warmer key light, softer shadows.
 */
export const LIGHTING_PRESET_WARM: LightingPreset = {
  mode: 'warm',
  ambientIntensity: 0.2,
  keyLightIntensity: 1.45,
  keyLightColor: 0xffefc6,
  fillLightIntensity: 0.35,
  fillLightColor: 0xffd8a8,
  rimLightIntensity: 0.65,
  rimLightColor: 0xffd54f,
  exposure: 0.92,
  toneMapping: THREE.ACESFilmicToneMapping,
  shadowMapSize: 1080,
  shadowBias: -0.00025,
  shadowNormalBias: 0.018,
  shadowDarkness: 0.55,
};

/**
 * Cool lighting — clean, clinical, high contrast. Good for mechanical/technical meshes.
 * Crisp shadows, neutral whites, better edge definition.
 */
export const LIGHTING_PRESET_COOL: LightingPreset = {
  mode: 'cool',
  ambientIntensity: 0.18,
  keyLightIntensity: 1.4,
  keyLightColor: 0xe1f5fe,
  fillLightIntensity: 0.38,
  fillLightColor: 0xb3e5fc,
  rimLightIntensity: 0.68,
  rimLightColor: 0x81d4fa,
  exposure: 0.9,
  toneMapping: THREE.ACESFilmicToneMapping,
  shadowMapSize: 1080,
  shadowBias: -0.0002,
  shadowNormalBias: 0.015,
  shadowDarkness: 0.65,
};

/**
 * Neutral lighting — balanced between studio and cool. Safe default.
 */
export const LIGHTING_PRESET_NEUTRAL: LightingPreset = {
  mode: 'neutral',
  ambientIntensity: 0.2,
  keyLightIntensity: 1.35,
  keyLightColor: 0xffffff,
  fillLightIntensity: 0.35,
  fillLightColor: 0xffffff,
  rimLightIntensity: 0.65,
  rimLightColor: 0xffffff,
  exposure: 0.9,
  toneMapping: THREE.ACESFilmicToneMapping,
  shadowMapSize: 1080,
  shadowBias: -0.0002,
  shadowNormalBias: 0.015,
  shadowDarkness: 0.6,
};

/**
 * Lookup table for all lighting presets.
 */
export const LIGHTING_PRESETS: Record<LightingMode, LightingPreset> = {
  studio: LIGHTING_PRESET_STUDIO,
  warm: LIGHTING_PRESET_WARM,
  cool: LIGHTING_PRESET_COOL,
  neutral: LIGHTING_PRESET_NEUTRAL,
};

/**
 * Quality / performance tiers. Low-end devices use smaller shadow maps,
 * lower pixel ratio, and simpler tone mapping.
 */
export type QualityTier = 'low' | 'medium' | 'high';

export interface QualityConfig {
  tier: QualityTier;
  pixelRatio: number;
  shadowMapSize: number;
  antialias: boolean;
  toneMapping: number;
}

export const QUALITY_CONFIGS: Record<QualityTier, QualityConfig> = {
  low: {
    tier: 'low',
    pixelRatio: 1,
    shadowMapSize: 512,
    antialias: false,
    toneMapping: THREE.LinearToneMapping,
  },
  medium: {
    tier: 'medium',
    pixelRatio: 1.5,
    shadowMapSize: 1024,
    antialias: true,
    toneMapping: THREE.ACESFilmicToneMapping,
  },
  high: {
    tier: 'high',
    pixelRatio: 2,
    shadowMapSize: 1080,
    antialias: true,
    toneMapping: THREE.ACESFilmicToneMapping,
  },
};

/**
 * Detect device capability and return appropriate quality tier.
 * Checks canvas WebGL limits and navigator hardware concurrency.
 */
export function detectQualityTier(): QualityTier {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'medium';
  }
  const canvas = document.createElement('canvas');
  const gl =
    canvas.getContext('webgl') || canvas.getContext('webgl2');
  if (!gl) return 'low';

  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const hardwareConcurrency = navigator.hardwareConcurrency || 2;

  // Low-end: small texture size or few CPU cores
  if (maxTextureSize < 2048 || hardwareConcurrency <= 2) {
    return 'low';
  }
  // High-end: large texture size and 4+ cores
  if (maxTextureSize >= 4096 && hardwareConcurrency >= 4) {
    return 'high';
  }
  return 'medium';
}

/**
 * Apply a lighting preset to Three.js lights and renderer.
 * Updates intensities, colors, shadow settings, and tone mapping.
 */
export function applyLightingPreset(
  preset: LightingPreset,
  ambientLight: THREE.AmbientLight | null,
  keyLight: THREE.DirectionalLight | null,
  fillLight: THREE.DirectionalLight | null,
  rimLight: THREE.DirectionalLight | null,
  renderer: THREE.WebGLRenderer | null,
): void {
  if (ambientLight) ambientLight.intensity = preset.ambientIntensity;

  if (keyLight) {
    keyLight.intensity = preset.keyLightIntensity;
    keyLight.color.setHex(preset.keyLightColor);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = preset.shadowMapSize;
    keyLight.shadow.mapSize.height = preset.shadowMapSize;
    keyLight.shadow.bias = preset.shadowBias;
    keyLight.shadow.normalBias = preset.shadowNormalBias;
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 50;
    keyLight.shadow.camera.left = -10;
    keyLight.shadow.camera.right = 10;
    keyLight.shadow.camera.top = 10;
    keyLight.shadow.camera.bottom = -10;
    keyLight.shadow.mapSize.width = preset.shadowMapSize;
    keyLight.shadow.mapSize.height = preset.shadowMapSize;
    const shadowMap = keyLight.shadow.map as THREE.Texture | null;
    if (shadowMap) shadowMap.needsUpdate = true;
  }

  if (fillLight) {
    fillLight.intensity = preset.fillLightIntensity;
    fillLight.color.setHex(preset.fillLightColor);
    fillLight.castShadow = false;
  }

  if (rimLight) {
    rimLight.intensity = preset.rimLightIntensity;
    rimLight.color.setHex(preset.rimLightColor);
    rimLight.castShadow = false;
  }

  if (renderer) {
    renderer.toneMapping = preset.toneMapping as THREE.ToneMapping;
    renderer.toneMappingExposure = preset.exposure;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  }
}
