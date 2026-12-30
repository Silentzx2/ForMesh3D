'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Grid2x2,
  Hand,
  Image as ImageIcon,
  LayoutGrid,
  Maximize2,
  Minus,
  MousePointer2,
  PanelLeftOpen,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  CheckCircle2,
  AlertCircle,
  CircleDot,
  LoaderCircle,
  Sparkles,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { getApiClient } from '@/services/apiClient';

export interface ExternalAgentWorkflow {
  nonce: number;
  reset?: boolean;
  workflowId?: string | null;
  runId?: string | null;
  definition?: Record<string, unknown> | null;
  runRecord?: Record<string, unknown> | null;
}

export interface AgentWorkspaceActivity {
  agent_id: string;
  agent_name: string;
  status: 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled';
  task?: string;
  tool?: string;
}

export interface AgentWorkspaceProps {
  agentActivities?: AgentWorkspaceActivity[];
  onSelectTemplate?: (prompt: string) => void;
  chatCollapsed?: boolean;
  onExpandChat?: () => void;
  externalWorkflow?: ExternalAgentWorkflow | null;
}

type CanvasTool = 'select' | 'pan';
type PortType = 'IMAGE' | 'MESH';

interface CanvasNodeItem {
  id: string;
  type: string;
  title: string;
  subtitle: string;
  inPort?: PortType;
  outPort?: PortType;
  status?: 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  x: number;
  y: number;
}

interface CanvasEdgeItem {
  id: string;
  sourceId: string;
  targetId: string;
  portType: PortType;
}

type WorkflowNodeStatus = NonNullable<CanvasNodeItem['status']>;

function normalizeWorkflowNodeStatus(value: unknown): WorkflowNodeStatus {
  const status = String(value ?? '').trim().toLowerCase();
  if (['completed', 'complete', 'succeeded', 'success'].includes(status)) return 'completed';
  if (['failed', 'error'].includes(status)) return 'failed';
  if (['cancelled', 'canceled', 'interrupted'].includes(status)) return 'cancelled';
  if (['running', 'processing', 'in_progress'].includes(status)) return 'running';
  if (['queued', 'pending', 'waiting'].includes(status)) return 'queued';
  return 'idle';
}

function getWorkflowNodeStatusMap(attempts: Array<{ node_id?: string; status?: string; attempt_number?: number }>): Map<string, WorkflowNodeStatus> {
  const latest = new Map<string, { attemptNumber: number; status: WorkflowNodeStatus }>();
  attempts.forEach((attempt, index) => {
    if (!attempt.node_id) return;
    const parsedAttempt = Number(attempt.attempt_number);
    const attemptNumber = Number.isFinite(parsedAttempt) && parsedAttempt > 0 ? parsedAttempt : index + 1;
    const previous = latest.get(attempt.node_id);
    if (previous && previous.attemptNumber > attemptNumber) return;
    latest.set(attempt.node_id, { attemptNumber, status: normalizeWorkflowNodeStatus(attempt.status) });
  });
  const statusMap = new Map<string, WorkflowNodeStatus>();
  for (const [nodeId, value] of latest) statusMap.set(nodeId, value.status);
  return statusMap;
}

const PORT_COLOR: Record<PortType, string> = {
  IMAGE: 'var(--port-image, hsl(210 90% 55%))',
  MESH: 'var(--port-mesh, hsl(50 100% 49%))',
};

const NODE_PALETTE: Array<{
  type: CanvasNodeItem['type'];
  title: string;
  subtitle: string;
  inPort?: PortType;
  outPort?: PortType;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { type: 'image_input', title: 'Image Input', subtitle: 'Reference image', outPort: 'IMAGE', icon: ImageIcon },
  { type: 'mesh_input', title: 'Mesh Input', subtitle: 'Workspace 3D asset', outPort: 'MESH', icon: Box },
  { type: 'image_to_3d', title: 'Image to 3D', subtitle: 'Generate 3D mesh', inPort: 'IMAGE', outPort: 'MESH', icon: Sparkles },
  { type: 'texture_pbr', title: 'Texture / PBR', subtitle: 'Paint PBR maps', inPort: 'MESH', outPort: 'MESH', icon: Sparkles },
  { type: 'retopology', title: 'Retopology', subtitle: 'Clean quad remesh', inPort: 'MESH', outPort: 'MESH', icon: Grid2x2 },
  { type: 'output_mesh', title: 'Output Mesh', subtitle: 'Final workflow output', inPort: 'MESH', icon: Workflow },
];

