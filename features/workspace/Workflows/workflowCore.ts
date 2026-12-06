import type { Edge, Node, Viewport } from '@xyflow/react';
import type { ModelRuntimeDetails } from '@/types/api';

export type PortDataType = 'IMAGE' | 'MESH' | 'TEXT';
export type NodeCategory = 'input' | 'generation' | 'mesh_processing' | 'output';

export interface PortDefinition {
  id: string;
  label: string;
  dataType: PortDataType;
  required?: boolean;
  multiple?: boolean;
}

export interface CatalogModelOption extends Partial<ModelRuntimeDetails> {
  id: string;
  name: string;
  enabled: boolean;
  ready: boolean;
  unavailableReason?: string;
}

export interface NodeCatalogEntry {
  nodeType: string;
  nodeVersion: number;
  category: NodeCategory;
  label: string;
  description: string;
  inputs: PortDefinition[];
  outputs: PortDefinition[];
  supportsModelSelection: boolean;
  models?: CatalogModelOption[];
  defaultParameters?: Record<string, unknown>;
}

export type WorkflowNodeStatus =
  | 'idle'
  | 'incomplete'
  | 'invalid'
  | 'uploading'
  | 'unavailable'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface WorkflowNodeData extends Record<string, unknown> {
  nodeType: string;
  nodeVersion: number;
  label: string;
  category: NodeCategory;
  modelId?: string;
  parameters: Record<string, unknown>;
  inputBindings: Record<string, string>;
  previewUrl?: string;
  inputLabel?: string;
  outputAssetId?: string;
  fileMeta?: { name: string; size?: number; ext?: string };
  status?: WorkflowNodeStatus;
  hasError?: boolean;
  errorMessage?: string;
}

export type WorkflowFlowNode = Node<WorkflowNodeData, 'workflowNode'>;
export type WorkflowFlowEdge = Edge;

export interface ValidationDiagnostic {
  id: string;
  severity: 'error' | 'warning';
  nodeId?: string;
  portId?: string;
  message: string;
}

export interface WorkflowDefinitionV1 {
  format: 'formesh3d.workflow';
  schema_version: 1;
  metadata: { name: string; description?: string };
  nodes: Array<{
    id: string;
    type: string;
    node_version: number;
    position: { x: number; y: number };
    parameters: Record<string, unknown>;
    input_bindings: Record<string, string>;
  }>;
  edges: Array<{
    id: string;
    source: { node_id: string; port_id: string };
    target: { node_id: string; port_id: string };
  }>;
  viewport: Viewport;
}

export const PORT_TYPE_META: Record<PortDataType, { label: string; color: string }> = {
  IMAGE: { label: 'Image', color: 'hsl(210 90% 55%)' },
  MESH: { label: 'Mesh', color: 'hsl(50 100% 49%)' },
  TEXT: { label: 'Text', color: 'hsl(142 71% 45%)' },
};

export const CATEGORY_LABELS: Record<NodeCategory, string> = {
  input: 'Inputs',
  generation: 'Generation',
  mesh_processing: 'Mesh Processing',
  output: 'Output',
};

