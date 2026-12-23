'use client';

import React from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface StudioSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface StudioSelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: StudioSelectOption[];
  placeholder?: string;
  ariaLabel: string;
  disabled?: boolean;
  triggerClassName?: string;
  id?: string;
}

/**
 * Project-wide Radix styled dropdown replacement for raw HTML <select>.
 */
export const StudioSelect: React.FC<StudioSelectProps> = ({
  value,
  onValueChange,
  options,
  placeholder = 'Select option',
  ariaLabel,
  disabled = false,
  triggerClassName,
  id,
}) => {
  const selectedOption = options.find((opt) => opt.value === value);

  return (
    <Select.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <Select.Trigger
        id={id}
        aria-label={ariaLabel}
        className={cn(
          'w-full h-8 px-2.5 rounded-lg border border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] text-xs font-medium text-[hsl(var(--foreground))] flex items-center justify-between gap-2 hover:bg-[hsl(var(--surface-1))] hover:border-[hsl(var(--primary))]/45 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))] transition-colors',
          triggerClassName,
        )}
      >
        <span className="min-w-0 flex-1 overflow-hidden text-left">
          <Select.Value placeholder={placeholder}>
            <span className="truncate block">
              {selectedOption?.label ?? placeholder}
            </span>
          </Select.Value>
        </span>
        <Select.Icon className="flex-shrink-0">
          <ChevronDown className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          className="z-[130] min-w-[200px] max-w-[320px] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-xl"
        >
          <Select.Viewport className="max-h-60 overflow-y-auto">
            {options.map((opt) => (
              <Select.Item
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
                className="relative flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none outline-none data-[disabled]:opacity-40 data-[disabled]:cursor-not-allowed data-[highlighted]:bg-[hsl(var(--surface-3))]"
              >
                <div className="min-w-0 flex-1">
                  <Select.ItemText>{opt.label}</Select.ItemText>
                  {opt.description && (
                    <div className="text-[10px] text-[hsl(var(--muted-foreground))] truncate mt-0.5">
                      {opt.description}
                    </div>
                  )}
                </div>
                <Select.ItemIndicator className="flex-shrink-0">
                  <Check className="w-3 h-3 text-[hsl(var(--primary))]" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
};
