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
  useWorkspaceExecution,
} from './store/WorkspaceContext';
import { TopHeader } from './Header/TopHeader';
import { MeshOrientationModal } from './components/MeshOrientationModal';
import { LeftNavigation } from './Navigation/LeftNavigation';


import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel } from '@hugeicons/core-free-icons';
import { settingsPersistence } from '@/services/settingsPersistence';
import { useUIStore } from '@/stores/useUIStore';
// Dynamic imports for heavy 3D components and panels
const MeshViewer = dynamic(() => import('./Viewport/MeshViewer').then(mod => mod.MeshViewer), {
  ssr: false,
  loading: () => <div className="w-full h-full bg-[hsl(var(--surface-0))] animate-pulse" />
});

import { MOTION_FAST, MOTION_SPRING } from '@/lib/motion';

import { GeneratePanel } from './Panels/GeneratePanel';

const PanelLoadingFallback = () => (
  <div className="w-full h-full p-4 space-y-4 animate-pulse bg-[hsl(var(--surface-0))]">
    <div className="h-7 bg-white/5 rounded-lg w-1/2" />
    <div className="h-20 bg-white/5 rounded-lg w-full" />
    <div className="h-36 bg-white/5 rounded-lg w-full" />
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
const JobDetailView = dynamic(() => import('./Jobs/JobDetailView').then(mod => mod.JobDetailView), {
  ssr: false,
  loading: () => <div className="w-full h-full animate-pulse bg-[hsl(var(--surface-0))]" />,
});
const ViewportToolOverlay = dynamic(() => import('./Viewport/ViewportToolOverlay').then(mod => mod.ViewportToolOverlay), {
  ssr: false,
});

import { RightWorkspacePanel } from './RightPanel/RightWorkspacePanel';

const OutputsPage = dynamic(() => import('./Dashboard/OutputsPage').then(mod => mod.OutputsPage), {
  ssr: false,
  loading: () => <div className="w-full h-full animate-pulse bg-[hsl(var(--surface-0))]" />,
});
const LogsPanel = dynamic(() => import('./Logs/LogsPanel').then(mod => mod.LogsPanel), {
  ssr: false,
  loading: () => <div className="w-full h-full animate-pulse bg-[hsl(var(--surface-0))]" />,
});

const ExportModal = dynamic(() => import('./Modals/ExportModal').then(mod => mod.ExportModal), {
  ssr: false,
});
const SettingsModal = dynamic(() => import('./Modals/SettingsModal').then(mod => mod.SettingsModal), {
  ssr: false,
});
import type { ToolType } from './types';

const ROUTE_SEGMENT_TO_TOOL: Record<string, ToolType> = {
  'generate': 'model',
  'retopology': 'remesh',
  'texture': 'texture',
  'texture-edit': 'texture',
  'texture-pbr': 'pbr',
  'smart-uv': 'uv',
  'segmentation': 'segment',
  'animate': 'animation',
  'rigging': 'rigging',
};

export const WorkspaceShell: React.FC = () => {
  const pathname = usePathname();
  const router = useRouter();

  const {
    mainNav, setMainNav, activeTool, setActiveTool,
    isLeftPanelOpen, isRightPanelOpen,
    setIsLeftPanelOpen, setIsRightPanelOpen,
    navigateToTool, navigateToMainNav, setIsSettingsOpen,
  } = useWorkspaceTool();
  const { currentAsset } = useWorkspaceAssets();
  const { environmentSettings } = useWorkspaceGenerationSettings();
  const {
    runRemeshGeneration, runTextureGeneration,
    runUVUnwrapGeneration, runSegmentation,
  } = useWorkspaceGenerationActions();
  const { workspaceId } = useWorkspaceAssets();
  const { runningTools, activeTask, jobsById } = useWorkspaceExecution();
  const [floatingJobState, setFloatingJobState] = useState<'hidden' | 'running' | 'completed_auto_hide'>('hidden');

  const taskToTool = (type?: string) => {
    switch (type) {
      case 'texture': return 'texture' as const;
      case 'remesh': return 'remesh' as const;
      case 'uv': return 'uv' as const;
      case 'segment': return 'segment' as const;
      case 'rigging': return 'rigging' as const;
      case 'animation': return 'animation' as const;
      default: return 'model' as const;
    }
  };

  const runningTasks = [
    ...Object.values(jobsById || {}),
    ...(activeTask ? [activeTask] : []),
  ].filter((t) => t.status === 'running' || t.status === 'queued');

  const bgTask = runningTasks.find((t) => {
    const tTool = taskToTool(t.type);
    if (mainNav !== 'workspace') return true;
    if (tTool !== activeTool) return true;
    if (t.workspaceId && workspaceId !== t.workspaceId) return true;
    return false;
  }) || null;

  const bgTool = bgTask ? taskToTool(bgTask.type) : (runningTools.find((t) => mainNav !== 'workspace' || t !== activeTool) || null);

  useEffect(() => {
    if (bgTool) {
      setFloatingJobState('running');
      return;
    }
    if (floatingJobState === 'running') {
      if (mainNav === 'workspace' && activeTask && runningTools.includes(activeTool) && (!activeTask.workspaceId || activeTask.workspaceId === workspaceId)) {
        setFloatingJobState('hidden');
        return;
      }
      setFloatingJobState('completed_auto_hide');
      const timer = setTimeout(() => setFloatingJobState('hidden'), 4000);
      return () => clearTimeout(timer);
    }
  }, [bgTool, floatingJobState, mainNav, activeTool, activeTask, runningTools, workspaceId]);

  // Mobile menu state: left navigation drawer
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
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
      } else if (matches('nav-settings', 'Ctrl/Cmd + ,')) {
        e.preventDefault();
        setIsSettingsOpen(true);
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
      } else if (matches('quick-save', 'Ctrl/Cmd + S')) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('saveWorkspaceSnapshotPrompt'));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigateToMainNav, navigateToTool, router, setIsLeftPanelOpen, setIsSettingsOpen]);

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
      case 'pbr':
        return <TexturePanel />;
      case 'rigging':
        return <RiggingPanel />;
      case 'animation':
        return <AnimationPanel />;
      default:
        return <GeneratePanel />;
    }
  };

  return (
    <div id="forge3d-app-root" className="relative flex flex-col h-screen w-screen overflow-hidden bg-[hsl(var(--background))] text-foreground">
      <div aria-hidden="true" className="studio-top-white-veil" />
      <div className="flex flex-col h-full w-full bg-[#0d0d0f] overflow-hidden">
      <div className="flex-shrink-0 relative z-50 md:h-11 md:px-3 md:pt-2 md:bg-[#0d0d0f]">
        <TopHeader onMobileMenuToggle={() => setIsMobileNavOpen(!isMobileNavOpen)} isMobileNavOpen={isMobileNavOpen} />
      </div>
      <MeshOrientationModal />
      <div
        className="flex flex-1 overflow-hidden relative"
        style={{ ['--workspace-flyout-left' as string]: isLeftPanelOpen ? '327px' : '78px' }}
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
                className="fixed inset-0 bg-black/60 z-40 md:hidden"
              />
              {/* Drawer */}
              <motion.aside
                ref={mobileNavRef}
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={MOTION_SPRING}
                className="fixed left-0 top-0 bottom-0 w-[260px] max-w-[85vw] z-50 md:hidden"
                role="dialog"
                aria-modal="true"
                aria-label="Studio navigation"
              >
                <div className="h-full flex flex-col">
                  <div className="flex items-center justify-between px-3 py-3 bg-[hsl(var(--surface-0))] border-b border-white/[0.08]">
                    <span className="font-extrabold text-xs tracking-wider text-white uppercase">Tools</span>
                    <button
                      type="button"
                      onClick={() => setIsMobileNavOpen(false)}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-[hsl(var(--surface-1))] transition-colors"
                      aria-label="Close navigation menu"
                    >
                      <HugeiconsIcon icon={Cancel} size={16} className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto bg-[hsl(var(--surface-0))]">
                    <LeftNavigation isMobileDrawer onToolSelect={() => setIsMobileNavOpen(false)} />
                  </div>
                </div>
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        {/* Center Workspace & 3D Stage */}
        <div className="flex-1 h-full relative overflow-hidden min-w-0">
          {/* Center 3D Viewport Stage: Full-bleed seamless canvas behind floating panels */}
          {mainNav === 'workspace' && (
            <main
              id="center-viewport-stage"
              className="absolute inset-0 z-0 overflow-hidden"
              style={{
                background: environmentSettings?.backgroundColor && environmentSettings.backgroundColor !== 'transparent'
                  ? environmentSettings.backgroundColor
                  : 'radial-gradient(ellipse 65% 60% at 50% 50%, #5c5c5c 0%, #424242 22%, #2b2b2b 46%, #181818 68%, #0b0b0b 86%, #000000 100%)',
              }}
            >
              <MeshViewer />
              <div
                className={`absolute inset-0 pointer-events-none z-10 ${isLeftPanelOpen ? 'md:left-[315px]' : 'md:left-[66px]'} ${isRightPanelOpen ? 'md:right-[260px]' : 'md:right-0'}`}
              >
                <ViewportToolOverlay isRightPanelOpen={isRightPanelOpen} />
              </div>
            </main>
          )}

          {/* Opaque dark charcoal backing behind left & right panels expanded vertically to meet header & bottom */}
          {(mainNav === 'workspace' || mainNav === 'assets' || mainNav === 'logs') && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute left-0 top-0 bottom-0 z-[15] hidden md:block bg-[#0d0d0f] ${
                mainNav === 'workspace' && isLeftPanelOpen ? 'w-[315px]' : 'w-[78px]'
              }`}
            />
          )}
          {mainNav === 'workspace' && isRightPanelOpen && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute right-0 top-0 bottom-0 z-[15] hidden md:block w-[260px] bg-[#0d0d0f]"
            />
          )}

          {/* Left Fused Studio Pair: Nav Rail (54px) + Tool Panel (248px) inside one rounded-[20px] shell */}
          {(mainNav === 'workspace' || mainNav === 'assets' || mainNav === 'logs') && (
            <div
              id="left-fused-studio-dock"
              className="absolute left-3 top-5 bottom-4 z-20 hidden md:flex flex-row rounded-[20px] border border-white/[0.12] overflow-hidden bg-[hsl(var(--surface-1))] shadow-[0_8px_28px_rgba(0,0,0,0.55),0_2px_10px_rgba(0,0,0,0.4)]"
            >
              <aside
                id="left-tool-rail-shell"
                aria-label="Studio navigation"
                className="w-[54px] h-full flex-shrink-0 bg-[hsl(var(--surface-1))] overflow-hidden"
              >
                <LeftNavigation firstToolButtonRef={firstToolButtonRef} />
              </aside>

              {mainNav === 'workspace' && isLeftPanelOpen && (
                <aside
                  id="left-unified-studio-panel"
                  aria-label="Studio tools"
                  className="w-[248px] h-full flex flex-col overflow-hidden bg-[hsl(var(--surface-2))]"
                >
                  <div
                    id="tool-content-drawer"
                    className="w-full h-full flex flex-col overflow-hidden bg-[hsl(var(--surface-2))] relative"
                  >
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={activeTool}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.14, ease: 'easeOut' }}
                        className="h-full w-full flex flex-col overflow-hidden"
                      >
                        {renderToolPanel()}
                      </motion.div>
                    </AnimatePresence>
                  </div>
                </aside>
              )}
            </div>
          )}

          {/* Context-Aware Control & Property Panel (Right, 248px) */}
          {mainNav === 'workspace' && isRightPanelOpen && (
            <aside
              id="right-inspector-assets-column"
              aria-label="Inspector and assets"
              className="absolute inset-x-0 top-0 bottom-0 md:inset-auto md:right-3 md:top-5 md:bottom-4 w-full md:w-[248px] md:rounded-[20px] md:border md:border-white/[0.12] shadow-[0_8px_28px_rgba(0,0,0,0.55),0_2px_10px_rgba(0,0,0,0.4)] overflow-hidden bg-[hsl(var(--surface-1))] flex flex-col z-20"
            >
              <RightWorkspacePanel />
            </aside>
          )}
        </div>

        {/* Assets/Jobs overlays with smooth Framer Motion transition */}
        <AnimatePresence mode="wait" initial={false}>
          {mainNav === 'assets' && (
            <motion.div
              key="assets-overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={MOTION_FAST}
              className="absolute inset-0 md:left-[78px] md:top-5 md:bottom-4 md:right-3 md:rounded-[20px] md:border md:border-white/[0.12] z-[15] bg-[hsl(var(--surface-0))] overflow-auto flex flex-col"
            >
              <OutputsPage />
            </motion.div>
          )}
          {mainNav === 'logs' && (
            <motion.div
              key="logs-overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={MOTION_FAST}
              className="absolute inset-0 md:left-[78px] md:top-5 md:bottom-4 md:right-3 md:rounded-[20px] md:border md:border-white/[0.12] z-[15] bg-[hsl(var(--surface-0))] overflow-hidden flex flex-col"
            >
              <LogsPanel />
            </motion.div>
          )}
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
      {floatingJobState !== 'hidden' && (
        <button
          type="button"
          onClick={() => {
            if (bgTool) navigateToTool(bgTool);
            setFloatingJobState('hidden');
          }}
          className="fixed top-14 right-4 z-[60] flex items-center gap-2 px-3 py-1.5 rounded-full border border-[hsl(var(--primary))]/40 bg-[hsl(var(--surface-2))]/95 backdrop-blur-md shadow-lg text-xs text-[hsl(var(--foreground))] hover:border-[hsl(var(--primary))] transition-colors cursor-pointer"
        >
          <span className={`w-2 h-2 rounded-full ${floatingJobState === 'running' ? 'bg-[hsl(var(--primary))] shadow-[0_0_8px_hsl(var(--primary))] animate-pulse' : 'bg-emerald-400'}`} />
          <span className="font-medium">
            {floatingJobState === 'running'
              ? `Running in ${bgTool || 'background'}...`
              : 'Job completed'}
          </span>
        </button>
      )}
      <SettingsModal />
      <ExportModal />
      </div>
    </div>
  );
};

export default WorkspaceShell;
