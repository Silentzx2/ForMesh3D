'use client';

import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useWorkspaceTool } from '../store/WorkspaceContext';
import { StudioAgent } from '@/components/icons/hugeicons-components';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';

/** Header shortcut for Agent mode using the unified studio Agent icon. */
export const AgentHeaderButton: React.FC = () => {
  const { mainNav, navigateToMain } = useWorkspaceTool();
  const reduceMotion = useReducedMotion() ?? false;
  const active = mainNav === 'agent';

  return (
    <SimpleTooltip label={active ? 'Agent mode is open' : 'Open Agent mode'} side="bottom">
      <motion.button
        type="button"
        onClick={() => navigateToMain('agent')}
        aria-label="Open Agent mode"
        aria-current={active ? 'page' : undefined}
        whileTap={reduceMotion ? undefined : { scale: 0.94 }}
        whileHover={reduceMotion ? undefined : { y: -1 }}
        className={`relative flex items-center gap-1.5 h-6 md:h-7 px-2 md:px-2.5 rounded-full border text-[10px] font-semibold cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          active
            ? 'border-[hsl(var(--brand-yellow))]/60 bg-[hsl(var(--brand-yellow))]/15 text-[hsl(var(--brand-yellow))] shadow-[0_0_12px_rgba(250,212,0,0.2)]'
            : 'liquid-glass-chip text-[hsl(var(--foreground))] hover:text-[hsl(var(--brand-yellow))] hover:border-[hsl(var(--brand-yellow))]/50'
        }`}
      >
        <StudioAgent
          weight="fill"
          className="w-3.5 h-3.5 text-[hsl(var(--brand-yellow))] shrink-0"
          aria-hidden="true"
        />
        <span className="hidden sm:inline">Agent</span>
      </motion.button>
    </SimpleTooltip>
  );
};