/** Phase 1 static fixture catalog (replaced by GET /api/v1/workflows/catalog in Phase 3). */
export const STATIC_NODE_CATALOG: NodeCatalogEntry[] = [
  {
    nodeType: 'image_input',
    nodeVersion: 1,
    category: 'input',
    label: 'Image Input',
    description: 'Reference image slot bound at run time or from a workspace asset.',
    inputs: [],
    outputs: [{ id: 'image', label: 'Image', dataType: 'IMAGE' }],
    supportsModelSelection: false,
    defaultParameters: {},
  },
  {
    nodeType: 'mesh_input',
    nodeVersion: 1,
    category: 'input',
    label: 'Mesh Input',
    description: 'Workspace 3D mesh asset reference.',
    inputs: [],
    outputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH' }],
    supportsModelSelection: false,
    defaultParameters: {},
  },
  {
    nodeType: 'text_input',
    nodeVersion: 1,
    category: 'input',
    label: 'Text Prompt',
    description: 'Reusable prompt text for tools that accept text guidance.',
    inputs: [],
    outputs: [{ id: 'text', label: 'Text', dataType: 'TEXT' }],
    supportsModelSelection: false,
    defaultParameters: { prompt: '' },
  },
  {
    nodeType: 'image_to_3d',
    nodeVersion: 1,
    category: 'generation',
    label: 'Image to 3D',
    description: 'Generate a 3D mesh from a single reference image.',
    inputs: [
      { id: 'image', label: 'Image', dataType: 'IMAGE', required: true },
      { id: 'text', label: 'Prompt', dataType: 'TEXT', required: false },
    ],
    outputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH' }],
    supportsModelSelection: true,
    models: [
      {
        id: 'hunyuan3d_shape_v21_image_to_3d',
        name: 'Hunyuan3D Shape v2.1',
        enabled: true,
        ready: true,
        default_parameters: { num_inference_steps: 30, guidance_scale: 5.5, octree_resolution: 256, seed: 42 },
        capabilities: {
          parameter_ui: {
            num_inference_steps: { widget: 'slider', min: 10, max: 50, step: 5 },
            guidance_scale: { widget: 'slider', min: 1, max: 12, step: 0.5 },
            octree_resolution: { widget: 'pills', options: [128, 256, 384] },
          },
        },
      },
      {
        id: 'hunyuan3d_dit_v2_mini_turbo_image_to_3d',
        name: 'Hunyuan3D Mini Turbo',
        enabled: true,
        ready: true,
        default_parameters: { num_inference_steps: 15, guidance_scale: 5.0 },
        capabilities: {
          parameter_ui: {
            num_inference_steps: { widget: 'slider', min: 5, max: 30, step: 5 },
            guidance_scale: { widget: 'slider', min: 1, max: 10, step: 0.5 },
          },
        },
      },
      {
        id: 'stable_fast_3d_image_to_3d',
        name: 'Stable Fast 3D',
        enabled: true,
        ready: true,
        default_parameters: { remesh_option: 'none', texture_resolution: 1024 },
        capabilities: {},
      },
      {
        id: 'trellis_image_to_3d',
        name: 'TRELLIS',
        enabled: true,
        ready: true,
        default_parameters: { seed: 42 },
        capabilities: {},
      },
      {
        id: 'triposr_image_to_3d',
        name: 'TripoSR',
        enabled: true,
        ready: true,
        default_parameters: { mc_resolution: 256 },
        capabilities: { parameter_ui: { mc_resolution: { widget: 'pills', options: [128, 256, 384] } } },
      },
      {
        id: 'direct3d_s2_image_to_3d',
        name: 'Direct3D-S2',
        enabled: false,
        ready: false,
        unavailableReason: 'Disabled in models.yaml (unstable)',
        default_parameters: {},
        capabilities: {},
      },
    ],
  },
  {
    nodeType: 'texture_pbr',
    nodeVersion: 1,
    category: 'generation',
    label: 'Texture / PBR',
    description: 'Paint PBR textures onto an existing 3D mesh.',
    inputs: [
      { id: 'mesh', label: 'Mesh', dataType: 'MESH', required: true },
      { id: 'image', label: 'Reference Image', dataType: 'IMAGE', required: false },
      { id: 'text', label: 'Prompt', dataType: 'TEXT', required: false },
    ],
    outputs: [{ id: 'mesh', label: 'Textured Mesh', dataType: 'MESH' }],
    supportsModelSelection: true,
    models: [
      {
        id: 'hunyuan3d_paint_v21_image_mesh_painting',
        name: 'Hunyuan3D Paint v2.1',
        enabled: true,
        ready: true,
        default_parameters: { texture_resolution: 1024, max_num_view: 6 },
        capabilities: { parameter_ui: { max_num_view: { widget: 'slider', min: 4, max: 8, step: 1 } } },
      },
      {
        id: 'trellis_image_mesh_painting',
        name: 'TRELLIS Paint',
        enabled: true,
        ready: true,
        default_parameters: { seed: 42 },
        capabilities: {},
      },
      {
        id: 'trellis_text_mesh_painting',
        name: 'TRELLIS Text Paint',
        enabled: false,
        ready: false,
        unavailableReason: 'Disabled in models.yaml',
        default_parameters: {},
        capabilities: {},
      },
    ],
  },
  {
    nodeType: 'retopology',
    nodeVersion: 1,
    category: 'mesh_processing',
    label: 'Retopology',
    description: 'Clean quad/triangle remeshing via TriFlow.',
    inputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH', required: true }],
    outputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH' }],
    supportsModelSelection: true,
    models: [
      {
        id: 'triflow_retopology',
        name: 'TriFlow Retopology',
        enabled: true,
        ready: true,
        default_parameters: { target_polycount: 10000, preserve_sharp_edges: true },
        capabilities: { parameter_ui: { preserve_sharp_edges: { widget: 'toggle' } } },
      },
    ],
  },
  {
    nodeType: 'mesh_refinement',
    nodeVersion: 1,
    category: 'mesh_processing',
    label: 'Refine Geometry',
    description: 'Image-conditioned sparse high-resolution geometry refinement (Hi3D v1.0).',
    inputs: [
      { id: 'mesh', label: 'Coarse Mesh', dataType: 'MESH', required: true },
      { id: 'image', label: 'Reference Image', dataType: 'IMAGE', required: true },
    ],
    outputs: [{ id: 'mesh', label: 'Refined Mesh', dataType: 'MESH' }],
    supportsModelSelection: true,
    models: [
      {
        id: 'hi3d_v10_mesh_refinement',
        name: 'Hi3D v1.0',
        enabled: false,
        ready: false,
        unavailableReason: 'Disabled in models.yaml',
        default_parameters: {
          resolution: 1024,
          num_inference_steps: 25,
          remove_background: false,
          sequential_cpu_offload: false,
          preserve_transform: false,
          output_format: 'glb',
        },
        capabilities: {
          parameter_ui: {
            resolution: { widget: 'pills', options: [512, 1024, 1536] },
            num_inference_steps: { widget: 'slider', min: 1, max: 100, step: 1 },
            remove_background: { widget: 'toggle' },
            sequential_cpu_offload: { widget: 'toggle' },
            preserve_transform: { widget: 'toggle' },
            output_format: { widget: 'select', options: ['glb', 'obj'] },
          },
        },
      },
    ],
  },
  {
    nodeType: 'uv_unwrap',
    nodeVersion: 1,
    category: 'mesh_processing',
    label: 'UV Unwrap',
    description: 'Automatic UV unwrapping and island packing via PartUV.',
    inputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH', required: true }],
    outputs: [{ id: 'mesh', label: 'UV Mesh', dataType: 'MESH' }],
    supportsModelSelection: true,
    models: [
      {
        id: 'partuv_uv_unwrapping',
        name: 'PartUV',
        enabled: true,
        ready: true,
        default_parameters: { pack_method: 'xatlas', island_margin: 0.02 },
        capabilities: {
          parameter_ui: {
            pack_method: { widget: 'select', options: ['xatlas', 'blender', 'none'] },
            island_margin: { widget: 'slider', min: 0.005, max: 0.1, step: 0.005 },
          },
        },
      },
    ],
  },
  {
    nodeType: 'segmentation',
    nodeVersion: 1,
    category: 'mesh_processing',
    label: 'Segmentation',
    description: 'Semantic mesh part segmentation via PartField.',
    inputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH', required: true }],
    outputs: [{ id: 'mesh', label: 'Segmented Mesh', dataType: 'MESH' }],
    supportsModelSelection: true,
    models: [
      {
        id: 'partfield_segmentation',
        name: 'PartField',
        enabled: true,
        ready: true,
        default_parameters: { num_parts: 8 },
        capabilities: { parameter_ui: { num_parts: { widget: 'slider', min: 2, max: 24, step: 1 } } },
      },
    ],
  },
  {
    nodeType: 'auto_rig',
    nodeVersion: 1,
    category: 'mesh_processing',
    label: 'Auto-Rig',
    description: 'Automatic skeleton and skinning weights.',
    inputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH', required: true }],
    outputs: [{ id: 'mesh', label: 'Rigged Mesh', dataType: 'MESH' }],
    supportsModelSelection: true,
    models: [
      {
        id: 'skintokens_auto_rigging',
        name: 'SkinTokens',
        enabled: true,
        ready: true,
        default_parameters: { rig_type: 'humanoid' },
        capabilities: { parameter_ui: { rig_type: { widget: 'pills', options: ['humanoid', 'quadruped', 'auto'] } } },
      },
      {
        id: 'unirig_auto_rigging',
        name: 'UniRig',
        enabled: true,
        ready: true,
        default_parameters: {},
        capabilities: {},
      },
    ],
  },
  {
    nodeType: 'output_mesh',
    nodeVersion: 1,
    category: 'output',
    label: 'Preview / Output Mesh',
    description: 'Terminal mesh preview sink capturing the final pipeline result.',
    inputs: [{ id: 'mesh', label: 'Mesh', dataType: 'MESH', required: true }],
    outputs: [],
    supportsModelSelection: false,
    defaultParameters: { label: 'Final Output' },
  },
];