const WORKSPACE_TEMPLATES: Array<{
  title: string;
  desc: string;
  ports: PortType[];
  icon: React.ComponentType<{ className?: string }>;
  nodes: Array<Omit<CanvasNodeItem, 'id'>>;
  edges: Array<[number, number, PortType]>;
}> = [
  {
    title: 'Image to 3D',
    desc: 'Image to 3D mesh',
    ports: ['IMAGE', 'MESH'],
    icon: ImageIcon,
    nodes: [
      { type: 'image_input', title: 'Image Input', subtitle: 'Reference image', outPort: 'IMAGE', x: 90, y: 180 },
      { type: 'image_to_3d', title: 'Image to 3D', subtitle: 'Generate 3D mesh', inPort: 'IMAGE', outPort: 'MESH', x: 350, y: 180 },
      { type: 'output_mesh', title: 'Output Mesh', subtitle: 'Final workflow output', inPort: 'MESH', x: 610, y: 180 },
    ],
    edges: [
      [0, 1, 'IMAGE'],
      [1, 2, 'MESH'],
    ],
  },
  {
    title: 'Textured 3D',
    desc: 'Mesh + PBR maps',
    ports: ['IMAGE', 'MESH'],
    icon: Sparkles,
    nodes: [
      { type: 'image_input', title: 'Image Input', subtitle: 'Reference image', outPort: 'IMAGE', x: 80, y: 180 },
      { type: 'image_to_3d', title: 'Image to 3D', subtitle: 'Generate 3D mesh', inPort: 'IMAGE', outPort: 'MESH', x: 330, y: 180 },
      { type: 'texture_pbr', title: 'Texture / PBR', subtitle: 'Paint PBR maps', inPort: 'MESH', outPort: 'MESH', x: 580, y: 180 },
    ],
    edges: [
      [0, 1, 'IMAGE'],
      [1, 2, 'MESH'],
    ],
  },
  {
    title: 'Retopo & UV',
    desc: 'Clean quads & UV',
    ports: ['MESH'],
    icon: Grid2x2,
    nodes: [
      { type: 'mesh_input', title: 'Mesh Input', subtitle: 'Workspace 3D asset', outPort: 'MESH', x: 90, y: 180 },
      { type: 'retopology', title: 'Retopology', subtitle: 'Clean quad remesh', inPort: 'MESH', outPort: 'MESH', x: 350, y: 180 },
      { type: 'output_mesh', title: 'Output Mesh', subtitle: 'Final workflow output', inPort: 'MESH', x: 610, y: 180 },
    ],
    edges: [
      [0, 1, 'MESH'],
      [1, 2, 'MESH'],
    ],
  },
  {
    title: 'Game-Ready',
    desc: 'LOD, collision & bake',
    ports: ['MESH'],
    icon: Workflow,
    nodes: [
      { type: 'mesh_input', title: 'Mesh Input', subtitle: 'Workspace 3D asset', outPort: 'MESH', x: 90, y: 180 },
      { type: 'retopology', title: 'Retopology', subtitle: 'Clean quad remesh', inPort: 'MESH', outPort: 'MESH', x: 350, y: 180 },
      { type: 'output_mesh', title: 'Output Mesh', subtitle: 'Final workflow output', inPort: 'MESH', x: 610, y: 180 },
    ],
    edges: [
      [0, 1, 'MESH'],
      [1, 2, 'MESH'],
    ],
  },
];

const NODE_WIDTH = 192;
const NODE_PORT_Y = 38;

const AGENT_ROSTER = [
  { agent_id: 'formesh3d_orchestrator', agent_name: 'Coordinator' },
  { agent_id: 'workflow_generation', agent_name: '3D Generation & Workflow' },
  { agent_id: 'mesh_optimization', agent_name: 'Mesh Optimization & Export' },
  { agent_id: 'animation_specialist', agent_name: 'Rigging & Animation' },
  { agent_id: 'qa_inspector', agent_name: 'QA & Workspace Inspection' },
] as const;

