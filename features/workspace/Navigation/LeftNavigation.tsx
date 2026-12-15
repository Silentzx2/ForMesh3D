'use client';

import React from 'react';
import { useWorkspaceTool, useWorkspaceExecution } from '../store/WorkspaceContext';
import { ToolType } from '../types';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { FolderOpen, Shield, Stamp } from 'lucide-react';
import {
  GitFork,
  Layers,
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
  id: string;
  label: string;
  tooltip: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  kind: 'tool' | 'main';
  mainTarget?: 'workflows' | 'assets' | 'logs';
}

const TOOL_ITEMS: ToolConfig[] = [
  { id: 'model', label: 'Model', tooltip: 'Create / Generate 3D Model', icon: StudioCube, kind: 'tool' },
  { id: 'texture', label: 'Texture', tooltip: '3D Texture Generator', icon: StudioPaintbrush, kind: 'tool' },
  { id: 'remesh', label: 'Retopo', tooltip: 'Quad Retopology & Remeshing', icon: StudioRetopo, kind: 'tool' },
  { id: 'uv', label: 'Smart UV', tooltip: 'Automatic UV Unwrapping', icon: StudioUV, kind: 'tool' },
  { id: 'segment', label: 'Segment', tooltip: 'Mesh Part Segmentation', icon: StudioSegment, kind: 'tool' },
  { id: 'rigging', label: 'Rig', tooltip: 'Character Rigging (SkinTokens)', icon: StudioBone, kind: 'tool' },
  { id: 'animation', label: 'Animate', tooltip: '3D Character Animation', icon: StudioAnimate, kind: 'tool' },
  { id: 'refine', label: 'Refine', tooltip: 'Image-conditioned Geometry Refinement (Hi3D)', icon: Sparkles, kind: 'tool' },
  { id: 'lod', label: 'LOD', tooltip: 'Static Mesh LOD Generation (LOD1–LOD3)', icon: Layers, kind: 'tool' },
  { id: 'collision', label: 'Collision', tooltip: 'Collision Geometry Generator (CoACD / Hull / Proxy)', icon: Shield, kind: 'tool' },
  { id: 'bake', label: 'Bake', tooltip: 'High-to-Low Texture Baking & ORM Packing (Cycles)', icon: Stamp, kind: 'tool' },
  { id: 'nodes', label: 'Nodes', tooltip: 'Node Workflow Editor', icon: GitFork, kind: 'main', mainTarget: 'workflows' },
  { id: 'assets', label: 'Assets', tooltip: 'Outputs & Asset History', icon: FolderOpen, kind: 'main', mainTarget: 'assets' },
  { id: 'logs', label: 'Logs', tooltip: 'View live backend logs', icon: StudioTerminal, kind: 'main', mainTarget: 'logs' },
];

const RAIL_ICON_MOTION =
  'transition-[transform,color,filter] duration-300 ease-out group-hover:-rotate-[28deg] group-hover:scale-110 motion-reduce:transition-none motion-reduce:group-hover:rotate-0 motion-reduce:group-hover:scale-100';

export const LeftNavigation: React.FC<LeftNavigationProps> = ({
  isMobileDrawer = false,
  onToolSelect,
  firstToolButtonRef,
}) => {
  const { activeTool, mainNav, navigateToTool, navigateToMain, setIsLeftPanelOpen } = useWorkspaceTool();
  const { runningTools } = useWorkspaceExecution();

  const handleSelect = (item: ToolConfig) => {
    if (item.kind === 'tool') {
      navigateToTool(item.id as ToolType);
    } else {
      navigateToMain(item.mainTarget!);
    }
    setIsLeftPanelOpen(true);
    onToolSelect?.();
  };

  const isCurrentActive = (item: ToolConfig) => {
    if (item.kind === 'tool') {
      if (mainNav !== 'workspace') return false;
      return activeTool === item.id;
    }
    return mainNav === item.mainTarget;
  };

  return (
    <nav
      id="left-tool-rail"
      aria-label="Studio 3D Tools"
      className={`h-full bg-[hsl(var(--surface-1))] flex flex-col items-center select-none ${
        isMobileDrawer ? 'w-full py-2 px-3' : 'w-full'
      }`}
    >
      {/* Single unified nav stack */}
      <div className="flex-1 w-full flex flex-col items-center overflow-y-auto overflow-x-hidden scrollbar-none">
        {TOOL_ITEMS.map((t, idx) => {
          const active = isCurrentActive(t);
          const executing = t.kind === 'tool' && runningTools.includes(t.id as ToolType);
          const IconComp = t.icon;

          return (
            <SimpleTooltip key={t.id} label={t.tooltip} side="right">
              <button
                ref={idx === 0 ? firstToolButtonRef : undefined}
                type="button"
                onClick={() => handleSelect(t)}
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
    </nav>
  );
};
