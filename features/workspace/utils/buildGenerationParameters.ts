/**
 * Build generation parameters for model inference.
 * Pure function - no React dependencies, fully testable.
 *
 * Output settings and production budgets are separated from adapter inference.
 * Adapter-owned inference profiles are authoritative.
 */

import type { GenerationSettings } from '../types.ts';

/** Native target capability classification from models.yaml. */
export type NativeTargetCapability =
  | 'NATIVE_EXACT_TARGET'
  | 'NATIVE_TARGET_APPROXIMATE'
  | 'NATIVE_MAX_LIMIT'
  | 'NATIVE_INDIRECT_CONTROL'
  | 'UNSUPPORTED'
  | 'UNVERIFIED';

/** Supported generic converters for YAML-declared native target values. */
export type NativeTargetValueMapping =
  | { strategy: 'identity' }
  | { strategy: 'floor_divide'; divisor: number; minimum?: number }
  | { strategy: 'sqrt_scaled_step'; divisor: number; minimum: number; maximum: number; step: number }
  | { strategy: 'constant'; value: number | string };

/** Per-model native target declaration supplied by the canonical model manifest. */
export interface NativeTargetSpec {
  capability: NativeTargetCapability;
  parameter_name: string | null;
  parameter_unit: 'vertices' | 'faces' | 'triangles' | 'resolution' | null;
  semantics: string;
  reaches_upstream: boolean;
  evidence: string;
  value_mapping?: NativeTargetValueMapping;
}

/** Mapping from user target triangles to the selected model's native parameter. */
export interface NativeTargetMapping {
  capability: NativeTargetCapability;
  parameterName: string | null;
  parameterValue?: number | string | null;
  parameterUnit: 'vertices' | 'faces' | 'triangles' | 'resolution' | null;
  semantics: string;
  reachesUpstream: boolean;
  evidence: string;
  mapValue?: (triangles: number) => number | string | null;
}

export interface ModelCapabilities {
  raw_mesh?: boolean;
  paint_autochain?: boolean;
  supports_texture?: boolean;
  native_target?: NativeTargetSpec;
}

/** Interpret a generic converter declared in YAML; no model IDs live in this module. */
function createNativeTargetValueMapper(
  mapping?: NativeTargetValueMapping,
): ((triangles: number) => number | string | null) | undefined {
  if (!mapping) return undefined;
  switch (mapping.strategy) {
    case 'identity':
      return (triangles) => triangles;
    case 'floor_divide':
      return (triangles) => Math.max(mapping.minimum ?? 0, Math.floor(triangles / mapping.divisor));
    case 'sqrt_scaled_step':
      return (triangles) => Math.min(
        mapping.maximum,
        Math.max(mapping.minimum, Math.round(Math.sqrt(triangles / mapping.divisor)) * mapping.step),
      );
    case 'constant':
      return () => mapping.value;
  }
}

/** Resolve native-target behavior from the selected model's YAML capability object. */
export function getNativeTargetCapability(spec?: NativeTargetSpec | null): NativeTargetMapping {
  if (!spec) {
    return {
      capability: 'UNVERIFIED',
      parameterName: null,
      parameterValue: null,
      parameterUnit: null,
      semantics: 'No verified native count control for this model; target is reported only, not applied.',
      reachesUpstream: false,
      evidence: 'No research data available',
    };
  }

  const mapValue = createNativeTargetValueMapper(spec.value_mapping);
  return {
    capability: spec.capability || 'UNVERIFIED',
    parameterName: spec.parameter_name ?? null,
    parameterValue: mapValue ? mapValue(0) : null,
    parameterUnit: spec.parameter_unit ?? null,
    semantics: spec.semantics,
    reachesUpstream: spec.reaches_upstream,
    evidence: spec.evidence,
    ...(mapValue ? { mapValue } : {}),
  };
}

export interface BuildParamsResult {
  endpoint: string;
  body: Record<string, unknown>;
  modelParameters: Record<string, unknown>;
  isTextured: boolean;
  isRawModel: boolean;
  isPaintModel: boolean;
  /** Native target triangle capability mapping for the selected model */
  nativeTargetMapping: NativeTargetMapping;
}

const FORBIDDEN_PARAMETER_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function isJsonParameterValue(value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 512 && value.every(item => isJsonParameterValue(item, depth + 1));
  if (typeof value !== 'object') return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= 512 && entries.every(([key, item]) =>
    key.length <= 200 && !FORBIDDEN_PARAMETER_KEYS.has(key) && isJsonParameterValue(item, depth + 1)
  );
}

