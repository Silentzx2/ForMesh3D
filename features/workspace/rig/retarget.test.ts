import { describe, expect, it } from 'bun:test';
import * as THREE from 'three';
import { NodeIO } from '@gltf-transform/core';
import type { RigBone, HumanoidRole } from '@/stores/useRigStore';
import { buildRoleSourceNameMap, retargetHumanoidClip, UAL_ROLE_MAP } from './retarget';

interface BoneSpec {
  name: string;
  parent: string | null;
  position: [number, number, number];
  quaternion: [number, number, number, number];
}

function makeRig(specs: BoneSpec[]) {
  const group = new THREE.Group();
  const bones = new Map<string, THREE.Bone>();
  for (const spec of specs) {
    const bone = new THREE.Bone();
    bone.name = spec.name;
    bone.position.set(...spec.position);
    bone.quaternion.set(...spec.quaternion);
    (spec.parent ? bones.get(spec.parent) : group)?.add(bone);
    bones.set(spec.name, bone);
  }
  group.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([...bones.values()]);
  skeleton.calculateInverses();
  const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  group.add(mesh);
  mesh.updateMatrixWorld(true);
  mesh.bind(skeleton, mesh.matrixWorld);
  return { group, mesh, bones };
}

const x90: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const identity: [number, number, number, number] = [0, 0, 0, 1];

describe('UAL role mapping against the bundled GLB', () => {
  it('maps every humanoid role to a real UAL joint and finds the clip library', async () => {
    const io = new NodeIO();
    const doc = await io.read(`${process.cwd()}/public/animations/UAL1_Standard.glb`);
    const root = doc.getRoot();
    const joints = new Set(root.listSkins()[0].listJoints().map((j) => j.getName()));
    for (const [, sourceName] of Object.entries(UAL_ROLE_MAP)) {
      expect(joints.has(sourceName)).toBe(true);
    }
    expect(root.listAnimations().length).toBeGreaterThanOrEqual(40);
  });

  it('builds the target-to-source name map only from role-assigned bones', () => {
    const bones = [
      { name: 'Pelvis', role: 'Hips' as HumanoidRole },
      { name: 'Arm_L', role: 'LeftUpperArm' as HumanoidRole },
      { name: 'Extra', role: null },
    ];
    expect(buildRoleSourceNameMap(bones)).toEqual({
      Pelvis: 'pelvis',
      Arm_L: 'upperarm_l',
    });
  });
});

describe('EARLY GATE: SkeletonUtils.retargetClip on a Rig Mode skeleton', () => {
  it('copies non-identity source world orientation onto world-aligned target bones', () => {
    const source = makeRig([
      { name: 'pelvis', parent: null, position: [0, 0.9, 0], quaternion: x90 },
      { name: 'upperarm_l', parent: 'pelvis', position: [0.2, 0.3, 0], quaternion: x90 },
    ]);
    const target = makeRig([
      { name: 'Hips', parent: null, position: [0, 0.9, 0], quaternion: identity },
      { name: 'LeftUpperArm', parent: 'Hips', position: [0.2, 0.3, 0], quaternion: identity },
    ]);
    const rigBones: RigBone[] = [
      { id: 'hips', name: 'Hips', parentId: null, position: [0, 0.9, 0], role: 'Hips', visible: true },
      { id: 'arm', name: 'LeftUpperArm', parentId: 'hips', position: [0.2, 0.3, 0], role: 'LeftUpperArm', visible: true },
    ];

    const bend = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const base = source.bones.get('upperarm_l')!.quaternion.clone();
    const clip = new THREE.AnimationClip('bend', 1, [
      new THREE.QuaternionKeyframeTrack(
        'upperarm_l.quaternion',
        [0, 1],
        [...base.toArray(), ...base.clone().multiply(bend).toArray()],
      ),
    ]);

    const converted = retargetHumanoidClip(target.mesh, source.mesh, clip, rigBones);
    expect(converted.tracks.length).toBe(2);
    expect(converted.tracks.map((t) => t.name)).toEqual(['Hips.quaternion', 'LeftUpperArm.quaternion']);
    for (const track of converted.tracks) {
      for (const value of (track as THREE.QuaternionKeyframeTrack).values) {
        expect(Number.isFinite(value)).toBe(true);
      }
    }

    const targetMixer = new THREE.AnimationMixer(target.mesh);
    targetMixer.clipAction(converted).play();
    targetMixer.setTime(0.5);
    const sourceMixer = new THREE.AnimationMixer(source.mesh);
    sourceMixer.clipAction(clip).play();
    sourceMixer.setTime(0.5);
    source.group.updateMatrixWorld(true);
    target.group.updateMatrixWorld(true);

    const sourceQuat = new THREE.Quaternion();
    const targetQuat = new THREE.Quaternion();
    source.bones.get('upperarm_l')!.getWorldQuaternion(sourceQuat);
    target.bones.get('LeftUpperArm')!.getWorldQuaternion(targetQuat);
    expect(Math.abs(sourceQuat.dot(targetQuat))).toBeGreaterThan(0.999);
  });
});
