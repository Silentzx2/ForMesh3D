import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exportUiReducer, initialExportUiState } from './exportUiState';

describe('export UI state machine', () => {
  it('moves from idle to exporting and then to success', () => {
    const exporting = exportUiReducer(initialExportUiState, { type: 'start' });
    assert.deepEqual(exporting, { status: 'exporting' });
    assert.deepEqual(exportUiReducer(exporting, { type: 'success' }), { status: 'success' });
  });

  it('preserves a failure until an explicit reset or a new export', () => {
    const exporting = exportUiReducer(initialExportUiState, { type: 'start' });
    const failed = exportUiReducer(exporting, { type: 'failure', message: 'Network unavailable' });
    assert.deepEqual(failed, { status: 'failed', message: 'Network unavailable' });
    assert.deepEqual(exportUiReducer(failed, { type: 'finish' }), failed);
    assert.deepEqual(exportUiReducer(failed, { type: 'reset' }), initialExportUiState);
    assert.deepEqual(exportUiReducer(failed, { type: 'start' }), { status: 'exporting' });
  });

  it('does not let reset or terminal events hide an in-flight export', () => {
    const exporting = exportUiReducer(initialExportUiState, { type: 'start' });
    assert.equal(exportUiReducer(exporting, { type: 'reset' }), exporting);
    assert.equal(exportUiReducer(exporting, { type: 'start' }), exporting);
    assert.deepEqual(exportUiReducer(exporting, { type: 'finish' }), initialExportUiState);
    assert.equal(exportUiReducer(exporting, { type: 'success' }).status, 'success');
    assert.equal(exportUiReducer(exporting, { type: 'failure', message: 'failed' }).status, 'failed');
  });
});
