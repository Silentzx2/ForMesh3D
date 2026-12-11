import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { flattenParams, resolveKind } from '../components/ModelAdvancedParams';
import {
  CATEGORY_LABELS,
  findOpenNodePosition,
  ensureWorkflowWorkspace,
  fromCanonicalWorkflowJson,
  getCatalogEntry,
  mapBackendCatalog,
  toCanonicalWorkflowJson,
  validateConnection,
  validateWorkflowGraph,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
} from './workflowCore';

function makeNode(
  id: string,
  nodeType: string,
  modelId?: string,
): WorkflowFlowNode {
  return {
    id,
    type: 'workflowNode',
    position: { x: 100, y: 100 },
    data: {
      nodeType,
      nodeVersion: 1,
      label: nodeType,
      category: nodeType.endsWith('_input') ? 'input' : 'generation',
      modelId,
      parameters: {},
      inputBindings: {},
    },
  };
}

describe('workflow workspace provisioning', () => {
  it('reuses the selected workspace without creating another', async () => {
    let createCalls = 0;
    const workspaceId = await ensureWorkflowWorkspace('existing_workspace', async () => {
      createCalls += 1;
      return 'unexpected_workspace';
    });
    assert.equal(workspaceId, 'existing_workspace');
    assert.equal(createCalls, 0);
  });

  it('creates a workspace when the editor has no selected workspace', async () => {
    let createCalls = 0;
    const workspaceId = await ensureWorkflowWorkspace(null, async () => {
      createCalls += 1;
      return 'workflow_ab12cd';
    });
    assert.equal(workspaceId, 'workflow_ab12cd');
    assert.equal(createCalls, 1);
  });

  it('fails closed when workspace creation returns no ID', async () => {
    await assert.rejects(
      ensureWorkflowWorkspace(undefined, async () => ''),
      /valid workspace ID/,
    );
  });
});

