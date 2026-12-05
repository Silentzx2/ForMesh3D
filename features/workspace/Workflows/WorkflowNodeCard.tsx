'use client';

import React from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { HugeiconsIcon } from '@hugeicons/react';
import { AlertCircle, Trash2 } from '@hugeicons/core-free-icons';
import { Copy } from 'lucide-react';
import { CATEGORY_LABELS, getCatalogEntry, PORT_TYPE_META, type WorkflowFlowNode } from './workflowCore';

export const WorkflowNodeActionsContext = React.createContext<{
  onDuplicate?: (nodeId: string) => void;
  onDelete?: (nodeId: string) => void;
}>({});

export const WorkflowNodeCard: React.FC<NodeProps<WorkflowFlowNode>> = React.memo(({ id, data, selected }) => {
  const { onDuplicate, onDelete } = React.useContext(WorkflowNodeActionsContext);
  const spec = getCatalogEntry(data.nodeType);
  const selectedModel = spec?.models?.find((m) => m.id === data.modelId);
  const isUnavailable = Boolean(selectedModel && (!selectedModel.enabled || !selectedModel.ready));
  const hasError = Boolean(data.hasError);

  const borderClass = hasError
    ? 'border-[hsl(var(--destructive))] shadow-[0_0_0_1px_hsl(var(--destructive)/0.5)]'
    : selected
      ? 'border-[hsl(var(--primary))] shadow-[0_0_0_1px_hsl(var(--primary)/0.45),0_10px_28px_rgba(0,0,0,0.55)]'
      : isUnavailable
        ? 'border-[hsl(var(--orange-500))]/70'
        : 'border-[hsl(var(--border))] hover:border-white/25';

  const inputs = spec?.inputs ?? [];
  const outputs = spec?.outputs ?? [];

  return (
    <div
      className={`min-w-[232px] max-w-[272px] rounded-xl border bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] shadow-[0_8px_24px_rgba(0,0,0,0.45)] transition-colors ${borderClass}`}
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
          {hasError && (
            <span title={data.errorMessage || 'Validation error'} className="text-[hsl(var(--destructive))]">
              <HugeiconsIcon icon={AlertCircle} size={14} />
            </span>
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

      {/* Summary */}
      <div className="px-3 py-2 space-y-1 border-b border-[hsl(var(--border))]/60">
        <div className="flex items-center justify-between gap-2 text-[10px] text-[hsl(var(--muted-foreground))]">
          <span>{CATEGORY_LABELS[data.category]}</span>
          <span>Idle</span>
        </div>
        {spec?.supportsModelSelection && (
          <div className="text-[11px] font-medium truncate">
            {selectedModel ? (
              <span className={isUnavailable ? 'text-[hsl(var(--orange-500))]' : 'text-[hsl(var(--foreground))]'}>
                {selectedModel.name}
                {isUnavailable ? ' (Unavailable)' : ''}
              </span>
            ) : (
              <span className="text-[hsl(var(--destructive))]">No model selected</span>
            )}
          </div>
        )}
        {!spec?.supportsModelSelection && data.nodeType === 'text_input' && (
          <div className="text-[11px] text-[hsl(var(--muted-foreground))] truncate">
            {String(data.parameters?.prompt || '').trim() || 'Empty prompt'}
          </div>
        )}
      </div>

      {/* Ports */}
      <div className="py-2 space-y-1.5">
        {inputs.map((port) => {
          const meta = PORT_TYPE_META[port.dataType];
          return (
            <div key={`in-${port.id}`} className="relative flex items-center justify-between px-3 py-0.5 text-[11px]">
              <Handle
                type="target"
                position={Position.Left}
                id={port.id}
                style={{ backgroundColor: meta.color, borderColor: 'hsl(var(--surface-0))' }}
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
                style={{ backgroundColor: meta.color, borderColor: 'hsl(var(--surface-0))' }}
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