/** Validate imported/free-form parameter JSON (kept for backward-compatibility checks). */
export function parseModelParameterOverrides(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value) || !isJsonParameterValue(value)) {
    throw new Error('Model parameter overrides must be a safe JSON object (finite values, max depth 16).');
  }
  return { ...(value as Record<string, unknown>) };
}

/**
 * Keep the user's explicit model authoritative. Intent resolution may suggest a
 * fallback only when the request does not already name a model.
 */
export function resolveGenerationModelChoice(
  explicitModelId: string | null | undefined,
  presetModelId: string | null | undefined,
): string {
  if (typeof explicitModelId === 'string' && explicitModelId.trim()) return explicitModelId;
  if (typeof presetModelId === 'string' && presetModelId.trim()) return presetModelId;
  return '';
}

/** Derive routing capabilities from selected-model manifest metadata. */
export function resolveGenerationModelCapabilities(
  modelId: string,
  declaredCapabilities: Record<string, unknown> = {},
): ModelCapabilities {
  const rawMesh = declaredCapabilities.raw_mesh === true;
  const textureCapability = declaredCapabilities.texture_generation;
  return {
    raw_mesh: rawMesh,
    paint_autochain: declaredCapabilities.paint_autochain === true,
    supports_texture: typeof textureCapability === 'boolean' ? textureCapability : !rawMesh,
    native_target: declaredCapabilities.native_target as NativeTargetSpec | undefined,
  };
}

