'use client';

import React, { useState, useMemo } from 'react';
import {
  useWorkspaceExecution,
  useWorkspaceGenerationActions,
  useWorkspaceAssets,
  useWorkspaceViewport,
} from '../store/WorkspaceContext';
import { useFeatureAvailability } from '@/hooks/useFeatureAvailability';
import {
  Grid3X3,
  StudioUV,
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

export const UVPanel: React.FC = () => {
  const {
    isExecuting,
    executionStatus,
    executionProgress,
    executionStep,
    cancelExecution,
  } = useWorkspaceExecution();
  const { runUVUnwrapGeneration } = useWorkspaceGenerationActions();
  const { currentAsset } = useWorkspaceAssets();
  const { shadingMode, setShadingMode } = useWorkspaceViewport();

  const meshUpload = useMeshAssetUpload();
  const isMeshUploading =
    meshUpload.state.status === 'uploading' || meshUpload.state.status === 'verifying';

  const { modelDetails } = useFeatureAvailability();
  const partUvDetail = modelDetails?.partuv_uv_unwrapping;

  // Inline Advanced UV Settings state
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [distortionThreshold, setDistortionThreshold] = useState<number>(1.25);
  const [outputFormat, setOutputFormat] = useState<'obj' | 'glb'>('glb');
  const [modelAdvancedParams, setModelAdvancedParams] = useState<Record<string, unknown>>({});

  const hasValidMesh = useMemo(() => isValidMeshAsset(currentAsset), [currentAsset]);
  const panelState = deriveDownstreamToolState({
    hasValidMesh,
    isUploading: isMeshUploading,
    executionStatus,
    isExecuting,
  });

  const handleRunUV = async () => {
    if (!hasValidMesh) {
      toast.error('Please select or upload a 3D mesh first');
      return;
    }
    try {
      await runUVUnwrapGeneration({
        distortionThreshold,
        packMethod: 'blender',
        outputFormat,
        modelParameters: modelAdvancedParams,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast.error(`Smart UV unwrapping failed: ${msg}`);
    }
  };

  const handleCancel = async () => {
    try {
      await cancelExecution();
      toast.info('UV unwrapping cancelled');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      toast.error(`Cancel failed: ${msg}`);
    }
  };

  const distortionPercentage = Math.round(((distortionThreshold - 1.0) / (2.5 - 1.0)) * 100);


  return (
    <div
      data-panel-state={panelState}
      className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden select-none"
    >
      {/* Header */}
      <div className="flex items-center justify-between py-3 px-3.5 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-[hsl(var(--primary))]/15 flex items-center justify-center text-[hsl(var(--primary))]">
            <StudioUV className="w-4 h-4" />
          </div>
          <h2 className="text-[13px] font-semibold text-[hsl(var(--foreground))] tracking-[-0.01em] truncate">
            Smart UV Unwrap
          </h2>
        </div>
        <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] border border-border">
          PartUV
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


        {/* Viewport UV Checker Toggle */}
        <div className="flex items-center justify-between p-2.5 rounded-xl bg-[hsl(var(--surface-1))] border border-border">
          <div className="flex items-center gap-2">
            <div
              className="w-4 h-4 rounded border border-border"
              style={{
                backgroundImage: `conic-gradient(
                  var(--checker-dark) 0.25turn, var(--checker-light) 0.25turn 0.5turn,
                  var(--checker-dark) 0.5turn 0.75turn, var(--checker-light) 0.75turn
                )`,
                backgroundSize: '4px 4px',
              }}
            />
            <span className="text-xs font-medium text-[hsl(var(--foreground))]">Viewport UV Checker</span>
          </div>
          <button
            type="button"
            onClick={() => setShadingMode(shadingMode === 'uv-checker' ? 'textured' : 'uv-checker')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
              shadingMode === 'uv-checker'
                ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                : 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-4))] hover:text-white border border-border'
            }`}
          >
            {shadingMode === 'uv-checker' ? 'ON' : 'OFF'}
          </button>
        </div>

        <AdvancedSettingsFlyout label="Advanced UV Settings" open={isAdvancedOpen} onOpenChange={setIsAdvancedOpen} id="uv-advanced">
          <div className="space-y-3">
              {/* Distortion Tolerance */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[hsl(var(--muted-foreground))]">Distortion Tolerance</span>
                  <span className="font-mono text-[11px] text-[hsl(var(--primary))] font-semibold">
                    {distortionThreshold.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Distortion Tolerance"
                  min={1.0}
                  max={2.5}
                  step={0.05}
                  value={distortionThreshold}
                  onChange={(e) => setDistortionThreshold(parseFloat(e.target.value))}
                  style={{
                    background: `linear-gradient(to right, hsl(var(--primary)) 0%, hsl(var(--primary)) ${distortionPercentage}%, var(--overlay-white-10) ${distortionPercentage}%, var(--overlay-white-10) 100%)`,
                  }}
                  className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-[hsl(var(--primary))]"
                />
                <div className="flex justify-between text-[11px] font-mono text-[hsl(var(--muted-foreground))]">
                  <span>1.0x</span>
                  <span>1.25x</span>
                  <span>2.5x</span>
                </div>
              </div>



              {/* Export Format */}
              <div className="space-y-1 pt-2 border-t border-border">
                <span className="text-xs text-[hsl(var(--muted-foreground))] font-medium block">Export Format</span>
                <div className="grid grid-cols-2 gap-1">
                  {(['obj', 'glb'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setOutputFormat(fmt)}
                      className={`h-7 rounded-lg text-xs font-mono font-semibold uppercase transition-colors cursor-pointer ${
                        outputFormat === fmt
                          ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))]'
                          : 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-4))] hover:text-white border border-border'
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
            modelDetails={partUvDetail}
            values={modelAdvancedParams}
            onChange={(path, value) => {
              setModelAdvancedParams((prev) => setPathValue(prev, path, value));
            }}
            skipKeys={['distortion_threshold', 'output_format']}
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
                  {executionStep || 'Unwrapping UVs...'}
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
              onClick={handleRunUV}
              disabled={!hasValidMesh || isMeshUploading}
              className="w-full h-10 rounded-[10px] studio-cta-primary font-bold text-xs flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-55 disabled:cursor-not-allowed disabled:shadow-none"
            >
              <Grid3X3 className="w-3.5 h-3.5 text-black" />
              <span>Run Smart UV</span>
            </button>
            <div className="flex items-center justify-between text-[11px] text-[hsl(var(--muted-foreground))] px-1 font-mono">
              <span>PartUV</span>
              <span>{distortionThreshold.toFixed(2)}x · {outputFormat.toUpperCase()}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
