import type { JobDiagnostic } from '@/lib/jobDiagnostics';
import { getApiClient } from '@/services/apiClient';
import { toast } from "@/components/motion/animated-toast-stack";
import { validate3DFile } from './lib/fileValidation';
import { requireUploadFileId } from './lib/uploadResponse';

export type WorkspaceExecutionState = 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';
export type WorkspacePersistenceState = 'not_saved' | 'saving' | 'saved' | 'save_failed';

export type ToolType =
  | 'tools'
  | 'model'
  | 'segment'
  | 'remesh'
  | 'texture'
  | 'edit'
  | 'uv'
  | 'environment'
  | 'animation'
  | 'rigging'
  | 'refine'
  | 'lod'
  | 'collision'
  | 'bake';

export interface ActiveTask {
  /** Stable frontend task key; never use as a backend job, workspace, operation, or asset ID. */
  id: string;
  backendJobId?: string;
  /** Canonical workspace identity returned by the backend. */
  workspaceId?: string;
  /** Canonical operation identity returned by the backend. */
  operationId?: string;
  /** Exact image-to-mesh request used to create this operation; retained for deterministic regeneration. */
  submissionSnapshot?: { endpoint: string; body: Record<string, unknown> };
  isLocal?: boolean;
  type: 'image-to-3d' | 'segment' | 'remesh' | 'texture' | 'animation' | 'rigging' | 'uv' | 'edit' | 'refine' | 'lod' | 'collision' | 'bake';
  title: string;
  inputImage?: string;
  inputImageName?: string;
  startedAt: number;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';
  progress: number; // 0 to 100
  currentStep: string;
  stage?: string;
  activeNode?: string;
  queuePosition?: number;
  totalPending?: number;
  estimatedRemainingSec?: number;
  provider?: string;
  errorMessage?: string;
  errorCode?: string;
  diagnostic?: JobDiagnostic | null;
  result?: Record<string, unknown>;
  logs?: { stage: string; progress: number; message: string; level: string; timestamp: string }[];
  /** Asset identity captured with sourceModelUrl when this operation was submitted. */
  sourceAssetId?: string;
  sourceModelUrl?: string;
}

export type MainNavRoute = 'workspace' | 'assets' | 'jobs' | 'logs' | 'workflows' | 'agent';

export type ShadingMode = 
  | 'textured' 
  | 'clay' 
  | 'matcap-gold' 
  | 'matcap-normal' 
  | 'matcap-chrome' 
  | 'matcap-ceramic' 
  | 'matcap-turquoise'
  | 'wireframe' 
  | 'xray'
  | 'pbr'
  | 'normals'
  | 'matcap'
  | 'uv-checker'
  | 'hologram';

export type LightTone = 'studio' | 'sunset' | 'arctic' | 'noir' | 'cyberpunk' | 'overcast';

export type CameraViewPreset = 'perspective' | 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'ortho';