export function buildGenerationParameters(
  settings: GenerationSettings,
  modelCapabilities: ModelCapabilities = {}
): BuildParamsResult {
  const isRawModel = modelCapabilities.raw_mesh === true;
  const isPaintModel = modelCapabilities.paint_autochain === true;
  const enablePostprocess = settings.enablePostprocess !== false;

  // Texture generation is independent of mesh decimation/retopology postprocessing.
  // When enablePostprocess is false, decimation and LODs are bypassed,
  // but texture generation options remain active if texture is enabled.
  const textureEnabled = Boolean(
    settings.texture_enabled ??
    settings.textureEnabled ??
    (settings.generateTexture !== false)
  );

  const textureResolutionPreset: '512' | '1K' | '2K' | '4K' | '8K' =
    settings.texture_resolution ||
    settings.textureResolution ||
    (
      settings.textureQuality === 'low' ? '1K' :
      settings.textureQuality === 'medium' ? '1K' :
      settings.textureQuality === 'high' ? '4K' :
      settings.textureQuality === '8k' ? '8K' :
      '2K'
    );

  const numericTextureResolution = (
    textureResolutionPreset === '512' ? 512 :
    textureResolutionPreset === '1K' ? 1024 :
    textureResolutionPreset === '2K' ? 2048 :
    textureResolutionPreset === '4K' ? 4096 :
    8192
  );

  const isTextured = textureEnabled;

  // Runtime model parameters: UI-selected model params and seed reach adapters.
  // Defaults come from models.yaml when the UI omits a key.
  const modelParameters: Record<string, unknown> = { ...(settings.modelParameters ?? {}) };
  if (typeof settings.seed === 'number' && Number.isSafeInteger(settings.seed) && settings.seed >= 0) {
    modelParameters.seed = settings.seed;
  }

  // Determine endpoint and body
  const imageInput: Record<string, unknown> = {};
  if (settings.imageFileId) {
    imageInput.image_file_id = settings.imageFileId;
  } else if (typeof settings.image === 'string' && settings.image.startsWith('data:')) {
    imageInput.image_base64 = settings.image;
  }
  if (Object.keys(imageInput).length === 0) {
    throw new Error('No usable image input. Upload an image or pick a sample first.');
  }

  const cleanStem = (settings.imageName || settings.prompt || 'asset')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'asset';

  const requestedCandidateCount = Number(settings.candidateCount ?? 1);
  const candidateCount = Number.isFinite(requestedCandidateCount)
    ? Math.max(1, Math.min(4, Math.floor(requestedCandidateCount)))
    : 1;

  // LOD production options. The post-processing pipeline builds at most 4 levels
  // (LOD0-LOD3), so the request is clamped to the levels the consumer supports.
  const lodEnabled = enablePostprocess && settings.generateLOD !== false;
  // Treat imported/legacy values as untrusted; the backend supports named LOD profiles only.
  const lodPreset = ['mobile', 'low', 'medium', 'high', 'cinematic'].includes(settings.lodPreset ?? '')
    ? settings.lodPreset!
    : 'high';

  // Keep topology as one canonical choice. Legacy boolean state is only a fallback.
  const requestedTopologyMode = settings.topologyMode;
  const topologyMode: 'triangle' | 'quad' =
    requestedTopologyMode === 'quad' ? 'quad'
      : requestedTopologyMode === 'triangle' ? 'triangle'
        : settings.quadTopology ? 'quad' : 'triangle';

  // Auto-rig accepts only the three modes exposed by the backend contract.
  const autoRigMode = settings.autoRigMode === 'skeleton' || settings.autoRigMode === 'skin'
    ? settings.autoRigMode
    : 'full';
  const lodCount = Math.max(2, Math.min(4, Math.floor(Number(settings.lodCount) || 4)));

  // One image-to-3D route is used; model capabilities and texture_enabled select the output mode.
  const endpoint = '/api/v1/generate';

  const rawTargetPolycount =
    (settings as any).polycount ??
    (settings as any).targetPolycount ??
    (settings as any).target_polycount ??
    settings.autoOptimizeSettings?.targetPolycount;

  const parsedPolycount = Number(rawTargetPolycount);
  const clampedPolycount = Number.isFinite(parsedPolycount) && parsedPolycount > 0
    ? Math.max(500, Math.min(1000000, Math.round(parsedPolycount)))
    : 0;

  // Get native target capability for the selected model
  const modelPreference = resolveGenerationModelChoice(settings.aiModel, undefined);
  const nativeTargetMapping = getNativeTargetCapability(modelCapabilities.native_target);

  // Authoritative user polycount reaches the adapter directly for honest
  // requested-vs-actual reporting (Part I §8). No adapter passes it to upstream
  // generation, so it is informational only.
  const nativeTargetPolycount = clampedPolycount;
  const targetPolycount = enablePostprocess ? clampedPolycount : 0;

  // Populate adapter-owned native target parameters from the user's triangle
  // target so the honest requested-vs-actual contract reaches the adapter.
  // No adapter applies these as post-generation topology forcing; they are
  // generation-hint inputs only (Part I §8).
  if (nativeTargetMapping.parameterName && clampedPolycount > 0) {
    const nativeValue = nativeTargetMapping.mapValue
      ? nativeTargetMapping.mapValue(clampedPolycount)
      : clampedPolycount;
    if (nativeValue !== null && nativeValue !== undefined) {
      modelParameters[nativeTargetMapping.parameterName] = nativeValue;
    }
  }

  const body: Record<string, unknown> = {
    ...imageInput,
    candidate_count: candidateCount,
    asset_name: cleanStem,
    image_name: cleanStem,
    output_format: 'glb',
    model_preference: modelPreference || undefined,
    auto_mode: false,
    preprocessing_artifact_id: settings.preprocessingArtifactId || undefined,
    preprocessing_review_override: Boolean(settings.preprocessingReviewOverride),
    enhancement_enabled: Boolean(settings.enhancementEnabled),
    enable_printability_check: enablePostprocess && Boolean(settings.enablePrintabilityCheck),
    enable_auto_repair: enablePostprocess && Boolean(settings.enableAutoRepair),
    enable_auto_rig: enablePostprocess && Boolean(settings.enableAutoRig),
    auto_rig_mode: autoRigMode,
    enable_postprocess: enablePostprocess,
    target_polycount: targetPolycount,
    native_target_polycount: nativeTargetPolycount,
    generate_lod: lodEnabled,
    lod_preset: lodEnabled ? lodPreset : undefined,
    lod_count: lodEnabled ? lodCount : undefined,
    model_parameters: modelParameters,
    physics_enabled: enablePostprocess && Boolean(settings.generateCollision),
    physics_config: undefined,
    topology_mode: enablePostprocess ? topologyMode : 'triangle',
    quad_topology: enablePostprocess && topologyMode === 'quad',
    part_count_range: enablePostprocess ? settings.partCountRange : undefined,
    rig_type: enablePostprocess ? settings.rigType : undefined,
    export_formats: enablePostprocess ? settings.exportFormats : undefined,
    slicer_handoff: enablePostprocess ? Boolean(settings.slicerHandoff) : undefined,
    bake_normal_maps: Boolean(settings.highResolutionNormalBaking ?? true),
    texture_enabled: textureEnabled,
    ...(textureEnabled ? {
      texture_resolution: numericTextureResolution,
      texture_resolution_preset: textureResolutionPreset,
    } : {}),
    ...(settings.texture_settings ? { texture_settings: settings.texture_settings } : {}),
    ...(settings.texture_model ? { texture_model: settings.texture_model } : {}),
  };

  return {
    endpoint,
    body,
    modelParameters,
    isTextured,
    isRawModel,
    isPaintModel,
    nativeTargetMapping,
  };
}
