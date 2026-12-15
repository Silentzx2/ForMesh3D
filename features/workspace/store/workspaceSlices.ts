import React, { createContext, useContext, useMemo } from 'react';
import {
  ToolType,
  MainNavRoute,
  ShadingMode,
  ModelAsset,
  MaterialConfig,
  SystemStats,
  GenerationSettings,
  RemeshSettings,
  TextureSettings,
  SculptSettings,
  PaintBrushSettings,
  ActiveTask,
  EnvironmentSettings,
  WorkspaceExecutionState,
  WorkspacePersistenceState,
} from '../types';

export const DERIVED_OPERATION_TYPES = new Set([
  'remesh',
  'retopology',
  'mesh_retopology',
  'texture',
  'texture_painting',
  'mesh_painting',
  'image_mesh_painting',
  'text_mesh_painting',
  'pbr',
  'uv',
  'uv_unwrapping',
  'mesh_uv_unwrapping',
  'segment',
  'segmentation',
  'mesh_segmentation',
  'rig',
  'rigging',
  'auto_rig',
  'animation',
  'animate',
  'motion_generation',
  'orientation',
  'edit',
  'refine',
  'lod',
  'mesh_lod',
  'collision',
  'mesh_collision',
  'bake',
  'mesh_bake',
  'tool',
]);

export const DERIVED_JOB_PREFIXES = [
  'auto_rig_',
  'rig_',
  'retopo_',
  'mesh_retopology_',
  'refine_',
  'mesh_refinement_',
  'lod_',
  'mesh_lod_',
  'collision_',
  'mesh_collision_',
  'bake_',
  'mesh_bake_',
  'uv_',
  'unwrap_',
  'segment_',
  'mesh_segmentation_',
  'texture_',
  'paint_',
  'mesh_painting_',
  'motion_generation_',
];

const DERIVED_PATH_RE = /(?:^|[\\/])(?:texture|retopology|refine|segmentation|uv|rigging|animation|lod|collision|bake)(?:[\\/]|$)/i;

export function isDerivedAssetPath(path?: unknown): boolean {
  return typeof path === 'string' && DERIVED_PATH_RE.test(path);
}

/**
 * Return true for post-operation tool outputs (texture, retopology, UV,
 * segmentation, rigging, animation) so only base generated/uploaded meshes
 * populate the workspace Assets list.
 */
export function isDerivedWorkspaceAsset(asset?: Partial<ModelAsset> | null): boolean {
  if (!asset) return false;
  if (asset.isLocalDuplicate) return false;
  if (asset.asset_type === 'animated_mesh' || String(asset.format || '').toLowerCase() === 'npz') {
    return true;
  }
  if (asset.is_base_mesh === false) return true;

  const opType = String(asset.operation_type || '').toLowerCase();
  if (opType && DERIVED_OPERATION_TYPES.has(opType)) {
    return true;
  }

  const cat = String(asset.category || '').toLowerCase();
  if (DERIVED_OPERATION_TYPES.has(cat)) return true;

  const relOrSub = (asset as Record<string, unknown>).relative_path ?? asset.source?.subfolder;
  if (isDerivedAssetPath(relOrSub)) return true;

  const rawId = String(asset.id || '').replace(/^(?:hist_|local_|job-)/, '').toLowerCase();
  return DERIVED_JOB_PREFIXES.some((prefix) => rawId.startsWith(prefix));
}

export type WorkspaceExecutionStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled';

export interface WorkspaceViewportContextValue {
  shadingMode: ShadingMode;
  setShadingMode: (mode: ShadingMode) => void;
  showWireframe: boolean;
  setShowWireframe: (show: boolean) => void;
  wireframeMode: 'off' | 'overlay' | 'xray';
  setWireframeMode: (mode: 'off' | 'overlay' | 'xray') => void;
  showGrid: boolean;
  setShowGrid: (show: boolean) => void;
  showBones: boolean;
  setShowBones: (show: boolean) => void;
  isTurntable: boolean;
  setIsTurntable: (turntable: boolean) => void;
  activeTransformTool: 'select' | 'rotate' | 'pan' | 'frame';
  setActiveTransformTool: (tool: 'select' | 'rotate' | 'pan' | 'frame') => void;
  viewportResetTrigger: number;
  resetCamera: () => void;
  fitToScreen: () => void;
}

