import { describe, expect, it } from 'bun:test';
import { resolveKind, buildLowDefaults, lowestValue } from './ModelAdvancedParams';

describe('resolveKind', () => {
  it('maps sdf_resolution to pills from capability', () => {
    const kind = resolveKind('sdf_resolution', 1024, {
      supported_geometry_resolutions: [512, 768, 1024],
    });
    expect(kind?.kind).toBe('pills');
    if (kind?.kind === 'pills') expect(kind.options).toEqual([512, 768, 1024]);
  });

  it('maps boolean feature flags to toggle', () => {
    expect(resolveKind('enable_flashvdm', true, {})?.kind).toBe('toggle');
    expect(resolveKind('enable_realesrgan', false, {})?.kind).toBe('toggle');
  });

  it('maps octree_resolution to pills from capability', () => {
    const kind = resolveKind('octree_resolution', 512, {
      octree_resolutions: [256, 384, 512],
    });
    expect(kind?.kind).toBe('pills');
    if (kind?.kind === 'pills') expect(kind.options).toEqual([256, 384, 512]);
  });

  it('maps string params with no options to text input', () => {
    expect(resolveKind('method', 'semantic', {})?.kind).toBe('text');
    expect(resolveKind('checkpoint', 'ARDY-Core-RP-20FPS-Horizon40', {})?.kind).toBe('text');
  });

  it('uses capability ranges for sliders', () => {
    const kind = resolveKind('num_inference_steps', 50, {
      inference_steps: { min: 20, max: 60, step: 5 },
    });
    expect(kind).toEqual({ kind: 'slider', min: 20, max: 60, step: 5 });
  });

  it('skips nested sampler dicts', () => {
    expect(resolveKind('sparse_1024_sampler_params', { num_inference_steps: 15 }, {})).toBeNull();
  });

  it('picks lowest resolution and slider minimum', () => {
    expect(lowestValue('sdf_resolution', 1024, { supported_geometry_resolutions: [512, 768, 1024] })).toBe(512);
    expect(lowestValue('num_inference_steps', 50, { inference_steps: { min: 20, max: 60, step: 5 } })).toBe(20);
  });

  it('builds low defaults and skips nested profiles', () => {
    const low = buildLowDefaults({
      id: 'x', feature: 'image_to_raw_mesh', status: 'ready',
      weights_available: true, weights_downloadable: true, readiness_reason: '', cuda_available: true,
      default_parameters: { sdf_resolution: 1024, sparse_1024_sampler_params: { steps: 15 }, enable_flashvdm: true },
      capabilities: { supported_geometry_resolutions: [512, 768, 1024] },
    });
    expect(low).toEqual({ sdf_resolution: 512, enable_flashvdm: false });
  });
});
