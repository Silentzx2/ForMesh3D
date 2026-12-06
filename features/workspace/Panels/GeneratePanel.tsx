'use client';

import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  useWorkspaceAssets,
  useWorkspaceExecution,
  useWorkspaceGenerationSettings,
  useWorkspaceGenerationActions,
  useWorkspaceTool,
} from '../store/WorkspaceContext';
import { useFeatureAvailability } from '@/hooks/useFeatureAvailability';
import { getNativeTargetCapability, type NativeTargetCapability } from '../utils/buildGenerationParameters';
import {
  Sparkles,
  ImageIcon,
  Box,
  RotateCw,
  Lightbulb,
  ChevronDown,
  Trash2,
  Edit2,
  ThumbsUp,
  Dices,
  StudioCube,
} from '@/components/icons/hugeicons-components';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  HelpCircleIcon,
} from '@hugeicons/core-free-icons';
import { toast } from 'sonner';
import { useMeshAssetUpload } from '@/hooks/useMeshAssetUpload';
import { MeshUploadStatus } from './MeshUploadStatus';
import { getApiClient } from '@/services/apiClient';
import { ActiveMeshBar, GlowButton, JobProgressBar, JobProgressStage, isValidMeshAsset } from '../components';
import { ModelAdvancedParams, buildLowDefaults, setPathValue } from '../components/ModelAdvancedParams';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';

export { QualityBadge, computeQualityMetrics } from '../components/QualityBadge';
export type { QualityMetrics, QualityBadgeProps } from '../components/QualityBadge';

