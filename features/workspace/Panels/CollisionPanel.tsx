'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Eye,
  EyeOff,
  Layers,
  Shield,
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
  type CollisionMethodId,
  type CollisionOperationRecord,
} from '@/services/apiClient';
import { useViewerStore } from '@/stores/useViewerStore';
import { ActiveMeshBar } from '../components/ActiveMeshBar';
import { isValidMeshAsset } from '../components';
import { JobProgressBar } from '../components/JobProgressBar';
import {
  useWorkspaceAssets,
  useWorkspaceExecution,
  useWorkspaceGenerationActions,
} from '../store/WorkspaceContext';
import { CollisionAdvancedFlyout, evaluateCollisionDependency } from './CollisionAdvancedFlyout';

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function formatNumber(n?: number | null, digits = 0): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return digits > 0 ? n.toFixed(digits) : n.toLocaleString();
}

function stableParamsEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)]));
  for (const k of keys) {
    const va = a[k];
    const vb = b[k];
    if (va === vb) continue;
    if (typeof va === 'number' && typeof vb === 'number' && Math.abs(va - vb) < 1e-6) {
      continue;
    }
    if (va === undefined || vb === undefined) continue;
    return false;
  }
  return true;
}

const PRIMITIVE_SHAPES: Array<{ id: 'box' | 'sphere' | 'capsule'; label: string }> = [
  { id: 'box', label: 'Box' },
  { id: 'sphere', label: 'Sphere' },
  { id: 'capsule', label: 'Capsule' },
];

