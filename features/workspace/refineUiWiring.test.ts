import { describe, expect, it } from 'bun:test';
import { STATIC_NODE_CATALOG } from './Workflows/workflowCore';
import { isDerivedWorkspaceAsset } from './store/workspaceSlices';
import { isKnownWorkspaceRoute, parseWorkspaceRouteIdentity } from './lib/workspaceRouteContract';

describe('Phase 2 Hi3D Refine UI wiring', () => {
  it('exposes mesh_refinement node in static workflow catalog with MESH + IMAGE -> MESH', () => {
    const node = STATIC_NODE_CATALOG.find((n) => n.nodeType === 'mesh_refinement');
    expect(node).toBeDefined();
    expect(node?.inputs.map((i) => `${i.id}:${i.dataType}`)).toEqual(['mesh:MESH', 'image:IMAGE']);
    expect(node?.outputs.map((o) => `${o.id}:${o.dataType}`)).toEqual(['mesh:MESH']);
    const hi3d = node?.models.find((m) => m.id === 'hi3d_v10_mesh_refinement');
    expect(hi3d).toBeDefined();
    expect(hi3d?.enabled).toBe(true);
    expect(hi3d?.default_parameters).toEqual({});
    expect(hi3d?.capabilities).toEqual({});
  });

  it('supports /workspace/refine and /workspace/refine/<workspace_id> routes', () => {
    expect(isKnownWorkspaceRoute(['refine'])).toBe(true);
    expect(isKnownWorkspaceRoute(['refine', 'mesh_abc123'])).toBe(true);
    expect(parseWorkspaceRouteIdentity('/workspace/refine/mesh_abc123')).toEqual({
      tool: 'refine',
      routeId: 'mesh_abc123',
      workspaceId: 'mesh_abc123',
      legacyJobId: null,
    });
  });

  it('classifies refine assets, job IDs, and workspace refine paths as derived', () => {
    expect(isDerivedWorkspaceAsset({ operation_type: 'refine' })).toBe(true);
    expect(isDerivedWorkspaceAsset({ id: 'refine_abc123' })).toBe(true);
    expect(isDerivedWorkspaceAsset({ id: 'mesh_refinement_xyz' })).toBe(true);
    expect(isDerivedWorkspaceAsset({ source: { subfolder: 'refine' } as any })).toBe(true);
    expect(isDerivedWorkspaceAsset({ operation_type: 'generate', id: 'gen_123' })).toBe(false);
  });
});
