import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findOpenNodePosition,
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
});