// ==========================================
// 2. Focused GeneratePanel Component
// ==========================================
export const GeneratePanel: React.FC = () => {
  const {
    isExecuting,
    executionProgress,
    executionStep,
    executionStatus,
    activeTask,
    cancelExecution,
  } = useWorkspaceExecution();
  const { currentAsset } = useWorkspaceAssets();
  const { requestedGenerateTab, setRequestedGenerateTab } = useWorkspaceTool();
  const { generationSettings, setGenerationSettings } = useWorkspaceGenerationSettings();
  const { generate3DModel, runMeshRefinement } = useWorkspaceGenerationActions();

  const [isGeneralSettingsOpen, setIsGeneralSettingsOpen] = useState(false);
  const lowDefaultsAppliedFor = useRef<string | null>(null);
  const [hasFailedAttempt, setHasFailedAttempt] = useState(false);

  useEffect(() => {
    if (executionStatus === 'failed' || executionStatus === 'interrupted') {
      setHasFailedAttempt(true);
    } else if (executionStatus === 'completed' || executionStatus === 'running' || executionStatus === 'queued') {
      setHasFailedAttempt(false);
    }
  }, [executionStatus]);

  const [inputTab, setInputTab] = useState<'image' | 'mesh' | 'refine'>('image');
  const isRefineMode = inputTab === 'refine';

  useEffect(() => {
    if (!requestedGenerateTab) return;
    setInputTab(requestedGenerateTab);
    setRequestedGenerateTab(null);
  }, [requestedGenerateTab, setRequestedGenerateTab]);

  // ===== Dynamic model list from backend (weights-aware) =====
  const { modelDetails, weightsStatus, getModelsForFeature, loading: modelsLoading } = useFeatureAvailability();

  const meshModels = useMemo(() => {
    const registeredIds = Object.keys(modelDetails);
    const candidatePool = registeredIds.filter((mid) => {
      const detail = modelDetails[mid];
      if (!detail || detail.enabled === false) return false;
      const type = detail.model_type || '';
      const feat = detail.feature || '';
      return isRefineMode
        ? (type === 'refine' || feat === 'mesh_refinement')
        : (type === 'mesh' || feat === 'image_to_3d');
    });
    const uniqueCandidates = Array.from(new Set(candidatePool));

    return uniqueCandidates
      .filter((mid) => {
        // Strict weight check: only display models whose weights are verified available
        return weightsStatus[mid] === true || modelDetails[mid]?.weights_available === true;
      })
      .map((mid) => {
        const detail = modelDetails[mid];
        return {
          id: mid,
          label: detail?.name || detail?.ui_label || detail?.model_name || mid,
          tag: detail?.label || detail?.ui_tag || 'Ready',
          note: detail?.description || detail?.ui_note || '',
          badge: detail?.ui_badge || (detail?.vram_requirement ? `${Math.round(detail.vram_requirement / 1024)}GB VRAM` : ''),
        };
      });
  }, [modelDetails, weightsStatus, isRefineMode]);

  const defaultMeshModel = useMemo(() => {
    return meshModels[0]?.id || '';
  }, [meshModels]);

  const [selectedModel, setSelectedModel] = useState(defaultMeshModel);

  // Keep selectedModel synced with active tab's available models from models.yaml.
  useEffect(() => {
    if (meshModels.length === 0) {
      if (selectedModel) setSelectedModel('');
      return;
    }
    if (!selectedModel || !meshModels.some((m) => m.id === selectedModel)) {
      const nextId = meshModels[0].id;
      setSelectedModel(nextId);
      setGenerationSettings((prev) => ({ ...prev, aiModel: nextId }));
    }
  }, [meshModels, selectedModel, setGenerationSettings]);
  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const { state: meshUploadState, upload: uploadMesh } = useMeshAssetUpload();
  const isMeshUploading = meshUploadState.status === 'uploading' || meshUploadState.status === 'verifying';
  const [imageUploadProgress, setImageUploadProgress] = useState<{ loaded: number; total: number; percent: number; uploading: boolean; error: string | null }>({ loaded: 0, total: 0, percent: 0, uploading: false, error: null });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const meshInputRef = useRef<HTMLInputElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  // General Settings (Inline in Main Panel)
  const [enableTexture, setEnableTexture] = useState(true);
  const [textureQuality, setTextureQuality] = useState<'512' | '1K' | '2K' | '4K'>('2K');
  const [seed, setSeed] = useState<number | ''>(typeof generationSettings.seed === 'number' ? generationSettings.seed : '');

  // ==========================================
  // Dynamic Model Capability Mapping (from models.yaml API metadata)
  // ==========================================
  const selectedModelDetail = modelDetails[selectedModel];
  const modelCapabilities = selectedModelDetail?.capabilities || {};

  const supportedResolutions: ('512' | '1K' | '2K' | '4K')[] =
    (modelCapabilities.supported_texture_resolutions as any) || ['1K', '2K', '4K'];
  const modelSupportsTexture = modelCapabilities.texture_generation !== false;
  const modelRequiresTexture = modelCapabilities.raw_mesh === false && modelSupportsTexture;

  // Textured-only models cannot produce a raw mesh. Keep the output switch enabled.
  useEffect(() => {
    if (modelRequiresTexture && !enableTexture) {
      setEnableTexture(true);
      setGenerationSettings((prev) => ({
        ...prev,
        generateTexture: true,
        texture_enabled: true,
        textureEnabled: true,
      }));
    }
  }, [modelRequiresTexture, enableTexture, setGenerationSettings]);

  // Sync texture resolution fallback if model changes
  useEffect(() => {
    if (supportedResolutions.length > 0 && !supportedResolutions.includes(textureQuality)) {
      const fallback = supportedResolutions[supportedResolutions.length - 1];
      setTextureQuality(fallback);
      setGenerationSettings((prev) => ({
        ...prev,
        textureResolution: fallback as any,
        texture_resolution: fallback as any,
      }));
    }
  }, [selectedModel, supportedResolutions, textureQuality, setGenerationSettings]);
  const dragCounterRef = useRef(0);

  // Keep imagePreview in sync with workspace generationSettings
  useEffect(() => {
    if (generationSettings.image && generationSettings.image !== imagePreview) {
      setImagePreview(generationSettings.image);
    }
  }, [generationSettings.image, imagePreview]);

  // Sync initial parameters into workspace settings on mount
  useEffect(() => {
    setGenerationSettings((prev) => ({
      ...prev,
      aiModel: prev.aiModel || selectedModel,
      generateTexture: prev.generateTexture ?? enableTexture,
      texture_enabled: prev.texture_enabled ?? enableTexture,
      textureEnabled: prev.textureEnabled ?? enableTexture,
      textureResolution: prev.textureResolution ?? textureQuality,
      texture_resolution: prev.texture_resolution ?? textureQuality,
      textureQuality: prev.textureQuality ?? (textureQuality === '4K' ? 'high' : 'medium'),
    }));
  }, [setGenerationSettings, selectedModel, enableTexture, textureQuality]);



  // Clear sticky drag glow on global window dragend, drop, or dragleave
  useEffect(() => {
    const handleGlobalDragEnd = () => {
      dragCounterRef.current = 0;
      setIsDragOver(false);
    };
    const handleWindowDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget || e.relatedTarget === document.documentElement) {
        dragCounterRef.current = 0;
        setIsDragOver(false);
      }
    };
    window.addEventListener('dragend', handleGlobalDragEnd);
    window.addEventListener('drop', handleGlobalDragEnd);
    window.addEventListener('dragleave', handleWindowDragLeave);
    return () => {
      window.removeEventListener('dragend', handleGlobalDragEnd);
      window.removeEventListener('drop', handleGlobalDragEnd);
      window.removeEventListener('dragleave', handleWindowDragLeave);
    };
  }, []);

  // Close AI model dropdown on outside click or Escape
  useEffect(() => {
    if (!isModelDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsModelDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isModelDropdownOpen]);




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

  // Inspect dataTransfer items during dragover/dragenter before user releases/drops file
  const detectDraggedFileType = (e: React.DragEvent): 'image' | 'mesh' | null => {
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      for (let i = 0; i < e.dataTransfer.files.length; i++) {
        const file = e.dataTransfer.files[i];
        if (isMeshFile(file)) return 'mesh';
        if (isImageFile(file)) return 'image';
      }
    }
    if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      for (let i = 0; i < e.dataTransfer.items.length; i++) {
        const item = e.dataTransfer.items[i];
        if (item.kind === 'file') {
          if (item.type.startsWith('image/')) return 'image';
          // 3D model files (.glb, .obj, .fbx, .stl) usually present as 'model/*', 'application/*', or empty string ''
          return 'mesh';
        }
      }
    }
    return null;
  };

  const processImageFile = async (file: File) => {
    setHasFailedAttempt(false);
    dragCounterRef.current = 0;
    setIsDragOver(false);
    if (file.size > 20 * 1024 * 1024) {
      toast.error('Image exceeds 20MB limit');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      setImagePreview(result);
      setGenerationSettings((prev) => ({
        ...prev,
        image: result,
        imageName: file.name,
      }));
      setInputTab((prev) => (prev === 'refine' ? 'refine' : 'image'));
    };
    reader.readAsDataURL(file);

    // Upload to backend with real progress tracking so user sees a live bar
    setImageUploadProgress({ loaded: 0, total: file.size, percent: 0, uploading: true, error: null });
    try {
      const res = await getApiClient().uploadImageFile(file, (loaded, total) => {
        setImageUploadProgress((prev) => ({
          ...prev,
          loaded,
          total: total ?? prev.total,
          percent: total ? Math.round((loaded / total) * 100) : prev.percent,
        }));
      });
      setGenerationSettings((prev) => ({
        ...prev,
        imageFileId: res.file_id,
      }));
      setImageUploadProgress((prev) => ({ ...prev, percent: 100, uploading: false, error: null }));
      toast.success(`Image uploaded: ${file.name}`);
    } catch (err: any) {
      setImageUploadProgress((prev) => ({ ...prev, uploading: false, error: err?.message || 'Image upload failed' }));
      toast.error(`Image upload failed: ${err?.message || 'Unknown error'}`);
    }
  };

  // Automatic pre-drop switch while user is hovering with dragged file
  const handleCardDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
    const detected = detectDraggedFileType(e);
    if (detected === 'mesh' && inputTab === 'image') {
      setInputTab('mesh');
    } else if (detected === 'image' && inputTab !== 'image') {
      setInputTab((prev) => (prev === 'refine' ? 'refine' : 'image'));
    }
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

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    dragCounterRef.current = 0;
    setIsDragOver(false);
    const file = e.target.files?.[0];
    if (file) {
      if (isMeshFile(file)) {
        setInputTab('mesh');
        await uploadMesh(file);
        toast.success(`3D Mesh loaded: ${file.name}`);
      } else {
        processImageFile(file);
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleMeshUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    dragCounterRef.current = 0;
    setIsDragOver(false);
    const file = e.target.files?.[0];
    if (file) {
      if (isImageFile(file)) {
        setInputTab((prev) => (prev === 'refine' ? 'refine' : 'image'));
        processImageFile(file);
      } else {
        setInputTab('mesh');
        await uploadMesh(file);
        toast.success(`3D Mesh loaded: ${file.name}`);
      }
    }
    if (meshInputRef.current) meshInputRef.current.value = '';
  };

  const handleUnifiedDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragOver(false);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    if (isMeshFile(file)) {
      setInputTab('mesh');
      await uploadMesh(file);
      toast.success(`3D Mesh loaded: ${file.name}`);
    } else if (isImageFile(file)) {
      setInputTab((prev) => (prev === 'refine' ? 'refine' : 'image'));
      processImageFile(file);
    } else {
      if (inputTab === 'mesh') {
        await uploadMesh(file);
        toast.success(`3D Mesh loaded: ${file.name}`);
      } else {
        processImageFile(file);
      }
    }
  };

  const handleRemoveImage = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setHasFailedAttempt(false);
    setImagePreview(null);
    setImageUploadProgress({ loaded: 0, total: 0, percent: 0, uploading: false, error: null });
    setGenerationSettings((prev) => ({ ...prev, image: null, imageName: undefined, imageFileId: undefined }));
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleModelSelect = (modelId: string) => {
    setHasFailedAttempt(false);
    setSelectedModel(modelId);
    const low = buildLowDefaults(modelDetails[modelId]);
    lowDefaultsAppliedFor.current = modelId;
    setGenerationSettings((prev) => ({ ...prev, aiModel: modelId, modelParameters: low }));
    setIsGeneralSettingsOpen(false);
    setIsModelDropdownOpen(false);
  };

  // Initial default model also starts at its lowest profile. No persistence across hard refresh.
  useEffect(() => {
    if (!selectedModel || lowDefaultsAppliedFor.current === selectedModel) return;
    const detail = modelDetails[selectedModel];
    if (!detail?.default_parameters) return;
    lowDefaultsAppliedFor.current = selectedModel;
    setGenerationSettings((prev) => ({ ...prev, modelParameters: buildLowDefaults(detail) }));
  }, [selectedModel, modelDetails, setGenerationSettings]);

  const handleGenerate = async () => {
    if (isRefineMode && !isValidMeshAsset(currentAsset)) {
      toast.error('Select or upload a coarse 3D mesh first');
      return;
    }
    if (!generationSettings.image && !imagePreview) {
      toast.error('Please upload or select a reference image first');
      return;
    }
    try {
      if (isRefineMode) {
        await runMeshRefinement({
          imageUrl: imagePreview || generationSettings.image,
          imageFileId: generationSettings.imageFileId,
          modelPreference: selectedModel,
          modelParameters: generationSettings.modelParameters,
          seed: typeof seed === 'number' ? seed : generationSettings.seed,
        });
      } else {
        await generate3DModel();
      }
    } catch (err: any) {
      toast.error(`${isRefineMode ? 'Refinement' : 'Generation'} failed: ${err.message || 'Unknown error'}`);
    }
  };

  const handleCancel = async () => {
    try {
      await cancelExecution();
      toast.info('Generation cancelled');
    } catch (err: any) {
      toast.error(`Cancel failed: ${err.message || 'Unknown error'}`);
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden">
      {/* 1. Header: Left-aligned Generate (matching Tripo reference) */}
      <div className="flex items-center justify-between p-3 pb-2 flex-shrink-0">
        <div className="flex items-center gap-2">
          <StudioCube className="w-4 h-4 text-[hsl(var(--primary))]" />
          <h2 className="text-xs font-medium text-[hsl(var(--foreground))]">Generate</h2>
        </div>
      </div>

      {/* Fixed tool body — no internal scrolling (Flex column so Parameter Deck can anchor with mt-auto) */}
      <div className="flex-1 overflow-hidden p-2 flex flex-col min-h-0 workspace-tool-body">
        {/* 2. Studio Input Card (Matching Tripo Reference Design, Layout & Colors) */}
      <input
          id="generate-image-upload"
          ref={fileInputRef}
          type="file"
          aria-label="Upload reference image"
          accept="image/png,image/jpeg,image/webp,image/*,.glb,.gltf,.obj,.fbx,.stl,.ply"
          onChange={handleImageUpload}
          className="hidden"
        />
        <input
          id="generate-mesh-upload"
          ref={meshInputRef}
          type="file"
          aria-label="Upload 3D mesh"
          accept=".glb,.gltf,.obj,.fbx,.stl,.ply,image/png,image/jpeg,image/webp,image/*"
          onChange={handleMeshUpload}
          className="hidden"
        />

        {/* Upload Card (exact Tripo purple-1 border + purple-20 fill + black-30 pill track) */}
        <div
          className={`p-3 rounded-2xl border transition-[border-color,background-color,box-shadow] duration-300 space-y-2.5 flex-shrink-0 ${
            isDragOver
              ? 'border-[#5c54ed] ring-1 ring-[#8c7cff]/40 bg-[#503be3]/25 shadow-[0_0_16px_rgba(92,84,237,0.35)]'
              : 'border-[hsl(var(--accent))] bg-[hsl(var(--accent))]/20 shadow-[0_0_10px_0_rgba(80,59,227,0.22)]'
          }`}
          onDragOver={handleCardDragOver}
          onDragEnter={handleCardDragEnter}
          onDragLeave={handleCardDragLeave}
          onDrop={handleUnifiedDrop}
        >
          {/* Top 3-Pill Mode Selector Bar: Image, 3D Mesh & Refine */}
          <div
            role="tablist"
            aria-label="Generation input mode"
            className="relative h-8 p-0.5 rounded-[25px] bg-black/30 flex items-center"
            onKeyDown={(e) => {
              const order: ('image' | 'mesh' | 'refine')[] = ['image', 'mesh', 'refine'];
              const idx = order.indexOf(inputTab);
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                setInputTab(order[(idx + 1) % order.length]);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                setInputTab(order[(idx - 1 + order.length) % order.length]);
              }
            }}
          >
            <div
              aria-hidden="true"
              className="absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-full bg-[hsl(var(--foreground))] shadow-sm transition-transform duration-300 ease-out pointer-events-none"
              style={{ transform: `translateX(${(['image', 'mesh', 'refine'].indexOf(inputTab)) * 100}%)` }}
            />
            {([
              { id: 'image' as const, label: 'Image', tip: 'Image to 3D', Icon: ImageIcon },
              { id: 'mesh' as const, label: '3D Mesh', tip: 'Upload 3D Mesh', Icon: Box },
              { id: 'refine' as const, label: 'Refine', tip: 'Refine active coarse mesh (Hi3D)', Icon: Sparkles },
            ]).map(({ id, label, tip, Icon }) => {
              const selected = inputTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setInputTab(id)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (inputTab !== id && id !== 'refine') setInputTab(id);
                  }}
                  className={`relative z-10 flex-1 h-7 rounded-full text-xs font-semibold flex items-center justify-center gap-1 transition-colors duration-200 cursor-pointer ${
                    selected
                      ? 'text-[hsl(var(--background))]'
                      : 'text-[hsl(var(--foreground))]/80 hover:bg-white/[0.05]'
                  }`}
                >
                  <SimpleTooltip label={tip}>
                    <Icon className={`w-3.5 h-3.5 transition-colors ${selected ? 'text-[hsl(var(--background))]' : 'text-[hsl(var(--foreground))]/80'}`} />
                    <span>{label}</span>
                  </SimpleTooltip>
                </button>
              );
            })}
          </div>

          {isRefineMode && <ActiveMeshBar />}

          {/* Dropzone Container depending on Tab */}
          {inputTab === 'image' || inputTab === 'refine' ? (
            imagePreview || generationSettings.image ? (
              <div className="relative w-full h-[195px] workspace-upload-preview rounded-xl overflow-hidden bg-[hsl(var(--surface-0))] border border-[hsl(var(--border))] flex items-center justify-center group/preview">
                <img
                  src={imagePreview || generationSettings.image || ''}
                  alt="Uploaded concept"
                  className="max-h-[190px] w-auto max-w-full object-contain"
                />

                {/* Top-Right Trash Delete Button */}
                <button
                  type="button"
                  onClick={handleRemoveImage}
                  aria-label="Remove uploaded image"
                  className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/75 hover:bg-black/95 text-white flex items-center justify-center border border-white/10 shadow-lg cursor-pointer transition-[transform,background-color] group-hover/preview:scale-105"
                >
                  <SimpleTooltip label="Remove image">
                    <Trash2 className="w-3.5 h-3.5 text-white" />
                  </SimpleTooltip>
                </button>

                {/* Bottom Floating Replace Action */}
                <div className="absolute bottom-2.5 right-2.5 pointer-events-none">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="pointer-events-auto h-7 px-3 rounded-full bg-[hsl(var(--surface-2))]/90 hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-foreground text-[10px] font-semibold flex items-center gap-1.5 shadow-lg cursor-pointer transition-[transform,background-color] active:scale-95"
                  >
                    <SimpleTooltip label="Replace Image">
                      <Edit2 className="w-3 h-3 text-white" />
                      <span>Replace</span>
                    </SimpleTooltip>
                  </button>
                </div>
              </div>
            ) : (
              <div
                role="button"
                tabIndex={0}
                aria-label="Upload concept image"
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
                className={`relative group w-full h-[185px] workspace-upload-dropzone rounded-xl border border-dashed transition-colors p-2 flex flex-col items-center justify-between cursor-pointer ${
                  isDragOver
                    ? 'border-[hsl(var(--accent))] bg-[hsl(var(--accent))]/10'
                    : 'border-white/20 hover:bg-white/[0.05] bg-black/40'
                }`}
              >
                {/* Top Right Tip Lightbulb */}
                <div className="w-full flex justify-end">
                  <SimpleTooltip label="Image prompt tips">
                    <span className="p-0.5 text-zinc-300 hover:text-[hsl(var(--primary))] transition-colors">
                      <Lightbulb className="w-3.5 h-3.5 text-[hsl(var(--primary))] group-hover:text-[hsl(var(--primary))] group-hover:drop-shadow-[0_0_8px_rgba(249,207,0,0.5)] transition-colors" />
                    </span>
                  </SimpleTooltip>
                </div>

                {/* Center Upload Prompt */}
                <div className="flex flex-col items-center text-center -mt-1">
                  <ImageIcon
                    className={`w-7 h-7 mb-1 transition-[transform,color] ${
                      isDragOver ? 'text-[hsl(var(--primary))] scale-110' : 'text-zinc-200 group-hover:text-white group-hover:scale-105'
                    }`}
                  />
                  <span className="text-xs font-bold text-white tracking-wide">
                    {isDragOver ? 'Drop Image Here' : 'Upload Image'}
                  </span>
                  <span className="text-[10px] text-zinc-300 font-mono mt-0.5">JPG, PNG, WEBP · Size ≤ 20MB</span>
                </div>

                {/* Bottom Helper Note */}
                <div className="text-[10px] font-medium text-zinc-300 group-hover:text-white flex items-center gap-1 transition-colors pb-0.5">
                  <span>Front view or clean background recommended</span>
                </div>
              </div>
            )
          ) : (
            /* 3D Mesh Upload Tab View */
            <div
              role="button"
              tabIndex={0}
              aria-label="Upload 3D Mesh"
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
              className={`relative group w-full h-[185px] workspace-upload-dropzone rounded-xl border border-dashed transition-colors p-3 flex flex-col items-center justify-center text-center cursor-pointer ${
                isDragOver
                  ? 'border-[hsl(var(--accent))] bg-[hsl(var(--accent))]/10'
                  : 'border-white/20 hover:bg-white/[0.05] bg-black/40'
              }`}
            >
              <div
                className={`w-10 h-10 rounded-full flex items-center justify-center shadow-lg transition-transform mb-2 ${
                  isDragOver
                    ? 'bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] scale-110 shadow-[hsl(var(--primary))]/30'
                    : 'bg-[hsl(var(--accent))] text-[hsl(var(--accent-foreground))] shadow-[0_4px_14px_hsl(var(--accent)/0.3)] group-hover:scale-105'
                }`}
              >
                <Box className="w-5 h-5 text-white group-hover:text-[hsl(var(--primary))] group-hover:drop-shadow-[0_0_8px_rgba(249,207,0,0.5)] transition-colors" strokeWidth={2} />
              </div>
              <span className="text-xs font-bold text-white tracking-wide">
                {isDragOver ? 'Drop 3D Mesh Here' : isMeshUploading ? 'Uploading Mesh...' : 'Upload 3D Mesh'}
              </span>
              <span className="text-[10px] text-zinc-400 mt-1 font-medium">
                OBJ, FBX, STL, GLB, PLY
              </span>
              <span className="text-[9px] text-zinc-400 font-mono mt-0.5">
                Size ≤ 150MB
              </span>
            </div>
          )}
        </div>

        {/* Live Upload Progress Bar with Real Speed & Remaining Time */}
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

            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[hsl(var(--primary))] to-[hsl(var(--primary))]/80 transition-[width] duration-200 rounded-full"
                style={{ width: `${Math.max(4, Math.min(100, meshUploadState.percent ?? 50))}%` }}
              />
            </div>

            <div className="flex items-center justify-between text-[9px] text-zinc-400 font-mono">
              <span>
                {meshUploadState.totalBytes
                  ? `${(meshUploadState.loadedBytes / 1048576).toFixed(1)} MB / ${(meshUploadState.totalBytes / 1048576).toFixed(1)} MB`
                  : `${(meshUploadState.loadedBytes / 1048576).toFixed(1)} MB`}
              </span>
              <span>
                {meshUploadState.totalBytes && meshUploadState.loadedBytes > 0
                  ? `~${Math.max(1, Math.ceil((meshUploadState.totalBytes - meshUploadState.loadedBytes) / 2097152))}s left`
                  : 'Transferring...'}
              </span>
            </div>
          </div>
        )}
        {/* Upload error surface — reachable when backend mesh upload fails */}
        {meshUploadState.status === 'error' && (
          <MeshUploadStatus state={meshUploadState} />
        )}

        {/* Live Image Upload Progress Bar */}
        {imageUploadProgress.uploading && (
          <div className="p-2 rounded-xl bg-black/40 border border-[hsl(var(--primary))]/30 space-y-1.5 animate-in fade-in">
            <div className="flex items-center justify-between text-[10px]">
              <div className="flex items-center gap-1.5 min-w-0 pr-2">
                <div className="w-2.5 h-2.5 border-2 border-[hsl(var(--primary))] border-t-transparent rounded-full animate-spin flex-shrink-0" />
                <span className="font-semibold text-white truncate text-[10px]">
                  {`Uploading ${generationSettings.imageName || 'image'}...`}
                </span>
              </div>
              <span className="font-mono font-bold text-[hsl(var(--primary))] text-[10px] flex-shrink-0">
                {imageUploadProgress.percent}%
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[hsl(var(--primary))] to-[hsl(var(--primary))]/80 transition-[width] duration-200 rounded-full"
                style={{ width: `${Math.max(4, Math.min(100, imageUploadProgress.percent))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[9px] text-zinc-400 font-mono">
              <span>
                {(imageUploadProgress.loaded / 1048576).toFixed(1)} MB /
                {(imageUploadProgress.total / 1048576).toFixed(1)} MB
              </span>
              <span>Transferring...</span>
            </div>
          </div>
        )}
        {/* Image upload error surface — reachable when backend image upload fails */}
        {imageUploadProgress.error && (
          <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-1.5 animate-in fade-in">
            <div className="flex items-center justify-between text-[10px]">
              <div className="flex items-center gap-1.5 min-w-0 pr-2">
                <div className="w-2.5 h-2.5 border-2 border-rose-500 rounded-full animate-pulse flex-shrink-0" />
                <span className="font-semibold text-rose-300 truncate text-[10px]">
                  Image upload failed
                </span>
              </div>
              <span className="font-mono font-bold text-rose-300 text-[10px] flex-shrink-0">
                Error
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-rose-500 to-rose-400 transition-[width] duration-200 rounded-full"
                style={{ width: '100%' }}
              />
            </div>
            <div className="flex items-center justify-between text-[9px] text-rose-300 font-mono">
              <span>{imageUploadProgress.error}</span>
            </div>
          </div>
        )}

      {/* Parameter Deck (Settings, Texture, Seed, and AI Model card at bottom like reference) */}
      <div className="pt-2.5 space-y-2.5 flex-1 flex flex-col min-h-0">
      {/* 4b. Model Advanced Parameters — shared floating flyout */}
      <AdvancedSettingsFlyout
        label="Advanced Model Parameters"
        open={isGeneralSettingsOpen}
        onOpenChange={setIsGeneralSettingsOpen}
        id="model-advanced-flyout"
      >
        <ModelAdvancedParams
          modelDetails={selectedModelDetail}
          values={generationSettings.modelParameters ?? {}}
          onChange={(path, value) => setGenerationSettings((prev) => ({
            ...prev,
            modelParameters: setPathValue(prev.modelParameters ?? {}, path, value),
          }))}
        />
      </AdvancedSettingsFlyout>

      {/* 4c. Texture Settings (model-aware — hidden when model has no texture pipeline) */}
      {modelSupportsTexture && (
        <div className="border-t border-[hsl(var(--border))] pt-2 space-y-1">
          <label className="text-[10px] font-bold text-[hsl(var(--muted-foreground))] uppercase tracking-wider block">
            Texture
          </label>
          {/* Texture Enable toggle */}
          <div className="flex items-center justify-between py-0.5">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-zinc-200 font-medium">Enable Texture</span>
              <SimpleTooltip label="Generate PBR texture map on output mesh">
                <span className="text-zinc-400 hover:text-zinc-300 transition-colors">
                  <HugeiconsIcon icon={HelpCircleIcon} size={12} className="text-[hsl(var(--primary))] group-hover:text-[hsl(var(--primary))] group-hover:drop-shadow-[0_0_8px_rgba(249,207,0,0.5)] transition-colors" />
                </span>
              </SimpleTooltip>
            </div>
            {modelRequiresTexture ? (
              <SimpleTooltip label="This model requires textured output">
                <button
                  type="button"
                  role="switch"
                  aria-checked={enableTexture}
                  aria-disabled={modelRequiresTexture}
                  disabled={modelRequiresTexture}
                  onClick={() => {
                    const next = !enableTexture;
                    setEnableTexture(next);
                    setGenerationSettings((prev) => ({
                      ...prev,
                      generateTexture: next,
                      texture_enabled: next,
                      textureEnabled: next,
                    }));
                  }}
                  className={`w-8 h-4.5 rounded-full p-0.5 transition-[background-color,box-shadow,opacity] duration-200 hover:shadow-[0_0_10px_rgba(92,84,237,0.45)] ${
                    enableTexture ? 'bg-[hsl(var(--accent))]' : 'bg-[hsl(var(--surface-4))]'
                  } ${modelRequiresTexture ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}
                >
                  <div
                    className={`w-3.5 h-3.5 rounded-full bg-white shadow-sm transition-transform ${
                      enableTexture ? 'translate-x-3.5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </SimpleTooltip>
            ) : (
              <button
                type="button"
                role="switch"
                aria-checked={enableTexture}
                aria-disabled={modelRequiresTexture}
                disabled={modelRequiresTexture}
                onClick={() => {
                  const next = !enableTexture;
                  setEnableTexture(next);
                  setGenerationSettings((prev) => ({
                    ...prev,
                    generateTexture: next,
                    texture_enabled: next,
                    textureEnabled: next,
                  }));
                }}
                className={`w-8 h-4.5 rounded-full p-0.5 transition-[background-color,box-shadow,opacity] duration-200 hover:shadow-[0_0_10px_rgba(92,84,237,0.45)] ${
                  enableTexture ? 'bg-[hsl(var(--accent))]' : 'bg-[hsl(var(--surface-4))]'
                } ${modelRequiresTexture ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}
              >
                <div
                  className={`w-3.5 h-3.5 rounded-full bg-white shadow-sm transition-transform ${
                    enableTexture ? 'translate-x-3.5' : 'translate-x-0'
                  }`}
                />
              </button>
            )}
          </div>
          {/* Texture Quality: Dynamic pills filtered by model capability */}
          {enableTexture && supportedResolutions.length > 0 && (
            <div className="space-y-1 pt-0.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-zinc-300 font-medium">Texture Quality</span>
                <SimpleTooltip label="Texture map resolution based on model pipeline">
                  <span className="text-zinc-400 hover:text-zinc-300 transition-colors">
                    <HugeiconsIcon icon={HelpCircleIcon} size={12} className="text-[hsl(var(--primary))] group-hover:text-[hsl(var(--primary))] group-hover:drop-shadow-[0_0_8px_rgba(249,207,0,0.5)] transition-colors" />
                  </span>
                </SimpleTooltip>
              </div>
              {(() => {
                const uniqueResolutions = Array.from(new Set(supportedResolutions));
                const activeIdx = Math.max(0, uniqueResolutions.indexOf(textureQuality));
                return (
                  <div className={`relative grid p-1 rounded-xl bg-[hsl(var(--surface-0))] border border-[hsl(var(--border))] ${
                    uniqueResolutions.length >= 4
                      ? 'grid-cols-4'
                      : uniqueResolutions.length === 3
                        ? 'grid-cols-3'
                        : 'grid-cols-2'
                  }`}>
                    <div
                      aria-hidden="true"
                      className="absolute top-1 bottom-1 left-1 rounded-lg bg-[hsl(var(--foreground))] shadow-sm transition-transform duration-300 ease-out pointer-events-none"
                      style={{
                        width: `calc((100% - 8px) / ${uniqueResolutions.length})`,
                        transform: `translateX(${activeIdx * 100}%)`,
                      }}
                    />
                    {uniqueResolutions.map((res) => {
                      const isSelected = textureQuality === res;
                      return (
                        <button
                          key={res}
                          type="button"
                          onClick={() => {
                            setTextureQuality(res);
                            setGenerationSettings((prev) => ({
                              ...prev,
                              textureResolution: res as any,
                              texture_resolution: res as any,
                              textureQuality: res === '4K' ? 'high' : res === '2K' ? 'medium' : 'low',
                            }));
                          }}
                          className={`relative z-10 h-6.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1 transition-colors duration-200 cursor-pointer ${
                            isSelected
                              ? 'text-[hsl(var(--background))]'
                              : 'text-zinc-400 hover:text-white hover:bg-white/[0.04]'
                          }`}
                        >
                          <span>{res}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* 4d. Seed & Randomizer */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold text-zinc-300 uppercase tracking-wider">Seed</span>
          {seed !== '' && (
            <button
              type="button"
              onClick={() => {
                setSeed('');
                setGenerationSettings((prev) => ({ ...prev, seed: undefined }));
              }}
              className="text-[9px] text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
            >
              Reset to Random
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[hsl(var(--surface-2))] border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
          <div className="relative flex-1 flex items-center min-w-0">
            <Dices className="w-3.5 h-3.5 text-zinc-400 ml-2 mr-1 flex-shrink-0" />
            <input
              id="generate-seed-input"
              name="seed"
              type="number"
              aria-label="Generation seed"
              placeholder="Random (or 123456)"
              value={seed}
              onChange={(e) => {
                const val = e.target.value === '' ? '' : parseInt(e.target.value, 10);
                if (val === '' || (!isNaN(val) && val >= 0)) {
                  setSeed(val);
                  setGenerationSettings((prev) => ({ ...prev, seed: val === '' ? undefined : val }));
                }
              }}
              className="w-full bg-transparent text-xs text-white placeholder:text-zinc-400 focus:outline-none font-mono py-1 pr-2 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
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

        {/* 3. AI Model Section (Anchored at bottom of parameter deck like reference) */}
        <div className="mt-auto border-t border-[hsl(var(--border))] pt-2 space-y-1.5" ref={modelDropdownRef}>
        <label className="text-[11px] font-semibold text-[hsl(var(--muted-foreground))] block">
          AI Model
        </label>

        <div className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={isModelDropdownOpen}
            aria-label="Select AI Model"
            onClick={() => setIsModelDropdownOpen(!isModelDropdownOpen)}
            className="w-full px-2.5 py-2 rounded-xl bg-[hsl(var(--surface-2))] border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] hover:bg-[hsl(var(--surface-3))] hover:border-[#f9cf00]/40 flex items-center justify-between text-left transition-colors duration-200 cursor-pointer"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-[hsl(var(--surface-3))] border border-white/[0.08] flex items-center justify-center text-[hsl(var(--foreground))] flex-shrink-0">
                <ThumbsUp className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
              </div>
              <div className="min-w-0 flex flex-col">
                <p className="text-[11px] font-bold text-[hsl(var(--foreground))] truncate">
                  {meshModels.length === 0
                    ? (modelsLoading ? 'Checking weights...' : 'No weights installed')
                    : (meshModels.find((m) => m.id === selectedModel)?.label || meshModels[0]?.label || 'Select Model')}
                </p>
                <span className="text-[10px] text-[hsl(var(--muted-foreground))] truncate opacity-80">
                  {meshModels.length > 0
                    ? (meshModels.find((m) => m.id === selectedModel)?.tag || 'Ready')
                    : 'Install weights to generate'}
                </span>
              </div>
            </div>
            <ChevronDown
              className={`w-3.5 h-3.5 text-[hsl(var(--muted-foreground))] flex-shrink-0 ml-1 transition-transform duration-200 ${
                isModelDropdownOpen ? 'rotate-180 text-primary' : ''
              }`}
            />
          </button>

          {/* AI Model Dropdown opens UPWARDS */}
          {isModelDropdownOpen && (
            <div
              role="listbox"
              aria-label="Available AI models"
              className="absolute bottom-full mb-1 left-0 right-0 max-h-64 overflow-y-auto rounded-xl bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] shadow-2xl p-1 z-40 space-y-0.5 animate-in fade-in zoom-in-95 duration-100"
            >
              {meshModels.length === 0 ? (
                <div className="px-3 py-2 text-center text-zinc-400 text-[11px]">
                  {modelsLoading ? 'Checking model weights...' : 'No models with downloaded weights found. Use Manager to download weights.'}
                </div>
              ) : (
                meshModels.map((m) => {
                  const baseCap = getNativeTargetCapability(m.id);
                  const yamlCap = modelDetails[m.id]?.capabilities?.native_target_capability as NativeTargetCapability | undefined;
                  const capability = yamlCap ? { ...baseCap, capability: yamlCap } : baseCap;
                  const capabilityColors: Record<NativeTargetCapability, string> = {
                    NATIVE_EXACT_TARGET: 'text-emerald-400',
                    NATIVE_TARGET_APPROXIMATE: 'text-emerald-300',
                    NATIVE_MAX_LIMIT: 'text-amber-400',
                    NATIVE_INDIRECT_CONTROL: 'text-[hsl(var(--accent))]',
                    UNSUPPORTED: 'text-rose-400',
                    UNVERIFIED: 'text-zinc-400',
                  };
                  const capabilityLabels: Record<NativeTargetCapability, string> = {
                    NATIVE_EXACT_TARGET: 'Exact',
                    NATIVE_TARGET_APPROXIMATE: 'Approx',
                    NATIVE_MAX_LIMIT: 'Max Limit',
                    NATIVE_INDIRECT_CONTROL: 'Indirect',
                    UNSUPPORTED: 'Unsupported',
                    UNVERIFIED: 'Unverified',
                  };
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="option"
                      aria-selected={selectedModel === m.id}
                      onClick={() => handleModelSelect(m.id)}
                      className={`w-full text-left px-2 py-1.5 rounded-lg text-[11px] transition-colors cursor-pointer flex items-center justify-between ${
                        selectedModel === m.id
                          ? 'bg-[hsl(var(--primary))] text-black font-bold shadow-sm'
                          : 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className="min-w-0 pr-2 flex flex-col gap-0.5 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold leading-tight break-words">{m.label}</span>
                          <span
                            className={`px-1.5 py-0.5 text-[8px] font-mono rounded flex-shrink-0 ${capabilityColors[capability.capability]}`}
                          >
                            <SimpleTooltip label={capability.semantics}>
                              {capabilityLabels[capability.capability]}
                            </SimpleTooltip>
                          </span>
                        </div>
                        <span className="text-[9px] opacity-75 leading-tight">{m.note}</span>
                      </div>
                      <div className="flex flex-col items-end flex-shrink-0 gap-0.5">
                        {m.badge && (
                          <span className="text-[9px] font-mono font-semibold opacity-85">{m.badge}</span>
                        )}
                        <span className="text-[8px] opacity-60">{m.tag}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
      </div>
      </div>

      {/* 5. Bottom Action CTA Button & Execution Progress (Pinned, Never Clipped) */}
      <div className="p-3 pt-2 bg-[hsl(var(--surface-2))] flex-shrink-0 space-y-2">
        {/* Execution progress — single source of truth from useWorkspace; no duplicated state here. */}
        {isExecuting && (
          <div className="p-3 rounded-2xl bg-[hsl(var(--surface-1))] border border-[hsl(var(--primary))]/30 shadow-xl space-y-2 animate-in fade-in">
            <p className="text-[11px] font-semibold text-zinc-100">
              Output: {activeTask?.type === 'refine' || isRefineMode ? 'Refined 3D geometry' : enableTexture ? 'Textured 3D model' : '3D model'}
            </p>
            <JobProgressStage
              label={executionStatus === 'queued'
                ? (typeof activeTask?.queuePosition === 'number' ? `Queued · #${activeTask.queuePosition}` : 'Queued')
                : (activeTask?.stage ? activeTask.stage.replace(/[_-]+/g, ' ') : 'Generating')}
              status={executionStatus === 'completed' ? 'completed' : executionStatus === 'failed' || executionStatus === 'interrupted' ? 'error' : 'loading'}
            />
            <JobProgressBar
              progress={executionStatus === 'queued' ? null : executionProgress}
              queuePosition={activeTask?.queuePosition}
              totalPending={activeTask?.totalPending}
              label={executionStatus === 'queued' ? 'Waiting for a worker' : executionStep || 'Generating 3D model...'}
              status={executionStatus === 'queued' ? 'queued' : executionStatus === 'completed' ? 'completed' : executionStatus === 'failed' || executionStatus === 'interrupted' ? 'error' : 'loading'}
            />
          </div>
        )}

        {/* Action CTA: Bold primary Generate / Cancel button */}
        {isExecuting ? (
          <button
            type="button"
            onClick={handleCancel}
            className="w-full h-10 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-[transform,background-color] cursor-pointer bg-rose-600/80 backdrop-blur-sm border border-white/10 hover:bg-rose-600 text-white shadow-lg shadow-rose-600/30 active:scale-[0.98]"
          >
            <SimpleTooltip label="Cancel the in-flight generation">
              <span>Cancel Generation</span>
            </SimpleTooltip>
          </button>
        ) : (
          <SimpleTooltip label={hasFailedAttempt ? 'Retry with current settings' : isRefineMode ? 'Refine active coarse mesh with reference image' : 'Generate 3D model from the uploaded image'} side="top">
            <button
              type="button"
              disabled={isRefineMode
                ? !(Boolean(generationSettings.image || imagePreview) && isValidMeshAsset(currentAsset) && Boolean(selectedModel))
                : !(generationSettings.image || imagePreview)}
              onClick={handleGenerate}
              className={`w-full h-10 rounded-[25px] font-bold text-sm flex items-center justify-center gap-2 transition-[transform,background-color,box-shadow,opacity] cursor-pointer ${
                hasFailedAttempt
                  ? 'bg-amber-500 hover:bg-amber-400 text-black shadow-lg shadow-amber-500/25 active:scale-[0.98]'
                  : 'studio-cta-primary active:scale-[0.98]'
              } disabled:opacity-55 disabled:cursor-not-allowed disabled:shadow-none`}
            >
              {hasFailedAttempt ? (
                <>
                  <RotateCw className="w-4 h-4 text-black" />
                  <span>{isRefineMode ? 'Retry Refinement' : 'Retry Generation'}</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 fill-current text-black" />
                  <span>{isRefineMode ? 'Refine Geometry' : 'Generate 3D Model'}</span>
                </>
              )}
            </button>
          </SimpleTooltip>
        )}
      </div>
    </div>
  );
};
