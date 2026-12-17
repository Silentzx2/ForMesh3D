'use client';

import React from 'react';
import type { MeshAssetUploadState } from '@/hooks/useMeshAssetUpload';

export function MeshUploadStatus({
  state,
  onDismiss,
}: {
  state: MeshAssetUploadState;
  onDismiss?: () => void;
}) {
  if (state.status === 'idle') return null;

  const label = state.status === 'uploading'
    ? 'Uploading'
    : state.status === 'verifying'
      ? 'Verifying and saving'
      : state.status === 'saved'
        ? 'Saved to assets'
        : 'Upload failed';
  const formatBytes = (bytes: number) => bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const transfer = state.totalBytes === null
    ? `${formatBytes(state.loadedBytes)} transferred · total unavailable`
    : `${formatBytes(state.loadedBytes)} / ${formatBytes(state.totalBytes)}`;

  return (
    <div
      role={state.status === 'error' ? 'alert' : 'status'}
      aria-live={state.status === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={`rounded-lg border px-2.5 py-2 text-[10px] leading-relaxed transition-opacity animate-in fade-in duration-200 ${state.status === 'error' ? 'border-[hsl(var(--status-danger))]/25 bg-[hsl(var(--status-danger))]/[0.06] text-[hsl(var(--status-danger))]' : state.status === 'saved' ? 'border-[hsl(var(--status-success))]/25 bg-[hsl(var(--status-success))]/[0.06] text-[hsl(var(--status-success))]' : 'border-border bg-[hsl(var(--surface-0))] text-[hsl(var(--foreground))]'}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-semibold">{state.fileName}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-medium">{label}</span>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="p-0.5 rounded text-[hsl(var(--muted-foreground))] hover:text-white transition-colors"
              aria-label="Dismiss upload status"
            >
              ✕
            </button>
          )}
        </div>
      </div>
      {state.status === 'error' ? (
        <p className="mt-1 break-words">{state.error}</p>
      ) : (
        <div className="mt-0.5 flex items-center justify-between gap-2 text-[hsl(var(--muted-foreground))]">
          <span>{transfer}</span>
          <span>{state.percent === null ? 'Percentage unavailable' : `${state.percent}%`}</span>
        </div>
      )}
      {state.status === 'uploading' && state.percent !== null && (
        <div
          role="progressbar"
          aria-label={`Uploading ${state.fileName}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={state.percent}
          className="mt-1.5 h-1 overflow-hidden rounded-full bg-[hsl(var(--surface-2))]"
        >
          <div className="h-full bg-primary transition-[width]" style={{ width: `${state.percent}%` }} />
        </div>
      )}
    </div>
  );
}