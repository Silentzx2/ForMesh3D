import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { collectMeshStats } from './meshStats';

describe('collectMeshStats', () => {
  it('counts indexed faces, vertices, unique edges and material instances', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      1, 0, 0,
      1, 1, 0,
      0, 1, 0,
    ], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);

    const material = new THREE.MeshStandardMaterial();
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry, material));

    const stats = collectMeshStats(group);

    assert.equal(stats?.vertices, 4);
    assert.equal(stats?.triangles, 2);
    assert.equal(stats?.edges, 5);
    assert.equal(stats?.materials, 1);
    assert.deepEqual(stats?.dimensions, { x: 1, y: 1, z: 0 });

    geometry.dispose();
    material.dispose();
  });

  it('deduplicates coincident positions when counting non-indexed edges', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0, 1, 0, 0, 1, 1, 0,
      0, 0, 0, 1, 1, 0, 0, 1, 0,
    ], 3));
    const material = new THREE.MeshStandardMaterial();
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry, material));

    const stats = collectMeshStats(group);

    assert.equal(stats?.vertices, 6);
    assert.equal(stats?.triangles, 2);
    assert.equal(stats?.edges, 5);

    geometry.dispose();
    material.dispose();
  });

  it('uses supplied native bounds for dimensions', () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshStandardMaterial();
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry, material));
    const nativeBounds = new THREE.Box3(
      new THREE.Vector3(-2, -1, -3),
      new THREE.Vector3(2, 1, 3),
    );

    const stats = collectMeshStats(group, nativeBounds);

    assert.deepEqual(stats?.dimensions, { x: 4, y: 2, z: 6 });
    geometry.dispose();
    material.dispose();
  });

  it('counts instanced geometry once per instance', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
    ], 3));
    geometry.setIndex([0, 1, 2]);
    const material = new THREE.MeshStandardMaterial();
    const group = new THREE.Group();
    group.add(new THREE.InstancedMesh(geometry, material, 2));

    const stats = collectMeshStats(group);

    assert.equal(stats?.vertices, 6);
    assert.equal(stats?.triangles, 2);
    assert.equal(stats?.edges, 6);
    assert.equal(stats?.materials, 1);

    geometry.dispose();
    material.dispose();
  });

  it('caps edge counting at 80k faces for non-indexed meshes while still counting indexed meshes above 80k', () => {
    const faceCount = 80_001;
    const nonIndexed = new THREE.BufferGeometry();
    nonIndexed.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(faceCount * 9), 3));
    const material = new THREE.MeshStandardMaterial();
    const nonIndexedGroup = new THREE.Group();
    nonIndexedGroup.add(new THREE.Mesh(nonIndexed, material));

    const nonIndexedStats = collectMeshStats(nonIndexedGroup);
    assert.equal(nonIndexedStats?.triangles, faceCount);
    assert.equal(nonIndexedStats?.edges, undefined);

    // Build an indexed strip of 80,001 independent triangles sharing vertices? Or 1 vertex array of length 80,003:
    const indexed = new THREE.BufferGeometry();
    const verts = new Float32Array((faceCount + 2) * 3);
    for (let i = 0; i < faceCount + 2; i++) verts[i * 3] = i * 0.01;
    const indices = new Uint32Array(faceCount * 3);
    for (let f = 0; f < faceCount; f++) {
      indices[f * 3] = f;
      indices[f * 3 + 1] = f + 1;
      indices[f * 3 + 2] = f + 2;
    }
    indexed.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    indexed.setIndex(new THREE.BufferAttribute(indices, 1));
    const indexedGroup = new THREE.Group();
    indexedGroup.add(new THREE.Mesh(indexed, material));

    const indexedStats = collectMeshStats(indexedGroup);
    assert.equal(indexedStats?.triangles, faceCount);
    assert.ok((indexedStats?.edges ?? 0) > 0);

    nonIndexed.dispose();
    indexed.dispose();
    material.dispose();
  });
});
