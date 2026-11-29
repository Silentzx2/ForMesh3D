export type ExportUiState =
  | { status: 'idle' }
  | { status: 'exporting' }
  | { status: 'success' }
  | { status: 'failed'; message: string };

export type ExportUiEvent =
  | { type: 'start' }
  | { type: 'success' }
  | { type: 'failure'; message: string }
  | { type: 'reset' }
  | { type: 'finish' };

export const initialExportUiState: ExportUiState = { status: 'idle' };

/**
 * Export UI state machine.
 * A reset cannot hide an in-flight export; terminal outcomes remain visible
 * until the caller explicitly resets them or starts another export.
 */
export function exportUiReducer(state: ExportUiState, event: ExportUiEvent): ExportUiState {
  switch (event.type) {
    case 'start':
      return state.status === 'exporting' ? state : { status: 'exporting' };
    case 'success':
      return state.status === 'exporting' ? { status: 'success' } : state;
    case 'failure':
      return state.status === 'exporting' ? { status: 'failed', message: event.message } : state;
    case 'reset':
      return state.status === 'exporting' ? state : initialExportUiState;
    case 'finish':
      return state.status === 'exporting' ? initialExportUiState : state;
    default:
      return state;
  }
}
