import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  INITIAL_POINT_CLOUD_PREVIEW_STATE,
  isPointCloudStageVisible,
  reducePointCloudPreviewState,
  shouldHideSolidMeshForPreview,
} from './pointCloudStateMachine';
import {
  createFallbackCubeLogoParticles,
  sampleLogoParticlesFromRGBA,
} from './pointCloudSamplers';
import { PointCloudStage } from './PointCloudStage';

describe('PointCloudPreviewStateMachine', () => {
  it('transitions inactive -> logo_intro -> transitioning_to_mesh -> inactive', () => {
    let state = reducePointCloudPreviewState(INITIAL_POINT_CLOUD_PREVIEW_STATE, {
      type: 'JOB_STARTED',
    });
    assert.equal(state.phase, 'logo_intro');
    assert.equal(isPointCloudStageVisible(state.phase), true);
    assert.equal(shouldHideSolidMeshForPreview(state.phase), true);

    const duplicate = reducePointCloudPreviewState(state, { type: 'JOB_STARTED' });
    assert.equal(duplicate, state);

    state = reducePointCloudPreviewState(state, {
      type: 'MESH_LOADED',
      nowMs: 5000,
      reducedMotion: false,
    });
    assert.equal(state.phase, 'transitioning_to_mesh');
    assert.equal(isPointCloudStageVisible(state.phase), true);
    assert.equal(shouldHideSolidMeshForPreview(state.phase), false);

    state = reducePointCloudPreviewState(state, { type: 'TRANSITION_FINISHED' });
    assert.equal(state.phase, 'inactive');
    assert.equal(isPointCloudStageVisible(state.phase), false);
    assert.equal(shouldHideSolidMeshForPreview(state.phase), false);
  });

  it('skips fade animation on completion when reducedMotion is true', () => {
    const intro = reducePointCloudPreviewState(INITIAL_POINT_CLOUD_PREVIEW_STATE, {
      type: 'JOB_STARTED',
    });
    const done = reducePointCloudPreviewState(intro, {
      type: 'MESH_LOADED',
      nowMs: 500,
      reducedMotion: true,
    });
    assert.equal(done.phase, 'inactive');
  });

  it('resets to inactive on JOB_ENDED', () => {
    const intro = reducePointCloudPreviewState(INITIAL_POINT_CLOUD_PREVIEW_STATE, {
      type: 'JOB_STARTED',
    });
    const ended = reducePointCloudPreviewState(intro, { type: 'JOB_ENDED' });
    assert.equal(ended.phase, 'inactive');
  });
});

describe('pointCloudSamplers', () => {
  it('samples contour-weighted logo particles from RGBA image data', () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 12; x++) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 250;
        rgba[idx + 1] = 210;
        rgba[idx + 2] = 60;
        rgba[idx + 3] = 255;
      }
    }
    const cloud = sampleLogoParticlesFromRGBA(rgba, w, h, 3600);
    assert.equal(cloud.count, 3600);
    assert.equal(cloud.positions.length, 3600 * 3);
    assert.equal(cloud.colors.length, 3600 * 3);
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < cloud.positions.length; i++) {
      assert.ok(Number.isFinite(cloud.positions[i]));
      if (i % 3 === 2) {
        minZ = Math.min(minZ, cloud.positions[i]);
        maxZ = Math.max(maxZ, cloud.positions[i]);
      }
    }
    assert.ok(maxZ - minZ > 0.3, `expected 3D logo depth, got z-span=${maxZ - minZ}`);
  });

  it('falls back to isometric cube particles for empty or invalid RGBA data', () => {
    const fallback = createFallbackCubeLogoParticles(300);
    assert.equal(fallback.count, 300);
    assert.equal(fallback.positions.length, 900);
    assert.equal(fallback.colors.length, 900);

    const emptySample = sampleLogoParticlesFromRGBA(new Uint8ClampedArray(16 * 16 * 4), 16, 16, 300);
    assert.equal(emptySample.count, 300);
    assert.deepEqual(emptySample.positions, fallback.positions);
  });
});

describe('PointCloudStage', () => {
  it('manages logo_intro lifecycle, orbit lock, and clean disposal', () => {
    const scene = new THREE.Scene();
    const stage = new PointCloudStage(scene, 'medium');

    assert.equal(stage.phase, 'inactive');
    assert.equal(stage.isActive(), false);
    assert.equal(stage.isOrbitAllowed(), true);
    assert.equal(stage.shouldHideSolidMesh(), false);

    stage.startGeneration('job-1');
    assert.equal(stage.phase, 'logo_intro');
    assert.equal(stage.isActive(), true);
    assert.equal(stage.isOrbitAllowed(), false);
    assert.equal(stage.shouldHideSolidMesh(), true);
    assert.equal(stage.update(0.016), true);

    stage.beginCompletionTransition(false);
    assert.equal(stage.phase, 'transitioning_to_mesh');
    assert.equal(stage.isActive(), true);
    assert.equal(stage.isOrbitAllowed(), true);
    assert.equal(stage.shouldHideSolidMesh(), false);

    stage.stop();
    assert.equal(stage.phase, 'inactive');
    assert.equal(stage.isActive(), false);
    assert.equal(stage.update(0.016), false);

    stage.dispose();
  });
});
