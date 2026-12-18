'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Box, Sparkles } from '@/components/icons/hugeicons-components';
import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel, FolderOpenIcon, UploadIcon } from '@hugeicons/core-free-icons';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { toast } from "@/components/motion/animated-toast-stack";
import { useWorkspaceAssets, useWorkspaceTool } from '../store/WorkspaceContext';
import type { ModelAsset } from '../types';
import { useMeshAssetUpload, type MeshAssetUploadState } from '@/hooks/useMeshAssetUpload';

const MESH_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx', '.stl', '.ply'];

export function isValidMeshAsset(asset?: ModelAsset | null): asset is ModelAsset {
  if (!asset) return false;
  return asset.category !== 'texture' && asset.format !== 'IMAGE' && asset.format !== 'FILE';
}

function isMeshFile(file: File): boolean {
  const dotIdx = file.name.lastIndexOf('.');
  if (dotIdx < 0) return false;
  return MESH_EXTENSIONS.includes(file.name.slice(dotIdx).toLowerCase());
}

function formatFaceCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString();
}

export interface ActiveMeshBarProps {
  /** Optional external upload state when parent tracks upload lifecycle directly */
  uploadState?: MeshAssetUploadState;
  onUploadFile?: (file: File) => Promise<ModelAsset | null>;
  onCancelUpload?: () => void;
  onResetUpload?: () => void;
  onUploadingChange?: (isUploading: boolean) => void;
  onMeshUploaded?: (asset: ModelAsset) => void;
  /** Show a quick Refine pill that jumps to Model -> Refine with this active mesh */
  showRefineAction?: boolean;
  /** Render a full drag-and-drop target instead of the compact row when no mesh is active */
  dropZoneWhenEmpty?: boolean;
  className?: string;
}

