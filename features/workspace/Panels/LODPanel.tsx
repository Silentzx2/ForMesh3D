'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  HelpCircle,
  Layers,
  Lock,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { Skeleton } from '@/components/ui/skeleton';
import { useMeshAssetUpload } from '@/hooks/useMeshAssetUpload';
import {
  getApiClient,
  type LODLevelResult,
  type LODOperationRecord,
  type LODProfileDefinition,
} from '@/services/apiClient';
import { ActiveMeshBar } from '../components/ActiveMeshBar';
import { isValidMeshAsset } from '../components';
import { JobProgressBar } from '../components/JobProgressBar';
import {
  useWorkspaceAssets,
  useWorkspaceExecution,
  useWorkspaceGenerationActions,
} from '../store/WorkspaceContext';
import { type ModelAsset, normalizeModelAsset } from '../types';
import { LODAdvancedFlyout } from './LODAdvancedFlyout';

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function toDisplayPct(val: number, unit?: string): number {
  const scaled = unit?.includes('fraction') ? val * 100 : val;
  return Math.round(scaled * 10) / 10;
}

function toBackendValue(pct: number, unit?: string): number {
  if (!unit?.includes('fraction')) return pct;
  return Math.round((pct / 100) * 10000) / 10000;
}

function formatTris(tris?: number | null): string {
  if (typeof tris !== 'number' || !Number.isFinite(tris) || tris <= 0) return '—';
  return tris.toLocaleString();
}

function normalizeFormat(fmt?: string): ModelAsset['format'] {
  const upper = (fmt || 'GLB').toUpperCase();
  if (upper === 'GLTF' || upper === 'OBJ' || upper === 'PLY' || upper === 'STL' || upper === 'FBX') {
    return upper;
  }
  return 'GLB';
}

