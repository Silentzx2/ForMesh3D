import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cloneObjectForExport } from './clientExporters';

describe('cloneObjectForExport', () => {
  it('preserves skinned mesh bindings in the cloned hierarchy', () => {
    const root = new THREE.Group();
    const bone = new THREE.Bone();
    bone.name = 'root_bone';
    root.add(bone);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      1, 0, 0,
      0, 1, 0,
    ], 3));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([
      0, 0, 0, 0,
      0, 0, 0, 0,
      0, 0, 0, 0,
    ], 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([
      1, 0, 0, 0,
      1, 0, 0, 0,
      1, 0, 0, 0,
    ], 4));

    const skinnedMesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
    root.add(skinnedMesh);
    root.updateMatrixWorld(true);
    skinnedMesh.bind(new THREE.Skeleton([bone]));

    const clone = cloneObjectForExport(root);
    const clonedBone = clone.getObjectByName('root_bone');
    const clonedMesh = clone.children.find((node) => node instanceof THREE.SkinnedMesh) as THREE.SkinnedMesh;

    assert.ok(clonedBone);
    assert.notEqual(clonedBone, bone);
    assert.equal(clonedMesh.skeleton.bones[0], clonedBone);
  });

  it('restores original materials and exploded positions without mutating the source', () => {
    const root = new THREE.Group();
    const originalMaterial = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const hoverMaterial = new THREE.MeshStandardMaterial({ color: 0x0000ff });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), hoverMaterial);
    mesh.position.set(8, 0, 0);
    mesh.userData.__hoverOriginalMaterial = originalMaterial;
    mesh.userData.__origPos = new THREE.Vector3(1, 2, 3);
    root.add(mesh);

    const clone = cloneObjectForExport(root);
    const clonedMesh = clone.children[0] as THREE.Mesh;

    assert.equal(clonedMesh.material, originalMaterial);
    assert.deepEqual(clonedMesh.position.toArray(), [1, 2, 3]);
    assert.equal(mesh.material, hoverMaterial);
    assert.deepEqual(mesh.position.toArray(), [8, 0, 0]);
    assert.equal(clonedMesh.userData.__origPos, undefined);
    assert.equal(clonedMesh.userData.__hoverOriginalMaterial, undefined);
  });

  it('removes viewport-only overlays from exported clones', () => {
    const root = new THREE.Group();
    const overlay = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    overlay.name = 'wire_overlay';
    overlay.userData.__isWireframeOverlay = true;
    root.add(overlay);

    const seam = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial(),
    );
    seam.name = 'seam_overlay';
    seam.userData.__isSeamLine = true;
    root.add(seam);

    const clone = cloneObjectForExport(root);
    assert.equal(clone.getObjectByName('wire_overlay'), undefined);
    assert.equal(clone.getObjectByName('seam_overlay'), undefined);
  });
});
