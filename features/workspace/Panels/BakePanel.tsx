'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Sparkles,
  Stamp,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { Skeleton } from '@/components/ui/skeleton';
import { StudioSelect } from '@/components/ui/studio-select';
import { useMeshAssetUpload } from '@/hooks/useMeshAssetUpload';
import {
  getApiClient,
  type BakeCandidateMesh,
  type BakeOperationRecord,
} from '@/services/apiClient';
import { useViewerStore } from '@/stores/useViewerStore';
import { JobProgressBar } from '../components';
import { isValidMeshAsset } from '../components';
import { ActiveMeshBar } from '../components/ActiveMeshBar';
import {
  useWorkspaceAssets,
  useWorkspaceExecution,
  useWorkspaceGenerationActions,
  useWorkspaceTool,
} from '../store/WorkspaceContext';
import { BakeAdvancedFlyout, type BakeAdvancedValues } from './BakeAdvancedFlyout';

const RESOLUTIONS: Array<{ value: number; label: string }> = [
  { value: 512, label: '512' },
  { value: 1024, label: '1K' },
  { value: 2048, label: '2K' },
  { value: 4096, label: '4K' },
];

const QUALITY_OPTIONS: Array<{ id: 'fast' | 'balanced' | 'high'; label: string }> = [
  { id: 'fast', label: 'Fast' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'high', label: 'High' },
];

const DEFAULT_BALANCED_ADV: BakeAdvancedValues = {
  normalConvention: 'opengl',
  bitDepthNormal: 8,
  cageExtrusion: 0.02,
  maxRayDistance: 0.08,
  aoSamples: 32,
  normalSamples: 4,
  aoDistance: 0.25,
  curvatureContrast: 1.5,
  marginPx: 16,
};

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function formatTri(n?: number | null): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '? tris';
  return `${n.toLocaleString()} tris`;
}