export function getCatalogEntry(
  nodeType: string,
  catalog: NodeCatalogEntry[] = STATIC_NODE_CATALOG,
): NodeCatalogEntry | undefined {
  return catalog.find((entry) => entry.nodeType === nodeType);
}

export function wouldCreateCycle(
  sourceNodeId: string,
  targetNodeId: string,
  edges: WorkflowFlowEdge[],
): boolean {
  if (sourceNodeId === targetNodeId) return true;
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.source) ?? [];
    list.push(edge.target);
    adjacency.set(edge.source, list);
  }
  const stack = [targetNodeId];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === sourceNodeId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of adjacency.get(current) ?? []) stack.push(next);
  }
  return false;
}

export function validateConnection(
  params: {
    source?: string | null;
    sourceHandle?: string | null;
    target?: string | null;
    targetHandle?: string | null;
  },
  nodes: WorkflowFlowNode[],
  edges: WorkflowFlowEdge[],
  catalog: NodeCatalogEntry[] = STATIC_NODE_CATALOG,
): { valid: boolean; reason?: string } {
  const { source, sourceHandle, target, targetHandle } = params;
  if (!source || !target || !sourceHandle || !targetHandle) {
    return { valid: false, reason: 'Incomplete connection endpoints.' };
  }
  if (source === target) {
    return { valid: false, reason: 'Self-connections are not allowed.' };
  }
  const sourceNode = nodes.find((n) => n.id === source);
  const targetNode = nodes.find((n) => n.id === target);
  if (!sourceNode || !targetNode) {
    return { valid: false, reason: 'Source or target node does not exist.' };
  }
  const sourceSpec = getCatalogEntry(sourceNode.data.nodeType, catalog);
  const targetSpec = getCatalogEntry(targetNode.data.nodeType, catalog);
  if (!sourceSpec || !targetSpec) {
    return { valid: false, reason: 'Unknown node type in catalog.' };
  }
  const outPort = sourceSpec.outputs.find((p) => p.id === sourceHandle);
  const inPort = targetSpec.inputs.find((p) => p.id === targetHandle);
  if (!outPort || !inPort) {
    return { valid: false, reason: 'Invalid source or target port.' };
  }
  if (outPort.dataType !== inPort.dataType) {
    return { valid: false, reason: `Type mismatch: ${outPort.dataType} cannot connect to ${inPort.dataType}.` };
  }
  if (!inPort.multiple && edges.some((e) => e.target === target && e.targetHandle === targetHandle)) {
    return { valid: false, reason: `Input "${inPort.label}" already has a connection.` };
  }
  if (wouldCreateCycle(source, target, edges)) {
    return { valid: false, reason: 'Connection would create a cycle; graphs must be acyclic.' };
  }
  return { valid: true };
}