export interface ModelAsset {
  id: string;
  asset_id?: string;
  asset_type?: 'animated_mesh' | string;
  source_asset_id?: string;
  motion_clip_id?: string;
  workspace_id?: string;
  operation_id?: string;
  operation_type?: string;
  version?: string;
  is_base_mesh?: boolean;
  /** The asset this was derived from (input asset for operations). */
  sourceAssetId?: string;
  /** Snapshot of the settings used to produce this derived asset. */
  settingsSnapshot?: Record<string, any>;
  fileId?: string;
  name: string;
  category: 'all' | 'mesh' | 'texture' | 'generation' | 'edit';
  thumbnail: string;
  referenceImage?: string;
  referenceImageFileId?: string;
  inputImage?: string;
  source?: { filename: string; subfolder: string; type: string; viewUrl?: string; mime?: string; localUrl?: string; promptId?: string; nodeId?: string; fileId?: string };
  previewColor?: string;
  meshType: 'goblin' | 'robot' | 'statue' | 'house' | 'dog' | 'table' | 'helmet' | 'car' | 'vase' | 'plant' | 'custom';
  faces: number;
  vertices: number;
  triangles: number;
  /** Requested target triangle count from the generation job (independent of the measured actual). */
  requestedTriangles?: number;
  /** Raw triangle count measured from the generated mesh (never inferred from requested). */
  actualTriangles?: number;
  statsAvailable?: boolean;
  topology: 'Triangle' | 'Quad' | 'Adaptive';
  format: 'GLB' | 'GLTF' | 'OBJ' | 'PLY' | 'FBX' | 'STL' | 'IMAGE' | 'FILE';
  fileSize?: string;
  dimensions?: { x: number; y: number; z: number };
  surfaceArea?: number;
  volume?: number;
  isManifold?: boolean;
  nonManifoldEdges?: number;
  uvCharts?: number;
  boundingBox?: { min: number[]; max: number[]; extent?: number[]; diagonal?: number };
  objectCount?: number;
  componentCount?: number;
  materialCount?: number;
  postprocessStatus?: string;
  productionStatus?: 'ready' | 'degraded' | 'failed' | 'string';
  degradedReasons?: string[];
  meshDetails?: Record<string, unknown>;
  dateCreated: string;
  tags: string[];
  collection?: string;
  collectionId?: string;
  isFavorite?: boolean;
  materialConfig?: MaterialConfig;
  materials?: string[];
  createdAt?: string;
  sourceType?: 'local' | 'upload' | 'history';
  /** Local alias of another asset; deleting it must not delete the shared backend file. */
  isLocalDuplicate?: boolean;
  artifacts?: {
    source?: string;
    gameReady?: string;
    lods?: string[];
    collision?: string;
    qaReport?: Record<string, unknown>;
    pbrMaps?: Record<string, string>;
    gameReadyFormats?: Record<string, string>;
    zipUrl?: string;
    rigged?: string;
    riggedFbx?: string;
  };
  qaScore?: number;
  qaStatus?: 'pass' | 'warn' | 'fail';
  qaWarnings?: string[];
  candidates?: Array<{
    candidate_id: number;
    seed: number;
    thumbnail_url?: string;
    model_url?: string;
    mesh_path?: string;
    selected?: boolean;
  }>;
  qualityTier?: 'sharp' | 'clean' | 'needs_review' | string;
}

