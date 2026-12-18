'use client';

import React, { useRef, useState } from 'react';
import { useWorkspaceAssets, useWorkspaceExecution } from '../store/WorkspaceContext';
import { uploadMeshAsset } from '../types';
import { toast } from "@/components/motion/animated-toast-stack";
import { HugeiconsIcon } from '@hugeicons/react';
import {
  UploadIcon,
  ArrowRight01Icon,
  AlertCircle,
  CheckmarkCircle02Icon,
  Box,
} from '@hugeicons/core-free-icons';

export interface StudioToolConfig {
  title: string;
  icon: any;
  heroType:
    | 'segment'
    | 'retopo'
    | 'uv'
    | 'texture'
    | 'rig'
    | 'animate';
  actionLabel: string;
  constraintsBadge?: string;
  unavailableCards?: Array<{ label: string; icon: any }>;
  supportCards?: Array<{ label: string; icon: any }>;
  onExecute?: () => Promise<void> | void;
}

export const StudioToolTemplate: React.FC<StudioToolConfig> = ({
  title,
  icon: ToolIcon,
  heroType,
  actionLabel,
  constraintsBadge,
  unavailableCards,
  supportCards,
  onExecute,
}) => {
  const { currentAsset, addAsset, setCurrentAsset } = useWorkspaceAssets();
  const { isExecuting } = useWorkspaceExecution();
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setIsUploading(true);
      toast.info(`Uploading 3D model: ${file.name}...`);
      const asset = await uploadMeshAsset(file);
      addAsset(asset);
      setCurrentAsset(asset);
      toast.success(`Model loaded: ${asset.name}`);
    } catch (err: any) {
      toast.error(`Upload failed: ${err.message || 'Network error'}`);
    } finally {
      setIsUploading(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);

    const file = e.dataTransfer.files?.[0];
    if (!file) return;

    try {
      setIsUploading(true);
      toast.info(`Uploading 3D model: ${file.name}...`);
      const asset = await uploadMeshAsset(file);
      addAsset(asset);
      setCurrentAsset(asset);
      toast.success(`Model loaded: ${asset.name}`);
    } catch (err: any) {
      toast.error(`Upload failed: ${err.message || 'Network error'}`);
    } finally {
      setIsUploading(false);
    }
  };

  const handleActionClick = async () => {
    if (!currentAsset) {
      toast.warning('Please select a 3D model from Assets or upload one first.');
      return;
    }
    if (onExecute) {
      try {
        await onExecute();
      } catch (err: any) {
        toast.error(`Operation failed: ${err.message || 'Unknown error'}`);
      }
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-y-auto overflow-x-hidden p-3.5 space-y-4">
      {/* 1. Tool Header */}
      <div className="flex items-center gap-2 pb-1 border-b border-[hsl(var(--border))]">
        <HugeiconsIcon icon={ToolIcon} size={18} className="text-[hsl(var(--primary))]" />
        <h2 className="text-xs font-bold text-[hsl(var(--foreground))] tracking-wide uppercase">{title}</h2>
      </div>

      {/* 2. Hero Transformation Banner matching reference */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragOver(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragOver(false);
        }}
        onDrop={handleDrop}
        onClick={() => !isUploading && fileInputRef.current?.click()}
        className={`p-4 rounded-2xl border transition-[color,background-color,border-color,opacity,transform,box-shadow] cursor-pointer flex items-center justify-center gap-3 relative overflow-hidden shadow-sm ${
          isDragOver
            ? 'border-[hsl(var(--brand-yellow))] bg-[hsl(var(--brand-yellow))]/10 ring-2 ring-[hsl(var(--brand-yellow))]/30 scale-[1.01]'
            : 'bg-[hsl(var(--surface-2))] border-[hsl(var(--brand-yellow))]/45 hover:border-[hsl(var(--brand-yellow))]'
        }`}
      >
        {/* Left Input Graphic */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="w-14 h-14 rounded-xl bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] flex items-center justify-center text-[hsl(var(--muted-foreground))]">
            <HugeiconsIcon icon={Box} size={28} />
          </div>
          <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-medium">Input Mesh</span>
        </div>

        {/* Arrow */}
        <div className="p-1 rounded-full bg-[hsl(var(--surface-3))] text-[hsl(var(--primary))]">
          <HugeiconsIcon icon={ArrowRight01Icon} size={16} />
        </div>

        {/* Right Output Graphic */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="w-14 h-14 rounded-xl bg-[hsl(var(--primary))]/10 border border-[hsl(var(--primary))]/30 flex items-center justify-center text-[hsl(var(--primary))] shadow-lg shadow-[hsl(var(--primary))]/5">
            <HugeiconsIcon icon={ToolIcon} size={28} />
          </div>
          <span className="text-[10px] text-[hsl(var(--primary))] font-semibold">Processed</span>
        </div>
      </div>

      {/* 3. Instruction Callout with primary Highlights matching Reference */}
      <div className="text-center px-2 py-1">
        <p className="text-xs text-[hsl(var(--muted-foreground))] leading-relaxed">
          <span className="text-[hsl(var(--primary))] font-bold">Select</span> a model from Assets on the right or{' '}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="text-[hsl(var(--primary))] font-bold underline cursor-pointer hover:opacity-80 bg-transparent p-0 border-0 inline font-inherit"
          >
            upload your own
          </button>{' '}
          for <span className="text-[hsl(var(--primary))] font-bold">{title}</span>
        </p>
      </div>

      {/* 4. Direct Upload 3D Model Trigger Button */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf,.obj,.fbx,.stl"
        onChange={handleFileChange}
        className="hidden"
      />

      <div className="flex justify-center">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isUploading}
          className="px-5 py-2.5 rounded-full bg-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--brand-yellow))]/90 text-black font-bold text-xs flex items-center gap-2 shadow-md shadow-black/20 active:scale-95 transition-[color,background-color,border-color,opacity,transform,box-shadow] cursor-pointer disabled:opacity-50"
        >
          <HugeiconsIcon icon={UploadIcon} size={15} className="stroke-[2.5]" />
          <span>{isUploading ? 'Uploading...' : 'Upload 3D Model'}</span>
        </button>
      </div>

      {/* 5. Tool Specific Constraints / Badges */}
      {constraintsBadge && (
        <div className="text-center pt-1">
          <span className="inline-block px-3 py-1 rounded-full bg-[hsl(var(--surface-2))] border border-border text-[10px] font-mono text-[hsl(var(--muted-foreground))]">
            {constraintsBadge}
          </span>
        </div>
      )}

      {/* Unavailable for section (Segmentation) */}
      {unavailableCards && unavailableCards.length > 0 && (
        <div className="pt-2 border-t border-border space-y-2">
          <p className="text-[10px] font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider">
            Unavailable for
          </p>
          <div className="grid grid-cols-2 gap-2">
            {unavailableCards.map((c, idx) => (
              <div
                key={idx}
                className="p-2.5 rounded-xl bg-black/30 border border-border flex items-center gap-2"
              >
                <div className="w-5 h-5 rounded-full bg-[hsl(var(--status-danger))]/20 text-[hsl(var(--status-danger))] flex items-center justify-center flex-shrink-0">
                  <HugeiconsIcon icon={AlertCircle} size={12} />
                </div>
                <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-medium truncate">{c.label}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* We Offer Support For section (Rigging) */}
      {supportCards && supportCards.length > 0 && (
        <div className="pt-2 border-t border-border space-y-2">
          <p className="text-[10px] font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider">
            We Offer Support For
          </p>
          <div className="grid grid-cols-2 gap-2">
            {supportCards.map((c, idx) => (
              <div
                key={idx}
                className="p-2.5 rounded-xl bg-black/30 border border-border flex items-center gap-2"
              >
                <div className="w-5 h-5 rounded-full bg-[hsl(var(--status-success))]/20 text-[hsl(var(--status-success))] flex items-center justify-center flex-shrink-0">
                  <HugeiconsIcon icon={CheckmarkCircle02Icon} size={12} />
                </div>
                <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-medium truncate">{c.label}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Selected Model Status pill */}
      {currentAsset && (
        <div className="p-2.5 rounded-xl bg-[hsl(var(--surface-2))] border border-border flex items-center justify-between text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-[hsl(var(--status-success))] flex-shrink-0" />
            <span className="text-white font-medium truncate">{currentAsset.name}</span>
          </div>
          <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-mono">
            {currentAsset.format || 'GLB'}
          </span>
        </div>
      )}

      {/* 6. Bottom Action Button */}
      <div className="pt-3 mt-auto">
        <button
          type="button"
          onClick={handleActionClick}
          disabled={!currentAsset || isExecuting}
          className={`w-full py-3 rounded-full font-extrabold text-sm flex items-center justify-center gap-2 transition-[color,background-color,border-color,opacity,transform,box-shadow] cursor-pointer ${
            currentAsset && !isExecuting
              ? 'studio-cta-primary active:scale-[0.98]'
              : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] cursor-not-allowed'
          }`}
        >
          {isExecuting ? (
            <>
              <div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
              <span>Processing...</span>
            </>
          ) : (
            <span>{actionLabel}</span>
          )}
        </button>
      </div>
    </div>
  );
};
