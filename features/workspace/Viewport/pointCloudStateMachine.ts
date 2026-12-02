export type PointCloudPreviewPhase =
  | 'inactive'
  | 'logo_intro'
  | 'transitioning_to_mesh';

export interface PointCloudPreviewMachineState {
  phase: PointCloudPreviewPhase;
  transitionStartedAtMs: number | null;
}

export type PointCloudPreviewEvent =
  | { type: 'JOB_STARTED' }
  | { type: 'MESH_LOADED'; nowMs: number; reducedMotion?: boolean }
  | { type: 'TRANSITION_FINISHED' }
  | { type: 'JOB_ENDED' };

export const INITIAL_POINT_CLOUD_PREVIEW_STATE: PointCloudPreviewMachineState = {
  phase: 'inactive',
  transitionStartedAtMs: null,
};

export const COMPLETION_TRANSITION_MS = 450;

/** Explicit state machine transitions for the viewport particle logo intro. */
export function reducePointCloudPreviewState(
  state: PointCloudPreviewMachineState,
  event: PointCloudPreviewEvent,
): PointCloudPreviewMachineState {
  switch (event.type) {
    case 'JOB_STARTED':
      if (state.phase === 'logo_intro') {
        return state;
      }
      return {
        phase: 'logo_intro',
        transitionStartedAtMs: null,
      };

    case 'MESH_LOADED':
      if (state.phase !== 'logo_intro') {
        return state;
      }
      if (event.reducedMotion) {
        return INITIAL_POINT_CLOUD_PREVIEW_STATE;
      }
      return {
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
  return phase === 'logo_intro';
}