export function validateWorkflowGraph(
  nodes: WorkflowFlowNode[],
  edges: WorkflowFlowEdge[],
  catalog: NodeCatalogEntry[] = STATIC_NODE_CATALOG,
): ValidationDiagnostic[] {
  const diagnostics: ValidationDiagnostic[] = [];
  if (nodes.length === 0) {
    diagnostics.push({
      id: 'graph-empty',
      severity: 'warning',
      message: 'Graph is empty. Add a node from the left palette.',
    });
    return diagnostics;
  }
  for (const node of nodes) {
    const spec = getCatalogEntry(node.data.nodeType, catalog);
    if (!spec) {
      diagnostics.push({
        id: `unknown-${node.id}`,
        severity: 'error',
        nodeId: node.id,
        message: `Unknown node type "${node.data.nodeType}".`,
      });
      continue;
    }
    if (spec.supportsModelSelection) {
      const selectedModel = spec.models?.find((m) => m.id === node.data.modelId);
      if (!selectedModel) {
        diagnostics.push({
          id: `missing-model-${node.id}`,
          severity: 'error',
          nodeId: node.id,
          message: `${spec.label}: select an enabled model.`,
        });
      } else if (!selectedModel.enabled || !selectedModel.ready) {
        diagnostics.push({
          id: `unavailable-model-${node.id}`,
          severity: 'error',
          nodeId: node.id,
          message: `${spec.label}: model "${selectedModel.name}" is unavailable (${selectedModel.unavailableReason || 'disabled'}).`,
        });
      }
    }
    for (const input of spec.inputs) {
      if (!input.required) continue;
      if (!edges.some((e) => e.target === node.id && e.targetHandle === input.id)) {
        diagnostics.push({
          id: `missing-input-${node.id}-${input.id}`,
          severity: 'error',
          nodeId: node.id,
          portId: input.id,
          message: `${spec.label}: required "${input.label}" (${input.dataType}) input is not connected.`,
        });
      }
    }
    if (
      (node.data.nodeType === 'image_input' || node.data.nodeType === 'mesh_input') &&
      !node.data.inputBindings?.asset_id &&
      !node.data.inputBindings?.file_id
    ) {
      diagnostics.push({
        id: `unbound-input-${node.id}`,
        severity: 'warning',
        nodeId: node.id,
        message: `${spec.label}: no ${node.data.nodeType === 'image_input' ? 'image' : 'mesh'} bound yet (drop or upload to bind).`,
      });
    }
    if (node.data.nodeType === 'text_input' && !String(node.data.parameters?.prompt || '').trim()) {
      diagnostics.push({
        id: `empty-prompt-${node.id}`,
        severity: 'warning',
        nodeId: node.id,
        message: `${spec.label}: prompt text is empty.`,
      });
    }
    if (
      node.data.nodeType === 'texture_pbr' &&
      !edges.some((e) => e.target === node.id && (e.targetHandle === 'image' || e.targetHandle === 'text'))
    ) {
      diagnostics.push({
        id: `unguided-texture-${node.id}`,
        severity: 'warning',
        nodeId: node.id,
        message: `${spec.label}: connect a Reference Image or Prompt for guided texturing.`,
      });
    }
  }
  return diagnostics;
}

