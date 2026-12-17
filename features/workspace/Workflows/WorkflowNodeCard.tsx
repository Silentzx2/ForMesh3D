'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { HugeiconsIcon } from '@hugeicons/react';
import { AlertCircle, Trash2 } from '@hugeicons/core-free-icons';
import { Box, CheckCircle2, Copy, Eye, Image as ImageIcon, Loader2, Upload, X } from 'lucide-react';
import {
  CATEGORY_LABELS,
  getCatalogEntry,
  PORT_TYPE_META,
  type WorkflowFlowNode,
  type WorkflowNodeStatus,
  type NodeCatalogEntry,
} from './workflowCore';

export interface ConnectionValidationState {
  sourceNodeId?: string;
  sourceHandle?: string;
  validTargets: string[];
  invalidTargets: string[];
}

export const WorkflowNodeActionsContext = React.createContext<{
  catalog?: NodeCatalogEntry[];
  onDuplicate?: (nodeId: string) => void;
  onDelete?: (nodeId: string) => void;
  onUploadFile?: (nodeId: string, file: File) => void;
  onClearInput?: (nodeId: string) => void;
  onOpenAssetInViewport?: (assetId: string) => void;
  connectionValidation?: ConnectionValidationState;
}>({});

function formatBytes(bytes?: number): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const STATUS_META: Record<WorkflowNodeStatus, { label: string; badgeClass: string }> = {
  idle: {
    label: 'Idle',
    badgeClass: 'text-[hsl(var(--muted-foreground))] bg-[hsl(var(--surface-2))] border-border',
  },
  incomplete: {
    label: 'Needs input',
    badgeClass: 'text-[hsl(var(--status-warning))] bg-[hsl(var(--status-warning))]/10 border-[hsl(var(--status-warning))]/30',
  },
  invalid: {
    label: 'Invalid',
    badgeClass: 'text-[hsl(var(--destructive))] bg-[hsl(var(--destructive))]/15 border-[hsl(var(--destructive))]/40',
  },
  uploading: {
    label: 'Uploading',
    badgeClass: 'text-[hsl(var(--primary))] bg-[hsl(var(--primary))]/15 border-[hsl(var(--primary))]/35',
  },
  unavailable: {
    label: 'Unavailable',
    badgeClass: 'text-[hsl(var(--status-warning))] bg-[hsl(var(--status-warning))]/15 border-[hsl(var(--status-warning))]/35',
  },
  running: {
    label: 'Running',
    badgeClass: 'text-[hsl(var(--primary))] bg-[hsl(var(--primary))]/15 border-[hsl(var(--primary))]/40',
  },
  completed: {
    label: 'Done',
    badgeClass: 'text-[hsl(var(--status-success))] bg-[hsl(var(--status-success))]/15 border-[hsl(var(--status-success))]/35',
  },
  failed: {
    label: 'Failed',
    badgeClass: 'text-[hsl(var(--destructive))] bg-[hsl(var(--destructive))]/15 border-[hsl(var(--destructive))]/40',
  },
  cancelled: {
    label: 'Cancelled',
    badgeClass: 'text-[hsl(var(--muted-foreground))] bg-[hsl(var(--surface-4))]/15 border-[hsl(var(--border))]/35',
  },
};