describe('workflowCore connection & DAG validation', () => {
  it('accepts compatible IMAGE -> IMAGE connection and rejects type mismatches', () => {
    const img = makeNode('n1', 'image_input');
    const gen = makeNode('n2', 'image_to_3d', 'hunyuan3d_shape_v21_image_to_3d');
    const retopo = makeNode('n3', 'retopology', 'triflow_retopology');

    assert.equal(
      validateConnection(
        { source: 'n1', sourceHandle: 'image', target: 'n2', targetHandle: 'image' },
        [img, gen],
        [],
      ).valid,
      true,
    );

    const mismatch = validateConnection(
      { source: 'n1', sourceHandle: 'image', target: 'n3', targetHandle: 'mesh' },
      [img, retopo],
      [],
    );
    assert.equal(mismatch.valid, false);
    assert.match(mismatch.reason ?? '', /Type mismatch/);
  });

  it('rejects self-connections, duplicate single inputs, and cycles', () => {
    const gen = makeNode('n1', 'image_to_3d', 'hunyuan3d_shape_v21_image_to_3d');
    const retopo = makeNode('n2', 'retopology', 'triflow_retopology');
    const uv = makeNode('n3', 'uv_unwrap', 'partuv_uv_unwrapping');

    assert.equal(
      validateConnection({ source: 'n1', sourceHandle: 'mesh', target: 'n1', targetHandle: 'image' }, [gen], []).valid,
      false,
    );

    const existingEdges: WorkflowFlowEdge[] = [
      { id: 'e1', source: 'n1', sourceHandle: 'mesh', target: 'n2', targetHandle: 'mesh' },
      { id: 'e2', source: 'n2', sourceHandle: 'mesh', target: 'n3', targetHandle: 'mesh' },
    ];

    assert.equal(
      validateConnection(
        { source: 'n3', sourceHandle: 'mesh', target: 'n2', targetHandle: 'mesh' },
        [gen, retopo, uv],
        existingEdges,
      ).valid,
      false,
    );
  });

  it('validates missing required inputs, disabled models, and clean graphs', () => {
    const img = makeNode('n1', 'image_input');
    img.data.inputBindings = { file_id: 'file_123' };
    const genDisabled = makeNode('n2', 'image_to_3d', 'direct3d_s2_image_to_3d');
    const diagnostics = validateWorkflowGraph([img, genDisabled], []);
    assert.equal(diagnostics.some((d) => d.severity === 'error' && /unavailable/i.test(d.message)), true);
    assert.equal(diagnostics.some((d) => d.severity === 'error' && /required/i.test(d.message)), true);

    const genValid = makeNode('n2', 'image_to_3d', 'hunyuan3d_shape_v21_image_to_3d');
    const validDiags = validateWorkflowGraph(
      [img, genValid],
      [{ id: 'e1', source: 'n1', sourceHandle: 'image', target: 'n2', targetHandle: 'image' }],
    );
    assert.equal(validDiags.filter((d) => d.severity === 'error').length, 0);
  });

  it('supports connecting text_input to image_to_3d and texture_pbr and warns on unbound inputs', () => {
    const txt = makeNode('t1', 'text_input');
    const mesh = makeNode('m1', 'mesh_input');
    const tex = makeNode('tex1', 'texture_pbr', 'hunyuan3d_paint_v21_image_mesh_painting');
    assert.equal(
      validateConnection({ source: 't1', sourceHandle: 'text', target: 'tex1', targetHandle: 'text' }, [txt, tex], []).valid,
      true,
    );
    const diags = validateWorkflowGraph(
      [txt, mesh, tex],
      [
        { id: 'e1', source: 'm1', sourceHandle: 'mesh', target: 'tex1', targetHandle: 'mesh' },
        { id: 'e2', source: 't1', sourceHandle: 'text', target: 'tex1', targetHandle: 'text' },
      ],
    );
    assert.equal(diags.some((d) => d.severity === 'warning' && d.nodeId === 't1'), true);
    assert.equal(diags.some((d) => d.severity === 'warning' && d.nodeId === 'm1'), true);
    assert.equal(diags.some((d) => d.severity === 'error'), false);
  });

  it('serializes to canonical formesh3d.workflow v1 JSON', () => {
    const img = makeNode('n1', 'image_input');
    const doc = toCanonicalWorkflowJson('My Graph', [img], [], { x: 10, y: 20, zoom: 1 });
    assert.equal(doc.format, 'formesh3d.workflow');
    assert.equal(doc.schema_version, 1);
    assert.equal(doc.metadata.name, 'My Graph');
    assert.equal(doc.nodes.length, 1);
    assert.equal(doc.nodes[0].type, 'image_input');
  });

  it('finds a non-overlapping position for palette-added nodes', () => {
    assert.deepEqual(findOpenNodePosition([]), { x: 80, y: 120 });
    const n1 = makeNode('n1', 'image_input');
    const pos = findOpenNodePosition([n1]);
    assert.equal(pos.x >= n1.position.x + 270, true);
  });

  it('round-trips canonical JSON and maps backend catalog entries', () => {
    const img = makeNode('n1', 'image_input');
    const gen = makeNode('n2', 'image_to_3d', 'hunyuan3d_shape_v21_image_to_3d');
    gen.data.parameters = { num_inference_steps: 25 };
    const canonical = toCanonicalWorkflowJson('Roundtrip', [img, gen], [
      { id: 'e1', source: 'n1', sourceHandle: 'image', target: 'n2', targetHandle: 'image' },
    ], { x: 5, y: 15, zoom: 1.2 });

    const hydrated = fromCanonicalWorkflowJson(canonical);
    assert.equal(hydrated.name, 'Roundtrip');
    assert.equal(hydrated.nodes.length, 2);
    assert.equal(hydrated.nodes[1].data.modelId, 'hunyuan3d_shape_v21_image_to_3d');
    assert.equal(hydrated.nodes[1].data.parameters.num_inference_steps, 25);
    assert.equal(hydrated.edges[0].sourceHandle, 'image');

    const mapped = mapBackendCatalog([
      {
        node_type: 'image_to_3d',
        node_version: 1,
        label: 'Image to 3D',
        category: 'generation',
        description: 'Desc',
        supports_model_selection: true,
        inputs: [{ id: 'image', label: 'Image', data_type: 'IMAGE', required: true }],
        outputs: [{ id: 'mesh', label: 'Mesh', data_type: 'MESH' }],
        models: [
          {
            id: 'hunyuan3d_shape_v21_image_to_3d',
            name: 'Hunyuan3D Shape v2.1',
            enabled: true,
            ready: false,
            default_parameters: { num_inference_steps: 30 },
          },
        ],
      },
    ]);
    assert.equal(mapped[0].models?.[0].ready, false);
    assert.equal(mapped[0].models?.[0].unavailableReason, 'Weights not installed');
  });

  it('supports terminal output_mesh node validation and workflow extra params when default skip keys are disabled', () => {
    const outSpec = getCatalogEntry('output_mesh');
    assert.equal(outSpec?.category, 'output');
    assert.equal(CATEGORY_LABELS.output, 'Output');
    assert.equal(outSpec?.inputs.length, 1);
    assert.equal(outSpec?.outputs.length, 0);

    const img = makeNode('n1', 'image_input');
    img.data.inputBindings = { file_id: 'file_1' };
    const gen = makeNode('n2', 'image_to_3d', 'hunyuan3d_shape_v21_image_to_3d');
    const out = makeNode('n3', 'output_mesh');
    out.data.category = 'output';

    const missingUpstream = validateWorkflowGraph(
      [img, gen, out],
      [{ id: 'e1', source: 'n1', sourceHandle: 'image', target: 'n2', targetHandle: 'image' }],
    );
    assert.equal(
      missingUpstream.some((d) => d.severity === 'error' && d.nodeId === 'n3'),
      true,
    );

    const complete = validateWorkflowGraph(
      [img, gen, out],
      [
        { id: 'e1', source: 'n1', sourceHandle: 'image', target: 'n2', targetHandle: 'image' },
        { id: 'e2', source: 'n2', sourceHandle: 'mesh', target: 'n3', targetHandle: 'mesh' },
      ],
    );
    assert.equal(complete.filter((d) => d.severity === 'error').length, 0);

    const sampleParams = {
      seed: 42,
      texture_resolution: 2048,
      target_polycount: 50000,
      poly_type: 'quad',
      output_format: 'glb',
      num_inference_steps: 50,
    };
    const defaultPanelKeys = flattenParams(sampleParams).map((p) => p.path);
    assert.equal(defaultPanelKeys.includes('seed'), false);
    assert.equal(defaultPanelKeys.includes('texture_resolution'), false);
    assert.equal(defaultPanelKeys.includes('target_polycount'), false);

    const workflowKeys = flattenParams(sampleParams, undefined, false).map((p) => p.path);
    assert.deepEqual(workflowKeys, [
      'seed',
      'texture_resolution',
      'target_polycount',
      'poly_type',
      'output_format',
      'num_inference_steps',
    ]);

    assert.deepEqual(
      resolveKind('seed', 42, { parameter_ui: { seed: { widget: 'number', min: 0 } } }),
      { kind: 'number', min: 0 },
    );
    assert.deepEqual(
      resolveKind('faces', -1, { parameter_ui: { faces: { widget: 'number', min: -1 } } }),
      { kind: 'number', min: -1 },
    );

    assert.deepEqual(
      resolveKind('resolution', 512, {}, { widget: 'select', options: [512, 1024] }),
      { kind: 'select', options: [512, 1024] },
    );
    assert.deepEqual(
      resolveKind('enabled_mode', true, {}, { widget: 'select', options: [true, false] }),
      { kind: 'select', options: [true, false] },
    );
  });

  it('backfills missing schema defaults on reopen without overwriting saved falsey values', () => {
    const liveCatalog = mapBackendCatalog([
      {
        node_type: 'image_to_3d',
        node_version: 1,
        label: 'Image to 3D',
        category: 'generation',
        description: 'Desc',
        supports_model_selection: true,
        inputs: [{ id: 'image', label: 'Image', data_type: 'IMAGE', required: true }],
        outputs: [{ id: 'mesh', label: 'Mesh', data_type: 'MESH' }],
        models: [
          {
            id: 'direct3d_s2_image_to_3d',
            name: 'Direct3D-S2',
            enabled: true,
            ready: true,
            default_parameters: {
              sdf_resolution: 1024,
              remove_interior: true,
              dense_sampler_params: { num_inference_steps: 50, guidance_scale: 7.0 },
            },
            parameters: {
              sdf_resolution: { type: 'integer', default: 1024, options: [512, 1024], widget: 'pills', owner: 'model', visibility: 'visible' },
              remove_interior: { type: 'boolean', default: true, widget: 'toggle', owner: 'model', visibility: 'visible' },
              'dense_sampler_params.num_inference_steps': { type: 'integer', default: 50, min: 1, max: 100, step: 1, widget: 'slider', owner: 'model', visibility: 'visible' },
              'dense_sampler_params.guidance_scale': { type: 'number', default: 7.0, min: 0, max: 20, step: 0.5, widget: 'slider', owner: 'model', visibility: 'visible' },
            },
          },
        ],
      },
    ]);

    const reopened = fromCanonicalWorkflowJson(
      {
        format: 'formesh3d.workflow',
        schema_version: 1,
        metadata: { name: 'Saved' },
        nodes: [
          {
            id: 'n1',
            type: 'image_to_3d',
            node_version: 1,
            position: { x: 0, y: 0 },
            parameters: {
              model_id: 'direct3d_s2_image_to_3d',
              model_parameters: {
                remove_interior: false,
                dense_sampler_params: { num_inference_steps: 20 },
              },
            },
            input_bindings: {},
          },
        ],
        edges: [],
      },
      liveCatalog,
    );

    assert.deepEqual(reopened.nodes[0].data.parameters, {
      sdf_resolution: 1024,
      remove_interior: false,
      dense_sampler_params: { num_inference_steps: 20, guidance_scale: 7.0 },
    });
  });
});
