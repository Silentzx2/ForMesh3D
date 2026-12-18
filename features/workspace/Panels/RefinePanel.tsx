'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  useWorkspaceAssets,
  useWorkspaceExecution,
  useWorkspaceGenerationActions,
  useWorkspaceGenerationSettings,
  useWorkspaceTool,
} from '../store/WorkspaceContext';
import { useFeatureAvailability } from '@/hooks/useFeatureAvailability';
import {
  Dices,
  RotateCw,
  Sparkles,
  StudioCube,
} from '@/components/icons/hugeicons-components';
import { toast } from "@/components/motion/animated-toast-stack";
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { ActiveMeshBar, JobProgressBar, JobProgressStage, isValidMeshAsset } from '../components';
import { ModelAdvancedParams, mergeSchemaDefaults, setPathValue } from '../components/ModelAdvancedParams';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';

export const RefinePanel: React.FC = () => {
  const { currentAsset } = useWorkspaceAssets();
  const { navigateToTool } = useWorkspaceTool();
  const { isExecuting, executionProgress, executionStep, executionStatus, activeTask, cancelExecution } =
    useWorkspaceExecution();
  const { generationSettings, setGenerationSettings } = useWorkspaceGenerationSettings();
  const { runMeshRefinement } = useWorkspaceGenerationActions();
  const { modelDetails, weightsStatus, loading: modelsLoading } = useFeatureAvailability();

  const lowDefaultsAppliedFor = useRef<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(generationSettings.image ?? null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [modelParameters, setModelParameters] = useState<Record<string, unknown>>({});
  const [seed, setSeed] = useState<number | ''>(typeof generationSettings.seed === 'number' ? generationSettings.seed : '');

  useEffect(() => {
    if (generationSettings.image && generationSettings.image !== imagePreview) {
      setImagePreview(generationSettings.image);
    }
  }, [generationSettings.image, imagePreview]);

  const refineModels = useMemo(() => {
    return Object.keys(modelDetails)
      .filter((mid) => {
        const d = modelDetails[mid];
        if (!d || d.enabled === false) return false;
        const ready = weightsStatus[mid] === true || d.weights_available === true;
        return ready && (d.model_type === 'refine' || d.feature === 'mesh_refinement');
      })
      .map((mid) => {
        const d = modelDetails[mid];
        return {
          id: mid,
          label: d?.name || d?.ui_label || mid,
          note: d?.description || 'Image-conditioned high-res geometry refinement',
          badge: d?.vram_requirement ? `${Math.round(d.vram_requirement / 1024)}GB` : '',
        };
      });
  }, [modelDetails, weightsStatus]);

  const [selectedModel, setSelectedModel] = useState<string>('');
  useEffect(() => {
    if (refineModels.length === 0) {
      if (selectedModel) setSelectedModel('');
      return;
    }
    if (!selectedModel || !refineModels.some((m) => m.id === selectedModel)) {
      setSelectedModel(refineModels[0].id);
    }
  }, [refineModels, selectedModel]);

  const selectedModelDetail = selectedModel ? modelDetails[selectedModel] : undefined;

  useEffect(() => {
    if (!selectedModel || lowDefaultsAppliedFor.current === selectedModel) return;
    if (!selectedModelDetail?.default_parameters) return;
    lowDefaultsAppliedFor.current = selectedModel;
    setModelParameters(mergeSchemaDefaults(selectedModelDetail.default_parameters ?? {}, {}));
  }, [selectedModel, selectedModelDetail]);

  const handleModelSelect = (modelId: string) => {
    setSelectedModel(modelId);
    const defaults = mergeSchemaDefaults(modelDetails[modelId]?.default_parameters ?? {}, {});
    lowDefaultsAppliedFor.current = modelId;
    setModelParameters(defaults);
    setIsSettingsOpen(false);
  };

  const hasValidMesh = isValidMeshAsset(currentAsset);
  const hasImage = Boolean(imagePreview || generationSettings.image);
  const canRefine = hasValidMesh && hasImage && Boolean(selectedModel);
  const isFailed = executionStatus === 'failed' || executionStatus === 'interrupted';

  const handleRefine = async () => {
    if (!canRefine) return;
    await runMeshRefinement({
      imageUrl: imagePreview || generationSettings.image,
      imageFileId: generationSettings.imageFileId,
      modelPreference: selectedModel,
      modelParameters,
      seed: typeof seed === 'number' ? seed : undefined,
    });
  };

  const handleCancel = async () => {
    try {
      await cancelExecution();
      toast.info('Refinement cancelled');
    } catch (err: any) {
      toast.error(`Cancel failed: ${err?.message || 'Unknown error'}`);
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden">
      {/* 1. Header */}
      <div className="flex items-center justify-between py-3 px-3.5 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-[hsl(var(--primary))]/15 flex items-center justify-center text-[hsl(var(--primary))]">
            <Sparkles className="w-4 h-4" />
          </div>
          <h2 className="text-[13px] font-semibold text-[hsl(var(--foreground))] tracking-[-0.01em] truncate">Refine Geometry</h2>
        </div>
        <SimpleTooltip label="Switch back to Generate (/workspace/generate)">
          <button
            type="button"
            onClick={() => navigateToTool('model')}
            className="h-6 px-2 rounded-full bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-border text-[10px] font-semibold text-[hsl(var(--foreground))] flex items-center gap-1 transition-colors cursor-pointer"
          >
            <StudioCube className="w-3 h-3 text-[hsl(var(--primary))]" />
            <span>Generate</span>
          </button>
        </SimpleTooltip>
      </div>

      {/* Fixed tool body */}
      <div className="flex-1 overflow-hidden p-2 flex flex-col min-h-0 workspace-tool-body">
        {/* 3. Parameter Deck */}
        <div className="pt-2.5 space-y-2.5 flex-1 flex flex-col min-h-0">
          {/* Advanced settings flyout */}
          <AdvancedSettingsFlyout
            label="Hi3D Refinement Settings"
            open={isSettingsOpen}
            onOpenChange={setIsSettingsOpen}
            id="refine-advanced-flyout"
          >
            <ModelAdvancedParams
              modelDetails={selectedModelDetail}
              values={modelParameters}
              onChange={(path, value) => setModelParameters((prev) => setPathValue(prev, path, value))}
            />
          </AdvancedSettingsFlyout>

          {/* Seed */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-wider">Seed</span>
              {seed !== '' && (
                <button
                  type="button"
                  onClick={() => {
                    setSeed('');
                    setGenerationSettings((prev) => ({ ...prev, seed: undefined }));
                  }}
                  className="text-[9px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors cursor-pointer"
                >
                  Reset to Random
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[hsl(var(--surface-1))] border border-[var(--overlay-white-14)] hover:border-[hsl(var(--primary))]/45 focus-within:border-[hsl(var(--primary))]/60 transition-colors">
              <div className="relative flex-1 flex items-center min-w-0">
                <Dices className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))] ml-2 mr-1 flex-shrink-0" />
                <input
                  id="refine-seed-input"
                  name="seed"
                  type="number"
                  aria-label="Refinement seed"
                  placeholder="Random (or 123456)"
                  value={seed}
                  onChange={(e) => {
                    const val = e.target.value === '' ? '' : Math.max(0, Number(e.target.value));
                    setSeed(val);
                    setGenerationSettings((prev) => ({ ...prev, seed: typeof val === 'number' ? val : undefined }));
                  }}
                  className="w-full bg-transparent text-xs text-white placeholder:text-[hsl(var(--muted-foreground))] focus:outline-none font-mono py-1 pr-2 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  const newSeed = Math.floor(Math.random() * 900000) + 100000;
                  setSeed(newSeed);
                  setGenerationSettings((prev) => ({ ...prev, seed: newSeed }));
                  toast.info(`New random seed: ${newSeed}`);
                }}
                className="flex-shrink-0 px-2.5 py-1 rounded-lg bg-[hsl(var(--surface-3))] hover:bg-[hsl(var(--surface-4))] text-foreground text-[11px] font-semibold transition-[transform,background-color] cursor-pointer flex items-center gap-1 border border-[hsl(var(--border))] active:scale-95"
              >
                <SimpleTooltip label="Generate new random seed">
                  <RotateCw className="w-2.5 h-2.5" />
                  <span>New</span>
                </SimpleTooltip>
              </button>
            </div>
          </div>

          {/* AI Model section */}
          <div className="mt-auto border-t border-[hsl(var(--border))] pt-2 space-y-1.5">
            <label className="text-[11px] font-semibold text-[hsl(var(--muted-foreground))] block">AI Model</label>

            <div className="relative">
              <select
                aria-label="Refinement model"
                value={selectedModel}
                onChange={(e) => handleModelSelect(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl bg-[hsl(var(--surface-1))] border border-[var(--overlay-white-14)] hover:bg-[hsl(var(--surface-2))] hover:border-[hsl(var(--primary))]/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--primary))]/50 text-left transition-colors duration-200 cursor-pointer"
              >
                {refineModels.length === 0 ? (
                  <option disabled>
                    {modelsLoading ? 'Checking weights...' : 'No weights installed'}
                  </option>
                ) : (
                  refineModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} {m.badge && `(${m.badge})`}
                    </option>
                  ))
                )}
              </select>
              {refineModels.length === 0 && (
                <p className="text-[11px] text-[hsl(var(--status-warning))]/90 text-center mt-1">
                  Hi3D weights not detected in pretrained/ (Hi3D, dinov2-large, clip-vit-large-patch14).
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 4. Bottom Action CTA & Execution Progress */}
      <div className="p-3 pt-2 bg-[hsl(var(--surface-2))] flex-shrink-0 space-y-2">
        {isExecuting && (
          <div className="p-3 rounded-2xl bg-[hsl(var(--surface-1))] border border-[hsl(var(--primary))]/30 shadow-xl space-y-2 animate-in fade-in">
            <p className="text-[11px] font-semibold text-[hsl(var(--foreground))]">Output: Refined 3D geometry</p>
            <JobProgressStage
              label={executionStatus === 'queued' ? 'Queued' : (activeTask?.stage || 'Refining').replace(/[_-]+/g, ' ')}
              status={executionStatus === 'completed' ? 'completed' : isFailed ? 'error' : 'loading'}
            />
            <JobProgressBar
              progress={executionStatus === 'queued' ? null : executionProgress}
              queuePosition={activeTask?.queuePosition}
              totalPending={activeTask?.totalPending}
              label={executionStatus === 'queued' ? 'Waiting for a worker' : executionStep || 'Refining geometry...'}
              status={executionStatus === 'queued' ? 'queued' : executionStatus === 'completed' ? 'completed' : isFailed ? 'error' : 'loading'}
            />
          </div>
        )}

        {isExecuting ? (
          <button
            type="button"
            onClick={handleCancel}
            className="w-full h-10 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-[transform,background-color] cursor-pointer bg-[hsl(var(--status-danger))]/80 border border-border hover:bg-[hsl(var(--status-danger))] text-white shadow-lg shadow-[hsl(var(--status-danger))/0.3]/30 active:scale-[0.98]"
          >
            <SimpleTooltip label="Cancel the in-flight refinement">
              <span>Cancel Refinement</span>
            </SimpleTooltip>
          </button>
        ) : (
          <SimpleTooltip
            side="top"
            label={
              !hasValidMesh
                ? 'Select or upload a coarse 3D mesh first'
                : !hasImage
                  ? 'Upload a reference image to condition refinement'
                  : !selectedModel
                    ? 'Hi3D weights not detected in pretrained/'
                    : isFailed
                      ? 'Retry geometry refinement'
                      : 'Refine active coarse mesh with Hi3D'
            }
          >
            <button
              type="button"
              disabled={!canRefine}
              onClick={() => void handleRefine()}
              className={`w-full h-10 rounded-[10px] font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
                isFailed ? 'bg-[hsl(var(--status-warning))] hover:bg-[hsl(var(--status-warning))] text-black' : 'studio-cta-primary'
              }`}
            >
              {isFailed ? <RotateCw className="w-4 h-4 text-black" /> : <Sparkles className="w-4 h-4 fill-current text-black" />}
              <span>{isFailed ? 'Retry Refinement' : 'Refine Geometry'}</span>
            </button>
          </SimpleTooltip>
        )}
      </div>
    </div>
  );
};
