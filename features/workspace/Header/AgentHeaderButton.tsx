'use client';

import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useWorkspaceTool } from '../store/WorkspaceContext';
import { OutlineBotIcon } from '@/components/icons/outline/bot';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';

/** Header shortcut for Agent mode, using the beUI bot icon with a subtle idle pulse. */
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
            ? 'border-primary/60 bg-primary/15 text-primary'
            : 'border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-primary hover:border-primary/50'
        }`}
      >
        <motion.span
          aria-hidden="true"
          className="relative inline-flex items-center justify-center"
          animate={reduceMotion ? undefined : { rotate: [0, -8, 8, 0] }}
          transition={{ duration: 0.9, repeat: Infinity, repeatDelay: 2.1, ease: 'easeInOut' }}
        >
          {!reduceMotion && (
            <motion.span
              className="absolute inset-0 rounded-full bg-primary/40"
              animate={{ scale: [1, 1.9], opacity: [0.55, 0] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
            />
          )}
          <OutlineBotIcon size={14} className="relative z-10" />
        </motion.span>
        <span className="hidden sm:inline">Agent</span>
      </motion.button>
    </SimpleTooltip>
  );
};
