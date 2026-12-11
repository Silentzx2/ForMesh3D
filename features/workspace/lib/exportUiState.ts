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

export function sanitizeExportBaseName(rawName?: string | null, fallback = 'mesh'): string {
  const cleaned = (rawName || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .trim();
  return cleaned || fallback;
}

export function formatExportFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ensureGlbArtifactUrl(downloadUrl: string): string {
  if (!downloadUrl) return downloadUrl;
  if (/\/api\/v1\/system\/jobs\/[^/?#]+\/download/i.test(downloadUrl)) {
    const [base, query = ''] = downloadUrl.split('?');
    const params = new URLSearchParams(query);
    params.set('artifact_format', 'glb');
    return `${base}?${params.toString()}`;
  }
  return downloadUrl;
}

/**
 * Backend URLs must be requested through the same-origin proxy; absolute
 * loopback/container hosts in job results are not browser-reachable.
 */
export function toSameOriginApiUrl(url: string): string {
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    if (parsed.pathname.startsWith('/api/v1/')) return `${parsed.pathname}${parsed.search}`;
  } catch {
    // Not a URL; keep it untouched.
  }
  return url;
}
