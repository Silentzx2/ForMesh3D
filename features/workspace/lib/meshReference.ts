export interface MeshReferenceAsset {
  asset_id?: string;
  workspace_id?: string;
  fileId?: string;
  source?: {
    fileId?: string;
    viewUrl?: string;
    localUrl?: string;
  };
  artifacts?: {
    source?: string;
    gameReady?: string;
  };
}

export interface CanonicalMeshReference {
  mesh_file_id?: string;
  mesh_path?: string;
}

/** Resolve operation inputs from the persisted source, never from a viewer Blob. */
export function getCanonicalMeshReference(
  asset?: MeshReferenceAsset | null,
): CanonicalMeshReference {
  if (!asset) {
    throw new Error('No model selected. Generate or import a model first.');
  }

  const candidates = [
    asset.source?.viewUrl,
    asset.artifacts?.source,
    asset.artifacts?.gameReady,
  ].filter((url): url is string => Boolean(url));
  const serverUrl = candidates.find((url) => !/^(blob|data):/i.test(url));

  // A Blob URL is a local presentation handle, not evidence of backend persistence.
  if (!serverUrl && (
    candidates.some((url) => /^(blob|data):/i.test(url)) ||
    /^(blob|data):/i.test(asset.source?.localUrl || '')
  )) {
    throw new Error('This mesh is only available locally. Wait for its upload to finish before running an operation.');
  }

  if (serverUrl) {
    const matchFileId = serverUrl.match(/\/api\/v1\/file-upload\/download\/([^/?#]+)/i);
    if (matchFileId) {
      return { mesh_file_id: matchFileId[1] };
    }
  }

  const fileId = asset.source?.fileId || asset.fileId;
  if (fileId) {
    return { mesh_file_id: fileId };
  }

  if (serverUrl && (/^https?:\/\//i.test(serverUrl) || serverUrl.startsWith('/'))) {
    return { mesh_path: serverUrl };
  }

  const rawUrl = asset.source?.localUrl || '';
  if (!rawUrl) {
    throw new Error('This model has no backend file reference. Re-import it via Assets to run this tool.');
  }
  if (/^(blob|data):/i.test(rawUrl)) {
    throw new Error('This mesh is only available locally. Wait for its upload to finish before running an operation.');
  }

  if (/^https?:\/\//i.test(rawUrl) || rawUrl.startsWith('/')) {
    return { mesh_path: rawUrl };
  }

  throw new Error('This model does not have a valid backend mesh reference. Re-import it via Assets to run this tool.');
}

/**
 * Resolve the canonical backend URL for Single Mesh GLB export.
 * Never returns a local Blob URL or viewer-only Draco preview.
 */
export function resolveCanonicalSingleGlbExportUrl(
  asset?: (MeshReferenceAsset & { id?: string; format?: string }) | null,
): string {
  if (!asset) {
    throw new Error('Select a mesh before exporting.');
  }

  const candidates = [
    asset.source?.viewUrl,
    asset.artifacts?.source,
    asset.artifacts?.gameReady,
  ].filter((url): url is string => Boolean(url));
  const serverUrl = candidates.find((url) => !/^(blob|data):/i.test(url));

  if (serverUrl && /\/api\/v1\/system\/jobs\/[^/?#]+\/download/i.test(serverUrl)) {
    const [base, query = ''] = serverUrl.split('?');
    const params = new URLSearchParams(query);
    params.set('artifact_format', 'glb');
    return `${base}?${params.toString()}`;
  }

  const isFileStoreDownload = Boolean(
    serverUrl && /\/api\/v1\/file-upload\/download\//i.test(serverUrl),
  );
  if (asset.asset_id && !asset.asset_id.startsWith('local_') && !isFileStoreDownload) {
    return `/api/v1/system/jobs/${encodeURIComponent(asset.asset_id)}/download?artifact_format=glb`;
  }

  const isNonGlbFormat = Boolean(asset.format && asset.format.toUpperCase() !== 'GLB');
  if (serverUrl && (/^https?:\/\//i.test(serverUrl) || serverUrl.startsWith('/'))) {
    if (isNonGlbFormat && /\/api\/v1\/file-upload\/download\//i.test(serverUrl)) {
      throw new Error('Only persisted workspace assets or GLB uploads can be exported as Single Mesh GLB.');
    }
    return serverUrl;
  }

  const ref = getCanonicalMeshReference(asset);
  if (ref.mesh_file_id) {
    if (isNonGlbFormat) {
      throw new Error('Only persisted workspace assets or GLB uploads can be exported as Single Mesh GLB.');
    }
    return `/api/v1/file-upload/download/${encodeURIComponent(ref.mesh_file_id)}`;
  }
  if (ref.mesh_path && (/^https?:\/\//i.test(ref.mesh_path) || ref.mesh_path.startsWith('/'))) {
    return ref.mesh_path;
  }

  throw new Error('This mesh has no canonical backend GLB download reference.');
}
