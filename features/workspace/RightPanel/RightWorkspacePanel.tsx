import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useWorkspaceTool } from '../store/WorkspaceContext';

import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel, FolderOpenIcon, SlidersHorizontalIcon } from '@hugeicons/core-free-icons';
// Import panels
import { RightPropertyPanel } from './RightPropertyPanel';
import { RightAssetsPanel } from './RightAssetsPanel';

const RIGHT_PANEL_TABS: Array<{
  id: 'assets' | 'properties';
  label: string;
  icon: typeof FolderOpenIcon;
}> = [
  { id: 'assets', label: 'Assets', icon: FolderOpenIcon },
  { id: 'properties', label: 'Property', icon: SlidersHorizontalIcon },
];

export const RightWorkspacePanel: React.FC = () => {
  const {
    rightPanelMode,
    setRightPanelMode,
    setIsRightPanelOpen,
  } = useWorkspaceTool();
  const reduceMotion = useReducedMotion() ?? false;

  const currentActiveTab = rightPanelMode === 'assets' ? 'assets' : 'properties';

  return (
    <div id="right-workspace-panel" className="flex flex-col h-full w-full bg-[hsl(var(--surface-1))] text-xs select-none overflow-hidden">
      {/* Phone inspector is full-screen; give it an explicit way back to the viewport. */}
      <div className="flex justify-end px-2 pt-2 md:hidden">
        <button
          type="button"
          onClick={() => setIsRightPanelOpen(false)}
          aria-label="Close inspector"
          className="w-8 h-8 rounded-lg border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HugeiconsIcon icon={Cancel} size={16} className="w-4 h-4" />
        </button>
      </div>

      {/* Inset Segmented Tab Header with spring layoutId pill */}
      <div className="px-2 pt-2 pb-1.5 border-b border-border flex-shrink-0">
        <div className="relative h-8 p-0.5 flex items-center justify-center rounded-full bg-[hsl(var(--surface-0))] border border-border w-full">
          {RIGHT_PANEL_TABS.map((tab) => {
            const isActive = currentActiveTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRightPanelMode(tab.id)}
                className={`relative z-10 flex-1 flex items-center justify-center gap-1.5 h-full rounded-full text-xs transition-colors duration-150 cursor-pointer ${
                  isActive
                    ? 'text-[hsl(var(--background))] font-medium'
                    : 'text-[hsl(var(--muted-foreground))] hover:text-white'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="right-panel-tab-pill"
                    transition={
                      reduceMotion
                        ? { duration: 0 }
                        : { type: 'spring', stiffness: 360, damping: 32, mass: 0.6 }
                    }
                    aria-hidden="true"
                    className="absolute inset-0 -z-10 rounded-full bg-[hsl(var(--brand-yellow))] shadow-sm"
                  />
                )}
                <HugeiconsIcon icon={tab.icon} size={15} className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Panel Content */}
      <div className="flex-1 overflow-hidden bg-transparent">
        {rightPanelMode === 'assets' ? (
          <RightAssetsPanel />
        ) : (
          <RightPropertyPanel />
        )}
      </div>
    </div>
  );
};