export function normalizeModelAsset(raw: Partial<ModelAsset> & Record<string, any>): ModelAsset {
  const polyCount = raw.polygon_count ?? raw.faces ?? raw.triangles ?? 0;
  const vertCount = raw.vertex_count ?? raw.vertices ?? 0;
  const hasStats = Boolean(
    raw.statsAvailable ||
    (typeof polyCount === 'number' && polyCount > 0) ||
    (typeof vertCount === 'number' && vertCount > 0)
  );
  const rawFileSizeMb = Number(raw.file_size_mb);
  const fileSize = typeof raw.fileSize === 'string' && raw.fileSize.trim()
    ? raw.fileSize.trim()
    : raw.file_size_mb !== undefined && raw.file_size_mb !== null && Number.isFinite(rawFileSizeMb) && rawFileSizeMb >= 0
      ? `${rawFileSizeMb.toFixed(1)} MB`
      : undefined;

  const rawArtifacts = (raw.artifacts || {}) as Record<string, any>;
  const collisionUrl =
    typeof rawArtifacts.collision === 'string'
      ? rawArtifacts.collision
      : (rawArtifacts.collision?.url || raw.collision_url || raw.collision || undefined);



  const qaReport = rawArtifacts.qaReport || raw.qa_report || raw.quality_trace?.game_ready?.qa || undefined;
  // Generation assets are always addressable through the job download API:
  // game_ready GLB by default, master/source.glb for the source view. These
  // endpoints resolve artifacts from disk, so they survive restarts.
  const jobArtifactBase =
    raw.category === 'generation' && raw.id
      ? `/api/v1/system/jobs/${raw.id}/download`
      : undefined;
  const sourceUrl =
    rawArtifacts.source ||
    raw.source_model_url ||
    rawArtifacts.master?.url ||
    (jobArtifactBase ? `${jobArtifactBase}?artifact_format=master` : undefined);
  const fallbackArtifactFormat =
    typeof raw.format === 'string' && raw.format.trim()
      ? (raw.format.trim().toLowerCase() === 'gltf' ? 'glb' : raw.format.trim().toLowerCase())
      : 'glb';
  const gameReadyUrl =
    rawArtifacts.gameReady ||
    raw.game_ready_url ||
    raw.model_url ||
    rawArtifacts.game_ready?.glb?.url ||
    (jobArtifactBase ? `${jobArtifactBase}?artifact_format=${fallbackArtifactFormat}` : undefined);
  const rawLods = rawArtifacts.lods ?? raw.lod_urls ?? (raw.artifacts as any)?.lods;
  const lods: string[] | undefined = Array.isArray(rawLods)
    ? rawLods.map((l: any) => (typeof l === 'string' ? l : l?.url || '')).filter(Boolean)
    : (rawLods && typeof rawLods === 'object')
      ? Object.values(rawLods).map((l: any) => (typeof l === 'string' ? l : l?.url || '')).filter(Boolean)
      : undefined;
  const pbrMaps = rawArtifacts.pbrMaps || raw.pbr_maps || undefined;
  const rawRiggedFbx =
    typeof rawArtifacts.riggedFbx === 'string'
      ? rawArtifacts.riggedFbx
      : (rawArtifacts.riggedFbx?.url || raw.rigged_fbx_url || raw.output_fbx_path || undefined);
  const defaultJobFormats = jobArtifactBase
    ? {
        glb: `${jobArtifactBase}?artifact_format=glb`,
        gltf: `${jobArtifactBase}?artifact_format=gltf`,
        obj: `${jobArtifactBase}?artifact_format=obj`,
        stl: `${jobArtifactBase}?artifact_format=stl`,
        ply: `${jobArtifactBase}?artifact_format=ply`,
        ...(rawRiggedFbx ? { fbx: `${jobArtifactBase}?artifact_format=fbx` } : {}),
      }
    : undefined;
  const parsedGameReadyFormats = rawArtifacts.gameReadyFormats || raw.game_ready_formats || (rawArtifacts.game_ready && typeof rawArtifacts.game_ready === 'object' ? Object.fromEntries(Object.entries(rawArtifacts.game_ready).map(([k, v]: [string, any]) => [k, v?.url || v]).filter(([, u]) => Boolean(u))) : undefined);
  const gameReadyFormats = parsedGameReadyFormats
    ? { ...defaultJobFormats, ...parsedGameReadyFormats }
    : defaultJobFormats;
  const zipUrl = rawArtifacts.zipUrl || raw.zip_url || undefined;
  const riggedUrl =
    typeof rawArtifacts.rigged === 'string'
      ? rawArtifacts.rigged
      : (rawArtifacts.rigged?.url || raw.rigged_model_url || undefined);
  const riggedFbxUrl =
    typeof rawArtifacts.riggedFbx === 'string'
      ? rawArtifacts.riggedFbx
      : (rawArtifacts.riggedFbx?.url || raw.rigged_fbx_url || undefined);

  const hasArtifacts = Boolean(
    raw.artifacts || collisionUrl || qaReport || sourceUrl || gameReadyUrl || lods || pbrMaps || gameReadyFormats || zipUrl || riggedUrl || riggedFbxUrl
  );

  const artifacts = hasArtifacts ? {
    ...(typeof raw.artifacts === 'object' ? raw.artifacts : {}),
    source: sourceUrl,
    gameReady: gameReadyUrl,
    lods,
    collision: collisionUrl,
    qaReport,
    pbrMaps,
    gameReadyFormats,
    zipUrl,
    rigged: riggedUrl,
    riggedFbx: riggedFbxUrl,
  } : undefined;

  return {
    id: String(raw.asset_id || raw.id || `asset-${Date.now()}`),
    asset_id: raw.asset_id || raw.id,
    asset_type: raw.asset_type || undefined,
    source_asset_id: raw.source_asset_id || undefined,
    motion_clip_id: raw.motion_clip_id || undefined,
    workspace_id: raw.workspace_id || raw.workspaceId,
    operation_id: raw.operation_id || raw.operationId,
    operation_type: raw.operation_type || raw.operationType || undefined,
    sourceAssetId: raw.sourceAssetId || raw.source_asset_id || undefined,
    name: String(raw.name || '3D Model'),
    category: raw.category || 'mesh',
    thumbnail: raw.thumbnail || raw.thumbnail_url || '',
    previewColor: raw.previewColor,
    meshType: raw.meshType || 'custom',
    faces: hasStats ? Number(polyCount) : 0,
    vertices: hasStats ? Number(vertCount) : 0,
    triangles: hasStats ? Number(polyCount) : 0,
    requestedTriangles: raw.requestedTriangles ?? raw.requested_triangles ?? undefined,
    actualTriangles: raw.actualTriangles ?? raw.actual_triangles ?? undefined,
    statsAvailable: hasStats,
    topology: raw.topology || 'Triangle',
    format: raw.format || 'GLB',
    fileSize,
    dimensions: raw.dimensions,
    boundingBox: raw.boundingBox || raw.bounding_box,
    objectCount: raw.objectCount ?? raw.object_count,
    componentCount: raw.componentCount ?? raw.component_count,
    materialCount: raw.materialCount ?? raw.material_count,
    postprocessStatus: (raw.production_status === 'degraded' || raw.productionStatus === 'degraded')
      ? 'degraded'
      : (raw.postprocessStatus ?? raw.postprocess_status),
    productionStatus: raw.productionStatus ?? raw.production_status ?? ((raw.postprocessStatus === 'degraded' || raw.postprocess_status === 'degraded') ? 'degraded' : undefined),
    degradedReasons: raw.degradedReasons ?? raw.degraded_reasons ?? (raw.quality_trace?.degraded_reasons || undefined),
    meshDetails: raw.meshDetails || raw.mesh_details,
    dateCreated: raw.dateCreated || raw.created_at || new Date().toISOString().split('T')[0],
    tags: Array.isArray(raw.tags) ? raw.tags : ['Model'],
    collection: raw.collection || undefined,
    collectionId: raw.collectionId || undefined,
    isFavorite: Boolean(raw.isFavorite),
    isLocalDuplicate: Boolean(raw.isLocalDuplicate),
    materialConfig: raw.materialConfig,
    materials: Array.isArray(raw.materials) ? raw.materials : [],
    createdAt: raw.createdAt || raw.created_at,
    fileId: raw.fileId,
    referenceImage: raw.referenceImage || raw.reference_image || raw.inputImage || raw.input_image || raw.thumbnail || undefined,
    referenceImageFileId: raw.referenceImageFileId || raw.reference_image_file_id || raw.inputImageFileId || raw.input_image_file_id || raw.fileId || undefined,
    inputImage: raw.inputImage || raw.input_image || raw.referenceImage || raw.thumbnail || undefined,
    source: raw.source
      ? { ...raw.source, fileId: raw.source.fileId ?? raw.fileId }
      : raw.source,
    artifacts,
    candidates: raw.candidates,
    qaScore: raw.qaScore ?? qaReport?.game_ready_score ?? qaReport?.score,
    qaStatus: raw.qaStatus ?? qaReport?.status,
    qaWarnings: raw.qaWarnings ?? qaReport?.warnings,
    qualityTier: raw.qualityTier ?? raw.quality_tier ?? qaReport?.quality_tier ?? raw.quality_trace?.quality_tier,
  };
}

