import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildUVSeamGeometry } from './uvSeams';

const quadPositions = [
  0, 0, 0,
  1, 0, 0,
  1, 1, 0,
  0, 1, 0,
];

describe('buildUVSeamGeometry', () => {
  it('marks only the UV island boundary for a consistent indexed quad', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(quadPositions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);

    const seams = buildUVSeamGeometry(geometry);
    assert.ok(seams);
    // Four outer edges, but the shared diagonal is not a seam.
    assert.equal(seams.getAttribute('position').count, 8);
  });

  it('marks a seam where split vertices share a position but not a UV', () => {
    // Two triangles with duplicated vertices on the shared diagonal. The right
    // triangle reuses (0,0)-(1,1) positions but maps them to different UVs.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0, 1, 0, 0, 1, 1, 0,
      0, 0, 0, 1, 1, 0, 0, 1, 0,
    ], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([
      0, 0, 1, 0, 1, 1,
      0.5, 0.5, 0.2, 0.8, 0, 1,
    ], 2));

    const seams = buildUVSeamGeometry(geometry);
    assert.ok(seams);
    // All five edges are seams: four boundaries plus the split diagonal.
    assert.equal(seams.getAttribute('position').count, 10);
  });

  it('returns null when the mesh has no UV attribute', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(quadPositions, 3));
    assert.equal(buildUVSeamGeometry(geometry), null);
  });
});
