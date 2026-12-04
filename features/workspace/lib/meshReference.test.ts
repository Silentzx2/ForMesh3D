import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getCanonicalMeshReference, resolveCanonicalSingleGlbExportUrl } from './meshReference';

describe('canonical mesh operation references', () => {
  it('rejects client-generated IDs for a local-only Blob asset', () => {
    assert.throws(
      () => getCanonicalMeshReference({
        fileId: 'client_generated_id',
        source: {
          fileId: 'client_generated_id',
          viewUrl: 'blob:https://app.example/local-preview',
          localUrl: 'blob:https://app.example/local-preview',
        },
      }),
      /upload to finish/,
    );
  });

  it('uses the backend file ID while ignoring a separate local viewer URL', () => {
    assert.deepEqual(
      getCanonicalMeshReference({
        fileId: 'file_123',
        source: {
          fileId: 'file_123',
          viewUrl: '/api/v1/file-upload/download/file_123',
          localUrl: 'blob:https://app.example/local-preview',
        },
      }),
      { mesh_file_id: 'file_123' },
    );
  });

  it('extracts a backend file ID from its canonical download URL', () => {
    assert.deepEqual(
      getCanonicalMeshReference({
        source: {
          fileId: 'stale_file_id',
          viewUrl: '/api/v1/file-upload/download/file_123',
        },
      }),
      { mesh_file_id: 'file_123' },
    );
  });

  it('prefers a persisted artifact URL over a local viewer Blob URL', () => {
    assert.deepEqual(
      getCanonicalMeshReference({
        source: { viewUrl: 'blob:https://app.example/preview' },
        artifacts: { source: '/api/v1/system/jobs/job_1/download?artifact_format=glb' },
      }),
      { mesh_path: '/api/v1/system/jobs/job_1/download?artifact_format=glb' },
    );
  });

  it('uses the canonical file ID when the server view URL is an external download URL', () => {
    assert.deepEqual(
      getCanonicalMeshReference({
        fileId: 'file_123',
        source: { viewUrl: 'https://cdn.example/mesh.glb', fileId: 'file_123' },
      }),
      { mesh_file_id: 'file_123' },
    );
  });

  it('keeps the replacement file ID distinct from the workspace asset ID', () => {
    assert.deepEqual(
      getCanonicalMeshReference({
        asset_id: 'workspace_asset_1',
        fileId: 'replacement_file_2',
        source: {
          fileId: 'replacement_file_2',
          viewUrl: '/api/v1/system/jobs/workspace_asset_1/download',
        },
      }),
      { mesh_file_id: 'replacement_file_2' },
    );
  });

  it('rejects a Blob-only source without a persisted file reference', () => {
    assert.throws(
      () => getCanonicalMeshReference({
        source: { localUrl: 'blob:https://app.example/preview' },
      }),
      /upload to finish/,
    );
  });
});

describe('resolveCanonicalSingleGlbExportUrl', () => {
  it('forces artifact_format=glb on system job download URLs', () => {
    assert.equal(
      resolveCanonicalSingleGlbExportUrl({
        asset_id: 'asset_123',
        source: { viewUrl: '/api/v1/system/jobs/asset_123/download?v=42' },
      }),
      '/api/v1/system/jobs/asset_123/download?v=42&artifact_format=glb',
    );
  });

  it('uses the canonical job download route when asset_id is present', () => {
    assert.equal(
      resolveCanonicalSingleGlbExportUrl({
        asset_id: 'asset_456',
        fileId: 'file_456',
        source: { localUrl: 'blob:https://app.example/local' },
      }),
      '/api/v1/system/jobs/asset_456/download?artifact_format=glb',
    );
  });

  it('falls back to file-upload download when only fileId is persisted', () => {
    assert.equal(
      resolveCanonicalSingleGlbExportUrl({
        id: 'local_1',
        fileId: 'upload_789',
        source: {
          fileId: 'upload_789',
          viewUrl: '/api/v1/file-upload/download/upload_789',
          localUrl: 'blob:https://app.example/local',
        },
      }),
      '/api/v1/file-upload/download/upload_789',
    );
  });

  it('rejects non-GLB file-upload downloads without a workspace asset_id', () => {
    assert.throws(
      () => resolveCanonicalSingleGlbExportUrl({
        id: 'local_obj',
        fileId: 'upload_obj_1',
        format: 'OBJ',
        source: {
          fileId: 'upload_obj_1',
          viewUrl: '/api/v1/file-upload/download/upload_obj_1',
        },
      }),
      /Single Mesh GLB/,
    );
  });

  it('fails closed for Blob-only assets with no backend identity', () => {
    assert.throws(
      () => resolveCanonicalSingleGlbExportUrl({
        id: 'local_only',
        source: { viewUrl: 'blob:https://app.example/preview' },
      }),
      /upload to finish/,
    );
  });
});
