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