export interface WorkspaceToolContextValue {
  activeTool: ToolType;
  setActiveTool: (tool: ToolType) => void;
  mainNav: MainNavRoute;
  setMainNav: (nav: MainNavRoute) => void;
  activeRightTab: 'assets' | 'property' | 'properties';
  setActiveRightTab: (tab: 'assets' | 'property' | 'properties') => void;
  rightPanelMode: 'assets' | 'property' | 'properties';
  setRightPanelMode: (mode: 'assets' | 'property' | 'properties') => void;
  isLeftPanelOpen: boolean;
  setIsLeftPanelOpen: (open: boolean) => void;
  leftPanelWidth: number;
  setLeftPanelWidth: (width: number) => void;
  rightPanelWidth: number;
  setRightPanelWidth: (width: number) => void;
  toolPanelOpen: boolean;
  setToolPanelOpen: (open: boolean) => void;
  isRightPanelOpen: boolean;
  setIsRightPanelOpen: (open: boolean) => void;
  rightPanelOpen: boolean;
  setRightPanelOpen: (open: boolean) => void;
  isSettingsOpen: boolean;
  setIsSettingsOpen: (open: boolean) => void;
  isExportModalOpen: boolean;
  setIsExportModalOpen: (open: boolean) => void;
  navigateToTool: (tool: ToolType) => void;
  navigateToMain: (nav: MainNavRoute) => void;
  navigateToMainNav: (nav: MainNavRoute) => void;
  openRefineWithActiveMesh: () => void;
}

export interface WorkspaceAssetsContextValue {
  assets: ModelAsset[];
  isAssetsLoading: boolean;
  selectedAssetId: string | null;
  currentAsset: ModelAsset | null;
  refreshAssets: () => Promise<void>;
  selectAsset: (id: string) => void;
  updateAssetProperties: (id: string, updates: Partial<ModelAsset>) => void;
  updateMaterialConfig: (updates: Partial<MaterialConfig>) => void;
  deleteAsset: (id: string) => void;
  forgetAsset: (id: string) => void;
  addAsset: (asset: ModelAsset) => void;
  setCurrentAsset: (asset: ModelAsset | null) => void;
  assetFilter: string;
  setAssetFilter: (filter: string) => void;
  duplicateAsset: (id: string) => void;
  workspaceId: string | null;
  setWorkspaceId: (id: string | null) => void;
  activeMeshAssetId: string | null;
  setActiveMeshAssetId: (id: string | null) => void;
}

export interface WorkspaceSystemContextValue {
  systemStats: SystemStats;
  refreshSystemStats: () => Promise<void>;
}

export interface WorkspaceExecutionContextValue {
  activeTask: ActiveTask | null;
  jobsById: Record<string, ActiveTask>;
  dismissActiveTask: () => void;
  hoveredPartId: string | null;
  setHoveredPartId: (id: string | null) => void;
  isExecuting: boolean;
  runningTools: ToolType[];
  executionStatus?: WorkspaceExecutionStatus;
  executionState: WorkspaceExecutionState;
  setExecutionState: (state: WorkspaceExecutionState) => void;
  persistenceState: WorkspacePersistenceState;
  setPersistenceState: (state: WorkspacePersistenceState) => void;
  executionProgress: number;
  executionStep: string;
  cancelExecution: () => Promise<void>;
  dismissJob: (jobId: string) => void;
  selectJobToView: (jobId: string) => void;
  queueGenerationJob: (customSettings?: Partial<GenerationSettings>) => Promise<string | null>;
}

export interface WorkspaceGenerationSettingsContextValue {
  generationSettings: GenerationSettings;
  setGenerationSettings: React.Dispatch<React.SetStateAction<GenerationSettings>>;
  postprocessingEnabled: boolean;
  setPostprocessingEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  remeshSettings: RemeshSettings;
  setRemeshSettings: React.Dispatch<React.SetStateAction<RemeshSettings>>;
  textureSettings: TextureSettings;
  setTextureSettings: React.Dispatch<React.SetStateAction<TextureSettings>>;
  sculptSettings: SculptSettings;
  setSculptSettings: React.Dispatch<React.SetStateAction<SculptSettings>>;
  paintBrushSettings: PaintBrushSettings;
  setPaintBrushSettings: React.Dispatch<React.SetStateAction<PaintBrushSettings>>;
  environmentSettings: EnvironmentSettings;
  setEnvironmentSettings: React.Dispatch<React.SetStateAction<EnvironmentSettings>>;
}

