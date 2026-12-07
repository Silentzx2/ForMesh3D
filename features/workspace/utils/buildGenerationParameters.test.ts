import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGenerationParameters,
  getNativeTargetCapability,
} from './buildGenerationParameters';
import type { GenerationSettings } from '../types';
import type { NativeTargetSpec } from './buildGenerationParameters';

const nativeTargetSpecs: Record<string, NativeTargetSpec> = {
  stable_fast_3d_image_to_3d: {
    capability: 'NATIVE_INDIRECT_CONTROL', parameter_name: 'vertex_count', parameter_unit: 'vertices',
    semantics: 'Indirect triangle budget via vertex_count; upstream treats it as a resolution hint, exact triangle output not guaranteed.',
    reaches_upstream: true, evidence: 'SF3D adapter passes derived vertex_count into its generation pipeline.',
    value_mapping: { strategy: 'floor_divide', divisor: 2, minimum: 100 },
  },
  triposg_image_to_3d: {
    capability: 'NATIVE_MAX_LIMIT', parameter_name: 'faces', parameter_unit: 'faces',
    semantics: 'Upstream faces is a post-generation decimation cap, not a generation-time triangle target.',
    reaches_upstream: false, evidence: 'TripoSG only maps this to faces when postprocessing is enabled.',
    value_mapping: { strategy: 'identity' },
  },
  hunyuan3d_shape_v21_image_to_3d: {
    capability: 'NATIVE_INDIRECT_CONTROL', parameter_name: 'octree_resolution', parameter_unit: 'resolution',
    semantics: 'Indirect detail control via octree_resolution; does not specify a final triangle count.',
    reaches_upstream: true, evidence: 'Hunyuan3D-2.1 uses octree_resolution as a generation-time hint.',
    value_mapping: { strategy: 'sqrt_scaled_step', divisor: 1000, minimum: 160, maximum: 512, step: 16 },
  },
  hunyuan3d_dit_v2_mini_turbo_image_to_3d: {
    capability: 'NATIVE_INDIRECT_CONTROL', parameter_name: 'octree_resolution', parameter_unit: 'resolution',
    semantics: 'Indirect detail control via octree_resolution; does not specify a final triangle count.',
    reaches_upstream: true, evidence: 'Hunyuan3D Mini Turbo uses octree_resolution as a generation-time hint.',
    value_mapping: { strategy: 'sqrt_scaled_step', divisor: 1000, minimum: 160, maximum: 512, step: 16 },
  },
  pixal3d_image_to_3d: {
    capability: 'NATIVE_INDIRECT_CONTROL', parameter_name: 'pipeline_type', parameter_unit: null,
    semantics: 'Indirect detail control via pipeline_type preset; does not specify a final triangle count.',
    reaches_upstream: true, evidence: 'Pixal3D uses pipeline_type presets as indirect resolution controls.',
    value_mapping: { strategy: 'constant', value: '1536_cascade' },
  },
  trellis_image_to_3d: {
    capability: 'UNSUPPORTED', parameter_name: null, parameter_unit: null,
    semantics: 'No native face-count parameter; target is logged only, never enforced.',
    reaches_upstream: false, evidence: 'TRELLIS upstream has no direct generation-time face-count control.',
  },
  trellis2_image_to_3d: {
    capability: 'UNSUPPORTED', parameter_name: null, parameter_unit: null,
    semantics: 'No native face-count parameter; target is logged only, never enforced.',
    reaches_upstream: false, evidence: 'TRELLIS.2 upstream has no direct generation-time face-count control.',
  },
  taoflowforge_image_to_3d: {
    capability: 'UNVERIFIED', parameter_name: null, parameter_unit: null,
    semantics: 'target_num_vertices is unwired; capability not yet verified.',
    reaches_upstream: false, evidence: 'TaoFlowForge target_num_vertices is not connected to generation.',
  },
};



