'use client';

import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  useWorkspaceExecution,
  useWorkspaceGenerationActions,
  useWorkspaceGenerationSettings,
  useWorkspaceAssets,
} from '../store/WorkspaceContext';
import { useFeatureAvailability } from '@/hooks/useFeatureAvailability';
import {
  RefreshCw,
  Layers,
  ShieldCheck,
  StudioRetopo,
  Zap,
} from '@/components/icons/hugeicons-components';
import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel } from '@hugeicons/core-free-icons';
import { toast } from "@/components/motion/animated-toast-stack";
import { useMeshAssetUpload } from '@/hooks/useMeshAssetUpload';
import {
  ActiveMeshBar,
  isValidMeshAsset,
  deriveDownstreamToolState,
} from '../components';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';
import { ModelAdvancedParams, setPathValue } from '../components/ModelAdvancedParams';

export type GenerationIntent = 'game_ready' | 'cinematic' | 'mobile' | 'native';

export const RemeshPanel: React.FC = () => {
  const {
    isExecuting,
    executionStatus,
    executionProgress,
    executionStep,
    cancelExecution,
  } = useWorkspaceExecution();
  const { runRemeshGeneration } = useWorkspaceGenerationActions();
  const { remeshSettings, setRemeshSettings, setGenerationSettings } = useWorkspaceGenerationSettings();
  const { currentAsset } = useWorkspaceAssets();

  const meshUpload = useMeshAssetUpload();
  const isMeshUploading =
    meshUpload.state.status === 'uploading' || meshUpload.state.status === 'verifying';

  const { modelDetails } = useFeatureAvailability();
  const triFlowDetail = modelDetails?.triflow_retopology;

  // Core Parameters
  const [polyType, setPolyType] = useState<'quad' | 'tri'>(remeshSettings.polyType || 'quad');
  const [targetPolycount, setTargetPolycount] = useState<number>(remeshSettings.targetPolycount || 50000);
  const [localPolycount, setLocalPolycount] = useState<number>(remeshSettings.targetPolycount || 50000);

  // Inline Advanced Settings
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [preserveEdges, setPreserveEdges] = useState(true);
  const [featureAngle, setFeatureAngle] = useState<30 | 45 | 60>(45);
  const [adaptiveDensity, setAdaptiveDensity] = useState(true);
  const [watertightHealing, setWatertightHealing] = useState(true);
  const [outputFormat, setOutputFormat] = useState<'obj' | 'fbx'>('obj');
  const [modelAdvancedParams, setModelAdvancedParams] = useState<Record<string, unknown>>({});

  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasValidMesh = useMemo(() => isValidMeshAsset(currentAsset), [currentAsset]);
  const panelState = deriveDownstreamToolState({
    hasValidMesh,
    isUploading: isMeshUploading,
    executionStatus,
    isExecuting,
  });

  const updatePolycount = (val: number, immediate = false) => {
    const clamped = Math.max(5000, Math.min(200000, val));
    setLocalPolycount(clamped);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (immediate) {
      setTargetPolycount(clamped);
    } else {
      debounceTimerRef.current = setTimeout(() => {
        setTargetPolycount(clamped);
      }, 75);
    }
  };

  useEffect(() => {
    setRemeshSettings((prev) => ({
      ...prev,
      polyType,
      targetPolycount,
    }));

    setGenerationSettings((prev) => ({
      ...prev,
      targetPolycount,
      target_polycount: targetPolycount,
      polycount: targetPolycount,
      topologyMode: polyType === 'quad' ? 'quad' : 'triangle',
      quadTopology: polyType === 'quad',
    }));
  }, [polyType, targetPolycount, setRemeshSettings, setGenerationSettings]);

  const handleRunRetopo = async () => {
    if (!hasValidMesh) {
      toast.error('Please select or upload a 3D mesh first');
      return;
    }
    try {
      await runRemeshGeneration({
        polyType,
        targetPolycount: localPolycount,
        preserveEdges,
        featureAngle,
        adaptiveDensity,
        watertightHealing,
        outputFormat,
        modelParameters: modelAdvancedParams,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast.error(`Retopology failed: ${msg}`);
    }
  };

  const handleCancel = async () => {
    try {
      await cancelExecution();
      toast.info('Retopology cancelled');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast.error(`Cancel failed: ${msg}`);
    }
  };

  const getBudgetTierLabel = (count: number) => {
    if (count <= 10000) return 'Mobile';
    if (count <= 30000) return 'Low-Poly';
    if (count <= 75000) return 'Game Ready';
    return 'Cinematic';
  };

  const sliderPercentage = Math.min(100, Math.max(0, ((localPolycount - 5000) / (200000 - 5000)) * 100));

  return (
    <div
      data-panel-state={panelState}
      className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden select-none"
    >
      {/* Header */}
      <div className="flex items-center justify-between py-3 px-3.5 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-[hsl(var(--primary))]/15 flex items-center justify-center text-[hsl(var(--primary))]">
            <StudioRetopo className="w-4 h-4" />
          </div>
          <h2 className="text-[13px] font-semibold text-[hsl(var(--foreground))] tracking-[-0.01em]">
            Retopology
          </h2>
        </div>
        <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] border border-border">
          Quads &amp; Tris
        </span>
      </div>

      {/* Scrollable Tool Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0 workspace-tool-body">
        <ActiveMeshBar
          showRefineAction
          uploadState={meshUpload.state}
          onUploadFile={meshUpload.upload}
          onCancelUpload={meshUpload.cancel}
          onResetUpload={meshUpload.reset}
        />

        {/* Topology Type */}
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
            Topology Type
          </span>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[hsl(var(--surface-0))] border border-border">
            <button
              type="button"
              onClick={() => setPolyType('quad')}
              className={`h-8 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                polyType === 'quad'
                  ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))]'
              }`}
            >
              Pure Quads
            </button>
            <button
              type="button"
              onClick={() => setPolyType('tri')}
              className={`h-8 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                polyType === 'tri'
                  ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))]'
              }`}
            >
              Triangles
            </button>
          </div>
        </div>

        {/* Target Face Budget */}
        <div className="space-y-2.5 p-3 rounded-xl bg-[hsl(var(--surface-1))] border border-border">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[hsl(var(--muted-foreground))]">
              Target Face Budget
            </span>
            <div className="flex items-center gap-1.5 font-mono">
              <span className="text-xs font-bold text-white">
                {localPolycount.toLocaleString()}
              </span>
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-[hsl(var(--primary))]/15 text-[hsl(var(--primary))] font-semibold">
                {getBudgetTierLabel(localPolycount)}
              </span>
            </div>
          </div>

          <div className="space-y-1">
            <input
              type="range"
              aria-label="Target Face Budget"
              min={5000}
              max={200000}
              step={1000}
              value={localPolycount}
              onChange={(e) => updatePolycount(parseInt(e.target.value, 10), false)}
              onPointerUp={() => updatePolycount(localPolycount, true)}
              style={{
                background: `linear-gradient(to right, hsl(var(--primary)) 0%, hsl(var(--primary)) ${sliderPercentage}%, var(--overlay-white-10) ${sliderPercentage}%, var(--overlay-white-10) 100%)`,
              }}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer focus:outline-none accent-[hsl(var(--primary))]"
            />
            <div className="flex justify-between text-[11px] font-mono text-[hsl(var(--muted-foreground))]">
              <span>5K</span>
              <span>50K</span>
              <span>100K</span>
              <span>200K</span>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-1">
            {[
              { label: '5K', val: 5000 },
              { label: '20K', val: 20000 },
              { label: '50K', val: 50000 },
              { label: '100K', val: 100000 },
            ].map((p) => (
              <button
                key={p.val}
                type="button"
                onClick={() => updatePolycount(p.val, true)}
                className={`h-7 rounded-lg text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                  localPolycount === p.val
                    ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                    : 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-4))] hover:text-white border border-border'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <AdvancedSettingsFlyout label="Advanced Settings" open={isAdvancedOpen} onOpenChange={setIsAdvancedOpen} id="remesh-advanced">
          <div className="space-y-3">
              {/* Preserve Sharp Edges */}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
                    <span className="text-xs text-[hsl(var(--foreground))] font-medium">Preserve Sharp Edges</span>
                  </div>
                  <p className="text-[11px] text-[hsl(var(--muted-foreground))]">Maintains creases on hard surfaces</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={preserveEdges}
                  onClick={() => setPreserveEdges(!preserveEdges)}
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer flex-shrink-0 ${
                    preserveEdges ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'
                  }`}
                >
                  <div
                    className={`w-3.5 h-3.5 rounded-full transition-transform ${
                      preserveEdges ? 'translate-x-3.5 bg-[hsl(var(--background))]' : 'translate-x-0 bg-white'
                    }`}
                  />
                </button>
              </div>

              {preserveEdges && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[hsl(var(--muted-foreground))]">Feature Angle</span>
                    <span className="font-mono text-[11px] text-[hsl(var(--muted-foreground))]">{featureAngle}°</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {[30, 45, 60].map((deg) => (
                      <button
                        key={deg}
                        type="button"
                        onClick={() => setFeatureAngle(deg as 30 | 45 | 60)}
                        className={`h-7 rounded-lg text-xs font-mono font-semibold transition-colors cursor-pointer ${
                          featureAngle === deg
                            ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                            : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white'
                        }`}
                      >
                        {deg}°
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Adaptive Density */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
                <div>
                  <div className="flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
                    <span className="text-xs text-[hsl(var(--foreground))] font-medium">Adaptive Density</span>
                  </div>
                  <p className="text-[11px] text-[hsl(var(--muted-foreground))]">More faces on curves, fewer on flats</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={adaptiveDensity}
                  onClick={() => setAdaptiveDensity(!adaptiveDensity)}
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer flex-shrink-0 ${
                    adaptiveDensity ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'
                  }`}
                >
                  <div
                    className={`w-3.5 h-3.5 rounded-full transition-transform ${
                      adaptiveDensity ? 'translate-x-3.5 bg-[hsl(var(--background))]' : 'translate-x-0 bg-white'
                    }`}
                  />
                </button>
              </div>

              {/* Watertight Healing */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-border">
                <div>
                  <div className="flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-[hsl(var(--status-success))]" />
                    <span className="text-xs text-[hsl(var(--foreground))] font-medium">Watertight Healing</span>
                  </div>
                  <p className="text-[11px] text-[hsl(var(--muted-foreground))]">Guarantees manifold closed mesh</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={watertightHealing}
                  onClick={() => setWatertightHealing(!watertightHealing)}
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer flex-shrink-0 ${
                    watertightHealing ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'
                  }`}
                >
                  <div
                    className={`w-3.5 h-3.5 rounded-full transition-transform ${
                      watertightHealing ? 'translate-x-3.5 bg-[hsl(var(--background))]' : 'translate-x-0 bg-white'
                    }`}
                  />
                </button>
              </div>

              {/* Export Format */}
              <div className="space-y-1 pt-2 border-t border-border">
                <span className="text-xs text-[hsl(var(--muted-foreground))] font-medium block">Export Format</span>
                <div className="grid grid-cols-2 gap-1">
                  {(['obj', 'fbx'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setOutputFormat(fmt)}
                      className={`h-7 rounded-lg text-xs font-mono font-semibold uppercase transition-colors cursor-pointer ${
                        outputFormat === fmt
                          ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                          : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white'
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              </div>
          </div>

          {/* Model-native parameters from manifest (auto-added when YAML gains new keys) */}
          <ModelAdvancedParams
            modelDetails={triFlowDetail}
            values={modelAdvancedParams}
            onChange={(path, value) => {
              setModelAdvancedParams((prev) => setPathValue(prev, path, value));
            }}
            skipKeys={[
              'preserve_features', 'watertight', 'adaptive', 'output_format',
            ]}
          />
        </AdvancedSettingsFlyout>
      </div>

      {/* Sticky Bottom Execute / Cancel CTA */}
      <div className="p-3 pt-2.5 border-t border-border bg-[hsl(var(--surface-2))] flex-shrink-0 space-y-1.5">
        {panelState === 'tool_executing' ? (
          <div className="p-2.5 rounded-xl bg-[hsl(var(--surface-2))] border border-border space-y-2">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 min-w-0 pr-2">
                <div className="w-3.5 h-3.5 border-2 border-[hsl(var(--primary))] border-t-transparent rounded-full animate-spin flex-shrink-0" />
                <span className="font-medium text-white truncate">
                  {executionStep || 'Retopologizing mesh...'}
                </span>
              </div>
              <span className="font-mono font-semibold text-[hsl(var(--primary))] flex-shrink-0">
                {Math.round(executionProgress)}%
              </span>
            </div>

            <div className="w-full h-1.5 rounded-full bg-black/40 overflow-hidden">
              <div
                className="h-full bg-[hsl(var(--primary))] transition-[color,background-color,border-color,opacity,transform,box-shadow,width] duration-300 rounded-full"
                style={{ width: `${Math.max(4, Math.min(100, Math.round(executionProgress)))}%` }}
              />
            </div>

            <button
              type="button"
              onClick={handleCancel}
              className="w-full py-1.5 rounded-lg bg-[hsl(var(--status-danger))]/15 hover:bg-[hsl(var(--status-danger))]/25 border border-[hsl(var(--status-danger))]/30 text-[hsl(var(--status-danger))] hover:text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <HugeiconsIcon icon={Cancel} size={13} />
              <span>Cancel</span>
            </button>
          </div>
        ) : (
          <div className="space-y-1">
            <button
              type="button"
              onClick={handleRunRetopo}
              disabled={!hasValidMesh || isMeshUploading}
              className="w-full h-10 rounded-[10px] studio-cta-primary font-bold text-xs flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-55 disabled:cursor-not-allowed disabled:shadow-none"
            >
              <RefreshCw className="w-3.5 h-3.5 text-black" />
              <span>Run Neural Retopology</span>
            </button>
            <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))] px-1 font-mono">
              <span>Target: {localPolycount.toLocaleString()} {polyType === 'quad' ? 'Quads' : 'Tris'}</span>
              <span>{outputFormat.toUpperCase()}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