export interface WorkspaceGenerationActionsContextValue {
  generate3DModel: () => Promise<void>;
  runModelGeneration: () => Promise<void>;
  runMeshRefinement: (options?: {
    imageUrl?: string | null;
    imageFileId?: string | null;
    modelPreference?: string;
    modelParameters?: Record<string, any>;
    sequential_cpu_offload?: boolean;
    seed?: number;
  }) => Promise<void>;
  regenerateGeneration: (taskId?: string) => Promise<void>;
  runRemeshGeneration: (customSettings?: {
    polyType?: string;
    targetPolycount?: number;
    preserveEdges?: boolean;
    featureAngle?: number;
    adaptiveDensity?: boolean;
    watertightHealing?: boolean;
    outputFormat?: string;
    modelParameters?: Record<string, any>;
  }) => Promise<void>;
  runTextureGeneration: () => Promise<void>;
  runUVUnwrapGeneration: (customSettings?: {
    distortionThreshold?: number;
    packMethod?: string;
    outputFormat?: string;
    modelParameters?: Record<string, any>;
  }) => Promise<void>;
  runSegmentation: (customSettings?: {
    numParts?: number;
    method?: string;
    hierarchical?: boolean;
    minFaceIslandThreshold?: number;
    colorizePreview?: boolean;
    saveIndividualParts?: boolean;
    outputFormat?: string;
    modelParameters?: Record<string, any>;
    modelPreference?: string;
  } | number) => Promise<void>;
  runAutoRigging: (options?: {
    skeletonTemplate?: string;
    bindPose?: string;
    exportFormat?: string;
    modelPreference?: string;
    modelParameters?: Record<string, any>;
    customSettings?: Record<string, any>;
  }) => Promise<void>;
  runMotionGeneration: (options?: {
    prompt?: string;
    duration?: number;
    seed?: number;
    frameRate?: string;
    targetSkeleton?: string;
    footSkatingCleanup?: boolean;
    modelParameters?: Record<string, any>;
    customSettings?: Record<string, any>;
  }) => Promise<void>;
  runLODGeneration: (options: {
    workspaceId: string;
    sourceAssetId: string;
    lodPreset: string;
    lodCount: number;
    levelRatios?: number[];
    maxError?: number;
    preserveBoundary?: boolean;
    protectSharpFeatures?: boolean;
    preserveUvSeams?: boolean;
    parentOperationId?: string;
  }) => Promise<{ jobId: string; operationId: string; reused?: boolean } | null>;
  runCollisionGeneration: (options: {
    workspaceId: string;
    sourceAssetId: string;
    method: 'convex_decomposition' | 'convex_hull' | 'primitive_proxy';
    quality?: string | null;
    parameters?: Record<string, unknown>;
    parentOperationId?: string;
  }) => Promise<{ jobId: string; operationId: string; reused?: boolean } | null>;
  runBakeGeneration: (options: {
    workspaceId: string;
    highAssetId: string;
    lowAssetId: string;
    quality: string;
    resolution: number;
    normalConvention: 'opengl' | 'directx';
    bitDepthNormal: 8 | 16;
    cageExtrusion: number;
    maxRayDistance: number;
    aoSamples: number;
    normalSamples: number;
    aoDistance: number;
    curvatureContrast: number;
    marginPx: number;
    maps: {
      normal: boolean;
      ao: boolean;
      curvature: boolean;
      base_color: boolean;
      orm_pack: boolean;
    };
    parentOperationId?: string;
    regenerate?: boolean;
  }) => Promise<{ jobId: string; operationId: string; reused?: boolean } | null>;
  processBatchQueue: () => Promise<void>;
  cancelBatchProcessing: () => Promise<void>;
  retryFailedBatchItems: () => Promise<void>;
}

export type WorkspaceContextType =
  WorkspaceViewportContextValue &
  WorkspaceToolContextValue &
  WorkspaceAssetsContextValue &
  WorkspaceSystemContextValue &
  WorkspaceExecutionContextValue &
  WorkspaceGenerationSettingsContextValue &
  WorkspaceGenerationActionsContextValue;

