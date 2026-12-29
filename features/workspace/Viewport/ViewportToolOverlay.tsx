'use client';

import React, { useState, useEffect, useRef, useId, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import {
  useWorkspaceViewport,
  useWorkspaceTool,
  useWorkspaceAssets,
  useWorkspaceGenerationSettings,
  useWorkspaceExecution,
} from '../store/WorkspaceContext';
import { normalizeModelAsset } from '../types';
import { toast } from "@/components/motion/animated-toast-stack";
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/skeleton';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  CameraIcon,
  ChevronDownIcon,
  FolderOpenIcon,
  HelpCircleIcon,
  LayersIcon,
  SettingsIcon,
} from '@hugeicons/core-free-icons';
import { Download, RotateCcw, StudioBone } from '@/components/icons/hugeicons-components';
import type { LightTone, ModelAsset, ShadingMode } from '../types';
import { useViewerStore, loadModelInViewer } from '@/stores/useViewerStore';
import { useRigStore } from '@/stores/useRigStore';

const RigPanel = dynamic(() => import('./RigPanel').then((mod) => mod.RigPanel), {
  ssr: false,
  loading: () => (
    <aside role="status" aria-label="Loading rig editor" className="pointer-events-auto absolute top-4 left-4 md:left-6 z-30 w-[264px] rounded-2xl bg-[hsl(var(--surface-1))] border border-border p-3 space-y-3">
      <div className="flex items-center gap-2">
        <Skeleton className="h-4 w-4 motion-reduce:animate-none" />
        <Skeleton className="h-3 w-16 motion-reduce:animate-none" />
      </div>
      <div className="flex gap-2">
        <Skeleton className="h-7 flex-1 motion-reduce:animate-none" />
        <Skeleton className="h-7 w-7 motion-reduce:animate-none" />
        <Skeleton className="h-7 w-7 motion-reduce:animate-none" />
      </div>
      <Skeleton className="h-24 w-full motion-reduce:animate-none" />
    </aside>
  ),
});
import { getApiClient, type WorkspaceOutputCategory } from '@/services/apiClient';
import { requestMeshOrientation } from '../components/MeshOrientationModal';
import { CameraTriad } from './CameraTriad';
import { AnimationPlayerBar } from './AnimationPlayerBar';
import {
  dispatchCameraPreset,
  dispatchViewportLighting,
  dispatchViewportSnapshot,
  type CameraPresetKey,
} from './viewportEvents';
import { shouldCloseFlyout } from '../utils/flyoutDismiss';
import { invalidateDracoPreview } from '../lib/dracoPreview';

interface ViewportToolOverlayProps {
  isRightPanelOpen?: boolean;
}

const SHORTCUTS = [
  { keys: 'Left Drag', action: 'Orbit camera' },
  { keys: 'Right Drag', action: 'Pan view' },
  { keys: 'Scroll', action: 'Zoom in / out' },
  { keys: 'Double Click', action: 'Focus & fit model' },
  { keys: 'XYZ Triad', action: 'Orient mesh to selected axis' },
  { keys: 'R', action: 'Fit & reset camera' },
  { keys: 'O', action: 'Toggle Perspective / Ortho' },
  { keys: 'G', action: 'Toggle ground grid' },
  { keys: 'W', action: 'Cycle wireframe mode' },
  { keys: 'E', action: 'Toggle explode parts' },
] as const;

const SURROUNDING_PRESETS: readonly { id: LightTone; label: string }[] = [
  { id: 'studio', label: 'Studio Softbox' },
  { id: 'sunset', label: 'Golden Sunset' },
  { id: 'arctic', label: 'Arctic Rim' },
  { id: 'noir', label: 'Rim Noir' },
  { id: 'cyberpunk', label: 'Neon Dual-Tone' },
  { id: 'overcast', label: 'Daylight Overcast' },
];


const OUTPUT_CATEGORIES: { id: WorkspaceOutputCategory; label: string }[] = [
  { id: 'retopology', label: 'Retopology' },
  { id: 'refine', label: 'Refine' },
  { id: 'rigging', label: 'Rigging' },
  { id: 'segment', label: 'Segment' },
  { id: 'texture', label: 'Texture' },
  { id: 'lod', label: 'LOD' },
  { id: 'collision', label: 'Collision' },
  { id: 'bake', label: 'Bake' },
];

