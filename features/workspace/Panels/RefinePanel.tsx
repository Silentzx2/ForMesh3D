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
  Box,
} from '@/components/icons/hugeicons-components';
import { toast } from 'sonner';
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

  const fileInputRef = useRef<HTMLInputElement>(null);
  const meshInputRef = useRef<HTMLInputElement>(null);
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

  // Clear sticky drag glow on global window dragend / drop
  useEffect(() => {
    const handleGlobalDragEnd = () => {
      dragCounterRef.current = 0;
      setIsDragOver(false);
    };
    window.addEventListener('dragend', handleGlobalDragEnd);
    window.addEventListener('drop', handleGlobalDragEnd);
    return () => {
      window.removeEventListener('dragend', handleGlobalDragEnd);
      window.removeEventListener('drop', handleGlobalDragEnd);
    };
  }, []);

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
    detectDraggedFileType(e);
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

  const handleRemoveImage = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setImagePreview(null);
    setGenerationSettings((prev) => ({ ...prev, image: null, imageFileId: undefined }));
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleModelSelect = (modelId: string) => {
    setSelectedModel(modelId);
    const defaults = mergeSchemaDefaults(modelDetails[modelId]?.default_parameters ?? {}, {});
    lowDefaultsAppliedFor.current = modelId;
    setModelParameters(defaults);
    setIsSettingsOpen(false);
  };

  const hasValidMesh = isValidMeshAsset(currentAsset);
  const hasImage = Boolean(imagePreview || generationSettings.image);
  const canRefine = hasValidMesh && hasImage && Boolean(selectedModel) && !isUploadingImg && !isMeshUploading;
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
        {/* Upload inputs */}
        <input
          id="refine-image-upload"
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
        <input
          id="refine-mesh-upload"
          ref={meshInputRef}
          type="file"
          aria-label="Upload coarse 3D mesh"
          accept=".glb,.gltf,.obj,.fbx,.stl,.ply,image/png,image/jpeg,image/webp,image/*"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              if (isMeshFile(f)) {
                void uploadMesh(f);
              } else if (isImageFile(f)) {
                void handleImageFile(f);
              }
            }
            if (meshInputRef.current) meshInputRef.current.value = '';
          }}
          className="hidden"
        />

        {/* 2. Studio Input Card */}
        <div
          className={`p-3 rounded-2xl border transition-[border-color,background-color,box-shadow] duration-300 space-y-2.5 flex-shrink-0 ${
            isDragOver
              ? 'border-[hsl(var(--primary))] ring-1 ring-[hsl(var(--primary))]/40 bg-[hsl(var(--primary))]/25 shadow-[0_0_16px_hsl(var(--primary)/0.35)]'
              : 'border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/20 shadow-[0_0_10px_0_hsl(var(--primary)/0.22)]'
          }`}
          onDragOver={handleCardDragOver}
          onDragEnter={handleCardDragEnter}
          onDragLeave={handleCardDragLeave}
          onDrop={handleUnifiedDrop}
        >
          {/* Image dropzone */}
          {imagePreview || generationSettings.image ? (
            <div className="relative w-full h-[150px] rounded-xl overflow-hidden bg-[hsl(var(--surface-0))] border border-[hsl(var(--border))] flex items-center justify-center group/preview">
              <img
                src={imagePreview || generationSettings.image || ''}
                alt="Reference concept"
                className="max-h-[146px] w-auto max-w-full object-contain"
              />
              <button
                type="button"
                onClick={handleRemoveImage}
                aria-label="Remove reference image"
                className="absolute top-2 right-2 w-7 h-7 rounded-full bg-[hsl(var(--surface-3))] hover:bg-black text-white flex items-center justify-center border border-border cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="absolute bottom-2 right-2 h-7 px-2.5 rounded-full bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Edit2 className="w-3 h-3" />
                <span>Replace</span>
              </button>
            </div>
          ) : (
            <div
              role="button"
              tabIndex={0}
              aria-label="Upload reference image"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={handleCardDragOver}
              onDragEnter={handleCardDragEnter}
              onDragLeave={handleCardDragLeave}
              onDrop={handleUnifiedDrop}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`relative group w-full h-[140px] workspace-upload-dropzone rounded-xl border border-dashed transition-colors p-2 flex flex-col items-center justify-center cursor-pointer ${
                isDragOver
                  ? 'border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10'
                  : 'border-border hover:bg-[hsl(var(--surface-1))] bg-black/40'
              }`}
            >
              <div className="w-full flex justify-end">
                <SimpleTooltip label="Image prompt tips">
                  <span className="p-0.5 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--primary))] transition-colors" />
                </SimpleTooltip>
              </div>
              <div className="flex flex-col items-center text-center -mt-2">
                <ImageIcon
                  className={`w-7 h-7 mb-1 transition-[transform,color] ${
                    isDragOver ? 'text-[hsl(var(--primary))] scale-110' : 'text-[hsl(var(--foreground))] group-hover:text-white group-hover:scale-105'
                  }`}
                />
                <span className="text-xs font-bold text-white tracking-wide">
                  {isDragOver ? 'Drop Image Here' : 'Upload Reference Image'}
                </span>
                <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-mono mt-0.5">PNG, JPG, WEBP · Size ≤ 20MB</span>
              </div>
            </div>
          )}

          {/* Mesh dropzone */}
          <div
            role="button"
            tabIndex={0}
            aria-label="Upload coarse 3D mesh"
            onClick={() => !isMeshUploading && meshInputRef.current?.click()}
            onDragOver={handleCardDragOver}
            onDragEnter={handleCardDragEnter}
            onDragLeave={handleCardDragLeave}
            onDrop={handleUnifiedDrop}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (!isMeshUploading) meshInputRef.current?.click();
              }
            }}
            className={`relative group w-full h-[140px] workspace-upload-dropzone rounded-xl border border-dashed transition-colors p-3 flex flex-col items-center justify-center text-center cursor-pointer ${
              isDragOver
                ? 'border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10'
                : 'border-border hover:bg-[hsl(var(--surface-1))] bg-black/40'
            }`}
          >
            <div
              className={`w-10 h-10 rounded-full flex items-center justify-center shadow-lg transition-transform mb-2 ${
                isDragOver
                  ? 'bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] scale-110 shadow-[hsl(var(--primary))]/30'
                  : 'bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[0_4px_14px_hsl(var(--primary)/0.3)] group-hover:scale-105'
              }`}
            >
              <Box className="w-5 h-5 text-white group-hover:text-[hsl(var(--primary))] group-hover:drop-shadow-[0_0_8px_var(--primary)/0.5] transition-colors" strokeWidth={2} />
            </div>
            <span className="text-xs font-bold text-white tracking-wide">
              {isDragOver ? 'Drop 3D Mesh Here' : isMeshUploading ? 'Uploading Mesh...' : 'Upload Coarse Mesh'}
            </span>
            <span className="text-[10px] text-[hsl(var(--muted-foreground))] mt-1 font-medium">GLB, OBJ, FBX, STL, PLY</span>
          </div>
        </div>

        {/* Mesh upload progress */}
        {isMeshUploading && (
          <div className="p-2 rounded-xl bg-black/40 border border-[hsl(var(--primary))]/30 space-y-1.5 animate-in fade-in">
            <div className="flex items-center justify-between text-[10px]">
              <div className="flex items-center gap-1.5 min-w-0 pr-2">
                <div className="w-2.5 h-2.5 border-2 border-[hsl(var(--primary))] border-t-transparent rounded-full animate-spin flex-shrink-0" />
                <span className="font-semibold text-white truncate text-[10px]">
                  {meshUploadState.fileName || 'Uploading 3D Mesh...'}
                </span>
              </div>
              <span className="font-mono font-bold text-[hsl(var(--primary))] text-[10px] flex-shrink-0">
                {meshUploadState.percent ?? 50}%
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[hsl(var(--surface-2))] overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[hsl(var(--primary))] to-[hsl(var(--primary))]/80 transition-[width] duration-200 rounded-full"
                style={{ width: `${Math.max(4, Math.min(100, meshUploadState.percent ?? 50))}%` }}
              />
            </div>
          </div>
        )}
        {meshUploadState.status === 'error' && (
          <div className="p-2 rounded-xl bg-[hsl(var(--status-danger))]/10 border border-[hsl(var(--status-danger))]/30 space-y-1.5 animate-in fade-in">
            <div className="flex items-center justify-between text-[10px]">
              <span className="font-semibold text-[hsl(var(--status-danger))] truncate text-[10px]">Mesh upload failed</span>
              <span className="font-mono font-bold text-[hsl(var(--status-danger))] text-[10px] flex-shrink-0">Error</span>
            </div>
          </div>
        )}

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
            <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[hsl(var(--surface-2))] border border-border shadow-[inset_0_1px_0_var(--overlay-white-05)]">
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
                className="w-full px-2.5 py-2 rounded-xl bg-[hsl(var(--surface-2))] border border-border shadow-[inset_0_1px_0_var(--overlay-white-05)] hover:bg-[hsl(var(--surface-3))] hover:border-primary/40 text-left transition-colors duration-200 cursor-pointer"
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
                    : isMeshUploading
                      ? 'Wait for mesh upload to finish'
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