export const CollisionPanel: React.FC = () => {
  const queryClient = useQueryClient();
  const { currentAsset, workspaceId } = useWorkspaceAssets();
  const { activeTask, cancelExecution } = useWorkspaceExecution();
  const { runCollisionGeneration } = useWorkspaceGenerationActions();
  const meshUpload = useMeshAssetUpload();

  const collisionOverlayUrl = useViewerStore((s) => s.collisionOverlayUrl);
  const collisionOverlaySourceAssetId = useViewerStore((s) => s.collisionOverlaySourceAssetId);
  const collisionOverlayVisible = useViewerStore((s) => s.collisionOverlayVisible);
  const collisionOverlayWireframe = useViewerStore((s) => s.collisionOverlayWireframe);
  const collisionOverlayOpacity = useViewerStore((s) => s.collisionOverlayOpacity);
  const collisionOverlayStatus = useViewerStore((s) => s.collisionOverlayStatus);
  const collisionOverlayError = useViewerStore((s) => s.collisionOverlayError);
  const setCollisionOverlay = useViewerStore((s) => s.setCollisionOverlay);
  const setCollisionOverlayVisible = useViewerStore((s) => s.setCollisionOverlayVisible);
  const setCollisionOverlayWireframe = useViewerStore((s) => s.setCollisionOverlayWireframe);
  const setCollisionOverlayOpacity = useViewerStore((s) => s.setCollisionOverlayOpacity);

  const hasValidMesh = isValidMeshAsset(currentAsset);
  const isDerivedViewing =
    (currentAsset?.operation_type === 'collision' || currentAsset?.operation_type === 'lod') &&
    Boolean(currentAsset.source_asset_id || currentAsset.sourceAssetId);
  const activeWorkspaceId = currentAsset?.workspace_id || workspaceId || '';
  const directAssetId =
    currentAsset?.asset_id ||
    (currentAsset?.id && !currentAsset.id.startsWith('local_') ? currentAsset.id : '');
  const resolvedSourceAssetId = isDerivedViewing
    ? currentAsset?.source_asset_id || currentAsset?.sourceAssetId || directAssetId
    : directAssetId;
  const isMeshUploading = meshUpload.state.status === 'uploading';
  const isPersistedSource = Boolean(
    hasValidMesh && activeWorkspaceId && resolvedSourceAssetId && !isMeshUploading
  );
  const sourceKey = `${activeWorkspaceId}:${resolvedSourceAssetId}`;

  const [selectedMethod, setSelectedMethod] = useState<CollisionMethodId>('convex_decomposition');
  const [selectedQuality, setSelectedQuality] = useState<string | null>('balanced');
  const [parameters, setParameters] = useState<Record<string, unknown>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [resetRevision, setResetRevision] = useState(0);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submitLockRef = useRef(false);
  const hydratedSourceRef = useRef<string>('');
  const prevTaskRunningRef = useRef<boolean>(false);

  const profilesQuery = useQuery({
    queryKey: ['collision-profiles'],
    queryFn: ({ signal }) => getApiClient().getCollisionProfiles(signal),
    staleTime: 60_000,
    retry: 1,
  });

  const capabilityQuery = useQuery({
    queryKey: ['collision-capability', activeWorkspaceId, resolvedSourceAssetId],
    queryFn: ({ signal }) =>
      getApiClient().checkCollisionCapability(activeWorkspaceId, resolvedSourceAssetId, signal),
    enabled: isPersistedSource,
    staleTime: 30_000,
    retry: 1,
  });

  const operationsQuery = useQuery({
    queryKey: ['collision-operations', activeWorkspaceId, resolvedSourceAssetId],
    queryFn: ({ signal }) =>
      getApiClient().getWorkspaceAssetCollision(activeWorkspaceId, resolvedSourceAssetId, signal),
    enabled: isPersistedSource,
    staleTime: 10_000,
    retry: 1,
  });

  const profiles = profilesQuery.data;
  const methods = profiles?.methods || [];
  const activeMethodDef = useMemo(
    () => methods.find((m) => m.id === selectedMethod) || methods[0] || null,
    [methods, selectedMethod]
  );

  const qualityPresets = useMemo(
    () => profiles?.quality_presets?.[selectedMethod] || [],
    [profiles, selectedMethod]
  );

  const schemaFields = useMemo(
    () => profiles?.parameter_schemas?.[selectedMethod] || [],
    [profiles, selectedMethod]
  );

  const buildMethodDefaults = useCallback(
    (methodId: CollisionMethodId, qualityId?: string | null): Record<string, unknown> => {
      const schema = profiles?.parameter_schemas?.[methodId] || [];
      const base: Record<string, unknown> = {};
      for (const f of schema) {
        base[f.key] = f.default;
      }
      const presets = profiles?.quality_presets?.[methodId] || [];
      const chosenPreset =
        presets.find((p) => p.id === qualityId) ||
        presets.find((p) => p.id === 'balanced') ||
        presets[0];
      if (chosenPreset?.parameters) {
        Object.assign(base, chosenPreset.parameters);
      }
      return base;
    },
    [profiles]
  );

  const operations = useMemo(() => {
    const raw = operationsQuery.data?.operations || [];
    return raw.filter(
      (op): op is CollisionOperationRecord =>
        Boolean(op && typeof op === 'object' && typeof op.operation_id === 'string')
    );
  }, [operationsQuery.data]);

  const latestCompletedOp = useMemo(
    () =>
      operations.find(
        (op) =>
          (op.execution_status === 'completed' || op.execution_status === 'COMPLETED') &&
          Boolean(op.artifact?.download_url)
      ) || null,
    [operations]
  );

  const latestFailedOp = useMemo(() => {
    const latest = operations[0];
    if (!latest) return null;
    const status = String(latest.execution_status || '').toLowerCase();
    return status === 'failed' ? latest : null;
  }, [operations]);

  // Initialize parameter defaults cleanly once profiles load
  useEffect(() => {
    if (!profiles) return;
    if (Object.keys(parameters).length === 0) {
      const defaultMethod = profiles.default_method || 'convex_decomposition';
      const methodDef = profiles.methods.find((m) => m.id === defaultMethod);
      const q = methodDef?.supports_quality_profiles
        ? methodDef.default_quality || 'balanced'
        : null;
      setSelectedMethod(defaultMethod);
      setSelectedQuality(q);
      setParameters(buildMethodDefaults(defaultMethod, q));
      setResetRevision((r) => r + 1);
    }
    // Only run on initial profile availability
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles]);

  // Hydrate persisted operation settings & overlay URL cleanly on source switch
  useEffect(() => {
    if (!isPersistedSource) {
      hydratedSourceRef.current = '';
      return;
    }
    if (!profiles || operationsQuery.isLoading) return;
    if (hydratedSourceRef.current === sourceKey) return;
    hydratedSourceRef.current = sourceKey;
    setSubmitError(null);
    setFieldErrors({});

    if (latestCompletedOp?.method) {
      const m = latestCompletedOp.method;
      const mDef = profiles.methods.find((item) => item.id === m);
      const q = mDef?.supports_quality_profiles
        ? latestCompletedOp.quality || mDef.default_quality || 'balanced'
        : null;
      const merged = {
        ...buildMethodDefaults(m, q),
        ...(latestCompletedOp.effective_parameters || {}),
      };
      setSelectedMethod(m);
      setSelectedQuality(q);
      setParameters(merged);
      setResetRevision((r) => r + 1);

      const artifactUrl = latestCompletedOp.artifact?.download_url;
      if (artifactUrl) {
        const alreadyLoadedForThisSource =
          collisionOverlaySourceAssetId === resolvedSourceAssetId && Boolean(collisionOverlayUrl);
        setCollisionOverlay(
          artifactUrl,
          resolvedSourceAssetId,
          alreadyLoadedForThisSource ? collisionOverlayVisible : false
        );
      }
    }
  }, [
    isPersistedSource,
    profiles,
    operationsQuery.isLoading,
    sourceKey,
    latestCompletedOp,
    buildMethodDefaults,
    collisionOverlaySourceAssetId,
    collisionOverlayUrl,
    collisionOverlayVisible,
    resolvedSourceAssetId,
    setCollisionOverlay,
  ]);

  const isThisCollisionTaskRunning = Boolean(
    activeTask &&
      activeTask.type === 'collision' &&
      (activeTask.status === 'queued' || activeTask.status === 'running') &&
      (!activeTask.sourceAssetId || activeTask.sourceAssetId === resolvedSourceAssetId)
  );

  // Refetch operations & clear local cancel flag when collision task transitions from running -> idle
  useEffect(() => {
    if (prevTaskRunningRef.current && !isThisCollisionTaskRunning && isPersistedSource) {
      setIsCancelling(false);
      void queryClient.invalidateQueries({
        queryKey: ['collision-operations', activeWorkspaceId, resolvedSourceAssetId],
      });
    }
    prevTaskRunningRef.current = isThisCollisionTaskRunning;
  }, [
    isThisCollisionTaskRunning,
    isPersistedSource,
    queryClient,
    activeWorkspaceId,
    resolvedSourceAssetId,
  ]);

  const baselineParams = useMemo(
    () => buildMethodDefaults(selectedMethod, selectedQuality),
    [buildMethodDefaults, selectedMethod, selectedQuality]
  );

  const isCustom = useMemo(() => {
    if (!activeMethodDef?.supports_quality_profiles) return false;
    return !stableParamsEqual(parameters, baselineParams);
  }, [activeMethodDef?.supports_quality_profiles, parameters, baselineParams]);

  const handleMethodChange = (nextMethod: CollisionMethodId) => {
    const def = methods.find((m) => m.id === nextMethod);
    const nextQuality = def?.supports_quality_profiles ? def.default_quality || 'balanced' : null;
    setSelectedMethod(nextMethod);
    setSelectedQuality(nextQuality);
    setParameters(buildMethodDefaults(nextMethod, nextQuality));
    setFieldErrors({});
    setSubmitError(null);
    setResetRevision((r) => r + 1);
  };

  const handleQualityPresetClick = (presetId: string) => {
    setSelectedQuality(presetId);
    setParameters(buildMethodDefaults(selectedMethod, presetId));
    setFieldErrors({});
    setSubmitError(null);
    setResetRevision((r) => r + 1);
  };

  const handleParameterChange = (key: string, value: unknown) => {
    setParameters((prev) => ({ ...prev, [key]: value }));
    setSubmitError(null);
  };

  const handleFieldErrorChange = (key: string, error: string | null) => {
    setFieldErrors((prev) => {
      if (error === null) {
        if (!(key in prev)) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      }
      return { ...prev, [key]: error };
    });
  };

  const handleResetSettings = () => {
    const defaultQuality = activeMethodDef?.supports_quality_profiles
      ? activeMethodDef.default_quality || 'balanced'
      : null;
    setSelectedQuality(defaultQuality);
    setParameters(buildMethodDefaults(selectedMethod, defaultQuality));
    setFieldErrors({});
    setSubmitError(null);
    setResetRevision((r) => r + 1);
  };

  const hasFieldErrors = Object.keys(fieldErrors).length > 0;
  const capability = capabilityQuery.data;
  const isUnsupported = Boolean(capability && !capability.supported);
  const preprocessOffBlocked = Boolean(
    capability?.supported &&
      ((capability.source.open_boundary_edges || 0) > 0 ||
        (capability.source.non_manifold_edges || 0) > 0)
  );
  const isPreprocessOffInvalid = Boolean(
    selectedMethod === 'convex_decomposition' &&
      parameters.preprocess_mode === 'off' &&
      preprocessOffBlocked
  );
  const canSubmit = Boolean(
    isPersistedSource &&
      profiles &&
      !capabilityQuery.isLoading &&
      !isUnsupported &&
      !hasFieldErrors &&
      !isPreprocessOffInvalid &&
      !isThisCollisionTaskRunning &&
      !isSubmitting
  );

  const handleSubmit = async () => {
    if (submitLockRef.current || !canSubmit || !activeWorkspaceId || !resolvedSourceAssetId) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const activeParameters: Record<string, unknown> = {};
      for (const field of schemaFields) {
        if (evaluateCollisionDependency(field, parameters) && parameters[field.key] !== undefined) {
          activeParameters[field.key] = parameters[field.key];
        }
      }
      await runCollisionGeneration({
        workspaceId: activeWorkspaceId,
        sourceAssetId: resolvedSourceAssetId,
        method: selectedMethod,
        quality: activeMethodDef?.supports_quality_profiles
          ? isCustom
            ? 'custom'
            : selectedQuality || 'balanced'
          : null,
        parameters: activeParameters,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start collision job';
      setSubmitError(msg);
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (isCancelling) return;
    setIsCancelling(true);
    try {
      await cancelExecution();
    } catch {
      setIsCancelling(false);
    }
  };

  const isOverlayShowingForThisAsset = Boolean(
    collisionOverlayVisible &&
      collisionOverlayUrl &&
      (!collisionOverlaySourceAssetId || collisionOverlaySourceAssetId === resolvedSourceAssetId)
  );

  const handleToggleOverlay = () => {
    if (!latestCompletedOp?.artifact?.download_url) return;
    const artifactUrl = latestCompletedOp.artifact.download_url;
    if (isOverlayShowingForThisAsset) {
      setCollisionOverlayVisible(false);
      return;
    }
    if (
      collisionOverlayUrl === artifactUrl &&
      collisionOverlaySourceAssetId === resolvedSourceAssetId
    ) {
      setCollisionOverlayVisible(true);
    } else {
      setCollisionOverlay(artifactUrl, resolvedSourceAssetId, true);
    }
  };

  const resetLabel = activeMethodDef?.supports_quality_profiles
    ? 'Reset to Balanced'
    : 'Reset Defaults';

  return (
    <div className="flex flex-col gap-3">
      {/* Header strip */}
      <div className="flex items-center justify-between gap-2 pb-1 border-b border-[hsl(var(--border))]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-md bg-[hsl(var(--primary))]/15 border border-[hsl(var(--primary))]/35 flex items-center justify-center flex-shrink-0">
            <Shield className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xs font-semibold tracking-wide text-[hsl(var(--foreground))] truncate">
              Collision Generator
            </h2>
            <p className="text-[10px] text-[hsl(var(--muted-foreground))] truncate">
              Physics hulls &amp; enclosing proxies
            </p>
          </div>
        </div>
        <SimpleTooltip label="Visual mesh stays untouched. Collision exports live in Viewer Export." side="left">
          <span className="px-1.5 py-0.5 rounded bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] font-mono text-[10px] text-[hsl(var(--muted-foreground))] flex-shrink-0">
            CoACD
          </span>
        </SimpleTooltip>
      </div>

      {/* Active Source Uploader / Summary */}
      <ActiveMeshBar
        uploadState={meshUpload.state}
        onUploadFile={meshUpload.upload}
        onCancelUpload={meshUpload.cancel}
        onResetUpload={meshUpload.reset}
        dropZoneWhenEmpty
      />

      {!hasValidMesh ? null : isMeshUploading ? (
        <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] p-2.5 space-y-2">
          <Skeleton className="h-3.5 w-2/3" />
          <Skeleton className="h-3 w-full" />
        </div>
      ) : (
        <>
          {/* Source Capability Card */}
          <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] p-2.5 space-y-2">
            {capabilityQuery.isLoading ? (
              <div className="space-y-1.5">
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ) : isUnsupported ? (
              <div className="flex items-start gap-2 text-[hsl(var(--status-danger))]">
                <XCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-[hsl(var(--status-danger))]" />
                <div className="space-y-0.5 min-w-0">
                  <div className="text-xs font-semibold">Unsupported Source Mesh</div>
                  <p className="text-[11px] text-[hsl(var(--status-danger))]/90 leading-snug break-words">
                    {capability?.reason || 'This asset cannot be used for static collision generation.'}
                  </p>
                </div>
              </div>
            ) : capability ? (
              <>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-mono text-[hsl(var(--foreground))] truncate min-w-0">
                    {capability.source.filename}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[hsl(var(--surface-3))] font-mono text-[10px] text-[hsl(var(--muted-foreground))] flex-shrink-0 uppercase">
                    {capability.source.format} • {formatBytes(capability.source.byte_size)}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="rounded-md bg-[hsl(var(--surface-1))] px-1.5 py-1 border border-[hsl(var(--border))]/70">
                    <div className="text-[9px] uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                      Tris
                    </div>
                    <div className="font-mono text-[11px] font-semibold tabular-nums">
                      {formatNumber(capability.source.triangle_count)}
                    </div>
                  </div>
                  <div className="rounded-md bg-[hsl(var(--surface-1))] px-1.5 py-1 border border-[hsl(var(--border))]/70">
                    <div className="text-[9px] uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                      Parts
                    </div>
                    <div className="font-mono text-[11px] font-semibold tabular-nums">
                      {formatNumber(capability.source.component_count)}
                    </div>
                  </div>
                  <div className="rounded-md bg-[hsl(var(--surface-1))] px-1.5 py-1 border border-[hsl(var(--border))]/70">
                    <div className="text-[9px] uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                      Mesh
                    </div>
                    <div
                      className={`font-mono text-[11px] font-semibold ${
                        capability.source.watertight ? 'text-[hsl(var(--status-success))]' : 'text-[hsl(var(--status-warning))]'
                      }`}
                    >
                      {capability.source.watertight ? 'Closed' : 'Open'}
                    </div>
                  </div>
                </div>
                {Array.isArray(capability.source.warnings) && capability.source.warnings.length > 0 && (
                  <div className="flex items-start gap-1.5 rounded-md border border-[hsl(var(--status-warning))]/30 bg-[hsl(var(--status-warning))]/10 px-2 py-1.5 text-[10px] text-[hsl(var(--status-warning))] leading-snug">
                    <AlertTriangle className="w-3 h-3 flex-shrink-0 mt-0.5 text-[hsl(var(--status-warning))]" />
                    <span>{capability.source.warnings[0]}</span>
                  </div>
                )}
              </>
            ) : (
              <div className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Ready to inspect source geometry.
              </div>
            )}
          </div>

          {/* Method & Quality Section */}
          <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] p-2.5 space-y-2.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-semibold text-[hsl(var(--foreground))]">
                  Collider Method
                </label>
                {activeMethodDef && (
                  <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))] truncate">
                    {activeMethodDef.backend}
                  </span>
                )}
              </div>

              <Select.Root
                value={selectedMethod}
                disabled={isThisCollisionTaskRunning || !profiles}
                onValueChange={(v) => handleMethodChange(v as CollisionMethodId)}
              >
                <Select.Trigger
                  aria-label="Collider Method"
                  className="w-full h-8 px-2.5 rounded-lg border border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] text-xs font-medium text-[hsl(var(--foreground))] flex items-center justify-between gap-2 hover:bg-[hsl(var(--surface-1))] hover:border-[hsl(var(--primary))]/45 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))] cursor-pointer"
                >
                  <Select.Value placeholder="Select method" />
                  <Select.Icon>
                    <ChevronDown className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Content
                    position="popper"
                    sideOffset={4}
                    className="z-[120] min-w-[200px] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-xl"
                  >
                    <Select.Viewport>
                      {methods.map((m) => (
                        <Select.Item
                          key={m.id}
                          value={m.id}
                          className="relative flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none outline-none data-[highlighted]:bg-[hsl(var(--surface-3))]"
                        >
                          <Select.ItemText>{m.label}</Select.ItemText>
                          <Select.ItemIndicator>
                            <Check className="w-3 h-3 text-[hsl(var(--primary))]" />
                          </Select.ItemIndicator>
                        </Select.Item>
                      ))}
                    </Select.Viewport>
                  </Select.Content>
                </Select.Portal>
              </Select.Root>
            </div>

            {/* Quality Presets OR Deterministic Notice */}
            {activeMethodDef?.supports_quality_profiles ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[hsl(var(--foreground))]">
                    Decomposition Quality
                  </span>
                  {isCustom && (
                    <span className="px-1.5 py-0.5 rounded bg-[hsl(var(--status-warning))]/15 border border-[hsl(var(--status-warning))]/35 text-[10px] font-semibold text-[hsl(var(--status-warning))] uppercase tracking-wide flex-shrink-0">
                      Custom
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {qualityPresets.map((preset) => {
                    const active = !isCustom && selectedQuality === preset.id;
                    return (
                      <Button
                        key={preset.id}
                        type="button"
                        variant={active ? 'default' : 'outline'}
                        size="sm"
                        disabled={isThisCollisionTaskRunning}
                        onClick={() => handleQualityPresetClick(preset.id)}
                        className={`h-7 px-1.5 text-[11px] font-medium whitespace-normal leading-tight ${
                          active
                            ? 'bg-primary text-black hover:bg-primary/90 border-primary'
                            : 'bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))]'
                        }`}
                      >
                        {preset.label}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : selectedMethod === 'primitive_proxy' ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[hsl(var(--foreground))]">
                    Primitive Shape
                  </span>
                  <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                    Enclosing fit
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {PRIMITIVE_SHAPES.map((shape) => {
                    const active = (parameters.primitive_type || 'box') === shape.id;
                    return (
                      <Button
                        key={shape.id}
                        type="button"
                        variant={active ? 'default' : 'outline'}
                        size="sm"
                        disabled={isThisCollisionTaskRunning}
                        onClick={() => handleParameterChange('primitive_type', shape.id)}
                        className={`h-7 px-1.5 text-[11px] font-medium whitespace-normal leading-tight gap-1 ${
                          active
                            ? 'bg-primary text-black hover:bg-primary/90 border-primary'
                            : 'bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))]'
                        }`}
                      >
                        {shape.id === 'box' && <Box className="w-3 h-3 flex-shrink-0" />}
                        {shape.id === 'sphere' && <Circle className="w-3 h-3 flex-shrink-0" />}
                        {shape.id === 'capsule' && <Layers className="w-3 h-3 flex-shrink-0" />}
                        <span>{shape.label}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-[hsl(var(--border))]/80 bg-[hsl(var(--surface-1))] px-2.5 py-1.5 text-[11px] text-[hsl(var(--muted-foreground))] leading-snug">
                Single convex hull uses a deterministic exact outer wrap; adjust cap or margin in Advanced Settings.
              </div>
            )}
          </div>

          {/* Advanced Parameters Flyout */}
          <CollisionAdvancedFlyout
            open={advancedOpen}
            onOpenChange={setAdvancedOpen}
            method={selectedMethod}
            methodLabel={activeMethodDef?.label || 'Collision'}
            supportsQualityProfiles={Boolean(activeMethodDef?.supports_quality_profiles)}
            selectedQuality={selectedQuality}
            isCustom={isCustom}
            schemaFields={schemaFields}
            parameters={parameters}
            fieldErrors={fieldErrors}
            onParameterChange={handleParameterChange}
            onFieldErrorChange={handleFieldErrorChange}
            onReset={handleResetSettings}
            resetLabel={resetLabel}
            resetRevision={resetRevision}
            sourceKey={sourceKey}
            disabled={isThisCollisionTaskRunning}
            preprocessOffBlocked={preprocessOffBlocked}
          />

          {/* Primary Action & Active Job Progress */}
          {isThisCollisionTaskRunning && activeTask ? (
            <div className="rounded-xl border border-primary/35 bg-[hsl(var(--surface-2))] p-2.5 space-y-2">
              <div className="space-y-0.5 text-[10px]">
                <div className="font-semibold text-[hsl(var(--primary))] uppercase tracking-wider">
                  {activeTask.status === 'queued' ? 'Queued' : 'Generating Collision'}
                </div>
                {activeTask.backendJobId && (
                  <div className="font-mono text-[hsl(var(--muted-foreground))] truncate">
                    {activeTask.backendJobId}
                  </div>
                )}
              </div>
              <JobProgressBar
                progress={activeTask.progress ?? 0}
                status={activeTask.status === 'queued' ? 'queued' : 'loading'}
                label={activeTask.currentStep || activeTask.stage || 'Running collision pipeline'}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isCancelling}
                onClick={handleCancel}
                className="w-full h-8 text-xs gap-1.5 border-[hsl(var(--status-danger))]/35 text-[hsl(var(--status-danger))] hover:bg-[hsl(var(--status-danger))]/10 whitespace-normal"
              >
                <X className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{isCancelling ? 'Cancelling...' : 'Cancel Generation'}</span>
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              disabled={!canSubmit}
              onClick={handleSubmit}
              className="w-full h-9 rounded-xl studio-cta-primary font-semibold text-xs gap-1.5 shadow-sm disabled:opacity-50 whitespace-normal"
            >
              <Sparkles className="w-3.5 h-3.5 flex-shrink-0" />
              <span>
                {isSubmitting
                  ? 'Submitting...'
                  : latestCompletedOp
                    ? 'Regenerate Collision'
                    : 'Generate Collision'}
              </span>
            </Button>
          )}

          {(submitError || latestFailedOp?.error?.message) && (
            <div
              role="alert"
              className="rounded-lg border border-[hsl(var(--status-danger))]/35 bg-[hsl(var(--status-danger))]/10 px-2.5 py-2 text-[11px] text-[hsl(var(--status-danger))] flex items-start gap-1.5 leading-snug"
            >
              <XCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-[hsl(var(--status-danger))]" />
              <span className="break-words">
                {submitError || latestFailedOp?.error?.message}
                {latestCompletedOp?.artifact?.version
                  ? ` Previous valid artifact (${latestCompletedOp.artifact.version}) remains retained.`
                  : ''}
              </span>
            </div>
          )}

          {/* Persisted Result & Structural QA Card */}
          {latestCompletedOp && (
            <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {latestCompletedOp.qa_status === 'warn' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-[hsl(var(--status-warning))] flex-shrink-0" />
                  ) : latestCompletedOp.qa_status === 'fail' ? (
                    <XCircle className="w-3.5 h-3.5 text-[hsl(var(--status-danger))] flex-shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[hsl(var(--status-success))] flex-shrink-0" />
                  )}
                  <span className="text-xs font-semibold text-[hsl(var(--foreground))] truncate">
                    {latestCompletedOp.qa_status === 'warn'
                      ? 'Validated (With Notes)'
                      : latestCompletedOp.qa_status === 'fail'
                        ? 'QA Failed'
                        : 'Collision Validated'}
                  </span>
                </div>
                {latestCompletedOp.artifact?.version && (
                  <span className="px-1.5 py-0.5 rounded bg-[hsl(var(--surface-3))] font-mono text-[10px] text-[hsl(var(--foreground))] flex-shrink-0">
                    {latestCompletedOp.artifact.version}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="rounded-md bg-[hsl(var(--surface-1))] px-1.5 py-1 border border-[hsl(var(--border))]/70">
                  <div className="text-[9px] uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                    Hulls
                  </div>
                  <div className="font-mono text-[11px] font-semibold tabular-nums">
                    {formatNumber(latestCompletedOp.metrics?.part_count)}
                  </div>
                </div>
                <div className="rounded-md bg-[hsl(var(--surface-1))] px-1.5 py-1 border border-[hsl(var(--border))]/70">
                  <div className="text-[9px] uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                    Tris
                  </div>
                  <div className="font-mono text-[11px] font-semibold tabular-nums">
                    {formatNumber(latestCompletedOp.metrics?.total_triangles)}
                  </div>
                </div>
                <div className="rounded-md bg-[hsl(var(--surface-1))] px-1.5 py-1 border border-[hsl(var(--border))]/70">
                  <div className="text-[9px] uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                    Overfill
                  </div>
                  <div className="font-mono text-[11px] font-semibold tabular-nums">
                    {typeof latestCompletedOp.metrics?.overfill_ratio === 'number'
                      ? `${latestCompletedOp.metrics.overfill_ratio.toFixed(2)}x`
                      : 'N/A'}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between text-[10px] text-[hsl(var(--muted-foreground))] font-mono px-0.5 tabular-nums">
                <span>
                  Gap p95:{' '}
                  {typeof latestCompletedOp.metrics?.coverage_distance?.p95_pct === 'number'
                    ? `${latestCompletedOp.metrics.coverage_distance.p95_pct.toFixed(2)}%`
                    : '—'}
                </span>
                <span>
                  {formatBytes(latestCompletedOp.metrics?.byte_size)} •{' '}
                  {formatNumber(latestCompletedOp.metrics?.elapsed_ms)}ms
                </span>
              </div>

              {Array.isArray(latestCompletedOp.warnings) &&
                latestCompletedOp.warnings.length > 0 && (
                  <div className="rounded-md border border-[hsl(var(--status-warning))]/25 bg-[hsl(var(--status-warning))]/10 px-2 py-1 text-[10px] text-[hsl(var(--status-warning))] leading-snug">
                    {latestCompletedOp.warnings[0]}
                  </div>
                )}

              {/* Viewport Non-Destructive Overlay Controls */}
              <div className="pt-1 border-t border-[hsl(var(--border))]/70 space-y-2">
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant={isOverlayShowingForThisAsset ? 'default' : 'outline'}
                    size="sm"
                    onClick={handleToggleOverlay}
                    className={`flex-1 h-7 text-[11px] gap-1.5 whitespace-normal ${
                      isOverlayShowingForThisAsset
                        ? 'bg-[hsl(var(--primary))]/20 text-sky-200 border-[hsl(var(--primary))]/50 hover:bg-[hsl(var(--primary))]/30'
                        : 'bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))]'
                    }`}
                  >
                    {isOverlayShowingForThisAsset ? (
                      <EyeOff className="w-3.5 h-3.5 flex-shrink-0" />
                    ) : (
                      <Eye className="w-3.5 h-3.5 flex-shrink-0" />
                    )}
                    <span>
                      {collisionOverlayStatus === 'loading' && isOverlayShowingForThisAsset
                        ? 'Loading Overlay...'
                        : isOverlayShowingForThisAsset
                          ? 'Hide Collision'
                          : 'Show Collision'}
                    </span>
                  </Button>

                  <SimpleTooltip label="Toggle wireframe hull edges" side="top">
                    <Button
                      type="button"
                      variant={collisionOverlayWireframe ? 'default' : 'outline'}
                      size="sm"
                      disabled={!isOverlayShowingForThisAsset}
                      onClick={() => setCollisionOverlayWireframe(!collisionOverlayWireframe)}
                      className={`h-7 px-2 text-[11px] font-mono flex-shrink-0 ${
                        collisionOverlayWireframe && isOverlayShowingForThisAsset
                          ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] border-primary/45'
                          : ''
                      }`}
                    >
                      Wire
                    </Button>
                  </SimpleTooltip>
                </div>

                {isOverlayShowingForThisAsset && (
                  <div className="flex items-center justify-between gap-2 text-[10px] text-[hsl(var(--muted-foreground))]">
                    <span>Fill Opacity</span>
                    <div className="flex items-center gap-1">
                      {[0.2, 0.34, 0.55].map((op) => (
                        <button
                          key={op}
                          type="button"
                          onClick={() => setCollisionOverlayOpacity(op)}
                          className={`px-1.5 py-0.5 rounded font-mono text-[10px] cursor-pointer ${
                            Math.abs(collisionOverlayOpacity - op) < 0.05
                              ? 'bg-primary/20 text-[hsl(var(--primary))] border border-primary/40'
                              : 'bg-[hsl(var(--surface-1))] hover:bg-[hsl(var(--surface-3))]'
                          }`}
                        >
                          {Math.round(op * 100)}%
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {collisionOverlayError && isOverlayShowingForThisAsset && (
                  <p role="alert" className="text-[10px] text-[hsl(var(--status-danger))]">
                    Overlay error: {collisionOverlayError}
                  </p>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