const formatOutputSize = (bytes: number) => (
  bytes < 1024 ? `${bytes} B` :
  bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` :
  `${(bytes / (1024 * 1024)).toFixed(1)} MB`
);

const DOCK_ITEM_SPRING = {
  type: 'spring',
  stiffness: 460,
  damping: 32,
  mass: 0.55,
} as const;

function DockActionLabel({
  expanded,
  children,
  className = '',
}: {
  expanded: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden={!expanded}
      className={`inline-grid transition-[grid-template-columns,margin-left] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
        expanded ? 'grid-cols-[1fr] ml-1.5' : 'grid-cols-[0fr] ml-0'
      } ${className}`}
    >
      <span
        className={`overflow-hidden whitespace-nowrap transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
          expanded ? 'opacity-100 translate-x-0' : 'opacity-0 -translate-x-1'
        }`}
      >
        {children}
      </span>
    </span>
  );
}

export const ViewportToolOverlay: React.FC<ViewportToolOverlayProps> = ({
  isRightPanelOpen: propRightPanelOpen,
}) => {
  const reducedMotion = useReducedMotion() ?? false;
  const dockLayoutId = useId();
  const [isDockExpanded, setIsDockExpanded] = useState(false);
  const [hoveredDockAction, setHoveredDockAction] = useState<string | null>(null);
  const dockCollapseTimerRef = useRef<number | null>(null);

  const clearDockCollapseTimer = useCallback(() => {
    if (dockCollapseTimerRef.current !== null) {
      window.clearTimeout(dockCollapseTimerRef.current);
      dockCollapseTimerRef.current = null;
    }
  }, []);

  const openDock = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) return;
    clearDockCollapseTimer();
    setIsDockExpanded(true);
  }, [clearDockCollapseTimer]);

  const closeDock = useCallback(() => {
    clearDockCollapseTimer();
    dockCollapseTimerRef.current = window.setTimeout(() => {
      setIsDockExpanded(false);
      setHoveredDockAction(null);
    }, 90);
  }, [clearDockCollapseTimer]);

  useEffect(() => clearDockCollapseTimer, [clearDockCollapseTimer]);
  const {
    showWireframe,
    wireframeMode,
    setWireframeMode,
    showGrid,
    setShowGrid,
    isTurntable,
    setIsTurntable,
    shadingMode,
    setShadingMode,
    resetCamera,
  } = useWorkspaceViewport();
  const {
    isRightPanelOpen: contextRightPanelOpen,
    setIsExportModalOpen,
    activeTool,
  } = useWorkspaceTool();
  const {
    currentAsset,
    setCurrentAsset,
    workspaceId,
    updateAssetProperties,
    selectAsset,
    assets,
  } = useWorkspaceAssets();
  const { environmentSettings, setEnvironmentSettings } = useWorkspaceGenerationSettings();
  const { isExecuting, persistenceState } = useWorkspaceExecution();

  type OrientationState = 'idle' | 'downloading' | 'editing' | 'saving';
  const [orientationState, setOrientationState] = useState<OrientationState>('idle');
  const isOrienting = orientationState !== 'idle';
  const loadedModelUrl = useViewerStore((state) => state.loadedModelUrl);
  const viewerLoadState = useViewerStore((state) => state.assetSelectionState);
  const viewerSelectedAsset = useViewerStore((state) => state.selectedAsset);
  const orientationRequestIdRef = useRef(0);
  const currentAssetRef = useRef(currentAsset);
  useEffect(() => { currentAssetRef.current = currentAsset; }, [currentAsset]);
  useEffect(() => {
    if (
      orientationState !== 'idle' &&
      (!loadedModelUrl || viewerLoadState !== 'ready' || viewerSelectedAsset?.id !== currentAsset?.id)
    ) {
      orientationRequestIdRef.current += 1;
      setOrientationState('idle');
    }
  }, [orientationState, loadedModelUrl, viewerLoadState, viewerSelectedAsset?.id, currentAsset?.id]);



  const isRightPanelOpen = propRightPanelOpen ?? contextRightPanelOpen ?? false;
  const isRigMode = useRigStore((s) => s.isRigMode);
  const toggleRigMode = useRigStore((s) => s.toggleRigMode);
  const modelStats = useViewerStore((s) => s.modelStats);
  const hasRenderableMesh = Boolean(
    currentAsset &&
      currentAsset.category !== 'texture' &&
      currentAsset.format !== 'IMAGE' &&
      currentAsset.format !== 'FILE' &&
      (currentAsset.source?.viewUrl ||
        currentAsset.source?.localUrl ||
        currentAsset.artifacts?.gameReady ||
        currentAsset.artifacts?.source),
  );

  const [activePreset, setActivePreset] = useState<'Front' | 'Top' | 'Side' | 'Iso'>('Iso');
  const [activePopover, setActivePopover] = useState<'none' | 'settings' | 'help' | 'outputs'>('none');
  const isSettingsOpen = activePopover === 'settings';
  const isHelpOpen = activePopover === 'help';
  const isOutputsOpen = activePopover === 'outputs';
  const setIsSettingsOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setActivePopover((prev) => {
      const open = typeof next === 'function' ? next(prev === 'settings') : next;
      return open ? 'settings' : prev === 'settings' ? 'none' : prev;
    });
  }, []);
  const setIsHelpOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setActivePopover((prev) => {
      const open = typeof next === 'function' ? next(prev === 'help') : next;
      return open ? 'help' : prev === 'help' ? 'none' : prev;
    });
  }, []);
  const setIsOutputsOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setActivePopover((prev) => {
      const open = typeof next === 'function' ? next(prev === 'outputs') : next;
      return open ? 'outputs' : prev === 'outputs' ? 'none' : prev;
    });
  }, []);
  const [isSurroundingOpen, setIsSurroundingOpen] = useState(false);
  const outputSourceAssetId =
    workspaceId && currentAsset && currentAsset.workspace_id === workspaceId && hasRenderableMesh
      ? currentAsset.sourceAssetId ||
        currentAsset.asset_id ||
        (!currentAsset.id.startsWith('local_') &&
        !currentAsset.id.startsWith('hist_') &&
        !currentAsset.id.startsWith('upload_')
          ? currentAsset.id
          : null)
      : null;
  const outputContextKey = workspaceId && outputSourceAssetId ? `${workspaceId}:${outputSourceAssetId}` : '';
  const [expandedOutputCategories, setExpandedOutputCategories] = useState<Set<WorkspaceOutputCategory>>(() => new Set(['retopology']));
  const [activeOutputCat, setActiveOutputCat] = useState<WorkspaceOutputCategory>('retopology');
  const [outputContextKeyState, setOutputContextKeyState] = useState(outputContextKey);
  const isOutputContextReady = outputContextKeyState === outputContextKey;
  const queryClient = useQueryClient();
  const previousOutputOperationStateRef = useRef({ isExecuting, persistenceState });
  const outputCategoryQueries = useQueries({
    queries: OUTPUT_CATEGORIES.map(({ id }) => ({
      queryKey: ['workspace-operation-outputs', workspaceId, outputSourceAssetId, id],
      queryFn: ({ signal }) => getApiClient().getWorkspaceOperationOutputs(workspaceId!, outputSourceAssetId!, id, signal),
      enabled: Boolean(isOutputsOpen && isOutputContextReady && workspaceId && outputSourceAssetId),
      staleTime: 20_000,
      gcTime: 5 * 60 * 1000,
      retry: false,
    })),
  });
  const totalOperationOutputs = outputCategoryQueries.reduce((sum, query) => {
    const data = query.data;
    if (!data || data.workspace_id !== workspaceId || data.source_asset_id !== outputSourceAssetId) return sum;
    return sum + data.operations.reduce((opSum, op) => opSum + op.outputs.length, 0);
  }, 0);
  const hasOperationOutputs = totalOperationOutputs > 0;
  // Lighting presets are owned by the viewer store and applied by MeshViewer.
  const lightingTone = useViewerStore((state) => state.lightingMode);
  const assetSelectionState = useViewerStore((state) => state.assetSelectionState);
  const hologramSpeed = useViewerStore((state) => state.hologramSpeed);
  const setHologramSpeed = useViewerStore((state) => state.setHologramSpeed);
  const hologramStrength = useViewerStore((state) => state.hologramStrength);
  const setHologramStrength = useViewerStore((state) => state.setHologramStrength);
  const hologramOpacity = useViewerStore((state) => state.hologramOpacity);
  const setHologramOpacity = useViewerStore((state) => state.setHologramOpacity);
  const hologramColor = useViewerStore((state) => state.hologramColor);
  const setHologramColor = useViewerStore((state) => state.setHologramColor);
  const isExploded = useViewerStore((state) => state.isExploded);
  const setIsExploded = useViewerStore((state) => state.setIsExploded);
  const cameraProjection = useViewerStore((state) => state.cameraProjection);
  const setCameraProjection = useViewerStore((state) => state.setCameraProjection);
  const settingsPopoverRef = useRef<HTMLDivElement>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const helpPopoverRef = useRef<HTMLDivElement>(null);
  const helpTriggerRef = useRef<HTMLButtonElement>(null);
  const outputsPopoverRef = useRef<HTMLDivElement>(null);
  const outputsTriggerRef = useRef<HTMLButtonElement>(null);
  const previousWorkspaceIdRef = useRef(workspaceId);

  // Dismiss viewport popovers on outside click or Escape.
  useEffect(() => {
    if (!isSettingsOpen && !isHelpOpen && !isOutputsOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (isSettingsOpen && shouldCloseFlyout(target, settingsPopoverRef.current, settingsTriggerRef.current)) setIsSettingsOpen(false);
      if (isHelpOpen && shouldCloseFlyout(target, helpPopoverRef.current, helpTriggerRef.current)) setIsHelpOpen(false);
      if (isOutputsOpen && shouldCloseFlyout(target, outputsPopoverRef.current, outputsTriggerRef.current)) setIsOutputsOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (isOutputsOpen) outputsTriggerRef.current?.focus();
      else if (isSettingsOpen) settingsTriggerRef.current?.focus();
      else if (isHelpOpen) helpTriggerRef.current?.focus();
      setIsSettingsOpen(false);
      setIsHelpOpen(false);
      setIsOutputsOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isSettingsOpen, isHelpOpen, isOutputsOpen]);

  // Keep the tool-results flyout open until explicitly dismissed (outside click, Escape, or Close).
  useEffect(() => {
    if (previousWorkspaceIdRef.current !== workspaceId) {
      previousWorkspaceIdRef.current = workspaceId;
      setIsOutputsOpen(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (outputContextKeyState === outputContextKey) return;
    setOutputContextKeyState(outputContextKey);
  }, [outputContextKey, outputContextKeyState]);

  useEffect(() => {
    const previous = previousOutputOperationStateRef.current;
    previousOutputOperationStateRef.current = { isExecuting, persistenceState };
    const operationSettled = previous.isExecuting && !isExecuting;
    const persistenceCompleted = previous.persistenceState !== 'saved' && persistenceState === 'saved';
    if (operationSettled || persistenceCompleted) {
      void queryClient.invalidateQueries({ queryKey: ['workspace-operation-outputs'] });
    }
  }, [isExecuting, persistenceState, queryClient]);

  const toggleOutputCategory = (category: WorkspaceOutputCategory) => {
    if (!isOutputContextReady) return;
    setExpandedOutputCategories((previous) => {
      const next = new Set(previous);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      // Shift-modified viewport shortcuts avoid collisions with workspace tool navigation.
      if (event.shiftKey) {
        if (key === 'r') {
          resetCamera();
        } else if (key === 'g') {
          setShowGrid(showGrid === false ? true : false);
        } else if (key === 'e' && hasRenderableMesh) {
          setIsExploded(!isExploded);
        }
        return;
      }
      if (key === 'w') {
        setWireframeMode(wireframeMode === 'off' ? 'overlay' : 'off');
      } else if (key === 'o') {
        setCameraProjection(cameraProjection === 'perspective' ? 'orthographic' : 'perspective');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resetCamera, showGrid, setShowGrid, wireframeMode, setWireframeMode, hasRenderableMesh, isExploded, setIsExploded, cameraProjection, setCameraProjection]);

  const handleAdjustMeshOrientation = async () => {
    const selectedAsset = currentAsset;
    if (!selectedAsset || !workspaceId || isOrienting || isExecuting || !loadedModelUrl) return;

    const orientationRequestId = ++orientationRequestIdRef.current;
    const selectedAssetId = selectedAsset.asset_id || selectedAsset.id;
    if (!selectedAssetId || selectedAssetId.startsWith('local_')) {
      toast.error('Save this mesh to the workspace before changing its orientation');
      return;
    }
    if (selectedAsset.workspace_id && selectedAsset.workspace_id !== workspaceId) {
      toast.error('Select a mesh from the current workspace first');
      return;
    }

    const viewerState = useViewerStore.getState();
    if (viewerState.assetSelectionState !== 'ready' || viewerState.selectedAsset?.id !== selectedAsset.id) {
      toast.error('Wait until the selected mesh has finished loading');
      return;
    }

    const isStillSameLoadedMesh = () => {
      const latest = useViewerStore.getState();
      return currentAssetRef.current?.id === selectedAsset.id
        && latest.selectedAsset?.id === selectedAsset.id
        && latest.loadedModelUrl === loadedModelUrl
        && latest.assetSelectionState === 'ready';
    };

    try {
      setOrientationState('downloading');
      const blob = await getApiClient().downloadWorkspaceMesh(selectedAssetId);
      if (!isStillSameLoadedMesh()) {
        toast.info('The active mesh changed. Reopen orientation for the newly selected mesh.');
        return;
      }

      const extension = (selectedAsset.format || 'GLB').toLowerCase();
      const filename = selectedAsset.source?.filename || `${selectedAsset.name || 'mesh'}.${extension}`;
      const sourceFile = new File([blob], filename, { type: blob.type || 'application/octet-stream' });

      setOrientationState('editing');
      const orientedFile = await requestMeshOrientation(sourceFile);
      if (!orientedFile) return;
      if (orientedFile === sourceFile) {
        toast.info('No orientation changes were applied');
        return;
      }
      if (!isStillSameLoadedMesh()) {
        toast.error('The active mesh changed while the orientation editor was open. Nothing was saved.');
        return;
      }

      setOrientationState('saving');
      const saved = await getApiClient().replaceWorkspaceMeshFile(workspaceId, selectedAssetId, orientedFile);
      if (!saved.file_id?.trim()) {
        throw new Error('The backend did not return the replacement mesh file ID.');
      }
      void invalidateDracoPreview(selectedAssetId);
      if (selectedAsset.id !== selectedAssetId) {
        void invalidateDracoPreview(selectedAsset.id);
      }
      const cacheToken = Date.now();
      const baseUrl = saved.url || `/api/v1/system/jobs/${encodeURIComponent(selectedAssetId)}/download`;
      const savedUrl = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}v=${cacheToken}`;
      const thumbnailUrl = saved.thumbnail_url
        ? `${saved.thumbnail_url}${saved.thumbnail_url.includes('?') ? '&' : '?'}v=${cacheToken}`
        : '';

      const updatedAsset = normalizeModelAsset({
        ...selectedAsset,
        id: selectedAsset.id,
        asset_id: selectedAssetId,
        workspace_id: workspaceId,
        fileId: saved.file_id,
        name: selectedAsset.name,
        category: selectedAsset.category,
        format: 'GLB',
        file_size_mb: saved.file_size_mb,
        thumbnail: thumbnailUrl || selectedAsset.thumbnail,
        faces: saved.mesh_stats?.polygon_count ?? selectedAsset.faces,
        triangles: saved.mesh_stats?.polygon_count ?? selectedAsset.triangles,
        vertices: saved.mesh_stats?.vertex_count ?? selectedAsset.vertices,
        statsAvailable: true,
        source: {
          ...selectedAsset.source,
          filename: saved.filename || orientedFile.name,
          subfolder: selectedAsset.source?.subfolder || 'mesh',
          type: selectedAsset.source?.type || 'output',
          viewUrl: savedUrl,
          fileId: saved.file_id,
        },
      });

      updateAssetProperties(selectedAsset.id, updatedAsset);
      if (isStillSameLoadedMesh()) {
        setCurrentAsset(updatedAsset);
        loadModelInViewer(savedUrl, updatedAsset.name, updatedAsset as any);
        toast.success('Mesh orientation saved', {
          description: 'The existing workspace mesh file and asset record were updated in place.',
        });
      } else {
        toast.success('Mesh orientation saved', {
          description: 'The original mesh was updated. Your newer viewer selection was left unchanged.',
        });
      }
    } catch (error) {
      toast.error('Could not save mesh orientation', {
        description: error instanceof Error ? error.message : 'Unexpected orientation error',
      });
    } finally {
      if (orientationRequestIdRef.current === orientationRequestId) {
        setOrientationState('idle');
      }
    }
  };

  const handleSnapCamera = (preset: 'Front' | 'Top' | 'Side' | 'Iso') => {
    setActivePreset(preset);
    const key: CameraPresetKey = preset === 'Iso' ? 'perspective' : (preset.toLowerCase() as CameraPresetKey);
    dispatchCameraPreset(key);
  };

  const handleLightingChange = (tone: LightTone) => {
    // Apply the shared three-point environment preset.
    dispatchViewportLighting(tone);
    useViewerStore.getState().setLightingMode(tone);
    setEnvironmentSettings((previous) => ({ ...previous, environmentPreset: tone }));
  };

  const handleShadingChange = (mode: ShadingMode) => {
    setShadingMode(mode);
  };

  return (
    <div
      id="viewport-tool-overlay"
      className="absolute inset-0 pointer-events-none z-10 overflow-hidden select-none"
    >
      {isRigMode && <RigPanel hasRenderableMesh={hasRenderableMesh} />}

      {/* Top-Right Borderless Telemetry HUD + Interactive XYZ Triad */}
      <div className="pointer-events-auto absolute top-4 right-4 flex items-center gap-3.5 z-20">
        {hasRenderableMesh && modelStats && (
          <div className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[11px] leading-tight drop-shadow-[0_1px_2px_var(--overlay-black-85)]">
            <span className="text-[hsl(var(--muted-foreground))] text-right">Topology</span>
            <span className="font-mono text-[hsl(var(--foreground))] tabular-nums">Triangle</span>
            <span className="text-[hsl(var(--muted-foreground))] text-right">Faces</span>
            <span className="font-mono text-[hsl(var(--foreground))] tabular-nums">
              {modelStats.triangles.toLocaleString()}
            </span>
            <span className="text-[hsl(var(--muted-foreground))] text-right">Vertices</span>
            <span className="font-mono text-[hsl(var(--foreground))] tabular-nums">
              {modelStats.vertices.toLocaleString()}
            </span>
          </div>
        )}
        <CameraTriad />
      </div>

      {loadedModelUrl && viewerLoadState === 'ready' && viewerSelectedAsset?.id === currentAsset?.id
        && currentAsset && workspaceId && currentAsset.category !== 'texture'
        && currentAsset.format !== 'IMAGE' && currentAsset.format !== 'FILE' && (
        <div className="pointer-events-auto absolute bottom-16 left-4 md:left-6 z-50">
          <SimpleTooltip label="Adjust Mesh Orientation" side="right">
            <button
              type="button"
              onClick={() => void handleAdjustMeshOrientation()}
              disabled={isOrienting || isExecuting}
              aria-label="Adjust and save mesh orientation"
              className="w-10 h-10 rounded-full bg-[hsl(var(--surface-2))] border border-border shadow-lg flex items-center justify-center text-[hsl(var(--foreground))] hover:text-primary hover:border-primary/50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <RotateCcw className={`w-4 h-4 ${isOrienting ? 'animate-spin' : ''}`} />
            </button>
          </SimpleTooltip>
        </div>
      )}

      {/* Right Viewport Dock: 3-icon grouped pill + detached Help (?) + detached Reset */}
      <div className="pointer-events-auto absolute top-[6.25rem] sm:top-24 right-3 sm:right-4 flex flex-col items-center gap-1.5 sm:gap-2 z-20">
        {/* 3-Icon Grouped Pill (Settings, Snapshot, Wireframe/Grid) */}
        <div className="liquid-glass-pill relative p-1 rounded-full flex flex-col items-center gap-0.5">
          {/* 1. Viewport Settings */}
          <SimpleTooltip label="Viewport Settings" side="left">
            <button
              ref={settingsTriggerRef}
              type="button"
              onClick={() => {
                setIsHelpOpen(false);
                setIsSettingsOpen((prev) => !prev);
              }}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-[transform,background-color,color,box-shadow] duration-200 active:scale-95 cursor-pointer ${
                isSettingsOpen
                  ? 'bg-primary text-primary-foreground font-semibold shadow-[0_0_12px_hsl(var(--primary)/0.35)]'
                  : 'text-[hsl(var(--foreground))] hover:text-white hover:bg-white/10'
              }`}
              aria-label="Viewport Settings"
              aria-expanded={isSettingsOpen}
            >
              <HugeiconsIcon icon={SettingsIcon} size={16} />
            </button>
          </SimpleTooltip>

          <div className="w-4 h-px bg-white/10" />

          {/* 2. Snapshot */}
          <SimpleTooltip label="Capture Snapshot (PNG)" side="left">
            <button
              type="button"
              onClick={dispatchViewportSnapshot}
              className="w-8 h-8 rounded-full flex items-center justify-center text-[hsl(var(--foreground))] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              aria-label="Capture Snapshot"
            >
              <HugeiconsIcon icon={CameraIcon} size={16} />
            </button>
          </SimpleTooltip>

          <div className="w-4 h-px bg-white/10" />

          {/* 3. External Wireframe Overlay */}
          <SimpleTooltip
            label={wireframeMode !== 'off' ? 'Wireframe: External (W)' : 'Wireframe: Off (W)'}
            side="left"
          >
            <button
              type="button"
              onClick={() => setWireframeMode(wireframeMode === 'off' ? 'overlay' : 'off')}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-[transform,background-color,color,box-shadow] duration-200 active:scale-95 cursor-pointer ${
                wireframeMode !== 'off'
                  ? 'bg-primary text-primary-foreground font-semibold shadow-[0_0_12px_hsl(var(--primary)/0.35)]'
                  : 'text-[hsl(var(--foreground))] hover:text-white hover:bg-white/10'
              }`}
              aria-label="Toggle External Wireframe"
              aria-pressed={showWireframe}
            >
              <HugeiconsIcon icon={LayersIcon} size={16} />
            </button>
          </SimpleTooltip>

          {/* Viewport Settings Popover */}
          {isSettingsOpen && (
            <div
              ref={settingsPopoverRef}
              role="dialog"
              aria-label="Viewport Settings"
              className="liquid-glass glass-popover-enter absolute right-full mr-2.5 top-0 w-[min(18rem,calc(100vw-2rem))] max-sm:right-0 max-sm:mr-0 max-sm:top-10 max-h-[calc(100dvh-12rem)] md:max-h-[min(22rem,calc(100dvh-20rem))] overflow-y-auto p-3 rounded-2xl z-30 space-y-2 text-xs text-[hsl(var(--foreground))]"
            >
              <div className="flex items-center justify-between pb-1.5 border-b border-border">
                <span className="text-xs font-semibold text-[hsl(var(--foreground))]">
                  Environment Settings
                </span>
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(false)}
                  className="w-6 h-6 rounded-md text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] flex items-center justify-center transition-colors cursor-pointer"
                  aria-label="Close settings"
                >
                  ✕
                </button>
              </div>

              {/* Camera Projection */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-[hsl(var(--muted-foreground))] block">
                  Projection
                </span>
                <div className="grid grid-cols-2 gap-1">
                  {([
                    { id: 'perspective', label: 'Perspective' },
                    { id: 'orthographic', label: 'Ortho' },
                  ] as const).map((proj) => (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => setCameraProjection(proj.id)}
                      className={`py-1 px-2 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                        cameraProjection === proj.id
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-3))]'
                      }`}
                    >
                      {proj.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Camera Angle Snap */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-[hsl(var(--muted-foreground))] block">
                  Camera Angle
                </span>
                <div className="grid grid-cols-4 gap-1">
                  {(['Front', 'Side', 'Top', 'Iso'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => handleSnapCamera(p)}
                      className={`py-1 px-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                        activePreset === p
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-3))]'
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              {/* Surrounding Preset */}
              <div className="space-y-1 relative">
                <label htmlFor="surrounding-preset" className="text-[11px] font-medium text-[hsl(var(--muted-foreground))] block">Surrounding</label>
                <button
                  id="surrounding-preset"
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={isSurroundingOpen}
                  aria-label="Surrounding preset"
                  onClick={() => setIsSurroundingOpen((prev) => !prev)}
                  className="w-full h-9 px-3 rounded-xl border border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] hover:bg-[hsl(var(--surface-1))] hover:border-[hsl(var(--primary))]/45 focus-visible:ring-2 focus-visible:ring-[hsl(var(--primary))]/50 text-[11px] text-[hsl(var(--foreground))] shadow-sm cursor-pointer outline-none transition-colors flex items-center justify-between"
                >
                  <span className="font-medium">
                    {SURROUNDING_PRESETS.find((p) => p.id === lightingTone)?.label ?? 'Studio Softbox'}
                  </span>
                  <HugeiconsIcon
                    icon={ChevronDownIcon}
                    size={14}
                    className={`text-[hsl(var(--muted-foreground))] transition-transform ${isSurroundingOpen ? 'rotate-180' : ''}`}
                  />
                </button>
                {isSurroundingOpen && (
                  <div
                    role="listbox"
                    aria-label="Surrounding presets"
                    className="absolute top-full mt-1 left-0 right-0 rounded-xl bg-[hsl(var(--surface-2))] border border-border shadow-2xl p-1 z-50 space-y-0.5"
                  >
                    {SURROUNDING_PRESETS.map((presetItem) => {
                      const active = lightingTone === presetItem.id;
                      return (
                        <button
                          key={presetItem.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            handleLightingChange(presetItem.id);
                            setIsSurroundingOpen(false);
                          }}
                          className={`w-full px-2.5 py-1.5 rounded-lg text-left text-[11px] flex items-center justify-between transition-colors cursor-pointer ${
                            active
                              ? 'bg-primary text-primary-foreground font-semibold'
                              : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] hover:text-white'
                          }`}
                        >
                          <span>{presetItem.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Environment Strength */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="environment-strength" className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">Strength</label>
                  <span className="text-[11px] font-mono text-[hsl(var(--foreground))] tabular-nums">
                    {environmentSettings.environmentStrength.toFixed(2)}x
                  </span>
                </div>
                <input
                  id="environment-strength"
                  type="range"
                  min="0"
                  max="2"
                  step="0.02"
                  value={environmentSettings.environmentStrength}
                  onChange={(e) => setEnvironmentSettings((previous) => ({
                    ...previous,
                    environmentStrength: Number(e.target.value),
                  }))}
                  aria-label="Environment strength"
                  className="w-full h-1.5 bg-white/15 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white"
                />
              </div>

              {/* Environment Rotation */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="environment-rotation" className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">Rotation</label>
                  <span className="text-[11px] font-mono text-[hsl(var(--foreground))] tabular-nums">{Math.round(environmentSettings.environmentRotation)}°</span>
                </div>
                <input
                  id="environment-rotation"
                  type="range"
                  min="0"
                  max="360"
                  step="1"
                  value={environmentSettings.environmentRotation}
                  onChange={(e) => setEnvironmentSettings((previous) => ({
                    ...previous,
                    environmentRotation: Number(e.target.value),
                  }))}
                  aria-label="Environment rotation"
                  className="w-full h-1.5 bg-white/15 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <label htmlFor="environment-auto-rotate" className="text-[11px] font-medium text-[hsl(var(--muted-foreground))]">Auto Rotate</label>
                <button
                  id="environment-auto-rotate"
                  type="button"
                  role="switch"
                  aria-checked={isTurntable}
                  onClick={() => {
                    const autoRotate = !isTurntable;
                    setIsTurntable(autoRotate);
                    setEnvironmentSettings((previous) => ({ ...previous, autoRotate }));
                  }}
                  className={`relative h-5 w-9 shrink-0 overflow-hidden rounded-full border transition-colors cursor-pointer ${isTurntable ? 'border-[hsl(var(--brand-yellow))] bg-[hsl(var(--brand-yellow))]/80' : 'border-border bg-[hsl(var(--surface-2))]'}`}
                >
                  <span className={`pointer-events-none absolute top-0.5 left-0.5 size-3.5 rounded-full transition-transform ${isTurntable ? 'translate-x-4 bg-black' : 'translate-x-0 bg-white'}`} />
                </button>
              </div>

              {shadingMode === 'hologram' && (
                <div className="space-y-2 border-t border-border pt-2">
                  <span className="text-[11px] font-semibold text-[hsl(var(--foreground))] block">Hologram</span>
                  {([
                    { id: 'hologram-speed', label: 'Scan speed', value: hologramSpeed, min: 0.2, max: 2.5, step: 0.1, set: setHologramSpeed, format: (v: number) => `${v.toFixed(1)}x` },
                    { id: 'hologram-strength', label: 'Glow strength', value: hologramStrength, min: 0.2, max: 1.5, step: 0.05, set: setHologramStrength, format: (v: number) => `${v.toFixed(2)}x` },
                    { id: 'hologram-opacity', label: 'Opacity', value: hologramOpacity, min: 0.2, max: 1, step: 0.05, set: setHologramOpacity, format: (v: number) => `${Math.round(v * 100)}%` },
                  ] as const).map((control) => (
                    <div key={control.id} className="space-y-1">
                      <div className="flex items-center justify-between">
                        <label htmlFor={control.id} className="text-[10px] text-[hsl(var(--muted-foreground))]">{control.label}</label>
                        <span className="font-mono text-[10px] text-[hsl(var(--foreground))] tabular-nums">{control.format(control.value)}</span>
                      </div>
                      <input
                        id={control.id}
                        type="range"
                        min={control.min}
                        max={control.max}
                        step={control.step}
                        value={control.value}
                        onChange={(event) => control.set(Number(event.target.value))}
                        aria-label={control.label}
                        className="w-full h-1.5 bg-white/15 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-sm [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-white"
                      />
                    </div>
                  ))}
                  <div className="flex items-center justify-between">
                    <label htmlFor="hologram-color" className="text-[10px] text-[hsl(var(--muted-foreground))]">Hologram color</label>
                    <input
                      id="hologram-color"
                      type="color"
                      value={hologramColor}
                      onChange={(event) => setHologramColor(event.target.value)}
                      aria-label="Hologram color"
                      className="size-7 rounded border border-border bg-transparent p-0.5 cursor-pointer"
                    />
                  </div>
                </div>
              )}

              {/* Ground Grid & Turntable Toggles */}
              <div className="pt-1 border-t border-border flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowGrid(showGrid === false ? true : false)}
                  aria-pressed={showGrid !== false}
                  className={`flex-1 py-1.5 px-2 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                    showGrid !== false
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-3))]'
                  }`}
                >
                  Grid: {showGrid !== false ? 'On' : 'Off'}
                </button>
                <button
                  type="button"
                  onClick={() => setIsTurntable(!isTurntable)}
                  aria-pressed={isTurntable}
                  className={`flex-1 py-1.5 px-2 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                    isTurntable
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-3))]'
                  }`}
                >
                  Turntable: {isTurntable ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Detached ? Help Button (Real interactive button opening shortcuts popover) */}
        <div className="relative">
          <SimpleTooltip label="Keyboard & Orbit Shortcuts" side="left">
            <button
              ref={helpTriggerRef}
              type="button"
              onClick={() => {
                setIsSettingsOpen(false);
                setIsHelpOpen((prev) => !prev);
              }}
              aria-label="Keyboard and orbit shortcuts"
              aria-expanded={isHelpOpen}
              className={`w-7 h-7 sm:w-9 sm:h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                isHelpOpen
                  ? 'bg-primary text-primary-foreground border border-border shadow-lg'
                  : 'liquid-glass-pill text-[hsl(var(--foreground))] hover:text-white'
              }`}
            >
              <HugeiconsIcon icon={HelpCircleIcon} size={15} />
            </button>
          </SimpleTooltip>

          {isHelpOpen && (
            <div
              ref={helpPopoverRef}
              role="dialog"
              aria-label="Viewport Shortcuts"
              className="liquid-glass glass-popover-enter absolute right-full mr-2.5 top-0 w-60 max-w-[calc(100vw-4.5rem)] p-3 rounded-2xl z-30 space-y-2 text-xs text-[hsl(var(--foreground))]"
            >
              <div className="flex items-center justify-between pb-1.5 border-b border-white/10">
                <span className="text-xs font-semibold text-[hsl(var(--foreground))]">
                  Viewport Shortcuts
                </span>
                <button
                  type="button"
                  onClick={() => setIsHelpOpen(false)}
                  className="w-6 h-6 rounded-full text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
                  aria-label="Close shortcuts"
                >
                  ✕
                </button>
              </div>
              <ul className="space-y-1.5">
                {SHORTCUTS.map((item) => (
                  <li key={item.keys} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[hsl(var(--muted-foreground))]">{item.action}</span>
                    <kbd className="px-1.5 py-0.5 rounded-full bg-white/10 border border-white/15 font-mono text-[10px] text-[hsl(var(--foreground))]">
                      {item.keys}
                    </kbd>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Detached Reset Camera Button */}
        <SimpleTooltip label="Reset Camera View" side="left">
          <button
            type="button"
            onClick={resetCamera}
            aria-label="Reset camera view"
            className="liquid-glass-pill w-7 h-7 sm:w-9 sm:h-9 rounded-full flex items-center justify-center text-[hsl(var(--foreground))] hover:text-white transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          </button>
        </SimpleTooltip>
      </div>

      {/* Bottom Stack: Floating Animation Player (only in Animation panel) + Flat Action Bar */}
      <div className="pointer-events-none absolute bottom-2 md:bottom-4 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 z-20 w-[calc(100%-1rem)] xl:w-max max-w-[calc(100%-1rem)]">
        {activeTool === 'animation' && <AnimationPlayerBar />}
        <div className="relative w-full xl:w-auto xl:max-w-none max-w-full">
        <LayoutGroup id={dockLayoutId}>
        <div
          id="viewport-material-dock"
          onPointerEnter={(e) => {
            if (e.pointerType !== 'touch') openDock();
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'touch') {
              setHoveredDockAction(null);
              closeDock();
            }
          }}
          onFocus={openDock}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              closeDock();
            }
          }}
          className="liquid-glass-pill pointer-events-auto flex max-w-full xl:max-w-none flex-wrap justify-center items-center gap-x-1 sm:gap-x-1.5 gap-y-1.5 xl:flex-nowrap xl:justify-start xl:overflow-x-auto scrollbar-none px-2 py-1.5 rounded-full select-none"
        >
        <SimpleTooltip label="Reset Camera View" side="top">
          <motion.button
            type="button"
            onClick={resetCamera}
            onPointerEnter={() => setHoveredDockAction('reset')}
            whileTap={reducedMotion ? undefined : { scale: 0.96 }}
            transition={DOCK_ITEM_SPRING}
            aria-label="Reset View"
            className="relative isolate h-6 sm:h-7 shrink-0 whitespace-nowrap px-1.5 sm:px-2 rounded-full flex items-center text-[11px] font-medium text-[hsl(var(--foreground))] hover:text-white transition-colors cursor-pointer"
          >
            {hoveredDockAction === 'reset' && (
              <motion.span
                layoutId="viewport-dock-highlight"
                className="absolute inset-0 -z-10 rounded-full bg-[hsl(var(--surface-3))]"
                transition={DOCK_ITEM_SPRING}
              />
            )}
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <DockActionLabel expanded={isDockExpanded || isOutputsOpen} className="hidden sm:inline-grid">
              Reset
            </DockActionLabel>
          </motion.button>
        </SimpleTooltip>

        <div className="h-3.5 sm:h-4 w-px shrink-0 bg-[hsl(var(--surface-2))] mx-0.5" />

        {/* Shading Modes */}
        <div className="flex items-center gap-2 sm:gap-1.5 px-1 shrink-0">
        <SimpleTooltip label="PBR Textured" side="top">
          <button
            type="button"
            onClick={() => handleShadingChange('textured')}
            aria-label="PBR Textured Shader"
            aria-pressed={shadingMode === 'textured'}
            className={`w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded-full transition-[transform,opacity,box-shadow] duration-200 cursor-pointer ${
              shadingMode === 'textured'
                ? 'ring-2 ring-primary ring-offset-1 sm:ring-offset-2 ring-offset-[hsl(var(--surface-1))] sm:scale-105 md:shadow-[0_0_10px_hsl(var(--primary)/0.35)]'
                : 'opacity-80 hover:opacity-100 hover:scale-110'
            }`}
          >
            <div className="w-full h-full rounded-full bg-gradient-to-tr from-[var(--color-blue-500)] via-[var(--swatch-purple)] to-[var(--status-warning)]" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Clay Matte" side="top">
          <button
            type="button"
            onClick={() => handleShadingChange('clay')}
            aria-label="Clay Matte Shader"
            aria-pressed={shadingMode === 'clay'}
            className={`w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded-full transition-[transform,opacity,box-shadow] duration-200 cursor-pointer ${
              shadingMode === 'clay'
                ? 'ring-2 ring-primary ring-offset-1 sm:ring-offset-2 ring-offset-[hsl(var(--surface-1))] sm:scale-105 md:shadow-[0_0_10px_hsl(var(--primary)/0.35)]'
                : 'opacity-80 hover:opacity-100 hover:scale-110'
            }`}
          >
            <div className="w-full h-full rounded-full bg-gradient-to-tr from-[var(--swatch-slate-dark)] via-[var(--swatch-slate)] to-[var(--swatch-slate-light)]" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Surface Normals" side="top">
          <button
            type="button"
            onClick={() => handleShadingChange('normals')}
            aria-label="Surface Normals Shader"
            aria-pressed={shadingMode === 'normals' || shadingMode === 'matcap-normal'}
            className={`w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded-full transition-[transform,opacity,box-shadow] duration-200 cursor-pointer ${
              shadingMode === 'normals' || shadingMode === 'matcap-normal'
                ? 'ring-2 ring-primary ring-offset-1 sm:ring-offset-2 ring-offset-[hsl(var(--surface-1))] sm:scale-105 md:shadow-[0_0_10px_hsl(var(--primary)/0.35)]'
                : 'opacity-80 hover:opacity-100 hover:scale-110'
            }`}
          >
            <div className="w-full h-full rounded-full bg-gradient-to-tr from-[var(--swatch-indigo)] via-[var(--swatch-cyan)] to-[var(--metric-critical)]" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Wireframe" side="top">
          <button
            type="button"
            onClick={() => handleShadingChange('wireframe')}
            aria-label="Wireframe Topology Shader"
            aria-pressed={shadingMode === 'wireframe'}
            className={`w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded-full transition-[transform,opacity,box-shadow] duration-200 cursor-pointer ${
              shadingMode === 'wireframe'
                ? 'ring-2 ring-primary ring-offset-1 sm:ring-offset-2 ring-offset-[hsl(var(--surface-1))] sm:scale-105 md:shadow-[0_0_10px_hsl(var(--primary)/0.35)]'
                : 'opacity-80 hover:opacity-100 hover:scale-110'
            }`}
          >
            <div className="w-full h-full rounded-full bg-[hsl(var(--background))] border border-[var(--status-success)] flex items-center justify-center">
              <span className="text-[10px] text-[var(--status-success)] font-mono leading-none">#</span>
            </div>
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Gold MatCap" side="top">
          <button
            type="button"
            onClick={() => handleShadingChange('matcap-gold')}
            aria-label="Gold MatCap Metallic"
            aria-pressed={shadingMode === 'matcap-gold'}
            className={`w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded-full transition-[transform,opacity,box-shadow] duration-200 cursor-pointer ${
              shadingMode === 'matcap-gold'
                ? 'ring-2 ring-primary ring-offset-1 sm:ring-offset-2 ring-offset-[hsl(var(--surface-1))] sm:scale-105 md:shadow-[0_0_10px_hsl(var(--primary)/0.35)]'
                : 'opacity-80 hover:opacity-100 hover:scale-110'
            }`}
          >
            <div className="w-full h-full rounded-full bg-gradient-to-tr from-[var(--swatch-gold-dark)] via-[var(--status-warning)] to-[var(--swatch-gold-light)]" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="UV Checker" side="top">
          <button
            type="button"
            onClick={() => handleShadingChange('uv-checker')}
            aria-label="UV Checker Shader"
            aria-pressed={shadingMode === 'uv-checker'}
            className={`w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded-full transition-[transform,opacity,box-shadow] duration-200 cursor-pointer overflow-hidden ${
              shadingMode === 'uv-checker'
                ? 'ring-2 ring-primary ring-offset-1 sm:ring-offset-2 ring-offset-[hsl(var(--surface-1))] sm:scale-105 md:shadow-[0_0_10px_hsl(var(--primary)/0.35)]'
                : 'opacity-80 hover:opacity-100 hover:scale-110'
            }`}
          >
            <div
              className="w-full h-full rounded-full border border-border"
              style={{
                backgroundImage: `conic-gradient(
                  var(--checker-dark) 0.25turn, var(--checker-light) 0.25turn 0.5turn,
                  var(--checker-dark) 0.5turn 0.75turn, var(--checker-light) 0.75turn
                )`,
                backgroundSize: '8px 8px',
              }}
            />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Hologram" side="top">
          <button
            type="button"
            onClick={() => handleShadingChange('hologram')}
            aria-label="Hologram Shader"
            aria-pressed={shadingMode === 'hologram'}
            className={`w-5 h-5 sm:w-6 sm:h-6 shrink-0 rounded-full transition-[transform,opacity,box-shadow] duration-200 cursor-pointer ${
              shadingMode === 'hologram'
                ? 'ring-2 ring-primary ring-offset-1 sm:ring-offset-2 ring-offset-[hsl(var(--surface-1))] sm:scale-105 md:shadow-[0_0_12px_var(--three-hologram-base)]'
                : 'opacity-80 hover:opacity-100 hover:scale-110'
            }`}
          >
            <div className="w-full h-full rounded-full bg-gradient-to-tr from-[var(--swatch-cyan-dark)] via-[var(--swatch-cyan)] to-[var(--swatch-cyan-light)] border border-cyan-300/60 shadow-[inset_0_0_6px_var(--three-hologram-scan)]" />
          </button>
        </SimpleTooltip>
        </div>

        <div className="h-4 w-px shrink-0 bg-[hsl(var(--surface-2))] mx-0.5" />

        <SimpleTooltip label="Explode Parts" side="top">
          <motion.button
            type="button"
            onClick={() => setIsExploded(!isExploded)}
            onPointerEnter={() => setHoveredDockAction('explode')}
            whileTap={reducedMotion || !hasRenderableMesh ? undefined : { scale: 0.96 }}
            transition={DOCK_ITEM_SPRING}
            disabled={!hasRenderableMesh}
            aria-label="Explode mesh parts"
            aria-pressed={isExploded}
            className={`relative isolate h-7 shrink-0 whitespace-nowrap px-2 rounded-full flex items-center text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              isExploded
                ? 'bg-primary text-primary-foreground font-semibold'
                : 'text-[hsl(var(--foreground))] hover:text-white'
            }`}
          >
            {!isExploded && hoveredDockAction === 'explode' && (
              <motion.span
                layoutId="viewport-dock-highlight"
                className="absolute inset-0 -z-10 rounded-full bg-[hsl(var(--surface-3))]"
                transition={DOCK_ITEM_SPRING}
              />
            )}
            <HugeiconsIcon icon={LayersIcon} size={13} className="shrink-0" />
            <DockActionLabel expanded={isDockExpanded || isOutputsOpen} className="hidden md:inline-grid">
              Explode
            </DockActionLabel>
          </motion.button>
        </SimpleTooltip>

        <SimpleTooltip label="Rig Mode" side="top">
          <motion.button
            type="button"
            onClick={toggleRigMode}
            onPointerEnter={() => setHoveredDockAction('rig')}
            whileTap={reducedMotion || !hasRenderableMesh ? undefined : { scale: 0.96 }}
            transition={DOCK_ITEM_SPRING}
            disabled={!hasRenderableMesh}
            aria-label="Toggle Rig Mode"
            aria-pressed={isRigMode}
            className={`relative isolate h-7 shrink-0 whitespace-nowrap px-2 rounded-full flex items-center text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              isRigMode
                ? 'bg-primary text-primary-foreground font-semibold'
                : 'text-[hsl(var(--foreground))] hover:text-white'
            }`}
          >
            {!isRigMode && hoveredDockAction === 'rig' && (
              <motion.span
                layoutId="viewport-dock-highlight"
                className="absolute inset-0 -z-10 rounded-full bg-[hsl(var(--surface-3))]"
                transition={DOCK_ITEM_SPRING}
              />
            )}
            <StudioBone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <DockActionLabel expanded={isDockExpanded || isOutputsOpen} className="hidden md:inline-grid">
              Rig
            </DockActionLabel>
          </motion.button>
        </SimpleTooltip>

        <div className="h-4 w-px shrink-0 bg-[hsl(var(--surface-2))] mx-0.5" />

        {/* Source-aware operation outputs; category data is fetched only when expanded. */}
        <div className="relative flex shrink-0 items-center">
          <SimpleTooltip
            label={
              hasOperationOutputs
                ? `Tool Results (${totalOperationOutputs})`
                : 'No tool results yet — run Retopology, Rigging, Segmentation, or Texture'
            }
            side="top"
          >
            <motion.button
              ref={outputsTriggerRef}
              type="button"
              onClick={() => {
                setIsOutputsOpen((open) => !open);
              }}
              onPointerEnter={() => setHoveredDockAction('results')}
              whileTap={reducedMotion || !workspaceId || !outputSourceAssetId ? undefined : { scale: 0.96 }}
              transition={DOCK_ITEM_SPRING}
              aria-label="Tool results"
              disabled={!workspaceId || !outputSourceAssetId}
              aria-haspopup="dialog"
              aria-expanded={isOutputsOpen}
              aria-controls="viewport-operation-outputs"
              className={`relative isolate h-7 shrink-0 whitespace-nowrap px-2 rounded-full flex items-center text-[11px] font-medium transition-colors cursor-pointer ${
                isOutputsOpen
                  ? 'bg-primary text-primary-foreground shadow-[0_0_10px_hsl(var(--primary)/0.28)]'
                  : 'text-[hsl(var(--foreground))] hover:text-white'
              } disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
            >
              {!isOutputsOpen && hoveredDockAction === 'results' && (
                <motion.span
                  layoutId="viewport-dock-highlight"
                  className="absolute inset-0 -z-10 rounded-full bg-[hsl(var(--surface-3))]"
                  transition={DOCK_ITEM_SPRING}
                />
              )}
              <HugeiconsIcon icon={FolderOpenIcon} size={14} className="shrink-0" />
              <DockActionLabel expanded={isDockExpanded || isOutputsOpen} className="hidden md:inline-grid">
                Tool Results
              </DockActionLabel>
              {hasOperationOutputs && (
                <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] tabular-nums leading-none ${
                  isOutputsOpen ? 'bg-[hsl(var(--surface-2))] text-primary-foreground' : 'bg-[hsl(var(--surface-3))] text-[hsl(var(--muted-foreground))]'
                }`}>
                  {totalOperationOutputs}
                </span>
              )}
              <HugeiconsIcon
                icon={ChevronDownIcon}
                size={12}
                className={`ml-1 shrink-0 transition-transform duration-200 motion-reduce:transition-none ${isOutputsOpen ? 'rotate-180' : ''}`}
              />
            </motion.button>
          </SimpleTooltip>
        </div>

        <div className="h-4 w-px shrink-0 bg-[hsl(var(--surface-2))] mx-0.5" />

        {/* Export Button */}
        <SimpleTooltip label="Export Model" side="top">
          <motion.button
            type="button"
            onClick={() => setIsExportModalOpen(true)}
            onPointerEnter={() => setHoveredDockAction('export')}
            whileTap={reducedMotion || !hasRenderableMesh ? undefined : { scale: 0.96 }}
            transition={DOCK_ITEM_SPRING}
            disabled={!hasRenderableMesh}
            aria-label="Export model"
            className="h-7 shrink-0 whitespace-nowrap px-2.5 rounded-full flex items-center text-[11px] font-semibold bg-[hsl(var(--brand-yellow))] text-black hover:bg-[hsl(var(--brand-yellow))]/90 hover:shadow-[0_0_12px_hsl(var(--brand-yellow)/0.45)] disabled:opacity-60 disabled:cursor-not-allowed disabled:shadow-none transition-[background-color,box-shadow,opacity] duration-300 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <DockActionLabel expanded={isDockExpanded || isOutputsOpen} className="hidden md:inline-grid">
              Export
            </DockActionLabel>
          </motion.button>
        </SimpleTooltip>
        </div>
        </LayoutGroup>

          <div
            ref={outputsPopoverRef}
            onPointerDown={(e) => e.stopPropagation()}
            id="viewport-operation-outputs"
            role="dialog"
            aria-label="Tool results"
            aria-hidden={!isOutputsOpen}
            className={`absolute bottom-full right-0 z-50 mb-3 flex w-[min(360px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] shadow-2xl  transition-[opacity,transform,visibility] duration-200 ease-out motion-reduce:transition-none ${
              isOutputsOpen
                ? 'visible pointer-events-auto translate-y-0 scale-100 opacity-100'
                : 'invisible pointer-events-none translate-y-1 scale-[0.98] opacity-0'
            }`}
          >
            {(!workspaceId || !currentAsset || !outputSourceAssetId || currentAsset.category === 'texture' || currentAsset.format === 'IMAGE' || currentAsset.format === 'FILE') ? (
              <div className="px-4 py-7 text-center text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                Select a source mesh from the Assets panel to view its Retopology, Rigging, Segment, and Texture operations.
              </div>
            ) : (
              <div className="flex min-h-[220px] max-h-[348px]" aria-live="polite">
                {/* Fixed Left Category Rail */}
                <div className="w-[108px] shrink-0 border-r border-border bg-[hsl(var(--surface-0))]/60 p-1.5 flex flex-col gap-1 min-h-0">
                  <div className="flex flex-col gap-0.5 flex-1 min-h-0 overflow-y-auto scrollbar-none">
                    {OUTPUT_CATEGORIES.map((category, categoryIndex) => {
                      const categoryQuery = outputCategoryQueries[categoryIndex];
                      const matchingData =
                        categoryQuery.data &&
                        categoryQuery.data.workspace_id === workspaceId &&
                        categoryQuery.data.source_asset_id === outputSourceAssetId
                          ? categoryQuery.data
                          : undefined;
                      const count = matchingData?.operations.reduce((total, operation) => total + operation.outputs.length, 0);
                      const isActiveCat = activeOutputCat === category.id;
                      return (
                        <button
                          key={category.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveOutputCat(category.id);
                            if (!expandedOutputCategories.has(category.id)) toggleOutputCategory(category.id);
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          className={`relative w-full min-h-[31px] shrink-0 px-2 py-1 rounded-lg text-left text-[11px] flex items-center justify-between gap-1 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                            isActiveCat
                              ? 'bg-[hsl(var(--surface-2))] text-primary font-semibold'
                              : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))]'
                          }`}
                        >
                          {isActiveCat && (
                            <span aria-hidden="true" className="absolute left-0.5 top-1.5 bottom-1.5 w-[2px] rounded-full bg-primary" />
                          )}
                          <span className="min-w-0 truncate">{category.label}</span>
                          {typeof count === 'number' && (
                            <span className="shrink-0 text-[10px] tabular-nums opacity-75">({count})</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsOutputsOpen(false);
                      outputsTriggerRef.current?.focus();
                    }}
                    aria-label="Close operation outputs"
                    className="w-full min-h-[32px] px-2 py-1 rounded-lg text-[10px] font-medium text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-1))] transition-colors cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    Close ▴
                  </button>
                </div>

                {/* Independently Scrollable Right 2-Col Grid */}
                {(() => {
                  const catIdx = Math.max(0, OUTPUT_CATEGORIES.findIndex((c) => c.id === activeOutputCat));
                  const category = OUTPUT_CATEGORIES[catIdx];
                  const categoryQuery = outputCategoryQueries[catIdx];
                  const matchingData =
                    categoryQuery.data &&
                    categoryQuery.data.workspace_id === workspaceId &&
                    categoryQuery.data.source_asset_id === outputSourceAssetId
                      ? categoryQuery.data
                      : undefined;
                  const isCategoryLoading = categoryQuery.isLoading || (categoryQuery.isFetching && !matchingData);
                  const allOutputs = (matchingData?.operations || []).flatMap((op) =>
                    op.outputs.map((out) => ({ op, out })),
                  );

                  return (
                    <div className="flex-1 min-w-0 overflow-y-auto p-2">
                      {isCategoryLoading ? (
                        <div className="grid grid-cols-2 gap-2" role="status" aria-label={`Loading ${category.label} outputs`}>
                          {[0, 1].map((item) => (
                            <Skeleton key={item} className="aspect-[3/4] w-full rounded-lg bg-[hsl(var(--surface-1))] motion-reduce:animate-none" />
                          ))}
                        </div>
                      ) : categoryQuery.isError && !categoryQuery.isFetching ? (
                        <div role="alert" className="rounded-lg border border-[var(--status-danger)]/20 bg-[var(--status-danger)]/[0.05] p-3 text-center space-y-2">
                          <p className="text-[10px] text-[var(--status-danger)]">{categoryQuery.error instanceof Error ? categoryQuery.error.message : 'Unable to load outputs.'}</p>
                          <button
                            type="button"
                            onClick={() => { void categoryQuery.refetch(); }}
                            className="rounded-md border border-border px-2.5 py-1 text-[10px] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))] cursor-pointer"
                          >
                            Retry
                          </button>
                        </div>
                      ) : allOutputs.length === 0 ? (
                        <p className="px-2 py-8 text-center text-[10px] text-[hsl(var(--muted-foreground))]">
                          No {category.label.toLowerCase()} outputs yet.
                        </p>
                      ) : (
                        <div className="grid grid-cols-2 gap-2 content-start">
                          {allOutputs.map(({ op, out }, idx) => {
                            const viewerState = useViewerStore.getState();
                            const isBakeOutput =
                              out.asset_type === 'baked_glb' ||
                              String(op.operation_type || '').toLowerCase() === 'bake';
                            const isCollisionOutput =
                              out.asset_type === 'collision_glb' ||
                              String(op.operation_type || '').toLowerCase() === 'collision';
                            const isOutputActive = isBakeOutput
                              ? Boolean(viewerState.bakedPreviewVisible && viewerState.bakedPreviewUrl === (out.download_url || ''))
                              : isCollisionOutput
                                ? Boolean(viewerState.collisionOverlayVisible && viewerState.collisionOverlayUrl === (out.download_url || ''))
                                : Boolean(
                                    currentAsset &&
                                    assetSelectionState !== 'error' &&
                                    (currentAsset.asset_id === out.asset_id || currentAsset.id === out.asset_id),
                                  );
                            const isOutputLoading =
                              isOutputActive &&
                              (assetSelectionState === 'selecting' ||
                                assetSelectionState === 'verifying' ||
                                assetSelectionState === 'loading');
                            const versionTag = `v${String(idx + 1).padStart(2, '0')}`;
                            return (
                              <div
                                key={out.asset_id}
                                className={`group relative aspect-[3/4] rounded-lg overflow-hidden border transition-[color,background-color,border-color,opacity,transform,box-shadow] bg-[hsl(var(--surface-0))] ${
                                  isOutputActive
                                    ? 'ring-2 ring-primary border-primary'
                                    : 'border-border hover:border-border'
                                }`}
                              >
                                <button
                                  type="button"
                                  disabled={!out.can_load_in_viewer || isOutputLoading}
                                  aria-label={`Load ${out.filename}`}
                                  onClick={() => {
                                    if (!out.can_load_in_viewer || isOutputActive || isOutputLoading) return;
                                    try {
                                      if (
                                        out.asset_type === 'collision_glb' ||
                                        String(op.operation_type || '').toLowerCase() === 'collision'
                                      ) {
                                        const viewer = useViewerStore.getState();
                                        const targetSrcId =
                                          outputSourceAssetId ||
                                          currentAsset?.source_asset_id ||
                                          currentAsset?.sourceAssetId ||
                                          currentAsset?.asset_id ||
                                          currentAsset?.id ||
                                          null;
                                        const nextUrl = out.download_url || '';
                                        const sameActive =
                                          viewer.collisionOverlayVisible &&
                                          viewer.collisionOverlayUrl === nextUrl &&
                                          viewer.collisionOverlaySourceAssetId === targetSrcId;
                                        if (sameActive) {
                                          viewer.setCollisionOverlayVisible(false);
                                        } else {
                                          viewer.setCollisionOverlay(nextUrl, targetSrcId, true);
                                        }
                                        return;
                                      }
                                      if (
                                        out.asset_type === 'baked_glb' ||
                                        String(op.operation_type || '').toLowerCase() === 'bake'
                                      ) {
                                        const viewer = useViewerStore.getState();
                                        const nextUrl = out.download_url || '';
                                        const sameActive =
                                          viewer.bakedPreviewVisible &&
                                          viewer.bakedPreviewUrl === nextUrl;
                                        if (sameActive) {
                                          viewer.setBakedPreviewVisible(false);
                                        } else {
                                          viewer.setBakedPreview(nextUrl, outputSourceAssetId || null, true);
                                        }
                                        return;
                                      }
                                      const viewerAsset = normalizeModelAsset({
                                        id: out.asset_id,
                                        asset_id: out.asset_id,
                                        fileId: out.asset_id,
                                        sourceAssetId: outputSourceAssetId || undefined,
                                        workspace_id: workspaceId || undefined,
                                        operation_id: op.operation_id,
                                        operation_type: op.operation_type,
                                        asset_type: out.asset_type || undefined,
                                        is_base_mesh: false,
                                        name: out.filename,
                                        category: 'mesh',
                                        thumbnail: out.thumbnail_url || '',
                                        format: (out.format || 'GLB').toUpperCase() as ModelAsset['format'],
                                        source: {
                                          filename: out.filename,
                                          subfolder: '',
                                          type: 'workspace',
                                          viewUrl: out.download_url || '',
                                          fileId: out.asset_id,
                                        },
                                        tags: ['Operation Output'],
                                      });
                                      setCurrentAsset(viewerAsset);
                                    } catch (err) {
                                      console.error('[ViewportToolOverlay] Failed to load output:', err);
                                      toast.error('Failed to load output: ' + (err instanceof Error ? err.message : String(err)));
                                    }
                                  }}
                                  className="w-full h-full relative text-left cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                >
                                  <div className="absolute inset-0 flex items-center justify-center text-[hsl(var(--muted-foreground))]">
                                    <HugeiconsIcon icon={LayersIcon} size={18} />
                                  </div>
                                  {out.thumbnail_url && (
                                    <img
                                      src={out.thumbnail_url}
                                      alt={`Preview of ${out.filename}`}
                                      loading="lazy"
                                      decoding="async"
                                      className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-200"
                                      onError={(event) => { event.currentTarget.style.display = 'none'; }}
                                    />
                                  )}
                                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/80 via-black/40 to-transparent" />
                                  <span className="pointer-events-none absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-[9px] font-mono font-semibold text-primary">
                                    {out.format.toUpperCase()}
                                  </span>
                                  <span className="pointer-events-none absolute bottom-1.5 right-1.5 text-[9px] font-mono text-[hsl(var(--muted-foreground))]">
                                    {isOutputLoading ? '…' : versionTag}
                                  </span>
                                </button>
                                <SimpleTooltip label={`Download ${out.filename}`} side="top">
                                  <button
                                    type="button"
                                    aria-label={`Download ${out.filename}`}
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      if (!out.download_url) return;
                                      try {
                                        const blob = await getApiClient().get<Blob>(out.download_url, { responseType: 'blob', timeout: 120_000 });
                                        if (!blob || !blob.size) throw new Error('Empty file received.');
                                        const url = URL.createObjectURL(blob);
                                        const a = document.createElement('a');
                                        a.href = url;
                                        a.download = out.filename || `output.${out.format.toLowerCase()}`;
                                        document.body.appendChild(a);
                                        a.click();
                                        document.body.removeChild(a);
                                        URL.revokeObjectURL(url);
                                      } catch (err) {
                                        toast.error('Download failed', {
                                          description: err instanceof Error ? err.message : 'Unable to download output.',
                                        });
                                      }
                                    }}
                                    className="absolute bottom-1.5 left-1.5 w-6 h-6 rounded-md bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] hover:bg-primary hover:text-black flex items-center justify-center opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-[color,background-color,border-color,opacity,transform,box-shadow] cursor-pointer focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                  >
                                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                </SimpleTooltip>
                                <button
                                  type="button"
                                  aria-label={`Delete ${out.filename}`}
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    if (!workspaceId) return;
                                    try {
                                      const res = await fetch(`/api/v1/system/workspace/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(out.asset_id)}`, { method: 'DELETE' });
                                      if (!res.ok) {
                                        const err = await res.json().catch(() => ({}));
                                        toast.error(err?.detail || 'Failed to delete asset');
                                        return;
                                      }
                                      void categoryQuery.refetch();
                                      queryClient.invalidateQueries({ queryKey: ['uploaded-assets'] });
                                      queryClient.invalidateQueries({ queryKey: ['history-assets'] });
                                    } catch {
                                      // ignore
                                    }
                                  }}
                                  className="absolute top-1.5 right-1.5 w-5 h-5 rounded-md bg-[hsl(var(--surface-3))] text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-destructive flex items-center justify-center text-xs leading-none opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                >
                                  ×
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
