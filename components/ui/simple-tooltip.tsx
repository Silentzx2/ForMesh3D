'use client';

import * as React from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface SimpleTooltipProps {
  label: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  tooltipClassName?: string;
  description?: React.ReactNode;
}

export const SimpleTooltip: React.FC<SimpleTooltipProps> = ({
  label,
  children,
  side = 'right',
  className = '',
  tooltipClassName = '',
  description,
}) => {
  const triggerChild = React.isValidElement(children) ? (
    children
  ) : (
    <span className={cn('inline-flex', className)}>{children}</span>
  );

  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>{triggerChild}</TooltipTrigger>
      <TooltipContent
        side={side}
        className={cn(
          (typeof label === 'string' && !description) ? 'whitespace-nowrap' : 'min-w-[180px] whitespace-normal',
          tooltipClassName
        )}
      >
        {label}
        {description && (
          <div className="text-[11px] text-[hsl(var(--muted-foreground))] mt-1">{description}</div>
        )}
      </TooltipContent>
    </Tooltip>
  );
};
