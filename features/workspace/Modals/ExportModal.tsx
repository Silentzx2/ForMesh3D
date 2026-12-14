'use client';

import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { useWorkspaceTool, useWorkspaceAssets } from '../store/WorkspaceContext';
import { useViewerStore } from '@/stores/useViewerStore';
import { useRigStore } from '@/stores/useRigStore';
import { type RigNamingPreset } from '../rig/skinWeights';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HugeiconsIcon } from '@hugeicons/react';
import { Archive, DownloadIcon, LayersIcon, LoaderCircle } from '@hugeicons/core-free-icons';
import { toast } from 'sonner';
import { getApiClient, type WorkspaceOutputCategory } from '@/services/apiClient';
import {
  ensureGlbArtifactUrl,
  exportUiReducer,
  formatExportFileSize,
  initialExportUiState,
  sanitizeExportBaseName,
  type ExportAction,
} from '../lib/exportUiState';
import { normalizeBackendAssetUrl } from '@/services/apiClient';
import { resolveCanonicalSingleGlbExportUrl } from '../lib/meshReference';
import { downloadBlob, exportRiggedGlb } from '../utils/clientExporters';

const OUTPUT_EXPORT_CATEGORIES: { id: WorkspaceOutputCategory; label: string }[] = [
  { id: 'retopology', label: 'Retopology' },
  { id: 'refine', label: 'Refine' },
  { id: 'rigging', label: 'Rigging' },
  { id: 'segment', label: 'Segment' },
  { id: 'texture', label: 'Texture' },
  { id: 'lod', label: 'LOD' },
  { id: 'collision', label: 'Collision' },
];

interface SingleGlbExportCandidate {
  id: string;
  name: string;
  categoryLabel: string;
  format: string;
  sizeBytes: number;
  thumbnailUrl: string | null;
  resolveUrl: () => string;
}

const ARCHIVE_CATEGORIES = [
  { id: 'mesh', label: 'Meshes' },
  { id: 'texture', label: 'Textures / PBR' },
  { id: 'segmentation', label: 'Segmentation' },
  { id: 'retopology', label: 'Retopology' },
  { id: 'refine', label: 'Refine' },
  { id: 'uv', label: 'UV' },
  { id: 'lod', label: 'LOD' },
  { id: 'collision', label: 'Collision' },
  { id: 'rigging', label: 'Rigging' },
  { id: 'animation', label: 'Animation' },
  { id: 'thumbnails', label: 'Thumbnails' },
  { id: 'metadata', label: 'Metadata' },
] as const;

type ArchiveCategory = (typeof ARCHIVE_CATEGORIES)[number]['id'];

