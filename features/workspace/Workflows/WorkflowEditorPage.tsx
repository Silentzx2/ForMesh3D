'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';
import {
  addEdge,
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type NodeTypes,
  ConnectionMode,
  ConnectionLineType,
  MarkerType,
  type OnConnectStart,
} from '@xyflow/react';
import { toast } from "@/components/motion/animated-toast-stack";
import { useQueryClient } from '@tanstack/react-query';
import { HugeiconsIcon } from '@hugeicons/react';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Play,
  ShieldCheck,
  Trash2,
  Layout,
} from '@hugeicons/core-free-icons';
import { Copy, Download, Eye, FilePlus2, FolderOpen, Image as ImageIcon, Loader2, Maximize2, PanelLeft, Plus, RotateCcw, Save, Search, SlidersHorizontal, Square, Upload, X } from 'lucide-react';
import type { ModelRuntimeDetails } from '@/types/api';
import { getApiClient } from '@/services/apiClient';
import { normalizeModelAsset } from '../types';
import { Skeleton } from '@/components/ui/skeleton';
import { useWorkspaceAssets, useWorkspaceTool } from '../store/WorkspaceContext';
import { mintWorkspaceId } from '../lib/workspaceRouteContract';
import { resolveCssColor } from '@/lib/utils';
import { mergeSchemaDefaults, ModelAdvancedParams, setPathValue } from '../components/ModelAdvancedParams';
import { WorkflowNodeActionsContext, WorkflowNodeCard, ConnectionValidationState } from './WorkflowNodeCard';
import {
  CATEGORY_LABELS,
  findOpenNodePosition,
  fromCanonicalWorkflowJson,
  getCatalogEntry,
  mapBackendCatalog,
  PORT_TYPE_META,
  STATIC_NODE_CATALOG,
  toCanonicalWorkflowJson,
  validateConnection,
  validateWorkflowGraph,
  ensureWorkflowWorkspace,
  type NodeCatalogEntry,
  type NodeCategory,
  type ValidationDiagnostic,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
  type WorkflowNodeStatus,
} from './workflowCore';
import '@xyflow/react/dist/style.css';

const NODE_TYPES: NodeTypes = {
  workflowNode: WorkflowNodeCard,
};
const DELETE_KEY_CODES = ['Backspace', 'Delete'];
const PRO_OPTIONS = { hideAttribution: true };

const CATEGORY_ORDER: NodeCategory[] = ['input', 'generation', 'mesh_processing', 'output'];

function createInitialNodes(catalog: NodeCatalogEntry[] = STATIC_NODE_CATALOG): WorkflowFlowNode[] {
  const imageSpec = getCatalogEntry('image_input', catalog) ?? getCatalogEntry('image_input')!;
  const genSpec = getCatalogEntry('image_to_3d', catalog) ?? getCatalogEntry('image_to_3d')!;
  const outSpec = getCatalogEntry('output_mesh', catalog) ?? getCatalogEntry('output_mesh')!;
  const firstModel = genSpec.models?.find((m) => m.enabled && m.ready) ?? genSpec.models?.[0];

  return [
    {
      id: 'node-image-1',
      type: 'workflowNode',
      position: { x: 80, y: 140 },
      data: {
        nodeType: imageSpec.nodeType,
        nodeVersion: imageSpec.nodeVersion,
        label: imageSpec.label,
        category: imageSpec.category,
        parameters: {},
        inputBindings: {},
      },
    },
    {
      id: 'node-gen-1',
      type: 'workflowNode',
      position: { x: 400, y: 120 },
      data: {
        nodeType: genSpec.nodeType,
        nodeVersion: genSpec.nodeVersion,
        label: genSpec.label,
        category: genSpec.category,
        modelId: firstModel?.id,
        parameters: mergeSchemaDefaults(firstModel?.default_parameters ?? {}, {}),
        inputBindings: {},
      },
    },
    {
      id: 'node-out-1',
      type: 'workflowNode',
      position: { x: 740, y: 140 },
      data: {
        nodeType: outSpec.nodeType,
        nodeVersion: outSpec.nodeVersion,
        label: outSpec.label,
        category: outSpec.category,
        parameters: { ...(outSpec.defaultParameters ?? { label: 'Final Output' }) },
        inputBindings: {},
      },
    },
  ];
}

const INITIAL_NODES = createInitialNodes();

const INITIAL_EDGES: WorkflowFlowEdge[] = [
  {
    id: 'edge-image-1-gen-1',
    source: 'node-image-1',
    sourceHandle: 'image',
    target: 'node-gen-1',
    targetHandle: 'image',
  },
  {
    id: 'edge-gen-1-out-1',
    source: 'node-gen-1',
    sourceHandle: 'mesh',
    target: 'node-out-1',
    targetHandle: 'mesh',
  },
];

const DRAFT_STORAGE_KEY = 'formesh.workflow.draft.v1';

interface WorkflowDraftSnapshot {
  workflowId?: string | null;
  revision?: number;
  activeRunId?: string | null;
  activeRunStatus?: string | null;
  workflowName: string;
  nodes: WorkflowFlowNode[];
  edges: WorkflowFlowEdge[];
  isDirty: boolean;
}

interface WorkflowRunRecord {
  run_id: string;
  workflow_id?: string | null;
  status: string;
  error?: { code?: string; message?: string } | null;
  created_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

interface WorkflowAttemptRecord {
  attempt_id: string;
  node_id: string;
  node_type: string;
  status: string;
  operation_id?: string | null;
  job_id?: string | null;
  output_asset_id?: string | null;
  error?: { code?: string; message?: string } | null;
}

function mapAttemptStatusToNodeStatus(attemptStatus: string): WorkflowNodeStatus {
  if (attemptStatus === 'queued' || attemptStatus === 'running') return 'running';
  if (attemptStatus === 'completed') return 'completed';
  if (attemptStatus === 'failed') return 'failed';
  if (attemptStatus === 'cancelled' || attemptStatus === 'skipped') return 'cancelled';
  return 'idle';
}

function loadWorkflowDraft(): WorkflowDraftSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorkflowDraftSnapshot>;
    if (
      typeof parsed.workflowName === 'string' &&
      Array.isArray(parsed.nodes) &&
      parsed.nodes.every((n) => n && typeof n.id === 'string' && n.data && typeof n.data.nodeType === 'string') &&
      Array.isArray(parsed.edges)
    ) {
      return {
        workflowId: typeof parsed.workflowId === 'string' ? parsed.workflowId : null,
        revision: typeof parsed.revision === 'number' ? parsed.revision : 1,
        activeRunId: typeof parsed.activeRunId === 'string' ? parsed.activeRunId : null,
        activeRunStatus: typeof parsed.activeRunStatus === 'string' ? parsed.activeRunStatus : null,
        workflowName: parsed.workflowName,
        nodes: parsed.nodes,
        edges: parsed.edges,
        isDirty: Boolean(parsed.isDirty),
      };
    }
  } catch {
    // Ignore corrupt draft storage and fall back to default graph
  }
  return null;
}

