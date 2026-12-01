import React from 'react';
import { useWorkspace } from '../store/WorkspaceContext';

import { HugeiconsIcon } from '@hugeicons/react';
import { FolderOpenIcon, SlidersHorizontalIcon } from '@hugeicons/core-free-icons';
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
  } = useWorkspace();

  const currentActiveTab = rightPanelMode === 'assets' ? 'assets' : 'properties';

  return (
    <div id="right-workspace-panel" className="flex flex-col h-full w-full bg-gradient-to-b from-[hsl(var(--surface-2))]/40 to-[hsl(var(--surface-1))] shadow-[inset_0_1px_0_hsl(var(--foreground)/0.06)] text-xs select-none overflow-hidden">
      {/* Top Underline Tab Header (Assets / Property Switcher matching reference) */}
      <div className="h-10 px-3 flex items-stretch border-b border-[hsl(var(--border))] bg-transparent flex-shrink-0">
        <div className="flex-1 min-w-0 flex gap-2">
          {RIGHT_PANEL_TABS.map((tab) => {
            const isActive = currentActiveTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRightPanelMode(tab.id)}
                className={`relative flex-1 flex items-center justify-center gap-1.5 text-xs transition-colors cursor-pointer border-b-2 ${
                  isActive
                    ? 'border-[hsl(var(--foreground))] text-[hsl(var(--foreground))] font-semibold'
                    : 'border-transparent text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]'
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
