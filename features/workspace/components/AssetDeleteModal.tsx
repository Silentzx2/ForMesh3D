'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RotateCcw, Trash2, X } from 'lucide-react';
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

export interface TrashItem {
  trash_id: string;
  kind: 'workspace' | 'asset';
  workspace_id: string;
  asset_id?: string | null;
  name: string;
  asset_type?: string | null;
  operation_type?: string | null;
  trashed_at?: string;
}

interface AssetDeleteModalProps {
  asset: ModelAsset | null;
  onClose: () => void;
  onDeleteWorkspace: (workspaceId: string, permanent: boolean) => Promise<boolean | void>;
  onDeleteStandalone: (asset: ModelAsset) => Promise<boolean | void>;
}

export function AssetDeleteModal({
  asset,
  onClose,
  onDeleteWorkspace,
  onDeleteStandalone,
}: AssetDeleteModalProps) {
  const [permanent, setPermanent] = useState(false);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!asset) return;
    setPermanent(false);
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
        ? await onDeleteWorkspace(asset.workspace_id, permanent)
        : await onDeleteStandalone(asset);
      if (deleted !== false) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="asset-delete-title"
      onKeyDown={(event) => trapDialogFocus(event, dialogRef, onClose, busy)}
    >
      <div ref={dialogRef} className="w-full max-w-lg rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] text-foreground shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[hsl(var(--border))]">
          <div className="flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-rose-400" />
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
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <p className="font-semibold text-rose-200">
                {asset.workspace_id
                  ? <>Delete &quot;{asset.name}&quot; and its entire workspace?</>
                  : <>Delete &quot;{asset.name}&quot;?</>}
              </p>
              <p className="text-rose-200/80 leading-relaxed">
                {asset.workspace_id
                  ? 'This removes the mesh and all persisted operation outputs and DB records from your workspace.'
                  : 'This removes the uploaded mesh file from storage.'}
              </p>
            </div>
          </div>

          {asset.workspace_id && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={permanent}
                onChange={(event) => setPermanent(event.target.checked)}
                className="rounded border-[hsl(var(--border))]"
              />
              <span>Delete permanently (skip temporary Trash Bin)</span>
            </label>
          )}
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
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-rose-500 text-white hover:bg-rose-600 disabled:opacity-50"
          >
            {busy ? 'Deleting...' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface TrashBinModalProps {
  open: boolean;
  items: TrashItem[];
  loading: boolean;
  onClose: () => void;
  onRestore: (trashId: string) => Promise<void>;
  onPurge: (trashId: string) => Promise<void>;
  onEmpty: () => Promise<void>;
}

export function TrashBinModal({
  open,
  items,
  loading,
  onClose,
  onRestore,
  onPurge,
  onEmpty,
}: TrashBinModalProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      dialogRef.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trash-bin-title"
      onKeyDown={(event) => trapDialogFocus(event, dialogRef, onClose, busyId !== null)}
    >
      <div ref={dialogRef} className="w-full max-w-lg rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] text-foreground shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[hsl(var(--border))]">
          <div className="flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-muted-foreground" />
            <h2 id="trash-bin-title" className="text-sm font-semibold">Trash Bin</h2>
            <span className="text-[11px] text-muted-foreground">(Temporary — OS cleanup may remove it)</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trash bin"
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-[hsl(var(--surface-2))]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 flex-1 overflow-y-auto space-y-2">
          {loading ? (
            <p className="text-xs text-muted-foreground text-center py-8">Loading trash...</p>
          ) : items.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-8">Trash bin is empty.</p>
          ) : (
            items.map((item) => (
              <div
                key={item.trash_id}
                className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-0))]"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium truncate">{item.name}</p>
                  <p className="text-[10px] text-muted-foreground font-mono">
                    {item.kind === 'workspace' ? 'Entire Workspace' : item.operation_type || 'Derived Version'}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={async () => {
                      setBusyId(item.trash_id);
                      try {
                        await onRestore(item.trash_id);
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] text-foreground flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={async () => {
                      if (!window.confirm(`Permanently delete "${item.name}"? This cannot be undone.`)) return;
                      setBusyId(item.trash_id);
                      try {
                        await onPurge(item.trash_id);
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                    aria-label="Delete permanently"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between px-5 py-3 border-t border-[hsl(var(--border))] bg-[hsl(var(--surface-0))]">
          <button
            type="button"
            disabled={items.length === 0 || busyId !== null}
            onClick={async () => {
              if (!window.confirm('Permanently delete every item in Trash? This cannot be undone.')) return;
              setBusyId('__empty');
              try {
                await onEmpty();
              } finally {
                setBusyId(null);
              }
            }}
            className="text-xs font-medium text-rose-400 hover:text-rose-300 disabled:opacity-40"
          >
            Empty Trash
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-medium bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))]"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
