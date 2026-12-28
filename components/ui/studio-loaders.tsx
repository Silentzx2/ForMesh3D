import React from 'react';
import { cn } from '@/lib/utils';

interface LoaderProps {
  className?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

const RING_SIZES = {
  xs: 'h-3 w-3',
  sm: 'h-3.5 w-3.5',
  md: 'h-4 w-4',
  lg: 'h-6 w-6',
};

/**
 * Minimal precision dual-arc ring loader (replaces generic Loader2 spinners).
 * GPU-composited transform rotation with a subtle --brand-yellow leading arc.
 */
export function PrecisionRingLoader({ className, size = 'md' }: LoaderProps) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={cn('relative inline-flex shrink-0 items-center justify-center', RING_SIZES[size], className)}
    >
      <span
        aria-hidden="true"
        className="absolute inset-0 rounded-full border-[1.5px] border-white/15"
      />
      <span
        aria-hidden="true"
        className="absolute inset-0 rounded-full border-[1.5px] border-transparent border-t-[hsl(var(--brand-yellow))] border-r-white/70 motion-safe:animate-spin"
      />
    </span>
  );
}

/**
 * Three staggered liquid-glass dots for Agent thinking / streaming states.
 */
export function LiquidThinkingDots({ className }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="Thinking"
      className={cn('inline-flex items-center gap-1', className)}
    >
      <span className="liquid-dot h-1.5 w-1.5 rounded-full bg-[hsl(var(--brand-yellow))]" />
      <span className="liquid-dot h-1.5 w-1.5 rounded-full bg-white/85 [animation-delay:160ms]" />
      <span className="liquid-dot h-1.5 w-1.5 rounded-full bg-[hsl(var(--brand-yellow))]/80 [animation-delay:320ms]" />
    </span>
  );
}
