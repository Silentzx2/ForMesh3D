'use client';

import React from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { useWorkspaceTool, useWorkspaceExecution } from '../store/WorkspaceContext';
import { ToolType } from '../types';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { MOTION_FAST } from '@/lib/motion';
import {
  StudioAnimate,
  StudioBake,
  StudioBone,
  StudioCollision,
  StudioCube,
  StudioFolder,
  StudioLOD,
  StudioNodes,
  StudioPaintbrush,
  StudioRefine,
  StudioRetopo,
  StudioSegment,
  StudioTerminal,
  StudioUV,
  type ToolIconWeight,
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
  icon: React.ComponentType<{ className?: string; weight?: ToolIconWeight }>;
  kind: 'tool' | 'main';
  mainTarget?: 'workflows' | 'assets' | 'logs';
  /** Nested tools shown in the rail flyout (or inline in the mobile drawer). */
  children?: ToolConfig[];
}

const TOOL_ITEMS: ToolConfig[] = [
  {
    id: 'model',
    label: 'Model',
    tooltip: 'Create / Generate 3D Model',
    icon: StudioCube,
    kind: 'tool',
    children: [
      { id: 'refine', label: 'Refine', tooltip: 'Image-conditioned Geometry Refinement (Hi3D)', icon: StudioRefine, kind: 'tool' },
    ],
  },
  { id: 'segment', label: 'Segment', tooltip: 'Mesh Part Segmentation', icon: StudioSegment, kind: 'tool' },
  { id: 'remesh', label: 'Retopo', tooltip: 'Quad Retopology & Remeshing', icon: StudioRetopo, kind: 'tool' },
  { id: 'uv', label: 'Smart UV', tooltip: 'Automatic UV Unwrapping', icon: StudioUV, kind: 'tool' },
  {
    id: 'texture',
    label: 'Texture',
    tooltip: '3D Texture Generator',
    icon: StudioPaintbrush,
    kind: 'tool',
    children: [
      { id: 'bake', label: 'PBR Bake', tooltip: 'High-to-Low Texture Baking & ORM Packing (Cycles)', icon: StudioBake, kind: 'tool' },
    ],
  },
  {
    id: 'rigging',
    label: 'Rig',
    tooltip: 'Character Rigging (SkinTokens)',
    icon: StudioBone,
    kind: 'tool',
    children: [
      { id: 'animation', label: 'Animate', tooltip: '3D Character Animation', icon: StudioAnimate, kind: 'tool' },
    ],
  },
  { id: 'lod', label: 'LOD', tooltip: 'Static Mesh LOD Generation (LOD1–LOD3)', icon: StudioLOD, kind: 'tool' },
  { id: 'collision', label: 'Collision', tooltip: 'Collision Geometry Generator (CoACD / Hull / Proxy)', icon: StudioCollision, kind: 'tool' },
  { id: 'nodes', label: 'Nodes', tooltip: 'Node Workflow Editor', icon: StudioNodes, kind: 'main', mainTarget: 'workflows' },
  { id: 'assets', label: 'Assets', tooltip: 'Outputs & Asset History', icon: StudioFolder, kind: 'main', mainTarget: 'assets' },
  { id: 'logs', label: 'Logs', tooltip: 'View live backend logs', icon: StudioTerminal, kind: 'main', mainTarget: 'logs' },
];

const RAIL_ICON_MOTION =
  'transition-[transform,color,filter] duration-300 ease-out group-hover:-rotate-[28deg] group-hover:scale-110 motion-reduce:transition-none motion-reduce:group-hover:rotate-0 motion-reduce:group-hover:scale-100';

interface RailItemButtonProps {
  item: ToolConfig;
  active: boolean;
  executing?: boolean;
  isFirst?: boolean;
  expanded?: boolean;
  onClick: () => void;
}

