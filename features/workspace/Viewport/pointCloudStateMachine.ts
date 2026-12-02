export type PointCloudPreviewPhase =
  | 'inactive'
  | 'logo_intro'
  | 'intermediate_cloud'
  | 'transitioning_to_mesh';

export type PointCloudSourceKind = 'none' | 'backend' | 'input_mesh';

export interface PointCloudPreviewMachineState {
  phase: PointCloudPreviewPhase;
  previewSeq: number;
  sourceKind: PointCloudSourceKind;
  introStartedAtMs: number | null;
  transitionStartedAtMs: number | null;
}

export type PointCloudPreviewEvent =
  | { type: 'JOB_STARTED'; nowMs: number }
  | { type: 'PREVIEW_ARRIVED'; previewSeq: number }
  | { type: 'SOURCE_CLOUD_READY'; nowMs: number; minIntroMs?: number }
  | { type: 'MESH_LOADED'; nowMs: number; reducedMotion?: boolean }
  | { type: 'TRANSITION_FINISHED' }
  | { type: 'JOB_ENDED' };

export const INITIAL_POINT_CLOUD_PREVIEW_STATE: PointCloudPreviewMachineState = {
  phase: 'inactive',
  previewSeq: 0,
  sourceKind: 'none',
  introStartedAtMs: null,
  transitionStartedAtMs: null,
};

export const SPECIALIST_INTRO_MIN_MS = 1600;
export const COMPLETION_TRANSITION_MS = 450;

/** Explicit state machine transitions for the viewport particle intro and 3D point cloud preview. */
export function reducePointCloudPreviewState(
  state: PointCloudPreviewMachineState,
  event: PointCloudPreviewEvent,
): PointCloudPreviewMachineState {
  switch (event.type) {
    case 'JOB_STARTED':
      if (state.phase === 'logo_intro' || state.phase === 'intermediate_cloud') {
        return state;
      }
      return {
        phase: 'logo_intro',
        previewSeq: 0,
        sourceKind: 'none',
        introStartedAtMs: event.nowMs,
        transitionStartedAtMs: null,
      };

    case 'PREVIEW_ARRIVED':
      if (state.phase !== 'logo_intro' && state.phase !== 'intermediate_cloud') {
        return state;
      }
      if (event.previewSeq <= 0 || event.previewSeq <= state.previewSeq) {
        return state;
      }
      return {
        ...state,
        phase: 'intermediate_cloud',
        previewSeq: event.previewSeq,
        sourceKind: 'backend',
      };

    case 'SOURCE_CLOUD_READY': {
      if (state.phase !== 'logo_intro') return state;
      const minIntroMs = event.minIntroMs ?? SPECIALIST_INTRO_MIN_MS;
      const elapsed = state.introStartedAtMs !== null ? event.nowMs - state.introStartedAtMs : minIntroMs;
      if (elapsed < minIntroMs) return state;
      return {
        ...state,
        phase: 'intermediate_cloud',
        sourceKind: 'input_mesh',
      };
    }

    case 'MESH_LOADED':
      if (state.phase !== 'logo_intro' && state.phase !== 'intermediate_cloud') {
        return state;
      }
      if (event.reducedMotion) {
        return INITIAL_POINT_CLOUD_PREVIEW_STATE;
      }
      return {
        ...state,
        phase: 'transitioning_to_mesh',
        transitionStartedAtMs: event.nowMs,
      };

    case 'TRANSITION_FINISHED':
    case 'JOB_ENDED':
      return INITIAL_POINT_CLOUD_PREVIEW_STATE;

    default:
      return state;
  }
}

export function isPointCloudStageVisible(phase: PointCloudPreviewPhase): boolean {
  return phase !== 'inactive';
}

export function shouldHideSolidMeshForPreview(phase: PointCloudPreviewPhase): boolean {
  return phase === 'logo_intro' || phase === 'intermediate_cloud';
}
