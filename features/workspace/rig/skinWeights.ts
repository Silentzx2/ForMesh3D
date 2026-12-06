import type { HumanoidRole, RigBone, Vec3Tuple } from '@/stores/useRigStore';
import { computeDistanceSkinWeights, type BoneSegment, type SkinWeightComputeResult } from './skinWeightsCore';

export { computeDistanceSkinWeights };
export type { BoneSegment, SkinWeightComputeResult };

export const SKIN_WEIGHT_WORKER_THRESHOLD = 15_000;

export type RigNamingPreset = 'custom' | 'mixamo';

export const MIXAMO_ROLE_MAP: Readonly<Record<HumanoidRole, string>> = {
  Hips: 'mixamorigHips',
  Spine: 'mixamorigSpine',
  Chest: 'mixamorigSpine1',
  UpperChest: 'mixamorigSpine2',
  Neck: 'mixamorigNeck',
  Head: 'mixamorigHead',
  LeftShoulder: 'mixamorigLeftShoulder',
  LeftUpperArm: 'mixamorigLeftArm',
  LeftLowerArm: 'mixamorigLeftForeArm',
  LeftHand: 'mixamorigLeftHand',
  RightShoulder: 'mixamorigRightShoulder',
  RightUpperArm: 'mixamorigRightArm',
  RightLowerArm: 'mixamorigRightForeArm',
  RightHand: 'mixamorigRightHand',
  LeftUpperLeg: 'mixamorigLeftUpLeg',
  LeftLowerLeg: 'mixamorigLeftLeg',
  LeftFoot: 'mixamorigLeftFoot',
  LeftToes: 'mixamorigLeftToeBase',
  RightUpperLeg: 'mixamorigRightUpLeg',
  RightLowerLeg: 'mixamorigRightLeg',
  RightFoot: 'mixamorigRightFoot',
  RightToes: 'mixamorigRightToeBase',
};

/** Resolve the exported GLB bone name for a RigBone under the chosen naming preset. */
export function resolveExportBoneName(
  bone: Pick<RigBone, 'name' | 'role'>,
  preset: RigNamingPreset,
): string {
  if (preset === 'mixamo' && bone.role) {
    return MIXAMO_ROLE_MAP[bone.role];
  }
  return bone.name;
}

/** Build a name map `{ currentName -> exportName }` ensuring unique output names. */
export function buildExportBoneNameMap(
  bones: readonly Pick<RigBone, 'name' | 'role'>[],
  preset: RigNamingPreset,
): Record<string, string> {
  const used = new Set<string>();
  const map: Record<string, string> = {};
  for (const bone of bones) {
    const base = resolveExportBoneName(bone, preset).trim() || bone.name;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    map[bone.name] = candidate;
  }
  return map;
}

/**
 * Build bone segments from ordered bones and matching world positions.
 * Each parent bone owns a segment to each direct child; leaf bones use point segments.
 */
export function buildBoneSegments(
  orderedBones: readonly Pick<RigBone, 'id' | 'parentId'>[],
  worldPositions: readonly Vec3Tuple[],
): BoneSegment[] {
  const indexById = new Map<string, number>();
  const childrenByIndex = new Map<number, number[]>();
  for (let i = 0; i < orderedBones.length; i++) {
    indexById.set(orderedBones[i].id, i);
  }
  for (let i = 0; i < orderedBones.length; i++) {
    const pid = orderedBones[i].parentId;
    if (!pid) continue;
    const pIdx = indexById.get(pid);
    if (pIdx === undefined || pIdx === i) continue;
    const list = childrenByIndex.get(pIdx);
    if (list) list.push(i);
    else childrenByIndex.set(pIdx, [i]);
  }

  const segments: BoneSegment[] = [];
  for (let i = 0; i < orderedBones.length; i++) {
    const [ax, ay, az] = worldPositions[i];
    const children = childrenByIndex.get(i);
    if (!children || children.length === 0) {
      segments.push({ boneIndex: i, ax, ay, az, bx: ax, by: ay, bz: az });
    } else {
      for (const childIdx of children) {
        const [bx, by, bz] = worldPositions[childIdx];
        segments.push({ boneIndex: i, ax, ay, az, bx, by, bz });
      }
    }
  }
  return segments;
}

/**
 * Compute skin weights asynchronously: runs directly below SKIN_WEIGHT_WORKER_THRESHOLD,
 * or offloads via transferable TypedArrays to skinWeights.worker.ts above the threshold.
 */
export function computeSkinWeightsAsync(
  worldPositions: Float32Array,
  segments: readonly BoneSegment[],
  options?: {
    power?: number;
    epsilon?: number;
    onProgress?: (progress: number) => void;
    signal?: AbortSignal;
  },
): Promise<SkinWeightComputeResult> {
  if (options?.signal?.aborted) {
    return Promise.reject(new DOMException('Skin binding cancelled', 'AbortError'));
  }

  const vertexCount = Math.floor(worldPositions.length / 3);
  const canUseWorker =
    typeof Worker !== 'undefined' && vertexCount >= SKIN_WEIGHT_WORKER_THRESHOLD;

  if (!canUseWorker) {
    const res = computeDistanceSkinWeights(worldPositions, segments, {
      power: options?.power,
      epsilon: options?.epsilon,
      onProgress: options?.onProgress,
      shouldCancel: () => Boolean(options?.signal?.aborted),
    });
    if (!res) {
      return Promise.reject(new DOMException('Skin binding cancelled', 'AbortError'));
    }
    return Promise.resolve(res);
  }

  return new Promise<SkinWeightComputeResult>((resolve, reject) => {
    const worker = new Worker(new URL('./skinWeights.worker.ts', import.meta.url), {
      type: 'module',
    });
    const transferablePositions = new Float32Array(worldPositions);
    let settled = false;

    const cleanup = () => {
      options?.signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('Skin binding cancelled', 'AbortError'));
    };

    options?.signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = (event: MessageEvent<{
      type: 'progress' | 'done' | 'error';
      progress?: number;
      skinIndices?: ArrayBuffer;
      skinWeights?: ArrayBuffer;
      message?: string;
    }>) => {
      if (settled) return;
      const msg = event.data;
      if (msg.type === 'progress') {
        options?.onProgress?.(msg.progress ?? 0);
      } else if (msg.type === 'done' && msg.skinIndices && msg.skinWeights) {
        settled = true;
        cleanup();
        resolve({
          skinIndices: new Uint16Array(msg.skinIndices),
          skinWeights: new Float32Array(msg.skinWeights),
        });
      } else if (msg.type === 'error') {
        settled = true;
        cleanup();
        reject(new Error(msg.message || 'Skin weight worker failed'));
      }
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(err.message || 'Skin weight worker crashed'));
    };

    worker.postMessage(
      {
        positionsBuffer: transferablePositions.buffer,
        segments,
        power: options?.power,
        epsilon: options?.epsilon,
      },
      [transferablePositions.buffer],
    );
  });
}
