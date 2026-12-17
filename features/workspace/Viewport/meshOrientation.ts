import { resolveCssColor } from '@/lib/utils';
import * as THREE from 'three';
import type { MeshOrientationAxis } from './viewportEvents';

/**
 * Apply device-supported anisotropic filtering to PBR texture maps.
 * The caller supplies the renderer capability, already capped for viewport cost.
 * Shared textures are updated once even when referenced by multiple materials.
 */
export function applyTextureAnisotropy(object: THREE.Object3D, maxAnisotropy: number): void {
  const updatedTextures = new Set<THREE.Texture>();
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const material of materials) {
      const pbrMaterial = material as THREE.MeshStandardMaterial;
      const textures = [
        pbrMaterial.map,
        pbrMaterial.normalMap,
        pbrMaterial.roughnessMap,
        pbrMaterial.metalnessMap,
        pbrMaterial.aoMap,
        pbrMaterial.emissiveMap,
      ];
      for (const texture of textures) {
        if (!texture || updatedTextures.has(texture)) continue;
        updatedTextures.add(texture);
        if (texture.anisotropy !== maxAnisotropy) {
          texture.anisotropy = maxAnisotropy;
          texture.needsUpdate = true;
        }
      }
    }
  });
}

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
  keyLightColor: string;
  fillLightIntensity: number;
  fillLightColor: string;
  rimLightIntensity: number;
  rimLightColor: string;
  exposure: number;
  toneMapping: number; // THREE.ToneMapping value
}

/**
 * Studio lighting — balanced, crisp, true-to-life colors. No blown-out whites.
 * Good for accurate mesh inspection.
 */
export const LIGHTING_PRESET_STUDIO: LightingPreset = {
  mode: 'studio',
  ambientIntensity: 0.03,
  keyLightIntensity: 0.7,
  keyLightColor: 'var(--light-studio-key)',
  fillLightIntensity: 0.25,
  fillLightColor: 'var(--light-orientation-studio-fill)',
  rimLightIntensity: 0.8,
  rimLightColor: 'var(--three-white)',
  exposure: 1.0,
  toneMapping: THREE.NeutralToneMapping,
};

/**
 * Golden Sunset — warm amber key with cool twilight fill for cinematic warmth.
 */
export const LIGHTING_PRESET_SUNSET: LightingPreset = {
  mode: 'sunset',
  ambientIntensity: 0.03,
  keyLightIntensity: 0.75,
  keyLightColor: 'var(--light-sunset-key)',
  fillLightIntensity: 0.25,
  fillLightColor: 'var(--light-sunset-fill)',
  rimLightIntensity: 0.85,
  rimLightColor: 'var(--light-sunset-rim)',
  exposure: 1.0,
  toneMapping: THREE.NeutralToneMapping,
};

/**
 * Arctic Rim — crisp daylight-blue key with sharp cyan rim for edge definition.
 */
export const LIGHTING_PRESET_ARCTIC: LightingPreset = {
  mode: 'arctic',
  ambientIntensity: 0.03,
  keyLightIntensity: 0.7,
  keyLightColor: 'var(--light-arctic-key)',
  fillLightIntensity: 0.25,
  fillLightColor: 'var(--light-arctic-fill)',
  rimLightIntensity: 0.8,
  rimLightColor: 'var(--light-arctic-rim)',
  exposure: 1.0,
  toneMapping: THREE.NeutralToneMapping,
};

/**
 * Rim Noir — high-contrast sculpted silhouette lighting with low ambient fill.
 */
export const LIGHTING_PRESET_NOIR: LightingPreset = {
  mode: 'noir',
  ambientIntensity: 0.02,
  keyLightIntensity: 0.75,
  keyLightColor: 'var(--light-noir-key)',
  fillLightIntensity: 0.12,
  fillLightColor: 'var(--light-noir-fill)',
  rimLightIntensity: 0.9,
  rimLightColor: 'var(--light-noir-rim)',
  exposure: 0.95,
  toneMapping: THREE.NeutralToneMapping,
};

/**
 * Neon Dual-Tone — stylized cyan key and magenta rim for sci-fi/character showcase.
 */
export const LIGHTING_PRESET_CYBERPUNK: LightingPreset = {
  mode: 'cyberpunk',
  ambientIntensity: 0.025,
  keyLightIntensity: 0.6,
  keyLightColor: 'var(--light-cyberpunk-key)',
  fillLightIntensity: 0.25,
  fillLightColor: 'var(--light-cyberpunk-fill)',
  rimLightIntensity: 0.75,
  rimLightColor: 'var(--light-cyberpunk-rim)',
  exposure: 1.0,
  toneMapping: THREE.NeutralToneMapping,
};

/**
 * Daylight Overcast — soft diffused outdoor illumination for even PBR inspection.
 */
export const LIGHTING_PRESET_OVERCAST: LightingPreset = {
  mode: 'overcast',
  ambientIntensity: 0.05,
  keyLightIntensity: 0.6,
  keyLightColor: 'var(--light-overcast-key)',
  fillLightIntensity: 0.3,
  fillLightColor: 'var(--light-overcast-fill)',
  rimLightIntensity: 0.45,
  rimLightColor: 'var(--light-overcast-rim)',
  exposure: 1.0,
  toneMapping: THREE.NeutralToneMapping,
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
 * lower pixel ratio while preserving color with Neutral tone mapping.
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
    toneMapping: THREE.NeutralToneMapping,
  },
  medium: {
    tier: 'medium',
    pixelRatio: 1.5,
    antialias: true,
    toneMapping: THREE.NeutralToneMapping,
  },
  high: {
    tier: 'high',
    pixelRatio: 1.5,
    antialias: true,
    toneMapping: THREE.NeutralToneMapping,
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
    return Math.max(minimumPixelRatio, currentPixelRatio - 0.25);
  }
  if (averageFrameTimeMs < 17.5) {
    return Math.min(targetPixelRatio, currentPixelRatio + 0.25);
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