/**
 * Upload a mesh through the same backend endpoint as the Assets panel and
 * return an asset that carries a resolvable backend `fileId` (top-level and in
 * `source`) so mesh tools (remesh, texture, segment, UV, edit) can run on it.
 */
export type MeshUploadStage = 'uploading' | 'verifying';

export interface MeshUploadCallbacks {
  onProgress?: (loadedBytes: number, totalBytes?: number) => void;
  onStage?: (stage: MeshUploadStage) => void;
  signal?: AbortSignal;
  workspaceId?: string;
}

export async function uploadMeshAsset(file: File, callbacks: MeshUploadCallbacks = {}): Promise<ModelAsset> {
  callbacks.onStage?.('verifying');
  const validation = await validate3DFile(file, 'upload');
  if (!validation.valid) throw new Error(validation.error || 'Invalid mesh file.');
  if (file.size === 0) throw new Error('File is empty.');

  callbacks.onStage?.('uploading');
  const result = await getApiClient().uploadMeshFile(file, callbacks.onProgress, callbacks.signal, callbacks.workspaceId);
  callbacks.onStage?.('verifying');
  const fileId = requireUploadFileId(result?.file_id, 'mesh');

  const extension = file.name.split('.').pop()?.toLowerCase() || 'glb';
  const formats: Record<string, ModelAsset['format']> = {
    glb: 'GLB', gltf: 'GLTF', obj: 'OBJ', ply: 'PLY', fbx: 'FBX', stl: 'STL',
  };
  const serverUrl = result.url || `/api/v1/file-upload/download/${encodeURIComponent(fileId)}`;
  const meshStats = result.mesh_stats;
  toast.success(`Uploaded ${file.name} successfully`);
  return normalizeModelAsset({
    id: fileId,
    asset_id: result.asset_id || fileId,
    fileId,
    workspace_id: result.workspace_id,
    name: file.name.replace(/\.[^/.]+$/, ''),
    category: 'mesh',
    meshType: 'custom',
    thumbnail: result.thumbnail_url || '',
    faces: meshStats?.polygon_count || 0,
    vertices: meshStats?.vertex_count || 0,
    triangles: meshStats?.polygon_count || 0,
    statsAvailable: Boolean((meshStats?.polygon_count ?? 0) > 0 || (meshStats?.vertex_count ?? 0) > 0),
    format: formats[extension] || 'GLB',
    file_size_mb: file.size / 1048576,
    source: {
      filename: result.filename || file.name,
      subfolder: 'models',
      type: 'upload',
      viewUrl: serverUrl,
      fileId,
    },
    topology: meshStats?.topology || 'Triangle',
    dimensions: meshStats?.dimensions,
    boundingBox: meshStats?.bounding_box,
    objectCount: meshStats?.object_count,
    componentCount: meshStats?.component_count,
    materialCount: meshStats?.material_count,
    meshDetails: meshStats?.mesh_details,
    dateCreated: '',
    tags: ['Custom', 'User-Upload', 'Mesh'],
  });
}

