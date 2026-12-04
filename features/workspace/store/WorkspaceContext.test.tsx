import { describe, it, expect } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  WorkspaceViewportContext,
  WorkspaceToolContext,
  WorkspaceAssetsContext,
  WorkspaceSystemContext,
  WorkspaceExecutionContext,
  WorkspaceGenerationSettingsContext,
  WorkspaceGenerationActionsContext,
  useWorkspaceViewport,
  useWorkspaceTool,
  useWorkspaceAssets,
  useWorkspaceSystem,
  useWorkspaceExecution,
  useWorkspaceGenerationSettings,
  useWorkspaceGenerationActions,
  useWorkspace,
  havePolledJobFieldsChanged,
  isDerivedWorkspaceAsset,
  type WorkspaceViewportContextValue,
  type WorkspaceToolContextValue,
  type WorkspaceAssetsContextValue,
  type WorkspaceSystemContextValue,
  type WorkspaceExecutionContextValue,
  type WorkspaceGenerationSettingsContextValue,
  type WorkspaceGenerationActionsContextValue,
  type WorkspaceContextType,
} from './workspaceSlices';

const noop = () => {};
const asyncNoop = async () => {};

function createStubSlices() {
  const viewport: WorkspaceViewportContextValue = {
    shadingMode: 'textured',
    setShadingMode: noop,
    showWireframe: false,
    setShowWireframe: noop,
    wireframeMode: 'off',
    setWireframeMode: noop,
    showGrid: false,
    setShowGrid: noop,
    showBones: false,
    setShowBones: noop,
    isTurntable: false,
    setIsTurntable: noop,
    activeTransformTool: 'select',
    setActiveTransformTool: noop,
    viewportResetTrigger: 0,
    resetCamera: noop,
    fitToScreen: noop,
  };

  const tool: WorkspaceToolContextValue = {
    activeTool: 'model',
    setActiveTool: noop,
    mainNav: 'workspace',
    setMainNav: noop,
    activeRightTab: 'assets',
    setActiveRightTab: noop,
    rightPanelMode: 'assets',
    setRightPanelMode: noop,
    isLeftPanelOpen: true,
    setIsLeftPanelOpen: noop,
    leftPanelWidth: 320,
    setLeftPanelWidth: noop,
    rightPanelWidth: 320,
    setRightPanelWidth: noop,
    toolPanelOpen: true,
    setToolPanelOpen: noop,
    isRightPanelOpen: true,
    setIsRightPanelOpen: noop,
    rightPanelOpen: true,
    setRightPanelOpen: noop,
    isSettingsOpen: false,
    setIsSettingsOpen: noop,
    isExportModalOpen: false,
    setIsExportModalOpen: noop,
    navigateToTool: noop,
    navigateToMain: noop,
    navigateToMainNav: noop,
  };

  const assets: WorkspaceAssetsContextValue = {
    assets: [],
    isAssetsLoading: false,
    selectedAssetId: null,
    currentAsset: null,
    refreshAssets: asyncNoop,
    selectAsset: noop,
    updateAssetProperties: noop,
    updateMaterialConfig: noop,
    deleteAsset: noop,
    addAsset: noop,
    setCurrentAsset: noop,
    assetFilter: '',
    setAssetFilter: noop,
    duplicateAsset: noop,
    workspaceId: null,
    setWorkspaceId: noop,
    activeMeshAssetId: null,
    setActiveMeshAssetId: noop,
  };

  const system: WorkspaceSystemContextValue = {
    systemStats: {
      status: 'offline',
      host: '/api/v1',
      gpu: 'Unavailable',
      vramUsedGb: null,
      vramTotalGb: null,
      ramUsedGb: null,
      ramTotalGb: null,
      torchVramUsedGb: null,
      torchVramTotalGb: null,
      gpuType: null,
      gpuIndex: null,
      pythonVersion: null,
      torchVersion: null,
      apiVersion: null,
      queueRunning: 0,
      queuePending: 0,
      activePromptId: null,
      activeNode: null,
      lastPingMs: 0,
    },
    refreshSystemStats: asyncNoop,
  };

  const execution: WorkspaceExecutionContextValue = {
    activeTask: null,
    jobsById: {},
    dismissActiveTask: noop,
    hoveredPartId: null,
    setHoveredPartId: noop,
    isExecuting: false,
    runningTools: [],
    executionStatus: 'idle',
    executionState: 'idle',
    setExecutionState: noop,
    persistenceState: 'not_saved',
    setPersistenceState: noop,
    executionProgress: 0,
    executionStep: '',
    cancelExecution: asyncNoop,
    dismissJob: noop,
    selectJobToView: asyncNoop,
    queueGenerationJob: async () => null,
  };

  const generationSettings: WorkspaceGenerationSettingsContextValue = {
    generationSettings: {} as WorkspaceGenerationSettingsContextValue['generationSettings'],
    setGenerationSettings: noop,
    postprocessingEnabled: true,
    setPostprocessingEnabled: noop,
    remeshSettings: {} as WorkspaceGenerationSettingsContextValue['remeshSettings'],
    setRemeshSettings: noop,
    textureSettings: {} as WorkspaceGenerationSettingsContextValue['textureSettings'],
    setTextureSettings: noop,
    sculptSettings: {} as WorkspaceGenerationSettingsContextValue['sculptSettings'],
    setSculptSettings: noop,
    paintBrushSettings: {} as WorkspaceGenerationSettingsContextValue['paintBrushSettings'],
    setPaintBrushSettings: noop,
    environmentSettings: {} as WorkspaceGenerationSettingsContextValue['environmentSettings'],
    setEnvironmentSettings: noop,
  };

  const generationActions: WorkspaceGenerationActionsContextValue = {
    generate3DModel: asyncNoop,
    runModelGeneration: asyncNoop,
    regenerateGeneration: asyncNoop,
    runRemeshGeneration: asyncNoop,
    runTextureGeneration: asyncNoop,
    runUVUnwrapGeneration: asyncNoop,
    runSegmentation: asyncNoop,
    runAutoRigging: asyncNoop,
    runMotionGeneration: asyncNoop,
    processBatchQueue: asyncNoop,
    cancelBatchProcessing: asyncNoop,
    retryFailedBatchItems: asyncNoop,
  };

  return {
    viewport,
    tool,
    assets,
    system,
    execution,
    generationSettings,
    generationActions,
  };
}