const WorkflowEditorInner: React.FC = () => {
  const { fitView, screenToFlowPosition, getViewport, setViewport } = useReactFlow();
  const {
    assets,
    workspaceId: currentWorkspaceId,
    setWorkspaceId,
    setCurrentAsset,
    refreshAssets,
  } = useWorkspaceAssets();
  const { navigateToMain } = useWorkspaceTool();
  const queryClient = useQueryClient();
  const imageUploadInputRef = useRef<HTMLInputElement | null>(null);
  const meshUploadInputRef = useRef<HTMLInputElement | null>(null);
  const importJsonInputRef = useRef<HTMLInputElement | null>(null);
  const isSubmittingRunRef = useRef(false);
  const isMutatingRunRef = useRef(false);
  const [isMutatingRun, setIsMutatingRun] = useState(false);
  const [isUploadingInput, setIsUploadingInput] = useState(false);
  const initialDraft = useMemo(() => loadWorkflowDraft(), []);
  const nextIdRef = useRef(
    Math.max(
      3,
      ...(initialDraft?.nodes ?? INITIAL_NODES).map((n) => Number(n.id.split('-').pop()) || 0),
    ),
  );

  const [catalog, setCatalog] = useState<NodeCatalogEntry[]>(STATIC_NODE_CATALOG);
  const [workflowId, setWorkflowId] = useState<string | null>(initialDraft?.workflowId ?? null);
  const [revision, setRevision] = useState<number>(initialDraft?.revision ?? 1);
  const [workflowName, setWorkflowName] = useState(initialDraft?.workflowName ?? 'Untitled Workflow');
  const [isDirty, setIsDirty] = useState(initialDraft?.isDirty ?? false);
  const [isSaving, setIsSaving] = useState(false);
  const [loadModalOpen, setLoadModalOpen] = useState(false);
  const [savedWorkflows, setSavedWorkflows] = useState<any[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [activeRun, setActiveRun] = useState<WorkflowRunRecord | null>(
    initialDraft?.activeRunId
      ? { run_id: initialDraft.activeRunId, status: initialDraft.activeRunStatus || 'running' }
      : null,
  );
  const [runAttempts, setRunAttempts] = useState<WorkflowAttemptRecord[]>([]);

  // Progress bar state for workflow execution
  const [runProgress, setRunProgress] = useState<{
    status: 'idle' | 'running' | 'completed' | 'failed' | 'cancelled';
    progress: number; // 0-100
    currentNode?: string;
  }>({ status: 'idle', progress: 0 });
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [autoLayoutOnlyUnpositioned, setAutoLayoutOnlyUnpositioned] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<'validation' | 'execution'>('validation');
  const [diagnostics, setDiagnostics] = useState<ValidationDiagnostic[]>([]);
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [inspectorDragOver, setInspectorDragOver] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [assetSearchQuery, setAssetSearchQuery] = useState('');

  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowFlowNode>(initialDraft?.nodes ?? INITIAL_NODES);
  const [edges, setEdges, onEdgesChange] = useEdgesState<WorkflowFlowEdge>(initialDraft?.edges ?? INITIAL_EDGES);
  const nodesRef = useRef<WorkflowFlowNode[]>([]);
  const uploadSequenceRef = useRef(new Map<string, number>());
  const uploadAbortControllersRef = useRef(new Map<string, AbortController>());
  const activeUploadCountRef = useRef(0);
  const edgesRef = useRef<WorkflowFlowEdge[]>([]);
  const catalogRef = useRef<NodeCatalogEntry[]>([]);
  const assetsRef = useRef<typeof assets>([]);
  const workspaceIdRef = useRef<string | null>(null);

  // Sync refs with state/props - avoid assigning during render
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  useEffect(() => { edgesRef.current = edges; }, [edges]);
  useEffect(() => { catalogRef.current = catalog; }, [catalog]);
  useEffect(() => { assetsRef.current = assets; }, [assets]);
  useEffect(() => { workspaceIdRef.current = currentWorkspaceId; }, [currentWorkspaceId]);

  const invalidateNodeUpload = useCallback((nodeId: string) => {
    uploadSequenceRef.current.set(nodeId, (uploadSequenceRef.current.get(nodeId) ?? 0) + 1);
    uploadAbortControllersRef.current.get(nodeId)?.abort();
    uploadAbortControllersRef.current.delete(nodeId);
  }, []);

  // Connection validation state for visual feedback during drag
  const [connectionValidation, setConnectionValidation] = useState<{
    sourceNodeId?: string;
    sourceHandle?: string;
    validTargets: string[];
    invalidTargets: string[];
  }>({ validTargets: [], invalidTargets: [] });
  const workspaceIdRef2 = useRef<string | null>(currentWorkspaceId);
  useEffect(() => { workspaceIdRef2.current = currentWorkspaceId; }, [currentWorkspaceId]);
  const workspaceCreationRef = useRef<Promise<string> | null>(null);

  const createWorkflowWorkspace = useCallback(async () => {
    const workspaceId = mintWorkspaceId(workflowName || 'workflow');
    const created = await getApiClient().post<{ workspace_id?: string }>('/api/v1/workspaces', {
      workspace_id: workspaceId,
      name: workflowName.trim() || 'Workflow',
    });
    if (created?.workspace_id !== workspaceId) {
      throw new Error('Backend did not confirm the workflow workspace.');
    }
    workspaceIdRef2.current = workspaceId;
    setWorkspaceId(workspaceId);
    if (typeof window !== 'undefined') {
      window.history.pushState(null, '', `/workspace/workflows/${workspaceId}`);
    }
    toast.info('Created a workspace for this workflow.');
    return workspaceId;
  }, [workflowName, setWorkspaceId]);

  const ensureWorkspace = useCallback(async () => {
    if (workspaceIdRef2.current) return workspaceIdRef2.current;
    if (workspaceCreationRef.current) return workspaceCreationRef.current;

    const pending = ensureWorkflowWorkspace(null, createWorkflowWorkspace);
    workspaceCreationRef.current = pending;
    try {
      const workspaceId = await pending;
      workspaceIdRef2.current = workspaceId;
      return workspaceId;
    } finally {
      if (workspaceCreationRef.current === pending) {
        workspaceCreationRef.current = null;
      }
    }
  }, [createWorkflowWorkspace]);

  // Load live backend node catalog on mount (falls back to STATIC_NODE_CATALOG if backend is offline)
  useEffect(() => {
    let cancelled = false;
    getApiClient()
      .getWorkflowCatalog()
      .then((res) => {
        if (!cancelled && Array.isArray(res?.nodes)) {
          const mapped = mapBackendCatalog(res.nodes);
          setCatalog(mapped);
          // Backfill YAML-derived default parameters onto existing nodes without overwriting user edits
          setNodes((nds) =>
            nds.map((n) => {
              if (!n.data.modelId) return n;
              const spec = getCatalogEntry(n.data.nodeType, mapped);
              const model = spec?.models?.find((m) => m.id === n.data.modelId);
              if (!model?.default_parameters) return n;
              return {
                ...n,
                data: {
                  ...n.data,
                  parameters: mergeSchemaDefaults(
                    model.default_parameters,
                    n.data.parameters || {},
                  ),
                },
              };
            }),
          );
        }
      })
      .catch(() => {
        // Keep static catalog when backend is offline
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounce sessionStorage writes so 60fps node drags perform zero JSON serialization per frame
  const persistDraftRef = useRef<() => void>(() => {});
  persistDraftRef.current = () => {
    if (typeof window === 'undefined') return;
    try {
      if (!isDirty && !workflowId && !activeRun?.run_id) {
        window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        return;
      }
      // Strip ephemeral blob: URLs so a full page refresh does not load dead object URLs
      const sanitizedNodes = nodes.map((n) =>
        n.data.previewUrl?.startsWith('blob:')
          ? { ...n, data: { ...n.data, previewUrl: undefined } }
          : n,
      );
      const snapshot: WorkflowDraftSnapshot = {
        workflowId,
        revision,
        activeRunId: activeRun?.run_id ?? null,
        activeRunStatus: activeRun?.status ?? null,
        workflowName,
        nodes: sanitizedNodes,
        edges,
        isDirty,
      };
      window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota errors
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const timer = window.setTimeout(() => persistDraftRef.current(), 250);
    return () => window.clearTimeout(timer);
  }, [workflowId, revision, activeRun?.run_id, activeRun?.status, workflowName, nodes, edges, isDirty]);

  // Flush latest draft once on unmount (e.g., switching tabs)
  useEffect(() => {
    return () => persistDraftRef.current();
  }, []);

  // Poll active workflow run until terminal and sync attempt statuses onto node cards
  // Adaptive polling: 1.5s initial, 5s backoff after 2 minutes; pauses when tab hidden
  useEffect(() => {
    const runId = activeRun?.run_id;
    const isActive = activeRun?.status === 'queued' || activeRun?.status === 'running';
    if (!runId || !isActive) return;

    let cancelled = false;
    let inFlight = false;
    let pollingStartTime: number | null = null;
    const INITIAL_INTERVAL = 1500;
    const BACKOFF_INTERVAL = 5000;
    const BACKOFF_DELAY = 120000; // 2 minutes
    let timer: number | null = null;

    const syncRun = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const res = await getApiClient().getWorkflowRun(runId);
        if (cancelled || !res?.run) return;
        setActiveRun(res.run);
        const attempts: WorkflowAttemptRecord[] = Array.isArray(res.attempts) ? res.attempts : [];
        setRunAttempts(attempts);

        const byNode = new Map(attempts.map((a) => [a.node_id, a]));

        // Update progress bar based on attempts
        const totalNodes = nodes.length;
        const completedAttempts = attempts.filter(a => a.status === 'completed' || a.status === 'failed' || a.status === 'cancelled').length;
        const runningAttempt = attempts.find(a => a.status === 'running');
        const currentNodeId = runningAttempt?.node_id;
        const progress = totalNodes > 0 ? Math.round((completedAttempts / totalNodes) * 100) : 0;

        setRunProgress({
          status: res.run.status === 'completed' ? 'completed' :
                  res.run.status === 'failed' ? 'failed' :
                  res.run.status === 'cancelled' ? 'cancelled' : 'running',
          progress,
          currentNode: currentNodeId,
        });

        setNodes((nds) => {
          let changed = false;
          const next = nds.map((n) => {
            const att = byNode.get(n.id);
            if (!att) return n;
            const nextStatus = mapAttemptStatusToNodeStatus(att.status);
            const nextHasError = att.status === 'failed';
            const nextErrorMsg = att.error?.message || undefined;
            const nextOutId = att.output_asset_id ?? undefined;
            const nextPreview =
              n.data.nodeType === 'output_mesh'
                ? (att.output_asset_id
                    ? `/api/v1/system/jobs/${encodeURIComponent(att.output_asset_id)}/thumbnail`
                    : undefined)
                : n.data.previewUrl;
            if (
              n.data.status === nextStatus &&
              Boolean(n.data.hasError) === nextHasError &&
              n.data.errorMessage === nextErrorMsg &&
              n.data.outputAssetId === nextOutId &&
              n.data.previewUrl === nextPreview
            ) {
              return n;
            }
            changed = true;
            return {
              ...n,
              data: {
                ...n.data,
                status: nextStatus,
                hasError: nextHasError,
                errorMessage: nextErrorMsg,
                outputAssetId: nextOutId,
                previewUrl: nextPreview,
              },
            };
          });
          return changed ? next : nds;
        });

        const terminal = res.run.status === 'completed' || res.run.status === 'failed' || res.run.status === 'cancelled';
        if (res.run.status === 'completed') {
          toast.success('Workflow run completed.');
          void refreshAssets();
          void queryClient.invalidateQueries({ queryKey: ['history-assets'] });
        } else if (res.run.status === 'failed') {
          toast.error(res.run.error?.message || 'Workflow run failed.');
        } else if (res.run.status === 'cancelled') {
          toast.info('Workflow run cancelled.');
        }

        if (terminal) {
          cancelled = true;
          if (timer) clearTimeout(timer);
          // Keep progress bar visible for 2s before fading to idle
          setTimeout(() => {
            setRunProgress(p => ({ ...p, status: 'idle', progress: 0 }));
          }, 2000);
          return;
        }
      } catch {
        // Keep polling on transient network errors
      } finally {
        inFlight = false;
      }
    };

    const scheduleNext = () => {
      if (cancelled) return;
      if (pollingStartTime === null) pollingStartTime = Date.now();
      const elapsed = Date.now() - pollingStartTime;
      const interval = elapsed >= BACKOFF_DELAY ? BACKOFF_INTERVAL : INITIAL_INTERVAL;
      timer = window.setTimeout(async () => {
        if (cancelled) return;
        // Pause if tab is hidden
        if (typeof document !== 'undefined' && document.hidden) return;
        await syncRun();
        scheduleNext();
      }, interval);
    };

    // Initial poll
    void syncRun();
    scheduleNext();

    const handleVisibilityChange = () => {
      if (!cancelled && !document.hidden) {
        // Tab became visible: poll immediately
        void syncRun();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [activeRun?.run_id, activeRun?.status, queryClient, refreshAssets, setNodes]);

  const revokeUnusedBlobUrls = useCallback(
    (removedNodes: WorkflowFlowNode[], remainingNodes: WorkflowFlowNode[]) => {
      const stillReferenced = new Set(
        remainingNodes
          .map((n) => n.data.previewUrl)
          .filter((url): url is string => Boolean(url?.startsWith('blob:'))),
      );
      for (const n of removedNodes) {
        const url = n.data.previewUrl;
        if (url?.startsWith('blob:') && !stillReferenced.has(url)) {
          URL.revokeObjectURL(url);
        }
      }
    },
    [],
  );

  // Revoke any ephemeral blob: preview URLs when the editor unmounts
  useEffect(() => {
    return () => {
      revokeUnusedBlobUrls(nodesRef.current, []);
    };
  }, [revokeUnusedBlobUrls]);

  // Close Saved Workflows modal or mobile drawers with Escape
  useEffect(() => {
    if (!loadModalOpen && !mobilePaletteOpen && !mobileInspectorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLoadModalOpen(false);
        setMobilePaletteOpen(false);
        setMobileInspectorOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loadModalOpen, mobilePaletteOpen, mobileInspectorOpen]);

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      invalidateNodeUpload(nodeId);
      setNodes((nds) => {
        const removed = nds.filter((n) => n.id === nodeId);
        const remaining = nds.filter((n) => n.id !== nodeId);
        revokeUnusedBlobUrls(removed, remaining);
        return remaining;
      });
      setEdges((eds) => eds.filter((e) => e.source !== nodeId && e.target !== nodeId));
      setSelectedNodeId((curr) => (curr === nodeId ? null : curr));
      setIsDirty(true);
    },
    [setNodes, setEdges, revokeUnusedBlobUrls, invalidateNodeUpload],
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      let clonedId: string | null = null;
      setNodes((nds) => {
        const orig = nds.find((n) => n.id === nodeId);
        if (!orig) return nds;
        const newId = `node-${orig.data.nodeType}-${++nextIdRef.current}`;
        clonedId = newId;
        const clone: WorkflowFlowNode = {
          ...orig,
          id: newId,
          selected: true,
          position: { x: orig.position.x + 40, y: orig.position.y + 40 },
          data: {
            ...orig.data,
            status: 'idle',
            hasError: false,
            errorMessage: undefined,
            outputAssetId: undefined,
            previewUrl: orig.data.nodeType === 'output_mesh' ? undefined : orig.data.previewUrl,
            parameters: mergeSchemaDefaults({}, orig.data.parameters ?? {}),
            inputBindings: { ...orig.data.inputBindings },
          },
        };
        return [...nds.map((n) => (n.selected ? { ...n, selected: false } : n)), clone];
      });
      if (clonedId) setSelectedNodeId(clonedId);
      setIsDirty(true);
    },
    [setNodes],
  );

  const addNodeFromCatalog = useCallback(
    (entry: NodeCatalogEntry, position?: { x: number; y: number }) => {
      const firstReadyModel =
        entry.models?.find((m) => m.enabled && m.ready) ??
        entry.models?.find((m) => m.enabled) ??
        entry.models?.[0];
      const id = `node-${entry.nodeType}-${++nextIdRef.current}`;
      setNodes((nds) => {
        const newNode: WorkflowFlowNode = {
          id,
          type: 'workflowNode',
          selected: true,
          position: position ?? findOpenNodePosition(nds),
          data: {
            nodeType: entry.nodeType,
            nodeVersion: entry.nodeVersion,
            label: entry.label,
            category: entry.category,
            modelId: firstReadyModel?.id,
            parameters: mergeSchemaDefaults(firstReadyModel?.default_parameters ?? entry.defaultParameters ?? {}, {}),
            inputBindings: {},
          },
        };
        return [...nds.map((n) => (n.selected ? { ...n, selected: false } : n)), newNode];
      });
      setSelectedNodeId(id);
      setIsDirty(true);
      setMobilePaletteOpen(false);
      if (!position) {
        requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }));
      }
    },
    [setNodes, fitView],
  );

  // Cache for valid targets per source node+handle to avoid recomputation during drag
  const validTargetsCacheRef = useRef<Map<string, { valid: string[]; invalid: string[] }>>(new Map());
  const CACHE_MAX_SIZE = 100;
  
  const computeValidTargets = useCallback((sourceNodeId: string, sourceHandle: string) => {
    const cacheKey = `${sourceNodeId}:${sourceHandle}`;
    const cached = validTargetsCacheRef.current.get(cacheKey);
    if (cached) return cached;
    
    const validTargets: string[] = [];
    const invalidTargets: string[] = [];
    
    for (const node of nodesRef.current) {
      const targetSpec = getCatalogEntry(node.data.nodeType, catalogRef.current);
      if (!targetSpec) continue;
      
      for (const input of targetSpec.inputs) {
        const testConn = { source: sourceNodeId, sourceHandle, target: node.id, targetHandle: input.id } as Connection;
        const check = validateConnection(testConn, nodesRef.current, edgesRef.current, catalogRef.current);
        if (check.valid) {
          validTargets.push(`${node.id}:${input.id}`);
        } else {
          invalidTargets.push(`${node.id}:${input.id}`);
        }
      }
    }
    
    const result = { valid: validTargets, invalid: invalidTargets };
    
    // LRU eviction: if cache is full, remove oldest entry (first key)
    if (validTargetsCacheRef.current.size >= CACHE_MAX_SIZE) {
      const firstKey = validTargetsCacheRef.current.keys().next().value;
      if (firstKey) validTargetsCacheRef.current.delete(firstKey);
    }
    
    validTargetsCacheRef.current.set(cacheKey, result);
    return result;
  }, []);
  
  const clearValidTargetsCache = useCallback(() => {
    validTargetsCacheRef.current.clear();
  }, []);
  
  // Called when connection drag starts - set up validation highlighting
  const onConnectStart = useCallback((event: any, params: any) => {
    if (params.source && params.sourceHandle) {
      const { valid, invalid } = computeValidTargets(params.source, params.sourceHandle);
      setConnectionValidation({
        sourceNodeId: params.source,
        sourceHandle: params.sourceHandle,
        validTargets: valid,
        invalidTargets: invalid,
      });
    }
  }, [computeValidTargets]);
  
  // Pure validation - no side effects, called during drag to determine valid drop targets
  const isValidConnection = useCallback(
    (conn: WorkflowFlowEdge | Connection) => {
      return validateConnection(conn, nodesRef.current, edgesRef.current, catalogRef.current).valid;
    },
    [],
  );
  
  // Clear cache and validation state when connection drag ends
  const onConnectEnd = useCallback(() => {
    clearValidTargetsCache();
    setConnectionValidation({ validTargets: [], invalidTargets: [] });
  }, [clearValidTargetsCache]);

  const onConnect = useCallback(
    (conn: Connection) => {
      const check = validateConnection(conn, nodesRef.current, edgesRef.current, catalogRef.current);
      if (!check.valid) {
        toast.error(check.reason || 'Invalid connection.');
        return;
      }
      // Add edge with deletable flag for custom edge component
      const newEdge = {
        id: `edge-${Date.now()}`,
        source: conn.source,
        target: conn.target,
        sourceHandle: conn.sourceHandle,
        targetHandle: conn.targetHandle,
        type: 'workflowEdge',
        data: { deletable: true },
      } as WorkflowFlowEdge;
      setEdges((eds) => addEdge(newEdge, eds));
      setIsDirty(true);
    },
    [setEdges],
  );

  const onDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const nodeType = e.dataTransfer.getData('application/formesh-node-type');
      if (!nodeType) return;
      const entry = getCatalogEntry(nodeType, catalog);
      if (!entry) return;
      const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addNodeFromCatalog(entry, pos);
    },
    [screenToFlowPosition, addNodeFromCatalog, catalog],
  );

  const buildRuntimeInputs = useCallback(() => {
    const runtimeInputs: Record<string, any> = {};
    for (const n of nodes) {
      if (n.data.nodeType === 'image_input' || n.data.nodeType === 'mesh_input') {
        const assetId = n.data.inputBindings?.asset_id;
        const fileId = n.data.inputBindings?.file_id;
        if (assetId || fileId) {
          runtimeInputs[n.id] = {
            ...(assetId ? { asset_id: assetId } : {}),
            ...(fileId ? { file_id: fileId } : {}),
          };
        }
      } else if (n.data.nodeType === 'text_input') {
        runtimeInputs[n.id] = { prompt: String(n.data.parameters?.prompt || '') };
      }
    }
    return runtimeInputs;
  }, [nodes]);

  const applyValidationDiagnostics = useCallback(
    (results: ValidationDiagnostic[]) => {
      setDiagnostics(results);
      setDrawerOpen(true);
      setDrawerTab('validation');
      const errorsByNode = new Map<string, string>();
      for (const d of results) {
        if (d.severity === 'error' && d.nodeId && !errorsByNode.has(d.nodeId)) {
          errorsByNode.set(d.nodeId, d.message);
        }
      }
      setNodes((nds) =>
        nds.map((n) => ({
          ...n,
          data: {
            ...n.data,
            hasError: errorsByNode.has(n.id),
            errorMessage: errorsByNode.get(n.id),
          },
        })),
      );
      const errorCount = results.filter((r) => r.severity === 'error').length;
      if (errorCount === 0 && nodes.length > 0) {
        toast.success('Graph structure and port types are valid.');
      } else if (errorCount > 0) {
        toast.error(`Found ${errorCount} validation ${errorCount === 1 ? 'issue' : 'issues'}.`);
      }
    },
    [nodes.length, setNodes],
  );

  const handleValidate = useCallback(async () => {
    const localResults = validateWorkflowGraph(nodes, edges, catalog);
    try {
      const canonical = toCanonicalWorkflowJson(workflowName, nodes, edges, getViewport());
      const res = await getApiClient().validateWorkflow({
        definition: canonical as unknown as Record<string, any>,
        workspace_id: currentWorkspaceId || undefined,
        runtime_inputs: buildRuntimeInputs(),
        require_model_weights: true,
      });
      const backendResults: ValidationDiagnostic[] = (res.diagnostics || []).map((d) => ({
        id: d.id,
        severity: d.severity,
        nodeId: d.node_id ?? undefined,
        portId: d.port_id ?? undefined,
        message: d.message,
      }));
      // Keep local errors and warnings while treating server diagnostics as authoritative.
      const seen = new Set(backendResults.map((d) => `${d.nodeId || ''}:${d.message}`));
      const merged = [
        ...backendResults,
        ...localResults.filter((d) => !seen.has(`${d.nodeId || ''}:${d.message}`)),
      ];
      applyValidationDiagnostics(merged);
    } catch {
      applyValidationDiagnostics(localResults);
    }
  }, [nodes, edges, catalog, workflowName, getViewport, currentWorkspaceId, buildRuntimeInputs, applyValidationDiagnostics]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );
  const selectedSpec = selectedNode ? getCatalogEntry(selectedNode.data.nodeType, catalog) : undefined;
  const selectedModel = selectedSpec?.models?.find((m) => m.id === selectedNode?.data.modelId);
  const selectedWorkspaceAsset = useMemo(
    () => assets.find((asset) => asset.id === selectedNode?.data.inputBindings?.asset_id) ?? null,
    [assets, selectedNode?.data.inputBindings?.asset_id],
  );

  const updateSelectedNodeData = useCallback(
    (updater: (prev: WorkflowFlowNode['data']) => WorkflowFlowNode['data']) => {
      if (!selectedNodeId) return;
      setNodes((nds) =>
        nds.map((n) => (n.id === selectedNodeId ? { ...n, data: updater(n.data) } : n)),
      );
      setIsDirty(true);
    },
    [selectedNodeId, setNodes],
  );

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (n) =>
        n.label.toLowerCase().includes(q) ||
        n.description.toLowerCase().includes(q) ||
        n.nodeType.toLowerCase().includes(q),
    );
  }, [searchQuery, catalog]);

  const workspaceAssetMatches = useMemo(() => {
    const query = assetSearchQuery.trim().toLowerCase();
    const matches = assets.filter((asset) =>
      `${asset.name} ${asset.format ?? ''} ${asset.id}`.toLowerCase().includes(query),
    );
    return { items: matches.slice(0, 50), hasMore: matches.length > 50 };
  }, [assets, assetSearchQuery]);

  const clearNodeInput = useCallback(
    (nodeId: string) => {
      invalidateNodeUpload(nodeId);
      setNodes((nds) =>
        nds.map((n) => {
          if (n.id !== nodeId) return n;
          if (n.data.previewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(n.data.previewUrl);
          }
          return {
            ...n,
            data: {
              ...n.data,
              inputBindings: {},
              previewUrl: undefined,
              inputLabel: undefined,
              fileMeta: undefined,
              status: 'idle',
            },
          };
        }),
      );
      setIsDirty(true);
    },
    [setNodes, invalidateNodeUpload],
  );

  const uploadNodeInputFile = useCallback(
    async (nodeId: string, file: File) => {
      const targetNode = nodesRef.current.find((n) => n.id === nodeId);
      if (!targetNode) return;
      const isImageNode = targetNode.data.nodeType === 'image_input';
      const ext = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() || '' : '';
      const allowedExts = isImageNode ? ['png', 'jpg', 'jpeg', 'webp'] : ['glb', 'gltf', 'obj', 'ply', 'stl'];
      if (!allowedExts.includes(ext)) {
        toast.error(
          `Unsupported ${isImageNode ? 'image' : 'mesh'} format ".${ext || '?'}". Expected: ${allowedExts.join(', ').toUpperCase()}.`,
        );
        return;
      }

      invalidateNodeUpload(nodeId);
      const uploadToken = uploadSequenceRef.current.get(nodeId) ?? 0;
      const controller = new AbortController();
      uploadAbortControllersRef.current.set(nodeId, controller);
      const isCurrentUpload = () =>
        uploadSequenceRef.current.get(nodeId) === uploadToken && !controller.signal.aborted;

      activeUploadCountRef.current += 1;
      setIsUploadingInput(true);
      setNodes((nds) =>
        nds.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, status: 'uploading' } } : n)),
      );

      try {
        if (isImageNode) {
          const res = await getApiClient().uploadImageFile(file, undefined, controller.signal);
          if (!isCurrentUpload()) return;
          const localPreview = URL.createObjectURL(file);
          let attached = false;
          setNodes((nds) => {
            if (!isCurrentUpload()) return nds;
            const next = nds.map((n): WorkflowFlowNode => {
              if (n.id !== nodeId) return n;
              attached = true;
              revokeUnusedBlobUrls([n], nds.filter((other) => other.id !== nodeId));
              return {
                ...n,
                data: {
                  ...n.data,
                  inputBindings: { file_id: res.file_id },
                  inputLabel: file.name,
                  fileMeta: { name: file.name, size: file.size, ext: ext.toUpperCase() },
                  previewUrl: localPreview,
                  status: 'idle',
                  hasError: false,
                  errorMessage: undefined,
                },
              };
            });
            return next;
          });
          if (!attached) URL.revokeObjectURL(localPreview);
          if (attached && isCurrentUpload()) toast.success(`Uploaded ${file.name}`);
        } else {
          const workspaceId = await ensureWorkspace();
          if (!isCurrentUpload()) return;
          const res = await getApiClient().uploadMeshFile(file, undefined, controller.signal, workspaceId);
          if (!isCurrentUpload()) return;
          let attached = false;
          setNodes((nds) => {
            if (!isCurrentUpload()) return nds;
            const next = nds.map((n): WorkflowFlowNode => {
              if (n.id !== nodeId) return n;
              attached = true;
              return {
                ...n,
                data: {
                  ...n.data,
                  inputBindings: {
                    file_id: res.file_id,
                    ...(res.asset_id ? { asset_id: res.asset_id } : {}),
                  },
                  inputLabel: file.name,
                  fileMeta: { name: file.name, size: file.size, ext: ext.toUpperCase() },
                  previewUrl: res.thumbnail_url || undefined,
                  status: 'idle',
                  hasError: false,
                  errorMessage: undefined,
                },
              };
            });
            return next;
          });
          if (attached && isCurrentUpload()) toast.success(`Uploaded ${file.name}`);
        }
        if (isCurrentUpload()) setIsDirty(true);
      } catch (err) {
        if (isCurrentUpload()) {
          setNodes((nds) =>
            nds.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, status: 'idle' } } : n)),
          );
          toast.error(err instanceof Error ? err.message : 'Upload failed.');
        }
      } finally {
        if (uploadAbortControllersRef.current.get(nodeId) === controller) {
          uploadAbortControllersRef.current.delete(nodeId);
        }
        activeUploadCountRef.current -= 1;
        setIsUploadingInput(activeUploadCountRef.current > 0);
      }
    },
    [setNodes, ensureWorkspace, invalidateNodeUpload, revokeUnusedBlobUrls],
  );

  const handleSave = useCallback(async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const canonical = toCanonicalWorkflowJson(workflowName, nodes, edges, getViewport()) as unknown as Record<string, any>;
      if (workflowId) {
        const res = await getApiClient().updateWorkflow(workflowId, {
          name: workflowName.trim() || 'Untitled Workflow',
          expected_revision: revision,
          definition: canonical,
        });
        setRevision(res.workflow.current_revision);
        setIsDirty(false);
        toast.success(`Saved revision v${res.workflow.current_revision}`);
      } else {
        const res = await getApiClient().createWorkflow({
          name: workflowName.trim() || 'Untitled Workflow',
          workspace_id: currentWorkspaceId || undefined,
          definition: canonical,
        });
        setWorkflowId(res.workflow.workflow_id);
        setRevision(res.workflow.current_revision);
        setIsDirty(false);
        toast.success(`Saved workflow (${res.workflow.workflow_id})`);
      }
    } catch (err: any) {
      if (err?.status === 409) {
        toast.error('Revision conflict: this workflow was updated elsewhere. Reload before saving.');
      } else {
        const detail = err?.response?.detail;
        toast.error(detail?.message || (typeof detail === 'string' ? detail : err?.message) || 'Failed to save workflow.');
      }
    } finally {
      setIsSaving(false);
    }
  }, [isSaving, workflowName, nodes, edges, getViewport, workflowId, revision, currentWorkspaceId]);

  const handleOpenLoadModal = useCallback(async () => {
    setLoadModalOpen(true);
    setIsLoadingList(true);
    try {
      const res = await getApiClient().listWorkflows();
      setSavedWorkflows(Array.isArray(res.workflows) ? res.workflows : []);
    } catch {
      toast.error('Failed to load saved workflows.');
    } finally {
      setIsLoadingList(false);
    }
  }, []);

  const handleLoadWorkflow = useCallback(
    (wf: any) => {
      nodesRef.current.forEach((node) => invalidateNodeUpload(node.id));
      const hydrated = fromCanonicalWorkflowJson(wf.definition || {}, catalog);
      revokeUnusedBlobUrls(nodesRef.current, hydrated.nodes);
      nextIdRef.current = Math.max(
        nextIdRef.current,
        ...hydrated.nodes.map((n) => Number(n.id.split('-').pop()) || 0),
      );
      setWorkflowId(wf.workflow_id);
      setRevision(Number(wf.current_revision || 1));
      setWorkflowName(wf.name || hydrated.name);
      setNodes(hydrated.nodes);
      setEdges(hydrated.edges);
      setActiveRun(null);
      setRunAttempts([]);
      setDiagnostics([]);
      setIsDirty(false);
      setSelectedNodeId(null);
      setLoadModalOpen(false);
      requestAnimationFrame(() => {
        void setViewport(hydrated.viewport, { duration: 200 });
      });
      toast.success(`Loaded "${wf.name}" (v${wf.current_revision})`);
    },
    [catalog, setNodes, setEdges, setViewport, revokeUnusedBlobUrls, invalidateNodeUpload],
  );

  const handleDeleteSavedWorkflow = useCallback(async (id: string) => {
    try {
      await getApiClient().deleteWorkflow(id);
      setSavedWorkflows((list) => list.filter((w) => w.workflow_id !== id));
      if (workflowId === id) {
        setWorkflowId(null);
        setRevision(1);
      }
      toast.success('Workflow deleted.');
    } catch {
      toast.error('Failed to delete workflow.');
    }
  }, [workflowId]);

  const handleImportJsonFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as Record<string, any>;
        const res = await getApiClient().importWorkflow(parsed);
        const hydrated = fromCanonicalWorkflowJson(res.definition, catalog);
        nodesRef.current.forEach((node) => invalidateNodeUpload(node.id));
        revokeUnusedBlobUrls(nodesRef.current, hydrated.nodes);
        nextIdRef.current = Math.max(
          nextIdRef.current,
          ...hydrated.nodes.map((n) => Number(n.id.split('-').pop()) || 0),
        );
        setWorkflowId(null);
        setRevision(1);
        setWorkflowName(hydrated.name);
        setNodes(hydrated.nodes);
        setEdges(hydrated.edges);
        setActiveRun(null);
        setRunAttempts([]);
        setDiagnostics([]);
        setIsDirty(true);
        setSelectedNodeId(null);
        requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }));
        toast.success(`Imported "${hydrated.name}"`);
      } catch (err: any) {
        const detail = err?.response?.detail;
        toast.error(detail?.message || (typeof detail === 'string' ? detail : err?.message) || 'Invalid workflow JSON file.');
      }
    },
    [catalog, setNodes, setEdges, fitView, revokeUnusedBlobUrls, invalidateNodeUpload],
  );

  const handleExportJson = useCallback(async () => {
    try {
      const payload =
        workflowId && !isDirty
          ? await getApiClient().exportWorkflow(workflowId)
          : toCanonicalWorkflowJson(workflowName, nodes, edges, getViewport());
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const slug = (workflowName.trim() || 'workflow').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
      a.download = `${slug}.workflow.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Failed to export workflow JSON.');
    }
  }, [workflowId, isDirty, workflowName, nodes, edges, getViewport]);

  const clearCanvasRunState = useCallback(() => {
    setNodes((nds) =>
      nds.map((n) => ({
        ...n,
        data: {
          ...n.data,
          status: 'idle',
          hasError: false,
          errorMessage: undefined,
          outputAssetId: undefined,
          previewUrl: n.data.nodeType === 'output_mesh' ? undefined : n.data.previewUrl,
        },
      })),
    );
  }, [setNodes]);

  const handleRunError = useCallback(
    (err: any, fallbackMessage: string) => {
      const detail = err?.response?.detail;
      if (Array.isArray(detail?.diagnostics)) {
        applyValidationDiagnostics(
          detail.diagnostics.map((d: any) => ({
            id: d.id,
            severity: d.severity,
            nodeId: d.node_id ?? undefined,
            portId: d.port_id ?? undefined,
            message: d.message,
          })),
        );
      } else {
        toast.error(detail?.message || (typeof detail === 'string' ? detail : err?.message) || fallbackMessage);
      }
    },
    [applyValidationDiagnostics],
  );

  const handleRun = useCallback(async () => {
    if (isSubmittingRunRef.current) return;
    if (isUploadingInput) {
      toast.error('Wait for the workflow input upload to finish before running.');
      return;
    }
    isSubmittingRunRef.current = true;
    try {
      const workspaceId = await ensureWorkspace();
      const canonical = toCanonicalWorkflowJson(workflowName, nodes, edges, getViewport()) as unknown as Record<string, any>;
      const res = await getApiClient().startWorkflowRun({
        workspace_id: workspaceId,
        workflow_id: workflowId,
        definition: canonical,
        runtime_inputs: buildRuntimeInputs(),
        idempotency_key: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `run_${Date.now()}`,
        require_model_weights: true,
      });
      clearCanvasRunState();
      setActiveRun(res.run);
      setRunAttempts(res.attempts || []);
      setRunProgress({ status: 'running', progress: 0, currentNode: undefined });
      setDrawerOpen(true);
      setDrawerTab('execution');
      toast.success(`Started run ${res.run.run_id}`);
    } catch (err: any) {
      handleRunError(err, 'Failed to start workflow run.');
    } finally {
      isSubmittingRunRef.current = false;
    }
  }, [isUploadingInput, ensureWorkspace, workflowName, nodes, edges, getViewport, workflowId, buildRuntimeInputs, clearCanvasRunState, handleRunError]);

  const handleCancelRun = useCallback(async () => {
    if (!activeRun?.run_id || isMutatingRunRef.current) return;
    isMutatingRunRef.current = true;
    setIsMutatingRun(true);
    try {
      const res = await getApiClient().cancelWorkflowRun(activeRun.run_id);
      setActiveRun(res.run);
      setRunProgress({ status: 'cancelled', progress: 0, currentNode: undefined });
      toast.info('Cancellation requested.');
    } catch {
      toast.error('Failed to cancel workflow run.');
    } finally {
      isMutatingRunRef.current = false;
      setIsMutatingRun(false);
    }
  }, [activeRun?.run_id]);

  const handleRetryRun = useCallback(async () => {
    if (!activeRun?.run_id || isMutatingRunRef.current) return;
    isMutatingRunRef.current = true;
    setIsMutatingRun(true);
    try {
      const res = await getApiClient().retryWorkflowRun(activeRun.run_id);
      clearCanvasRunState();
      setActiveRun(res.run);
      setRunAttempts(res.attempts || []);
      setDrawerOpen(true);
      setDrawerTab('execution');
      toast.success(`Retrying as ${res.run.run_id}`);
    } catch (err: any) {
      handleRunError(err, 'Failed to retry workflow run.');
    } finally {
      isMutatingRunRef.current = false;
      setIsMutatingRun(false);
    }
  }, [activeRun?.run_id, clearCanvasRunState, handleRunError]);

  const handleNewWorkflow = useCallback(() => {
    const freshNodes = createInitialNodes(catalogRef.current);
    revokeUnusedBlobUrls(nodesRef.current, freshNodes);
    nextIdRef.current = 3;
    setWorkflowId(null);
    setRevision(1);
    setWorkflowName('Untitled Workflow');
    setNodes(freshNodes);
    setEdges(INITIAL_EDGES);
    setActiveRun(null);
    setRunAttempts([]);
    setDiagnostics([]);
    setSelectedNodeId(null);
    setIsDirty(false);
    requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }));
  }, [revokeUnusedBlobUrls, setNodes, setEdges, fitView]);

// Layout constants (module-level to avoid reallocation)
const LAYER_SPACING_X = 340;
const NODE_SPACING_Y = 180;
const START_X = 80;
const START_Y = 120;

  // Auto-layout using topological sort + layered layout (Sugiyama-style)
  // Only repositions nodes that appear "unpositioned" (at default origin or overlapping)
  const handleAutoLayout = useCallback((options?: { onlyUnpositioned?: boolean }) => {
    const currentNodes = nodesRef.current;
    const currentEdges = edgesRef.current;
    if (currentNodes.length === 0) return;

    // Build adjacency and reverse adjacency
    const adj = new Map<string, string[]>();
    const radj = new Map<string, string[]>();

    for (const n of currentNodes) {
      adj.set(n.id, []);
      radj.set(n.id, []);
    }
    for (const e of currentEdges) {
      const src = adj.get(e.source) ?? [];
      src.push(e.target);
      adj.set(e.source, src);
      const tgt = radj.get(e.target) ?? [];
      tgt.push(e.source);
      radj.set(e.target, tgt);
    }

    // Find all roots (nodes with no incoming edges)
    const roots = currentNodes.filter(n => (radj.get(n.id) ?? []).length === 0);
    if (roots.length === 0 && currentNodes.length > 0) {
      roots.push(currentNodes[0]);
    }

    // Topological sort (Kahn's algorithm) to get execution order
    const indegree = new Map<string, number>();
    for (const n of currentNodes) indegree.set(n.id, (radj.get(n.id) ?? []).length);
    const queue = [...roots.map(r => r.id)];
    const topoOrder: string[] = [];
    const visited = new Set<string>();

    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      topoOrder.push(id);
      for (const neighbor of adj.get(id) ?? []) {
        const deg = (indegree.get(neighbor) ?? 1) - 1;
        indegree.set(neighbor, deg);
        if (deg === 0) queue.push(neighbor);
      }
    }
    // Add any remaining nodes not in topo order (cycles, disconnected)
    for (const n of currentNodes) {
      if (!visited.has(n.id)) {
        topoOrder.push(n.id);
        visited.add(n.id);
      }
    }

    // Assign layers: longest path from any root
    const layer = new Map<string, number>();
    for (const id of topoOrder) {
      const preds = radj.get(id) ?? [];
      let maxPredLayer = -1;
      for (const p of preds) {
        const pl = layer.get(p);
        if (pl !== undefined && pl > maxPredLayer) maxPredLayer = pl;
      }
      layer.set(id, maxPredLayer + 1);
    }

    // Group nodes by layer
    const layers = new Map<number, string[]>();
    for (const [id, l] of layer) {
      const arr = layers.get(l) ?? [];
      arr.push(id);
      layers.set(l, arr);
    }

    // Determine which nodes to reposition
    const shouldReposition = (node: WorkflowFlowNode) => {
      if (!options?.onlyUnpositioned) return true;
      // Consider unpositioned if at default origin (0,0) or overlapping with another node
      const isAtOrigin = node.position.x === 0 && node.position.y === 0;
      const isOverlapping = currentNodes.some(
        other => other.id !== node.id &&
          Math.abs(other.position.x - node.position.x) < 300 &&
          Math.abs(other.position.y - node.position.y) < 150
      );
      return isAtOrigin || isOverlapping;
    };

    // Position nodes: center each layer vertically
    const newPositions = new Map<string, { x: number; y: number }>();
    for (const [l, layerNodes] of layers) {
      const x = START_X + l * LAYER_SPACING_X;
      const totalHeight = (layerNodes.length - 1) * NODE_SPACING_Y;
      const startY = START_Y - totalHeight / 2;
      for (let i = 0; i < layerNodes.length; i++) {
        const id = layerNodes[i];
        newPositions.set(id, { x, y: startY + i * NODE_SPACING_Y });
      }
    }

    // Apply new positions (only to nodes that should be repositioned)
    setNodes(nds => nds.map(n => {
      if (!shouldReposition(n)) return n;
      const pos = newPositions.get(n.id);
      return pos ? { ...n, position: pos } : n;
    }));
    setIsDirty(true);

    // Fit view after layout
    requestAnimationFrame(() => fitView({ padding: 0.3, duration: 400 }));
  }, [fitView]);

  const focusNode = useCallback(
    (nodeId: string) => {
      setSelectedNodeId(nodeId);
      setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === nodeId })));
      requestAnimationFrame(() => fitView({ nodes: [{ id: nodeId }], duration: 250, padding: 0.45 }));
    },
    [setNodes, fitView],
  );

  const miniMapNodeColor = useCallback((node: WorkflowFlowNode) => {
    const d = node.data;
    if (d?.hasError || d?.status === 'failed') return resolveCssColor('var(--status-error)');
    if (d?.status === 'running' || d?.status === 'uploading') return resolveCssColor('var(--workflow-status-running)');
    if (d?.status === 'completed') return resolveCssColor('var(--status-success-light)');
    const isMedia = d?.nodeType === 'image_input' || d?.nodeType === 'mesh_input';
    const isBound = Boolean(d?.inputBindings?.asset_id || d?.inputBindings?.file_id);
    const isEmptyPrompt =
      d?.nodeType === 'text_input' && !String(d?.parameters?.prompt || '').trim();
    if ((isMedia && !isBound) || isEmptyPrompt) return resolveCssColor('var(--status-warning)');
    return node.selected ? resolveCssColor('var(--workflow-status-selected)') : resolveCssColor('hsl(var(--surface-3))');
  }, []);

  const isRunActive = activeRun?.status === 'queued' || activeRun?.status === 'running';

  const handleOpenAssetInViewport = useCallback(
    async (assetId: string) => {
      const findMatch = () =>
        assetsRef.current.find(
          (a) =>
            a.asset_id === assetId ||
            a.id === assetId ||
            a.id === `hist_${assetId}` ||
            a.id === `local_${assetId}`,
        );
      let matched = findMatch();
      if (!matched) {
        await refreshAssets().catch(() => {});
        matched = findMatch();
      }
      if (matched) {
        setCurrentAsset(matched);
      } else {
        const encodedId = encodeURIComponent(assetId);
        setCurrentAsset(
          normalizeModelAsset({
            id: assetId,
            asset_id: assetId,
            name: assetId,
            category: 'mesh',
            format: 'GLB',
            modelUrl: `/api/v1/system/jobs/${encodedId}/download?artifact_format=glb`,
            thumbnail: `/api/v1/system/jobs/${encodedId}/thumbnail`,
            workspace_id: currentWorkspaceId || undefined,
          }),
        );
      }
      navigateToMain('workspace');
    },
    [currentWorkspaceId, navigateToMain, refreshAssets, setCurrentAsset],
  );

  const handleNodesChange = useCallback(
    (changes: Parameters<typeof onNodesChange>[0]) => {
      const removedIds = new Set(changes.filter((c) => c.type === 'remove').map((c) => c.id));
      if (removedIds.size > 0) {
        removedIds.forEach(invalidateNodeUpload);
        const removed = nodesRef.current.filter((n) => removedIds.has(n.id));
        const remaining = nodesRef.current.filter((n) => !removedIds.has(n.id));
        revokeUnusedBlobUrls(removed, remaining);
      }
      onNodesChange(changes);
      if (changes.some((c) => c.type === 'position' || c.type === 'remove')) setIsDirty(true);
      // Invalidate connection validation cache when nodes change
      clearValidTargetsCache();
    },
    [onNodesChange, revokeUnusedBlobUrls, clearValidTargetsCache, invalidateNodeUpload],
  );

  const handleEdgesChange = useCallback(
    (changes: Parameters<typeof onEdgesChange>[0]) => {
      onEdgesChange(changes);
      if (changes.some((c) => c.type === 'remove')) setIsDirty(true);
      // Invalidate connection validation cache when edges change
      clearValidTargetsCache();
    },
    [onEdgesChange, clearValidTargetsCache],
  );

  // Handle edge deletion via keyboard (Delete/Backspace on selected edge)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (selectedEdgeId && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        setEdges((eds) => eds.filter((edge) => edge.id !== selectedEdgeId));
        setSelectedEdgeId(null);
        setIsDirty(true);
      }
      // Let open Radix popovers/dialogs consume Escape before clearing canvas selection.
      const target = e.target;
      const escapeHandledByOverlay = target instanceof Element &&
        Boolean(target.closest('[data-radix-popper-content-wrapper], [role="dialog"]'));
      if (e.key === 'Escape' && !e.defaultPrevented && !escapeHandledByOverlay) {
        setSelectedEdgeId(null);
        setSelectedNodeId(null);
        setNodes((nds) => nds.map((node) => node.selected ? { ...node, selected: false } : node));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedEdgeId, setEdges, setIsDirty, setNodes]);

  const handleSelectionChange = useCallback(({ nodes: selNodes }: { nodes: WorkflowFlowNode[] }) => {
    const nextId = selNodes[0]?.id ?? null;
    setSelectedNodeId((prev) => (prev === nextId ? prev : nextId));
  }, []);

  const nodeActions = useMemo(
    () => ({
      catalog,
      onDuplicate: handleDuplicateNode,
      onDelete: handleDeleteNode,
      onUploadFile: uploadNodeInputFile,
      onClearInput: clearNodeInput,
      onOpenAssetInViewport: handleOpenAssetInViewport,
      connectionValidation,
    }),
    [catalog, handleDuplicateNode, handleDeleteNode, uploadNodeInputFile, clearNodeInput, handleOpenAssetInViewport, connectionValidation],
  );

  return (
    <WorkflowNodeActionsContext.Provider value={nodeActions}>
    <div className="flex flex-col h-full w-full bg-[hsl(var(--surface-0))] text-[hsl(var(--foreground))] overflow-hidden">
      {/* A. Top Workflow Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <input
            type="text"
            aria-label="Workflow name"
            value={workflowName}
            onChange={(e) => {
              setWorkflowName(e.target.value);
              setIsDirty(true);
            }}
            className="h-8 px-2.5 rounded-lg text-xs font-semibold bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] w-44 sm:w-56"
          />
          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))]">
            {isDirty ? 'Unsaved draft' : workflowId ? `Saved v${revision}` : 'New draft'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => {
              setMobilePaletteOpen((o) => !o);
              setMobileInspectorOpen(false);
            }}
            aria-label="Toggle node library"
            aria-expanded={mobilePaletteOpen}
            className="sm:hidden h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer"
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              setMobileInspectorOpen((o) => !o);
              setMobilePaletteOpen(false);
            }}
            aria-label="Toggle node inspector"
            aria-expanded={mobileInspectorOpen}
            className="lg:hidden h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleNewWorkflow}
            aria-label="New workflow"
            className="h-8 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer"
          >
            <FilePlus2 className="w-3.5 h-3.5" /> New
          </button>

          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSave()}
            className="h-8 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer disabled:opacity-55"
          >
            {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save
          </button>

          <button
            type="button"
            onClick={() => void handleOpenLoadModal()}
            className="h-8 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" /> Load
          </button>

          <input
            ref={importJsonInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleImportJsonFile(file);
            }}
          />
          <button
            type="button"
            onClick={() => importJsonInputRef.current?.click()}
            className="h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" /> Import
          </button>

          <button
            type="button"
            onClick={() => void handleExportJson()}
            className="h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Export
          </button>

          <button
            type="button"
            onClick={() => void handleValidate()}
            className="h-8 px-2.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
          >
            <HugeiconsIcon icon={ShieldCheck} size={14} /> Validate
          </button>

          <button
            type="button"
            onClick={() => fitView({ padding: 0.2, duration: 250 })}
            aria-label="Fit graph to view"
            className="h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>

          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleAutoLayout({ onlyUnpositioned: autoLayoutOnlyUnpositioned })}
              aria-label="Auto-layout graph"
              disabled={nodes.length === 0}
              className="h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
            >
              <HugeiconsIcon icon={Layout} size={14} />
            </button>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))] cursor-pointer">
              <input
                type="checkbox"
                checked={autoLayoutOnlyUnpositioned}
                onChange={(e) => setAutoLayoutOnlyUnpositioned(e.target.checked)}
                className="w-3 h-3 rounded border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] accent-[hsl(var(--primary))]"
              />
              <span>Only unpositioned</span>
            </label>
          </div>

          {isRunActive ? (
            <button
              type="button"
              disabled={isMutatingRun}
              onClick={() => void handleCancelRun()}
              className="h-8 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 bg-[hsl(var(--destructive))] text-white cursor-pointer disabled:opacity-55"
            >
              <Square className="w-3 h-3 fill-current" /> Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRun()}
              className="studio-cta-primary h-8 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <HugeiconsIcon icon={Play} size={13} /> Run
            </button>
          )}
        </div>
      </header>

      {/* Main 3-column body */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* B. Left Node Library / Palette */}
        <aside
          aria-label="Node library"
          className={`w-60 shrink-0 border-r border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] flex-col min-h-0 ${
            mobilePaletteOpen
              ? 'flex absolute inset-y-0 left-0 z-30 shadow-2xl sm:static sm:shadow-none'
              : 'hidden sm:flex'
          }`}
        >
          <div className="p-2.5 border-b border-[hsl(var(--border))] flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search nodes"
                placeholder="Search nodes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-8 pl-8 pr-2.5 rounded-lg text-xs bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
              />
            </div>
            <button
              type="button"
              aria-label="Close node library"
              onClick={() => setMobilePaletteOpen(false)}
              className="sm:hidden p-1.5 rounded-lg text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
            {CATEGORY_ORDER.map((category) => {
              const items = filteredCatalog.filter((c) => c.category === category);
              if (items.length === 0) return null;
              return (
                <section key={category} className="space-y-1.5">
                  <h3 className="text-[11px] font-semibold text-[hsl(var(--muted-foreground))] px-1">
                    {CATEGORY_LABELS[category]}
                  </h3>
                  <div className="space-y-1.5">
                    {items.map((entry) => (
                      <div
                        key={entry.nodeType}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('application/formesh-node-type', entry.nodeType);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        className="group rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] hover:border-border p-2.5 space-y-1.5 cursor-grab active:cursor-grabbing"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[hsl(var(--foreground))]">
                            {entry.label}
                          </span>
                          <button
                            type="button"
                            aria-label={`Add ${entry.label} node`}
                            onClick={() => addNodeFromCatalog(entry)}
                            className="p-1 rounded-md bg-[hsl(var(--surface-3))] hover:bg-[hsl(var(--primary))] hover:text-[hsl(var(--primary-foreground))] text-[hsl(var(--foreground))] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                        <p className="text-[11px] leading-snug text-[hsl(var(--muted-foreground))]">
                          {entry.description}
                        </p>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {entry.inputs.map((p) => (
                            <span
                              key={`in-${p.id}`}
                              className="px-1.5 py-0.5 rounded text-[9.5px] font-mono bg-[hsl(var(--surface-1))] border border-[hsl(var(--border))]"
                              style={{ color: PORT_TYPE_META[p.dataType].color }}
                            >
                              in:{p.dataType}
                            </span>
                          ))}
                          {entry.outputs.map((p) => (
                            <span
                              key={`out-${p.id}`}
                              className="px-1.5 py-0.5 rounded text-[9.5px] font-mono bg-[hsl(var(--surface-1))] border border-[hsl(var(--border))]"
                              style={{ color: PORT_TYPE_META[p.dataType].color }}
                            >
                              out:{p.dataType}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </aside>

        {/* C. Central React Flow Canvas + E. Bottom Drawer */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div
            className="flex-1 min-h-0 relative formesh-workflow-canvas"
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
            }}
            onDrop={onDrop}
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={handleNodesChange}
              onEdgesChange={handleEdgesChange}
              onConnect={onConnect}
              onConnectStart={onConnectStart}
              onEdgeClick={(e, edge) => {
                e.stopPropagation();
                setSelectedEdgeId(prev => prev === edge.id ? null : edge.id);
              }}
              onPaneClick={() => {
                setSelectedEdgeId(null);
                setSelectedNodeId(null);
              }}
              onConnectEnd={onConnectEnd}
              isValidConnection={isValidConnection}
              connectionMode={ConnectionMode.Loose}
              onSelectionChange={handleSelectionChange}
              fitView
              onlyRenderVisibleElements
              deleteKeyCode={DELETE_KEY_CODES}
              colorMode="dark"
              proOptions={PRO_OPTIONS}
              connectionLineType={ConnectionLineType.Bezier}
              connectionLineStyle={{
                stroke: 'hsl(var(--primary))',
                strokeWidth: 2,
                strokeDasharray: '8 4',
              }}
            >
              <Background gap={20} size={1} color="hsl(var(--border))" />
              <Controls showInteractive={false} />
              <MiniMap
                className="!hidden sm:!block"
                pannable
                zoomable
                nodeBorderRadius={6}
                nodeColor={miniMapNodeColor}
                maskColor="var(--overlay-black-55)"
              />
            </ReactFlow>
          </div>

          {/* Progress Bar - Bottom left of workflow panel */}
          {runProgress.status !== 'idle' && (
            <div
              className="absolute bottom-0 left-0 right-0 h-1.5 bg-[hsl(var(--border))] transition-all duration-300 ease-out z-10"
              role="progressbar"
              aria-valuenow={runProgress.progress}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={runProgress.status === 'running' ? `Workflow executing: ${runProgress.progress}%` :
                           runProgress.status === 'completed' ? 'Workflow completed' :
                           runProgress.status === 'failed' ? 'Workflow failed' :
                           'Workflow cancelled'}
            >
              <div
                className="h-full rounded-none transition-all duration-300 ease-out"
                style={{
                  width: `${runProgress.progress}%`,
                  backgroundColor:
                    runProgress.status === 'running' ? 'hsl(var(--primary))' :
                    runProgress.status === 'completed' ? 'hsl(var(--primary))' :
                    runProgress.status === 'failed' ? 'hsl(var(--destructive))' :
                    'hsl(var(--muted-foreground))',
                }}
              />
              {runProgress.status === 'running' && runProgress.currentNode && (
                <div className="absolute right-2 top-[-20px] text-[10px] font-mono text-[hsl(var(--muted-foreground))] whitespace-nowrap bg-[hsl(var(--surface-1))] px-1.5 py-0.5 rounded border border-[hsl(var(--border))]">
                  {runProgress.currentNode}
                </div>
              )}
            </div>
          )}

          {/* E. Bottom Execution / Validation Drawer */}
          <section
            aria-label="Validation and execution drawer"
            className="border-t border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] shrink-0"
          >
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[hsl(var(--border))]/70 overflow-x-auto">
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setDrawerOpen((o) => !o)}
                  aria-expanded={drawerOpen}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[hsl(var(--foreground))] whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                >
                  <HugeiconsIcon icon={drawerOpen ? ChevronDown : ChevronRight} size={14} />
                  Diagnostics
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerTab('validation');
                      setDrawerOpen(true);
                    }}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                      drawerTab === 'validation'
                        ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))]'
                        : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]'
                    }`}
                  >
                    Validation ({diagnostics.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerTab('execution');
                      setDrawerOpen(true);
                    }}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                      drawerTab === 'execution'
                        ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))]'
                        : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]'
                    }`}
                  >
                    Execution {activeRun ? `(${activeRun.status})` : ''}
                  </button>
                </div>
              </div>
              <span className="text-[11px] font-mono text-[hsl(var(--muted-foreground))] whitespace-nowrap shrink-0">
                {nodes.length} {nodes.length === 1 ? 'node' : 'nodes'} · {edges.length} {edges.length === 1 ? 'edge' : 'edges'}
              </span>
            </div>

            {drawerOpen && (
              <div className="h-32 overflow-y-auto p-2.5 text-xs space-y-1.5">
                {drawerTab === 'validation' ? (
                  diagnostics.length === 0 ? (
                    <p className="text-[hsl(var(--muted-foreground))]">
                      Click Validate to check DAG connections, required ports, and model readiness.
                    </p>
                  ) : (
                    diagnostics.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => d.nodeId && focusNode(d.nodeId)}
                        className="w-full text-left flex items-start gap-2 px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] cursor-pointer"
                      >
                        <HugeiconsIcon
                          icon={AlertCircle}
                          size={14}
                          className={
                            d.severity === 'error'
                              ? 'text-[hsl(var(--destructive))] mt-0.5 shrink-0'
                              : 'text-[hsl(var(--primary))] mt-0.5 shrink-0'
                          }
                        />
                        <span className="text-[hsl(var(--foreground))]">{d.message}</span>
                      </button>
                    ))
                  )
                ) : !activeRun ? (
                  <p className="text-[hsl(var(--muted-foreground))]">
                    Click Run to execute this workflow sequentially via the scheduler and track per-node attempts, operations, jobs, and output assets.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))]">
                      <div className="flex items-center gap-2 min-w-0 font-mono text-[11px]">
                        <span className="text-[hsl(var(--foreground))]">{activeRun.run_id}</span>
                        <span className="text-[hsl(var(--muted-foreground))] uppercase">{activeRun.status}</span>
                      </div>
                      {(activeRun.status === 'failed' || activeRun.status === 'cancelled' || activeRun.status === 'interrupted') && (
                        <button
                          type="button"
                          disabled={isMutatingRun}
                          onClick={() => void handleRetryRun()}
                          className="px-2 py-0.5 rounded bg-[hsl(var(--surface-3))] hover:bg-white/15 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-55"
                        >
                          <RotateCcw className="w-3 h-3" /> Retry
                        </button>
                      )}
                    </div>
                    {runAttempts.map((att) => (
                      <button
                        key={att.attempt_id}
                        type="button"
                        onClick={() => focusNode(att.node_id)}
                        className="w-full text-left flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] cursor-pointer"
                      >
                        <span className="font-medium text-[hsl(var(--foreground))]">
                          {att.node_id} ({att.node_type})
                        </span>
                        <span className="font-mono text-[10.5px] text-[hsl(var(--muted-foreground))]">
                          {[
                            att.status,
                            att.operation_id ? `op:${att.operation_id}` : null,
                            att.job_id ? `job:${att.job_id}` : null,
                            att.output_asset_id ? `asset:${att.output_asset_id}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* D. Right Node Inspector */}
        <aside
          aria-label="Node inspector"
          className={`formesh-workflow-inspector w-72 shrink-0 border-l border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] flex-col min-h-0 ${
            mobileInspectorOpen
              ? 'flex absolute inset-y-0 right-0 z-30 shadow-2xl lg:static lg:shadow-none'
              : 'hidden lg:flex'
          }`}
        >
          <div className="px-3 py-2.5 border-b border-[hsl(var(--border))] flex items-center justify-between">
            <h2 className="text-xs font-semibold text-[hsl(var(--foreground))]">Node Inspector</h2>
            <div className="flex items-center gap-1">
              {selectedNode && (
                <>
                  <button
                    type="button"
                    aria-label="Duplicate selected node"
                    onClick={() => handleDuplicateNode(selectedNode.id)}
                    className="p-1 rounded hover:bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Delete selected node"
                    onClick={() => handleDeleteNode(selectedNode.id)}
                    className="p-1 rounded hover:bg-[hsl(var(--destructive))]/20 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--destructive))] cursor-pointer"
                  >
                    <HugeiconsIcon icon={Trash2} size={14} />
                  </button>
                </>
              )}
              <button
                type="button"
                aria-label="Close node inspector"
                onClick={() => setMobileInspectorOpen(false)}
                className="lg:hidden p-1 rounded hover:bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
            {!selectedNode || !selectedSpec ? (
              <p className="text-[hsl(var(--muted-foreground))] leading-relaxed">
                Select a node on the canvas to configure its model, parameters, and input bindings.
              </p>
            ) : (
              <>
                <div className="space-y-0.5">
                  <div className="text-sm font-semibold text-[hsl(var(--foreground))]">
                    {selectedSpec.label}
                  </div>
                  <div className="text-[11px] font-mono text-[hsl(var(--muted-foreground))]">
                    {selectedSpec.nodeType} · v{selectedSpec.nodeVersion}
                  </div>
                  <p className="text-[11px] text-[hsl(var(--muted-foreground))] pt-1">
                    {selectedSpec.description}
                  </p>
                </div>

                {selectedNode.data.hasError && selectedNode.data.errorMessage && (
                  <div className="rounded-lg border border-[hsl(var(--destructive))]/60 bg-[hsl(var(--destructive))]/15 p-2 text-[11px] text-[hsl(var(--foreground))]">
                    {selectedNode.data.errorMessage}
                  </div>
                )}

                {selectedSpec.supportsModelSelection && selectedSpec.models && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                      Model
                    </span>
                    <Select.Root
                      value={selectedNode.data.modelId || ''}
                      onValueChange={(modelId) => {
                        const nextModel = selectedSpec.models?.find((m) => m.id === modelId);
                        if (!nextModel) return;
                        updateSelectedNodeData((prev) => ({
                          ...prev,
                          modelId: nextModel.id,
                          parameters: mergeSchemaDefaults(nextModel.default_parameters ?? {}, {}),
                        }));
                      }}
                    >
                      <Select.Trigger
                        aria-label="Model"
                        className="w-full h-8 inline-flex items-center justify-between gap-2 rounded-lg px-2 text-xs bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                      >
                        <Select.Value placeholder="Select model" />
                        <Select.Icon><HugeiconsIcon icon={ChevronDown} size={14} /></Select.Icon>
                      </Select.Trigger>
                      <Select.Portal>
                        <Select.Content
                          position="popper"
                          side="bottom"
                          align="start"
                          sideOffset={4}
                          className="z-[100] w-[200px] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] shadow-xl"
                        >
                          <Select.Viewport className="max-h-60 overflow-y-auto p-1">
                            {selectedSpec.models.map((m) => (
                              <Select.Item
                                key={m.id}
                                value={m.id}
                                disabled={!m.enabled || !m.ready}
                                className="relative flex min-h-8 select-none items-center rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[hsl(var(--surface-3))] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45"
                              >
                                <Select.ItemText>
                                  {m.name}
                                  {!m.enabled || !m.ready ? ` (Unavailable: ${m.unavailableReason || 'disabled'})` : ''}
                                </Select.ItemText>
                              </Select.Item>
                            ))}
                          </Select.Viewport>
                        </Select.Content>
                      </Select.Portal>
                    </Select.Root>
                  </label>
                )}

                {selectedModel && (
                  <ModelAdvancedParams
                    key={selectedNode.id}
                    modelDetails={selectedModel as ModelRuntimeDetails}
                    values={selectedNode.data.parameters}
                    useDefaultSkipKeys={false}
                    onChange={(path, value) =>
                      updateSelectedNodeData((prev) => ({
                        ...prev,
                        parameters: setPathValue(prev.parameters, path, value),
                      }))
                    }
                  />
                )}

                {selectedNode.data.nodeType === 'output_mesh' && (
                  <div className="space-y-2 pt-1 border-t border-[hsl(var(--border))]">
                    <label className="block space-y-1">
                      <span className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                        Output Label
                      </span>
                      <input
                        type="text"
                        value={String(selectedNode.data.parameters?.label ?? 'Final Output')}
                        onChange={(e) =>
                          updateSelectedNodeData((prev) => ({
                            ...prev,
                            parameters: { ...prev.parameters, label: e.target.value },
                          }))
                        }
                        placeholder="Final Output"
                        className="w-full h-8 rounded-lg px-2 text-xs bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                      />
                    </label>
                    {selectedNode.data.outputAssetId && (
                      <button
                        type="button"
                        onClick={() =>
                          selectedNode.data.outputAssetId &&
                          void handleOpenAssetInViewport(selectedNode.data.outputAssetId)
                        }
                        className="w-full h-8 rounded-lg px-2.5 text-xs font-semibold bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] inline-flex items-center justify-center gap-1.5 hover:opacity-90 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" /> Open Result in 3D Viewport
                      </button>
                    )}
                  </div>
                )}

                {selectedNode.data.nodeType !== 'output_mesh' && selectedNode.data.outputAssetId && (
                  <div className="space-y-1.5 pt-1 border-t border-[hsl(var(--border))]">
                    <div className="text-[10.5px] font-mono text-[hsl(var(--muted-foreground))] truncate">
                      Output Asset: {selectedNode.data.outputAssetId}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        selectedNode.data.outputAssetId &&
                        void handleOpenAssetInViewport(selectedNode.data.outputAssetId)
                      }
                      className="w-full h-7 rounded-lg px-2 text-[11px] font-medium bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3 h-3" /> Inspect in 3D Viewport
                    </button>
                  </div>
                )}

                {selectedNode.data.nodeType === 'text_input' && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                      Prompt Text
                    </span>
                    <textarea
                      rows={3}
                      value={String(selectedNode.data.parameters?.prompt ?? '')}
                      onChange={(e) =>
                        updateSelectedNodeData((prev) => ({
                          ...prev,
                          parameters: { ...prev.parameters, prompt: e.target.value },
                        }))
                      }
                      placeholder="Enter reusable text guidance..."
                      className="w-full rounded-lg p-2 text-xs bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                    />
                  </label>
                )}

                {(selectedNode.data.nodeType === 'image_input' ||
                  selectedNode.data.nodeType === 'mesh_input') && (
                  <div className="space-y-2.5 pt-1 border-t border-[hsl(var(--border))]">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                        {selectedNode.data.nodeType === 'image_input' ? 'Image Source' : 'Mesh Source'}
                      </span>
                      {(selectedNode.data.inputBindings?.asset_id || selectedNode.data.inputBindings?.file_id) && (
                        <button
                          type="button"
                          onClick={() => clearNodeInput(selectedNode.id)}
                          className="text-[10px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>

                    {selectedNode.data.previewUrl && (
                      <div className="rounded-lg overflow-hidden border border-[hsl(var(--border))] bg-[var(--panel-preview-bg)]">
                        <div className="h-32 w-full flex items-center justify-center bg-[radial-gradient(var(--overlay-white-07)_1px,transparent_1px)] [background-size:12px_12px] p-2">
                          <img
                            src={selectedNode.data.previewUrl}
                            alt={selectedNode.data.inputLabel || selectedNode.data.label}
                            className="max-h-full max-w-full object-contain rounded"
                          />
                        </div>
                      </div>
                    )}

                    {selectedNode.data.nodeType === 'mesh_input' && (
                      <label className="block space-y-1">
                        <span className="text-[10.5px] text-[hsl(var(--muted-foreground))]">
                          Workspace Asset
                        </span>
                        <Popover
                          open={assetPickerOpen}
                          onOpenChange={(open) => {
                            setAssetPickerOpen(open);
                            if (!open) setAssetSearchQuery('');
                          }}
                        >
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              role="combobox"
                              aria-label="Workspace Mesh"
                              aria-expanded={assetPickerOpen}
                              className="w-full h-8 rounded-lg px-2 text-xs inline-flex items-center justify-between gap-2 bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                            >
                              <span className="truncate">
                                {selectedWorkspaceAsset?.name || (assets.length === 0 ? 'No workspace meshes yet' : 'Select a workspace mesh...')}
                              </span>
                              <HugeiconsIcon icon={ChevronDown} size={14} className="shrink-0 text-[hsl(var(--muted-foreground))]" />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent
                            align="start"
                            className="w-[200px] max-w-[calc(100vw-2rem)] p-0 border-[hsl(var(--border))] bg-[hsl(var(--surface-2))]"
                          >
                            <Command shouldFilter={false} className="bg-transparent text-[hsl(var(--foreground))]">
                              <CommandInput
                                value={assetSearchQuery}
                                onValueChange={setAssetSearchQuery}
                                aria-label="Search workspace meshes"
                                placeholder="Search workspace meshes..."
                                className="h-9 text-xs"
                              />
                              <CommandList className="max-h-60">
                                {workspaceAssetMatches.items.length === 0 ? (
                                  <CommandEmpty>
                                    {assets.length === 0 ? 'No workspace meshes yet' : 'No matching workspace meshes'}
                                  </CommandEmpty>
                                ) : (
                                  workspaceAssetMatches.items.map((asset) => (
                                    <CommandItem
                                      key={asset.id}
                                      value={asset.id}
                                      onSelect={() => {
                                        updateSelectedNodeData((prev) => ({
                                          ...prev,
                                          inputBindings: {
                                            asset_id: asset.id,
                                            ...(asset.fileId ? { file_id: asset.fileId } : {}),
                                          },
                                          inputLabel: asset.name,
                                          fileMeta: { name: asset.name, ext: asset.format?.toUpperCase() },
                                          previewUrl: asset.thumbnail || undefined,
                                          status: 'idle',
                                        }));
                                        setAssetPickerOpen(false);
                                      }}
                                      className="text-xs data-[selected=true]:bg-[hsl(var(--surface-3))] data-[selected=true]:text-[hsl(var(--foreground))]"
                                    >
                                      <span className="truncate">{asset.name}</span>
                                      <span className="ml-auto shrink-0 text-[10px] text-[hsl(var(--muted-foreground))]">
                                        {asset.format?.toUpperCase() || 'MESH'}
                                      </span>
                                    </CommandItem>
                                  ))
                                )}
                              </CommandList>
                              {workspaceAssetMatches.hasMore && (
                                <div className="border-t border-[hsl(var(--border))] px-3 py-1.5 text-[10px] text-[hsl(var(--muted-foreground))]">
                                  Showing first 50 matches. Refine your search.
                                </div>
                              )}
                            </Command>
                          </PopoverContent>
                        </Popover>
                      </label>
                    )}

                    <input
                      ref={selectedNode.data.nodeType === 'image_input' ? imageUploadInputRef : meshUploadInputRef}
                      type="file"
                      accept={
                        selectedNode.data.nodeType === 'image_input'
                          ? 'image/png,image/jpeg,image/webp'
                          : '.glb,.gltf,.obj,.ply,.stl'
                      }
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void uploadNodeInputFile(selectedNode.id, file);
                      }}
                    />

                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'copy';
                        setInspectorDragOver(true);
                      }}
                      onDragLeave={() => setInspectorDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setInspectorDragOver(false);
                        const file = e.dataTransfer.files?.[0];
                        if (file) void uploadNodeInputFile(selectedNode.id, file);
                      }}
                      className={`rounded-lg border border-dashed p-3 text-center transition-colors ${
                        inspectorDragOver
                          ? 'border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10'
                          : 'border-[hsl(var(--border))] bg-[hsl(var(--surface-2))]/60'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isUploadingInput}
                        onClick={() =>
                          (selectedNode.data.nodeType === 'image_input'
                            ? imageUploadInputRef.current
                            : meshUploadInputRef.current
                          )?.click()
                        }
                        className="w-full inline-flex flex-col items-center justify-center gap-1 text-xs font-medium text-[hsl(var(--foreground))] cursor-pointer disabled:opacity-55"
                      >
                        {selectedNode.data.nodeType === 'image_input' ? (
                          <ImageIcon className="w-4 h-4 text-[hsl(var(--primary))]" />
                        ) : (
                          <Upload className="w-4 h-4 text-[var(--status-warning)]" />
                        )}
                        <span>
                          {isUploadingInput
                            ? 'Uploading...'
                            : inspectorDragOver
                              ? 'Drop file to bind'
                              : selectedNode.data.nodeType === 'image_input'
                                ? 'Drop image or click to upload'
                                : 'Drop mesh or click to upload'}
                        </span>
                        <span className="text-[10px] font-normal text-[hsl(var(--muted-foreground))]">
                          {selectedNode.data.nodeType === 'image_input' ? 'PNG, JPG, WEBP' : 'GLB, GLTF, OBJ, PLY, STL'}
                        </span>
                      </button>
                    </div>

                    {selectedNode.data.inputLabel && (
                      <div className="text-[10.5px] font-mono text-[hsl(var(--muted-foreground))] truncate">
                        Bound: {selectedNode.data.inputLabel}
                      </div>
                    )}
                  </div>
                )}

                {selectedSpec.inputs.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-[hsl(var(--border))]">
                    <span className="text-[11px] font-medium text-[hsl(var(--foreground))]">
                      Input Ports
                    </span>
                    {selectedSpec.inputs.map((port) => {
                      const isConnected = edges.some(
                        (e) => e.target === selectedNode.id && e.targetHandle === port.id,
                      );
                      return (
                        <div key={port.id} className="flex items-center justify-between text-[11px]">
                          <span className="text-[hsl(var(--foreground))]">
                            {port.label} ({port.dataType})
                          </span>
                          <span
                            className={
                              isConnected
                                ? 'text-[var(--status-success)]'
                                : port.required
                                  ? 'text-[hsl(var(--destructive))]'
                                  : 'text-[hsl(var(--muted-foreground))]'
                            }
                          >
                            {isConnected ? 'Connected' : port.required ? 'Required' : 'Optional'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
        {/* Load Saved Workflow Modal */}
        {loadModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Load saved workflow"
            onClick={(e) => {
              if (e.target === e.currentTarget) setLoadModalOpen(false);
            }}
            className="absolute inset-0 z-40 bg-black/65 flex items-center justify-center p-4"
          >
            <div className="w-full max-w-md rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-[hsl(var(--border))]">
                <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">Saved Workflows</h2>
                <button
                  type="button"
                  aria-label="Close saved workflows"
                  onClick={() => setLoadModalOpen(false)}
                  className="p-1 rounded hover:bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="max-h-80 overflow-y-auto p-3 space-y-2 text-xs">
                {isLoadingList ? (
                  <div role="status" aria-label="Loading workflows" className="space-y-2 py-1">
                    {Array.from({ length: 3 }, (_, index) => (
                      <div key={`workflow-skeleton-${index}`} className="flex items-center gap-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] p-2.5">
                        <Skeleton className="h-8 w-8 rounded-lg motion-reduce:animate-none" />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <Skeleton className="h-3 w-2/3 motion-reduce:animate-none" />
                          <Skeleton className="h-2.5 w-1/2 motion-reduce:animate-none" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : savedWorkflows.length === 0 ? (
                  <p className="text-center py-6 text-[hsl(var(--muted-foreground))]">
                    No saved workflows yet. Click Save to store the current graph.
                  </p>
                ) : (
                  savedWorkflows.map((wf) => (
                    <div
                      key={wf.workflow_id}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))]"
                    >
                      <button
                        type="button"
                        onClick={() => handleLoadWorkflow(wf)}
                        className="flex-1 text-left min-w-0 cursor-pointer"
                      >
                        <div className="font-semibold text-[hsl(var(--foreground))] truncate">{wf.name}</div>
                        <div className="text-[10.5px] font-mono text-[hsl(var(--muted-foreground))]">
                          {wf.workflow_id} · v{wf.current_revision}
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${wf.name}`}
                        onClick={() => void handleDeleteSavedWorkflow(wf.workflow_id)}
                        className="p-1.5 rounded hover:bg-[hsl(var(--destructive))]/20 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--destructive))] cursor-pointer"
                      >
                        <HugeiconsIcon icon={Trash2} size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
    </WorkflowNodeActionsContext.Provider>
  );
};

export const WorkflowEditorPage: React.FC = () => (
  <ReactFlowProvider>
    <WorkflowEditorInner />
  </ReactFlowProvider>
);