export function withRiggedModel(asset: ModelAsset, riggedUrl: string, riggedFbxUrl?: string): ModelAsset {
  const originalSource = asset.artifacts?.source || asset.source?.viewUrl || asset.source?.localUrl;
  return {
    ...asset,
    format: 'GLB',
    // The rigged geometry differs from the source. Let MeshViewer render a new
    // preview instead of carrying forward a placeholder/source thumbnail.
    thumbnail: '',
    source: asset.source
      ? { ...asset.source, filename: `${asset.name}.glb`, viewUrl: riggedUrl, localUrl: undefined }
      : { filename: `${asset.name}.glb`, subfolder: 'rigged', type: 'job', viewUrl: riggedUrl },
    artifacts: {
      ...asset.artifacts,
      ...(originalSource ? { source: originalSource } : {}),
      rigged: riggedUrl,
      riggedFbx: riggedFbxUrl,
    },
  };
}

export type Asset3D = ModelAsset;

export interface MaterialConfig {
  roughness: number;
  metalness: number;
  color: string;
  wireframe: boolean;
  wireframeColor: string;
  normalScale: number;
  aoIntensity: number;
  style: 'realistic' | 'game' | 'stylized' | 'anime';
}

export interface EnvironmentSettings {
  ambientIntensity: number;
  keyLightIntensity: number;
  fillLightIntensity: number;
  rimLightIntensity: number;
  exposure: number;
  gridVisible: boolean;
  gridColor: string;
  backgroundColor: string;
  environmentPreset: LightTone;
  environmentStrength: number;
  environmentRotation: number;
  autoRotate: boolean;
  showAxes: boolean;
  showStats: boolean;
}

export interface SystemStats {
  status: 'online' | 'offline' | 'connecting' | 'error';
  host: string;
  gpu: string;
  vramUsedGb: number | null;
  vramTotalGb: number | null;
  ramUsedGb: number | null;
  ramTotalGb: number | null;
  torchVramUsedGb: number | null;
  torchVramTotalGb: number | null;
  gpuType: string | null;
  gpuIndex: number | null;
  pythonVersion: string | null;
  torchVersion: string | null;
  apiVersion: string | null;
  queueRunning: number;
  queuePending: number;
  activePromptId: string | null;
  activeNode: string | null;
  lastPingMs: number;
  // New fields for multiple GPU support
  gpus?: Array<{
    id: number;
    name: string;
    memory_total_mb: number;
    memory_used_mb: number;
    memory_util: number; // 0-1
    load: number; // 0-1
    temperature?: number;
  }>;
  total_vram_used_gb?: number;
  total_vram_total_gb?: number;
  avg_vram_percent?: number;
}