const RailItemButton = React.forwardRef<HTMLButtonElement, RailItemButtonProps>(
  ({ item, active, executing, isFirst, expanded, onClick }, ref) => {
    const IconComp = item.icon;

    return (
      <button
        ref={ref}
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      aria-expanded={expanded}
      className={`relative w-full group flex flex-col items-center justify-center py-3 px-0.5 transition-[color,background-color,border-color,opacity,transform,box-shadow] duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        active
          ? `text-[hsl(var(--primary))] bg-[hsl(var(--surface-2))] shadow-[inset_0_1px_0_var(--overlay-white-06)] ${isFirst ? 'border-b' : 'border-y'} border-black`
          : 'text-[hsl(var(--foreground))]/80 hover:text-[hsl(var(--foreground))] hover:bg-white/[0.04]'
      }`}
    >
      <div className="relative mb-1">
        <IconComp
          weight="fill"
          className={`w-[20px] h-[20px] ${RAIL_ICON_MOTION} ${
            active ? 'text-primary drop-shadow-[0_0_8px_var(--glow-brand-soft)]' : 'text-zinc-400 group-hover:text-zinc-200'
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
        className={`text-[10.5px] leading-tight tracking-tight text-center ${
          active ? 'text-primary font-semibold' : 'text-zinc-400 group-hover:text-zinc-200 font-medium'
        }`}
      >
        {item.label}
      </span>

      {item.children && (
        <svg
          aria-hidden="true"
          viewBox="0 0 8 5"
          className={`mt-0.5 w-[8px] h-[5px] fill-current transition-transform duration-200 ${
            expanded ? 'rotate-180' : ''
          } ${expanded ? 'text-primary' : 'text-zinc-400 group-hover:text-zinc-200'}`}
        >
          <path d="M0 0h8L4 5z" />
        </svg>
      )}
    </button>
    );
  }
);
RailItemButton.displayName = 'RailItemButton';

export const LeftNavigation: React.FC<LeftNavigationProps> = ({
  isMobileDrawer = false,
  onToolSelect,
  firstToolButtonRef,
}) => {
  const { activeTool, mainNav, navigateToTool, navigateToMain, setIsLeftPanelOpen } = useWorkspaceTool();
  const { runningTools } = useWorkspaceExecution();
  const prefersReducedMotion = useReducedMotion();
  // Parent whose children the user collapsed manually; reset on any other navigation.
  const [collapsedParentId, setCollapsedParentId] = React.useState<string | null>(null);

  const isToolActive = (id: string) => mainNav === 'workspace' && activeTool === id;

  const handleSelect = (item: ToolConfig) => {
    // Clicking an already-expanded active parent collapses its children instead of re-navigating.
    if (item.children && isToolActive(item.id) && collapsedParentId !== item.id) {
      setCollapsedParentId(item.id);
      setIsLeftPanelOpen(true);
      onToolSelect?.();
      return;
    }

    setCollapsedParentId(null);

    if (item.kind === 'tool') {
      navigateToTool(item.id as ToolType);
    } else {
      navigateToMain(item.mainTarget!);
    }

    setIsLeftPanelOpen(true);
    onToolSelect?.();
  };

  const isCurrentActive = (item: ToolConfig) => {
    if (item.kind !== 'tool') return mainNav === item.mainTarget;
    if (isToolActive(item.id)) return true;
    return item.children?.some(child => isToolActive(child.id)) ?? false;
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
          // Nested tools stay visible while the parent or a child is active, unless the user toggled them closed.
          // A child reached from the palette/route always reveals its own row, even if the parent was collapsed earlier.
          const expanded =
            !!t.children &&
            active &&
            (collapsedParentId !== t.id || t.children.some(child => isToolActive(child.id)));
          const expandTransition = prefersReducedMotion ? { duration: 0 } : MOTION_FAST;

          const button = (
            <RailItemButton
              item={t}
              active={active}
              executing={executing}
              isFirst={idx === 0}
              expanded={t.children ? expanded : undefined}
              onClick={() => handleSelect(t)}
              ref={idx === 0 ? firstToolButtonRef : undefined}
            />
          );

          return (
            <React.Fragment key={t.id}>
              <SimpleTooltip label={t.tooltip} side="right">
                {button}
              </SimpleTooltip>

              <AnimatePresence initial={false}>
                {expanded && t.children && (
                  <motion.div
                    key={`${t.id}-children`}
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={expandTransition}
                    className="w-full flex flex-col items-center overflow-hidden"
                  >
                    {t.children.map((child, childIdx) => (
                      <motion.div
                        key={child.id}
                        initial={{ opacity: 0, y: -6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={prefersReducedMotion ? { duration: 0 } : { ...MOTION_FAST, delay: childIdx * 0.03 }}
                        className="w-full flex justify-center"
                      >
                        <SimpleTooltip label={child.tooltip} side="right">
                          <RailItemButton
                            item={child}
                            active={isToolActive(child.id)}
                            executing={runningTools.includes(child.id as ToolType)}
                            onClick={() => handleSelect(child)}
                          />
                        </SimpleTooltip>
                      </motion.div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </React.Fragment>
          );
        })}
      </div>
    </nav>
  );
};
