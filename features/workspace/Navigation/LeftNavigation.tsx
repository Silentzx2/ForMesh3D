'use client';

import React, { useId, useState } from 'react';
import { motion, AnimatePresence, LayoutGroup, useReducedMotion } from 'motion/react';
import { useWorkspaceTool, useWorkspaceExecution } from '../store/WorkspaceContext';
import { ToolType } from '../types';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { MOTION_FAST } from '@/lib/motion';
import {
  StudioAgent,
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
  mainTarget?: 'workflows' | 'assets' | 'logs' | 'agent';
  /** Nested tools shown in the rail flyout (or inline in the mobile drawer). */
  children?: ToolConfig[];
}

const TOOL_ITEMS: ToolConfig[] = [
  { id: 'agent', label: 'Agent', tooltip: 'AI Agent Chat', icon: StudioAgent, kind: 'main', mainTarget: 'agent' },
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

const RAIL_SPRING = {
  type: 'spring',
  stiffness: 420,
  damping: 34,
  mass: 0.55,
} as const;

interface RailItemButtonProps {
  item: ToolConfig;
  active: boolean;
  hovered?: boolean;
  executing?: boolean;
  isFirst?: boolean;
  expanded?: boolean;
  isMobileDrawer?: boolean;
  reducedMotion?: boolean;
  onHover?: () => void;
  onClick: () => void;
}

const RailItemButton = React.forwardRef<HTMLButtonElement, RailItemButtonProps>(
  ({ item, active, hovered, executing, isFirst, expanded, isMobileDrawer, reducedMotion, onHover, onClick }, ref) => {
    const IconComp = item.icon;

    return (
      <motion.button
        ref={ref}
        type="button"
        onClick={onClick}
        onPointerEnter={(e) => {
          if (e.pointerType !== 'touch') onHover?.();
        }}
        whileTap={reducedMotion ? undefined : { scale: 0.96 }}
        transition={RAIL_SPRING}
        aria-current={active ? 'page' : undefined}
        aria-expanded={expanded}
        className={`relative isolate w-full group flex flex-col items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          isMobileDrawer
            ? 'py-2 px-1.5 rounded-xl border border-border/60 bg-[hsl(var(--surface-0))]/50'
            : 'py-3 px-0.5'
        } ${
          active
            ? isMobileDrawer
              ? 'text-[hsl(var(--brand-yellow))] border-[hsl(var(--brand-yellow))]/50'
              : `text-[hsl(var(--brand-yellow))] ${isFirst ? 'border-b' : 'border-y'} border-black/60`
            : 'text-[hsl(var(--foreground))]/80 hover:text-[hsl(var(--foreground))]'
        }`}
      >
        {hovered && !active && (
          <motion.span
            layoutId="rail-hover-pill"
            transition={reducedMotion ? { duration: 0 } : RAIL_SPRING}
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 -z-20 bg-[hsl(var(--surface-2))] ${isMobileDrawer ? 'rounded-xl' : 'rounded-none'}`}
          />
        )}

        {active && (
          <motion.span
            layoutId="rail-active-pill"
            transition={reducedMotion ? { duration: 0 } : RAIL_SPRING}
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 -z-10 bg-[hsl(var(--brand-yellow))]/[0.1] ${
              isMobileDrawer ? 'rounded-xl border border-[hsl(var(--brand-yellow))]/50' : 'rounded-none border-l-2 border-[hsl(var(--brand-yellow))]'
            }`}
          />
        )}

        <div className={isMobileDrawer ? 'relative mb-0.5' : 'relative mb-1'}>
          <IconComp
            weight="fill"
            className={`${isMobileDrawer ? 'w-[17px] h-[17px]' : 'w-[20px] h-[20px]'} ${RAIL_ICON_MOTION} ${
              active ? 'text-[hsl(var(--brand-yellow))] drop-shadow-[0_0_8px_hsl(var(--brand-yellow)/0.35)]' : 'text-[hsl(var(--muted-foreground))] group-hover:text-[hsl(var(--foreground))]'
            }`}
          />
          {executing && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[hsl(var(--brand-yellow))] shadow-[0_0_8px_hsl(var(--brand-yellow))] animate-pulse"
            />
          )}
        </div>

        <span
          className={`text-[10.5px] leading-tight tracking-tight text-center ${
            active ? 'text-[hsl(var(--brand-yellow))] font-semibold' : 'text-[hsl(var(--muted-foreground))] group-hover:text-[hsl(var(--foreground))] font-medium'
          }`}
        >
          {item.label}
        </span>

        {item.children && !isMobileDrawer && (
          <svg
            aria-hidden="true"
            viewBox="0 0 8 5"
            className={`mt-0.5 w-[8px] h-[5px] fill-current transition-transform duration-200 ${
              expanded ? 'rotate-180' : ''
            } ${expanded ? 'text-[hsl(var(--brand-yellow))]' : 'text-[hsl(var(--muted-foreground))] group-hover:text-[hsl(var(--foreground))]'}`}
          >
            <path d="M0 0h8L4 5z" />
          </svg>
        )}
      </motion.button>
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
  const prefersReducedMotion = useReducedMotion() ?? false;
  const railLayoutId = useId();
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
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
      {/* Single unified nav stack with gliding hover & yellow active pill */}
      <LayoutGroup id={railLayoutId}>
        <div
          onPointerLeave={() => setHoveredItemId(null)}
          className={`flex-1 w-full overflow-y-auto overflow-x-hidden scrollbar-none ${
            isMobileDrawer ? 'grid grid-cols-2 gap-1.5 content-start' : 'flex flex-col items-center'
          }`}
        >
          {TOOL_ITEMS.map((t, idx) => {
            const active = isCurrentActive(t);
            const executing = t.kind === 'tool' && runningTools.includes(t.id as ToolType);
            const expanded =
              !!t.children &&
              active &&
              (collapsedParentId !== t.id || t.children.some(child => isToolActive(child.id)));
            const expandTransition = prefersReducedMotion ? { duration: 0 } : MOTION_FAST;

            const button = (
              <RailItemButton
                item={t}
                active={active}
                hovered={hoveredItemId === t.id}
                executing={executing}
                isFirst={idx === 0}
                expanded={t.children ? expanded : undefined}
                isMobileDrawer={isMobileDrawer}
                reducedMotion={prefersReducedMotion}
                onHover={() => setHoveredItemId(t.id)}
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
                      className={isMobileDrawer ? 'contents' : 'w-full flex flex-col items-center overflow-hidden'}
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
                              hovered={hoveredItemId === child.id}
                              executing={runningTools.includes(child.id as ToolType)}
                              isMobileDrawer={isMobileDrawer}
                              reducedMotion={prefersReducedMotion}
                              onHover={() => setHoveredItemId(child.id)}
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
      </LayoutGroup>
    </nav>
  );
};