export interface SegmentationSettings {
  mode: 'auto' | 'manual';
  target: 'full' | 'character' | 'part';
  selectedPart: string;
  feather: number;
  preserveTextures: boolean;
}

export interface RemeshSettings {
  tab: 'auto' | 'manual';
  polyType: 'tri' | 'quad';
  targetPolycount: number;
}

export interface TextureSettings {
  workflow: 'texture';
  mode: 'ai' | 'manual';
  style: 'realistic' | 'game' | 'stylized' | 'anime';
  resolution: '512' | '1K' | '2K' | '4K' | '8K';
  paintResolution?: 512 | 768;
  referenceImage: string | null;
  referenceImageFileId?: string | null;
  maskImage?: string | null;
  maskImageFileId?: string | null;
  prompt: string;
  modelId: string;
  modelParameters?: Record<string, unknown>;
  maps: {
    albedo: boolean;
    normal: boolean;
    roughness: boolean;
    metallic: boolean;
    ao: boolean;
    height: boolean;
  };
}

export interface AutoOptimizeSettings {
  targetPolycount: number;
}

export interface GenerationSettings {
  mode: 'image-to-3d';
  image: string | null;
  imageFileId?: string | null;
  aiModel: string;
  textureQuality: 'low' | 'medium' | 'high' | '8k';
  quadTopology: boolean;
  topologyMode?: 'triangle' | 'quad';
  seed?: number;
  modelParameters?: Record<string, unknown>;
  removeBackground: boolean;
  autoOptimizeSettings: AutoOptimizeSettings;
  highResolutionNormalBaking?: boolean;
  generateTexture?: boolean;
  texture_enabled?: boolean;
  textureEnabled?: boolean;
  texture_resolution?: '512' | '1K' | '2K' | '4K' | '8K';
  texture_settings?: Record<string, any>;
  textureResolution?: '512' | '1K' | '2K' | '4K' | '8K';
  texture_model?: string;
  targetPolycount?: number;
  target_polycount?: number;
  polycount?: number;
  gameReady?: boolean;
  targetPlatform?: 'generic' | 'mobile' | 'low' | 'medium' | 'high' | 'cinematic';
  generateLOD?: boolean;
  lodPreset?: 'mobile' | 'low' | 'medium' | 'high' | 'cinematic';
  lodCount?: number;
  generateCollision?: boolean;
  generatePBR?: boolean;
  prompt?: string;
  imageName?: string;
  negativePrompt?: string;
  paintResolution?: 512 | 768;
  preprocessingArtifactId?: string | null;
  preprocessingReviewOverride?: boolean;
  preprocessingPreviewUrl?: string | null;
  preprocessingMetadata?: any;
  enhancementEnabled?: boolean;
  enablePrintabilityCheck?: boolean;
  enableAutoRepair?: boolean;
  enableAutoRig?: boolean;
  autoRigMode?: 'full' | 'skeleton' | 'skin';
  enablePostprocess?: boolean;
  candidateCount?: number;
  partCountRange?: '1' | '3-6' | '6-15' | '15+';
  rigType?: 'none' | 'generic' | 'humanoid' | 'quadruped' | 'bird' | 'insect' | 'custom';
  exportFormats?: string[];
  slicerHandoff?: boolean;
}



export interface CompareSettings {
  syncCamera: boolean;
  leftAssetId: string | null;
  rightAssetId: string | null;
  shadingMode: ShadingMode;
  showWireframe: boolean;
  showGrid: boolean;
}

export interface SculptSettings {
  brush: 'standard' | 'clay' | 'inflate' | 'smooth' | 'flatten' | 'pinch' | 'grab';
  radius: number;
  strength: number;
  hardness: number;
  spacing: number;
  direction: 1 | -1;
  frontOnly: boolean;
  symmetry: { x: boolean; y: boolean; z: boolean };
  steadyStroke: number;
  autoSmooth: number;
}

export interface PaintBrushSettings {
  color: string;
  size: number;
  opacity: number;
  flow: number;
  hardness: number;
  shape: 'round' | 'square' | 'spray' | 'chalk';
  blendMode: string;
}
