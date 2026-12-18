'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  useWorkspaceExecution,
  useWorkspaceAssets,
  useWorkspaceGenerationActions,
} from '../store/WorkspaceContext';
import { useFeatureAvailability } from '@/hooks/useFeatureAvailability';
import {
  ChevronDown,
  Cpu,
  Sparkles,
  StudioBone,
} from '@/components/icons/hugeicons-components';
import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel, InformationCircleIcon } from '@hugeicons/core-free-icons';
import { toast } from "@/components/motion/animated-toast-stack";
import { useMeshAssetUpload } from '@/hooks/useMeshAssetUpload';
import {
  ActiveMeshBar,
  isValidMeshAsset,
  deriveDownstreamToolState,
} from '../components';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';
import { ModelAdvancedParams, setPathValue } from '../components/ModelAdvancedParams';

export const RiggingPanel: React.FC = () => {
  const {
    isExecuting,
    executionStatus,
    executionProgress,
    executionStep,
    cancelExecution,
  } = useWorkspaceExecution();
  const { currentAsset } = useWorkspaceAssets();
  const { runAutoRigging } = useWorkspaceGenerationActions();

  const meshUpload = useMeshAssetUpload();
  const isMeshUploading =
    meshUpload.state.status === 'uploading' || meshUpload.state.status === 'verifying';

  const { modelDetails, weightsStatus, getModelsForFeature, loading: modelsLoading } = useFeatureAvailability();
  const rigModels = useMemo(() => {
    const fromApi = getModelsForFeature('auto_rig');
    const pool = Array.from(new Set([...fromApi, 'unirig_auto_rigging', 'skintokens_auto_rigging']));
    const ready = pool.filter((mid) => weightsStatus[mid] === true || modelDetails[mid]?.weights_available === true);
    const list = ready.length > 0 ? ready : pool;
    return list.map((mid) => {
      const detail = modelDetails[mid];
      const fallbackName = mid === 'unirig_auto_rigging' ? 'UniRig' : mid === 'skintokens_auto_rigging' ? 'SkinTokens' : mid;
      const fallbackBadge = mid === 'unirig_auto_rigging' ? '8GB VRAM' : mid === 'skintokens_auto_rigging' ? '14GB VRAM' : '';
      return {
        id: mid,
        label: detail?.name || detail?.ui_label || detail?.model_name || fallbackName,
        badge: detail?.ui_badge || (detail?.vram_requirement ? `${Math.round(detail.vram_requirement / 1024)}GB VRAM` : fallbackBadge),
      };
    });
  }, [getModelsForFeature, modelDetails, weightsStatus]);

  // Rigging model selection & parameters
  const [selectedModel, setSelectedModel] = useState<string>('unirig_auto_rigging');
  const selectedModelDetail = modelDetails[selectedModel];
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState<boolean>(false);
  const modelDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (rigModels.length > 0 && !rigModels.some((m) => m.id === selectedModel)) {
      setSelectedModel(rigModels[0].id);
    }
  }, [rigModels, selectedModel]);

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, []);

  const [facesTargetCount, setFacesTargetCount] = useState<number>(50000);
  const [useSkeleton, setUseSkeleton] = useState<boolean>(false);
  const [useTransfer, setUseTransfer] = useState<boolean>(true);
  const [usePostprocess, setUsePostprocess] = useState<boolean>(false);
  const [temperature, setTemperature] = useState<number>(1.0);
  const [topK, setTopK] = useState<number>(5);
  const [topP, setTopP] = useState<number>(0.95);
  const [repetitionPenalty, setRepetitionPenalty] = useState<number>(2.0);
  const [numBeams, setNumBeams] = useState<number>(10);

  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [modelAdvancedParams, setModelAdvancedParams] = useState<Record<string, unknown>>({});

  const hasValidMesh = useMemo(() => isValidMeshAsset(currentAsset), [currentAsset]);
  const panelState = deriveDownstreamToolState({
    hasValidMesh,
    isUploading: isMeshUploading,
    executionStatus,
    isExecuting,
  });

  const handleAutoRig = async () => {
    if (!hasValidMesh) {
      toast.error('Please select or upload a 3D mesh first');
      return;
    }
    try {
      const inlineParams =
        selectedModel === 'unirig_auto_rigging'
          ? { faces_target_count: facesTargetCount }
          : {
              top_k: topK,
              top_p: topP,
              temperature,
              repetition_penalty: repetitionPenalty,
              num_beams: numBeams,
              use_skeleton: useSkeleton,
              use_transfer: useTransfer,
              use_postprocess: usePostprocess,
            };
      await runAutoRigging({
        skeletonTemplate: 'humanoid',
        exportFormat: 'glb',
        modelPreference: selectedModel,
        modelParameters: { ...inlineParams, ...modelAdvancedParams },
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast.error('Auto-rigging error', { description: msg });
    }
  };

  const handleCancel = async () => {
    try {
      await cancelExecution();
      toast.info('Auto-rigging cancelled');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast.error(`Cancel failed: ${msg}`);
    }
  };

  return (
    <div
      data-panel-state={panelState}
      className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between py-3 px-3.5 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-[hsl(var(--primary))]/15 flex items-center justify-center text-[hsl(var(--primary))]">
            <StudioBone className="w-4 h-4" />
          </div>
          <h2 className="text-[13px] font-semibold text-[hsl(var(--foreground))] tracking-[-0.01em] truncate">
            3D Rigging
          </h2>
        </div>
        <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] border border-border">
          GLB
        </span>
      </div>

      {/* Scrollable Tool Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0 workspace-tool-body">
        {/* Compact Active-Mesh Strip */}
        <ActiveMeshBar
          uploadState={meshUpload.state}
          onUploadFile={meshUpload.upload}
          onCancelUpload={meshUpload.cancel}
          onResetUpload={meshUpload.reset}
        />

        {/* AI Model Selector Dropdown */}
        <div className="space-y-1.5" ref={modelDropdownRef}>
          <div className="space-y-1 relative">
            <label className="text-xs font-medium text-[hsl(var(--muted-foreground))] block">
              AI Model
            </label>
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={isModelDropdownOpen}
              aria-label="Select AI Model"
              onClick={() => setIsModelDropdownOpen((prev) => !prev)}
              className="w-full h-8 px-2.5 rounded-xl bg-[hsl(var(--surface-1))] border border-[var(--overlay-white-14)] hover:bg-[hsl(var(--surface-2))] hover:border-[hsl(var(--primary))]/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--primary))]/50 flex items-center justify-between text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Cpu className="w-3.5 h-3.5 text-[hsl(var(--primary))] flex-shrink-0" />
                <span className="text-xs font-medium text-[hsl(var(--foreground))] truncate">
                  {modelsLoading && rigModels.length === 0
                    ? 'Checking weights...'
                    : (rigModels.find((m) => m.id === selectedModel)?.label || rigModels[0]?.label || 'Select Model')}
                </span>
              </div>
              <ChevronDown
                className={`w-3.5 h-3.5 text-[hsl(var(--muted-foreground))] flex-shrink-0 transition-transform ${
                  isModelDropdownOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {isModelDropdownOpen && (
              <div
                role="listbox"
                aria-label="Available rigging models"
                className="absolute top-full mt-1 left-0 right-0 rounded-xl bg-[hsl(var(--surface-2))] border border-border shadow-2xl p-1 z-40 space-y-0.5 max-h-52 overflow-y-auto"
              >
                {rigModels.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="option"
                    aria-selected={selectedModel === m.id}
                    onClick={() => {
                      setSelectedModel(m.id);
                      setIsModelDropdownOpen(false);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer flex items-center justify-between ${
                      selectedModel === m.id
                        ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))] font-semibold'
                        : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))]'
                    }`}
                  >
                    <span className="truncate pr-2">{m.label}</span>
                    {m.badge && (
                      <span className="text-[11px] font-mono opacity-80 flex-shrink-0">{m.badge}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Informational T/A-pose guidance only */}
          <div className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-[hsl(var(--surface-1))] border border-border text-[11px] text-[hsl(var(--muted-foreground))]">
            <HugeiconsIcon icon={InformationCircleIcon} size={14} className="text-[hsl(var(--muted-foreground))] flex-shrink-0" />
            <span>Use a T- or A-pose mesh for best rigging results.</span>
          </div>
        </div>

        {/* Model Parameters */}
        <AdvancedSettingsFlyout label={selectedModel === 'unirig_auto_rigging' ? 'UniRig Settings' : 'SkinTokens Settings'} open={isSettingsOpen} onOpenChange={setIsSettingsOpen} id="rigging-advanced">
          <div className="space-y-3">
            {selectedModel === 'unirig_auto_rigging' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="rig-faces-target" className="text-[hsl(var(--muted-foreground))]">
                    Target Face Count
                  </label>
                  <span className="font-mono text-[11px] text-[hsl(var(--foreground))] font-semibold">
                    {facesTargetCount.toLocaleString()}
                  </span>
                </div>
                <input
                  id="rig-faces-target"
                  type="range"
                  min={5000}
                  max={100000}
                  step={5000}
                  value={facesTargetCount}
                  onChange={(e) => setFacesTargetCount(parseInt(e.target.value, 10))}
                  className="w-full h-1.5 rounded-full appearance-none bg-[hsl(var(--surface-2))] cursor-pointer accent-[hsl(var(--primary))]"
                />
              </div>
            )}

            {selectedModel === 'skintokens_auto_rigging' && (
              <div className="space-y-3">
              {/* Sampling Temperature */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="rig-temperature" className="text-[hsl(var(--muted-foreground))]">
                    Temperature
                  </label>
                  <span className="font-mono text-[11px] text-[hsl(var(--foreground))] font-semibold">
                    {temperature.toFixed(2)}
                  </span>
                </div>
                <input
                  id="rig-temperature"
                  type="range"
                  min={0.01}
                  max={2.0}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(parseFloat(e.target.value))}
                  className="w-full h-1.5 rounded-full appearance-none bg-[hsl(var(--surface-2))] cursor-pointer accent-[hsl(var(--primary))]"
                />
              </div>

              {/* Top-P */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="rig-top-p" className="text-[hsl(var(--muted-foreground))]">
                    Top-P
                  </label>
                  <span className="font-mono text-[11px] text-[hsl(var(--foreground))] font-semibold">
                    {topP.toFixed(2)}
                  </span>
                </div>
                <input
                  id="rig-top-p"
                  type="range"
                  min={0.0}
                  max={1.0}
                  step={0.05}
                  value={topP}
                  onChange={(e) => setTopP(parseFloat(e.target.value))}
                  className="w-full h-1.5 rounded-full appearance-none bg-[hsl(var(--surface-2))] cursor-pointer accent-[hsl(var(--primary))]"
                />
              </div>

              {/* Repetition Penalty */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="rig-rep-penalty" className="text-[hsl(var(--muted-foreground))]">
                    Repetition Penalty
                  </label>
                  <span className="font-mono text-[11px] text-[hsl(var(--foreground))] font-semibold">
                    {repetitionPenalty.toFixed(1)}
                  </span>
                </div>
                <input
                  id="rig-rep-penalty"
                  type="range"
                  min={1.0}
                  max={5.0}
                  step={0.1}
                  value={repetitionPenalty}
                  onChange={(e) => setRepetitionPenalty(parseFloat(e.target.value))}
                  className="w-full h-1.5 rounded-full appearance-none bg-[hsl(var(--surface-2))] cursor-pointer accent-[hsl(var(--primary))]"
                />
              </div>

              {/* Top-K & Num Beams */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <span className="text-[11px] text-[hsl(var(--muted-foreground))] block">
                    Top-K (<span className="font-mono">{topK}</span>)
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    {[3, 5, 10].map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setTopK(k)}
                        className={`h-7 rounded-md text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                          topK === k
                            ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                            : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white'
                        }`}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="text-[11px] text-[hsl(var(--muted-foreground))] block">
                    Beams (<span className="font-mono">{numBeams}</span>)
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    {[5, 10, 15].map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => setNumBeams(b)}
                        className={`h-7 rounded-md text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                          numBeams === b
                            ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                            : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white'
                        }`}
                      >
                        {b}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Boolean Toggles */}
              <div className="space-y-2 pt-1 border-t border-border">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs text-[hsl(var(--foreground))] font-medium block">Use Existing Skeleton</span>
                    <span className="text-[11px] text-[hsl(var(--muted-foreground))]">Keep source mesh skeleton if present</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={useSkeleton}
                    onClick={() => setUseSkeleton((v) => !v)}
                    className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer flex-shrink-0 ${
                      useSkeleton ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'
                    }`}
                  >
                    <div
                      className={`w-3.5 h-3.5 rounded-full transition-transform ${
                        useSkeleton ? 'translate-x-3.5 bg-[hsl(var(--background))]' : 'translate-x-0 bg-white'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs text-[hsl(var(--foreground))] font-medium block">Texture &amp; Scale Transfer</span>
                    <span className="text-[11px] text-[hsl(var(--muted-foreground))]">Preserve original textures and scale</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={useTransfer}
                    onClick={() => setUseTransfer((v) => !v)}
                    className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer flex-shrink-0 ${
                      useTransfer ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'
                    }`}
                  >
                    <div
                      className={`w-3.5 h-3.5 rounded-full transition-transform ${
                        useTransfer ? 'translate-x-3.5 bg-[hsl(var(--background))]' : 'translate-x-0 bg-white'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-xs text-[hsl(var(--foreground))] font-medium block">Voxel Skin Postprocess</span>
                    <span className="text-[11px] text-[hsl(var(--muted-foreground))]">Refine volumetric skinning weights</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={usePostprocess}
                    onClick={() => setUsePostprocess((v) => !v)}
                    className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer flex-shrink-0 ${
                      usePostprocess ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'
                    }`}
                  >
                    <div
                      className={`w-3.5 h-3.5 rounded-full transition-transform ${
                        usePostprocess ? 'translate-x-3.5 bg-[hsl(var(--background))]' : 'translate-x-0 bg-white'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </div>
          )}
          </div>

          {/* Model-native parameters from manifest (auto-added when YAML gains new keys) */}
          <ModelAdvancedParams
            modelDetails={selectedModelDetail}
            values={modelAdvancedParams}
            onChange={(path, value) => {
              setModelAdvancedParams((prev) => setPathValue(prev, path, value));
            }}
            skipKeys={[
              'faces_target_count',
              'top_k', 'top_p', 'temperature', 'repetition_penalty',
              'num_beams', 'use_skeleton', 'use_transfer', 'use_postprocess',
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
                  {executionStep || 'Auto-rigging character...'}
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
              onClick={handleAutoRig}
              disabled={!hasValidMesh || isMeshUploading}
              className="w-full h-10 rounded-[10px] studio-cta-primary font-bold text-xs flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-55 disabled:cursor-not-allowed disabled:shadow-none"
            >
              <Sparkles className="w-3.5 h-3.5 text-black" />
              <span>Auto-Rig Character</span>
            </button>
            <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))] px-1 font-mono">
              <span>{selectedModel === 'unirig_auto_rigging' ? 'UniRig · Humanoid' : 'SkinTokens · Humanoid'}</span>
              <span>Output: GLB</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