export const BakePanel: React.FC = () => {
  const queryClient = useQueryClient();
  const { currentAsset, workspaceId } = useWorkspaceAssets();
  const { activeTask, cancelExecution } = useWorkspaceExecution();
  const { runBakeGeneration } = useWorkspaceGenerationActions();
  const { navigateToTool } = useWorkspaceTool();
  const meshUpload = useMeshAssetUpload();

  const bakedPreviewUrl = useViewerStore((s) => s.bakedPreviewUrl);
  const bakedPreviewVisible = useViewerStore((s) => s.bakedPreviewVisible);
  const bakedMapPreviewKey = useViewerStore((s) => s.bakedMapPreviewKey);
  const setBakedPreview = useViewerStore((s) => s.setBakedPreview);
  const setBakedPreviewVisible = useViewerStore((s) => s.setBakedPreviewVisible);
  const setBakedMapPreview = useViewerStore((s) => s.setBakedMapPreview);

  const hasValidMesh = isValidMeshAsset(currentAsset);
  const activeWorkspaceId = currentAsset?.workspace_id || workspaceId || '';
  const activeAssetId =
    currentAsset?.asset_id ||
    (currentAsset?.id && !currentAsset.id.startsWith('local_') ? currentAsset.id : '');

  const isPersistedWorkspace = Boolean(
    hasValidMesh && activeWorkspaceId && activeAssetId && meshUpload.state.status !== 'uploading',
  );

  const [highAssetId, setHighAssetId] = useState<string>('');
  const [lowAssetId, setLowAssetId] = useState<string>('');
  const [quality, setQuality] = useState<'fast' | 'balanced' | 'high' | 'custom'>('balanced');
  const [resolution, setResolution] = useState<number>(2048);
  const [maps, setMaps] = useState({
    normal: true,
    ao: true,
    curvature: true,
    base_color: false,
    orm_pack: true,
  });
  const [advanced, setAdvanced] = useState<BakeAdvancedValues>(DEFAULT_BALANCED_ADV);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [resetRevision, setResetRevision] = useState(0);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);

  const submitLockRef = useRef(false);
  const pairedWsRef = useRef<string>('');
  const prevTaskRunningRef = useRef(false);

  const profilesQuery = useQuery({
    queryKey: ['bake-profiles'],
    queryFn: ({ signal }) => getApiClient().getBakeProfiles(signal),
    staleTime: 60_000,
    retry: 1,
  });

  const candidatesQuery = useQuery({
    queryKey: ['bake-candidates', activeWorkspaceId],
    queryFn: ({ signal }) => getApiClient().listBakeCandidates(activeWorkspaceId, signal),
    enabled: Boolean(activeWorkspaceId),
    staleTime: 10_000,
    retry: 1,
  });

  const candidates: BakeCandidateMesh[] = useMemo(
    () => candidatesQuery.data?.candidates ?? [],
    [candidatesQuery.data],
  );

  useEffect(() => {
    if (!activeWorkspaceId || candidates.length === 0) return;
    const key = `${activeWorkspaceId}:${activeAssetId}`;
    const validIds = new Set(candidates.map((c) => c.asset_id));
    if (pairedWsRef.current === key && validIds.has(lowAssetId) && validIds.has(highAssetId)) {
      return;
    }

    const activeCand = candidates.find((c) => c.asset_id === activeAssetId) || candidates[0];
    const isDerivedActive = Boolean(
      activeCand.source_asset_id ||
        ['lod', 'retopology', 'mesh_retopology', 'uv', 'uv_unwrapping', 'refine'].includes(
          String(activeCand.operation_type || '').toLowerCase(),
        ),
    );

    let nextLow = activeCand.asset_id;
    let nextHigh = activeCand.asset_id;

    if (isDerivedActive) {
      nextLow = activeCand.asset_id;
      const rootMatch =
        candidates.find((c) => c.asset_id === activeCand.source_asset_id) ||
        candidates.find((c) => !c.source_asset_id && c.asset_id !== nextLow);
      nextHigh =
        rootMatch?.asset_id || candidates.find((c) => c.asset_id !== nextLow)?.asset_id || activeCand.asset_id;
    } else {
      nextHigh = activeCand.asset_id;
      const derivedTarget =
        candidates.find((c) => c.asset_id !== nextHigh && c.has_uv && (c.faces ?? 0) > 0) ||
        candidates.find((c) => c.asset_id !== nextHigh);
      nextLow = derivedTarget?.asset_id || activeCand.asset_id;
    }

    pairedWsRef.current = key;
    setHighAssetId(nextHigh);
    setLowAssetId(nextLow);
    setSubmitError(null);
  }, [activeWorkspaceId, activeAssetId, candidates, lowAssetId, highAssetId]);

  const capabilityQuery = useQuery({
    queryKey: ['bake-capability', activeWorkspaceId, lowAssetId, highAssetId],
    queryFn: ({ signal }) =>
      getApiClient().checkBakeCapability(activeWorkspaceId, lowAssetId, highAssetId || undefined, signal),
    enabled: Boolean(activeWorkspaceId && lowAssetId),
    staleTime: 15_000,
    retry: 1,
  });

  const operationsQuery = useQuery({
    queryKey: ['bake-operations', activeWorkspaceId, lowAssetId],
    queryFn: ({ signal }) =>
      getApiClient().getWorkspaceAssetBakes(activeWorkspaceId, lowAssetId, signal),
    enabled: Boolean(activeWorkspaceId && lowAssetId),
    staleTime: 10_000,
    retry: 1,
  });

  const isThisTaskRunning = Boolean(
    activeTask &&
      activeTask.type === 'bake' &&
      (activeTask.status === 'queued' || activeTask.status === 'running') &&
      (!activeTask.workspaceId || activeTask.workspaceId === activeWorkspaceId),
  );

  useEffect(() => {
    if (prevTaskRunningRef.current && !isThisTaskRunning && activeWorkspaceId && lowAssetId) {
      setIsCancelling(false);
      void queryClient.invalidateQueries({ queryKey: ['bake-operations', activeWorkspaceId, lowAssetId] });
      void queryClient.invalidateQueries({ queryKey: ['bake-candidates', activeWorkspaceId] });
    }
    prevTaskRunningRef.current = isThisTaskRunning;
  }, [isThisTaskRunning, activeWorkspaceId, lowAssetId, queryClient]);

  const operations = useMemo(
    () => (operationsQuery.data?.operations ?? []).filter((op): op is BakeOperationRecord => Boolean(op?.operation_id)),
    [operationsQuery.data],
  );
  const latestBake = useMemo(
    () => operations.find((op) => op.execution_status === 'completed' && op.artifact) ?? null,
    [operations],
  );

  useEffect(() => {
    if (bakedMapPreviewKey && !latestBake?.artifact?.map_urls?.[bakedMapPreviewKey]) {
      setBakedMapPreview(null, null);
    }
  }, [latestBake, bakedMapPreviewKey, setBakedMapPreview]);

  const applyPreset = (presetId: 'fast' | 'balanced' | 'high') => {
    const preset = profilesQuery.data?.presets?.find((p) => p.id === presetId);
    setQuality(presetId);
    if (preset?.params) {
      if (typeof preset.params.resolution === 'number') setResolution(preset.params.resolution);
      setAdvanced((prev) => ({
        ...prev,
        normalSamples: Number(preset.params.normal_samples ?? prev.normalSamples),
        aoSamples: Number(preset.params.ao_samples ?? prev.aoSamples),
        aoDistance: Number(preset.params.ao_distance ?? prev.aoDistance),
        cageExtrusion: Number(preset.params.cage_extrusion ?? prev.cageExtrusion),
        maxRayDistance: Number(preset.params.max_ray_distance ?? prev.maxRayDistance),
        curvatureContrast: Number(preset.params.curvature_contrast ?? prev.curvatureContrast),
        marginPx: Number(preset.params.margin_px ?? prev.marginPx),
        bitDepthNormal: preset.params.bit_depth_normal === 16 ? 16 : 8,
      }));
    }
    setResetRevision((r) => r + 1);
  };

  const handleAdvancedChange = useCallback(<K extends keyof BakeAdvancedValues>(key: K, value: BakeAdvancedValues[K]) => {
    setQuality('custom');
    setAdvanced((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleSubmit = async () => {
    if (submitLockRef.current || isThisTaskRunning || !activeWorkspaceId || !highAssetId || !lowAssetId) {
      return;
    }
    submitLockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await runBakeGeneration({
        workspaceId: activeWorkspaceId,
        highAssetId,
        lowAssetId,
        quality,
        resolution,
        normalConvention: advanced.normalConvention,
        bitDepthNormal: advanced.bitDepthNormal,
        cageExtrusion: advanced.cageExtrusion,
        maxRayDistance: advanced.maxRayDistance,
        aoSamples: advanced.aoSamples,
        normalSamples: advanced.normalSamples,
        aoDistance: advanced.aoDistance,
        curvatureContrast: advanced.curvatureContrast,
        marginPx: advanced.marginPx,
        maps,
        regenerate: Boolean(latestBake),
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to queue bake job');
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const capability = capabilityQuery.data;
  const blenderAvailable = profilesQuery.data?.blender_available ?? capability?.blender_available ?? true;
  const isSelfBake = Boolean(highAssetId && lowAssetId && highAssetId === lowAssetId);
  const canSubmit = Boolean(
    isPersistedWorkspace &&
      blenderAvailable &&
      capability?.ready &&
      !isSubmitting &&
      !isThisTaskRunning &&
      (maps.normal || maps.ao || maps.curvature || maps.base_color),
  );

  const lowOptions = useMemo(
    () =>
      candidates.map((c) => ({
        value: c.asset_id,
        label: `${c.filename} (${formatTri(c.faces)})`,
        description: c.has_uv === false ? 'No UV0 coordinates' : 'UV0 ready',
      })),
    [candidates],
  );

  const highOptions = useMemo(
    () =>
      candidates.map((c) => ({
        value: c.asset_id,
        label: `${c.filename} (${formatTri(c.faces)})`,
        description:
          c.asset_id === lowAssetId
            ? 'Self-bake AO · Curvature · ORM'
            : c.operation_type
              ? `Derived: ${c.operation_type}`
              : 'Source / Master mesh',
      })),
    [candidates, lowAssetId],
  );

  const detailRatio =
    capability?.high?.faces && capability?.low?.faces
      ? (capability.high.faces / Math.max(1, capability.low.faces)).toFixed(1)
      : null;

  const isPreviewActiveForBake = Boolean(
    latestBake?.artifact?.download_url &&
      bakedPreviewVisible &&
      bakedPreviewUrl === latestBake.artifact.download_url,
  );

  return (
    <div className="h-full flex flex-col bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] select-none">
      {/* Compact Header matching GeneratePanel */}
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Stamp className="w-4 h-4 text-[hsl(var(--primary))] flex-shrink-0" />
          <h2 className="text-xs font-semibold text-[hsl(var(--foreground))] truncate">
            Texture Bake
          </h2>
        </div>
        <span className="px-1.5 py-0.5 rounded bg-[hsl(var(--surface-3))] border border-border text-[10px] font-mono text-[hsl(var(--muted-foreground))] flex-shrink-0">
          Cycles
        </span>
      </div>

      {/* Main Deck (no visible scrollbar; compact spacing) */}
      <div className="flex-1 min-h-0 overflow-y-auto scrollbar-none px-2.5 py-2 space-y-2">
        <ActiveMeshBar
          uploadState={meshUpload.state}
          onUploadFile={meshUpload.upload}
          onCancelUpload={meshUpload.cancel}
          onResetUpload={meshUpload.reset}
        />

        {!isPersistedWorkspace ? (
          <div className="rounded-xl border border-dashed border-border bg-[hsl(var(--surface-1))]/60 p-3 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
            Load or upload a persisted workspace mesh to bake high-poly detail onto low-poly UVs.
          </div>
        ) : candidatesQuery.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
        ) : (
          <>
            {/* Card 1: Mesh Pair (Target Low + Source High) */}
            <div className="rounded-xl border border-border bg-[hsl(var(--surface-1))] p-2.5 space-y-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                    Low-poly target
                  </span>
                  {capability?.low && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide ${
                        capability.low.has_uv
                          ? 'bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))] border border-[hsl(var(--status-success))]/30'
                          : 'bg-[hsl(var(--status-danger))]/15 text-[hsl(var(--status-danger))] border border-[hsl(var(--status-danger))]/30'
                      }`}
                    >
                      {capability.low.has_uv ? 'UV0 Ready' : 'No UV0'}
                    </span>
                  )}
                </div>
                <StudioSelect
                  ariaLabel="Low-poly target mesh"
                  value={lowAssetId}
                  onValueChange={setLowAssetId}
                  options={lowOptions}
                  disabled={isThisTaskRunning}
                  triggerClassName="h-7 text-[11px]"
                  placeholder="Select target mesh"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[hsl(var(--foreground))] whitespace-nowrap shrink-0">
                    High-poly source
                  </span>
                  {isSelfBake ? (
                    <span className="text-[10px] font-mono text-[hsl(var(--primary))] whitespace-nowrap">
                      Self-bake
                    </span>
                  ) : (
                    detailRatio && (
                      <span className="text-[10px] font-mono text-[hsl(var(--muted-foreground))] tabular-nums whitespace-nowrap">
                        {detailRatio}x · IoU {Math.round((capability?.pair?.bbox_iou ?? 1) * 100)}%
                      </span>
                    )
                  )}
                </div>
                <StudioSelect
                  ariaLabel="High-poly source mesh"
                  value={highAssetId}
                  onValueChange={setHighAssetId}
                  options={highOptions}
                  disabled={isThisTaskRunning}
                  triggerClassName="h-7 text-[11px]"
                  placeholder="Select source mesh"
                />
              </div>
            </div>

            {/* Blocking & Warning Alerts */}
            {!blenderAvailable && (
              <div className="rounded-xl border border-[hsl(var(--status-danger))]/40 bg-[hsl(var(--status-danger))]/10 p-2 text-[11px] text-[hsl(var(--status-danger))] flex items-center gap-1.5">
                <XCircle className="w-3.5 h-3.5 text-[hsl(var(--status-danger))] flex-shrink-0" />
                <span>Blender Cycles runtime unavailable.</span>
              </div>
            )}

            {capability?.blocking_code === 'LOW_POLY_NO_UV' ? (
              <div className="rounded-xl border border-[hsl(var(--status-warning))]/35 bg-[hsl(var(--status-warning))]/10 p-2 text-[11px] text-[hsl(var(--status-warning))] space-y-1.5">
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-[hsl(var(--status-warning))] flex-shrink-0 mt-0.5" />
                  <span>Target mesh lacks UV0 coordinates.</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => navigateToTool('uv')}
                  className="w-full h-7 text-[11px] border-[hsl(var(--status-warning))]/40 text-[hsl(var(--status-warning))] hover:bg-[hsl(var(--status-warning))]/15"
                >
                  Open Smart UV
                </Button>
              </div>
            ) : capability?.blocking_reason ? (
              <div className="rounded-xl border border-[hsl(var(--status-danger))]/40 bg-[hsl(var(--status-danger))]/10 p-2 text-[11px] text-[hsl(var(--status-danger))] flex items-start gap-1.5">
                <XCircle className="w-3.5 h-3.5 text-[hsl(var(--status-danger))] flex-shrink-0 mt-0.5" />
                <span>{capability.blocking_reason}</span>
              </div>
            ) : capability?.warnings?.length ? (
              <div className="rounded-xl border border-[hsl(var(--status-warning))]/30 bg-[hsl(var(--status-warning))]/10 p-2 text-[10px] text-[hsl(var(--status-warning))] flex items-start gap-1.5">
                <AlertTriangle className="w-3 h-3 text-[hsl(var(--status-warning))] flex-shrink-0 mt-0.5" />
                <span>{capability.warnings[0]}</span>
              </div>
            ) : null}

            {/* Card 2: Maps, Resolution & Quality */}
            <div className="rounded-xl border border-border bg-[hsl(var(--surface-1))] p-2.5 space-y-2.5">
              <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
                {(
                  [
                    { key: 'normal', label: 'Normal Map' },
                    { key: 'ao', label: 'Ambient Occ.' },
                    { key: 'curvature', label: 'Curvature' },
                    { key: 'base_color', label: 'Base Color' },
                  ] as const
                ).map((item) => (
                  <label
                    key={item.key}
                    className="flex items-center gap-1.5 text-[11px] text-[hsl(var(--foreground))] cursor-pointer"
                  >
                    <Checkbox
                      checked={maps[item.key]}
                      disabled={isThisTaskRunning}
                      onCheckedChange={(checked) =>
                        setMaps((prev) => ({ ...prev, [item.key]: Boolean(checked) }))
                      }
                    />
                    <span className="truncate">{item.label}</span>
                  </label>
                ))}
              </div>

              <label className="pt-1.5 border-t border-border flex items-center gap-1.5 text-[11px] text-[hsl(var(--foreground))] cursor-pointer">
                <Checkbox
                  checked={maps.orm_pack}
                  disabled={isThisTaskRunning}
                  onCheckedChange={(checked) => {
                    const next = Boolean(checked);
                    setMaps((prev) => ({
                      ...prev,
                      orm_pack: next,
                      ao: next ? true : prev.ao,
                    }));
                  }}
                />
                <span>Pack ORM (AO · Rough · Metal)</span>
              </label>

              {/* Resolution */}
              <div className="grid grid-cols-4 gap-1">
                {RESOLUTIONS.map((opt) => {
                  const active = resolution === opt.value;
                  return (
                    <Button
                      key={opt.value}
                      type="button"
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      disabled={isThisTaskRunning}
                      onClick={() => setResolution(opt.value)}
                      className={`h-7 text-[11px] font-mono tabular-nums ${
                        active
                          ? 'bg-primary text-black hover:bg-primary/90 border-primary'
                          : 'bg-[hsl(var(--surface-3))] border-border'
                      }`}
                    >
                      {opt.label}
                    </Button>
                  );
                })}
              </div>

              {/* Quality */}
              <div className="space-y-1">
                <div className="grid grid-cols-3 gap-1">
                  {QUALITY_OPTIONS.map((q) => {
                    const active = quality === q.id;
                    return (
                      <Button
                        key={q.id}
                        type="button"
                        size="sm"
                        variant={active ? 'default' : 'outline'}
                        disabled={isThisTaskRunning}
                        onClick={() => applyPreset(q.id)}
                        className={`h-7 text-[11px] font-medium ${
                          active
                            ? 'bg-primary text-black hover:bg-primary/90 border-primary'
                            : 'bg-[hsl(var(--surface-3))] border-border'
                        }`}
                      >
                        {q.label}
                      </Button>
                    );
                  })}
                </div>
                {quality === 'custom' && (
                  <div className="text-[10px] text-[hsl(var(--status-warning))] font-medium text-right">
                    Custom settings active
                  </div>
                )}
              </div>
            </div>

            <BakeAdvancedFlyout
              open={advancedOpen}
              onOpenChange={setAdvancedOpen}
              quality={quality}
              isCustom={quality === 'custom'}
              values={advanced}
              maps={maps}
              schema={profilesQuery.data?.schema}
              onChange={handleAdvancedChange}
              onReset={() => {
                setQuality('balanced');
                setResolution(2048);
                setAdvanced(DEFAULT_BALANCED_ADV);
                setResetRevision((r) => r + 1);
              }}
              resetRevision={resetRevision}
              sourceKey={`${activeWorkspaceId}:${lowAssetId}`}
              disabled={isThisTaskRunning}
            />

            {/* Card 3: Latest Persisted Bake Result (compact strip) */}
            {latestBake?.artifact && (
              <div className="rounded-xl border border-border bg-[hsl(var(--surface-1))] p-2 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[hsl(var(--foreground))]">
                    Result · {latestBake.artifact.version || 'v001'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-medium ${
                      latestBake.qa_status === 'warn'
                        ? 'bg-[hsl(var(--status-warning))]/15 text-[hsl(var(--status-warning))] border border-[hsl(var(--status-warning))]/30'
                        : 'bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))] border border-[hsl(var(--status-success))]/30'
                    }`}
                  >
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    {latestBake.qa_status === 'warn' ? 'Warning' : 'Validated'}
                  </span>
                </div>

                {Object.keys(latestBake.artifact.map_urls).length > 0 && (
                  <div className="grid grid-cols-4 gap-1">
                    {Object.entries(latestBake.artifact.map_urls).map(([mapKey, url]) => {
                      const active = bakedMapPreviewKey === mapKey;
                      const mapTitle = mapKey === 'base_color' ? 'Base' : mapKey;
                      return (
                        <SimpleTooltip
                          key={mapKey}
                          label={active ? `Clear ${mapTitle} 3D preview` : `Preview ${mapTitle} on 3D mesh`}
                          side="top"
                        >
                          <button
                            type="button"
                            aria-pressed={active}
                            onClick={() => {
                              if (active) {
                                setBakedMapPreview(null, null);
                                return;
                              }
                              // Switch to baked UV0 mesh if an un-baked high-poly or other asset is loaded.
                              const bakeGlbUrl = latestBake.artifact?.download_url;
                              if (bakeGlbUrl && !isPreviewActiveForBake && activeAssetId !== lowAssetId) {
                                setBakedPreview(bakeGlbUrl, lowAssetId, true);
                              }
                              setBakedMapPreview(mapKey, url);
                            }}
                            className={`rounded border p-0.5 text-center transition-colors cursor-pointer ${
                              active
                                ? 'border-primary bg-primary/15 ring-1 ring-primary/60'
                                : 'border-border bg-[hsl(var(--surface-2))] hover:border-border'
                            }`}
                          >
                            <div className="h-8 w-full overflow-hidden rounded-sm bg-black/40">
                              <img
                                src={url}
                                alt={`${mapKey} map`}
                                className="w-full h-full object-cover"
                                loading="lazy"
                              />
                            </div>
                            <div
                              className={`mt-0.5 text-[8px] font-mono uppercase truncate ${
                                active ? 'text-primary font-semibold' : 'text-[hsl(var(--muted-foreground))]'
                              }`}
                            >
                              {mapTitle}
                            </div>
                          </button>
                        </SimpleTooltip>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-[hsl(var(--muted-foreground))] tabular-nums">
                  <span>
                    {bakedMapPreviewKey
                      ? `Channel: ${bakedMapPreviewKey === 'base_color' ? 'BASE' : bakedMapPreviewKey.toUpperCase()}`
                      : `${latestBake.qa?.resolution ?? resolution}px · ${
                          typeof latestBake.qa?.ray_miss_pct === 'number'
                            ? `${latestBake.qa.ray_miss_pct.toFixed(1)}% miss`
                            : formatBytes(latestBake.artifact.byte_size)
                        }`}
                  </span>
                  <span>
                    {typeof latestBake.qa?.elapsed_ms === 'number'
                      ? `${(latestBake.qa.elapsed_ms / 1000).toFixed(1)}s`
                      : formatBytes(latestBake.artifact.byte_size)}
                  </span>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant={isPreviewActiveForBake || bakedMapPreviewKey ? 'default' : 'outline'}
                  onClick={() => {
                    if (bakedMapPreviewKey) {
                      setBakedMapPreview(null, null);
                      return;
                    }
                    const url = latestBake.artifact?.download_url;
                    if (!url) return;
                    if (isPreviewActiveForBake) {
                      setBakedPreviewVisible(false);
                    } else {
                      setBakedPreview(url, lowAssetId, true);
                    }
                  }}
                  className={`w-full h-7 text-[11px] gap-1.5 ${
                    isPreviewActiveForBake || bakedMapPreviewKey
                      ? 'bg-primary text-black hover:bg-primary/90 border-primary'
                      : 'bg-[hsl(var(--surface-2))] border-border'
                  }`}
                >
                  {bakedMapPreviewKey ? (
                    <>
                      <EyeOff className="w-3 h-3" />
                      Clear Map Preview
                    </>
                  ) : isPreviewActiveForBake ? (
                    <>
                      <EyeOff className="w-3 h-3" />
                      Exit Baked Preview
                    </>
                  ) : (
                    <>
                      <Eye className="w-3 h-3" />
                      Preview Baked
                    </>
                  )}
                </Button>
              </div>
            )}

            {submitError && (
              <div className="rounded-xl border border-[hsl(var(--status-danger))]/40 bg-[hsl(var(--status-danger))]/10 p-2 text-[11px] text-[hsl(var(--status-danger))]">
                {submitError}
              </div>
            )}
          </>
        )}
      </div>

      {/* Pinned Footer Action CTA matching GeneratePanel */}
      {isPersistedWorkspace && (
        <div className="px-2.5 pb-2.5 pt-2 border-t border-border bg-[hsl(var(--surface-2))] flex-shrink-0 space-y-1.5">
          {isThisTaskRunning ? (
            <>
              <JobProgressBar
                progress={activeTask?.progress ?? 5}
                label={activeTask?.currentStep || activeTask?.stage || 'Baking textures'}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isCancelling}
                onClick={() => {
                  setIsCancelling(true);
                  void cancelExecution();
                }}
                className="w-full h-7 text-[11px] border-[hsl(var(--status-danger))]/40 text-[hsl(var(--status-danger))] hover:bg-[hsl(var(--status-danger))]/15"
              >
                {isCancelling ? 'Cancelling...' : 'Cancel Bake'}
              </Button>
            </>
          ) : (
            <button
              type="button"
              disabled={!canSubmit}
              onClick={handleSubmit}
              className="w-full h-9 rounded-[10px] font-bold text-xs flex items-center justify-center gap-1.5 transition-[transform,background-color,box-shadow,opacity] cursor-pointer studio-cta-primary active:scale-[0.98] disabled:opacity-55 disabled:cursor-not-allowed disabled:shadow-none"
            >
              <Sparkles className="w-3.5 h-3.5 fill-current text-black" />
              <span>Bake Textures</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
