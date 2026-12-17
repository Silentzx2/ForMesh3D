'use client';

import React from 'react';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { LoaderCircleIcon, CheckIcon, AlertCircleIcon } from '@hugeicons/core-free-icons';

/** Internal progress state machine: empty → loading → completed → error. */
export type ProgressStageStatus = 'empty' | 'loading' | 'completed' | 'error';

export interface JobProgressStageProps {
  label: string;
  status?: ProgressStageStatus;
  className?: string;
}

/**
 * JobProgressStage — label chip + status icon (spinner / check / alert).
 *
 * Status-driven icon:
 *   empty   → no icon (label chip only)
 *   loading → spinning LoaderCircleIcon
 *   completed → CheckIcon (green)
 *   error   → AlertCircleIcon (rose)
 *
 * No duplicated progress state: status is derived from the single source of truth
 * (useWorkspace executionStatus/executionStep/executionProgress) passed in by the consumer.
 */
export const JobProgressStage: React.FC<JobProgressStageProps> = React.memo(function JobProgressStage({
  label,
  status = 'empty',
  className = '',
}) {
  const config: Record<ProgressStageStatus, { icon: IconSvgElement | null; color: string; animate: boolean }> = {
    empty: { icon: null, color: 'var(--status-idle)', animate: false },
    loading: { icon: LoaderCircleIcon, color: 'hsl(var(--primary))', animate: true },
    completed: { icon: CheckIcon, color: 'var(--status-success)', animate: false },
    error: { icon: AlertCircleIcon, color: 'var(--status-error)', animate: false },
  };

  const cfg = config[status];

  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 max-w-full overflow-hidden px-2 py-0.5 rounded-full border text-[9px] font-medium leading-none capitalize',
        'border-transparent bg-transparent',
        status === 'loading' ? 'border-[hsl(var(--primary))]/40 text-[hsl(var(--primary))]' : '',
        status === 'completed' ? 'border-[hsl(var(--status-success))]/40 text-[hsl(var(--status-success))]' : '',
        status === 'error' ? 'border-[hsl(var(--status-danger))]/40 text-[hsl(var(--status-danger))]' : '',
        className,
      ].filter(Boolean).join(' ')}
    >
      {cfg.icon && (
        <HugeiconsIcon icon={cfg.icon} size={10} className={`flex-shrink-0 ${cfg.animate ? 'animate-spin' : ''}`} />
      )}
      <span className="truncate">{label}</span>
    </span>
  );
});

JobProgressStage.displayName = 'JobProgressStage';
