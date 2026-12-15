'use client';

import React from 'react';
import { useWorkspaceTool, useWorkspaceExecution } from '../store/WorkspaceContext';
import { ToolType } from '../types';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { FolderOpen, Shield, Stamp } from 'lucide-react';
import {
  GitFork,
  Layers,
  Settings2,
  StudioAnimate,
  StudioBone,
  StudioCube,
  Sparkles,
  StudioPaintbrush,
  StudioRetopo,
  StudioSegment,
  StudioTerminal,
  StudioUV,
} from '@/components/icons/hugeicons-components';

interface LeftNavigationProps {
  isMobileDrawer?: boolean;
  onToolSelect?: () => void;
  firstToolButtonRef?: React.Ref<HTMLButtonElement>;
}

interface ToolConfig {
  id: ToolType;
  label: string;
  tooltip: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

const RAIL_ICON_MOTION =
  'transition-[transform,color,filter] duration-300 ease-out group-hover:-rotate-[28deg] group-hover:scale-110 motion-reduce:transition-none motion-reduce:group-hover:rotate-0 motion-reduce:group-hover:scale-100';

export const LeftNavigation: React.FC<LeftNavigationProps> = ({
  isMobileDrawer = false,
  onToolSelect,
  firstToolButtonRef,
}) => {
  const { activeTool, mainNav, navigateToTool, navigateToMain, setIsSettingsOpen, setIsLeftPanelOpen } = useWorkspaceTool();
  const { runningTools } = useWorkspaceExecution();

  const tools: ToolConfig[] = [
    {
      id: 'model',
      label: 'Model',
      tooltip: 'Create / Generate 3D Model',
      icon: StudioCube,
    },
    {
      id: 'texture',
      label: 'Texture',
      tooltip: '3D Texture Generator',
      icon: StudioPaintbrush,
    },
    {
      id: 'remesh',
      label: 'Retopo',
      tooltip: 'Quad Retopology & Remeshing',
      icon: StudioRetopo,
    },
    {
      id: 'uv',
      label: 'Smart UV',
      tooltip: 'Automatic UV Unwrapping',
      icon: StudioUV,
    },
    {
      id: 'segment',
      label: 'Segment',
      tooltip: 'Mesh Part Segmentation',
      icon: StudioSegment,
    },
    {
      id: 'rigging',
      label: 'Rig',
      tooltip: 'Character Rigging (SkinTokens)',
      icon: StudioBone,
    },
    {
      id: 'animation',
      label: 'Animate',
      tooltip: '3D Character Animation',
      icon: StudioAnimate,
    },
    {
      id: 'refine',
      label: 'Refine',
      tooltip: 'Image-conditioned Geometry Refinement (Hi3D)',
      icon: Sparkles,
    },
    {
      id: 'lod',
      label: 'LOD',
      tooltip: 'Static Mesh LOD Generation (LOD1–LOD3)',
      icon: Layers,
    },
    {
      id: 'collision',
      label: 'Collision',
      tooltip: 'Collision Geometry Generator (CoACD / Hull / Proxy)',
      icon: Shield,
    },
    {
      id: 'bake',
      label: 'Bake',
      tooltip: 'High-to-Low Texture Baking & ORM Packing (Cycles)',
      icon: Stamp,
    },
  ];

  const handleSelect = (toolId: ToolType) => {
    navigateToTool(toolId);
    setIsLeftPanelOpen(true);
    onToolSelect?.();
  };

  const isCurrentActive = (tool: ToolConfig) => {
    if (mainNav !== 'workspace') return false;
    return activeTool === tool.id;
  };

  return (
    <nav
      id="left-tool-rail"
      aria-label="Studio 3D Tools"
      className={`h-full bg-[hsl(var(--surface-1))] flex flex-col items-center select-none ${
        isMobileDrawer ? 'w-full py-2 px-3' : 'w-full'
      }`}
    >
      {/* Primary Tool Stack */}
      <div className="flex-1 w-full flex flex-col items-center overflow-y-auto overflow-x-hidden scrollbar-none">
        {tools.map((t, idx) => {
          const active = isCurrentActive(t);
          const executing = runningTools.includes(t.id);
          const IconComp = t.icon;

          return (
            <SimpleTooltip key={t.id} label={t.tooltip} side="right">
              <button
                ref={idx === 0 ? firstToolButtonRef : undefined}
                type="button"
                onClick={() => handleSelect(t.id)}
                aria-current={active ? 'page' : undefined}
                className={`relative w-full group flex flex-col items-center justify-center py-3 px-0.5 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? `text-[hsl(var(--primary))] bg-[hsl(var(--surface-2))] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ${idx === 0 ? 'border-b' : 'border-y'} border-black`
                    : 'text-[hsl(var(--foreground))]/80 hover:text-[hsl(var(--foreground))] hover:bg-white/[0.04]'
                }`}
              >
                <div className="relative mb-0.5">
                  <IconComp
                    strokeWidth={active ? 2.25 : 1.75}
                    className={`w-[18px] h-[18px] ${RAIL_ICON_MOTION} ${
                      active
                        ? 'text-primary drop-shadow-[0_0_10px_rgba(249,207,0,0.35)]'
                        : 'text-zinc-400 group-hover:text-zinc-100'
                    }`}
                  />
                  {executing && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-primary shadow-[0_0_8px_hsl(var(--primary))] animate-pulse"
                    />
                  )}
                </div>

                <span
                  className={`text-[9.5px] leading-tight tracking-tight text-center ${
                    active ? 'text-primary font-semibold' : 'text-zinc-400 group-hover:text-zinc-200 font-medium'
                  }`}
                >
                  {t.label}
                </span>
              </button>
            </SimpleTooltip>
          );
        })}
      </div>

      {/* Workspace destinations and settings */}
      <div className="w-full mt-auto flex flex-col items-center gap-1 px-0.5 pb-0.5 pt-1 border-t border-white/[0.08]">
        <SimpleTooltip label="Node Workflow Editor" side="right">
          <button
            type="button"
            onClick={() => {
              navigateToMain('workflows');
              onToolSelect?.();
            }}
            aria-current={mainNav === 'workflows' ? 'page' : undefined}
            className={`relative group w-full py-1.5 flex flex-col items-center justify-center rounded-lg transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              mainNav === 'workflows'
                ? 'text-primary bg-white/[0.08]'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05]'
            }`}
          >
            {mainNav === 'workflows' && (
              <span aria-hidden="true" className="absolute left-0.5 top-1.5 bottom-1.5 w-[2px] rounded-r-full bg-primary" />
            )}
            <GitFork
              strokeWidth={1.75}
              className={`w-[18px] h-[18px] mb-0.5 ${RAIL_ICON_MOTION} ${
                mainNav === 'workflows'
                  ? 'text-primary drop-shadow-[0_0_10px_rgba(249,207,0,0.35)]'
                  : 'text-zinc-400 group-hover:text-zinc-100'
              }`}
            />
            <span className={`text-[9.5px] leading-tight text-center ${mainNav === 'workflows' ? 'text-primary font-semibold' : 'text-zinc-400 group-hover:text-zinc-200 font-medium'}`}>
              Nodes
            </span>
          </button>
        </SimpleTooltip>
        <SimpleTooltip label="Outputs & Asset History" side="right">
          <button
            type="button"
            onClick={() => {
              navigateToMain('assets');
              onToolSelect?.();
            }}
            aria-current={mainNav === 'assets' ? 'page' : undefined}
            className={`relative group w-full py-1.5 flex flex-col items-center justify-center rounded-lg transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              mainNav === 'assets'
                ? 'text-primary bg-white/[0.08]'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05]'
            }`}
          >
            {mainNav === 'assets' && (
              <span aria-hidden="true" className="absolute left-0.5 top-1.5 bottom-1.5 w-[2px] rounded-r-full bg-primary" />
            )}
            <FolderOpen
              strokeWidth={1.75}
              className={`w-[18px] h-[18px] mb-0.5 ${RAIL_ICON_MOTION} ${
                mainNav === 'assets'
                  ? 'text-primary drop-shadow-[0_0_10px_rgba(249,207,0,0.35)]'
                  : 'text-zinc-400 group-hover:text-zinc-100'
              }`}
            />
            <span className={`text-[9.5px] leading-tight text-center ${mainNav === 'assets' ? 'text-primary font-semibold' : 'text-zinc-400 group-hover:text-zinc-200 font-medium'}`}>
              Assets
            </span>
          </button>
        </SimpleTooltip>
        <SimpleTooltip label="View live backend logs" side="right">
          <button
            type="button"
            onClick={() => {
              navigateToMain('logs');
              onToolSelect?.();
            }}
            aria-current={mainNav === 'logs' ? 'page' : undefined}
            className={`relative group w-full py-2.5 flex flex-col items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              mainNav === 'logs'
                ? 'text-[hsl(var(--primary))] bg-[hsl(var(--surface-2))] border-y border-black'
                : 'text-[hsl(var(--foreground))]/80 hover:text-[hsl(var(--foreground))] hover:bg-white/[0.02]'
            }`}
          >
            <StudioTerminal className={`w-[18px] h-[18px] mb-0.5 ${RAIL_ICON_MOTION} ${mainNav === 'logs' ? 'text-[hsl(var(--primary))] drop-shadow-[0_0_10px_rgba(249,207,0,0.35)]' : 'text-[hsl(var(--foreground))]/80 group-hover:text-[hsl(var(--foreground))]'}`} />
            <span className={`text-[9.5px] leading-tight text-center ${mainNav === 'logs' ? 'text-[hsl(var(--primary))] font-semibold' : 'text-[hsl(var(--foreground))]/80 group-hover:text-[hsl(var(--foreground))] font-medium'}`}>
              Logs
            </span>
          </button>
        </SimpleTooltip>
        <SimpleTooltip label="Studio Settings" side="right">
          <button
            type="button"
            onClick={() => setIsSettingsOpen(true)}
            aria-label="Open Studio Settings"
            className="group w-full py-2.5 flex flex-col items-center justify-center text-[hsl(var(--foreground))]/80 hover:text-[hsl(var(--foreground))] hover:bg-white/[0.02] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Settings2 strokeWidth={1.75} className={`w-[18px] h-[18px] mb-0.5 text-zinc-400 group-hover:text-zinc-100 ${RAIL_ICON_MOTION}`} />
            <span className="text-[9.5px] leading-tight text-zinc-400 font-medium">Settings</span>
          </button>
        </SimpleTooltip>
      </div>
    </nav>
  );
};