export const AgentWorkspace: React.FC<AgentWorkspaceProps> = ({
  agentActivities = [],
  onSelectTemplate,
  chatCollapsed = false,
  onExpandChat,
  externalWorkflow = null,
}) => {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const nextIdRef = useRef(1);
  const lastExternalNonceRef = useRef(0);

  const [activeTool, setActiveTool] = useState<CanvasTool>('select');
  const [nodes, setNodes] = useState<CanvasNodeItem[]>([]);
  const [edges, setEdges] = useState<CanvasEdgeItem[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [connectingFrom, setConnectingFrom] = useState<{ nodeId: string; portType: PortType } | null>(null);
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [showTemplates, setShowTemplates] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [pendingPos, setPendingPos] = useState<{ x: number; y: number } | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);

  const dragRef = useRef<{
    kind: 'node' | 'pan';
    nodeId?: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const clampZoom = (val: number) => Math.min(200, Math.max(40, val));

  const handleFitView = useCallback(() => {
    setPan({ x: 0, y: 0 });
    setZoom(100);
  }, []);

  const handleDeleteNode = useCallback((id: string) => {
    setNodes((prev) => {
      const next = prev.filter((n) => n.id !== id);
      if (next.length === 0) setShowTemplates(true);
      return next;
    });
    setEdges((prev) => prev.filter((e) => e.sourceId !== id && e.targetId !== id));
    setSelectedNodeId((cur) => (cur === id ? null : cur));
  }, []);

  useEffect(() => {
    const resetCanvas = () => {
      setNodes([]);
      setEdges([]);
      setSelectedNodeId(null);
      setConnectingFrom(null);
      setActiveRunId(null);
      setShowTemplates(true);
      setPan({ x: 0, y: 0 });
      setZoom(100);
    };

    if (!externalWorkflow) {
      if (lastExternalNonceRef.current > 0) {
        lastExternalNonceRef.current = 0;
        resetCanvas();
      }
      return;
    }
    if (externalWorkflow.nonce === lastExternalNonceRef.current) return;
    lastExternalNonceRef.current = externalWorkflow.nonce;

    if (externalWorkflow.reset) {
      resetCanvas();
      return;
    }

    const defn = externalWorkflow.definition as {
      nodes?: Array<Record<string, any>>;
      edges?: Array<Record<string, any>>;
    } | null;

    if (defn && Array.isArray(defn.nodes) && defn.nodes.length > 0) {
      const mappedNodes: CanvasNodeItem[] = defn.nodes.map((raw, idx) => {
        const nodeType = String(raw.type || raw.node_type || 'image_to_3d');
        const paletteMatch = NODE_PALETTE.find((p) => p.type === nodeType);
        const pos = raw.position && typeof raw.position === 'object' ? raw.position : null;
        const params = raw.parameters && typeof raw.parameters === 'object' ? (raw.parameters as Record<string, unknown>) : null;
        const modelId = raw.model_id ?? params?.model_id;
        return {
          id: String(raw.id || `node-${idx + 1}`),
          type: nodeType,
          title: String(raw.label || paletteMatch?.title || nodeType.replace(/_/g, ' ')),
          subtitle: String(modelId || paletteMatch?.subtitle || nodeType),
          inPort: paletteMatch?.inPort ?? (nodeType.endsWith('_input') ? undefined : 'MESH'),
          outPort: paletteMatch?.outPort ?? (nodeType === 'output_mesh' ? undefined : 'MESH'),
          x: typeof pos?.x === 'number' ? pos.x : 80 + idx * 250,
          y: typeof pos?.y === 'number' ? pos.y : 180,
        };
      });
      const mappedEdges: CanvasEdgeItem[] = (defn.edges || []).map((raw, idx) => {
        const src = raw.source && typeof raw.source === 'object' ? (raw.source as Record<string, unknown>) : null;
        const tgt = raw.target && typeof raw.target === 'object' ? (raw.target as Record<string, unknown>) : null;
        const srcPort = String(src?.port_id || raw.source_port || '').toUpperCase();
        const portType: PortType = srcPort === 'IMAGE' ? 'IMAGE' : 'MESH';
        return {
          id: String(raw.id || `edge-${idx + 1}`),
          sourceId: String(src?.node_id || raw.source_node_id || ''),
          targetId: String(tgt?.node_id || raw.target_node_id || ''),
          portType,
        };
      });
      setNodes(mappedNodes);
      setEdges(mappedEdges);
      setShowTemplates(false);
      setPan({ x: 0, y: 0 });
      setZoom(100);
    }

    const runRec = externalWorkflow.runRecord as {
      status?: string;
      node_attempts?: Array<{ node_id?: string; status?: string; attempt_number?: number }>;
    } | null;
    if (externalWorkflow.runId) {
      const st = String(runRec?.status || 'running').toLowerCase();
      if (['completed', 'failed', 'cancelled', 'interrupted'].includes(st)) {
        setActiveRunId(null);
      } else {
        setActiveRunId(externalWorkflow.runId);
      }
    }
    if (runRec && Array.isArray(runRec.node_attempts)) {
      const statusMap = getWorkflowNodeStatusMap(runRec.node_attempts);
      if (statusMap.size > 0) {
        setNodes((prev) =>
          prev.map((n) => (statusMap.has(n.id) ? { ...n, status: statusMap.get(n.id) } : n)),
        );
      }
    }
  }, [externalWorkflow]);

  useEffect(() => {
    if (!activeRunId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const res = await getApiClient().getWorkflowRun(activeRunId);
        if (cancelled) return;
        const run = (res as { run?: Record<string, any> })?.run ?? (res as Record<string, any>);
        const attempts = Array.isArray(run?.node_attempts) ? run.node_attempts : [];
        if (attempts.length > 0) {
          const statusMap = getWorkflowNodeStatusMap(attempts);
          if (statusMap.size > 0) {
            setNodes((prev) =>
              prev.map((n) => (statusMap.has(n.id) ? { ...n, status: statusMap.get(n.id) } : n)),
            );
          }
        }
        const status = String(run?.status || '').toLowerCase();
        if (['completed', 'failed', 'cancelled', 'interrupted'].includes(status)) {
          setActiveRunId(null);
          return;
        }
      } catch {
        // Keep polling transiently; cleared on unmount or terminal status.
      }
      if (!cancelled) {
        timer = setTimeout(() => { void poll(); }, 2500);
      }
    };

    timer = setTimeout(() => { void poll(); }, 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeRunId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedNodeId) {
        e.preventDefault();
        handleDeleteNode(selectedNodeId);
      } else if (e.key === 'Escape') {
        setConnectingFrom(null);
        setNodeMenuOpen(false);
        setOptionsOpen(false);
      } else if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setZoom((z) => clampZoom(z + 10));
      } else if ((e.metaKey || e.ctrlKey) && e.key === '-') {
        e.preventDefault();
        setZoom((z) => clampZoom(z - 10));
      } else if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault();
        handleFitView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedNodeId, handleDeleteNode, handleFitView]);

  const addNode = useCallback(
    (entry: (typeof NODE_PALETTE)[number], pos?: { x: number; y: number }) => {
      const id = `node-${nextIdRef.current++}`;
      const target = pos ?? pendingPos ?? { x: 140 + (nodes.length % 4) * 56, y: 140 + (nodes.length % 3) * 48 };
      setNodes((prev) => [
        ...prev,
        {
          id,
          type: entry.type,
          title: entry.title,
          subtitle: entry.subtitle,
          inPort: entry.inPort,
          outPort: entry.outPort,
          x: target.x,
          y: target.y,
        },
      ]);
      setSelectedNodeId(id);
      setShowTemplates(false);
      setNodeMenuOpen(false);
      setPendingPos(null);
    },
    [nodes.length, pendingPos],
  );

  const applyTemplate = useCallback(
    (tpl: (typeof WORKSPACE_TEMPLATES)[number]) => {
      const created = tpl.nodes.map((n) => ({
        ...n,
        id: `node-${nextIdRef.current++}`,
      }));
      const createdEdges: CanvasEdgeItem[] = tpl.edges
        .filter(([sIdx, tIdx]) => created[sIdx] && created[tIdx])
        .map(([sIdx, tIdx, portType]) => ({
          id: `edge-${created[sIdx].id}-${created[tIdx].id}`,
          sourceId: created[sIdx].id,
          targetId: created[tIdx].id,
          portType,
        }));
      setNodes(created);
      setEdges(createdEdges);
      setSelectedNodeId(created[0]?.id ?? null);
      setShowTemplates(false);
      setNodeMenuOpen(false);
      setPan({ x: 0, y: 0 });
      setZoom(100);
      onSelectTemplate?.(`Build a ${tpl.title} workflow`);
    },
    [onSelectTemplate],
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const delta = e.deltaY < 0 ? 10 : -10;
      const nextZoom = clampZoom(zoom + delta);
      if (nextZoom === zoom) return;
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const ratio = nextZoom / zoom;
      setPan((p) => ({
        x: Math.round(cx - (cx - p.x) * ratio),
        y: Math.round(cy - (cy - p.y) * ratio),
      }));
      setZoom(nextZoom);
    },
    [zoom],
  );

  const handleCanvasDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('[data-canvas-ui]')) return;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const scale = zoom / 100;
      const x = Math.round((e.clientX - rect.left - pan.x) / scale - 90);
      const y = Math.round((e.clientY - rect.top - pan.y) / scale - 36);
      setPendingPos({ x: Math.max(24, x), y: Math.max(24, y) });
      setNodeMenuOpen(true);
    },
    [zoom, pan],
  );

  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('[data-canvas-ui]')) return;
      setSelectedNodeId(null);
      setConnectingFrom(null);
      setNodeMenuOpen(false);
      setOptionsOpen(false);
      if (activeTool === 'pan' || e.button === 1) {
        dragRef.current = {
          kind: 'pan',
          startX: e.clientX,
          startY: e.clientY,
          origX: pan.x,
          origY: pan.y,
        };
      }
    },
    [activeTool, pan],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (drag.kind === 'pan') {
        setPan({ x: drag.origX + dx, y: drag.origY + dy });
      } else if (drag.kind === 'node' && drag.nodeId) {
        const scale = zoom / 100;
        setNodes((prev) =>
          prev.map((n) =>
            n.id === drag.nodeId
              ? { ...n, x: Math.round(drag.origX + dx / scale), y: Math.round(drag.origY + dy / scale) }
              : n,
          ),
        );
      }
    },
    [zoom],
  );

  const handlePointerUp = useCallback(() => {
    dragRef.current = null;
  }, []);

  const connectToInput = useCallback(
    (targetNode: CanvasNodeItem) => {
      if (!connectingFrom || connectingFrom.nodeId === targetNode.id) {
        setConnectingFrom(null);
        return;
      }
      if (targetNode.inPort !== connectingFrom.portType) {
        setConnectingFrom(null);
        return;
      }
      const edgeId = `edge-${connectingFrom.nodeId}-${targetNode.id}`;
      setEdges((prev) => {
        const filtered = prev.filter((e) => e.targetId !== targetNode.id);
        return [
          ...filtered,
          { id: edgeId, sourceId: connectingFrom.nodeId, targetId: targetNode.id, portType: connectingFrom.portType },
        ];
      });
      setConnectingFrom(null);
    },
    [connectingFrom],
  );

  const scale = zoom / 100;
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const completedNodeCount = nodes.filter((node) => node.status === 'completed').length;
  const runningNodes = nodes.filter((node) => node.status === 'running');
  const runningNodeCount = runningNodes.length;
  const queuedNodeCount = nodes.filter((node) => node.status === 'queued').length;
  const failedNodeCount = nodes.filter((node) => node.status === 'failed' || node.status === 'cancelled').length;
  const agentActivityMap = new Map(agentActivities.map((activity) => [activity.agent_id, activity]));
  const visibleAgentActivities = AGENT_ROSTER.map((agent) => ({
    ...agent,
    ...(agentActivityMap.get(agent.agent_id) ?? {}),
    status: agentActivityMap.get(agent.agent_id)?.status ?? 'waiting',
  }));
  const hasExecutionState = Boolean(activeRunId) || nodes.some((node) => node.status && node.status !== 'idle');
  const executionProgress = nodes.length ? Math.round((completedNodeCount / nodes.length) * 100) : 0;

  return (
    <div
      ref={canvasRef}
      onWheel={handleWheel}
      onDoubleClick={handleCanvasDoubleClick}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      className={`${chatCollapsed ? 'flex' : 'hidden md:flex'} relative flex-1 min-w-0 h-full flex-col items-center justify-center overflow-hidden bg-[hsl(var(--surface-0))] select-none ${
        activeTool === 'pan' ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
      }`}
      style={
        showGrid
          ? {
              backgroundImage: 'radial-gradient(hsl(var(--border)) 1px, transparent 1px)',
              backgroundSize: `${20 * scale}px ${20 * scale}px`,
              backgroundPosition: `${pan.x}px ${pan.y}px`,
            }
          : undefined
      }
    >
      {/* Expand Chat Button when Chat Panel is Collapsed */}
      {chatCollapsed && onExpandChat && (
        <div data-canvas-ui className="absolute top-2.5 left-2.5 z-20">
          <SimpleTooltip label="Open chat" side="right">
            <button
              type="button"
              aria-label="Open chat"
              onClick={onExpandChat}
              className="grid h-8 w-8 place-items-center rounded-xl border border-border bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] shadow-[0_6px_18px_rgba(0,0,0,0.4)] transition-colors hover:border-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--surface-2))] cursor-pointer"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </SimpleTooltip>
        </div>
      )}

      {hasExecutionState ? (
        <div data-canvas-ui aria-label="Workflow execution summary" className="absolute left-1/2 top-3 z-20 w-[min(440px,calc(100%-5.5rem))] -translate-x-1/2 rounded-xl border border-border bg-[hsl(var(--surface-1))] px-3 py-2 shadow-lg">
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate text-[11px] font-semibold text-[hsl(var(--foreground))]">
              {runningNodes[0] ? `Executing · ${runningNodes[0].title}` : activeRunId ? 'Workflow running' : 'Workflow status'}
            </span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-[hsl(var(--muted-foreground))]">{completedNodeCount}/{nodes.length} complete</span>
          </div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[hsl(var(--surface-3))]" role="progressbar" aria-label="Completed workflow nodes" aria-valuemin={0} aria-valuemax={nodes.length} aria-valuenow={completedNodeCount}>
            <div className="h-full rounded-full bg-[var(--status-success)] transition-[width] duration-300" style={{ width: executionProgress + '%' }} />
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[9px] text-[hsl(var(--muted-foreground))]">
            <span>{completedNodeCount} completed</span><span>{runningNodeCount} running</span><span>{queuedNodeCount} queued</span>
            {failedNodeCount > 0 ? <span className="text-[var(--status-danger)]">{failedNodeCount} failed/cancelled</span> : null}
          </div>
        </div>
      ) : null}

      <div data-canvas-ui aria-label="Multi-agent execution activity" className="absolute right-14 top-3 z-20 w-[min(280px,calc(100%-5rem))] overflow-hidden rounded-xl border border-border bg-[hsl(var(--surface-1))]/95 shadow-xl backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-border px-3 py-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--foreground))]">Multi-agent activity</span>
            <span className="text-[9px] text-[hsl(var(--muted-foreground))]">{visibleAgentActivities.filter((item) => item.status === 'running').length} active</span>
          </div>
          <div className="max-h-52 space-y-1 overflow-y-auto p-2">
            {visibleAgentActivities.map((agent) => (
              <div key={agent.agent_id} className="flex items-start gap-2 rounded-lg px-2 py-1.5">
                <span className="mt-0.5 shrink-0">
                  {agent.status === 'running' ? <LoaderCircle className="size-3.5 animate-spin text-[hsl(var(--brand-yellow))] motion-reduce:animate-none" /> : null}
                  {agent.status === 'completed' ? <CheckCircle2 className="size-3.5 text-emerald-400" /> : null}
                  {agent.status === 'failed' ? <AlertCircle className="size-3.5 text-[hsl(var(--destructive))]" /> : null}
                  {agent.status === 'cancelled' || agent.status === 'waiting' ? <CircleDot className="size-3.5 text-[hsl(var(--muted-foreground))]" /> : null}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[10px] font-semibold text-[hsl(var(--foreground))]">{agent.agent_name}</span>
                    <span className="shrink-0 text-[8px] uppercase tracking-wide text-[hsl(var(--muted-foreground))]">{agent.status}</span>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-[9px] leading-snug text-[hsl(var(--muted-foreground))]">{agent.task || (agent.status === 'waiting' ? 'Waiting for delegation' : 'No active task')}</p>
                  {agent.tool ? <p className="mt-0.5 truncate font-mono text-[8px] text-[hsl(var(--brand-yellow))]">{agent.tool}</p> : null}
                </div>
              </div>
            ))}
          </div>
        </div>

      {/* Interactive Edges + Nodes Layer */}
      {nodes.length > 0 && (
        <div
          className="pointer-events-none absolute inset-0 origin-top-left"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})` }}
        >
          <svg className="absolute inset-0 h-full w-full overflow-visible">
            {edges.map((edge) => {
              const src = nodeMap.get(edge.sourceId);
              const dst = nodeMap.get(edge.targetId);
              if (!src || !dst) return null;
              const x1 = src.x + NODE_WIDTH;
              const y1 = src.y + NODE_PORT_Y;
              const x2 = dst.x;
              const y2 = dst.y + NODE_PORT_Y;
              const cx = Math.max(40, Math.abs(x2 - x1) * 0.45);
              const path = `M ${x1} ${y1} C ${x1 + cx} ${y1}, ${x2 - cx} ${y2}, ${x2} ${y2}`;
              const edgeRunning = dst.status === 'running';
              const edgeFailed = dst.status === 'failed';
              const edgeCompleted = src.status === 'completed' && dst.status === 'completed';
              const edgeStroke = edgeRunning ? 'hsl(var(--brand-yellow))' : edgeFailed ? 'hsl(var(--destructive))' : edgeCompleted ? 'var(--status-success, hsl(142 70% 45%))' : PORT_COLOR[edge.portType];
              return (
                <g key={edge.id}>
                  <path d={path} fill="none" stroke={edgeStroke} strokeWidth={edgeRunning ? 3 : 2} strokeLinecap="round" opacity={edgeRunning || edgeFailed || edgeCompleted ? 1 : 0.72} />
                  {edgeRunning ? (
                    <path d={path} fill="none" stroke="hsl(var(--brand-yellow))" strokeWidth={3} strokeLinecap="round" strokeDasharray="9 15" className="motion-reduce:hidden" aria-hidden="true">
                      <animate attributeName="stroke-dashoffset" from="0" to="-48" dur="900ms" repeatCount="indefinite" />
                    </path>
                  ) : null}
                </g>
              );
            })}
          </svg>

          {nodes.map((node) => {
            const isSelected = node.id === selectedNodeId;
            return (
              <div
                key={node.id}
                data-canvas-ui
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelectedNodeId(node.id);
                  dragRef.current = {
                    kind: 'node',
                    nodeId: node.id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: node.x,
                    origY: node.y,
                  };
                }}
                style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
                data-node-status={node.status ?? 'idle'}
                aria-label={`${node.title}: ${node.status ?? 'idle'}`}
                className={`liquid-glass-card pointer-events-auto absolute rounded-2xl p-3 transition-[border-color,box-shadow] cursor-move ${
                  node.status === 'running' ? 'border-[hsl(var(--brand-yellow))] shadow-[0_0_24px_rgba(250,212,0,0.32)]' : isSelected ? 'border-[hsl(var(--brand-yellow))] shadow-[0_0_20px_rgba(250,212,0,0.22)]' : node.status === 'completed' ? 'border-emerald-500/50' : node.status === 'failed' ? 'border-[hsl(var(--destructive))]/70' : 'hover:border-white/25'
                }`}
              >
                {node.status === 'running' ? <span aria-hidden="true" className="pointer-events-none absolute -inset-1 rounded-[18px] border border-[hsl(var(--brand-yellow))]/70 motion-safe:animate-pulse motion-reduce:hidden" /> : null}
                {node.inPort && (
                  <button
                    type="button"
                    aria-label={`Connect input ${node.inPort}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => connectToInput(node)}
                    style={{ borderColor: PORT_COLOR[node.inPort], top: NODE_PORT_Y - 6 }}
                    className={`absolute -left-2 h-3 w-3 rounded-full border-2 bg-[hsl(var(--surface-0))] transition-transform hover:scale-125 cursor-pointer ${
                      connectingFrom?.portType === node.inPort && connectingFrom.nodeId !== node.id
                        ? 'ring-2 ring-[hsl(var(--brand-yellow))]'
                        : ''
                    }`}
                  />
                )}
                {node.outPort && (
                  <button
                    type="button"
                    aria-label={`Connect output ${node.outPort}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => setConnectingFrom({ nodeId: node.id, portType: node.outPort! })}
                    style={{ backgroundColor: PORT_COLOR[node.outPort], top: NODE_PORT_Y - 6 }}
                    className={`absolute -right-2 h-3 w-3 rounded-full transition-transform hover:scale-125 cursor-pointer ${
                      connectingFrom?.nodeId === node.id ? 'ring-2 ring-white' : ''
                    }`}
                  />
                )}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold text-[hsl(var(--foreground))]">
                      {node.title}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                      {node.subtitle}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${node.title}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleDeleteNode(node.id)}
                    className="grid h-5 w-5 shrink-0 place-items-center rounded-md text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--destructive))] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                <div className="mt-2.5 flex items-center justify-between border-t border-border/70 pt-1.5 font-mono text-[9px] uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                  <span style={{ color: node.inPort ? PORT_COLOR[node.inPort] : undefined }}>
                    {node.inPort ? `in:${node.inPort}` : ''}
                  </span>
                  {node.status && node.status !== 'idle' && (
                    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[8px] font-semibold ${
                      node.status === 'completed' ? 'bg-emerald-500/20 text-emerald-400' : node.status === 'running' || node.status === 'queued' ? 'bg-[hsl(var(--brand-yellow))]/20 text-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--destructive))]/20 text-[hsl(var(--destructive))]'
                    }`}>
                      {node.status === 'running' ? <LoaderCircle className="size-2.5 animate-spin motion-reduce:animate-none" /> : null}
                      {node.status === 'completed' ? <CheckCircle2 className="size-2.5" /> : null}
                      {node.status === 'failed' ? <AlertCircle className="size-2.5" /> : null}
                      {node.status === 'queued' ? <CircleDot className="size-2.5" /> : null}
                      {node.status}
                    </span>
                  )}
                  <span style={{ color: node.outPort ? PORT_COLOR[node.outPort] : undefined }}>
                    {node.outPort ? `out:${node.outPort}` : ''}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Floating Right Tool Rail */}
      <div
        data-canvas-ui
        className="liquid-glass-pill absolute right-2.5 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-1 rounded-full p-1"
      >
        <SimpleTooltip label="Add node" side="left">
          <button
            type="button"
            aria-label="Add node"
            aria-expanded={nodeMenuOpen}
            onClick={() => {
              setPendingPos(null);
              setNodeMenuOpen((o) => !o);
              setOptionsOpen(false);
            }}
            className={`grid h-8 w-8 place-items-center rounded-full transition-transform duration-150 hover:scale-105 cursor-pointer ${
              nodeMenuOpen
                ? 'bg-[hsl(var(--brand-yellow))] text-black'
                : 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))] hover:opacity-90'
            }`}
          >
            <Plus className="h-4 w-4" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Templates" side="left">
          <button
            type="button"
            aria-label="Templates"
            aria-pressed={showTemplates}
            onClick={() => setShowTemplates((v) => !v)}
            className={`grid h-8 w-8 place-items-center rounded-full transition-colors cursor-pointer ${
              showTemplates
                ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--brand-yellow))]'
                : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))]'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        </SimpleTooltip>

        <span className="h-px w-4 bg-border" />

        <SimpleTooltip label="Select" side="left">
          <button
            type="button"
            aria-label="Select"
            aria-pressed={activeTool === 'select'}
            onClick={() => setActiveTool('select')}
            className={`grid h-8 w-8 place-items-center rounded-full transition-colors cursor-pointer ${
              activeTool === 'select'
                ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--brand-yellow))]'
                : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))]'
            }`}
          >
            <MousePointer2 className="h-3.5 w-3.5" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Pan canvas" side="left">
          <button
            type="button"
            aria-label="Pan canvas"
            aria-pressed={activeTool === 'pan'}
            onClick={() => setActiveTool('pan')}
            className={`grid h-8 w-8 place-items-center rounded-full transition-colors cursor-pointer ${
              activeTool === 'pan'
                ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--brand-yellow))]'
                : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))]'
            }`}
          >
            <Hand className="h-3.5 w-3.5" />
          </button>
        </SimpleTooltip>

        <SimpleTooltip label="Reset view" side="left">
          <button
            type="button"
            aria-label="Reset view"
            onClick={handleFitView}
            className="grid h-8 w-8 place-items-center rounded-full text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </SimpleTooltip>

        {nodes.length > 0 && (
          <>
            <SimpleTooltip label="Run with Agent" side="left">
              <button
                type="button"
                aria-label="Run with Agent"
                onClick={() =>
                  onSelectTemplate?.(
                    `Build and run a workflow with: ${nodes.map((n) => n.title).join(' -> ')}`,
                  )
                }
                className="grid h-8 w-8 place-items-center rounded-full bg-[hsl(var(--brand-yellow))] text-black transition-transform duration-150 hover:scale-105 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
            </SimpleTooltip>
            <SimpleTooltip label="Clear canvas" side="left">
              <button
                type="button"
                aria-label="Clear canvas"
                onClick={() => {
                  setNodes([]);
                  setEdges([]);
                  setSelectedNodeId(null);
                  setShowTemplates(true);
                }}
                className="grid h-8 w-8 place-items-center rounded-full text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--destructive))] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </SimpleTooltip>
          </>
        )}
      </div>

      {/* Add-Node Popover next to Right Rail */}
      {nodeMenuOpen && (
        <div
          data-canvas-ui
          className="liquid-glass glass-popover-enter absolute right-16 top-1/2 -translate-y-1/2 z-30 w-56 rounded-2xl p-2 shadow-2xl"
        >
          <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-[hsl(var(--muted-foreground))]">
            <span>Add node</span>
            <button
              type="button"
              aria-label="Close node menu"
              onClick={() => setNodeMenuOpen(false)}
              className="rounded p-0.5 hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <div className="mt-1 space-y-1">
            {NODE_PALETTE.map((entry) => {
              const Icon = entry.icon;
              return (
                <button
                  key={entry.type}
                  type="button"
                  onClick={() => addNode(entry)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[hsl(var(--surface-2))] cursor-pointer"
                >
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--brand-yellow))]">
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-[hsl(var(--foreground))]">
                      {entry.title}
                    </div>
                    <div className="truncate text-[10px] text-[hsl(var(--muted-foreground))]">
                      {entry.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Center Empty Canvas Hint & Template Cards */}
      {showTemplates && nodes.length === 0 && (
        <div data-canvas-ui className="flex flex-col items-center px-8 text-center">
          <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
            <button
              type="button"
              onClick={() => setNodeMenuOpen(true)}
              className="rounded-md border border-border bg-[hsl(var(--surface-2))] px-2.5 py-1 font-medium text-[hsl(var(--foreground))] transition-colors hover:border-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--surface-3))] cursor-pointer"
            >
              Double-click
            </button>
            <span>to add a node, or start from a template below</span>
          </div>

          <div className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-2.5 max-w-2xl">
            {WORKSPACE_TEMPLATES.map((tpl) => {
              const Icon = tpl.icon;
              return (
                <button
                  key={tpl.title}
                  type="button"
                  onClick={() => applyTemplate(tpl)}
                  className="liquid-glass-card glass-specular-card group flex h-full flex-col justify-between gap-2.5 rounded-2xl p-3 text-left transition-all duration-150 hover:-translate-y-0.5 hover:border-[hsl(var(--brand-yellow))] hover:shadow-lg active:scale-[0.98] cursor-pointer"
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="liquid-glass-chip grid h-8 w-8 place-items-center rounded-xl text-[hsl(var(--brand-yellow))] transition-colors">
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="flex items-center gap-1">
                      {tpl.ports.map((p) => (
                        <span
                          key={p}
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: PORT_COLOR[p] }}
                        />
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-[hsl(var(--foreground))]">{tpl.title}</div>
                    <div className="mt-0.5 text-[11px] text-[hsl(var(--muted-foreground))]">{tpl.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Bottom-Left Canvas Controls */}
      <div
        data-canvas-ui
        className="liquid-glass-pill absolute bottom-2.5 left-2.5 z-20 flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-[hsl(var(--muted-foreground))]"
      >
        <SimpleTooltip label="Fit view" side="top">
          <button
            type="button"
            aria-label="Fit view"
            onClick={handleFitView}
            className="grid h-6 w-6 place-items-center rounded-full transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
        </SimpleTooltip>
        <SimpleTooltip label="Canvas options" side="top">
          <button
            type="button"
            aria-label="Canvas options"
            aria-expanded={optionsOpen}
            onClick={() => setOptionsOpen((o) => !o)}
            className={`grid h-6 w-6 place-items-center rounded-full transition-colors cursor-pointer ${
              optionsOpen
                ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--brand-yellow))]'
                : 'hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))]'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
          </button>
        </SimpleTooltip>
        <span className="mx-1 h-3 w-px bg-border" />
        <SimpleTooltip label="Zoom out" side="top">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => setZoom((z) => clampZoom(z - 10))}
            className="grid h-5 w-5 place-items-center rounded-full transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <Minus className="h-2.5 w-2.5" />
          </button>
        </SimpleTooltip>
        <button
          type="button"
          onClick={handleFitView}
          className="px-1 font-mono text-[11px] text-[hsl(var(--foreground))] hover:text-[hsl(var(--brand-yellow))] cursor-pointer"
        >
          {zoom}%
        </button>
        <SimpleTooltip label="Zoom in" side="top">
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setZoom((z) => clampZoom(z + 10))}
            className="grid h-5 w-5 place-items-center rounded-full transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <Plus className="h-2.5 w-2.5" />
          </button>
        </SimpleTooltip>
      </div>

      {/* Canvas Options Popover */}
      {optionsOpen && (
        <div
          data-canvas-ui
          className="absolute bottom-14 left-3.5 z-30 w-44 rounded-xl border border-border bg-[hsl(var(--surface-1))] p-2 shadow-xl"
        >
          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] cursor-pointer"
          >
            <span>Dot grid</span>
            <span className={showGrid ? 'text-[hsl(var(--brand-yellow))] font-medium' : 'text-[hsl(var(--muted-foreground))]'}>
              {showGrid ? 'On' : 'Off'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShowTemplates((v) => !v)}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] cursor-pointer"
          >
            <span>Templates</span>
            <span className={showTemplates ? 'text-[hsl(var(--brand-yellow))] font-medium' : 'text-[hsl(var(--muted-foreground))]'}>
              {showTemplates ? 'Shown' : 'Hidden'}
            </span>
          </button>
        </div>
      )}
    </div>
  );
};
