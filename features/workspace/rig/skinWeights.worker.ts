import { computeDistanceSkinWeights, type BoneSegment } from './skinWeightsCore';

interface SkinWorkerRequest {
  positionsBuffer: ArrayBuffer;
  segments: BoneSegment[];
  power?: number;
  epsilon?: number;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<SkinWorkerRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (event: MessageEvent<SkinWorkerRequest>) => {
  try {
    const { positionsBuffer, segments, power, epsilon } = event.data;
    const positions = new Float32Array(positionsBuffer);
    const result = computeDistanceSkinWeights(positions, segments, {
      power,
      epsilon,
      onProgress: (progress) => {
        workerScope.postMessage({ type: 'progress', progress });
      },
    });
    if (!result) {
      workerScope.postMessage({ type: 'error', message: 'Skin binding cancelled' });
      return;
    }
    workerScope.postMessage(
      {
        type: 'done',
        skinIndices: result.skinIndices.buffer,
        skinWeights: result.skinWeights.buffer,
      },
      [result.skinIndices.buffer as ArrayBuffer, result.skinWeights.buffer as ArrayBuffer],
    );
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : 'Skin weight computation failed',
    });
  }
};