export const ExportModal: React.FC = () => {
  const { isExportModalOpen, setIsExportModalOpen } = useWorkspaceTool();
  const { currentAsset, workspaceId: activeWorkspaceId } = useWorkspaceAssets();
  const activeModelObject = useViewerStore((state) => state.activeModelObject);
  const viewerSelectedAsset = useViewerStore((state) => state.selectedAsset);
  const viewerLoadState = useViewerStore((state) => state.assetSelectionState);
  const loadedModelUrl = useViewerStore((state) => state.loadedModelUrl);
  const hasBoundRig = useRigStore((state) => state.hasBoundSkin);
  const rigNeedsBind = useRigStore((state) => state.needsBind);
  const rigBones = useRigStore((state) => state.bones);
  const [exportState, dispatchExport] = useReducer(exportUiReducer, initialExportUiState);
  const [exportTab, setExportTab] = useState<'individual' | 'archive'>('individual');
  const [exportFormat, setExportFormat] = useState<'glb' | 'obj' | 'stl' | 'ply' | 'fbx'>('glb');
  const [rigNamingPreset, setRigNamingPreset] = useState<RigNamingPreset>('custom');
  const exportLockRef = useRef(false);
  const [selectedArchiveCategories, setSelectedArchiveCategories] = useState<ArchiveCategory[]>(
    () => ARCHIVE_CATEGORIES.map((category) => category.id),
  );

  const isExporting = exportState.status === 'exporting';
  const archiveWorkspaceId = currentAsset?.workspace_id || activeWorkspaceId || null;
  const sourceAssetId =
    currentAsset?.workspace_id === archiveWorkspaceId
      ? currentAsset?.sourceAssetId || currentAsset?.asset_id || null
      : null;
  const viewerMatchesCurrentAsset = Boolean(
    currentAsset &&
    viewerSelectedAsset?.id === currentAsset.id &&
    viewerLoadState === 'ready' &&
    loadedModelUrl,
  );
  const canExportSingleMesh = Boolean(activeModelObject && viewerMatchesCurrentAsset);

  const outputQueries = useQueries({
    queries: OUTPUT_EXPORT_CATEGORIES.map(({ id }) => ({
      queryKey: ['workspace-operation-outputs', archiveWorkspaceId, sourceAssetId, id],
      queryFn: ({ signal }) => getApiClient().getWorkspaceOperationOutputs(archiveWorkspaceId!, sourceAssetId!, id, signal),
      enabled: Boolean(isExportModalOpen && archiveWorkspaceId && sourceAssetId),
      staleTime: 20_000,
      gcTime: 5 * 60 * 1000,
      retry: false,
    })),
  });

  const exportCandidates = useMemo<SingleGlbExportCandidate[]>(() => {
    if (!currentAsset) return [];
    const primaryId = currentAsset.asset_id || currentAsset.id;
    const primary: SingleGlbExportCandidate = {
      id: primaryId,
      name: currentAsset.name || 'mesh',
      categoryLabel: 'Active',
      format: (currentAsset.format || 'GLB').toUpperCase(),
      sizeBytes: 0,
      thumbnailUrl: currentAsset.thumbnail || null,
      resolveUrl: () => resolveCanonicalSingleGlbExportUrl(currentAsset),
    };
    const seen = new Set<string>([primaryId]);
    const derived: SingleGlbExportCandidate[] = [];

    outputQueries.forEach((query, index) => {
      const data = query.data;
      if (!data || data.workspace_id !== archiveWorkspaceId || data.source_asset_id !== sourceAssetId) return;
      const categoryLabel = OUTPUT_EXPORT_CATEGORIES[index].label;
      for (const operation of data.operations) {
        for (const output of operation.outputs) {
          if (!output.can_load_in_viewer || seen.has(output.asset_id)) continue;
          seen.add(output.asset_id);
          derived.push({
            id: output.asset_id,
            name: output.filename,
            categoryLabel,
            format: output.format.toUpperCase(),
            sizeBytes: output.size_bytes,
            thumbnailUrl: output.thumbnail_url || null,
            resolveUrl: () => ensureGlbArtifactUrl(output.download_url),
          });
        }
      }
    });

    return [primary, ...derived];
  }, [currentAsset, outputQueries, archiveWorkspaceId, sourceAssetId]);

  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const selectedCandidate = useMemo(
    () => exportCandidates.find((item) => item.id === selectedCandidateId) ?? exportCandidates[0] ?? null,
    [exportCandidates, selectedCandidateId],
  );
  const [exportFilename, setExportFilename] = useState('mesh');
  const [archiveFilename, setArchiveFilename] = useState('workspace_archive');
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});
  const isFetchingOutputs = outputQueries.some((q) => q.isFetching);

  const workspaceSummaryQuery = useQueries({
    queries: [{
      queryKey: ['export-workspace-summary', archiveWorkspaceId],
      queryFn: async ({ signal }: { signal?: AbortSignal }) => {
        if (!archiveWorkspaceId) return null;
        const res = await fetch(`/api/v1/system/workspace/generate/${encodeURIComponent(archiveWorkspaceId)}`, { signal });
        if (!res.ok) return null;
        return res.json();
      },
      enabled: Boolean(isExportModalOpen && archiveWorkspaceId),
      staleTime: 20_000,
      retry: false,
    }],
  });

  const disabledArchiveCategories = useMemo(() => {
    const disabled = new Set<ArchiveCategory>();
    if (!archiveWorkspaceId) return disabled;

    const opTypes = new Set<string>();
    const summaryData = workspaceSummaryQuery[0]?.data;
    const versions = summaryData?.versions || summaryData?.data?.versions || [];
    for (const v of versions) {
      if (v && !v.is_base && v.operation_type) {
        opTypes.add(String(v.operation_type).toLowerCase());
      }
    }
    const assetsList = summaryData?.assets || summaryData?.data?.assets || [];
    for (const a of assetsList) {
      if (a?.operation_type) opTypes.add(String(a.operation_type).toLowerCase());
    }

    const categoryQueryIndex: Partial<Record<ArchiveCategory, number>> = {
      retopology: 0,
      refine: 1,
      rigging: 2,
      segmentation: 3,
      texture: 4,
      lod: 5,
      collision: 6,
    };
    (Object.entries(categoryQueryIndex) as [ArchiveCategory, number][]).forEach(([archiveCat, queryIdx]) => {
      const query = outputQueries[queryIdx];
      if (
        query &&
        !query.isLoading &&
        !query.isError &&
        query.data &&
        query.data.workspace_id === archiveWorkspaceId &&
        query.data.source_asset_id === sourceAssetId &&
        query.data.operations.length === 0
      ) {
        disabled.add(archiveCat);
      } else if (summaryData && !opTypes.has(archiveCat) && !(archiveCat === 'segmentation' && opTypes.has('segment'))) {
        if (archiveCat === 'retopology' && !opTypes.has('remesh') && !opTypes.has('mesh_retopology')) disabled.add(archiveCat);
        else if (archiveCat === 'rigging' && !opTypes.has('rig') && !opTypes.has('auto_rig')) disabled.add(archiveCat);
        else if (archiveCat === 'segmentation' && !opTypes.has('segment') && !opTypes.has('mesh_segmentation')) disabled.add(archiveCat);
        else if (archiveCat === 'texture' && !opTypes.has('texture_painting') && !opTypes.has('mesh_painting') && !opTypes.has('pbr')) disabled.add(archiveCat);
      }
    });

    if (summaryData) {
      if (!opTypes.has('uv') && !opTypes.has('uv_unwrapping')) disabled.add('uv');
      if (!opTypes.has('animation') && !opTypes.has('animate') && !opTypes.has('motion_generation')) disabled.add('animation');
    }
    return disabled;
  }, [archiveWorkspaceId, sourceAssetId, outputQueries, workspaceSummaryQuery]);

  const effectiveArchiveCategories = useMemo(
    () => selectedArchiveCategories.filter((cat) => !disabledArchiveCategories.has(cat)),
    [selectedArchiveCategories, disabledArchiveCategories],
  );

  useEffect(() => {
    if (!isExportModalOpen) {
      if (!exportLockRef.current) {
        dispatchExport({ type: 'reset' });
      }
      setSelectedCandidateId(null);
      setBrokenThumbs({});
    }
  }, [isExportModalOpen]);

  useEffect(() => {
    if (selectedCandidate) {
      setExportFilename(sanitizeExportBaseName(selectedCandidate.name));
    }
  }, [selectedCandidate?.id, selectedCandidate?.name]);

  useEffect(() => {
    setArchiveFilename(sanitizeExportBaseName(archiveWorkspaceId ? `${archiveWorkspaceId}_archive` : 'workspace_archive'));
  }, [archiveWorkspaceId]);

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

  const isActiveCandidateSelected = Boolean(
    selectedCandidate && exportCandidates[0] && selectedCandidate.id === exportCandidates[0].id,
  );
  const canExportBrowserRigGlb = Boolean(
    hasBoundRig && activeModelObject && exportFormat === 'glb' && isActiveCandidateSelected,
  );
  const rigGlbStale = Boolean(hasBoundRig && rigNeedsBind && exportFormat === 'glb');

  const handleSingleMeshExport = () => runExport('single-glb', async () => {
    if (!currentAsset || !viewerMatchesCurrentAsset || !selectedCandidate) {
      throw new Error('Load the selected mesh in the viewport before exporting it.');
    }
    if (rigGlbStale) {
      throw new Error('Re-bind in Rig Mode before exporting the updated skeleton.');
    }
    const safeName = sanitizeExportBaseName(exportFilename, sanitizeExportBaseName(selectedCandidate.name));
    if (canExportBrowserRigGlb && activeModelObject) {
      const rigBlob = await exportRiggedGlb(activeModelObject, rigBones, rigNamingPreset);
      if (!rigBlob || !rigBlob.size) {
        throw new Error('Failed to generate rigged GLB payload.');
      }
      downloadBlob(rigBlob, `${safeName}.glb`);
      return;
    }
    let exportUrl = selectedCandidate.resolveUrl();
    const candidateNativeFormat = selectedCandidate.format.toLowerCase();
    const uploadMatch = exportUrl.match(/\/api\/v1\/file-upload\/download\/([^/?#]+)/i);
    if (uploadMatch && exportFormat !== candidateNativeFormat) {
      exportUrl = `/api/v1/system/jobs/${encodeURIComponent(uploadMatch[1])}/download?artifact_format=${exportFormat}`;
    } else if (/\/api\/v1\/system\/jobs\/[^/]+\/download/i.test(exportUrl)) {
      exportUrl = exportUrl.replace(/([?&])artifact_format=[^&]+/i, `$1artifact_format=${exportFormat}`);
      if (!/[?&]artifact_format=/i.test(exportUrl)) {
        exportUrl += (exportUrl.includes('?') ? '&' : '?') + `artifact_format=${exportFormat}`;
      }
    }
    const targetUrl = normalizeBackendAssetUrl(exportUrl);
    if (!targetUrl) throw new Error('Failed to resolve export URL.');
    const blob = await getApiClient().get<Blob>(targetUrl, { responseType: 'blob', timeout: 120_000 });
    if (!blob || !blob.size) {
      throw new Error(`The server returned an empty ${exportFormat.toUpperCase()} file.`);
    }
    downloadBlob(blob, `${safeName}.${exportFormat}`);
  });

  const handleWorkspaceArchive = () => runExport('workspace-archive', async () => {
    if (!archiveWorkspaceId) throw new Error('Select a workspace asset before creating an archive.');
    if (effectiveArchiveCategories.length === 0) {
      throw new Error('Select at least one workspace category to archive.');
    }
    const include = encodeURIComponent(effectiveArchiveCategories.join(','));
    const safeArchiveName = sanitizeExportBaseName(
      archiveFilename,
      sanitizeExportBaseName(`${archiveWorkspaceId}_archive`),
    );
    const url = normalizeBackendAssetUrl(
      `/api/v1/system/workspaces/${encodeURIComponent(archiveWorkspaceId)}/archive?include=${include}&filename=${encodeURIComponent(`${safeArchiveName}.tar.gz`)}`,
    );
    if (!url) throw new Error('Failed to resolve archive URL.');
    const blob = await getApiClient().get<Blob>(url, { responseType: 'blob', timeout: 300_000 });
    if (!blob.size) throw new Error('The server returned an empty workspace archive.');
    if (!['application/gzip', 'application/x-gzip'].includes(blob.type.toLowerCase())) {
      throw new Error('The server did not return a valid gzip workspace archive.');
    }
    downloadBlob(blob, `${safeArchiveName}.tar.gz`);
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
      onOpenChange={setIsExportModalOpen}
    >
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg max-h-[88vh] p-0 gap-0 flex flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[hsl(var(--surface-1))] shadow-[0_24px_64px_rgba(0,0,0,0.75)] text-xs">
        <DialogHeader className="border-b border-white/[0.08] px-4 py-3 pr-10 text-left">
          <DialogTitle className="text-sm font-semibold text-white">Export</DialogTitle>
          <DialogDescription className="text-[11px] text-zinc-400 truncate max-w-[420px]">
            Choose a single mesh download or a workspace archive. These actions are independent.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          <div role="tablist" aria-label="Export mode" className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[hsl(var(--surface-0))] border border-white/[0.08]">
            <button
              type="button"
              role="tab"
              aria-selected={exportTab === 'individual'}
              disabled={isExporting}
              onClick={() => setExportTab('individual')}
              className={`h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                exportTab === 'individual'
                  ? 'bg-primary text-black shadow-sm'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              <HugeiconsIcon icon={DownloadIcon} size={14} className="shrink-0" />
              <span>Individual Mesh</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={exportTab === 'archive'}
              disabled={isExporting}
              onClick={() => setExportTab('archive')}
              className={`h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                exportTab === 'archive'
                  ? 'bg-primary text-black shadow-sm'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              <HugeiconsIcon icon={Archive} size={14} className="shrink-0" />
              <span>Workspace Archive</span>
            </button>
          </div>

          {exportTab === 'individual' ? (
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
                  Individual Mesh
                </h3>
                <p className="mt-1 text-[10px] leading-relaxed text-zinc-400">
                  Export the original saved mesh or convert on demand to GLB, OBJ, STL, or PLY. Animation clips use their dedicated export controls.
                </p>
              </div>
            </div>

            {canExportSingleMesh && selectedCandidate && (
              <div className="space-y-2.5">
                {/* Preview + Rename */}
                <div className="flex items-center gap-3 rounded-lg border border-white/[0.08] bg-[hsl(var(--surface-1))] p-2.5">
                  <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-md bg-[hsl(var(--surface-3))] flex items-center justify-center text-zinc-500">
                    <HugeiconsIcon icon={LayersIcon} size={18} />
                    {selectedCandidate.thumbnailUrl && !brokenThumbs[selectedCandidate.id] && (
                      <img
                        src={selectedCandidate.thumbnailUrl}
                        alt={`Preview of ${selectedCandidate.name}`}
                        loading="lazy"
                        decoding="async"
                        className="absolute inset-0 h-full w-full object-cover"
                        onError={() => setBrokenThumbs((prev) => ({ ...prev, [selectedCandidate.id]: true }))}
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="export-glb-filename" className="text-[10px] font-medium text-zinc-400">
                        File name
                      </label>
                      <span className="truncate text-[10px] text-zinc-500 tabular-nums">
                        {selectedCandidate.categoryLabel} · {selectedCandidate.format}
                        {selectedCandidate.sizeBytes > 0 ? ` · ${formatExportFileSize(selectedCandidate.sizeBytes)}` : ''}
                      </span>
                    </div>
                    <div className="flex h-8 items-center rounded-md border border-white/[0.1] bg-[hsl(var(--surface-0))] px-2.5 focus-within:ring-2 focus-within:ring-primary">
                      <input
                        id="export-glb-filename"
                        type="text"
                        value={exportFilename}
                        onChange={(e) => setExportFilename(e.target.value)}
                        disabled={isExporting}
                        placeholder="mesh"
                        className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-100 outline-none placeholder:text-zinc-600 disabled:opacity-50"
                      />
                      <span className="ml-1.5 shrink-0 select-none text-[10px] font-mono text-zinc-500">.{exportFormat}</span>
                    </div>
                  </div>
                </div>

                {/* Format selector (backend converts glb/obj/stl/ply on demand) */}
                <div className="space-y-1">
                  <span className="text-[10px] font-medium text-zinc-400">Format</span>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-1.5">
                    {(['glb', 'obj', 'stl', 'ply', ...(selectedCandidate.format.toUpperCase() === 'FBX' ? ['fbx'] : [])] as const).map((fmt) => {
                      const activeFmt = exportFormat === fmt;
                      return (
                        <button
                          key={fmt}
                          type="button"
                          disabled={isExporting}
                          onClick={() => setExportFormat(fmt as any)}
                          className={`h-7 rounded-lg text-[10px] font-mono font-semibold uppercase transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            activeFmt
                              ? 'bg-primary text-black'
                              : 'bg-[hsl(var(--surface-1))] text-zinc-400 hover:text-white border border-white/[0.08]'
                          }`}
                        >
                          {fmt}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Rigged skeleton bone naming preset when browser-bound GLB is active */}
                {canExportBrowserRigGlb && (
                  <div className="space-y-1.5 rounded-lg border border-white/[0.08] bg-[hsl(var(--surface-1))] p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium text-zinc-300">Rigged skeleton naming</span>
                      <span className="text-[10px] text-emerald-400">Skin included</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {([
                        { id: 'custom', label: 'Custom (as typed)' },
                        { id: 'mixamo', label: 'Mixamo (mixamorig*)' },
                      ] as const).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={isExporting}
                          onClick={() => setRigNamingPreset(preset.id)}
                          className={`h-7 rounded-lg px-2 text-[10px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            rigNamingPreset === preset.id
                              ? 'bg-primary text-black font-semibold'
                              : 'bg-[hsl(var(--surface-0))] text-zinc-300 hover:text-white border border-white/[0.08]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    {rigNeedsBind && (
                      <p className="text-[10px] text-amber-300">
                        Bones changed since last bind. Re-bind in Rig Mode to update skin weights.
                      </p>
                    )}
                  </div>
                )}

                {/* Mesh selector when generated + operation outputs exist */}
                {exportCandidates.length > 1 && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between px-0.5">
                      <span className="text-[10px] font-medium text-zinc-400">Select mesh</span>
                      <span className="text-[10px] text-zinc-500 tabular-nums">{exportCandidates.length} available</span>
                    </div>
                    <div
                      role="radiogroup"
                      aria-label="Mesh to export"
                      className="max-h-40 overflow-y-auto rounded-lg border border-white/[0.08] bg-[hsl(var(--surface-1))] divide-y divide-white/[0.06]"
                    >
                      {exportCandidates.map((candidate) => {
                        const isSelected = candidate.id === selectedCandidate.id;
                        return (
                          <button
                            key={candidate.id}
                            type="button"
                            role="radio"
                            aria-checked={isSelected}
                            disabled={isExporting}
                            onClick={() => setSelectedCandidateId(candidate.id)}
                            className={`flex min-h-11 w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:opacity-50 ${
                              isSelected ? 'bg-primary/10' : 'hover:bg-white/[0.03]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                                isSelected ? 'border-primary' : 'border-zinc-600'
                              }`}
                            >
                              {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                            </span>
                            <div className="relative h-7 w-7 shrink-0 overflow-hidden rounded bg-[hsl(var(--surface-3))] flex items-center justify-center text-zinc-500">
                              <HugeiconsIcon icon={LayersIcon} size={13} />
                              {candidate.thumbnailUrl && !brokenThumbs[candidate.id] && (
                                <img
                                  src={candidate.thumbnailUrl}
                                  alt=""
                                  loading="lazy"
                                  decoding="async"
                                  className="absolute inset-0 h-full w-full object-cover"
                                  onError={() => setBrokenThumbs((prev) => ({ ...prev, [candidate.id]: true }))}
                                />
                              )}
                            </div>
                            <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-100">
                              {candidate.name}
                            </span>
                            <span className="shrink-0 text-[10px] text-zinc-400 tabular-nums">
                              {candidate.categoryLabel} · {candidate.format}
                              {candidate.sizeBytes > 0 ? ` · ${formatExportFileSize(candidate.sizeBytes)}` : ''}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {isFetchingOutputs && exportCandidates.length <= 1 && (
                  <p className="text-[10px] text-zinc-500" role="status">
                    Checking saved operation outputs…
                  </p>
                )}
              </div>
            )}
            <Button
              type="button"
              size="sm"
              className="w-full h-11 rounded-full"
              onClick={() => void handleSingleMeshExport()}
              disabled={!canExportSingleMesh || rigGlbStale || isExporting}
              aria-busy={isSingleExporting}
            >
              {isSingleExporting ? (
                <>
                  <HugeiconsIcon icon={LoaderCircle} size={15} className="mr-1.5 animate-spin" />
                  Exporting {exportFormat.toUpperCase()}…
                </>
              ) : (
                <>
                  <HugeiconsIcon icon={DownloadIcon} size={15} className="mr-1.5" />
                  Export {exportFormat.toUpperCase()}
                </>
              )}
            </Button>
            {!canExportSingleMesh && (
              <p className="text-[10px] text-zinc-500" role="status">
                Select a mesh and wait until it is loaded in the viewport to enable this action.
              </p>
            )}
            {rigGlbStale && (
              <p className="text-[10px] text-amber-300" role="status">
                Re-bind in Rig Mode to export the current bone positions.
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
          ) : (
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
              {ARCHIVE_CATEGORIES.map((category) => {
                const isUnavailable = disabledArchiveCategories.has(category.id);
                const row = (
                  <label
                    key={category.id}
                    htmlFor={`archive-category-${category.id}`}
                    tabIndex={isUnavailable ? 0 : undefined}
                    className={`flex min-w-0 min-h-11 items-center gap-2 py-1 text-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded ${
                      isUnavailable
                        ? 'text-zinc-500 opacity-45 cursor-not-allowed'
                        : 'text-zinc-300 cursor-pointer'
                    }`}
                  >
                    <Checkbox
                      id={`archive-category-${category.id}`}
                      checked={!isUnavailable && selectedArchiveCategories.includes(category.id)}
                      onCheckedChange={(checked) => updateArchiveCategory(category.id, checked === true)}
                      disabled={isExporting || isUnavailable}
                      className="h-4 w-4"
                    />
                    <span>{category.label}</span>
                  </label>
                );
                return isUnavailable ? (
                  <SimpleTooltip key={category.id} label="Operation not performed for this mesh" side="top">
                    {row}
                  </SimpleTooltip>
                ) : row;
              })}
            </div>

            <div className="space-y-1">
              <label htmlFor="export-archive-filename" className="text-[10px] font-medium text-zinc-400">
                Archive name
              </label>
              <div className="flex h-8 items-center rounded-md border border-white/[0.1] bg-[hsl(var(--surface-0))] px-2.5 focus-within:ring-2 focus-within:ring-primary">
                <input
                  id="export-archive-filename"
                  type="text"
                  value={archiveFilename}
                  onChange={(e) => setArchiveFilename(e.target.value)}
                  disabled={isExporting || !archiveWorkspaceId}
                  placeholder="workspace_archive"
                  className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-100 outline-none placeholder:text-zinc-600 disabled:opacity-50"
                />
                <span className="ml-1.5 shrink-0 select-none text-[10px] font-mono text-zinc-500">.tar.gz</span>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-white/[0.08] pt-2">
              <span className="text-[10px] text-zinc-500 tabular-nums">
                {effectiveArchiveCategories.length} / {ARCHIVE_CATEGORIES.length - disabledArchiveCategories.size} categories selected
              </span>
              <span className="text-[10px] font-mono text-zinc-500">.tar.gz</span>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full h-11 rounded-full border-white/[0.14] text-zinc-100"
              onClick={() => void handleWorkspaceArchive()}
              disabled={!archiveWorkspaceId || effectiveArchiveCategories.length === 0 || isExporting}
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
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
