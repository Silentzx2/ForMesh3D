import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  LIGHTING_PRESET_STUDIO,
  LIGHTING_PRESETS,
  QUALITY_CONFIGS,
  applyTextureAnisotropy,
  getTargetPixelRatio,
  adaptPixelRatioForFrameTime,
  orientMeshAxisToView,
} from './meshOrientation';
import type { MeshOrientationAxis } from './viewportEvents';

const AXES: Array<[MeshOrientationAxis, THREE.Vector3]> = [
  ['positive-x', new THREE.Vector3(1, 0, 0)],
  ['negative-x', new THREE.Vector3(-1, 0, 0)],
  ['positive-y', new THREE.Vector3(0, 1, 0)],
  ['negative-y', new THREE.Vector3(0, -1, 0)],
  ['positive-z', new THREE.Vector3(0, 0, 1)],
  ['negative-z', new THREE.Vector3(0, 0, -1)],
];

describe('viewport lighting configuration', () => {
  it('uses the tuned Studio balance and Neutral tone mapping', () => {
    assert.equal(LIGHTING_PRESET_STUDIO.ambientIntensity, 0.06);
    assert.equal(LIGHTING_PRESET_STUDIO.keyLightIntensity, 1.2);
    assert.equal(LIGHTING_PRESET_STUDIO.fillLightIntensity, 0.48);
    assert.equal(LIGHTING_PRESET_STUDIO.rimLightIntensity, 1.6);
    assert.equal(LIGHTING_PRESET_STUDIO.exposure, 1.0);
    assert.equal(LIGHTING_PRESET_STUDIO.toneMapping, THREE.NeutralToneMapping);
  });

  it('uses Neutral tone mapping across all quality tiers and lighting presets', () => {
    for (const config of Object.values(QUALITY_CONFIGS)) {
      assert.equal(config.toneMapping, THREE.NeutralToneMapping);
    }
    for (const preset of Object.values(LIGHTING_PRESETS)) {
      assert.equal(preset.toneMapping, THREE.NeutralToneMapping);
    }
  });

  it('keeps all six preset intensities aligned with the documented tuning', () => {
    const expected = {
      studio: [1.2, 0.48, 1.6, 0.06, 1.0],
      sunset: [1.3, 0.5, 1.7, 0.06, 1.0],
      arctic: [1.25, 0.5, 1.6, 0.06, 1.0],
      noir: [1.3, 0.25, 1.8, 0.04, 0.95],
      cyberpunk: [1.1, 0.5, 1.5, 0.05, 1.0],
      overcast: [1.0, 0.6, 0.9, 0.1, 1.0],
    } as const;

    for (const [mode, values] of Object.entries(expected)) {
      const preset = LIGHTING_PRESETS[mode as keyof typeof LIGHTING_PRESETS];
      assert.deepEqual(
        [
          preset.keyLightIntensity,
          preset.fillLightIntensity,
          preset.rimLightIntensity,
          preset.ambientIntensity,
          preset.exposure,
        ],
        values,
      );
    }
  });
});

describe('PBR texture anisotropy', () => {
  it('updates PBR maps on material arrays and only reuploads shared textures once', () => {
    const textures = Array.from({ length: 6 }, () => new THREE.Texture());
    const firstMaterial = new THREE.MeshStandardMaterial({
      map: textures[0],
      normalMap: textures[1],
      roughnessMap: textures[2],
    });
    const secondMaterial = new THREE.MeshStandardMaterial({
      metalnessMap: textures[3],
      aoMap: textures[4],
      emissiveMap: textures[5],
    });
    const sharedMaterial = new THREE.MeshStandardMaterial({ map: textures[0] });
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), [firstMaterial, secondMaterial]));
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), sharedMaterial));

    applyTextureAnisotropy(root, 8);

    for (const texture of textures) {
      assert.equal(texture.anisotropy, 8);
      assert.equal(texture.version, 1);
    }

    applyTextureAnisotropy(root, 8);
    for (const texture of textures) {
      assert.equal(texture.version, 1);
      texture.dispose();
    }
    firstMaterial.dispose();
    secondMaterial.dispose();
    sharedMaterial.dispose();
    root.traverse((child) => {
      if (child instanceof THREE.Mesh) child.geometry.dispose();
    });
  });
});

