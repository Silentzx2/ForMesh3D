import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exportUiReducer, initialExportUiState } from './exportUiState';

describe('export UI state machine', () => {
  it('tracks the selected export action through success', () => {
    const exporting = exportUiReducer(initialExportUiState, {
      type: 'start',
      action: 'single-glb',
    });
    assert.deepEqual(exporting, { status: 'exporting', action: 'single-glb' });
    assert.deepEqual(
      exportUiReducer(exporting, { type: 'success', action: 'single-glb' }),
      { status: 'success', action: 'single-glb' },
    );
  });

  it('preserves action-specific failure until reset or a new export', () => {
    const exporting = exportUiReducer(initialExportUiState, {
      type: 'start',
      action: 'workspace-archive',
    });
    const failed = exportUiReducer(exporting, {
      type: 'failure',
      action: 'workspace-archive',
      message: 'Network unavailable',
    });
    assert.deepEqual(failed, {
      status: 'failed',
      action: 'workspace-archive',
      message: 'Network unavailable',
    });
    assert.deepEqual(exportUiReducer(failed, { type: 'reset' }), initialExportUiState);
    assert.deepEqual(
      exportUiReducer(failed, { type: 'start', action: 'single-glb' }),
      { status: 'exporting', action: 'single-glb' },
    );
  });

  it('rejects stale terminal events and concurrent starts for a different action', () => {
    const exporting = exportUiReducer(initialExportUiState, {
      type: 'start',
      action: 'single-glb',
    });
    assert.equal(exportUiReducer(exporting, { type: 'reset' }), exporting);
    assert.equal(
      exportUiReducer(exporting, { type: 'start', action: 'workspace-archive' }),
      exporting,
    );
    assert.equal(
      exportUiReducer(exporting, { type: 'success', action: 'workspace-archive' }),
      exporting,
    );
    assert.equal(
      exportUiReducer(exporting, {
        type: 'failure',
        action: 'workspace-archive',
        message: 'stale',
      }),
      exporting,
    );
  });

  it('does not accept terminal events while idle', () => {
    assert.equal(
      exportUiReducer(initialExportUiState, { type: 'success', action: 'single-glb' }),
      initialExportUiState,
    );
    assert.equal(
      exportUiReducer(initialExportUiState, {
        type: 'failure',
        action: 'workspace-archive',
        message: 'stale',
      }),
      initialExportUiState,
    );
  });
});
