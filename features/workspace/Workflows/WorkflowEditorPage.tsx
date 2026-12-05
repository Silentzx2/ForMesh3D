'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
} from '@xyflow/react';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Play,
  ShieldCheck,
  Trash2,
} from '@hugeicons/core-free-icons';
import { Copy, Download, FolderOpen, Image as ImageIcon, Maximize2, PanelLeft, Plus, Save, Search, SlidersHorizontal, Upload, X } from 'lucide-react';
import type { ModelRuntimeDetails } from '@/types/api';
import { getApiClient } from '@/services/apiClient';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { useWorkspace } from '../store/WorkspaceContext';
import { ModelAdvancedParams, setPathValue } from '../components/ModelAdvancedParams';
import { WorkflowNodeActionsContext, WorkflowNodeCard } from './WorkflowNodeCard';
import {
  CATEGORY_LABELS,
  findOpenNodePosition,
  getCatalogEntry,
  PORT_TYPE_META,
  STATIC_NODE_CATALOG,
  validateConnection,
  validateWorkflowGraph,
  type NodeCatalogEntry,
  type NodeCategory,
  type ValidationDiagnostic,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
} from './workflowCore';
import './workflow-canvas.css';

const NODE_TYPES: NodeTypes = {
  workflowNode: WorkflowNodeCard,
};

const CATEGORY_ORDER: NodeCategory[] = ['input', 'generation', 'mesh_processing'];

function createInitialNodes(): WorkflowFlowNode[] {
  const imageSpec = getCatalogEntry('image_input')!;
  const genSpec = getCatalogEntry('image_to_3d')!;
  const firstModel = genSpec.models?.find((m) => m.enabled && m.ready);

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
        parameters: { ...(firstModel?.default_parameters ?? {}) },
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
];

const DRAFT_STORAGE_KEY = 'formesh.workflow.draft.v1';

interface WorkflowDraftSnapshot {
  workflowName: string;
  nodes: WorkflowFlowNode[];
  edges: WorkflowFlowEdge[];
  isDirty: boolean;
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
  const { fitView, screenToFlowPosition } = useReactFlow();
  const { assets } = useWorkspace();
  const imageUploadInputRef = useRef<HTMLInputElement | null>(null);
  const meshUploadInputRef = useRef<HTMLInputElement | null>(null);
  const [isUploadingInput, setIsUploadingInput] = useState(false);
  const initialDraft = useMemo(() => loadWorkflowDraft(), []);
  const nextIdRef = useRef(
    Math.max(
      2,
      ...(initialDraft?.nodes ?? INITIAL_NODES).map((n) => Number(n.id.split('-').pop()) || 0),
    ),
  );

