'use client';

import React, { useEffect, useRef } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { SettingsIcon } from '@hugeicons/core-free-icons';
import { ChevronRight } from '@/components/icons/hugeicons-components';
import { shouldCloseFlyout } from '../utils/flyoutDismiss';

export interface AdvancedSettingsFlyoutProps {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  id?: string;
}

export const AdvancedSettingsFlyout: React.FC<AdvancedSettingsFlyoutProps> = ({
  label,
  open,
  onOpenChange,
  children,
  id = 'workspace-advanced-settings',
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!shouldCloseFlyout(e.target as Node, flyoutRef.current, triggerRef.current)) return;
      onOpenChange(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onOpenChange(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
        className="w-full h-9 shrink-0 px-3 rounded-xl border border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] flex items-center justify-between text-left hover:bg-[hsl(var(--surface-2))] hover:border-[hsl(var(--primary))]/45 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-200 cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
      >
        <span className="flex items-center gap-2">
          <HugeiconsIcon icon={SettingsIcon} size={14} className="text-[hsl(var(--primary))]" />
          <span className="text-xs font-medium text-[hsl(var(--foreground))]">{label}</span>
        </span>
        <ChevronRight
          className={`w-3.5 h-3.5 text-[hsl(var(--muted-foreground))] transition-transform duration-200 ease-out ${
            open ? 'rotate-90 text-[hsl(var(--primary))]' : ''
          }`}
        />
      </button>

      {open && (
        <div
          ref={flyoutRef}
          id={id}
          role="dialog"
          aria-label={label}
          className="workspace-advanced-flyout relative min-h-[2.75rem] p-3 rounded-xl bg-[hsl(var(--popover))] border border-[hsl(var(--border))] md:shadow-2xl space-y-3 animate-in fade-in zoom-in-95 duration-150"
        >
          <button
            type="button"
            onClick={() => { onOpenChange(false); triggerRef.current?.focus(); }}
            aria-label={`Close ${label}`}
            className="absolute right-2 top-2 w-6 h-6 rounded-md text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))] flex items-center justify-center cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
          >
            ✕
          </button>
          {children}
        </div>
      )}
    </>
  );
};