describe('buildGenerationParameters', () => {
  const baseSettings: GenerationSettings = {
    mode: 'image-to-3d',
    image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    imageName: 'test_character.png',
    aiModel: 'hunyuan3d_dit_v2_mini_turbo_image_to_3d',
    textureQuality: 'high',
    quadTopology: false,
    topologyMode: 'triangle',
    seed: 42,
    removeBackground: true,
    autoOptimizeSettings: { targetPolycount: 100000 },
    polycount: 600000,
    enablePostprocess: true,
    generateTexture: true,
    highResolutionNormalBaking: true,
  };

  it('preserves texture options when enablePostprocess is false', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      enablePostprocess: false,
      generateTexture: true,
      textureQuality: 'high', // maps to 4K / 4096
      highResolutionNormalBaking: true,
    };

    const result = buildGenerationParameters(settings);

    // Texture options must NOT be forced to false
    assert.equal(result.body.texture_enabled, true);
    assert.equal(result.body.texture_resolution, 4096);
    assert.equal(result.body.bake_normal_maps, true);

    // Postprocess decimation/LODs must be disabled
    assert.equal(result.body.enable_postprocess, false);
    assert.equal(result.body.target_polycount, 0);
    assert.equal(result.body.topology_mode, 'triangle');
    assert.equal(result.body.quad_topology, false);
    assert.equal(result.body.generate_lod, false);
  });

  it('passes target_polycount (up to 1M) and topology_mode when enablePostprocess is true', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      enablePostprocess: true,
      polycount: 1000000,
      topologyMode: 'quad',
      quadTopology: true,
    };

    const result = buildGenerationParameters(settings);

    assert.equal(result.body.enable_postprocess, true);
    assert.equal(result.body.target_polycount, 1000000);
    assert.equal(result.body.topology_mode, 'quad');
    assert.equal(result.body.quad_topology, true);
  });

  it('passes native_target_polycount when enablePostprocess is false (native extraction path)', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      enablePostprocess: false,
      polycount: 50000,
    };

    const result = buildGenerationParameters(settings);

    assert.equal(result.body.enable_postprocess, false);
    assert.equal(result.body.target_polycount, 0);
    assert.equal(result.body.native_target_polycount, 50000);
  });

  it('clamps native_target_polycount to 1M maximum', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      enablePostprocess: false,
      polycount: 2000000,
    };

    const result = buildGenerationParameters(settings);

    assert.equal(result.body.native_target_polycount, 1000000);
  });

  it('sets native_target_polycount to 0 when no polycount is requested', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      enablePostprocess: false,
      polycount: 0,
    };

    const result = buildGenerationParameters(settings);

    assert.equal(result.body.enable_postprocess, false);
    assert.equal(result.body.target_polycount, 0);
    assert.equal(result.body.native_target_polycount, 0);
  });

  it('matches model_preference with user selected AI model', () => {
    const models = [
      'hunyuan3d_dit_v2_mini_turbo_image_to_3d',
      'taoflowforge_image_to_3d',
      'pixal3d_image_to_3d',
    ];

    for (const modelId of models) {
      const settings: GenerationSettings = {
        ...baseSettings,
        aiModel: modelId,
      };
      const result = buildGenerationParameters(settings);
      assert.equal(result.body.model_preference, modelId);
    }
  });

  it('uses imageName for asset_name and cleanStem', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      imageName: 'my_awesome_robot.png',
    };

    const result = buildGenerationParameters(settings);
    assert.equal(result.body.asset_name, 'my_awesome_robot');
    assert.equal(result.body.image_name, 'my_awesome_robot');
  });

  it('honors texture disable when user explicitly turns texture off', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      enablePostprocess: true,
      generateTexture: false,
      texture_enabled: false,
    };
    const result = buildGenerationParameters(settings);
    assert.equal(result.body.texture_enabled, false);
  });

  it('routes TripoSR generation to raw geometry when texture is disabled', () => {
    const result = buildGenerationParameters({
      ...baseSettings, aiModel: 'triposr_image_to_3d',
      generateTexture: false, texture_enabled: false,
    }, { raw_mesh: true, supports_texture: true });
    assert.equal(result.endpoint, '/api/v1/generate');
    assert.equal(result.body.model_preference, 'triposr_image_to_3d');
    assert.equal(result.body.texture_enabled, false);
    assert.equal(result.body.texture_resolution, undefined);
  });

  it('routes TripoSR generation to the optional bake path when texture is enabled', () => {
    const result = buildGenerationParameters({
      ...baseSettings, aiModel: 'triposr_image_to_3d',
      generateTexture: true, texture_enabled: true, textureResolution: '2K',
    }, { raw_mesh: true, supports_texture: true });
    assert.equal(result.endpoint, '/api/v1/generate');
    assert.equal(result.body.model_preference, 'triposr_image_to_3d');
    assert.equal(result.body.texture_enabled, true);
    assert.equal(result.body.texture_resolution, 2048);
  });

  it('uses the canonical generation endpoint for textured-only models (SF3D)', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      aiModel: 'stable_fast_3d_image_to_3d',
      enablePostprocess: false,
      generateTexture: true,
    };
    const result = buildGenerationParameters(settings, { supports_texture: true, native_target: nativeTargetSpecs.stable_fast_3d_image_to_3d });
    assert.equal(result.endpoint, '/api/v1/generate');
    assert.equal(result.body.texture_enabled, true);
    assert.equal(result.body.model_preference, 'stable_fast_3d_image_to_3d');
  });

  it('uses the canonical generation endpoint for SF3D even when texture is disabled', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      aiModel: 'stable_fast_3d_image_to_3d',
      enablePostprocess: false,
      generateTexture: false,
      texture_enabled: false,
    };
    const result = buildGenerationParameters(settings, { supports_texture: true });
    assert.equal(result.endpoint, '/api/v1/generate');
    assert.equal(result.body.texture_enabled, false);
  });

  it('keeps raw model selection on the canonical generation endpoint when texture is enabled', () => {
    const settings: GenerationSettings = {
      ...baseSettings,
      aiModel: 'hunyuan3d_shape_v21_image_to_3d',
      enablePostprocess: false,
      generateTexture: true,
    };
    const result = buildGenerationParameters(settings, { raw_mesh: true });
    assert.equal(result.endpoint, '/api/v1/generate');
    assert.equal(result.body.texture_enabled, true);
  });

  describe('getNativeTargetCapability', () => {
    it('classifies SF3D as NATIVE_INDIRECT_CONTROL with vertex_count', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.stable_fast_3d_image_to_3d);
      assert.equal(cap.capability, 'NATIVE_INDIRECT_CONTROL');
      assert.equal(cap.parameterName, 'vertex_count');
      assert.equal(cap.reachesUpstream, true);
      assert.ok(cap.evidence.length > 0);
    });

    it('classifies TripoSG as NATIVE_MAX_LIMIT with faces (post-process only)', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.triposg_image_to_3d);
      assert.equal(cap.capability, 'NATIVE_MAX_LIMIT');
      assert.equal(cap.parameterName, 'faces');
      assert.equal(cap.reachesUpstream, false);
    });

    it('classifies Hunyuan3D v2.1 as NATIVE_INDIRECT_CONTROL with octree_resolution', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.hunyuan3d_shape_v21_image_to_3d);
      assert.equal(cap.capability, 'NATIVE_INDIRECT_CONTROL');
      assert.equal(cap.parameterName, 'octree_resolution');
      assert.equal(cap.reachesUpstream, true);
    });

    it('classifies Hunyuan3D Mini Turbo as NATIVE_INDIRECT_CONTROL with octree_resolution', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.hunyuan3d_dit_v2_mini_turbo_image_to_3d);
      assert.equal(cap.capability, 'NATIVE_INDIRECT_CONTROL');
      assert.equal(cap.parameterName, 'octree_resolution');
      assert.equal(cap.reachesUpstream, true);
    });

    it('classifies TRELLIS as UNSUPPORTED (no native face count)', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.trellis_image_to_3d);
      assert.equal(cap.capability, 'UNSUPPORTED');
      assert.equal(cap.reachesUpstream, false);
    });

    it('classifies TRELLIS.2 as UNSUPPORTED', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.trellis2_image_to_3d);
      assert.equal(cap.capability, 'UNSUPPORTED');
      assert.equal(cap.reachesUpstream, false);
    });

    it('classifies Pixal3D as NATIVE_INDIRECT_CONTROL', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.pixal3d_image_to_3d);
      assert.equal(cap.capability, 'NATIVE_INDIRECT_CONTROL');
      assert.equal(cap.reachesUpstream, true);
    });

    it('classifies TaoFlowForge as UNVERIFIED (target_num_vertices unwired)', () => {
      const cap = getNativeTargetCapability(nativeTargetSpecs.taoflowforge_image_to_3d);
      assert.equal(cap.capability, 'UNVERIFIED');
      assert.equal(cap.reachesUpstream, false);
    });

    it('classifies unknown model as UNVERIFIED', () => {
      const cap = getNativeTargetCapability(undefined);
      assert.equal(cap.capability, 'UNVERIFIED');
      assert.equal(cap.reachesUpstream, false);
    });

    it('passes native parameter into model_parameters via buildGenerationParameters', () => {
      const settings: GenerationSettings = {
        ...baseSettings,
        aiModel: 'stable_fast_3d_image_to_3d',
        polycount: 100000,
        enablePostprocess: false,
        generateTexture: false,
      };
      const result = buildGenerationParameters(settings, {
        supports_texture: true,
        native_target: nativeTargetSpecs.stable_fast_3d_image_to_3d,
      });
      assert.equal(result.nativeTargetMapping.capability, 'NATIVE_INDIRECT_CONTROL');
      assert.equal(result.modelParameters.vertex_count, 50000); // 100000 / 2
    });

    it('passes TripoSG faces parameter into model_parameters', () => {
      const settings: GenerationSettings = {
        ...baseSettings,
        aiModel: 'triposg_image_to_3d',
        polycount: 200000,
        enablePostprocess: false,
      };
      const result = buildGenerationParameters(settings, { native_target: nativeTargetSpecs.triposg_image_to_3d });
      assert.equal(result.nativeTargetMapping.capability, 'NATIVE_MAX_LIMIT');
      assert.equal(result.modelParameters.faces, 200000);
    });

    it('passes Pixal3D pipeline_type string into model_parameters', () => {
      const settings: GenerationSettings = {
        ...baseSettings,
        aiModel: 'pixal3d_image_to_3d',
        polycount: 150000,
        enablePostprocess: false,
      };
      const result = buildGenerationParameters(settings, { native_target: nativeTargetSpecs.pixal3d_image_to_3d });
      assert.equal(result.nativeTargetMapping.capability, 'NATIVE_INDIRECT_CONTROL');
      assert.equal(result.modelParameters.pipeline_type, '1536_cascade');
    });
  });
});