export const LODPanel: React.FC = () => {
  const queryClient = useQueryClient();
  const { currentAsset, setCurrentAsset, workspaceId } = useWorkspaceAssets();
  const { activeTask, cancelExecution } = useWorkspaceExecution();
  const { runLODGeneration } = useWorkspaceGenerationActions();
  const meshUpload = useMeshAssetUpload();

  const hasValidMesh = isValidMeshAsset(currentAsset);
  const isDerivedLodViewing =
    currentAsset?.operation_type === 'lod' &&
    Boolean(currentAsset.source_asset_id || currentAsset.sourceAssetId);
  const activeWorkspaceId = currentAsset?.workspace_id || workspaceId || '';
  const directAssetId =
    currentAsset?.asset_id ||
    (currentAsset?.id && !currentAsset.id.startsWith('local_') ? currentAsset.id : '');
  const resolvedSourceAssetId = isDerivedLodViewing
    ? currentAsset?.source_asset_id || currentAsset?.sourceAssetId || directAssetId
    : directAssetId;
  const isMeshUploading = meshUpload.state.status === 'uploading';
  const isPersistedSource = Boolean(
    hasValidMesh && activeWorkspaceId && resolvedSourceAssetId && !isMeshUploading
  );
  const sourceKey = `${activeWorkspaceId}:${resolvedSourceAssetId}`;

  const [selectedProfile, setSelectedProfile] = useState<string>('');
  const [lodCount, setLodCount] = useState<1 | 2 | 3>(3);
  const [levelRatios, setLevelRatios] = useState<number[]>([]);
  const [maxError, setMaxError] = useState<number>(2.5);
  const [preserveBoundary, setPreserveBoundary] = useState<boolean>(true);
  const [protectSharpFeatures, setProtectSharpFeatures] = useState<boolean>(true);
  const [preserveUvSeams, setPreserveUvSeams] = useState<boolean>(true);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState<boolean>(false);
  const [resetRevision, setResetRevision] = useState<number>(0);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState<boolean>(false);

  const submitLockRef = useRef<boolean>(false);
  const initializedKeyRef = useRef<string>('');

  const profilesQuery = useQuery({
    queryKey: ['lod-profiles'],
    queryFn: ({ signal }) => getApiClient().getLODProfiles(signal),
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const capabilityQuery = useQuery({
    queryKey: ['lod-capability', activeWorkspaceId, resolvedSourceAssetId],
    queryFn: ({ signal }) =>
      getApiClient().checkLODCapability(activeWorkspaceId, resolvedSourceAssetId, signal),
    enabled: isPersistedSource,
    staleTime: 30 * 1000,
    retry: 1,
  });

  const lodAssetsQuery = useQuery({
    queryKey: ['lod-operations', activeWorkspaceId, resolvedSourceAssetId],
    queryFn: ({ signal }) =>
      getApiClient().getWorkspaceAssetLODs(activeWorkspaceId, resolvedSourceAssetId, signal),
    enabled: isPersistedSource,
    staleTime: 10 * 1000,
  });

  const profiles = profilesQuery.data?.profiles ?? [];
  const profileBounds = profilesQuery.data?.bounds ?? null;
  const ratioUnit = profileBounds?.ratio.unit;
  const errUnit = profileBounds?.max_error.unit;

  const displayBounds = useMemo(() => {
    if (!profileBounds) return null;
    return {
      ratio: {
        min: toDisplayPct(profileBounds.ratio.min, ratioUnit),
        max: toDisplayPct(profileBounds.ratio.max, ratioUnit),
      },
      max_error: {
        min: toDisplayPct(profileBounds.max_error.min, errUnit),
        max: toDisplayPct(profileBounds.max_error.max, errUnit),
      },
    };
  }, [profileBounds, ratioUnit, errUnit]);

  const findProfile = useCallback(
    (id: string): LODProfileDefinition | undefined => profiles.find((p) => p.id === id),
    [profiles]
  );

  const applyProfileDefaults = useCallback(
    (profile: LODProfileDefinition, countOverride?: 1 | 2 | 3) => {
      setSelectedProfile(profile.id);
      if (countOverride) setLodCount(countOverride);
      setLevelRatios(profile.ratios.map((r) => toDisplayPct(r, ratioUnit)));
      setMaxError(toDisplayPct(profile.max_error, errUnit));
      setPreserveBoundary(profile.preserve_boundary);
      setProtectSharpFeatures(profile.protect_sharp_features);
      setPreserveUvSeams(profile.preserve_uv_seams);
      setResetRevision((r) => r + 1);
      setSubmitError(null);
    },
    [ratioUnit, errUnit]
  );

  // Sync defaults once backend profiles arrive or when persisted source changes
  useEffect(() => {
    const data = profilesQuery.data;
    if (!data || data.profiles.length === 0) return;
    const syncKey = `${sourceKey}|loaded`;
    if (initializedKeyRef.current === syncKey) return;
    initializedKeyRef.current = syncKey;

    const defaultProfile =
      findProfile(data.default_profile) ?? data.profiles[0];
    const defaultCount = ([1, 2, 3].includes(data.default_lod_count)
      ? data.default_lod_count
      : 3) as 1 | 2 | 3;
    applyProfileDefaults(defaultProfile, defaultCount);
  }, [profilesQuery.data, sourceKey, findProfile, applyProfileDefaults]);

  // Clear local submit/cancel transient states when task reaches terminal or disappears
  const isLodTask = activeTask?.type === 'lod';
  const isLodRunning =
    isLodTask && (activeTask.status === 'queued' || activeTask.status === 'running');
  const isOtherToolRunning = Boolean(
    activeTask &&
      !isLodTask &&
      (activeTask.status === 'queued' || activeTask.status === 'running')
  );
  const isTaskForDifferentSource = Boolean(
    isLodRunning &&
      activeTask?.sourceAssetId &&
      resolvedSourceAssetId &&
      activeTask.sourceAssetId !== resolvedSourceAssetId
  );

  useEffect(() => {
    if (!isLodRunning) {
      setIsCancelling(false);
    }
  }, [isLodRunning]);

  // Refresh source LOD list when an LOD job finishes
  const prevTaskStatusRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!isLodTask) {
      prevTaskStatusRef.current = undefined;
      return;
    }
    const prev = prevTaskStatusRef.current;
    prevTaskStatusRef.current = activeTask?.status;
    if (
      prev &&
      prev !== activeTask?.status &&
      (activeTask?.status === 'completed' ||
        activeTask?.status === 'failed' ||
        activeTask?.status === 'cancelled')
    ) {
      queryClient.invalidateQueries({ queryKey: ['lod-operations'] });
    }
  }, [isLodTask, activeTask?.status, queryClient]);

  // Field-level validation (never allow NaN / infinity / out-of-range / non-decreasing ratios)
  const { ratioErrors, maxErrorValidation, hasValidationErrors } = useMemo(() => {
    const errs: Record<number, string> = {};
    const ratioMin = displayBounds?.ratio.min ?? 2;
    const ratioMax = displayBounds?.ratio.max ?? 95;
    const errMin = displayBounds?.max_error.min ?? 0.1;
    const errMax = displayBounds?.max_error.max ?? 25;

    for (let i = 0; i < lodCount; i += 1) {
      const val = levelRatios[i];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        errs[i] = `Enter a target between ${ratioMin}% and ${ratioMax}%.`;
      } else if (val < ratioMin || val > ratioMax) {
        errs[i] = `Must be between ${ratioMin}% and ${ratioMax}%.`;
      } else if (i > 0 && Number.isFinite(levelRatios[i - 1]) && val >= levelRatios[i - 1]) {
        errs[i] = `LOD${i + 1} (${val}%) must be strictly lower than LOD${i} (${levelRatios[i - 1]}%).`;
      }
    }

    let errMsg: string | null = null;
    if (typeof maxError !== 'number' || !Number.isFinite(maxError)) {
      errMsg = `Enter an error limit between ${errMin}% and ${errMax}%.`;
    } else if (maxError < errMin || maxError > errMax) {
      errMsg = `Must be between ${errMin}% and ${errMax}%.`;
    }

    return {
      ratioErrors: errs,
      maxErrorValidation: errMsg,
      hasValidationErrors: Object.keys(errs).length > 0 || Boolean(errMsg),
    };
  }, [lodCount, levelRatios, maxError, displayBounds]);

  const activeProfileObj = findProfile(selectedProfile) ?? null;

  const markCustomIfSupported = () => {
    const custom = findProfile('custom');
    if (custom && selectedProfile !== 'custom') {
      setSelectedProfile('custom');
    }
  };

  const handleProfileChange = (nextId: string) => {
    const prof = findProfile(nextId);
    if (!prof) return;
    if (prof.id === 'custom') {
      setSelectedProfile('custom');
      setSubmitError(null);
      return;
    }
    applyProfileDefaults(prof);
  };

  const handleResetToPreset = () => {
    const fallbackId =
      selectedProfile === 'custom'
        ? profilesQuery.data?.default_profile || profiles[0]?.id
        : selectedProfile;
    const target = (fallbackId && findProfile(fallbackId)) || profiles[0];
    if (target) applyProfileDefaults(target);
  };

  const handleGenerate = async () => {
    if (submitLockRef.current) return;
    if (
      !isPersistedSource ||
      !capabilityQuery.data?.supported ||
      !profiles.length ||
      hasValidationErrors ||
      isLodRunning ||
      isOtherToolRunning
    ) {
      return;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      await runLODGeneration({
        workspaceId: activeWorkspaceId,
        sourceAssetId: resolvedSourceAssetId,
        lodPreset: selectedProfile || profiles[0].id,
        lodCount,
        levelRatios: levelRatios.slice(0, lodCount).map((r) => toBackendValue(r, ratioUnit)),
        maxError: toBackendValue(maxError, errUnit),
        preserveBoundary,
        protectSharpFeatures,
        preserveUvSeams,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start LOD generation';
      setSubmitError(msg);
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!isLodRunning || isCancelling) return;
    setIsCancelling(true);
    try {
      await cancelExecution();
    } catch {
      setIsCancelling(false);
    }
  };

  const latestOperation: LODOperationRecord | null = useMemo(() => {
    const ops = lodAssetsQuery.data?.operations ?? [];
    if (!ops.length) return null;
    if (isLodTask && activeTask?.operationId) {
      const exact = ops.find((op) => op.operation_id === activeTask.operationId);
      if (exact && exact.levels.length > 0) return exact;
    }
    const completed = ops.find(
      (op) => op.execution_status === 'completed' && op.levels.length > 0
    );
    return completed ?? ops[0];
  }, [lodAssetsQuery.data?.operations, isLodTask, activeTask?.operationId]);

  const handleInspectSource = () => {
    if (!isPersistedSource || !capabilityQuery.data) return;
    const src = capabilityQuery.data.source;
    setCurrentAsset(
      normalizeModelAsset({
        id: resolvedSourceAssetId,
        asset_id: resolvedSourceAssetId,
        workspace_id: activeWorkspaceId,
        is_base_mesh: true,
        name: src.filename.replace(/\.[^/.]+$/, ''),
        category: 'mesh',
        meshType: 'custom',
        faces: src.triangle_count ?? 0,
        triangles: src.triangle_count ?? 0,
        vertices: src.vertex_count ?? 0,
        format: normalizeFormat(src.format),
        fileSize: formatBytes(src.byte_size),
        source: {
          filename: src.filename,
          subfolder: 'mesh',
          type: 'output',
          viewUrl: `/api/v1/system/jobs/${resolvedSourceAssetId}/download${src.format?.toLowerCase() === 'gltf' ? '?artifact_format=glb' : ''}`,
          fileId: resolvedSourceAssetId,
        },
        tags: ['LOD0', 'Source'],
      })
    );
  };

  const handleInspectLevel = (op: LODOperationRecord, level: LODLevelResult) => {
    const viewUrl = `${level.download_url || `/api/v1/system/jobs/${level.asset_id}/download`}${
      level.format?.toLowerCase() === 'gltf' ? '?artifact_format=glb' : ''
    }`;
    setCurrentAsset(
      normalizeModelAsset({
        id: level.asset_id,
        asset_id: level.asset_id,
        workspace_id: op.workspace_id,
        operation_id: op.operation_id,
        operation_type: 'lod',
        source_asset_id: op.source_asset_id,
        sourceAssetId: op.source_asset_id,
        version: level.label.toLowerCase(),
        name: `${(op.source?.filename || 'mesh').replace(/\.[^/.]+$/, '')} · ${level.label}`,
        category: 'mesh',
        meshType: 'custom',
        faces: level.triangle_count,
        triangles: level.triangle_count,
        vertices: level.vertex_count,
        actualTriangles: level.triangle_count,
        requestedTriangles: level.target_triangles,
        format: normalizeFormat(level.format),
        fileSize: formatBytes(level.byte_size),
        materialCount: level.material_count,
        qaStatus: level.qa_status,
        qaWarnings: level.warnings,
        source: {
          filename: level.filename,
          subfolder: 'lod',
          type: 'output',
          viewUrl,
          fileId: level.asset_id,
        },
        tags: [level.label, 'LOD'],
      })
    );
  };

  const isInitialLoading =
    profilesQuery.isLoading ||
    (isPersistedSource && capabilityQuery.isLoading && !capabilityQuery.data);

  const profileUnavailable =
    !profilesQuery.isLoading && (profilesQuery.isError || profiles.length === 0);

  const capabilitySupported = capabilityQuery.data?.supported === true;
  const settingsLocked = isSubmitting || isLodRunning;

  const canGenerate =
    isPersistedSource &&
    capabilitySupported &&
    profiles.length > 0 &&
    !hasValidationErrors &&
    !isSubmitting &&
    !isLodRunning &&
    !isOtherToolRunning;

  let disabledReason: string | null = null;
  if (!hasValidMesh) {
    disabledReason = 'Select or upload a persisted 3D mesh to generate LODs.';
  } else if (isMeshUploading) {
    disabledReason = 'Wait for the mesh upload to finish saving.';
  } else if (!isPersistedSource) {
    disabledReason = 'Current mesh is not saved in a workspace yet.';
  } else if (profileUnavailable) {
    disabledReason = 'Backend LOD profiles are unavailable right now.';
  } else if (capabilityQuery.isError) {
    disabledReason = 'Failed to inspect source mesh capability.';
  } else if (capabilityQuery.data && !capabilityQuery.data.supported) {
    disabledReason = capabilityQuery.data.reason || 'This mesh is not supported for static LOD generation.';
  } else if (hasValidationErrors) {
    disabledReason = 'Fix invalid level ratios or error limits in Advanced Settings.';
  } else if (isOtherToolRunning) {
    disabledReason = 'Wait for the current workspace task to finish.';
  }

  const sourceTriCount =
    capabilityQuery.data?.source.triangle_count ??
    latestOperation?.source?.triangle_count ??
    0;

  return (
    <div className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden select-none">
      {/* Compact Header */}
      <div className="px-3.5 py-3 border-b border-border flex items-center justify-between gap-2 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-[hsl(var(--primary))]/12 border border-[hsl(var(--primary))]/25 flex items-center justify-center flex-shrink-0">
            <Layers className="w-3.5 h-3.5 text-[hsl(var(--primary))]" aria-hidden="true" />
          </div>
          <span className="text-[13px] font-semibold tracking-[-0.01em] truncate">LOD</span>
          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-[hsl(var(--surface-3))] text-[hsl(var(--muted-foreground))] border border-border">
            Meshopt
          </span>
        </div>
        <SimpleTooltip
          side="left"
          label="Generates 1–3 lower-detail static meshes (LOD1–LOD3) while keeping LOD0 immutable. Export via Mesh Viewer Export."
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="LOD generation help"
            className="h-6 w-6 rounded-full text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
          >
            <HelpCircle className="w-4 h-4" />
          </Button>
        </SimpleTooltip>
      </div>

      {/* Scrollable Body (fits desktop without scrolling in typical flows) */}
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3 space-y-2.5">
        <ActiveMeshBar
          uploadState={meshUpload.state}
          onUploadFile={meshUpload.upload}
          onCancelUpload={meshUpload.cancel}
          onResetUpload={meshUpload.reset}
          dropZoneWhenEmpty
        />

        {/* Source summary card when persisted */}
        {isPersistedSource && capabilityQuery.data && (
          <div className="rounded-xl border border-border bg-[hsl(var(--surface-2))] px-2.5 py-2 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-[hsl(var(--muted-foreground))]">
                LOD0 Source
              </span>
              <span className="text-[10px] font-mono font-medium uppercase text-[hsl(var(--muted-foreground))] tabular-nums">
                {capabilityQuery.data.source.format} · {formatBytes(capabilityQuery.data.source.byte_size)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium truncate text-[hsl(var(--foreground))]">
                {capabilityQuery.data.source.filename}
              </span>
              {typeof capabilityQuery.data.source.triangle_count === 'number' && (
                <span className="text-[11px] font-mono text-[hsl(var(--foreground))] tabular-nums flex-shrink-0">
                  {formatTris(capabilityQuery.data.source.triangle_count)} tris
                </span>
              )}
            </div>
            {isDerivedLodViewing && (
              <div className="pt-0.5 flex items-center justify-between gap-2 border-t border-border">
                <span className="text-[10px] text-[hsl(var(--primary))] font-medium">
                  Inspecting{' '}
                  {latestOperation?.levels.find(
                    (lvl) => lvl.asset_id === (currentAsset?.asset_id || currentAsset?.id)
                  )?.label ||
                    currentAsset?.version?.toUpperCase() ||
                    'LOD'}{' '}
                  (source unchanged)
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleInspectSource}
                  className="h-5 px-1.5 text-[10px] text-[hsl(var(--foreground))]"
                >
                  View LOD0
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Initial loading skeleton ONLY during real first load */}
        {isInitialLoading && (
          <div className="space-y-2" aria-label="Loading LOD capabilities">
            <Skeleton className="h-14 w-full rounded-xl motion-reduce:animate-none" />
            <Skeleton className="h-9 w-full rounded-xl motion-reduce:animate-none" />
            <Skeleton className="h-9 w-full rounded-xl motion-reduce:animate-none" />
          </div>
        )}

        {/* No source / unpersisted / runtime unavailable / unsupported alerts */}
        {!isInitialLoading && hasValidMesh && !isPersistedSource && !isMeshUploading && (
          <div role="status" className="rounded-xl border border-[hsl(var(--status-warning))]/30 bg-[hsl(var(--status-warning))]/10 px-2.5 py-2 text-[11px] text-[hsl(var(--status-warning))]">
            Save or upload this mesh into a workspace before generating persisted LOD levels.
          </div>
        )}

        {!isInitialLoading && profileUnavailable && (
          <div role="alert" className="rounded-xl border border-[hsl(var(--status-danger))]/30 bg-[hsl(var(--status-danger))]/10 px-2.5 py-2 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--status-danger))]">
              <XCircle className="w-3.5 h-3.5 text-[hsl(var(--status-danger))] flex-shrink-0" />
              <span>LOD capability unavailable</span>
            </div>
            <p className="text-[11px] text-[hsl(var(--status-danger))]/80">
              Could not load LOD profiles from the backend worker.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => profilesQuery.refetch()}
              className="h-7 text-[11px]"
            >
              Retry connection
            </Button>
          </div>
        )}

        {!isInitialLoading && isPersistedSource && capabilityQuery.data && !capabilityQuery.data.supported && (
          <div role="alert" className="rounded-xl border border-[hsl(var(--status-danger))]/30 bg-[hsl(var(--status-danger))]/10 px-2.5 py-2 space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[hsl(var(--status-danger))]">
              <AlertTriangle className="w-3.5 h-3.5 text-[hsl(var(--status-danger))] flex-shrink-0" />
              <span>Unsupported static LOD input</span>
            </div>
            <p className="text-[11px] leading-snug text-[hsl(var(--status-danger))]/90">
              {capabilityQuery.data.reason || 'This mesh cannot be processed by the static LOD pipeline.'}
            </p>
          </div>
        )}

        {/* Main Preset & Level Controls */}
        {!isInitialLoading && profiles.length > 0 && (
          <div className="space-y-2.5">
            {/* Profile Dropdown */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                  Profile
                </label>
                {activeProfileObj && (
                  <SimpleTooltip side="top" label={activeProfileObj.description}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Selected profile details"
                      className="h-5 w-5 rounded-full text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                    >
                      <HelpCircle className="w-3 h-3" />
                    </Button>
                  </SimpleTooltip>
                )}
              </div>

              <Select.Root
                value={selectedProfile}
                onValueChange={handleProfileChange}
                disabled={settingsLocked}
              >
                <Select.Trigger
                  aria-label="LOD profile"
                  className="w-full h-9 px-3 rounded-xl border border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] text-xs font-medium text-[hsl(var(--foreground))] flex items-center justify-between gap-2 hover:bg-[hsl(var(--surface-1))] hover:border-[hsl(var(--primary))]/45 focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Select.Value placeholder="Select LOD profile" />
                  <Select.Icon>
                    <ChevronDown className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Content
                    position="popper"
                    side="bottom"
                    align="start"
                    sideOffset={4}
                    className="z-50 min-w-[200px] max-h-64 overflow-y-auto rounded-xl border border-border bg-[hsl(var(--surface-3))] p-1 shadow-2xl text-[hsl(var(--foreground))]"
                  >
                    <Select.Viewport>
                      {profiles.map((prof) => (
                        <Select.Item
                          key={prof.id}
                          value={prof.id}
                          className="relative flex items-center justify-between rounded-lg px-2.5 py-2 text-xs outline-none cursor-pointer data-[highlighted]:bg-[hsl(var(--surface-4))] data-[state=checked]:text-[hsl(var(--primary))]"
                        >
                          <div className="min-w-0 pr-4">
                            <Select.ItemText>{prof.label}</Select.ItemText>
                            <p className="text-[10px] text-[hsl(var(--muted-foreground))] truncate">
                              {prof.ratios.slice(0, lodCount).map((r) => `${toDisplayPct(r, ratioUnit)}%`).join(' · ')}
                            </p>
                          </div>
                          <Select.ItemIndicator>
                            <Check className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
                          </Select.ItemIndicator>
                        </Select.Item>
                      ))}
                    </Select.Viewport>
                  </Select.Content>
                </Select.Portal>
              </Select.Root>
            </div>

            {/* Lower LOD Count (1 | 2 | 3) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                  Lower LOD levels
                </span>
                <span className="text-[10px] text-[hsl(var(--muted-foreground))]">
                  Excludes LOD0 source
                </span>
              </div>
              <div role="radiogroup" aria-label="Lower LOD count" className="grid grid-cols-3 gap-1.5">
                {([1, 2, 3] as const).map((count) => {
                  const selected = lodCount === count;
                  return (
                    <Button
                      key={count}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      variant={selected ? 'default' : 'outline'}
                      size="sm"
                      disabled={settingsLocked}
                      onClick={() => {
                        setLodCount(count);
                        setSubmitError(null);
                      }}
                      className={`h-8 text-xs font-mono font-semibold tabular-nums ${
                        selected
                          ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))] hover:bg-[hsl(var(--foreground))]/90 shadow-none hover:translate-y-0'
                          : 'bg-[hsl(var(--surface-1))] border-[var(--overlay-white-14)] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))] hover:border-[hsl(var(--primary))]/45'
                      }`}
                    >
                      {count} {count === 1 ? 'level' : 'levels'}
                    </Button>
                  );
                })}
              </div>
            </div>

            {/* Locked Preservation Strip */}
            <div className="rounded-xl border border-border bg-[hsl(var(--surface-2))] px-2.5 py-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <ShieldCheck className="w-3.5 h-3.5 text-[hsl(var(--status-success))] flex-shrink-0" aria-hidden="true" />
                <span className="text-[11px] text-[hsl(var(--foreground))] truncate">
                  UVs, materials &amp; transforms locked on
                </span>
              </div>
              <SimpleTooltip
                side="top"
                label="Mandatory preservation contract: source UVs, PBR materials, submesh assignments, and node transforms stay intact across LOD1–LOD3."
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Mandatory preservation details"
                  className="h-5 w-5 rounded-full text-[hsl(var(--status-success))] flex-shrink-0"
                >
                  <Lock className="w-3 h-3" />
                </Button>
              </SimpleTooltip>
            </div>

            {/* Advanced Flyout */}
            <LODAdvancedFlyout
              open={isAdvancedOpen}
              onOpenChange={setIsAdvancedOpen}
              selectedProfile={selectedProfile}
              profilesLoaded={profiles.length > 0}
              bounds={displayBounds}
              lodCount={lodCount}
              levelRatios={levelRatios}
              onLevelRatiosChange={(next) => {
                setLevelRatios(next);
                markCustomIfSupported();
                setSubmitError(null);
              }}
              maxError={maxError}
              onMaxErrorChange={(val) => {
                setMaxError(val);
                markCustomIfSupported();
                setSubmitError(null);
              }}
              preserveBoundary={preserveBoundary}
              onPreserveBoundaryChange={(val) => {
                setPreserveBoundary(val);
                markCustomIfSupported();
              }}
              protectSharpFeatures={protectSharpFeatures}
              onProtectSharpFeaturesChange={(val) => {
                setProtectSharpFeatures(val);
                markCustomIfSupported();
              }}
              preserveUvSeams={preserveUvSeams}
              onPreserveUvSeamsChange={(val) => {
                setPreserveUvSeams(val);
                markCustomIfSupported();
              }}
              onResetToPreset={handleResetToPreset}
              resetRevision={resetRevision}
              sourceKey={sourceKey}
              disabled={settingsLocked}
              ratioErrors={ratioErrors}
              maxErrorValidation={maxErrorValidation}
              activeProfile={activeProfileObj}
            />
          </div>
        )}

        {/* Cross-source / failure / submission feedback */}
        {isTaskForDifferentSource && (
          <div role="status" className="rounded-xl border border-[hsl(var(--status-warning))]/30 bg-[hsl(var(--status-warning))]/10 px-2.5 py-2 text-[11px] text-[hsl(var(--status-warning))]">
            LOD generation is currently active for another mesh in this workspace.
          </div>
        )}

        {(submitError ||
          (isLodTask &&
            !isLodRunning &&
            activeTask?.sourceAssetId === resolvedSourceAssetId &&
            (activeTask?.status === 'failed' || activeTask?.status === 'cancelled'))) && (
          <div
            role="alert"
            className="rounded-xl border border-[hsl(var(--status-danger))]/30 bg-[hsl(var(--status-danger))]/10 px-2.5 py-2 text-[11px] text-[hsl(var(--status-danger))] flex items-start gap-1.5"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-[hsl(var(--status-danger))] flex-shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">
              {submitError ||
                activeTask?.errorMessage ||
                (activeTask?.status === 'cancelled'
                  ? 'LOD generation cancelled cleanly.'
                  : 'LOD generation failed.')}
            </span>
          </div>
        )}

        {/* Proportional LOD Triangle Budget Ladder (Persisted Results) */}
        {isPersistedSource && latestOperation && latestOperation.levels.length > 0 && (
          <div className="rounded-xl border border-border bg-[hsl(var(--surface-2))] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-[hsl(var(--muted-foreground))]">
                Triangle Budget Ladder
              </span>
              {latestOperation.qa_status === 'warn' || latestOperation.warnings.length > 0 ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[hsl(var(--status-warning))]/15 text-[hsl(var(--status-warning))] border border-[hsl(var(--status-warning))]/30">
                  <AlertTriangle className="w-2.5 h-2.5" />
                  Warnings
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))] border border-[hsl(var(--status-success))]/30">
                  <CheckCircle2 className="w-2.5 h-2.5" />
                  Validated
                </span>
              )}
            </div>

            {latestOperation.warnings.length > 0 && (
              <div className="rounded-lg border border-[hsl(var(--status-warning))]/25 bg-[hsl(var(--status-warning))]/10 px-2 py-1.5 text-[10px] text-[hsl(var(--status-warning))] space-y-0.5">
                {latestOperation.warnings.map((w, i) => (
                  <p key={i} className="leading-snug">
                    {w}
                  </p>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              {/* LOD0 Immutable Source Row */}
              <Button
                type="button"
                variant="ghost"
                onClick={handleInspectSource}
                className={`relative w-full h-auto whitespace-normal justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-left overflow-hidden ${
                  !isDerivedLodViewing && directAssetId === latestOperation.source_asset_id
                    ? 'border-[hsl(var(--primary))]/60 bg-[hsl(var(--surface-3))]'
                    : 'border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] hover:bg-[hsl(var(--surface-2))] hover:border-[hsl(var(--primary))]/45'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 bg-[hsl(var(--surface-2))]"
                  style={{ width: '100%' }}
                />
                <span className="relative flex items-center gap-1.5 min-w-0">
                  <span className="text-[11px] font-mono font-bold text-[hsl(var(--foreground))] w-8 flex-shrink-0">
                    LOD0
                  </span>
                  <span className="text-[10px] text-[hsl(var(--muted-foreground))] truncate">
                    Source · {formatBytes(latestOperation.source?.byte_size)}
                  </span>
                </span>
                <span className="relative text-[11px] font-mono font-semibold text-[hsl(var(--foreground))] tabular-nums flex-shrink-0">
                  {formatTris(sourceTriCount)}
                </span>
              </Button>

              {/* LOD1..LODN Rows */}
              {latestOperation.levels.map((lvl) => {
                const pctOfSource =
                  sourceTriCount > 0
                    ? Math.max(4, Math.min(100, Math.round((lvl.triangle_count / sourceTriCount) * 100)))
                    : lvl.actual_ratio_pct;
                const isSelectedInViewer =
                  (currentAsset?.asset_id || currentAsset?.id) === lvl.asset_id;
                const devPct = lvl.deviation_metric?.value;
                return (
                  <Button
                    key={lvl.asset_id}
                    type="button"
                    variant="ghost"
                    onClick={() => handleInspectLevel(latestOperation, lvl)}
                    className={`relative w-full h-auto whitespace-normal flex-col items-stretch gap-0.5 px-2.5 py-1.5 rounded-lg border text-left overflow-hidden ${
                      isSelectedInViewer
                        ? 'border-[hsl(var(--primary))]/70 bg-[hsl(var(--surface-3))]'
                        : 'border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] hover:bg-[hsl(var(--surface-2))] hover:border-[hsl(var(--primary))]/45'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-0 left-0 bg-[hsl(var(--primary))]/12"
                      style={{ width: `${pctOfSource}%` }}
                    />
                    <span className="relative flex items-center justify-between gap-2 w-full">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-mono font-bold text-[hsl(var(--primary))] w-8 flex-shrink-0">
                          {lvl.label}
                        </span>
                        <span className="text-[11px] font-mono font-medium text-[hsl(var(--foreground))] tabular-nums truncate">
                          {formatTris(lvl.triangle_count)}
                        </span>
                      </span>
                      <span className="text-[10px] font-mono text-[hsl(var(--muted-foreground))] tabular-nums flex-shrink-0">
                        {lvl.actual_ratio_pct.toFixed(0)}% · {formatBytes(lvl.byte_size)}
                      </span>
                    </span>
                    <span className="relative flex items-center justify-between gap-2 w-full text-[10px] text-[hsl(var(--muted-foreground))] font-mono tabular-nums">
                      <span>−{lvl.reduction_from_prev_pct.toFixed(0)}% prev</span>
                      <span className="flex-shrink-0">
                        {typeof devPct === 'number' ? `err ${devPct.toFixed(2)}%` : 'verified'} ·{' '}
                        <span
                          className={
                            lvl.qa_status === 'fail'
                              ? 'text-[hsl(var(--status-danger))]'
                              : lvl.qa_status === 'warn'
                              ? 'text-[hsl(var(--status-warning))]'
                              : 'text-[hsl(var(--status-success))]'
                          }
                        >
                          {lvl.qa_status}
                        </span>
                      </span>
                    </span>
                  </Button>
                );
              })}
            </div>

            <p className="text-[10px] text-[hsl(var(--muted-foreground))] leading-snug">
              Select a level to inspect in the viewport. Export meshes via Mesh Viewer Export.
            </p>
          </div>
        )}
      </div>

      {/* Sticky Bottom Execute / Active Job Bar */}
      <div className="p-3 pt-2.5 border-t border-border bg-[hsl(var(--surface-2))] flex-shrink-0 space-y-1.5">
        {isLodRunning && activeTask ? (
          <div className="rounded-xl border border-border bg-[hsl(var(--surface-1))] p-2.5 space-y-2">
            {activeTask.backendJobId && (
              <div className="flex items-center justify-between text-[10px] text-[hsl(var(--muted-foreground))]">
                <span>Canonical Job</span>
                <span className="font-mono text-[hsl(var(--foreground))] truncate max-w-[165px]">
                  {activeTask.backendJobId}
                </span>
              </div>
            )}
            <JobProgressBar
              status={activeTask.status === 'queued' ? 'queued' : 'loading'}
              progress={activeTask.progress}
              label={
                isCancelling
                  ? 'Cancelling job...'
                  : activeTask.currentStep || 'Generating LOD hierarchy...'
              }
              queuePosition={activeTask.queuePosition}
              totalPending={activeTask.totalPending}
            />
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isCancelling}
              onClick={handleCancel}
              className="w-full h-8 text-xs font-semibold gap-1.5"
            >
              <X className="w-4 h-4" />
              <span>{isCancelling ? 'Cancelling...' : 'Cancel generation'}</span>
            </Button>
          </div>
        ) : (
          <div className="space-y-1.5">
            {disabledReason && !isInitialLoading && (
              <p className="text-[11px] leading-snug text-[hsl(var(--muted-foreground))] text-center">
                {disabledReason}
              </p>
            )}
            <Button
              type="button"
              disabled={!canGenerate}
              onClick={handleGenerate}
              className="w-full h-10 rounded-[10px] studio-cta-primary font-bold text-xs flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 text-black" />
              <span>
                {isSubmitting
                  ? 'Submitting...'
                  : `Generate ${lodCount} LOD ${lodCount === 1 ? 'Level' : 'Levels'}`}
              </span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};

LODPanel.displayName = 'LODPanel';
export default LODPanel;
