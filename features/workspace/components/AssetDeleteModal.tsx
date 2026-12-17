'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import type { ModelAsset } from '../types';


function trapDialogFocus(
  event: React.KeyboardEvent<HTMLDivElement>,
  dialogRef: React.RefObject<HTMLDivElement | null>,
  onClose: () => void,
  busy: boolean,
) {
  if (event.key === 'Escape') {
    if (!busy) onClose();
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = dialogRef.current?.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
  );
  if (!controls?.length) {
    event.preventDefault();
    return;
  }
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

interface AssetDeleteModalProps {
  asset: ModelAsset | null;
  onClose: () => void;
  onDeleteWorkspace: (asset: ModelAsset) => Promise<boolean | void>;
  onDeleteStandalone: (asset: ModelAsset) => Promise<boolean | void>;
}

export function AssetDeleteModal({
  asset,
  onClose,
  onDeleteWorkspace,
  onDeleteStandalone,
}: AssetDeleteModalProps) {
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!asset) return;
    const frame = requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled])')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [asset?.id]);

  if (!asset) return null;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const deleted = asset.workspace_id
        ? await onDeleteWorkspace(asset)
        : await onDeleteStandalone(asset);
      if (deleted !== false) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="asset-delete-title"
      onKeyDown={(event) => trapDialogFocus(event, dialogRef, onClose, busy)}
    >
      <div ref={dialogRef} className="w-full max-w-lg rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] text-foreground shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[hsl(var(--border))]">
          <div className="flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-[hsl(var(--status-danger))]" />
            <h2 id="asset-delete-title" className="text-sm font-semibold">Delete Mesh</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close delete dialog"
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-[hsl(var(--surface-2))]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-[hsl(var(--status-danger))]/30 bg-[hsl(var(--status-danger))]/10 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-[hsl(var(--status-danger))] shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <p className="font-semibold text-[hsl(var(--status-danger))]">
                {asset.workspace_id
                  ? <>Delete &quot;{asset.name}&quot; and its entire workspace?</>
                  : <>Delete &quot;{asset.name}&quot;?</>}
              </p>
              <p className="text-[hsl(var(--status-danger))]/80 leading-relaxed">
                {asset.workspace_id
                  ? 'This removes the mesh and all persisted operation outputs and DB records from your workspace.'
                  : 'This removes the uploaded mesh file from storage.'}
              </p>
            </div>
          </div>

        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[hsl(var(--border))] bg-[hsl(var(--surface-0))]">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-4 py-1.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-[hsl(var(--surface-2))]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={busy}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[hsl(var(--status-danger))] text-white hover:bg-[hsl(var(--status-danger))] disabled:opacity-50"
          >
            {busy ? 'Deleting...' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}