describe('WorkspaceContext slice split & polling shallow equality', () => {
  it('composes all 7 slices into deprecated useWorkspace() with disjoint, complete keys', () => {
    const slices = createStubSlices();
    const contexts = [
      WorkspaceViewportContext,
      WorkspaceToolContext,
      WorkspaceAssetsContext,
      WorkspaceSystemContext,
      WorkspaceExecutionContext,
      WorkspaceGenerationSettingsContext,
      WorkspaceGenerationActionsContext,
    ];
    expect(new Set(contexts).size).toBe(7);

    let capturedAggregate: WorkspaceContextType | null = null;
    const Probe: React.FC = () => {
      capturedAggregate = useWorkspace();
      return null;
    };

    renderToStaticMarkup(
      <WorkspaceViewportContext.Provider value={slices.viewport}>
        <WorkspaceToolContext.Provider value={slices.tool}>
          <WorkspaceAssetsContext.Provider value={slices.assets}>
            <WorkspaceSystemContext.Provider value={slices.system}>
              <WorkspaceExecutionContext.Provider value={slices.execution}>
                <WorkspaceGenerationSettingsContext.Provider value={slices.generationSettings}>
                  <WorkspaceGenerationActionsContext.Provider value={slices.generationActions}>
                    <Probe />
                  </WorkspaceGenerationActionsContext.Provider>
                </WorkspaceGenerationSettingsContext.Provider>
              </WorkspaceExecutionContext.Provider>
            </WorkspaceSystemContext.Provider>
          </WorkspaceAssetsContext.Provider>
        </WorkspaceToolContext.Provider>
      </WorkspaceViewportContext.Provider>,
    );

    expect(capturedAggregate).not.toBeNull();
    const sliceKeyArrays = Object.values(slices).map((slice) => Object.keys(slice));
    const totalSliceKeyCount = sliceKeyArrays.reduce((sum, keys) => sum + keys.length, 0);
    const unionKeys = new Set(sliceKeyArrays.flat());

    // Zero duplicate keys across the 7 slices and 100% key parity with aggregate useWorkspace()
    expect(unionKeys.size).toBe(totalSliceKeyCount);
    expect(new Set(Object.keys(capturedAggregate!))).toEqual(unionKeys);
  });

  it('throws when slice hooks are read outside WorkspaceProvider', () => {
    const hooks = [
      useWorkspaceViewport,
      useWorkspaceTool,
      useWorkspaceAssets,
      useWorkspaceSystem,
      useWorkspaceExecution,
      useWorkspaceGenerationSettings,
      useWorkspaceGenerationActions,
      useWorkspace,
    ];

    for (const hook of hooks) {
      const Consumer: React.FC = () => {
        hook();
        return null;
      };
      expect(() => renderToStaticMarkup(<Consumer />)).toThrow(/WorkspaceProvider/);
    }
  });

  it('keeps MeshViewer and ViewportToolOverlay unsubscribed from system telemetry context', () => {
    const meshViewerSource = readFileSync(
      resolve(process.cwd(), 'features/workspace/Viewport/MeshViewer.tsx'),
      'utf8',
    );
    const overlaySource = readFileSync(
      resolve(process.cwd(), 'features/workspace/Viewport/ViewportToolOverlay.tsx'),
      'utf8',
    );

    expect(meshViewerSource).not.toContain('useWorkspaceSystem');
    expect(meshViewerSource).not.toMatch(/\buseWorkspace\s*\(/);
    expect(overlaySource).not.toContain('useWorkspaceSystem');
    expect(overlaySource).not.toMatch(/\buseWorkspace\s*\(/);
  });

  it('skips no-op job polling updates via shallow field comparison', () => {
    const base = {
      status: 'running' as const,
      progress: 42,
      stage: 'geometry',
      currentStep: 'Generating mesh...',
      errorMessage: undefined,
      errorCode: undefined,
      logs: [{ stage: 'geometry', progress: 42, message: 'step', level: 'info', timestamp: '2026-01-01T00:00:00Z' }],
      result: {
        model_url: '/api/v1/files/mesh.glb',
        polygon_count: 10000,
        quality_trace: { stage: 'geometry', faces: 10000 },
        degraded_reasons: [],
      },
      workspaceId: 'ws_1',
      operationId: 'op_1',
    };

    // Identical shallow/nested payload (even with fresh object/array references) must return false.
    expect(
      havePolledJobFieldsChanged(base, {
        ...base,
        logs: [...base.logs],
        result: {
          ...base.result,
          quality_trace: { ...base.result.quality_trace },
          degraded_reasons: [],
        },
      }),
    ).toBe(false);

    // Individual field changes must be detected.
    expect(havePolledJobFieldsChanged(base, { ...base, progress: 43 })).toBe(true);
    expect(havePolledJobFieldsChanged(base, { ...base, status: 'completed' })).toBe(true);
    expect(havePolledJobFieldsChanged(base, { ...base, currentStep: 'Texturing...' })).toBe(true);
    expect(
      havePolledJobFieldsChanged(base, {
        ...base,
        logs: [...base.logs, { stage: 'uv', progress: 50, message: 'next', level: 'info', timestamp: '2026-01-01T00:00:01Z' }],
      }),
    ).toBe(true);
    expect(
      havePolledJobFieldsChanged(base, {
        ...base,
        result: { model_url: '/api/v1/files/mesh_v2.glb', polygon_count: 10000 },
      }),
    ).toBe(true);
  });

  it('excludes post-operation tool outputs from base Assets list while keeping generated/uploaded meshes', () => {
    expect(
      isDerivedWorkspaceAsset({
        id: 'ast_tex_1',
        operation_type: 'texture',
        source: { filename: 'dummy_texture.glb', subfolder: 'texture/pbr/dummy_texture.glb', type: 'output' },
      }),
    ).toBe(true);
    expect(
      isDerivedWorkspaceAsset({
        id: 'hist_123',
        operation_type: 'image_mesh_painting',
        is_base_mesh: true,
      }),
    ).toBe(true);
    expect(
      isDerivedWorkspaceAsset({
        id: 'ast_retopo_1',
        source: { filename: 'retopo.obj', subfolder: 'retopology/retopo.obj', type: 'output' },
      }),
    ).toBe(true);
    expect(
      isDerivedWorkspaceAsset({
        id: 'ast_base_1',
        operation_type: 'generate',
        is_base_mesh: true,
        source: { filename: 'mesh.glb', subfolder: 'mesh/mesh.glb', type: 'output' },
      }),
    ).toBe(false);
    expect(
      isDerivedWorkspaceAsset({
        id: 'upload_abc',
        category: 'mesh',
        source: { filename: 'dummy.glb', subfolder: '', type: 'upload' },
      }),
    ).toBe(false);
  });
});
