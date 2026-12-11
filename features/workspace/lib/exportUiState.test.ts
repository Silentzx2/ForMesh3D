import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureGlbArtifactUrl,
  toSameOriginApiUrl,
  exportUiReducer,
  formatExportFileSize,
  initialExportUiState,
  sanitizeExportBaseName,
} from './exportUiState';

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

describe('export filename and URL helpers', () => {
  it('sanitizes filenames and strips extensions', () => {
    assert.equal(sanitizeExportBaseName('hero/mesh:v2.obj'), 'hero_mesh_v2');
    assert.equal(sanitizeExportBaseName('   '), 'mesh');
  });

  it('formats file sizes cleanly', () => {
    assert.equal(formatExportFileSize(0), '');
    assert.equal(formatExportFileSize(2048), '2 KB');
    assert.equal(formatExportFileSize(2.5 * 1024 * 1024), '2.5 MB');
  });

  it('ensures artifact_format=glb on job download URLs', () => {
    assert.equal(
      ensureGlbArtifactUrl('/api/v1/system/jobs/asset_1/download'),
      '/api/v1/system/jobs/asset_1/download?artifact_format=glb',
    );
    assert.equal(
      ensureGlbArtifactUrl('/api/v1/system/jobs/asset_1/download?v=1'),
      '/api/v1/system/jobs/asset_1/download?v=1&artifact_format=glb',
    );
  });
});

describe('toSameOriginApiUrl', () => {
  it('rewrites backend-internal absolute URLs to the same-origin proxy path', () => {
    assert.equal(
      toSameOriginApiUrl('http://127.0.0.1:7842/api/v1/system/jobs/abc/download?artifact_format=glb'),
      '/api/v1/system/jobs/abc/download?artifact_format=glb',
    );
    assert.equal(toSameOriginApiUrl('/api/v1/x?y=1'), '/api/v1/x?y=1');
    assert.equal(toSameOriginApiUrl('blob:http://host/abc'), 'blob:http://host/abc');
  });
});