export function toCanonicalWorkflowJson(
  name: string,
  nodes: WorkflowFlowNode[],
  edges: WorkflowFlowEdge[],
  viewport: Viewport,
): WorkflowDefinitionV1 {
  return {
    format: 'formesh3d.workflow',
    schema_version: 1,
    metadata: { name: name.trim() || 'Untitled Workflow' },
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.data.nodeType,
      node_version: n.data.nodeVersion,
      position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      parameters: {
        ...(n.data.modelId ? { model_id: n.data.modelId } : {}),
        model_parameters: n.data.parameters ?? {},
      },
      input_bindings: n.data.inputBindings ?? {},
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: { node_id: e.source, port_id: e.sourceHandle || 'output' },
      target: { node_id: e.target, port_id: e.targetHandle || 'input' },
    })),
    viewport,
  };
}

export function findOpenNodePosition(existing: WorkflowFlowNode[]): { x: number; y: number } {
  if (existing.length === 0) return { x: 80, y: 120 };
  const rightmost = existing.reduce((best, n) => (n.position.x > best.position.x ? n : best), existing[0]);
  let candidate = { x: Math.round(rightmost.position.x + 310), y: Math.round(rightmost.position.y) };
  const collides = (pos: { x: number; y: number }) =>
    existing.some((n) => Math.abs(n.position.x - pos.x) < 270 && Math.abs(n.position.y - pos.y) < 170);
  let guard = 0;
  while (collides(candidate) && guard < 12) {
    candidate = { x: candidate.x, y: candidate.y + 190 };
    guard += 1;
  }
  return candidate;
}

