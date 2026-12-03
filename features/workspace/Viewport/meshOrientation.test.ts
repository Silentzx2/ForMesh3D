import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  LIGHTING_PRESET_STUDIO,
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

describe('studio lighting preset', () => {
  it('keeps the combined direct lights below the former overexposed setup', () => {
    const directLightTotal =
      LIGHTING_PRESET_STUDIO.keyLightIntensity +
      LIGHTING_PRESET_STUDIO.fillLightIntensity +
      LIGHTING_PRESET_STUDIO.rimLightIntensity;

    assert.ok(directLightTotal < 2.5);
    assert.equal(LIGHTING_PRESET_STUDIO.exposure, 0.9);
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