export const WorkspaceViewportContext = createContext<WorkspaceViewportContextValue | undefined>(undefined);
export const WorkspaceToolContext = createContext<WorkspaceToolContextValue | undefined>(undefined);
export const WorkspaceAssetsContext = createContext<WorkspaceAssetsContextValue | undefined>(undefined);
export const WorkspaceSystemContext = createContext<WorkspaceSystemContextValue | undefined>(undefined);
export const WorkspaceExecutionContext = createContext<WorkspaceExecutionContextValue | undefined>(undefined);
export const WorkspaceGenerationSettingsContext = createContext<WorkspaceGenerationSettingsContextValue | undefined>(undefined);
export const WorkspaceGenerationActionsContext = createContext<WorkspaceGenerationActionsContextValue | undefined>(undefined);

export interface PolledJobComparableFields {
  status: ActiveTask['status'];
  progress: number;
  stage?: string;
  currentStep?: string;
  errorMessage?: string;
  errorCode?: string;
  logs?: ActiveTask['logs'];
  result?: ActiveTask['result'];
  workspaceId?: string;
  operationId?: string;
}

export function havePolledJobFieldsChanged(
  existing: PolledJobComparableFields,
  incoming: PolledJobComparableFields,
): boolean {
  return (
    existing.status !== incoming.status ||
    existing.progress !== incoming.progress ||
    existing.stage !== incoming.stage ||
    existing.currentStep !== incoming.currentStep ||
    existing.errorMessage !== incoming.errorMessage ||
    existing.errorCode !== incoming.errorCode ||
    (incoming.logs !== undefined && incoming.logs.length !== (existing.logs?.length ?? 0)) ||
    (incoming.result !== undefined &&
      (existing.result === undefined ||
        existing.status !== incoming.status ||
        JSON.stringify(existing.result) !== JSON.stringify(incoming.result))) ||
    existing.workspaceId !== incoming.workspaceId ||
    existing.operationId !== incoming.operationId
  );
}

export const useWorkspaceViewport = (): WorkspaceViewportContextValue => {
  const context = useContext(WorkspaceViewportContext);
  if (!context) throw new Error('useWorkspaceViewport must be used within a WorkspaceProvider');
  return context;
};

export const useWorkspaceTool = (): WorkspaceToolContextValue => {
  const context = useContext(WorkspaceToolContext);
  if (!context) throw new Error('useWorkspaceTool must be used within a WorkspaceProvider');
  return context;
};

export const useWorkspaceAssets = (): WorkspaceAssetsContextValue => {
  const context = useContext(WorkspaceAssetsContext);
  if (!context) throw new Error('useWorkspaceAssets must be used within a WorkspaceProvider');
  return context;
};

export const useWorkspaceSystem = (): WorkspaceSystemContextValue => {
  const context = useContext(WorkspaceSystemContext);
  if (!context) throw new Error('useWorkspaceSystem must be used within a WorkspaceProvider');
  return context;
};

export const useWorkspaceExecution = (): WorkspaceExecutionContextValue => {
  const context = useContext(WorkspaceExecutionContext);
  if (!context) throw new Error('useWorkspaceExecution must be used within a WorkspaceProvider');
  return context;
};

export const useWorkspaceGenerationSettings = (): WorkspaceGenerationSettingsContextValue => {
  const context = useContext(WorkspaceGenerationSettingsContext);
  if (!context) throw new Error('useWorkspaceGenerationSettings must be used within a WorkspaceProvider');
  return context;
};

export const useWorkspaceGenerationActions = (): WorkspaceGenerationActionsContextValue => {
  const context = useContext(WorkspaceGenerationActionsContext);
  if (!context) throw new Error('useWorkspaceGenerationActions must be used within a WorkspaceProvider');
  return context;
};

/**
 * @deprecated Subscribe to the focused workspace slice hooks instead
 * (`useWorkspaceViewport`, `useWorkspaceTool`, `useWorkspaceAssets`,
 * `useWorkspaceSystem`, `useWorkspaceExecution`,
 * `useWorkspaceGenerationSettings`, `useWorkspaceGenerationActions`).
 */
export const useWorkspace = (): WorkspaceContextType => {
  const viewport = useWorkspaceViewport();
  const tool = useWorkspaceTool();
  const asset = useWorkspaceAssets();
  const system = useWorkspaceSystem();
  const execution = useWorkspaceExecution();
  const generationSettings = useWorkspaceGenerationSettings();
  const generationActions = useWorkspaceGenerationActions();
  return useMemo(() => ({
    ...viewport,
    ...tool,
    ...asset,
    ...system,
    ...execution,
    ...generationSettings,
    ...generationActions,
  }), [viewport, tool, asset, system, execution, generationSettings, generationActions]);
};