  const [workflowName, setWorkflowName] = useState(initialDraft?.workflowName ?? 'Untitled Workflow');
  const [isDirty, setIsDirty] = useState(initialDraft?.isDirty ?? false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<'validation' | 'execution'>('validation');
  const [diagnostics, setDiagnostics] = useState<ValidationDiagnostic[]>([]);
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [inspectorDragOver, setInspectorDragOver] = useState(false);

  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowFlowNode>(initialDraft?.nodes ?? INITIAL_NODES);
  const [edges, setEdges, onEdgesChange] = useEdgesState<WorkflowFlowEdge>(initialDraft?.edges ?? INITIAL_EDGES);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (!isDirty) {
        window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        return;
      }
      // Strip ephemeral blob: URLs so a full page refresh does not load dead object URLs
      const sanitizedNodes = nodes.map((n) =>
        n.data.previewUrl?.startsWith('blob:')
          ? { ...n, data: { ...n.data, previewUrl: undefined } }
          : n,
      );
      const snapshot: WorkflowDraftSnapshot = { workflowName, nodes: sanitizedNodes, edges, isDirty };
      window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota errors
    }
  }, [workflowName, nodes, edges, isDirty]);

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      setNodes((nds) => nds.filter((n) => n.id !== nodeId));
      setEdges((eds) => eds.filter((e) => e.source !== nodeId && e.target !== nodeId));
      setSelectedNodeId((curr) => (curr === nodeId ? null : curr));
      setIsDirty(true);
    },
    [setNodes, setEdges],
  );

  const handleDuplicateNode = useCallback(
    (nodeId: string) => {
      setNodes((nds) => {
        const orig = nds.find((n) => n.id === nodeId);
        if (!orig) return nds;
        const newId = `node-${orig.data.nodeType}-${++nextIdRef.current}`;
        const clone: WorkflowFlowNode = {
          ...orig,
          id: newId,
          selected: false,
          position: { x: orig.position.x + 40, y: orig.position.y + 40 },
          data: {
            ...orig.data,
            hasError: false,
            errorMessage: undefined,
            parameters: { ...orig.data.parameters },
            inputBindings: { ...orig.data.inputBindings },
          },
        };
        return [...nds, clone];
      });
      setIsDirty(true);
    },
    [setNodes],
  );

  const addNodeFromCatalog = useCallback(
    (entry: NodeCatalogEntry, position?: { x: number; y: number }) => {
      const firstReadyModel = entry.models?.find((m) => m.enabled && m.ready);
      const id = `node-${entry.nodeType}-${++nextIdRef.current}`;
      setNodes((nds) => {
        const newNode: WorkflowFlowNode = {
          id,
          type: 'workflowNode',
          position: position ?? findOpenNodePosition(nds),
          data: {
            nodeType: entry.nodeType,
            nodeVersion: entry.nodeVersion,
            label: entry.label,
            category: entry.category,
            modelId: firstReadyModel?.id,
            parameters: { ...(firstReadyModel?.default_parameters ?? entry.defaultParameters ?? {}) },
            inputBindings: {},
          },
        };
        return [...nds, newNode];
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

  const isValidConnection = useCallback(
    (conn: WorkflowFlowEdge | Connection) =>
      validateConnection(conn, nodes, edges, STATIC_NODE_CATALOG).valid,
    [nodes, edges],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      const check = validateConnection(conn, nodes, edges, STATIC_NODE_CATALOG);
      if (!check.valid) {
        toast.error(check.reason || 'Invalid connection.');
        return;
      }
      setEdges((eds) => addEdge(conn, eds));
      setIsDirty(true);
    },
    [nodes, edges, setEdges],
  );

  const onDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const nodeType = e.dataTransfer.getData('application/formesh-node-type');
      if (!nodeType) return;
      const entry = getCatalogEntry(nodeType);
      if (!entry) return;
      const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addNodeFromCatalog(entry, pos);
    },
    [screenToFlowPosition, addNodeFromCatalog],
  );

  const handleValidate = useCallback(() => {
    const results = validateWorkflowGraph(nodes, edges, STATIC_NODE_CATALOG);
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
      toast.success('Graph structure and port types are valid (Phase 1 local check).');
    } else if (errorCount > 0) {
      toast.error(`Found ${errorCount} validation ${errorCount === 1 ? 'issue' : 'issues'}.`);
    }
  }, [nodes, edges, setNodes]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );
  const selectedSpec = selectedNode ? getCatalogEntry(selectedNode.data.nodeType) : undefined;
  const selectedModel = selectedSpec?.models?.find((m) => m.id === selectedNode?.data.modelId);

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
    if (!q) return STATIC_NODE_CATALOG;
    return STATIC_NODE_CATALOG.filter(
      (n) =>
        n.label.toLowerCase().includes(q) ||
        n.description.toLowerCase().includes(q) ||
        n.nodeType.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  const clearNodeInput = useCallback(
    (nodeId: string) => {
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
    [setNodes],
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

      setIsUploadingInput(true);
      setNodes((nds) =>
        nds.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, status: 'uploading' } } : n)),
      );

      try {
        if (isImageNode) {
          const res = await getApiClient().uploadImageFile(file);
          const localPreview = URL.createObjectURL(file);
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
                  inputBindings: { file_id: res.file_id },
                  inputLabel: file.name,
                  fileMeta: { name: file.name, size: file.size, ext: ext.toUpperCase() },
                  previewUrl: localPreview,
                  status: 'idle',
                  hasError: false,
                  errorMessage: undefined,
                },
              };
            }),
          );
          toast.success(`Uploaded ${file.name}`);
        } else {
          const res = await getApiClient().uploadMeshFile(file);
          setNodes((nds) =>
            nds.map((n) =>
              n.id === nodeId
                ? {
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
                  }
                : n,
            ),
          );
          toast.success(`Uploaded ${file.name}`);
        }
        setIsDirty(true);
      } catch (err) {
        setNodes((nds) =>
          nds.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, status: 'idle' } } : n)),
        );
        toast.error(err instanceof Error ? err.message : 'Upload failed.');
      } finally {
        setIsUploadingInput(false);
      }
    },
    [setNodes],
  );

  const disabledPhase3Tip = 'Backend workflow API connects in Phase 3';

  const nodeActions = useMemo(
    () => ({
      onDuplicate: handleDuplicateNode,
      onDelete: handleDeleteNode,
      onUploadFile: uploadNodeInputFile,
      onClearInput: clearNodeInput,
    }),
    [handleDuplicateNode, handleDeleteNode, uploadNodeInputFile, clearNodeInput],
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
            {isDirty ? 'Unsaved draft' : 'Phase 1 UI'}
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

          <SimpleTooltip label={disabledPhase3Tip}>
            <button type="button" disabled className="h-8 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] opacity-55 cursor-not-allowed">
              <Save className="w-3.5 h-3.5" /> Save
            </button>
          </SimpleTooltip>
          <SimpleTooltip label={disabledPhase3Tip}>
            <button type="button" disabled className="h-8 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] opacity-55 cursor-not-allowed">
              <FolderOpen className="w-3.5 h-3.5" /> Load
            </button>
          </SimpleTooltip>
          <SimpleTooltip label={disabledPhase3Tip}>
            <button type="button" disabled className="h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] opacity-55 cursor-not-allowed">
              <Upload className="w-3.5 h-3.5" /> Import
            </button>
          </SimpleTooltip>
          <SimpleTooltip label={disabledPhase3Tip}>
            <button type="button" disabled className="h-8 px-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] opacity-55 cursor-not-allowed">
              <Download className="w-3.5 h-3.5" /> Export
            </button>
          </SimpleTooltip>

          <button
            type="button"
            onClick={handleValidate}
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

          <SimpleTooltip label={disabledPhase3Tip}>
            <button
              type="button"
              disabled
              className="studio-cta-primary h-8 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 opacity-55 cursor-not-allowed"
            >
              <HugeiconsIcon icon={Play} size={13} /> Run
            </button>
          </SimpleTooltip>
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
                        className="group rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] hover:border-white/25 p-2.5 space-y-1.5 cursor-grab active:cursor-grabbing"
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
              onNodesChange={(changes) => {
                onNodesChange(changes);
                if (changes.some((c) => c.type === 'position' || c.type === 'remove')) setIsDirty(true);
              }}
              onEdgesChange={(changes) => {
                onEdgesChange(changes);
                if (changes.some((c) => c.type === 'remove')) setIsDirty(true);
              }}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onSelectionChange={({ nodes: selNodes }) => {
                setSelectedNodeId(selNodes[0]?.id ?? null);
              }}
              fitView
              colorMode="dark"
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={20} size={1} color="hsl(var(--border))" />
              <Controls showInteractive={false} />
              <MiniMap
                className="!hidden sm:!block"
                pannable
                zoomable
                nodeBorderRadius={6}
                nodeColor={(node) => {
                  const d = node.data as WorkflowFlowNode['data'] | undefined;
                  if (d?.hasError || d?.status === 'failed') return '#ef4444';
                  if (d?.status === 'running' || d?.status === 'uploading') return '#facc15';
                  if (d?.status === 'completed') return '#34d399';
                  const isMedia = d?.nodeType === 'image_input' || d?.nodeType === 'mesh_input';
                  const isBound = Boolean(d?.inputBindings?.asset_id || d?.inputBindings?.file_id);
                  const isEmptyPrompt =
                    d?.nodeType === 'text_input' && !String(d?.parameters?.prompt || '').trim();
                  if ((isMedia && !isBound) || isEmptyPrompt) return '#f59e0b';
                  return node.selected ? '#fde047' : 'hsl(var(--surface-3))';
                }}
                maskColor="rgba(0, 0, 0, 0.55)"
              />
            </ReactFlow>
          </div>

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
                    Execution <span className="hidden sm:inline">(Phase 3)</span>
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
                        onClick={() => d.nodeId && setSelectedNodeId(d.nodeId)}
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
                ) : (
                  <p className="text-[hsl(var(--muted-foreground))]">
                    Execution is not connected in Phase 1. In Phase 2/3, runs will dispatch real scheduler jobs and track distinct workflow_run_id, node_attempt_id, operation_id, job_id, and asset_id records.
                  </p>
                )}
              </div>
            )}
          </section>
        </div>

        {/* D. Right Node Inspector */}
        <aside
          aria-label="Node inspector"
          className={`w-72 shrink-0 border-l border-[hsl(var(--border))] bg-[hsl(var(--surface-1))] flex-col min-h-0 ${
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
                    <select
                      value={selectedNode.data.modelId || ''}
                      onChange={(e) => {
                        const nextModel = selectedSpec.models?.find((m) => m.id === e.target.value);
                        if (!nextModel) return;
                        updateSelectedNodeData((prev) => ({
                          ...prev,
                          modelId: nextModel.id,
                          parameters: { ...(nextModel.default_parameters ?? {}) },
                        }));
                      }}
                      className="w-full h-8 rounded-lg px-2 text-xs bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                    >
                      {selectedSpec.models.map((m) => (
                        <option key={m.id} value={m.id} disabled={!m.enabled || !m.ready}>
                          {m.name}
                          {!m.enabled || !m.ready ? ` (Unavailable: ${m.unavailableReason || 'disabled'})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {selectedModel && (
                  <ModelAdvancedParams
                    modelDetails={selectedModel as ModelRuntimeDetails}
                    values={selectedNode.data.parameters}
                    onChange={(path, value) =>
                      updateSelectedNodeData((prev) => ({
                        ...prev,
                        parameters: setPathValue(prev.parameters, path, value),
                      }))
                    }
                  />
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
                      <div className="rounded-lg overflow-hidden border border-[hsl(var(--border))] bg-[#0b0b0e]">
                        <div className="h-32 w-full flex items-center justify-center bg-[radial-gradient(rgba(255,255,255,0.07)_1px,transparent_1px)] [background-size:12px_12px] p-2">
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
                        <select
                          value={selectedNode.data.inputBindings?.asset_id || ''}
                          onChange={(e) => {
                            const asset = assets.find((a) => a.id === e.target.value);
                            if (!asset) return;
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
                          }}
                          className="w-full h-8 rounded-lg px-2 text-xs bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                        >
                          <option value="">
                            {assets.length === 0 ? 'No workspace meshes yet' : 'Select a workspace mesh...'}
                          </option>
                          {assets.map((asset) => (
                            <option key={asset.id} value={asset.id}>
                              {asset.name}
                            </option>
                          ))}
                        </select>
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
                          <ImageIcon className="w-4 h-4 text-sky-400" />
                        ) : (
                          <Upload className="w-4 h-4 text-amber-300" />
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
                                ? 'text-[hsl(var(--green-500))]'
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
