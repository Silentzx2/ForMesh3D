import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  INITIAL_POINT_CLOUD_PREVIEW_STATE,
  SPECIALIST_INTRO_MIN_MS,
  reducePointCloudPreviewState,
} from './pointCloudStateMachine';
import {
  parseFmpcPointCloud,
  sampleLogoParticlesFromRGBA,
  samplePointCloudFromObject3D,
} from './pointCloudSamplers';

function buildFmpcBuffer(points: Array<[number, number, number]>, colors?: Array<[number, number, number]>): ArrayBuffer {
  const hasRgb = Boolean(colors && colors.length === points.length);
  const headerSize = 16;
  const xyzBytes = points.length * 12;
  const rgbBytes = hasRgb ? points.length * 3 : 0;
  const buf = new ArrayBuffer(headerSize + xyzBytes + rgbBytes);
  const view = new DataView(buf);
  view.setUint32(0, 0x43504d46, true); // 'FMPC'
  view.setUint16(4, 1, true);
  view.setUint16(6, hasRgb ? 1 : 0, true);
  view.setUint32(8, points.length, true);
  view.setUint32(12, 0, true);

  const f32 = new Float32Array(buf, headerSize, points.length * 3);
  for (let i = 0; i < points.length; i++) {
    f32[i * 3] = points[i][0];
    f32[i * 3 + 1] = points[i][1];
    f32[i * 3 + 2] = points[i][2];
  }
  if (hasRgb && colors) {
    const u8 = new Uint8Array(buf, headerSize + xyzBytes, points.length * 3);
    for (let i = 0; i < colors.length; i++) {
      u8[i * 3] = colors[i][0];
      u8[i * 3 + 1] = colors[i][1];
      u8[i * 3 + 2] = colors[i][2];
    }
  }
  return buf;
}

describe('PointCloudPreviewStateMachine', () => {
  it('transitions inactive -> logo_intro -> intermediate_cloud -> transitioning_to_mesh -> inactive', () => {
    let state = reducePointCloudPreviewState(INITIAL_POINT_CLOUD_PREVIEW_STATE, {
      type: 'JOB_STARTED',
      nowMs: 1000,
    });
    assert.equal(state.phase, 'logo_intro');
    assert.equal(state.previewSeq, 0);

    // Rejects non-positive or stale sequence
    const ignored = reducePointCloudPreviewState(state, { type: 'PREVIEW_ARRIVED', previewSeq: 0 });
    assert.equal(ignored.phase, 'logo_intro');

    state = reducePointCloudPreviewState(state, { type: 'PREVIEW_ARRIVED', previewSeq: 1 });
    assert.equal(state.phase, 'intermediate_cloud');
    assert.equal(state.sourceKind, 'backend');
    assert.equal(state.previewSeq, 1);

    const stale = reducePointCloudPreviewState(state, { type: 'PREVIEW_ARRIVED', previewSeq: 1 });
    assert.equal(stale, state);

    state = reducePointCloudPreviewState(state, { type: 'MESH_LOADED', nowMs: 5000, reducedMotion: false });
    assert.equal(state.phase, 'transitioning_to_mesh');

    state = reducePointCloudPreviewState(state, { type: 'TRANSITION_FINISHED' });
    assert.equal(state.phase, 'inactive');
  });

  it('guards specialist input_mesh transition until minIntroMs elapses', () => {
    const intro = reducePointCloudPreviewState(INITIAL_POINT_CLOUD_PREVIEW_STATE, {
      type: 'JOB_STARTED',
      nowMs: 1000,
    });
    const tooEarly = reducePointCloudPreviewState(intro, {
      type: 'SOURCE_CLOUD_READY',
      nowMs: 1000 + SPECIALIST_INTRO_MIN_MS - 100,
    });
    assert.equal(tooEarly.phase, 'logo_intro');

    const ready = reducePointCloudPreviewState(intro, {
      type: 'SOURCE_CLOUD_READY',
      nowMs: 1000 + SPECIALIST_INTRO_MIN_MS,
    });
    assert.equal(ready.phase, 'intermediate_cloud');
    assert.equal(ready.sourceKind, 'input_mesh');
  });

  it('skips fade animation on completion when reducedMotion is true', () => {
    const intro = reducePointCloudPreviewState(INITIAL_POINT_CLOUD_PREVIEW_STATE, {
      type: 'JOB_STARTED',
      nowMs: 100,
    });
    const done = reducePointCloudPreviewState(intro, {
      type: 'MESH_LOADED',
      nowMs: 500,
      reducedMotion: true,
    });
    assert.equal(done.phase, 'inactive');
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
    const cloud = sampleLogoParticlesFromRGBA(rgba, w, h, 300);
    assert.equal(cloud.count, 300);
    assert.equal(cloud.positions.length, 900);
    assert.equal(cloud.colors.length, 900);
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

  it('parses FMPC binary point clouds and normalizes to ground-centered viewer frame', () => {
    const buf = buildFmpcBuffer(
      [
        [-10, 0, -5],
        [10, 10, 5],
        [0, 5, 0],
      ],
      [
        [255, 0, 0],
        [0, 255, 0],
        [0, 0, 255],
      ],
    );
    const cloud = parseFmpcPointCloud(buf, 12);
    assert.equal(cloud.count, 12);
    for (let i = 0; i < cloud.count; i++) {
      const y = cloud.positions[i * 3 + 1];
      assert.ok(y >= -0.05 && y <= 2.05, `unexpected normalized y=${y}`);
    }
  });

  it('rejects invalid FMPC buffers cleanly', () => {
    assert.throws(() => parseFmpcPointCloud(new ArrayBuffer(8), 10), /shorter than 16-byte/);
    const badMagic = new ArrayBuffer(32);
    assert.throws(() => parseFmpcPointCloud(badMagic, 10), /Invalid FMPC magic/);
  });

  it('samples surface points from a Three.js mesh object', () => {
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshStandardMaterial());
    group.add(mesh);
    const cloud = samplePointCloudFromObject3D(group, 256);
    assert.ok(cloud !== null);
    assert.equal(cloud.count, 256);
    for (let i = 0; i < cloud.count; i++) {
      const y = cloud.positions[i * 3 + 1];
      assert.ok(y >= -0.05 && y <= 2.05);
    }
  });
});
