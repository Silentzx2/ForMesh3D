import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export const BUNDLED_LIBRARY_URL = '/animations/UAL1_Standard.glb';

export interface BundledMotionLibrary {
  scene: THREE.Group;
  clips: THREE.AnimationClip[];
  sourceMesh: THREE.SkinnedMesh;
}

let cached: Promise<BundledMotionLibrary> | null = null;

/** Load the CC0 Quaternius UAL GLB once and expose its clips and source skeleton. */
export function loadBundledMotionLibrary(): Promise<BundledMotionLibrary> {
  if (!cached) {
    cached = new GLTFLoader().loadAsync(BUNDLED_LIBRARY_URL).then((gltf) => {
      let sourceMesh: THREE.SkinnedMesh | null = null;
      gltf.scene.traverse((node) => {
        if (!sourceMesh && node instanceof THREE.SkinnedMesh && node.skeleton) sourceMesh = node;
      });
      if (!sourceMesh) throw new Error('Bundled animation library has no skinned source mesh.');
      return { scene: gltf.scene, clips: gltf.animations, sourceMesh: sourceMesh as THREE.SkinnedMesh };
    }).catch((error: unknown) => {
      cached = null;
      throw error;
    });
  }
  return cached;
}

/** Drop the in-memory bundle cache so the next load refetches the GLB (useful for HMR). */
export function clearBundledMotionLibraryCache(): void {
  cached = null;
}
