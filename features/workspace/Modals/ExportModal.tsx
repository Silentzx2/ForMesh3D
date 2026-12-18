'use client';

import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Boxes } from 'lucide-react';
import { useWorkspaceTool, useWorkspaceAssets } from '../store/WorkspaceContext';
import { useViewerStore } from '@/stores/useViewerStore';
import { useRigStore } from '@/stores/useRigStore';
import { type RigNamingPreset } from '../rig/skinWeights';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { StudioSelect } from '@/components/ui/studio-select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { HugeiconsIcon } from '@hugeicons/react';
import { Archive, DownloadIcon, LayersIcon, LoaderCircle } from '@hugeicons/core-free-icons';
import { toast } from "@/components/motion/animated-toast-stack";
import { getApiClient, type EngineProfileId, type WorkspaceOutputCategory } from '@/services/apiClient';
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
  { id: 'bake', label: 'Bake' },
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
  { id: 'bake', label: 'Baked Maps' },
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
  const [exportTab, setExportTab] = useState<'individual' | 'engine' | 'archive'>('individual');
  const [exportFormat, setExportFormat] = useState<'glb' | 'obj' | 'stl' | 'ply' | 'fbx'>('glb');
  const [rigNamingPreset, setRigNamingPreset] = useState<RigNamingPreset>('custom');
  const [engineProfile, setEngineProfile] = useState<EngineProfileId>('unreal_5');
  const [engineContainer, setEngineContainer] = useState<'auto' | 'fbx' | 'glb'>('auto');
  const [engineAssetName, setEngineAssetName] = useState('MeshAsset');
  const [enginePivotMode, setEnginePivotMode] = useState<'keep' | 'bottom_center'>('keep');
  const [engineHeightInput, setEngineHeightInput] = useState('');
  const [engineTexCap, setEngineTexCap] = useState('2048');
  const [enginePackOrm, setEnginePackOrm] = useState(true);
  const [engineIncludeLods, setEngineIncludeLods] = useState(true);
  const [engineIncludeCollision, setEngineIncludeCollision] = useState(true);
  const [engineIncludeBaked, setEngineIncludeBaked] = useState(true);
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

  const engineProfilesQuery = useQuery({
    queryKey: ['engine-export-profiles'],
    queryFn: ({ signal }) => getApiClient().getEngineExportProfiles(signal),
    enabled: Boolean(isExportModalOpen),
    staleTime: 60_000,
    retry: 1,
  });

  const engineInventoryQuery = useQuery({
    queryKey: ['engine-export-inventory', archiveWorkspaceId, sourceAssetId],
    queryFn: ({ signal }) =>
      getApiClient().getWorkspaceExportInventory(archiveWorkspaceId!, sourceAssetId!, signal),
    enabled: Boolean(isExportModalOpen && archiveWorkspaceId && sourceAssetId),
    staleTime: 10_000,
    retry: 1,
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
      bake: 7,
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
      const cleaned = sanitizeExportBaseName(selectedCandidate.name);
      setExportFilename(cleaned);
      setEngineAssetName(cleaned.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 64) || 'MeshAsset');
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
      toast.success(
        action === 'single-glb'
          ? 'Mesh exported'
          : action === 'engine-package'
            ? 'Game engine bundle downloaded'
            : 'Workspace archive downloaded',
      );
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

  const handleEnginePackageExport = () => runExport('engine-package', async () => {
    if (!archiveWorkspaceId || !sourceAssetId) {
      throw new Error('Save or select a persisted workspace mesh first.');
    }
    const trimmedH = engineHeightInput.trim();
    let parsedHeight: number | null = null;
    if (trimmedH) {
      const val = Number(trimmedH);
      if (!Number.isFinite(val) || val < 0.05 || val > 200) {
        throw new Error('Target height must be between 0.05 and 200 meters.');
      }
      parsedHeight = val;
    }
    const cleanAsset = engineAssetName.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'MeshAsset';
    const inv = engineInventoryQuery.data;
    const blob = await getApiClient().exportEnginePackage(archiveWorkspaceId, {
      source_asset_id: sourceAssetId,
      engine_profile: engineProfile,
      container_format: engineContainer,
      include_lods: Boolean(engineIncludeLods && (inv?.lod_count ?? 0) > 0),
      include_collision: Boolean(engineIncludeCollision && inv?.has_collision),
      include_baked_maps: Boolean(engineIncludeBaked && inv?.has_baked),
      pivot_mode: enginePivotMode,
      target_height_m: parsedHeight,
      texture_resolution: engineTexCap,
      pack_orm: enginePackOrm,
      normal_convention: 'auto',
      asset_name: cleanAsset,
    });
    if (!blob || !blob.size) {
      throw new Error('The server returned an empty engine export zip.');
    }
    downloadBlob(blob, `${cleanAsset}_${engineProfile}.zip`);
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
  const isEngineExporting = exportState.status === 'exporting' && exportState.action === 'engine-package';
  const isArchiveExporting = exportState.status === 'exporting' && exportState.action === 'workspace-archive';
  const activeProfileMeta = useMemo(
    () => engineProfilesQuery.data?.profiles?.find((p) => p.id === engineProfile) ?? null,
    [engineProfilesQuery.data, engineProfile],
  );
  const engineInv = engineInventoryQuery.data;
  const fbxSupported = engineProfilesQuery.data?.fbx_supported ?? true;

  return (
    <Dialog
      open={isExportModalOpen}
      onOpenChange={setIsExportModalOpen}
    >
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg max-h-[88vh] p-0 gap-0 flex flex-col overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-1))] shadow-[0_24px_64px_var(--overlay-black-75)] text-xs">
        <DialogHeader className="border-b border-border px-4 py-3 pr-10 text-left">
          <DialogTitle className="text-sm font-semibold text-white">Export</DialogTitle>
          <DialogDescription className="text-[11px] text-[hsl(var(--muted-foreground))] truncate max-w-[420px]">
            Choose a single mesh download or a workspace archive. These actions are independent.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          <div role="tablist" aria-label="Export mode" className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[hsl(var(--surface-0))] border border-border">
            <button
              type="button"
              role="tab"
              aria-selected={exportTab === 'individual'}
              disabled={isExporting}
              onClick={() => setExportTab('individual')}
              className={`h-8 rounded-lg px-2 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                exportTab === 'individual'
                  ? 'bg-primary text-black shadow-sm'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-1))]'
              }`}
            >
              <HugeiconsIcon icon={DownloadIcon} size={13} className="shrink-0" />
              <span className="truncate">Individual</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={exportTab === 'engine'}
              disabled={isExporting}
              onClick={() => setExportTab('engine')}
              className={`h-8 rounded-lg px-2 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                exportTab === 'engine'
                  ? 'bg-primary text-black shadow-sm'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-1))]'
              }`}
            >
              <Boxes className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate sm:hidden">Engine</span>
              <span className="truncate hidden sm:inline">Game Engine</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={exportTab === 'archive'}
              disabled={isExporting}
              onClick={() => setExportTab('archive')}
              className={`h-8 rounded-lg px-2 text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                exportTab === 'archive'
                  ? 'bg-primary text-black shadow-sm'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-1))]'
              }`}
            >
              <HugeiconsIcon icon={Archive} size={13} className="shrink-0" />
              <span className="truncate">Archive</span>
            </button>
          </div>

          {exportTab === 'individual' ? (
          <section
            aria-labelledby="export-single-mesh-title"
            className="rounded-xl border border-border bg-[hsl(var(--surface-2))] p-3.5 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 rounded-lg bg-primary/10 p-2 text-primary">
                <HugeiconsIcon icon={DownloadIcon} size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="export-single-mesh-title" className="text-xs font-bold text-white">
                  Individual Mesh
                </h3>
                <p className="mt-1 text-[10px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                  Export the original saved mesh or convert on demand to GLB, OBJ, STL, or PLY. Animation clips use their dedicated export controls.
                </p>
              </div>
            </div>

            {canExportSingleMesh && selectedCandidate && (
              <div className="space-y-2.5">
                {/* Preview + Rename */}
                <div className="flex items-center gap-3 rounded-lg border border-border bg-[hsl(var(--surface-1))] p-2.5">
                  <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-md bg-[hsl(var(--surface-3))] flex items-center justify-center text-[hsl(var(--muted-foreground))]">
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
                      <label htmlFor="export-glb-filename" className="text-[10px] font-medium text-[hsl(var(--muted-foreground))]">
                        File name
                      </label>
                      <span className="truncate text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                        {selectedCandidate.categoryLabel} · {selectedCandidate.format}
                        {selectedCandidate.sizeBytes > 0 ? ` · ${formatExportFileSize(selectedCandidate.sizeBytes)}` : ''}
                      </span>
                    </div>
                    <div className="flex h-8 items-center rounded-md border border-border bg-[hsl(var(--surface-0))] px-2.5 focus-within:ring-2 focus-within:ring-primary">
                      <input
                        id="export-glb-filename"
                        type="text"
                        value={exportFilename}
                        onChange={(e) => setExportFilename(e.target.value)}
                        disabled={isExporting}
                        placeholder="mesh"
                        className="min-w-0 flex-1 bg-transparent text-[11px] text-[hsl(var(--foreground))] outline-none placeholder:text-[hsl(var(--muted-foreground))] disabled:opacity-50"
                      />
                      <span className="ml-1.5 shrink-0 select-none text-[10px] font-mono text-[hsl(var(--muted-foreground))]">.{exportFormat}</span>
                    </div>
                  </div>
                </div>

                {/* Format selector (backend converts glb/obj/stl/ply on demand) */}
                <div className="space-y-1">
                  <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))]">Format</span>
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
                              : 'bg-[hsl(var(--surface-1))] text-[hsl(var(--muted-foreground))] hover:text-white border border-border'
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
                  <div className="space-y-1.5 rounded-lg border border-border bg-[hsl(var(--surface-1))] p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))]">Rigged skeleton naming</span>
                      <span className="text-[10px] text-[hsl(var(--status-success))]">Skin included</span>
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
                              : 'bg-[hsl(var(--surface-0))] text-[hsl(var(--muted-foreground))] hover:text-white border border-border'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    {rigNeedsBind && (
                      <p className="text-[10px] text-[hsl(var(--status-warning))]">
                        Bones changed since last bind. Re-bind in Rig Mode to update skin weights.
                      </p>
                    )}
                  </div>
                )}

                {/* Mesh selector when generated + operation outputs exist */}
                {exportCandidates.length > 1 && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between px-0.5">
                      <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))]">Select mesh</span>
                      <span className="text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">{exportCandidates.length} available</span>
                    </div>
                    <div
                      role="radiogroup"
                      aria-label="Mesh to export"
                      className="max-h-40 overflow-y-auto rounded-lg border border-border bg-[hsl(var(--surface-1))] divide-y divide-white/[0.06]"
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
                              isSelected ? 'bg-primary/10' : 'hover:bg-[hsl(var(--surface-1))]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                                isSelected ? 'border-primary' : 'border-[hsl(var(--border))]'
                              }`}
                            >
                              {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                            </span>
                            <div className="relative h-7 w-7 shrink-0 overflow-hidden rounded bg-[hsl(var(--surface-3))] flex items-center justify-center text-[hsl(var(--muted-foreground))]">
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
                            <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[hsl(var(--foreground))]">
                              {candidate.name}
                            </span>
                            <span className="shrink-0 text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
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
                  <p className="text-[10px] text-[hsl(var(--muted-foreground))]" role="status">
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
              <p className="text-[10px] text-[hsl(var(--muted-foreground))]" role="status">
                Select a mesh and wait until it is loaded in the viewport to enable this action.
              </p>
            )}
            {rigGlbStale && (
              <p className="text-[10px] text-[hsl(var(--status-warning))]" role="status">
                Re-bind in Rig Mode to export the current bone positions.
              </p>
            )}
            {exportState.status === 'success' && exportState.action === 'single-glb' && (
              <p className="text-[10px] text-[hsl(var(--status-success))]" role="status" aria-live="polite">
                GLB download started successfully.
              </p>
            )}
            {exportState.status === 'failed' && exportState.action === 'single-glb' && (
              <p className="text-[10px] text-[hsl(var(--status-danger))]" role="alert">
                {exportState.message}
              </p>
            )}
          </section>
          ) : exportTab === 'engine' ? (
          <section
            aria-labelledby="export-engine-title"
            className="rounded-xl border border-border bg-[hsl(var(--surface-2))] p-3.5 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 rounded-lg bg-primary/10 p-2 text-primary">
                <Boxes className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="export-engine-title" className="text-xs font-bold text-white">
                  Game Engine Pack (.zip)
                </h3>
                <p className="mt-1 text-[10px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                  Bundles visuals, baked PBR maps, LOD chain, and collision hulls using your target engine&apos;s exact coordinate and naming rules.
                </p>
              </div>
            </div>

            {/* 2x2 Engine Profile Selector */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))]">Target engine</span>
              <div className="grid grid-cols-2 gap-1.5">
                {(engineProfilesQuery.data?.profiles ?? [
                  { id: 'unreal_5' as EngineProfileId, label: 'Unreal Engine 5', short_desc: 'FBX + DX Normal' },
                  { id: 'unity' as EngineProfileId, label: 'Unity', short_desc: 'GLB / FBX' },
                  { id: 'godot_4' as EngineProfileId, label: 'Godot 4', short_desc: 'GLB Native' },
                  { id: 'generic_gltf' as EngineProfileId, label: 'Generic glTF', short_desc: 'Standard PBR' },
                ]).map((prof) => {
                  const active = engineProfile === prof.id;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      disabled={isExporting}
                      onClick={() => {
                        setEngineProfile(prof.id);
                        setEngineContainer('auto');
                      }}
                      className={`rounded-lg border p-2 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-primary bg-primary/15 text-white'
                          : 'border-border bg-[hsl(var(--surface-1))] text-[hsl(var(--muted-foreground))] hover:border-border'
                      }`}
                    >
                      <div className="text-[11px] font-semibold truncate">{prof.label}</div>
                      <div className="text-[10px] text-[hsl(var(--muted-foreground))] truncate mt-0.5">{prof.short_desc}</div>
                    </button>
                  );
                })}
              </div>
              {activeProfileMeta && (
                <div className="rounded-md border border-border bg-[hsl(var(--surface-0))] px-2.5 py-1.5 text-[10px] font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
                  {activeProfileMeta.axes_summary} · {activeProfileMeta.normal_summary} · {activeProfileMeta.collision_summary}
                </div>
              )}
            </div>

            {/* Package Inclusions */}
            <div className="rounded-lg border border-border bg-[hsl(var(--surface-1))] p-2.5 space-y-2">
              <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] block">Include in package</span>
              <label className={`flex items-center justify-between gap-2 text-[11px] ${engineInv?.has_baked ? 'text-[hsl(var(--foreground))] cursor-pointer' : 'text-[hsl(var(--muted-foreground))] opacity-60 cursor-not-allowed'}`}>
                <span className="flex items-center gap-2 min-w-0">
                  <Checkbox
                    checked={Boolean(engineIncludeBaked && engineInv?.has_baked)}
                    disabled={isExporting || !engineInv?.has_baked}
                    onCheckedChange={(c) => setEngineIncludeBaked(c === true)}
                  />
                  <span className="truncate">Baked PBR Maps & Low-Poly</span>
                </span>
                <span className="text-[10px] font-mono shrink-0">
                  {engineInv?.has_baked ? engineInv.baked_filename || 'Ready' : 'No bake saved'}
                </span>
              </label>
              <label className={`flex items-center justify-between gap-2 text-[11px] ${(engineInv?.lod_count ?? 0) > 0 ? 'text-[hsl(var(--foreground))] cursor-pointer' : 'text-[hsl(var(--muted-foreground))] opacity-60 cursor-not-allowed'}`}>
                <span className="flex items-center gap-2 min-w-0">
                  <Checkbox
                    checked={Boolean(engineIncludeLods && (engineInv?.lod_count ?? 0) > 0)}
                    disabled={isExporting || (engineInv?.lod_count ?? 0) === 0}
                    onCheckedChange={(c) => setEngineIncludeLods(c === true)}
                  />
                  <span className="truncate">LOD Chain</span>
                </span>
                <span className="text-[10px] font-mono shrink-0">
                  {(engineInv?.lod_count ?? 0) > 0 ? `${engineInv?.lod_labels.join(', ')}` : 'No LODs saved'}
                </span>
              </label>
              <label className={`flex items-center justify-between gap-2 text-[11px] ${engineInv?.has_collision ? 'text-[hsl(var(--foreground))] cursor-pointer' : 'text-[hsl(var(--muted-foreground))] opacity-60 cursor-not-allowed'}`}>
                <span className="flex items-center gap-2 min-w-0">
                  <Checkbox
                    checked={Boolean(engineIncludeCollision && engineInv?.has_collision)}
                    disabled={isExporting || !engineInv?.has_collision}
                    onCheckedChange={(c) => setEngineIncludeCollision(c === true)}
                  />
                  <span className="truncate">Collision Geometry</span>
                </span>
                <span className="text-[10px] font-mono shrink-0">
                  {engineInv?.has_collision ? `${engineInv.collision_part_count} hulls` : 'No collision saved'}
                </span>
              </label>
            </div>

            {/* Prep & Optimization (Radix StudioSelects — ZERO raw HTML <select>) */}
            <div className="space-y-2.5 rounded-lg border border-border bg-[hsl(var(--surface-1))] p-2.5">
              <div className="space-y-1">
                <label htmlFor="engine-export-asset-name" className="text-[10px] font-medium text-[hsl(var(--muted-foreground))]">
                  Asset name
                </label>
                <input
                  id="engine-export-asset-name"
                  type="text"
                  value={engineAssetName}
                  disabled={isExporting}
                  onChange={(e) => setEngineAssetName(e.target.value)}
                  placeholder="MeshAsset"
                  className="w-full h-8 rounded-lg border border-border bg-[hsl(var(--surface-0))] px-2.5 text-xs text-[hsl(var(--foreground))] outline-none focus:ring-2 focus:ring-primary disabled:opacity-50"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] block">Pivot alignment</span>
                  <StudioSelect
                    ariaLabel="Pivot alignment"
                    value={enginePivotMode}
                    disabled={isExporting}
                    onValueChange={(v) => setEnginePivotMode(v as 'keep' | 'bottom_center')}
                    options={[
                      { value: 'keep', label: 'Keep Original' },
                      { value: 'bottom_center', label: 'Bottom-Center' },
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] block">Texture cap</span>
                  <StudioSelect
                    ariaLabel="Texture resolution cap"
                    value={engineTexCap}
                    disabled={isExporting}
                    onValueChange={setEngineTexCap}
                    options={[
                      { value: 'original', label: 'Original' },
                      { value: '512', label: '512 px' },
                      { value: '1024', label: '1024 px' },
                      { value: '2048', label: '2048 px' },
                      { value: '4096', label: '4096 px' },
                    ]}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] block">Container format</span>
                  <StudioSelect
                    ariaLabel="Engine package container format"
                    value={engineContainer}
                    disabled={isExporting}
                    onValueChange={(v) => setEngineContainer(v as 'auto' | 'fbx' | 'glb')}
                    options={[
                      { value: 'auto', label: `Auto (${(activeProfileMeta?.default_container || 'glb').toUpperCase()})` },
                      ...(activeProfileMeta?.supported_containers.includes('fbx')
                        ? [{ value: 'fbx', label: 'FBX Binary', disabled: !fbxSupported }]
                        : []),
                      { value: 'glb', label: 'GLB (glTF 2.0)' },
                    ]}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="engine-export-height-m" className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] block">
                    Target height (m)
                  </label>
                  <input
                    id="engine-export-height-m"
                    type="text"
                    inputMode="decimal"
                    value={engineHeightInput}
                    disabled={isExporting}
                    onChange={(e) => setEngineHeightInput(e.target.value)}
                    placeholder="Keep original"
                    className="w-full h-8 rounded-lg border border-border bg-[hsl(var(--surface-0))] px-2.5 text-xs font-mono text-right tabular-nums text-[hsl(var(--foreground))] outline-none focus:ring-2 focus:ring-primary disabled:opacity-50"
                  />
                </div>
              </div>

              <label className="pt-1 flex items-center gap-2 text-[11px] text-[hsl(var(--muted-foreground))] cursor-pointer">
                <Checkbox
                  checked={enginePackOrm}
                  disabled={isExporting}
                  onCheckedChange={(c) => setEnginePackOrm(c === true)}
                />
                <span>Pack ORM texture (R:AO G:Roughness B:Metallic)</span>
              </label>
            </div>

            <Button
              type="button"
              size="sm"
              className="w-full h-11 rounded-full"
              disabled={!archiveWorkspaceId || !sourceAssetId || isExporting}
              aria-busy={isEngineExporting}
              onClick={() => void handleEnginePackageExport()}
            >
              {isEngineExporting ? (
                <>
                  <HugeiconsIcon icon={LoaderCircle} size={15} className="mr-1.5 animate-spin" />
                  Packaging {activeProfileMeta?.label || engineProfile}…
                </>
              ) : (
                <>
                  <Boxes className="w-4 h-4 mr-1.5" />
                  Export {activeProfileMeta?.label || 'Engine'} Pack (.zip)
                </>
              )}
            </Button>

            {(!archiveWorkspaceId || !sourceAssetId) && (
              <p className="text-[10px] text-[hsl(var(--muted-foreground))]" role="status">
                Save or select a workspace mesh to enable Game Engine packaging.
              </p>
            )}
            {exportState.status === 'success' && exportState.action === 'engine-package' && (
              <p className="text-[10px] text-[hsl(var(--status-success))]" role="status" aria-live="polite">
                Engine package bundle downloaded successfully.
              </p>
            )}
            {exportState.status === 'failed' && exportState.action === 'engine-package' && (
              <p className="text-[10px] text-[hsl(var(--status-danger))]" role="alert">
                {exportState.message}
              </p>
            )}
          </section>
          ) : (
          <section
            aria-labelledby="export-workspace-title"
            className="rounded-xl border border-border bg-[hsl(var(--surface-2))] p-3.5 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 rounded-lg bg-primary/10 p-2 text-primary">
                <HugeiconsIcon icon={Archive} size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="export-workspace-title" className="text-xs font-bold text-white">
                  Workspace Archive (.tar.gz)
                </h3>
                <p className="mt-1 text-[10px] leading-relaxed text-[hsl(var(--muted-foreground))]">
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
                        ? 'text-[hsl(var(--muted-foreground))] opacity-45 cursor-not-allowed'
                        : 'text-[hsl(var(--muted-foreground))] cursor-pointer'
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
              <label htmlFor="export-archive-filename" className="text-[10px] font-medium text-[hsl(var(--muted-foreground))]">
                Archive name
              </label>
              <div className="flex h-8 items-center rounded-md border border-border bg-[hsl(var(--surface-0))] px-2.5 focus-within:ring-2 focus-within:ring-primary">
                <input
                  id="export-archive-filename"
                  type="text"
                  value={archiveFilename}
                  onChange={(e) => setArchiveFilename(e.target.value)}
                  disabled={isExporting || !archiveWorkspaceId}
                  placeholder="workspace_archive"
                  className="min-w-0 flex-1 bg-transparent text-[11px] text-[hsl(var(--foreground))] outline-none placeholder:text-[hsl(var(--muted-foreground))] disabled:opacity-50"
                />
                <span className="ml-1.5 shrink-0 select-none text-[10px] font-mono text-[hsl(var(--muted-foreground))]">.tar.gz</span>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-border pt-2">
              <span className="text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                {effectiveArchiveCategories.length} / {ARCHIVE_CATEGORIES.length - disabledArchiveCategories.size} categories selected
              </span>
              <span className="text-[10px] font-mono text-[hsl(var(--muted-foreground))]">.tar.gz</span>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full h-11 rounded-full border-border text-[hsl(var(--foreground))]"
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
              <p className="text-[10px] text-[hsl(var(--muted-foreground))]" role="status">
                This asset is not attached to a workspace yet. Save or select a workspace asset to enable archive export.
              </p>
            )}
            {exportState.status === 'success' && exportState.action === 'workspace-archive' && (
              <p className="text-[10px] text-[hsl(var(--status-success))]" role="status" aria-live="polite">
                Workspace archive download started successfully.
              </p>
            )}
            {exportState.status === 'failed' && exportState.action === 'workspace-archive' && (
              <p className="text-[10px] text-[hsl(var(--status-danger))]" role="alert">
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
