export type ExportAction = 'single-glb' | 'workspace-archive';

export type ExportUiState =
  | { status: 'idle' }
  | { status: 'exporting'; action: ExportAction }
  | { status: 'success'; action: ExportAction }
  | { status: 'failed'; action: ExportAction; message: string };

export type ExportUiEvent =
  | { type: 'start'; action: ExportAction }
  | { type: 'success'; action: ExportAction }
  | { type: 'failure'; action: ExportAction; message: string }
  | { type: 'reset' };

export const initialExportUiState: ExportUiState = { status: 'idle' };

export function exportUiReducer(state: ExportUiState, event: ExportUiEvent): ExportUiState {
  switch (event.type) {
    case 'start':
      return state.status === 'exporting' ? state : { status: 'exporting', action: event.action };
    case 'success':
      return state.status === 'exporting' && state.action === event.action
        ? { status: 'success', action: event.action }
        : state;
    case 'failure':
      return state.status === 'exporting' && state.action === event.action
        ? { status: 'failed', action: event.action, message: event.message }
        : state;
    case 'reset':
      return state.status === 'exporting' ? state : initialExportUiState;
    default:
      return state;
  }
}
