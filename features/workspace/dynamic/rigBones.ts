import * as THREE from 'three';

export interface BoneJoint {
  id: string;
  name: string;
  parent: string | null;
  pos: [number, number, number];
  rot: [number, number, number];
  category: 'spine' | 'head' | 'arm_l' | 'arm_r' | 'leg_l' | 'leg_r';
}

export const CANONICAL_BONES: BoneJoint[] = [
  { id: 'root', name: 'Root / Hips', parent: null, pos: [0, 0, 0], rot: [0, 0, 0], category: 'spine' },
  { id: 'spine', name: 'Spine Core', parent: 'root', pos: [0, 0.22, 0], rot: [0, 0, 0], category: 'spine' },
  { id: 'chest', name: 'Chest / Ribs', parent: 'spine', pos: [0, 0.44, 0], rot: [0, 0, 0], category: 'spine' },
  { id: 'neck', name: 'Neck Base', parent: 'chest', pos: [0, 0.62, 0], rot: [0, 0, 0], category: 'head' },
  { id: 'head', name: 'Head Cranium', parent: 'neck', pos: [0, 0.82, 0], rot: [0, 0, 0], category: 'head' },
  { id: 'shoulder_l', name: 'Left Shoulder', parent: 'chest', pos: [-0.28, 0.48, 0], rot: [0, 0, 0], category: 'arm_l' },
  { id: 'arm_l', name: 'Left Upper Arm', parent: 'shoulder_l', pos: [-0.55, 0.46, 0], rot: [0, 0, 0], category: 'arm_l' },
  { id: 'hand_l', name: 'Left Hand & Wrist', parent: 'arm_l', pos: [-0.85, 0.44, 0], rot: [0, 0, 0], category: 'arm_l' },
  { id: 'shoulder_r', name: 'Right Shoulder', parent: 'chest', pos: [0.28, 0.48, 0], rot: [0, 0, 0], category: 'arm_r' },
  { id: 'arm_r', name: 'Right Upper Arm', parent: 'shoulder_r', pos: [0.55, 0.46, 0], rot: [0, 0, 0], category: 'arm_r' },
  { id: 'hand_r', name: 'Right Hand & Wrist', parent: 'arm_r', pos: [0.85, 0.44, 0], rot: [0, 0, 0], category: 'arm_r' },
  { id: 'hip_l', name: 'Left Hip Joint', parent: 'root', pos: [-0.18, -0.05, 0], rot: [0, 0, 0], category: 'leg_l' },
  { id: 'knee_l', name: 'Left Knee', parent: 'hip_l', pos: [-0.22, -0.48, 0], rot: [0, 0, 0], category: 'leg_l' },
  { id: 'foot_l', name: 'Left Foot Ankle', parent: 'knee_l', pos: [-0.24, -0.88, 0.08], rot: [0, 0, 0], category: 'leg_l' },
  { id: 'hip_r', name: 'Right Hip Joint', parent: 'root', pos: [0.18, -0.05, 0], rot: [0, 0, 0], category: 'leg_r' },
  { id: 'knee_r', name: 'Right Knee', parent: 'hip_r', pos: [0.22, -0.48, 0], rot: [0, 0, 0], category: 'leg_r' },
  { id: 'foot_r', name: 'Right Foot Ankle', parent: 'knee_r', pos: [0.24, -0.88, 0.08], rot: [0, 0, 0], category: 'leg_r' },
];

export const BONE_ALIASES: Record<string, string[]> = {
  root: ['root', 'hips', 'pelvis', 'hip'],
  spine: ['spine', 'spine1', 'spine01', 'torso'],
  chest: ['chest', 'spine2', 'spine02', 'upperchest'],
  neck: ['neck', 'neck1'],
  head: ['head', 'cranium'],
  shoulder_l: ['shoulder_l', 'leftshoulder', 'l_shoulder', 'clavicle_l', 'leftclavicle'],
  arm_l: ['arm_l', 'leftarm', 'leftupperarm', 'upperarm_l', 'l_arm', 'l_upperarm'],
  hand_l: ['hand_l', 'lefthand', 'l_hand', 'wrist_l', 'leftwrist'],
  shoulder_r: ['shoulder_r', 'rightshoulder', 'r_shoulder', 'clavicle_r', 'rightclavicle'],
  arm_r: ['arm_r', 'rightarm', 'rightupperarm', 'upperarm_r', 'r_arm', 'r_upperarm'],
  hand_r: ['hand_r', 'righthand', 'r_hand', 'wrist_r', 'rightwrist'],
  hip_l: ['hip_l', 'leftupleg', 'leftthigh', 'thigh_l', 'l_thigh', 'l_hip'],
  knee_l: ['knee_l', 'leftleg', 'leftcalf', 'calf_l', 'shin_l', 'l_knee', 'l_leg'],
  foot_l: ['foot_l', 'leftfoot', 'l_foot', 'ankle_l'],
  hip_r: ['hip_r', 'rightupleg', 'rightthigh', 'thigh_r', 'r_thigh', 'r_hip'],
  knee_r: ['knee_r', 'rightleg', 'rightcalf', 'calf_r', 'shin_r', 'r_knee', 'r_leg'],
  foot_r: ['foot_r', 'rightfoot', 'r_foot', 'ankle_r'],
};

export function findBoneInHierarchy(root: THREE.Object3D, targetIdOrName: string): THREE.Bone | null {
  const aliases = BONE_ALIASES[targetIdOrName] || [targetIdOrName];
  const normalizedAliases = aliases.map((a) => a.toLowerCase().replace(/[^a-z0-9]/g, ''));

  let exactMatch: THREE.Bone | null = null;
  let partialMatch: THREE.Bone | null = null;

  root.traverse((node) => {
    if (exactMatch) return;
    if (node instanceof THREE.Bone) {
      if (!node.userData.__restRot) {
        node.userData.__restRot = [node.rotation.x, node.rotation.y, node.rotation.z];
      }
      const nodeLower = node.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (node.name === targetIdOrName || normalizedAliases.includes(nodeLower)) {
        exactMatch = node;
      } else if (!partialMatch && normalizedAliases.some((a) => nodeLower.includes(a))) {
        partialMatch = node;
      }
    }
  });
  return exactMatch || partialMatch;
}

export function applyBoneRotationDeg(bone: THREE.Bone, rx: number, ry: number, rz: number) {
  const rest = (bone.userData.__restRot as [number, number, number] | undefined) || [
    bone.rotation.x,
    bone.rotation.y,
    bone.rotation.z,
  ];
  if (!bone.userData.__restRot) bone.userData.__restRot = rest;
  bone.rotation.set(
    rest[0] + THREE.MathUtils.degToRad(rx),
    rest[1] + THREE.MathUtils.degToRad(ry),
    rest[2] + THREE.MathUtils.degToRad(rz)
  );
  bone.updateMatrixWorld(true);
}
