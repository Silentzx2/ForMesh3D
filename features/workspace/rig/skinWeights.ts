import type { HumanoidRole, RigBone, Vec3Tuple } from '@/stores/useRigStore';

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

export interface BoneSegment {
  boneIndex: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
}

export interface SkinWeightComputeResult {
  skinIndices: Uint16Array;
  skinWeights: Float32Array;
}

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
 * Compute per-vertex distance-based skin weights (up to 4 influences, normalized to 1).
 * Pure typed-array hot loop with zero per-vertex allocations for 200k+ vertex meshes.
 */
export function computeDistanceSkinWeights(
  worldPositions: Float32Array,
  segments: readonly BoneSegment[],
  options?: {
    power?: number;
    epsilon?: number;
    onProgress?: (progress: number) => void;
    shouldCancel?: () => boolean;
  },
): SkinWeightComputeResult | null {
  const vertexCount = Math.floor(worldPositions.length / 3);
  if (segments.length === 0 || vertexCount === 0) {
    return {
      skinIndices: new Uint16Array(vertexCount * 4),
      skinWeights: new Float32Array(vertexCount * 4),
    };
  }

  const power = options?.power ?? 3;
  const eps = options?.epsilon ?? 1e-6;
  const useCubeFastPath = power === 3;
  const onProgress = options?.onProgress;
  const shouldCancel = options?.shouldCancel;

  const segCount = segments.length;
  let maxBoneIndex = 0;
  const segBone = new Uint16Array(segCount);
  const segAx = new Float32Array(segCount);
  const segAy = new Float32Array(segCount);
  const segAz = new Float32Array(segCount);
  const segDx = new Float32Array(segCount);
  const segDy = new Float32Array(segCount);
  const segDz = new Float32Array(segCount);
  const segInvLenSq = new Float32Array(segCount);

  for (let s = 0; s < segCount; s++) {
    const seg = segments[s];
    if (seg.boneIndex > maxBoneIndex) maxBoneIndex = seg.boneIndex;
    segBone[s] = seg.boneIndex;
    segAx[s] = seg.ax;
    segAy[s] = seg.ay;
    segAz[s] = seg.az;
    const dx = seg.bx - seg.ax;
    const dy = seg.by - seg.ay;
    const dz = seg.bz - seg.az;
    segDx[s] = dx;
    segDy[s] = dy;
    segDz[s] = dz;
    const lenSq = dx * dx + dy * dy + dz * dz;
    segInvLenSq[s] = lenSq > 1e-12 ? 1 / lenSq : 0;
  }

  const boneCount = maxBoneIndex + 1;
  const boneMinDistSq = new Float32Array(boneCount);
  const skinIndices = new Uint16Array(vertexCount * 4);
  const skinWeights = new Float32Array(vertexCount * 4);
  const progressStep = Math.max(4096, Math.floor(vertexCount / 20));

  for (let v = 0; v < vertexCount; v++) {
    if (shouldCancel && (v & 4095) === 0 && shouldCancel()) {
      return null;
    }
    if (onProgress && v > 0 && v % progressStep === 0) {
      onProgress(v / vertexCount);
    }

    const v3 = v * 3;
    const vx = worldPositions[v3];
    const vy = worldPositions[v3 + 1];
    const vz = worldPositions[v3 + 2];

    boneMinDistSq.fill(Infinity);
    for (let s = 0; s < segCount; s++) {
      const px = vx - segAx[s];
      const py = vy - segAy[s];
      const pz = vz - segAz[s];
      const invLenSq = segInvLenSq[s];

      let cx = px;
      let cy = py;
      let cz = pz;
      if (invLenSq > 0) {
        let t = (px * segDx[s] + py * segDy[s] + pz * segDz[s]) * invLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        cx -= segDx[s] * t;
        cy -= segDy[s] * t;
        cz -= segDz[s] * t;
      }

      const distSq = cx * cx + cy * cy + cz * cz;
      const b = segBone[s];
      if (distSq < boneMinDistSq[b]) boneMinDistSq[b] = distSq;
    }

    let d0 = Infinity;
    let d1 = Infinity;
    let d2 = Infinity;
    let d3 = Infinity;
    let i0 = 0;
    let i1 = 0;
    let i2 = 0;
    let i3 = 0;

    for (let b = 0; b < boneCount; b++) {
      const distSq = boneMinDistSq[b];
      if (distSq >= d3) continue;
      if (distSq < d0) {
        d3 = d2;
        i3 = i2;
        d2 = d1;
        i2 = i1;
        d1 = d0;
        i1 = i0;
        d0 = distSq;
        i0 = b;
      } else if (distSq < d1) {
        d3 = d2;
        i3 = i2;
        d2 = d1;
        i2 = i1;
        d1 = distSq;
        i1 = b;
      } else if (distSq < d2) {
        d3 = d2;
        i3 = i2;
        d2 = distSq;
        i2 = b;
      } else {
        d3 = distSq;
        i3 = b;
      }
    }

    const w0 = d0 < Infinity ? 1 / ((useCubeFastPath ? d0 * Math.sqrt(d0) : Math.pow(Math.sqrt(d0), power)) + eps) : 0;
    const w1 = d1 < Infinity ? 1 / ((useCubeFastPath ? d1 * Math.sqrt(d1) : Math.pow(Math.sqrt(d1), power)) + eps) : 0;
    const w2 = d2 < Infinity ? 1 / ((useCubeFastPath ? d2 * Math.sqrt(d2) : Math.pow(Math.sqrt(d2), power)) + eps) : 0;
    const w3 = d3 < Infinity ? 1 / ((useCubeFastPath ? d3 * Math.sqrt(d3) : Math.pow(Math.sqrt(d3), power)) + eps) : 0;

    const sum = w0 + w1 + w2 + w3;
    const v4 = v * 4;
    if (sum > 0) {
      const invSum = 1 / sum;
      skinIndices[v4] = i0;
      skinIndices[v4 + 1] = d1 < Infinity ? i1 : 0;
      skinIndices[v4 + 2] = d2 < Infinity ? i2 : 0;
      skinIndices[v4 + 3] = d3 < Infinity ? i3 : 0;
      skinWeights[v4] = w0 * invSum;
      skinWeights[v4 + 1] = w1 * invSum;
      skinWeights[v4 + 2] = w2 * invSum;
      skinWeights[v4 + 3] = w3 * invSum;
    } else {
      skinIndices[v4] = 0;
      skinWeights[v4] = 1;
    }
  }

  onProgress?.(1);
  return { skinIndices, skinWeights };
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
