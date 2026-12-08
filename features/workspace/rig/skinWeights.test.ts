import { describe, expect, it } from 'bun:test';
import * as THREE from 'three';
import { NodeIO } from '@gltf-transform/core';
import type { RigBone } from '@/stores/useRigStore';
import { exportRiggedGlb } from '../utils/clientExporters';
import {
  buildBoneSegments,
  buildExportBoneNameMap,
  computeDistanceSkinWeights,
  computeSkinWeightsAsync,
} from './skinWeights';

describe('skinWeights solver', () => {
  it('produces at most 4 unique influences summing to 1 ± 1e-5, including d=0', () => {
    const bones: RigBone[] = [
      { id: 'hips', name: 'Hips', parentId: null, position: [0, 0, 0], role: 'Hips', visible: true },
      { id: 'spine', name: 'Spine', parentId: 'hips', position: [0, 1, 0], role: 'Spine', visible: true },
      { id: 'neck', name: 'Neck', parentId: 'spine', position: [0, 1, 0], role: 'Neck', visible: true },
      { id: 'arm_l', name: 'ArmL', parentId: 'spine', position: [-1, 0.8, 0], role: 'LeftUpperArm', visible: true },
      { id: 'arm_r', name: 'ArmR', parentId: 'spine', position: [1, 0.8, 0], role: 'RightUpperArm', visible: true },
      { id: 'leg_l', name: 'LegL', parentId: 'hips', position: [-0.3, -1, 0], role: 'LeftUpperLeg', visible: true },
    ];
    const worldPositions: [number, number, number][] = [
      [0, 0, 0],
      [0, 1, 0],
      [0, 2, 0],
      [-1, 1.8, 0],
      [1, 1.8, 0],
      [-0.3, -1, 0],
    ];
    const segments = buildBoneSegments(bones, worldPositions);

    // Include a vertex at (0, 0, 0) (exact d=0 on Hips) and several off-axis vertices
    const verts = new Float32Array([
      0, 0, 0,
      0, 1.5, 0,
      -0.8, 1.7, 0.2,
      0.9, 1.8, -0.1,
      -0.25, -0.9, 0.05,
    ]);
    const res = computeDistanceSkinWeights(verts, segments);
    expect(res).not.toBeNull();
    const { skinIndices, skinWeights } = res!;

    const vertexCount = verts.length / 3;
    for (let v = 0; v < vertexCount; v++) {
      const base = v * 4;
      const sum =
        skinWeights[base] +
        skinWeights[base + 1] +
        skinWeights[base + 2] +
        skinWeights[base + 3];
      expect(Math.abs(sum - 1)).toBeLessThan(1e-5);

      const usedBones = new Set<number>();
      for (let k = 0; k < 4; k++) {
        const w = skinWeights[base + k];
        const idx = skinIndices[base + k];
        expect(Number.isFinite(w)).toBe(true);
        expect(w).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(bones.length);
        if (w > 0) {
          expect(usedBones.has(idx)).toBe(false);
          usedBones.add(idx);
        }
      }
      expect(usedBones.size).toBeLessThanOrEqual(4);
      expect(usedBones.size).toBeGreaterThanOrEqual(1);
    }
    // Vertex 0 is at Hips (0, 0, 0), so bone 0 must dominate
    expect(skinIndices[0]).toBe(0);
    expect(skinWeights[0]).toBeGreaterThan(0.99);
  });

  it('binds 200,000 vertices across 30 bones quickly and supports abort cancellation', async () => {
    const bones: RigBone[] = [];
    const worldPositions: [number, number, number][] = [];
    for (let i = 0; i < 30; i++) {
      bones.push({
        id: `b${i}`,
        name: `Bone_${i}`,
        parentId: i === 0 ? null : `b${i - 1}`,
        position: [0, 0.1, 0],
        role: null,
        visible: true,
      });
      worldPositions.push([0, i * 0.1, 0]);
    }
    const segments = buildBoneSegments(bones, worldPositions);

    const vCount = 200_000;
    const verts = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      verts[i * 3] = ((i % 97) - 48) * 0.02;
      verts[i * 3 + 1] = ((i % 290) * 0.01);
      verts[i * 3 + 2] = (((i * 7) % 53) - 26) * 0.02;
    }

    let lastProgress = 0;
    const t0 = performance.now();
    const res = computeDistanceSkinWeights(verts, segments, {
      onProgress: (p) => {
        lastProgress = p;
      },
    });
    const elapsedMs = performance.now() - t0;

    expect(res).not.toBeNull();
    expect(lastProgress).toBe(1);
    expect(elapsedMs).toBeLessThan(2000);
    // Spot-check normalized sum at start, middle, and end
    for (const v of [0, 99_999, 199_999]) {
      const b = v * 4;
      const sum = res!.skinWeights[b] + res!.skinWeights[b + 1] + res!.skinWeights[b + 2] + res!.skinWeights[b + 3];
      expect(Math.abs(sum - 1)).toBeLessThan(1e-5);
    }

    const ac = new AbortController();
    ac.abort();
    await expect(computeSkinWeightsAsync(verts, segments, { signal: ac.signal })).rejects.toThrow();
  });

  it('maps Mixamo naming preset from Godot humanoid roles and keeps custom names unique', () => {
    const bones: RigBone[] = [
      { id: '1', name: 'Pelvis', parentId: null, position: [0, 0, 0], role: 'Hips', visible: true },
      { id: '2', name: 'ChestNode', parentId: '1', position: [0, 0.3, 0], role: 'Chest', visible: true },
      { id: '3', name: 'UpperArm', parentId: '2', position: [-0.2, 0.2, 0], role: 'LeftUpperArm', visible: true },
      { id: '4', name: 'Tail', parentId: '1', position: [0, -0.1, -0.2], role: null, visible: true },
    ];

    const custom = buildExportBoneNameMap(bones, 'custom');
    expect(custom).toEqual({
      Pelvis: 'Pelvis',
      ChestNode: 'ChestNode',
      UpperArm: 'UpperArm',
      Tail: 'Tail',
    });

    const mixamo = buildExportBoneNameMap(bones, 'mixamo');
    expect(mixamo).toEqual({
      Pelvis: 'mixamorigHips',
      ChestNode: 'mixamorigSpine1',
      UpperArm: 'mixamorigLeftArm',
      Tail: 'Tail',
    });
  });

  it('exports a valid rigged binary GLB with intact skeleton and Mixamo bone names', async () => {
    const prevFileReader = (globalThis as { FileReader?: unknown }).FileReader;
    if (typeof prevFileReader === 'undefined') {
      (globalThis as { FileReader: unknown }).FileReader = class {
        result: ArrayBuffer | null = null;
        onloadend: (() => void) | null = null;
        readAsArrayBuffer(blob: Blob) {
          void blob.arrayBuffer().then((buf) => {
            this.result = buf;
            this.onloadend?.();
          });
        }
      };
    }
    try {
    const root = new THREE.Group();
    const wireOverlay = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    wireOverlay.userData.__isWireframeOverlay = true;
    root.add(wireOverlay);

    const armature = new THREE.Group();
    armature.name = '__rig_armature';
    root.add(armature);

    const b0 = new THREE.Bone();
    b0.name = 'RootBone';
    b0.userData.__rigId = 'b0';
    b0.position.set(0, 0, 0);

    const b1 = new THREE.Bone();
    b1.name = 'HeadBone';
    b1.userData.__rigId = 'b1';
    b1.position.set(0, 1, 0);
    b0.add(b1);
    armature.add(b0);

    const rigBones: RigBone[] = [
      { id: 'b0', name: 'RootBone', parentId: null, position: [0, 0, 0], role: 'Hips', visible: true },
      { id: 'b1', name: 'HeadBone', parentId: 'b0', position: [0, 1, 0], role: 'Head', visible: true },
    ];

    const geom = new THREE.BoxGeometry(0.5, 1, 0.5);
    const pos = geom.getAttribute('position');
    const verts = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      verts[i * 3] = pos.getX(i);
      verts[i * 3 + 1] = pos.getY(i) + 0.5;
      verts[i * 3 + 2] = pos.getZ(i);
    }
    const segments = buildBoneSegments(rigBones, [
      [0, 0, 0],
      [0, 1, 0],
    ]);
    const weights = computeDistanceSkinWeights(verts, segments)!;
    geom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(weights.skinIndices, 4));
    geom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights.skinWeights, 4));

    const skinned = new THREE.SkinnedMesh(geom, new THREE.MeshStandardMaterial());
    root.add(skinned);
    root.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton([b0, b1]);
    skeleton.calculateInverses();
    skinned.bind(skeleton, skinned.matrixWorld);

    const blob = await exportRiggedGlb(root, rigBones, 'mixamo');
    expect(blob.size).toBeGreaterThan(200);

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const doc = await new NodeIO().readBinary(bytes);
    const skins = doc.getRoot().listSkins();
    expect(skins.length).toBe(1);
    const jointNames = skins[0].listJoints().map((j) => j.getName());
    expect(jointNames).toEqual(['mixamorigHips', 'mixamorigHead']);
    } finally {
      if (typeof prevFileReader === 'undefined') {
        delete (globalThis as { FileReader?: unknown }).FileReader;
      }
    }
  });
});
