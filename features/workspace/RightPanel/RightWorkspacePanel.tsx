import React from 'react';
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

  const currentActiveTab = rightPanelMode === 'assets' ? 'assets' : 'properties';

  return (
    <div id="right-workspace-panel" className="flex flex-col h-full w-full bg-[hsl(var(--surface-1))] text-xs select-none overflow-hidden">
      {/* Phone inspector is full-screen; give it an explicit way back to the viewport. */}
      <div className="flex justify-end px-2 pt-2 md:hidden">
        <button
          type="button"
          onClick={() => setIsRightPanelOpen(false)}
          aria-label="Close inspector"
          className="w-8 h-8 rounded-lg border border-white/[0.1] bg-[hsl(var(--surface-2))] text-zinc-300 hover:text-white flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HugeiconsIcon icon={Cancel} size={16} className="w-4 h-4" />
        </button>
      </div>

      {/* Inset Segmented Tab Header so the right panel's rounded border stays visible */}
      <div className="px-2 pt-2 pb-1.5 border-b border-white/[0.08] flex-shrink-0">
        <div className="relative h-8 p-0.5 flex items-center justify-center rounded-full bg-[hsl(var(--surface-0))] border border-white/[0.08] w-full">
          <div
            aria-hidden="true"
            className="absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-full bg-[hsl(var(--foreground))] shadow-sm transition-transform duration-300 ease-out pointer-events-none"
            style={{ transform: `translateX(${currentActiveTab === 'assets' ? '0%' : '100%'})` }}
          />
          {RIGHT_PANEL_TABS.map((tab) => {
            const isActive = currentActiveTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRightPanelMode(tab.id)}
                className={`relative z-10 flex-1 flex items-center justify-center gap-1.5 h-full rounded-full text-xs transition-colors duration-200 cursor-pointer ${
                  isActive
                    ? 'text-[hsl(var(--background))] font-medium'
                    : 'text-zinc-300 hover:text-white hover:bg-[hsl(var(--surface-2))]'
                }`}
              >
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
