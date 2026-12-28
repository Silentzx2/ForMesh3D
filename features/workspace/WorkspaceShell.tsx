'use client';

import React, { useEffect, useCallback, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'motion/react';
import dynamic from 'next/dynamic';
import {
  useWorkspaceTool,
  useWorkspaceAssets,
  useWorkspaceGenerationSettings,
  useWorkspaceGenerationActions,
} from './store/WorkspaceContext';
import { TopHeader } from './Header/TopHeader';
import { MeshOrientationModal } from './components/MeshOrientationModal';
import { LeftNavigation } from './Navigation/LeftNavigation';


import { HugeiconsIcon } from '@hugeicons/react';
import { Box, Cancel, FolderOpenIcon, SlidersHorizontalIcon } from '@hugeicons/core-free-icons';
import { settingsPersistence } from '@/services/settingsPersistence';
import { useUIStore } from '@/stores/useUIStore';
import { Skeleton } from '@/components/ui/skeleton';
// Dynamic imports for heavy 3D components and panels
const MeshViewer = dynamic(() => import('./Viewport/MeshViewer').then(mod => mod.MeshViewer), {
  ssr: false,
  loading: () => (
    <div role="status" aria-label="Loading 3D viewport" className="w-full h-full flex items-center justify-center bg-[hsl(var(--surface-0))]">
      <Skeleton aria-hidden="true" className="h-24 w-24 rounded-2xl bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
    </div>
  )
});

import { MOTION_FAST, MOTION_SPRING } from '@/lib/motion';

import { GeneratePanel } from './Panels/GeneratePanel';

const PanelLoadingFallback = () => (
  <div role="status" aria-label="Loading workspace panel" className="w-full h-full p-4 space-y-4 bg-[hsl(var(--surface-0))]">
    <Skeleton className="h-7 w-1/2 bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
    <Skeleton className="h-20 w-full bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
    <Skeleton className="h-36 w-full bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
  </div>
);

const TexturePanel = dynamic(() => import('./Panels/TexturePanel').then(mod => mod.TexturePanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const SegmentationPanel = dynamic(() => import('./Panels/SegmentationPanel').then(mod => mod.SegmentationPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const RemeshPanel = dynamic(() => import('./Panels/RemeshPanel').then(mod => mod.RemeshPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const UVPanel = dynamic(() => import('./Panels/UVPanel').then(mod => mod.UVPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const RiggingPanel = dynamic(() => import('./Panels/RiggingPanel').then(mod => mod.RiggingPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const AnimationPanel = dynamic(() => import('./Panels/AnimationPanel').then(mod => mod.AnimationPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const RefinePanel = dynamic(() => import('./Panels/RefinePanel').then(mod => mod.RefinePanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const LODPanel = dynamic(() => import('./Panels/LODPanel').then(mod => mod.LODPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const CollisionPanel = dynamic(() => import('./Panels/CollisionPanel').then(mod => mod.CollisionPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const BakePanel = dynamic(() => import('./Panels/BakePanel').then(mod => mod.BakePanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const JobDetailView = dynamic(() => import('./Jobs/JobDetailView').then(mod => mod.JobDetailView), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const ViewportToolOverlay = dynamic(() => import('./Viewport/ViewportToolOverlay').then(mod => mod.ViewportToolOverlay), {
  ssr: false,
  loading: () => (
    <div role="status" aria-label="Loading viewport controls" className="pointer-events-none absolute inset-0 z-10">
      <div className="absolute top-4 right-4 flex items-center gap-2">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={`viewport-control-${index}`} className="h-7 w-9 rounded-full bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
        ))}
      </div>
    </div>
  ),
});

import { RightWorkspacePanel } from './RightPanel/RightWorkspacePanel';

const OutputsPage = dynamic(() => import('./Dashboard/OutputsPage').then(mod => mod.OutputsPage), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const LogsPanel = dynamic(() => import('./Logs/LogsPanel').then(mod => mod.LogsPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const WorkflowEditorPage = dynamic(() => import('./Workflows/WorkflowEditorPage').then(mod => mod.WorkflowEditorPage), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});
const AgentPanel = dynamic(() => import('./Agent/AgentPanel').then(mod => mod.AgentPanel), {
  ssr: false,
  loading: () => <PanelLoadingFallback />,
});

const ExportModal = dynamic(() => import('./Modals/ExportModal').then(mod => mod.ExportModal), {
  ssr: false,
});
import type { ToolType } from './types';

const ROUTE_SEGMENT_TO_TOOL: Record<string, ToolType> = {
  'generate': 'model',
  'retopology': 'remesh',
  'texture': 'texture',
  'texture-edit': 'texture',
  'texture-pbr': 'bake',
  'smart-uv': 'uv',
  'segmentation': 'segment',
  'animate': 'animation',
  'rigging': 'rigging',
  'refine': 'refine',
  'lod': 'lod',
  'collision': 'collision',
  'bake': 'bake',
};

export const WorkspaceShell: React.FC = () => {
  const pathname = usePathname();
  const router = useRouter();

  const {
    mainNav, setMainNav, activeTool, setActiveTool,
    isLeftPanelOpen, isRightPanelOpen,
    setIsLeftPanelOpen, setIsRightPanelOpen,
    navigateToTool, navigateToMainNav,
  } = useWorkspaceTool();
  const { currentAsset } = useWorkspaceAssets();
  const { environmentSettings } = useWorkspaceGenerationSettings();
  const {
    runRemeshGeneration, runTextureGeneration,
    runUVUnwrapGeneration, runSegmentation,
  } = useWorkspaceGenerationActions();

  // Mobile menu state: left navigation drawer
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  // Keep the Agent view alive after first visit so chat state and heavy panels don't remount.
  const [agentMounted, setAgentMounted] = useState(false);
  useEffect(() => {
    if (mainNav === 'agent') setAgentMounted(true);
  }, [mainNav]);

  // Responsive panel mutual exclusion:
  // - On phones (< 768px) initial load, land on the 3D Viewport instead of stacked overlays.
  // - Below lg (< 1024px), keep at most one side panel open so Left & Right never overlap or squish the viewport.
  const hasInitMobilePanelsRef = useRef(false);
  const [mobilePanelsReady, setMobilePanelsReady] = useState(false);
  const prevLeftOpenRef = useRef(isLeftPanelOpen);
  const prevRightOpenRef = useRef(isRightPanelOpen);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!hasInitMobilePanelsRef.current) {
      hasInitMobilePanelsRef.current = true;
      setMobilePanelsReady(true);
      if (window.innerWidth < 768 && isLeftPanelOpen && isRightPanelOpen) {
        setIsLeftPanelOpen(false);
        setIsRightPanelOpen(false);
        prevLeftOpenRef.current = false;
        prevRightOpenRef.current = false;
        return;
      }
    }
    const isNarrow = window.innerWidth < 1024;
    const leftJustOpened = !prevLeftOpenRef.current && isLeftPanelOpen;
    const rightJustOpened = !prevRightOpenRef.current && isRightPanelOpen;
    if (isNarrow) {
      if (leftJustOpened && isRightPanelOpen) {
        setIsRightPanelOpen(false);
      } else if (rightJustOpened && isLeftPanelOpen) {
        setIsLeftPanelOpen(false);
      }
    }
    prevLeftOpenRef.current = isLeftPanelOpen;
    prevRightOpenRef.current = isRightPanelOpen;
  }, [isLeftPanelOpen, isRightPanelOpen, setIsLeftPanelOpen, setIsRightPanelOpen]);

  const isOverlayNav = mainNav === 'assets' || mainNav === 'logs' || mainNav === 'workflows' || mainNav === 'agent';
  const mobileNavRef = useRef<HTMLElement | null>(null);
  const firstToolButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isMobileNavOpen) return;

    const drawer = mobileNavRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const focusableElements = drawer?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    const firstFocusable = focusableElements?.[0];
    const lastFocusable = focusableElements?.[focusableElements.length - 1];
    firstFocusable?.focus();

    const handleDrawerKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsMobileNavOpen(false);
        return;
      }
      if (event.key !== 'Tab' || !firstFocusable || !lastFocusable) return;

      if (event.shiftKey && document.activeElement === firstFocusable) {
        event.preventDefault();
        lastFocusable.focus();
      } else if (!event.shiftKey && document.activeElement === lastFocusable) {
        event.preventDefault();
        firstFocusable.focus();
      }
    };

    document.addEventListener('keydown', handleDrawerKeyDown);
    return () => {
      document.removeEventListener('keydown', handleDrawerKeyDown);
      if (previouslyFocused?.isConnected) {
        if (previouslyFocused.getClientRects().length > 0) {
          previouslyFocused.focus();
        } else {
          firstToolButtonRef.current?.focus();
        }
      }
    };
  }, [isMobileNavOpen]);

  // Global Workspace Navigation Keyboard Shortcuts (⌘1, ⌘2, ⌘3, ⌘4→Logs, G, R, T, A, S, ⌘,)
  // Global Workspace Navigation Keyboard Shortcuts with Custom Remapping Support (T-04)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Avoid intercepting keystrokes in inputs, textareas, or content-editable elements
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.tagName === 'SELECT')
      ) {
        return;
      }

      const isMac = typeof navigator !== 'undefined' && navigator.platform?.toUpperCase().includes('MAC');
      const cmdOrCtrl = isMac ? e.metaKey : e.ctrlKey;

      const parts: string[] = [];
      if (cmdOrCtrl) parts.push('Ctrl/Cmd');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');

      let mainKey = e.key;
      if (mainKey === ' ') mainKey = 'Space';
      else if (mainKey.length === 1) mainKey = mainKey.toUpperCase();
      parts.push(mainKey);
      const pressedCombo = parts.join(' + ').toLowerCase();

      // Read effective shortcuts (defaults + custom overrides)
      const shortcuts = settingsPersistence.getEffectiveShortcuts();

      const matches = (id: string, fallback: string) => {
        const bound = (shortcuts[id] || fallback).toLowerCase();
        return bound === pressedCombo;
      };

      if (matches('nav-assets', 'Ctrl/Cmd + 2')) {
        e.preventDefault();
        navigateToMainNav('assets');
      } else if (matches('nav-jobs', 'Ctrl/Cmd + 3')) {
        e.preventDefault();
        navigateToMainNav('jobs');
      } else if (matches('nav-logs', 'Ctrl/Cmd + 4')) {
        e.preventDefault();
        navigateToMainNav('logs');
      } else if (matches('tool-model', 'G')) {
        e.preventDefault();
        navigateToTool('model');
        setIsLeftPanelOpen(true);
      } else if (matches('tool-remesh', 'R')) {
        e.preventDefault();
        navigateToTool('remesh');
        setIsLeftPanelOpen(true);
      } else if (matches('tool-texture', 'T')) {
        e.preventDefault();
        navigateToTool('texture');
        setIsLeftPanelOpen(true);
      } else if (matches('tool-uv', 'U')) {
        e.preventDefault();
        navigateToTool('uv');
        setIsLeftPanelOpen(true);
      } else if (matches('tool-edit', 'E')) {
        e.preventDefault();
        navigateToTool('edit');
        setIsLeftPanelOpen(true);
      } else if (matches('tool-animation', 'A')) {
        e.preventDefault();
        navigateToTool('animation');
        setIsLeftPanelOpen(true);
      } else if (matches('tool-rigging', 'K')) {
        e.preventDefault();
        navigateToTool('rigging');
        setIsLeftPanelOpen(true);
      } else if (matches('tool-segment', 'S')) {
        e.preventDefault();
        navigateToTool('segment');
        setIsLeftPanelOpen(true);
      } else if (matches('command-palette', 'Ctrl/Cmd + K')) {
        e.preventDefault();
        useUIStore.getState().toggleCommandPalette();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigateToMainNav, navigateToTool, router, setIsLeftPanelOpen]);

  useEffect(() => {
    const rawPath = pathname?.toLowerCase() ?? '';
    const cleanPath = rawPath.replace(/\/+$/, ''); // Strip trailing slashes

    // Bare /workspace always opens Generate; never an empty dashboard
    if (cleanPath === '/workspace') {
      router.replace('/workspace/generate');
      return;
    }

    // Assets route
    if (cleanPath === '/workspace/assets') {
      setMainNav('assets');
      return;
    }

    // Workspace Logs route
    if (cleanPath === '/workspace/logs') {
      setMainNav('logs');
      return;
    }

    // Node Workflow Editor route
    if (cleanPath === '/workspace/workflows' || cleanPath.startsWith('/workspace/workflows/')) {
      setMainNav('workflows');
      return;
    }

    // Agent chat route (/workspace/agent, /c/<conversation_id>, and nested agent chats)
    if (
      cleanPath === '/workspace/agent' ||
      cleanPath.startsWith('/workspace/agent/') ||
      cleanPath === '/c' ||
      cleanPath.startsWith('/c/')
    ) {
      setMainNav('agent');
      return;
    }

    // Jobs routes: /workspace/jobs or /workspace/jobs/[id]
    if (cleanPath.startsWith('/workspace/jobs')) {
      setMainNav('jobs');
      return;
    }

    // Workspace tool routes: /workspace/[tool]
    setMainNav('workspace');
    if (cleanPath.startsWith('/workspace/')) {
      const toolSegment = cleanPath.replace('/workspace/', '').split('/')[0];
      const matched = ROUTE_SEGMENT_TO_TOOL[toolSegment] || 'model';
      setActiveTool(matched);
    }
  }, [pathname, setMainNav, setActiveTool, router]);

  // Close mobile nav on tool change
  useEffect(() => {
    setIsMobileNavOpen(false);
  }, [activeTool]);

  // Escape closes the phone tool-panel overlay (the desktop dock stays open).
  useEffect(() => {
    if (!isLeftPanelOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && window.innerWidth < 768) setIsLeftPanelOpen(false);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [isLeftPanelOpen, setIsLeftPanelOpen]);

  // Responsive panel management: on tablet/mobile (< 1024px), keep right panel closed by default to give generous 3D canvas room
  useEffect(() => {
    const desktopLayout = window.matchMedia('(min-width: 1024px)');
    const handleResponsiveLayout = () => {
      setIsRightPanelOpen(desktopLayout.matches);
      if (window.innerWidth < 768) {
        setIsLeftPanelOpen(false);
      }
    };
    handleResponsiveLayout();
    desktopLayout.addEventListener('change', handleResponsiveLayout);
    return () => desktopLayout.removeEventListener('change', handleResponsiveLayout);
  }, [setIsLeftPanelOpen, setIsRightPanelOpen]);

  // Ensure mobile nav resets when crossing desktop breakpoint
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setIsMobileNavOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);



  // Warm route/panel chunks after first paint so switching views never waits on module loading.
  useEffect(() => {
    const loaders: Array<() => Promise<unknown>> = [
      () => import('./Agent/AgentPanel'),
      () => import('./Dashboard/OutputsPage'),
      () => import('./Logs/LogsPanel'),
      () => import('./Workflows/WorkflowEditorPage'),
      () => import('./Panels/TexturePanel'),
      () => import('./Panels/SegmentationPanel'),
      () => import('./Panels/RemeshPanel'),
      () => import('./Panels/UVPanel'),
      () => import('./Panels/RiggingPanel'),
      () => import('./Panels/AnimationPanel'),
      () => import('./Panels/RefinePanel'),
      () => import('./Panels/LODPanel'),
      () => import('./Panels/CollisionPanel'),
      () => import('./Panels/BakePanel'),
      () => import('./Panels/GeneratePanel'),
      () => import('./Viewport/ViewportToolOverlay'),
    ];
    let cancelled = false;
    let timer = 0;
    let index = 0;
    const next = () => {
      if (cancelled || index >= loaders.length) return;
      const load = loaders[index++];
      timer = window.setTimeout(() => {
        void load().catch(() => {}).finally(next);
      }, index === 1 ? 250 : 120);
    };
    next();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const renderToolPanel = () => {
    switch (activeTool) {
      case 'model':
      case 'tools':
        return <GeneratePanel />;
      case 'segment':
        return <SegmentationPanel />;
      case 'remesh':
        return <RemeshPanel />;
      case 'uv':
        return <UVPanel />;
      case 'texture':
        return <TexturePanel />;
      case 'rigging':
        return <RiggingPanel />;
      case 'animation':
        return <AnimationPanel />;
      case 'refine':
        return <RefinePanel />;
      case 'lod':
        return <LODPanel />;
      case 'collision':
        return <CollisionPanel />;
      case 'bake':
        return <BakePanel />;
      default:
        return <GeneratePanel />;
    }
  };

  return (
    <div id="forge3d-app-root" className="relative flex flex-col h-dvh w-full overflow-hidden bg-[hsl(var(--background))] text-foreground">
      <div aria-hidden="true" className="studio-top-shadow" />
      <div className="flex flex-col h-full w-full bg-[var(--app-shell-bg)] overflow-hidden">
      <div className="flex-shrink-0 relative z-50 md:px-2 md:pt-1 md:pb-1 md:bg-[var(--app-shell-bg)]">
        <TopHeader onMobileMenuToggle={() => setIsMobileNavOpen(!isMobileNavOpen)} isMobileNavOpen={isMobileNavOpen} />
      </div>
      <MeshOrientationModal />
      <div
        className="flex flex-1 overflow-hidden relative"
        style={{ ['--workspace-flyout-left' as string]: isLeftPanelOpen ? '318px' : '68px' }}
      >
        {/* Mobile navigation drawer overlay */}
        <AnimatePresence>
          {isMobileNavOpen && (
            <>
              {/* Backdrop */}
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsMobileNavOpen(false)}
                className="fixed inset-0 bg-black/55 backdrop-blur-sm z-40 md:hidden"
              />
              {/* Drawer */}
              <motion.aside
                ref={mobileNavRef}
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={MOTION_SPRING}
                className="liquid-glass fixed left-0 top-0 bottom-0 w-[224px] max-w-[80vw] rounded-r-3xl overflow-hidden z-50 md:hidden"
                role="dialog"
                aria-modal="true"
                aria-label="Studio navigation"
              >
                <div className="h-full flex flex-col">
                  <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-white/10">
                    <span className="font-extrabold text-[11px] tracking-wider text-white uppercase">Tools</span>
                    <button
                      type="button"
                      onClick={() => setIsMobileNavOpen(false)}
                      className="p-1 rounded-full text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-white/10 transition-colors"
                      aria-label="Close navigation menu"
                    >
                      <HugeiconsIcon icon={Cancel} size={15} className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto">
                    <LeftNavigation isMobileDrawer onToolSelect={() => setIsMobileNavOpen(false)} />
                  </div>
                </div>
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        {/* Center Workspace & 3D Stage */}
        <div className="flex-1 h-full relative overflow-hidden min-w-0">
          {/* Center 3D Viewport Stage: kept mounted across navigation and paused off-screen so WebGL never tears down/rebuilds on view switches */}
          <main
            id="center-viewport-stage"
            inert={mainNav !== 'workspace'}
            aria-hidden={mainNav !== 'workspace'}
            className={`absolute inset-0 z-0 overflow-hidden ${mainNav === 'workspace' ? '' : 'invisible pointer-events-none'}`}
            style={{
              background: environmentSettings?.backgroundColor && environmentSettings.backgroundColor !== 'transparent'
                ? environmentSettings.backgroundColor
                : 'var(--viewport-bg-default)',
            }}
          >
            <MeshViewer paused={mainNav !== 'workspace'} />
            <div
              className={`absolute inset-0 pointer-events-none z-10 ${isLeftPanelOpen ? 'md:left-[310px]' : 'md:left-[60px]'} ${isRightPanelOpen ? 'md:right-[250px]' : 'md:right-0'}`}
            >
              <ViewportToolOverlay isRightPanelOpen={isRightPanelOpen} />
            </div>
          </main>

          {/* Left Fused Studio Dock: Nav Rail + active panel (tool panel or Assets/Logs/Workflows/Agent) */}
          {(mainNav === 'workspace' || mainNav === 'assets' || mainNav === 'logs' || mainNav === 'workflows' || mainNav === 'agent') && (
            <div
              id="left-fused-studio-dock"
              className={`${
                mainNav === 'assets' || mainNav === 'logs' || mainNav === 'workflows' || mainNav === 'agent'
                  ? 'flex absolute inset-0 z-[15] md:z-20 bg-[hsl(var(--surface-1))]'
                  : mainNav === 'workspace' && mobilePanelsReady && isLeftPanelOpen
                    ? 'liquid-glass flex absolute inset-1.5 rounded-3xl md:inset-auto md:left-0 md:top-0 md:bottom-0 md:rounded-none md:rounded-r-2xl z-30 md:z-20'
                    : 'liquid-glass hidden md:flex md:absolute md:left-0 md:top-0 md:bottom-0 md:rounded-r-2xl md:z-20'
              } md:flex-row overflow-hidden`}
            >
              <aside
                id="left-tool-rail-shell"
                aria-label="Studio navigation"
                className="hidden md:block w-[60px] h-full flex-shrink-0 border-r border-white/10 overflow-hidden"
              >
                <LeftNavigation firstToolButtonRef={firstToolButtonRef} />
              </aside>

              {isLeftPanelOpen && (
                <aside
                  id="left-unified-studio-panel"
                  aria-label="Studio tools"
                  className={`${mainNav === 'workspace' ? 'flex' : 'hidden'} w-full md:w-[250px] h-full flex-col overflow-hidden bg-transparent`}
                >
                  <div className="flex md:hidden items-center justify-end px-2.5 pt-2 pb-0.5 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => setIsLeftPanelOpen(false)}
                      aria-label="Close tool panel"
                      className="p-1.5 rounded-full text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <HugeiconsIcon icon={Cancel} size={14} className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div
                    id="tool-content-drawer"
                    className="w-full flex-1 min-h-0 flex flex-col overflow-hidden bg-transparent relative"
                  >
                    {/* Instant tool mount: no exit-then-enter wait, the panel switches on the same frame as the click. */}
                    <div key={activeTool} className="h-full w-full flex flex-col overflow-hidden">
                      {renderToolPanel()}
                    </div>
                  </div>
                </aside>
              )}

              {(isOverlayNav || agentMounted) && (
                <aside
                  id="left-fused-overlay-panel"
                  aria-label="Studio page"
                  className={`${isOverlayNav ? 'flex-1 min-w-0 h-full flex flex-col' : 'hidden'} overflow-hidden bg-[hsl(var(--surface-0))]`}
                >
                  {mainNav === 'assets' && (
                    <div key="assets-overlay" className="h-full w-full overflow-auto flex flex-col">
                      <OutputsPage />
                    </div>
                  )}
                  {mainNav === 'logs' && (
                    <div key="logs-overlay" className="h-full w-full overflow-hidden flex flex-col">
                      <LogsPanel />
                    </div>
                  )}
                  {mainNav === 'workflows' && (
                    <div key="workflows-overlay" className="h-full w-full overflow-hidden flex flex-col">
                      <WorkflowEditorPage />
                    </div>
                  )}
                  {(mainNav === 'agent' || agentMounted) && (
                    <div
                      key="agent-overlay"
                      className={`${mainNav === 'agent' ? 'flex' : 'hidden'} h-full w-full flex-col overflow-hidden`}
                    >
                      <AgentPanel />
                    </div>
                  )}
                </aside>
              )}
            </div>
          )}

          {/* Context-Aware Control & Property Panel (Right, 250px) */}
          {isRightPanelOpen && (mainNav === 'workspace' || isOverlayNav) && (
            <aside
              id="right-inspector-assets-column"
              aria-label="Inspector and assets"
              className={`${
                mainNav === 'workspace'
                  ? (mobilePanelsReady ? 'flex' : 'hidden md:flex')
                  : 'hidden'
              } liquid-glass absolute inset-1.5 rounded-3xl md:inset-auto md:right-0 md:top-0 md:bottom-0 md:rounded-none md:rounded-l-2xl w-[calc(100%-0.75rem)] md:w-[250px] overflow-hidden flex-col z-20`}
            >
              <RightWorkspacePanel />
            </aside>
          )}
        </div>

        {/* Jobs overlay with smooth Framer Motion transition */}
        <AnimatePresence mode="wait" initial={false}>
          {mainNav === 'jobs' && (
            <motion.div
              key="jobs-overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={MOTION_FAST}
              className="absolute inset-0 z-[15] bg-[hsl(var(--surface-0))] overflow-auto flex flex-col"
            >
              <JobDetailView onBack={() => setMainNav('workspace')} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Mobile Bottom Switcher Pill (md:hidden): single-active-pane navigation with Liquid Glass */}
      {mainNav === 'workspace' && (() => {
        const activeTabIdx = mobilePanelsReady && isLeftPanelOpen
          ? 1
          : mobilePanelsReady && isRightPanelOpen
            ? 2
            : 0;
        return (
          <nav
            aria-label="Mobile workspace view switcher"
            className="liquid-glass-pill md:hidden relative flex-shrink-0 grid grid-cols-3 gap-1 mx-2 mt-1 mb-[max(0.375rem,env(safe-area-inset-bottom))] p-1 rounded-full z-40"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-1 rounded-full bg-white/15 border border-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)] transition-transform duration-200 ease-out"
              style={{
                width: 'calc((100% - 8px) / 3)',
                transform: `translateX(${activeTabIdx * 100}%)`,
              }}
            />
            <button
              type="button"
              onClick={() => {
                setIsLeftPanelOpen(false);
                setIsRightPanelOpen(false);
              }}
              aria-pressed={activeTabIdx === 0}
              className={`relative z-10 h-8 rounded-full flex items-center justify-center gap-1.5 text-[11px] font-medium transition-[color,transform] duration-150 active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                activeTabIdx === 0
                  ? 'text-[hsl(var(--brand-yellow))] font-semibold'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white'
              }`}
            >
              <HugeiconsIcon icon={Box} size={14} className="w-3.5 h-3.5 shrink-0" />
              <span>3D View</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsRightPanelOpen(false);
                setIsLeftPanelOpen(true);
              }}
              aria-pressed={activeTabIdx === 1}
              className={`relative z-10 h-8 rounded-full flex items-center justify-center gap-1.5 text-[11px] font-medium transition-[color,transform] duration-150 active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                activeTabIdx === 1
                  ? 'text-[hsl(var(--brand-yellow))] font-semibold'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white'
              }`}
            >
              <HugeiconsIcon icon={SlidersHorizontalIcon} size={14} className="w-3.5 h-3.5 shrink-0" />
              <span>Tool</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsLeftPanelOpen(false);
                setIsRightPanelOpen(true);
              }}
              aria-pressed={activeTabIdx === 2}
              className={`relative z-10 h-8 rounded-full flex items-center justify-center gap-1.5 text-[11px] font-medium transition-[color,transform] duration-150 active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                activeTabIdx === 2
                  ? 'text-[hsl(var(--brand-yellow))] font-semibold'
                  : 'text-[hsl(var(--muted-foreground))] hover:text-white'
              }`}
            >
              <HugeiconsIcon icon={FolderOpenIcon} size={14} className="w-3.5 h-3.5 shrink-0" />
              <span>Assets</span>
            </button>
          </nav>
        );
      })()}

      <ExportModal />
      </div>
    </div>
  );
};

export default WorkspaceShell;