export function mapBackendCatalog(
  apiNodes: any[],
  fallbackCatalog: NodeCatalogEntry[] = STATIC_NODE_CATALOG,
): NodeCatalogEntry[] {
  if (!Array.isArray(apiNodes) || apiNodes.length === 0) return fallbackCatalog;
  return apiNodes.map((raw) => {
    const fb = fallbackCatalog.find((c) => c.nodeType === raw.node_type);
    const models: CatalogModelOption[] | undefined = Array.isArray(raw.models)
      ? raw.models.map((m: any) => {
          const fbModel = fb?.models?.find((fm) => fm.id === m.id);
          const enabled = Boolean(m.enabled);
          const ready = Boolean(m.ready);
          return {
            id: String(m.id),
            name: String(m.name || m.id),
            enabled,
            ready,
            unavailableReason: !enabled
              ? 'Disabled in models.yaml'
              : !ready
                ? 'Weights not installed'
                : undefined,
            vram_requirement: m.vram_requirement ?? fbModel?.vram_requirement,
            default_parameters: {
              ...(fbModel?.default_parameters ?? {}),
              ...(m.default_parameters ?? {}),
            },
            capabilities: {
              ...(fbModel?.capabilities ?? {}),
              ...(m.capabilities ?? {}),
            },
          };
        })
      : fb?.models;

    return {
      nodeType: String(raw.node_type),
      nodeVersion: Number(raw.node_version || 1),
      category: (raw.category as NodeCategory) || fb?.category || 'mesh_processing',
      label: String(raw.label || fb?.label || raw.node_type),
      description: String(raw.description || fb?.description || ''),
      inputs: Array.isArray(raw.inputs)
        ? raw.inputs.map((p: any) => ({
            id: String(p.id),
            label: String(p.label),
            dataType: p.data_type as PortDataType,
            required: Boolean(p.required),
            multiple: Boolean(p.multiple),
          }))
        : fb?.inputs ?? [],
      outputs: Array.isArray(raw.outputs)
        ? raw.outputs.map((p: any) => ({
            id: String(p.id),
            label: String(p.label),
            dataType: p.data_type as PortDataType,
            required: Boolean(p.required),
            multiple: Boolean(p.multiple),
          }))
        : fb?.outputs ?? [],
      supportsModelSelection: Boolean(raw.supports_model_selection),
      models,
      defaultParameters: raw.default_parameters ?? fb?.defaultParameters ?? {},
    };
  });
}

export function fromCanonicalWorkflowJson(
  doc: Partial<WorkflowDefinitionV1>,
  catalog: NodeCatalogEntry[] = STATIC_NODE_CATALOG,
): {
  name: string;
  nodes: WorkflowFlowNode[];
  edges: WorkflowFlowEdge[];
  viewport: Viewport;
} {
  const nodes: WorkflowFlowNode[] = (Array.isArray(doc.nodes) ? doc.nodes : []).map((n, idx) => {
    const spec = getCatalogEntry(n.type, catalog);
    const paramsObj = (n.parameters && typeof n.parameters === 'object' ? n.parameters : {}) as Record<string, unknown>;
    const modelId = typeof paramsObj.model_id === 'string' ? paramsObj.model_id : undefined;
    const nestedParams =
      paramsObj.model_parameters && typeof paramsObj.model_parameters === 'object'
        ? (paramsObj.model_parameters as Record<string, unknown>)
        : {};
    const flatParams: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(paramsObj)) {
      if (k !== 'model_id' && k !== 'model_parameters') flatParams[k] = v;
    }

    return {
      id: String(n.id || `node-${idx + 1}`),
      type: 'workflowNode',
      position: {
        x: Number(n.position?.x ?? 80 + idx * 280),
        y: Number(n.position?.y ?? 120),
      },
      data: {
        nodeType: String(n.type),
        nodeVersion: Number(n.node_version || spec?.nodeVersion || 1),
        label: spec?.label || String(n.type),
        category: spec?.category || 'mesh_processing',
        modelId,
        parameters: { ...flatParams, ...nestedParams },
        inputBindings: (n.input_bindings && typeof n.input_bindings === 'object'
          ? n.input_bindings
          : {}) as Record<string, string>,
      },
    };
  });

  const edges: WorkflowFlowEdge[] = (Array.isArray(doc.edges) ? doc.edges : []).map((e, idx) => ({
    id: String(e.id || `edge-${idx + 1}`),
    source: String(e.source?.node_id || ''),
    sourceHandle: String(e.source?.port_id || 'output'),
    target: String(e.target?.node_id || ''),
    targetHandle: String(e.target?.port_id || 'input'),
  }));

  return {
    name: doc.metadata?.name || 'Untitled Workflow',
    nodes,
    edges,
    viewport: {
      x: Number(doc.viewport?.x ?? 0),
      y: Number(doc.viewport?.y ?? 0),
      zoom: Number(doc.viewport?.zoom ?? 1),
    },
  };
}