export const WorkflowNodeCard: React.FC<NodeProps<WorkflowFlowNode>> = React.memo(({ id, data, selected }) => {
  const { catalog, onDuplicate, onDelete, onUploadFile, onClearInput, onOpenAssetInViewport, connectionValidation } = React.useContext(WorkflowNodeActionsContext);
  const spec = getCatalogEntry(data.nodeType, catalog);
  const selectedModel = spec?.models?.find((m) => m.id === data.modelId);
  const isUnavailable = Boolean(selectedModel && (!selectedModel.enabled || !selectedModel.ready));
  const hasError = Boolean(data.hasError);

  const inputs = spec?.inputs ?? [];
  const outputs = spec?.outputs ?? [];
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [data.previewUrl]);

  const boundId = data.inputBindings?.asset_id || data.inputBindings?.file_id;
  const isMediaInput = data.nodeType === 'image_input' || data.nodeType === 'mesh_input';
  const isOutputMesh = data.nodeType === 'output_mesh';
  const isEmptyPrompt = data.nodeType === 'text_input' && !String(data.parameters?.prompt || '').trim();
  const showPreview = Boolean(data.previewUrl && !imgFailed);

  const effectiveStatus: WorkflowNodeStatus =
    data.status && data.status !== 'idle'
      ? data.status
      : hasError
        ? 'invalid'
        : isUnavailable
          ? 'unavailable'
          : (isMediaInput && !boundId) || isEmptyPrompt
            ? 'incomplete'
            : 'idle';

  const statusMeta =
    effectiveStatus === 'incomplete' && isEmptyPrompt
      ? { ...STATUS_META.incomplete, label: 'Needs prompt' }
      : STATUS_META[effectiveStatus];

  const borderClass = isDragOver
    ? 'border-[hsl(var(--primary))] shadow-[0_0_0_2px_hsl(var(--primary)/0.35),0_12px_28px_var(--overlay-black-60)]'
    : effectiveStatus === 'invalid' || effectiveStatus === 'failed'
      ? 'border-[hsl(var(--destructive))] shadow-[0_0_0_1px_hsl(var(--destructive)/0.5)]'
      : effectiveStatus === 'running' || effectiveStatus === 'uploading'
        ? 'border-[hsl(var(--primary))] shadow-[0_0_0_1px_hsl(var(--primary)/0.45)]'
        : selected
          ? 'border-[hsl(var(--primary))] shadow-[0_0_0_1px_hsl(var(--primary)/0.45),0_10px_28px_var(--overlay-black-55)]'
          : effectiveStatus === 'unavailable'
            ? 'border-[hsl(var(--status-warning))]/60'
            : effectiveStatus === 'completed'
              ? 'border-[hsl(var(--status-success))]/50'
              : 'border-[hsl(var(--border))] hover:border-border';

  const fileExt =
    data.fileMeta?.ext ||
    (data.inputLabel && data.inputLabel.includes('.')
      ? data.inputLabel.split('.').pop()?.toUpperCase()
      : undefined);
  const fileSizeLabel = formatBytes(data.fileMeta?.size);

  return (
    <div
      style={{ contain: 'layout style' }}
      className={`min-w-[244px] max-w-[280px] rounded-xl border bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] shadow-[0_8px_24px_var(--overlay-black-45)] transition-colors ${borderClass}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] rounded-t-xl">
        <div className="min-w-0 flex items-center gap-1.5">
          <span className="text-xs font-semibold truncate">{data.label}</span>
          <span className="text-[10px] font-mono text-[hsl(var(--muted-foreground))]">
            v{data.nodeVersion}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {(effectiveStatus === 'invalid' || effectiveStatus === 'failed') && (
            <span title={data.errorMessage || 'Validation error'} className="text-[hsl(var(--destructive))]">
              <HugeiconsIcon icon={AlertCircle} size={14} />
            </span>
          )}
          {effectiveStatus === 'completed' && (
            <CheckCircle2 className="w-3.5 h-3.5 text-[hsl(var(--status-success))]" />
          )}
          {(effectiveStatus === 'uploading' || effectiveStatus === 'running') && (
            <Loader2 className="w-3.5 h-3.5 text-[hsl(var(--primary))] motion-safe:animate-spin" />
          )}
          {selected && (
            <>
              <button
                type="button"
                aria-label={`Duplicate ${data.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDuplicate?.(id);
                }}
                className="p-1 rounded hover:bg-[hsl(var(--surface-3))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
              >
                <Copy className="w-3 h-3" />
              </button>
              <button
                type="button"
                aria-label={`Delete ${data.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete?.(id);
                }}
                className="p-1 rounded hover:bg-[hsl(var(--destructive))]/20 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--destructive))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
              >
                <HugeiconsIcon icon={Trash2} size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Summary & Media Stage */}
      <div className="px-3 py-2 space-y-2 border-b border-[hsl(var(--border))]/60">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="text-[hsl(var(--muted-foreground))]">{CATEGORY_LABELS[data.category]}</span>
          <span className={`px-1.5 py-0.5 rounded-full border font-medium leading-none ${statusMeta.badgeClass}`}>
            {statusMeta.label}
          </span>
        </div>

        {spec?.supportsModelSelection && (
          <div className="text-[11px] font-medium truncate">
            {selectedModel ? (
              <span className={isUnavailable ? 'text-[hsl(var(--status-warning))]' : 'text-[hsl(var(--foreground))]'}>
                {selectedModel.name}
                {isUnavailable ? ' (Unavailable)' : ''}
              </span>
            ) : (
              <span className="text-[hsl(var(--destructive))]">No model selected</span>
            )}
          </div>
        )}

        {!spec?.supportsModelSelection && data.nodeType === 'text_input' && (
          <div className="text-[11px] text-[hsl(var(--muted-foreground))] line-clamp-2">
            {String(data.parameters?.prompt || '').trim() || 'Enter prompt in Inspector'}
          </div>
        )}

        {isOutputMesh && (
          <div className="nodrag nopan space-y-1.5">
            {data.outputAssetId ? (
              <div className="rounded-lg overflow-hidden border border-[hsl(var(--status-success))]/35 bg-[var(--panel-preview-bg)]">
                {showPreview && (
                  <div className="h-24 w-full flex items-center justify-center bg-[radial-gradient(var(--overlay-white-07)_1px,transparent_1px)] [background-size:12px_12px] p-1">
                    <img
                      src={data.previewUrl}
                      alt={data.label}
                      onError={() => setImgFailed(true)}
                      className="max-h-full max-w-full object-contain rounded"
                    />
                  </div>
                )}
                <div className="p-2 flex items-center justify-between gap-2 bg-black/50">
                  <div className="min-w-0">
                    <div className="text-[10.5px] font-medium text-[hsl(var(--status-success))] truncate">
                      {String(data.parameters?.label || 'Final Output')}
                    </div>
                    <div className="text-[9.5px] font-mono text-[hsl(var(--muted-foreground))] truncate">
                      {data.outputAssetId}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (data.outputAssetId) onOpenAssetInViewport?.(data.outputAssetId);
                    }}
                    className="shrink-0 h-7 px-2 rounded-md bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] text-[10.5px] font-semibold inline-flex items-center gap-1 hover:opacity-90 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                  >
                    <Eye className="w-3 h-3" /> Open in 3D
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--surface-0))]/70 px-2.5 py-3 text-center space-y-0.5">
                <div className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                  {String(data.parameters?.label || 'Final Output')}
                </div>
                <div className="text-[9.5px] text-[hsl(var(--muted-foreground))]">
                  Connect upstream MESH &amp; run workflow
                </div>
              </div>
            )}
          </div>
        )}

        {(isMediaInput || (!isOutputMesh && showPreview)) && (
          <div
            className="nodrag nopan"
            onDragOver={(e) => {
              if (!isMediaInput) return;
              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'copy';
              setIsDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!isMediaInput) return;
              e.stopPropagation();
              setIsDragOver(false);
            }}
            onDrop={(e) => {
              if (!isMediaInput) return;
              e.preventDefault();
              e.stopPropagation();
              setIsDragOver(false);
              const file = e.dataTransfer.files?.[0];
              if (file) onUploadFile?.(id, file);
            }}
          >
            {isMediaInput && (
              <input
                ref={fileInputRef}
                type="file"
                accept={
                  data.nodeType === 'image_input'
                    ? 'image/png,image/jpeg,image/webp'
                    : '.glb,.gltf,.obj,.ply,.stl'
                }
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) onUploadFile?.(id, file);
                }}
              />
            )}

            {showPreview ? (
              <div className="group/media relative rounded-lg overflow-hidden border border-[hsl(var(--border))] bg-[var(--panel-preview-bg)]">
                <div className="relative h-28 w-full flex items-center justify-center bg-[radial-gradient(var(--overlay-white-07)_1px,transparent_1px)] [background-size:12px_12px] p-1.5">
                  <img
                    src={data.previewUrl}
                    alt={data.inputLabel || data.label}
                    onError={() => setImgFailed(true)}
                    className="max-h-full max-w-full object-contain rounded"
                  />
                  {effectiveStatus === 'uploading' && (
                    <div className="absolute inset-0 bg-black/65 flex items-center justify-center gap-1.5 text-[11px] font-medium text-white">
                      <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin text-[hsl(var(--primary))]" />
                      Uploading...
                    </div>
                  )}
                  {isMediaInput && effectiveStatus !== 'uploading' && (
                    <div className="absolute top-1.5 right-1.5 flex items-center gap-1 sm:opacity-0 sm:group-hover/media:opacity-100 sm:group-focus-within/media:opacity-100 transition-opacity">
                      <button
                        type="button"
                        aria-label={`Replace ${data.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          fileInputRef.current?.click();
                        }}
                        className="p-1 rounded bg-[hsl(var(--surface-3))] hover:bg-black text-[hsl(var(--foreground))] border border-border cursor-pointer"
                      >
                        <Upload className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Clear ${data.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onClearInput?.(id);
                        }}
                        className="p-1 rounded bg-[hsl(var(--surface-3))] hover:bg-red-950 text-[hsl(var(--foreground))] hover:text-[hsl(var(--destructive))] border border-border cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
                {(data.inputLabel || boundId) && (
                  <div className="flex items-center justify-between gap-1.5 px-2 py-1 bg-black/70 border-t border-border text-[10px]">
                    <span className="truncate text-[hsl(var(--foreground))]">{data.inputLabel || boundId}</span>
                    {(fileExt || fileSizeLabel) && (
                      <span className="shrink-0 font-mono text-[9.5px] text-[hsl(var(--muted-foreground))]">
                        {[fileExt, fileSizeLabel].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ) : boundId ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--surface-0))] px-2.5 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-md bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] flex items-center justify-center shrink-0">
                    {data.nodeType === 'image_input' ? (
                      <ImageIcon className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
                    ) : (
                      <Box className="w-3.5 h-3.5 text-[hsl(var(--status-warning))]" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-[hsl(var(--foreground))] truncate">
                      {data.inputLabel || boundId}
                    </div>
                    <div className="text-[9.5px] font-mono text-[hsl(var(--muted-foreground))] truncate">
                      {[fileExt || (data.nodeType === 'image_input' ? 'IMAGE' : 'MESH'), fileSizeLabel].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                </div>
                {isMediaInput && (
                  <button
                    type="button"
                    aria-label={`Clear ${data.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onClearInput?.(id);
                    }}
                    className="p-1 rounded hover:bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={effectiveStatus === 'uploading'}
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className={`w-full rounded-lg border border-dashed px-3 py-3 flex flex-col items-center justify-center gap-1 text-center transition-colors cursor-pointer ${
                  isDragOver
                    ? 'border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10 text-[hsl(var(--foreground))]'
                    : 'border-[hsl(var(--border))] bg-[hsl(var(--surface-0))]/70 hover:border-border text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]'
                }`}
              >
                {effectiveStatus === 'uploading' ? (
                  <Loader2 className="w-4 h-4 motion-safe:animate-spin text-[hsl(var(--primary))]" />
                ) : data.nodeType === 'image_input' ? (
                  <ImageIcon className="w-4 h-4 text-[hsl(var(--primary))]" />
                ) : (
                  <Box className="w-4 h-4 text-[hsl(var(--status-warning))]" />
                )}
                <span className="text-[11px] font-medium">
                  {effectiveStatus === 'uploading'
                    ? 'Uploading...'
                    : isDragOver
                      ? 'Drop file to bind'
                      : data.nodeType === 'image_input'
                        ? 'Drop image or click to upload'
                        : 'Drop mesh or click to upload'}
                </span>
                <span className="text-[9.5px] text-[hsl(var(--muted-foreground))]">
                  {data.nodeType === 'image_input' ? 'PNG, JPG, WEBP' : 'GLB, GLTF, OBJ, PLY, STL'}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Ports */}
      <div className="py-2 space-y-1.5">
        {inputs.map((port) => {
          const meta = PORT_TYPE_META[port.dataType];
          const targetKey = `${id}:${port.id}`;
          const isValidTarget = connectionValidation?.validTargets?.includes(targetKey);
          const isInvalidTarget = connectionValidation?.invalidTargets?.includes(targetKey);
          const isTargetHighlighted = connectionValidation?.sourceNodeId && 
            (isValidTarget || isInvalidTarget);
          
          return (
            <div key={`in-${port.id}`} className="relative flex items-center justify-between px-3 py-0.5 text-[11px]">
              <Handle
                type="target"
                position={Position.Left}
                id={port.id}
                style={{ 
                  backgroundColor: isValidTarget ? 'hsl(var(--primary))' : isInvalidTarget ? 'hsl(var(--destructive))' : meta.color, 
                  borderColor: isTargetHighlighted ? (isValidTarget ? 'hsl(var(--primary))' : 'hsl(var(--destructive))') : 'hsl(var(--surface-0))',
                  boxShadow: isValidTarget ? '0 0 8px hsl(var(--primary))' : isInvalidTarget ? '0 0 8px hsl(var(--destructive))' : 'none',
                  transition: 'all 150ms ease',
                }}
                className="!w-2.5 !h-2.5 !border-2 !-left-[5px]"
              />
              <span className="text-[hsl(var(--foreground))] truncate">
                {port.label}
                {port.required ? <span className="text-[hsl(var(--primary))] ml-0.5">*</span> : null}
              </span>
              <span className="text-[10px] font-mono" style={{ color: meta.color }}>
                {port.dataType}
              </span>
            </div>
          );
        })}

        {outputs.map((port) => {
          const meta = PORT_TYPE_META[port.dataType];
          const isSourceHighlighted = connectionValidation?.sourceNodeId === id && 
            connectionValidation?.sourceHandle === port.id;
          
          return (
            <div key={`out-${port.id}`} className="relative flex items-center justify-between px-3 py-0.5 text-[11px]">
              <span className="text-[10px] font-mono" style={{ color: meta.color }}>
                {port.dataType}
              </span>
              <span className="text-[hsl(var(--foreground))] truncate">{port.label}</span>
              <Handle
                type="source"
                position={Position.Right}
                id={port.id}
                style={{ 
                  backgroundColor: meta.color, 
                  borderColor: isSourceHighlighted ? 'hsl(var(--primary))' : 'hsl(var(--surface-0))',
                  boxShadow: isSourceHighlighted ? '0 0 8px hsl(var(--primary))' : 'none',
                  transition: 'all 150ms ease',
                }}
                className="!w-2.5 !h-2.5 !border-2 !-right-[5px]"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
});

WorkflowNodeCard.displayName = 'WorkflowNodeCard';
