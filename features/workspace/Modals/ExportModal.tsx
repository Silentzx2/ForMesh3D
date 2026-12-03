'use client';

import React, { useEffect, useReducer, useRef, useState } from 'react';
import { useWorkspace } from '../store/WorkspaceContext';
import { useViewerStore } from '@/stores/useViewerStore';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HugeiconsIcon } from '@hugeicons/react';
import { Archive, DownloadIcon, LoaderCircle } from '@hugeicons/core-free-icons';
import { toast } from 'sonner';
import { getApiClient } from '@/services/apiClient';
import { exportUiReducer, initialExportUiState, type ExportAction } from '../lib/exportUiState';
import { resolveCanonicalSingleGlbExportUrl } from '../lib/meshReference';
import { downloadBlob } from '../utils/clientExporters';

const ARCHIVE_CATEGORIES = [
  { id: 'mesh', label: 'Meshes' },
  { id: 'texture', label: 'Textures / PBR' },
  { id: 'segmentation', label: 'Segmentation' },
  { id: 'retopology', label: 'Retopology' },
  { id: 'uv', label: 'UV' },
  { id: 'rigging', label: 'Rigging' },
  { id: 'animation', label: 'Animation' },
  { id: 'thumbnails', label: 'Thumbnails' },
  { id: 'metadata', label: 'Metadata' },
] as const;

type ArchiveCategory = (typeof ARCHIVE_CATEGORIES)[number]['id'];

