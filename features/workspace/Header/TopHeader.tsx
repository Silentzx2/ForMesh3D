import React, { useState, useEffect, useRef } from 'react';
import { useWorkspaceTool, useWorkspaceSystem } from '../store/WorkspaceContext';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { CommandPalette } from '../CommandPalette';
import { useUIStore } from '@/stores/useUIStore';
import { ResourceMonitor } from './ResourceMonitor';
import { RecentJobsChip } from './RecentJobsChip';
import { NotificationCenter } from '../Notifications/NotificationCenter';
import { MCPConnectionManager } from './MCPConnectionManager';
import { AgentHeaderButton } from './AgentHeaderButton';

import { HugeiconsIcon } from '@hugeicons/react';
import {
  Box,
  CheckIcon,
  ChevronDown,
  HexagonIcon,
  LayersIcon,
  Menu,
  SparklesIcon,
} from '@hugeicons/core-free-icons';

interface TopHeaderProps {
  onMobileMenuToggle?: () => void;
  isMobileNavOpen?: boolean;
}

export const TopHeader: React.FC<TopHeaderProps> = ({ onMobileMenuToggle, isMobileNavOpen }) => {
  const { activeTool, navigateToTool } = useWorkspaceTool();
  const { systemStats } = useWorkspaceSystem();

  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const closeOther = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== 'workspace-mode') setWorkspaceMenuOpen(false);
    };
    window.addEventListener('workspace-header-popover-open', closeOther);
    return () => window.removeEventListener('workspace-header-popover-open', closeOther);
  }, []);
  // Close dropdown on outside click or Escape key
  useEffect(() => {
    if (!workspaceMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (workspaceMenuRef.current && !workspaceMenuRef.current.contains(e.target as Node)) {
        setWorkspaceMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorkspaceMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [workspaceMenuOpen]);

  return (
    <header
      id="persistent-top-header"
      className="h-9 px-2 bg-[hsl(var(--surface-3))] border-b border-border flex items-center justify-between select-none z-50 text-xs w-full flex-shrink-0 min-w-0 md:h-9 md:px-2 md:bg-[hsl(var(--surface-3))] md:rounded-[10px] md:overflow-visible md:border md:border-border md:shadow-[0_1px_0_var(--overlay-white-04)_inset]"
    >
      {/* Left Branding & Mode Dropdown */}
      <div className="flex items-center gap-2 md:gap-2.5 min-w-0">
        {/* Mobile menu button */}
        <button
          type="button"
          onClick={onMobileMenuToggle}
          className="group md:hidden p-1 rounded-md text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] transition-colors duration-150 flex-shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={isMobileNavOpen ? 'Close menu' : 'Open menu'}
        >
          <HugeiconsIcon icon={Menu} size={14} className="w-3.5 h-3.5" />
        </button>

        {/* Brand Studio Logo (ForMesh 3D) */}
        <button
          type="button"
          onClick={() => navigateToTool('model')}
          aria-label="ForMesh 3D Home"
          className="flex items-center gap-1.5 cursor-pointer group py-0.5 px-1 -ml-1 rounded-md flex-shrink-0 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {/* Stylized Logo Cube */}
          <span
            aria-hidden="true"
            className="w-4 h-4 md:w-5 md:h-5 rounded-[4px] md:rounded-[5px] bg-[hsl(var(--brand-yellow))] flex items-center justify-center text-black font-black text-[9px] tracking-tighter transition-transform duration-150 group-hover:scale-105"
          >
            <svg viewBox="0 0 24 24" className="w-2.5 h-2.5 md:w-3 md:h-3 fill-current">
              <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
            </svg>
          </span>
          <span className="font-extrabold text-[11px] tracking-wider text-[hsl(var(--brand-yellow))] uppercase font-sans hidden sm:inline transition-colors duration-150">
            ForMesh <span className="text-[hsl(var(--brand-yellow))] font-black">3D</span>
          </span>
        </button>

        {/* 3D Workspace Mode Switcher Dropdown - hidden on mobile */}
        <div ref={workspaceMenuRef} className="relative hidden md:block">
          <button
            type="button"
            id="btn-workspace-switcher"
            aria-expanded={workspaceMenuOpen}
            onClick={() => { const nextOpen = !workspaceMenuOpen; if (nextOpen) window.dispatchEvent(new CustomEvent('workspace-header-popover-open', { detail: 'workspace-mode' })); setWorkspaceMenuOpen(nextOpen); }}
            className="group h-7 px-2.5 rounded-full bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] hover:border-border hover:bg-[hsl(var(--surface-3))] flex items-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-[hsl(var(--foreground))] group-hover:text-white text-[10px] font-semibold flex gap-1 items-center transition-colors duration-200">
              <span className="text-primary font-bold">3D Workspace</span>
              <HugeiconsIcon
                icon={ChevronDown}
                size={14}
                className={`w-3.5 h-3.5 text-[hsl(var(--muted-foreground))] group-hover:text-[hsl(var(--foreground))] transition-transform duration-200 ${
                  workspaceMenuOpen ? 'rotate-180 text-primary' : 'group-hover:scale-105'
                }`}
              />
            </span>
          </button>

          {workspaceMenuOpen && (
            <div className="absolute top-full left-0 mt-1.5 min-w-[200px] w-max py-1 rounded-xl bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] shadow-2xl z-50 animate-in fade-in zoom-in-95 duration-100">
              <div className="px-2.5 py-1 text-[9px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                Workspace Modes
              </div>
              <button
                onClick={() => { navigateToTool('model'); setWorkspaceMenuOpen(false); }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] transition-colors cursor-pointer ${
                  activeTool === 'model'
                    ? 'bg-[hsl(var(--surface-2))] text-primary font-bold'
                    : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-1))] hover:text-white'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <HugeiconsIcon icon={Box} size={13} className="w-3 h-3 text-primary" />
                  <span>3D Model Studio</span>
                </div>
                {activeTool === 'model' && <HugeiconsIcon icon={CheckIcon} size={13} className="w-3 h-3 text-primary" />}
              </button>
              <button
                onClick={() => { navigateToTool('remesh'); setWorkspaceMenuOpen(false); }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] transition-colors cursor-pointer ${
                  activeTool === 'remesh'
                    ? 'bg-[hsl(var(--surface-2))] text-primary font-bold'
                    : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-1))] hover:text-white'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <HugeiconsIcon icon={HexagonIcon} size={13} className="w-3 h-3 text-primary" />
                  <span>Quad Remesh (Poly)</span>
                </div>
                {activeTool === 'remesh' && <HugeiconsIcon icon={CheckIcon} size={13} className="w-3 h-3 text-primary" />}
              </button>
              <button
                onClick={() => { navigateToTool('texture'); setWorkspaceMenuOpen(false); }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] transition-colors cursor-pointer ${
                  activeTool === 'texture'
                    ? 'bg-[hsl(var(--surface-2))] text-primary font-bold'
                    : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-1))] hover:text-white'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <HugeiconsIcon icon={LayersIcon} size={13} className="w-3 h-3 text-primary" />
                  <span>PBR Texture Studio</span>
                </div>
                {activeTool === 'texture' && <HugeiconsIcon icon={CheckIcon} size={13} className="w-3 h-3 text-primary" />}
              </button>
              <button
                onClick={() => { navigateToTool('animation'); setWorkspaceMenuOpen(false); }}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 text-[10px] transition-colors cursor-pointer ${
                  activeTool === 'animation'
                    ? 'bg-[hsl(var(--surface-2))] text-primary font-bold'
                    : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-1))] hover:text-white'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <HugeiconsIcon icon={SparklesIcon} size={13} className="w-3 h-3 text-primary" />
                  <span>Animation & Rigging</span>
                </div>
                {activeTool === 'animation' && <HugeiconsIcon icon={CheckIcon} size={13} className="w-3 h-3 text-primary" />}
              </button>
            </div>
          )}
        </div>

        {/* Agent mode shortcut */}
        <AgentHeaderButton />
      </div>

      {/* Right: FastAPI Status, Notifications, Settings */}
      <div className="flex items-center gap-1 md:gap-1.5 min-w-0 overflow-x-auto scrollbar-none md:overflow-visible md:flex-shrink-0">
        {/* FastAPI Status Pill */}
        <SimpleTooltip
          label={`FastAPI Backend: ${systemStats.status.toUpperCase()} • GPUs: ${systemStats.gpus?.length || 1} • ${systemStats.total_vram_used_gb != null && systemStats.total_vram_total_gb != null ? `${systemStats.total_vram_used_gb.toFixed(1)}/${systemStats.total_vram_total_gb.toFixed(1)}GB VRAM` : 'Ready'}`}
          side="bottom"
        >
          <div
            id="fastapi-status-pill"
            role="status"
            aria-live="polite"
            aria-label={`FastAPI Backend: ${systemStats.status}`}
            className="flex items-center gap-1.5 h-6 px-2 md:h-7 md:px-2.5 rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] text-[10px] font-semibold"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                systemStats.status === 'online'
                  ? 'bg-[var(--status-success-bright)] shadow-[0_0_8px_var(--status-success)] animate-pulse'
                  : 'bg-[var(--status-danger)] shadow-[0_0_6px_var(--status-danger)]'
              }`}
            />
            <span
              className={`hidden sm:inline transition-colors duration-200 ${
                systemStats.status === 'online' ? 'text-[hsl(var(--muted-foreground))] group-hover:text-[var(--status-success)]' : 'text-[var(--status-danger)]'
              }`}
            >
              {systemStats.status === 'online' ? 'FastAPI Online' : 'FastAPI Offline'}
            </span>
          </div>
        </SimpleTooltip>

        {/* Resource Monitor - System Stats (kept mounted for 5s polling; hidden on <640px to keep mobile header uncluttered) */}
        <div className="hidden sm:block">
          <ResourceMonitor />
        </div>

        {/* Recent Jobs Chip */}
        <RecentJobsChip />

        {/* Activity & Notification Center */}
        <NotificationCenter />
        <MCPConnectionManager />

        {/* Global Command Palette (T-02) */}
        <CommandPalette />
      </div>
    </header>
  );
};

