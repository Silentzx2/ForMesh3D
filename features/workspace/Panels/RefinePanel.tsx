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
import { getApiClient } from '@/services/apiClient';
import { useMeshAssetUpload } from '@/hooks/useMeshAssetUpload';
import {
  Dices,
  Edit2,
  ImageIcon,
  RotateCw,
  Sparkles,
  StudioCube,
  Trash2,
} from '@/components/icons/hugeicons-components';
import { toast } from 'sonner';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { ActiveMeshBar, JobProgressBar, JobProgressStage, isValidMeshAsset } from '../components';
import { ModelAdvancedParams, buildLowDefaults, setPathValue } from '../components/ModelAdvancedParams';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';

export const RefinePanel: React.FC = () => {
  const { currentAsset } = useWorkspaceAssets();
  const { navigateToTool } = useWorkspaceTool();
  const { isExecuting, executionProgress, executionStep, executionStatus, activeTask, cancelExecution } =
    useWorkspaceExecution();
  const { generationSettings, setGenerationSettings } = useWorkspaceGenerationSettings();
  const { runMeshRefinement } = useWorkspaceGenerationActions();
  const { modelDetails, weightsStatus, loading: modelsLoading } = useFeatureAvailability();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const lowDefaultsAppliedFor = useRef<string | null>(null);
  const uploadSeqRef = useRef(0);
  const dragCounterRef = useRef(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const [imagePreview, setImagePreview] = useState<string | null>(generationSettings.image ?? null);
  const [isUploadingImg, setIsUploadingImg] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [modelParameters, setModelParameters] = useState<Record<string, unknown>>({});
  const [seed, setSeed] = useState<number | ''>(typeof generationSettings.seed === 'number' ? generationSettings.seed : '');
  const { state: meshUploadState, upload: uploadMesh } = useMeshAssetUpload();
  const isMeshUploading = meshUploadState.status === 'uploading' || meshUploadState.status === 'verifying';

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
    setModelParameters(buildLowDefaults(selectedModelDetail));
  }, [selectedModel, selectedModelDetail]);

  const handleImageFile = async (file: File) => {
    if (file.size > 20 * 1024 * 1024) {
      toast.error('Image exceeds 20MB limit');
      return;
    }
    const seq = ++uploadSeqRef.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (uploadSeqRef.current !== seq) return;
      const result = reader.result as string;
      setImagePreview(result);
      setGenerationSettings((prev) => ({ ...prev, image: result }));
    };
    reader.readAsDataURL(file);

    setIsUploadingImg(true);
    try {
      const res = await getApiClient().uploadImageFile(file);
      if (uploadSeqRef.current !== seq) return;
      setGenerationSettings((prev) => ({ ...prev, imageFileId: res.file_id }));
      toast.success(`Reference image ready: ${file.name}`);
    } catch (err: any) {
      if (uploadSeqRef.current === seq) {
        toast.error(`Image upload failed: ${err?.message || 'Unknown error'}`);
      }
    } finally {
      if (uploadSeqRef.current === seq) {
        setIsUploadingImg(false);
      }
    }
  };

  const isMeshFile = (file: File) => {
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    return ['.glb', '.gltf', '.obj', '.fbx', '.stl', '.ply'].includes(ext);
  };

  const isImageFile = (file: File) => {
    return (
      file.type.startsWith('image/') ||
      ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.svg'].some((ext) =>
        file.name.toLowerCase().endsWith(ext)
      )
    );
  };

  const detectDraggedFileType = (e: React.DragEvent): 'image' | 'mesh' | null => {
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      for (let i = 0; i < e.dataTransfer.files.length; i++) {
        const file = e.dataTransfer.files[i];
        if (isMeshFile(file)) return 'mesh';
        if (isImageFile(file)) return 'image';
      }
    }
    return null;
  };

  const handleCardDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
    const detected = detectDraggedFileType(e);
  };

  const handleCardDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    handleCardDragOver(e);
  };

  const handleCardDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related) || dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragOver(false);
    }
  };

  const handleUnifiedDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragOver(false);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    if (isMeshFile(file)) {
      await uploadMesh(file);
      return;
    }
    if (isImageFile(file)) {
      void handleImageFile(file);
      return;
    }
  };

  const hasValidMesh = isValidMeshAsset(currentAsset);
  const hasImage = Boolean(imagePreview || generationSettings.image);
  const canRefine = hasValidMesh && hasImage && Boolean(selectedModel) && !isUploadingImg;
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

  return (
    <div className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden">
      <div className="flex items-center justify-between p-3 pb-2 flex-shrink-0">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[hsl(var(--primary))]" />
          <h2 className="text-xs font-medium text-[hsl(var(--foreground))]">Refine Geometry</h2>
        </div>
        <SimpleTooltip label="Switch back to Generate (/workspace/generate)">
          <button
            type="button"
            onClick={() => navigateToTool('model')}
            className="h-6 px-2 rounded-full bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[10px] font-semibold text-zinc-200 flex items-center gap-1 transition-colors cursor-pointer"
          >
            <StudioCube className="w-3 h-3 text-[hsl(var(--primary))]" />
            <span>Generate</span>
          </button>
        </SimpleTooltip>
      </div>

      <div
        className="flex-1 overflow-y-auto p-2.5 space-y-2.5 min-h-0 workspace-tool-body"
        onDragOver={handleCardDragOver}
        onDragEnter={handleCardDragEnter}
        onDragLeave={handleCardDragLeave}
        onDrop={handleUnifiedDrop}
      >
        <ActiveMeshBar />

        <input
          ref={fileInputRef}
          type="file"
          aria-label="Upload reference image for refinement"
          accept="image/png,image/jpeg,image/webp,image/*"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleImageFile(f);
            if (fileInputRef.current) fileInputRef.current.value = '';
          }}
          className="hidden"
        />

        {hasImage ? (
          <div className="relative w-full h-[150px] rounded-xl overflow-hidden bg-[hsl(var(--surface-0))] border border-[hsl(var(--border))] flex items-center justify-center group/preview">
            <img
              src={imagePreview || generationSettings.image || ''}
              alt="Reference concept"
              className="max-h-[146px] w-auto max-w-full object-contain"
            />
            <button
              type="button"
              onClick={() => {
                ++uploadSeqRef.current;
                setIsUploadingImg(false);
                setImagePreview(null);
                setGenerationSettings((prev) => ({ ...prev, image: null, imageFileId: null }));
              }}
              aria-label="Remove reference image"
              className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/75 hover:bg-black text-white flex items-center justify-center border border-white/10 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="absolute bottom-2 right-2 h-7 px-2.5 rounded-full bg-[hsl(var(--surface-2))]/90 hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Edit2 className="w-3 h-3" />
              <span>Replace</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full h-[130px] rounded-xl border border-dashed border-white/20 hover:bg-white/[0.05] bg-black/35 flex flex-col items-center justify-center gap-1 text-center p-3 cursor-pointer transition-colors"
          >
            <ImageIcon className="w-6 h-6 text-zinc-300" />
            <span className="text-xs font-semibold text-white">Upload Reference Image</span>
            <span className="text-[10px] text-zinc-400 font-mono">PNG, JPG, WEBP · Condition Hi3D</span>
          </button>
        )}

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

        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[hsl(var(--surface-1))] border border-white/[0.08]">
          <span className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
            <Dices className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
            <span>Seed</span>
          </span>
          <input
            type="number"
            min={0}
            placeholder="Random"
            value={seed}
            onChange={(e) => {
              const val = e.target.value === '' ? '' : Math.max(0, Number(e.target.value));
              setSeed(val);
              setGenerationSettings((prev) => ({ ...prev, seed: typeof val === 'number' ? val : undefined }));
            }}
            className="w-24 h-7 px-2 rounded-lg bg-[hsl(var(--surface-0))] border border-white/10 text-xs font-mono text-right text-white focus:outline-none focus:ring-1 focus:ring-[hsl(var(--primary))]"
          />
        </div>

        <div className="p-2.5 rounded-xl bg-[hsl(var(--surface-1))] border border-white/[0.08] space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-zinc-400 font-medium">Model</span>
            <span className="text-[10px] font-mono text-zinc-400">
              {modelsLoading ? 'Loading...' : refineModels[0]?.badge || 'Hi3D'}
            </span>
          </div>
          {refineModels.length > 0 ? (
            <select
              aria-label="Refinement model"
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="w-full h-8 px-2 rounded-lg bg-[hsl(var(--surface-0))] border border-white/10 text-xs font-semibold text-white"
            >
              {refineModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          ) : (
            <p className="text-[11px] text-amber-300/90">
              Hi3D weights not detected in pretrained/ (Hi3D, dinov2-large, clip-vit-large-patch14).
            </p>
          )}
        </div>
      </div>

      <div className="p-3 pt-2 bg-[hsl(var(--surface-2))] flex-shrink-0 space-y-2">
        {isExecuting && (
          <div className="p-3 rounded-2xl bg-[hsl(var(--surface-1))] border border-[hsl(var(--primary))]/30 space-y-2">
            <p className="text-[11px] font-semibold text-zinc-100">Output: Refined 3D geometry</p>
            <JobProgressStage
              label={executionStatus === 'queued' ? 'Queued' : (activeTask?.stage || 'Refining').replace(/[_-]+/g, ' ')}
              status={executionStatus === 'completed' ? 'completed' : isFailed ? 'error' : 'loading'}
            />
            <JobProgressBar
              progress={executionStatus === 'queued' ? null : executionProgress}
              queuePosition={activeTask?.queuePosition}
              totalPending={activeTask?.totalPending}
              label={executionStep || 'Refining geometry...'}
              status={executionStatus === 'queued' ? 'queued' : executionStatus === 'completed' ? 'completed' : isFailed ? 'error' : 'loading'}
            />
          </div>
        )}

        {isExecuting ? (
          <button
            type="button"
            onClick={() => void cancelExecution()}
            className="w-full h-10 rounded-xl font-bold text-xs bg-rose-600/80 hover:bg-rose-600 text-white cursor-pointer"
          >
            Cancel Refinement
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
              className={`w-full h-10 rounded-[25px] font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
                isFailed ? 'bg-amber-500 hover:bg-amber-400 text-black' : 'studio-cta-primary'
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