export const ExportModal: React.FC = () => {
  const {
    isExportModalOpen,
    setIsExportModalOpen,
    currentAsset,
    workspaceId: activeWorkspaceId,
  } = useWorkspace();
  const activeModelObject = useViewerStore((state) => state.activeModelObject);
  const viewerSelectedAsset = useViewerStore((state) => state.selectedAsset);
  const viewerLoadState = useViewerStore((state) => state.assetSelectionState);
  const loadedModelUrl = useViewerStore((state) => state.loadedModelUrl);
  const [exportState, dispatchExport] = useReducer(exportUiReducer, initialExportUiState);
  const exportLockRef = useRef(false);
  const [selectedArchiveCategories, setSelectedArchiveCategories] = useState<ArchiveCategory[]>(
    () => ARCHIVE_CATEGORIES.map((category) => category.id),
  );

  const isExporting = exportState.status === 'exporting';
  const archiveWorkspaceId = currentAsset?.workspace_id || activeWorkspaceId || null;
  const viewerMatchesCurrentAsset = Boolean(
    currentAsset &&
    viewerSelectedAsset?.id === currentAsset.id &&
    viewerLoadState === 'ready' &&
    loadedModelUrl,
  );
  const canExportSingleMesh = Boolean(activeModelObject && viewerMatchesCurrentAsset);
  const assetBaseName = (currentAsset?.name || 'mesh')
    .replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .trim() || 'mesh';

  useEffect(() => {
    if (!isExportModalOpen) dispatchExport({ type: 'reset' });
  }, [isExportModalOpen]);

  const runExport = async (
    action: ExportAction,
    operation: () => Promise<void>,
  ) => {
    if (exportLockRef.current) return;
    exportLockRef.current = true;
    dispatchExport({ type: 'start', action });
    try {
      await operation();
      dispatchExport({ type: 'success', action });
      toast.success(action === 'single-glb' ? 'Mesh GLB exported' : 'Workspace archive downloaded');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Export failed.';
      dispatchExport({ type: 'failure', action, message });
      toast.error('Export failed', { description: message });
    } finally {
      exportLockRef.current = false;
    }
  };

  const handleSingleMeshExport = () => runExport('single-glb', async () => {
    if (!currentAsset || !viewerMatchesCurrentAsset) {
      throw new Error('Load the selected mesh in the viewport before exporting it.');
    }
    const exportUrl = resolveCanonicalSingleGlbExportUrl(currentAsset);
    const blob = await getApiClient().get<Blob>(exportUrl, { responseType: 'blob' });
    if (!blob || !blob.size) {
      throw new Error('The server returned an empty GLB file.');
    }
    downloadBlob(blob, `${assetBaseName}.glb`);
  });

  const handleWorkspaceArchive = () => runExport('workspace-archive', async () => {
    if (!archiveWorkspaceId) throw new Error('Select a workspace asset before creating an archive.');
    if (selectedArchiveCategories.length === 0) {
      throw new Error('Select at least one workspace category to archive.');
    }
    const include = encodeURIComponent(selectedArchiveCategories.join(','));
    const url = `/api/v1/system/workspaces/${encodeURIComponent(archiveWorkspaceId)}/archive?include=${include}`;
    const blob = await getApiClient().get<Blob>(url, { responseType: 'blob' });
    if (!blob.size) throw new Error('The server returned an empty workspace archive.');
    if (!['application/gzip', 'application/x-gzip'].includes(blob.type.toLowerCase())) {
      throw new Error('The server did not return a valid gzip workspace archive.');
    }
    downloadBlob(blob, `${archiveWorkspaceId}_archive.tar.gz`);
  });

  const updateArchiveCategory = (category: ArchiveCategory, checked: boolean) => {
    setSelectedArchiveCategories((current) => checked
      ? (current.includes(category) ? current : [...current, category])
      : current.filter((item) => item !== category));
    dispatchExport({ type: 'reset' });
  };

  const isSingleExporting = exportState.status === 'exporting' && exportState.action === 'single-glb';
  const isArchiveExporting = exportState.status === 'exporting' && exportState.action === 'workspace-archive';

  return (
    <Dialog
      open={isExportModalOpen}
      onOpenChange={(open) => {
        if (!isExporting) setIsExportModalOpen(open);
      }}
    >
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md max-h-[88vh] p-0 gap-0 flex flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[hsl(var(--surface-1))] shadow-[0_24px_64px_rgba(0,0,0,0.75)] text-xs">
        <DialogHeader className="border-b border-white/[0.08] px-4 py-3 pr-10 text-left">
          <DialogTitle className="text-sm font-semibold text-white">Export</DialogTitle>
          <DialogDescription className="text-[11px] text-zinc-400 truncate max-w-[320px]">
            Choose a single mesh download or a workspace archive. These actions are independent.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          <section
            aria-labelledby="export-single-mesh-title"
            className="rounded-xl border border-white/[0.1] bg-[hsl(var(--surface-2))] p-3.5 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 rounded-lg bg-primary/10 p-2 text-primary">
                <HugeiconsIcon icon={DownloadIcon} size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="export-single-mesh-title" className="text-xs font-bold text-white">
                  Single Mesh GLB
                </h3>
                <p className="mt-1 text-[10px] leading-relaxed text-zinc-400">
                  Export only the currently loaded viewport mesh as one binary GLB. Animation clips use their dedicated export controls.
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              className="w-full h-11 rounded-full"
              onClick={() => void handleSingleMeshExport()}
              disabled={!canExportSingleMesh || isExporting}
              aria-busy={isSingleExporting}
            >
              {isSingleExporting ? (
                <>
                  <HugeiconsIcon icon={LoaderCircle} size={15} className="mr-1.5 animate-spin" />
                  Exporting GLB…
                </>
              ) : (
                <>
                  <HugeiconsIcon icon={DownloadIcon} size={15} className="mr-1.5" />
                  Export Single GLB
                </>
              )}
            </Button>
            {!canExportSingleMesh && (
              <p className="text-[10px] text-zinc-500" role="status">
                Select a mesh and wait until it is loaded in the viewport to enable this action.
              </p>
            )}
            {exportState.status === 'success' && exportState.action === 'single-glb' && (
              <p className="text-[10px] text-emerald-400" role="status" aria-live="polite">
                GLB download started successfully.
              </p>
            )}
            {exportState.status === 'failed' && exportState.action === 'single-glb' && (
              <p className="text-[10px] text-rose-400" role="alert">
                {exportState.message}
              </p>
            )}
          </section>

          <section
            aria-labelledby="export-workspace-title"
            className="rounded-xl border border-white/[0.1] bg-[hsl(var(--surface-2))] p-3.5 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 rounded-lg bg-primary/10 p-2 text-primary">
                <HugeiconsIcon icon={Archive} size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="export-workspace-title" className="text-xs font-bold text-white">
                  Workspace Archive (.tar.gz)
                </h3>
                <p className="mt-1 text-[10px] leading-relaxed text-zinc-400">
                  Package the files already saved in the selected workspace. Extract the archive and choose any mesh file you need.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              {ARCHIVE_CATEGORIES.map((category) => (
                <label
                  key={category.id}
                  htmlFor={`archive-category-${category.id}`}
                  className="flex min-w-0 min-h-11 items-center gap-2 py-1 text-[10px] text-zinc-300 cursor-pointer"
                >
                  <Checkbox
                    id={`archive-category-${category.id}`}
                    checked={selectedArchiveCategories.includes(category.id)}
                    onCheckedChange={(checked) => updateArchiveCategory(category.id, checked === true)}
                    disabled={isExporting}
                    className="h-4 w-4"
                  />
                  <span>{category.label}</span>
                </label>
              ))}
            </div>

            <div className="flex items-center justify-between border-t border-white/[0.08] pt-2">
              <span className="text-[10px] text-zinc-500 tabular-nums">
                {selectedArchiveCategories.length} / {ARCHIVE_CATEGORIES.length} categories selected
              </span>
              <span className="text-[10px] font-mono text-zinc-500">.tar.gz</span>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full h-11 rounded-full border-white/[0.14] text-zinc-100"
              onClick={() => void handleWorkspaceArchive()}
              disabled={!archiveWorkspaceId || selectedArchiveCategories.length === 0 || isExporting}
              aria-busy={isArchiveExporting}
            >
              {isArchiveExporting ? (
                <>
                  <HugeiconsIcon icon={LoaderCircle} size={15} className="mr-1.5 animate-spin" />
                  Building Archive…
                </>
              ) : (
                <>
                  <HugeiconsIcon icon={Archive} size={15} className="mr-1.5" />
                  Export Workspace Archive
                </>
              )}
            </Button>
            {!archiveWorkspaceId && (
              <p className="text-[10px] text-zinc-500" role="status">
                This asset is not attached to a workspace yet. Save or select a workspace asset to enable archive export.
              </p>
            )}
            {exportState.status === 'success' && exportState.action === 'workspace-archive' && (
              <p className="text-[10px] text-emerald-400" role="status" aria-live="polite">
                Workspace archive download started successfully.
              </p>
            )}
            {exportState.status === 'failed' && exportState.action === 'workspace-archive' && (
              <p className="text-[10px] text-rose-400" role="alert">
                {exportState.message}
              </p>
            )}
          </section>
        </div>

        <div className="flex justify-end border-t border-white/[0.08] px-4 py-3">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-11 min-w-20"
            onClick={() => setIsExportModalOpen(false)}
            disabled={isExporting}
          >
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
