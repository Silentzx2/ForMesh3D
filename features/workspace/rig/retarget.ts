import type * as THREE from 'three';
import { retargetClip } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { HumanoidRole, RigBone } from '@/stores/useRigStore';

/** Quaternius UAL (Unreal-style) joint names for the Godot humanoid role vocabulary. */
export const UAL_ROLE_MAP: Readonly<Record<HumanoidRole, string>> = {
  Hips: 'pelvis',
  Spine: 'spine_01',
  Chest: 'spine_02',
  UpperChest: 'spine_03',
  Neck: 'neck_01',
  Head: 'Head',
  LeftShoulder: 'clavicle_l',
  LeftUpperArm: 'upperarm_l',
  LeftLowerArm: 'lowerarm_l',
  LeftHand: 'hand_l',
  RightShoulder: 'clavicle_r',
  RightUpperArm: 'upperarm_r',
  RightLowerArm: 'lowerarm_r',
  RightHand: 'hand_r',
  LeftUpperLeg: 'thigh_l',
  LeftLowerLeg: 'calf_l',
  LeftFoot: 'foot_l',
  LeftToes: 'ball_l',
  RightUpperLeg: 'thigh_r',
  RightLowerLeg: 'calf_r',
  RightFoot: 'foot_r',
  RightToes: 'ball_r',
};

/** Build `{ targetBoneName: sourceJointName }` only from bones with a humanoid role. */
export function buildRoleSourceNameMap(
  bones: readonly Pick<RigBone, 'name' | 'role'>[],
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const bone of bones) {
    if (bone.role && !names[bone.name]) names[bone.name] = UAL_ROLE_MAP[bone.role];
  }
  return names;
}

/**
 * Retarget a bundled UAL clip onto a Rig Mode skeleton. Only mapped bones move;
 * every other bone stays at its bind pose. v1 is in place: no hip translation
 * track is emitted, so the user's rig keeps its placed root position.
 */
export function retargetHumanoidClip(
  target: THREE.SkinnedMesh,
  source: THREE.SkinnedMesh,
  clip: THREE.AnimationClip,
  bones: readonly RigBone[],
): THREE.AnimationClip {
  const names = buildRoleSourceNameMap(bones);
  if (Object.keys(names).length === 0) {
    throw new Error('Assign a humanoid role to at least one bone before using bundle clips.');
  }
  const converted = retargetClip(target, source, clip, { names });
  // GLTFExporter cannot export `.bones[Name]` bindings; plain bone names work
  // for both the viewer mixer (searched from the model root) and GLB export.
  for (const track of converted.tracks) {
    track.name = track.name.replace(/^\.bones\[([^\]]+)\]\./, '$1.');
  }
  target.skeleton.pose();
  return converted;
}