describe('orientMeshAxisToView', () => {
  for (const [axis, localDirection] of AXES) {
    it(`points ${axis} toward the current view without changing the view direction`, () => {
      const group = new THREE.Group();
      group.quaternion.setFromEuler(new THREE.Euler(0.37, -0.61, 0.23));

      const cameraDirection = new THREE.Vector3(0.31, 0.72, 0.62).normalize();
      const originalCameraDirection = cameraDirection.clone();

      orientMeshAxisToView(group, axis, cameraDirection);

      const resultingAxis = localDirection.clone().applyQuaternion(group.quaternion).normalize();
      assert.ok(resultingAxis.dot(cameraDirection) > 0.999999);
      assert.ok(cameraDirection.distanceTo(originalCameraDirection) < 1e-12);
      assert.ok(Math.abs(group.quaternion.length() - 1) < 1e-12);
    });
  }

  it('ignores a zero-length view direction', () => {
    const group = new THREE.Group();
    group.rotation.set(0.2, 0.4, -0.3);
    const originalQuaternion = group.quaternion.clone();

    orientMeshAxisToView(group, 'positive-x', new THREE.Vector3());

    assert.ok(group.quaternion.angleTo(originalQuaternion) < 1e-12);
  });

  it('keeps child mesh world position fixed when rotating (no sink/move)', () => {
    const group = new THREE.Group();
    // Simulate a mesh sitting on ground: group at origin, child lifted above origin.
    const child = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    child.position.set(0, 1, 0);
    child.updateMatrixWorld();
    group.add(child);
    group.updateMatrixWorld(true);

    const cameraDirection = new THREE.Vector3(0.31, 0.72, 0.62).normalize();

    const boxBefore = new THREE.Box3().setFromObject(group);
    const centerBefore = boxBefore.getCenter(new THREE.Vector3());

    orientMeshAxisToView(group, 'positive-y', cameraDirection);

    const boxAfter = new THREE.Box3().setFromObject(group);
    const centerAfter = boxAfter.getCenter(new THREE.Vector3());
    assert.ok(
      centerBefore.distanceTo(centerAfter) < 1e-10,
      'world-space center must stay fixed after orientation rotation',
    );
  });
});

describe('adaptive viewport rendering quality', () => {
  it('caps device pixel ratio at the detected quality tier', () => {
    assert.equal(getTargetPixelRatio(2.5, 'low'), 1);
    assert.equal(getTargetPixelRatio(2.5, 'medium'), 1.5);
    assert.equal(getTargetPixelRatio(2.5, 'high'), 1.5);
    assert.equal(getTargetPixelRatio(0, 'high'), 1);
  });

  it('reduces pixel ratio in 0.25 steps on sustained slow frames without crossing its floor', () => {
    assert.equal(adaptPixelRatioForFrameTime(1.5, 2, 24), 1.25);
    assert.equal(adaptPixelRatioForFrameTime(0.8, 2, 24), 0.75);
  });

  it('restores pixel ratio in 0.25 steps when frame pacing recovers', () => {
    assert.equal(adaptPixelRatioForFrameTime(1, 2, 16), 1.25);
    assert.equal(adaptPixelRatioForFrameTime(1.85, 2, 16), 2);
    assert.equal(adaptPixelRatioForFrameTime(2, 2, 16), 2);
  });

  it('keeps the current pixel ratio inside the hysteresis band', () => {
    assert.equal(adaptPixelRatioForFrameTime(1.25, 2, 19), 1.25);
  });
});