export const ActiveMeshBar: React.FC<ActiveMeshBarProps> = ({
  uploadState: externalUploadState,
  onUploadFile,
  onCancelUpload,
  onResetUpload,
  onUploadingChange,
  onMeshUploaded,
  showRefineAction = false,
  dropZoneWhenEmpty = false,
  className = '',
}) => {
  const { currentAsset } = useWorkspaceAssets();
  const { setActiveRightTab, setIsRightPanelOpen, openRefineWithActiveMesh } = useWorkspaceTool();
  // Uploads live in Generate, Assets and the Texture reference-image dropzone only.
  const allowUpload = false;
  const internalUpload = useMeshAssetUpload();

  const uploadState = externalUploadState ?? internalUpload.state;
  const uploadMesh = onUploadFile ?? internalUpload.upload;
  const cancelUpload = onCancelUpload ?? internalUpload.cancel;
  const resetUpload = onResetUpload ?? internalUpload.reset;

  const isUploading = uploadState.status === 'uploading' || uploadState.status === 'verifying';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  useEffect(() => {
    onUploadingChange?.(isUploading);
  }, [isUploading, onUploadingChange]);

  const validMesh = isValidMeshAsset(currentAsset) ? currentAsset : null;
  const faceCount = validMesh ? (validMesh.triangles || validMesh.faces || 0) : 0;
  const isDropZoneEmpty = dropZoneWhenEmpty && allowUpload && !validMesh && !isUploading;

  const handleOpenAssets = () => {
    setActiveRightTab('assets');
    setIsRightPanelOpen(true);
  };

  const processMeshFile = async (file: File) => {
    if (!isMeshFile(file)) {
      toast.error('Please upload a valid 3D mesh file (GLB, GLTF, OBJ, FBX, STL, PLY)');
      return;
    }
    const asset = await uploadMesh(file);
    if (asset) {
      onMeshUploaded?.(asset);
      toast.success(`3D Mesh loaded: ${file.name}`);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (file) await processMeshFile(file);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (!allowUpload) return;
    const file = e.dataTransfer.files?.[0];
    if (file && !isUploading) {
      await processMeshFile(file);
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (allowUpload && !isUploading) setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        const related = e.relatedTarget as Node | null;
        if (!related || !e.currentTarget.contains(related)) setIsDragOver(false);
      }}
      onDrop={handleDrop}
      onClick={isDropZoneEmpty ? () => fileInputRef.current?.click() : undefined}
      className={`rounded-xl border transition-colors ${
        isDragOver
          ? 'border-[hsl(var(--primary))] bg-[hsl(var(--surface-0))]'
          : isDropZoneEmpty
            ? 'border-[hsl(var(--brand-yellow))] bg-[hsl(var(--surface-0))]/95 shadow-[0_0_16px_hsl(var(--brand-yellow))/0.4] cursor-pointer'
            : 'border-border bg-[hsl(var(--surface-1))]'
      } ${className}`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf,.obj,.fbx,.stl,.ply"
        onChange={handleFileChange}
        className="hidden"
      />

      {isUploading ? (
        <div className="p-2.5 space-y-1.5" role="status" aria-live="polite">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="w-3 h-3 border-2 border-[hsl(var(--primary))] border-t-transparent rounded-full animate-spin flex-shrink-0" />
              <span className="text-xs font-medium text-white truncate">
                {uploadState.fileName || 'Uploading mesh...'}
              </span>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <span className="text-[11px] font-mono font-semibold text-[hsl(var(--primary))]">
                {uploadState.percent === null ? '...' : `${uploadState.percent}%`}
              </span>
              <button
                type="button"
                onClick={cancelUpload}
                className="px-2 py-0.5 rounded-md bg-[hsl(var(--status-danger))]/15 hover:bg-[hsl(var(--status-danger))]/25 border border-[hsl(var(--status-danger))]/30 text-[hsl(var(--status-danger))] hover:text-white text-[11px] font-medium transition-colors cursor-pointer flex items-center gap-1"
                aria-label="Cancel mesh upload"
              >
                <HugeiconsIcon icon={Cancel} size={11} />
                <span>Cancel</span>
              </button>
            </div>
          </div>

          <div
            role="progressbar"
            aria-label={`Uploading ${uploadState.fileName}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={uploadState.percent ?? undefined}
            aria-valuetext={uploadState.percent === null ? (uploadState.status === 'verifying' ? 'Verifying mesh' : 'Uploading mesh') : `${uploadState.percent}%`}
            className="w-full h-1 rounded-full bg-[hsl(var(--surface-2))] overflow-hidden"
          >
            <div
              className={`h-full bg-[hsl(var(--primary))] transition-[color,background-color,border-color,opacity,transform,box-shadow,width] duration-200 rounded-full ${uploadState.percent === null ? 'animate-pulse' : ''}`}
              style={{ width: uploadState.percent === null ? '35%' : `${Math.max(4, Math.min(100, uploadState.percent))}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))] font-mono">
            <span>
              {uploadState.totalBytes
                ? `${(uploadState.loadedBytes / 1048576).toFixed(1)} / ${(uploadState.totalBytes / 1048576).toFixed(1)} MB`
                : `${(uploadState.loadedBytes / 1048576).toFixed(1)} MB`}
            </span>
            <span>{uploadState.status === 'verifying' ? 'Verifying...' : 'Uploading...'}</span>
          </div>
        </div>
      ) : validMesh ? (
        <div className="p-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
            {validMesh.thumbnail ? (
              <img
                src={validMesh.thumbnail}
                alt={validMesh.name}
                className="w-8 h-8 rounded-lg object-cover bg-black/40 border border-border flex-shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-lg bg-[hsl(var(--surface-3))] border border-border flex items-center justify-center text-[hsl(var(--primary))] flex-shrink-0">
                <Box className="w-4 h-4" />
              </div>
            )}
            <div className="min-w-0">
              <SimpleTooltip label={validMesh.name}>
                <p className="text-xs font-semibold text-[hsl(var(--foreground))] truncate">
                  {validMesh.name}
                </p>
              </SimpleTooltip>
              <div className="flex items-center gap-1 text-[10px] font-mono text-[hsl(var(--muted-foreground))] whitespace-nowrap truncate">
                <span>{validMesh.format || 'GLB'}</span>
                {faceCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{formatFaceCount(faceCount)} tris</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 flex-shrink-0">
            {showRefineAction && (
              <SimpleTooltip label="Refine this active mesh with Hi3D">
                <button
                  type="button"
                  onClick={openRefineWithActiveMesh}
                  className="h-7 px-2 rounded-lg bg-[hsl(var(--primary))]/15 hover:bg-[hsl(var(--primary))]/25 border border-[hsl(var(--primary))]/30 text-[hsl(var(--primary))] text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>Refine</span>
                </button>
              </SimpleTooltip>
            )}
            <SimpleTooltip label="Switch active mesh from Assets">
              <button
                type="button"
                onClick={handleOpenAssets}
                className="h-7 px-2 rounded-lg bg-[hsl(var(--surface-3))] hover:bg-[hsl(var(--surface-4))] border border-border text-[hsl(var(--foreground))] hover:text-white text-[11px] font-medium transition-colors cursor-pointer"
              >
                Switch
              </button>
            </SimpleTooltip>
            {allowUpload && (
              <SimpleTooltip label="Upload a new 3D mesh">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-7 px-2 rounded-lg bg-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--brand-yellow))]/90 border border-[hsl(var(--brand-yellow))] text-black text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <HugeiconsIcon icon={UploadIcon} size={12} />
                  <span>Upload</span>
                </button>
              </SimpleTooltip>
            )}
          </div>
        </div>
      ) : isDropZoneEmpty ? (
        <div className="px-3 py-5 flex flex-col items-center justify-center text-center gap-2">
          <div
            className="w-9 h-9 rounded-full flex items-center justify-center border border-[hsl(var(--brand-yellow))]/40 bg-[hsl(var(--surface-0))]/95 text-[hsl(var(--brand-yellow))] transition-colors"
          >
            <Box className="w-4 h-4" />
          </div>
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-[hsl(var(--foreground))]">
              {isDragOver ? 'Drop 3D Mesh Here' : 'Drop a mesh or click to upload'}
            </p>
            <p className="text-[10px] font-mono text-[hsl(var(--muted-foreground))]">GLB, GLTF, OBJ, FBX, STL, PLY</p>
            <p className="text-[9px] font-mono text-[hsl(var(--muted-foreground))]">Up to 150 MB</p>
          </div>
          <div className="flex items-center gap-1.5 pt-0.5" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={handleOpenAssets}
              className="h-7 px-2 rounded-lg bg-[hsl(var(--surface-0))]/95 hover:bg-[hsl(var(--surface-0))] border border-[hsl(var(--brand-yellow))]/30 text-[hsl(var(--foreground))] hover:text-[hsl(var(--brand-yellow))] text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
            >
              <HugeiconsIcon icon={FolderOpenIcon} size={12} />
              <span>Assets</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-7 px-2 rounded-lg bg-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--brand-yellow))]/90 border border-[hsl(var(--brand-yellow))] text-black text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
            >
              <HugeiconsIcon icon={UploadIcon} size={12} />
              <span>Upload</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="p-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
            <div className="w-7 h-7 rounded-lg bg-[hsl(var(--surface-3))] border border-border flex items-center justify-center text-[hsl(var(--muted-foreground))] flex-shrink-0">
              <Box className="w-3.5 h-3.5" />
            </div>
            <span className="text-[11px] text-[hsl(var(--muted-foreground))] whitespace-nowrap">No mesh</span>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            <button
              type="button"
              onClick={handleOpenAssets}
              className="h-7 px-2 rounded-lg bg-[hsl(var(--surface-3))] hover:bg-[hsl(var(--surface-4))] border border-border text-[hsl(var(--foreground))] hover:text-white text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
            >
              <HugeiconsIcon icon={FolderOpenIcon} size={12} />
              <span>Assets</span>
            </button>
            {allowUpload && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-7 px-2 rounded-lg bg-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--brand-yellow))]/90 border border-[hsl(var(--brand-yellow))] text-black text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer"
              >
                <HugeiconsIcon icon={UploadIcon} size={12} />
                <span>Upload</span>
              </button>
            )}
          </div>
        </div>
      )}

      {uploadState.status === 'error' && uploadState.error && (
        <div
          role="alert"
          className="px-2.5 py-1.5 border-t border-[hsl(var(--status-danger))]/20 bg-[hsl(var(--status-danger))]/10 text-[11px] text-[hsl(var(--status-danger))] flex items-center justify-between gap-2 rounded-b-xl"
        >
          <span className="truncate">{uploadState.error}</span>
          <button
            type="button"
            onClick={resetUpload}
            className="text-[hsl(var(--status-danger))] hover:text-white flex-shrink-0 cursor-pointer"
            aria-label="Dismiss upload error"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
};
