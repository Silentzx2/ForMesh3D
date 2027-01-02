import axios, { AxiosInstance, AxiosError } from 'axios';
export function normalizeBackendAssetUrl(url: unknown): string | undefined {
  if (typeof url !== 'string' || !url.trim()) return undefined;
  let path = url.trim();
  if (/^https?:\/\//i.test(path) || path.startsWith('//')) {
    try {
      const parsed = new URL(path, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
      path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return undefined;
    }
  }
  if (path.startsWith('/api/v1/') || path.startsWith('/static/')) return path;
  if (path.startsWith('/')) return `/api/v1${path}`;
  return `/api/v1/${path}`;
}

import { 
  ApiConfig, 
  BaseApiResponse, 
  HealthStatus,
  SystemStatus,
  SystemStats,
  AvailableModels,
  FeaturesResponse,
  JobInfo,
  JobResultInfo,
  JobsHistoryResponse,
  JobsHistoryParams,
  ImageToMeshRequest,
  MeshPaintingRequest,
  MeshSegmentationRequest,
  AutoRiggingRequest,
  MeshRetopologyRequest,
  MeshRefinementRequest,
  MeshUVUnwrappingRequest,
  FileUploadResponse,
  ApiError,
  MotionGenerationRequest,
  AgentChatRequest,
  AgentChatResponse,
  AgentConversation,
  AgentConversationSummary,
  AgentConversationUpsertRequest,
  AgentHealthResponse,
  AgentModelOptions,
  AgentModelsListResponse,
  AgentToolApprovalStatus,
  FileMetadata,
} from '@/types/api';

export type WorkspaceOutputCategory = 'retopology' | 'refine' | 'rigging' | 'segment' | 'texture' | 'lod' | 'collision' | 'bake';

export type CollisionMethodId = 'convex_decomposition' | 'convex_hull' | 'primitive_proxy';

export interface CollisionMethodDefinition {
  id: CollisionMethodId;
  label: string;
  description: string;
  backend: string;
  supports_quality_profiles: boolean;
  default_quality: string | null;
}

export interface CollisionQualityPreset {
  id: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface CollisionParameterSchemaField {
  key: string;
  label: string;
  type: 'number' | 'integer' | 'boolean' | 'enum';
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  default: unknown;
  unit: string | null;
  section: string;
  depends_on?: { key: string; equals?: unknown; not_equals?: unknown; in?: unknown[] };
  warning?: string;
  description: string;
}

export interface CollisionProfilesResponse {
  default_method: CollisionMethodId;
  methods: CollisionMethodDefinition[];
  quality_presets: Record<string, CollisionQualityPreset[]>;
  parameter_schemas: Record<CollisionMethodId, CollisionParameterSchemaField[]>;
  supported_formats: string[];
  unsupported_formats: string[];
  limits: {
    max_source_bytes: number;
    min_source_triangles: number;
    max_total_hulls: number;
    max_total_output_triangles: number;
    coacd_timeout_seconds: number;
  };
}

export interface CollisionCapabilityResponse {
  supported: boolean;
  workspace_id: string;
  source_asset_id: string;
  source: {
    filename: string;
    format: string;
    byte_size: number;
    component_count?: number;
    triangle_count?: number;
    vertex_count?: number;
    watertight?: boolean;
    open_boundary_edges?: number;
    non_manifold_edges?: number;
    bounds?: { min: number[]; max: number[]; extent: number[]; diagonal: number };
    warnings?: string[];
  };
  reason: string | null;
  error_code: string | null;
}

export interface CollisionArtifactInfo {
  asset_id: string;
  filename: string;
  version?: string | null;
  relative_path: string;
  format: string;
  byte_size: number;
  sha256: string;
  download_url: string;
}

export interface CollisionOperationRecord {
  operation_id: string;
  job_id?: string | null;
  workspace_id: string;
  source_asset_id: string;
  execution_status: string;
  persistence_status: string;
  progress: number;
  method?: CollisionMethodId | null;
  quality?: string | null;
  effective_parameters?: Record<string, unknown>;
  backend?: { engine?: string; coacd_version?: string | null; trimesh_version?: string; seed?: number | null };
  source?: CollisionCapabilityResponse['source'] & { sha256?: string; immutable_verified?: boolean };
  metrics?: {
    part_count?: number;
    total_vertices?: number;
    total_triangles?: number;
    total_volume?: number;
    source_volume?: number | null;
    overfill_ratio?: number | null;
    coverage_distance?: { unit: string; max_pct: number; p95_pct: number; mean_pct: number };
    byte_size?: number;
    elapsed_ms?: number;
    peak_rss_mb?: number;
  };
  parts?: Array<{
    index: number;
    node_name: string;
    source_component: string;
    shape_type: string;
    vertex_count: number;
    triangle_count: number;
    volume: number;
  }>;
  artifact?: CollisionArtifactInfo | null;
  qa_status?: 'pass' | 'warn' | 'fail' | null;
  warnings: string[];
  error?: { message?: string; error_code?: string } | null;
  created_at?: string | null;
  completed_at?: string | null;
}

export interface CollisionWorkspaceAssetsResponse {
  workspace_id: string;
  source_asset_id: string;
  operations: CollisionOperationRecord[];
}

export interface BakePresetInfo {
  id: 'fast' | 'balanced' | 'high' | 'custom';
  label: string;
  description: string;
  params: Record<string, number>;
}

export interface BakeProfilesResponse {
  model_id: string;
  blender_available: boolean;
  blender_runtime: string;
  supported_formats: string[];
  presets: BakePresetInfo[];
  resolutions: number[];
  normal_conventions: Array<{ id: 'opengl' | 'directx'; label: string; engines: string }>;
  bit_depths: number[];
  schema: Record<string, { min: number; max: number; step: number; default: number; unit?: string }>;
}

export interface BakeCandidateMesh {
  asset_id: string;
  filename: string;
  relative_path: string;
  operation_type?: string | null;
  asset_type?: string | null;
  source_asset_id?: string | null;
  byte_size: number;
  faces: number | null;
  has_uv: boolean | null;
  thumbnail_url: string;
}

export interface BakeCapabilityResponse {
  workspace_id: string;
  low_asset_id: string;
  high_asset_id?: string | null;
  ready: boolean;
  readiness_state: 'single_only' | 'missing_uv' | 'unsupported' | 'disjoint' | 'ready';
  bake_mode?: 'self' | 'high_to_low';
  blender_available: boolean;
  blender_runtime: string;
  blocking_code?: string | null;
  blocking_reason?: string | null;
  warnings: string[];
  low: {
    vertices: number;
    faces: number;
    has_uv: boolean;
    has_textures: boolean;
    diagonal_m: number;
  };
  high?: {
    vertices: number;
    faces: number;
    has_uv: boolean;
    has_textures: boolean;
    diagonal_m: number;
  } | null;
  pair?: {
    bbox_iou: number;
    overlap_ratio: number;
    scale_ratio: number;
    high_has_textures: boolean;
    recommended_cage_extrusion: number;
    recommended_max_ray_distance: number;
  } | null;
}

export interface BakeOperationRecord {
  operation_id: string;
  job_id?: string | null;
  workspace_id: string;
  high_asset_id?: string | null;
  low_asset_id: string;
  execution_status: string;
  persistence_status: string;
  progress: number;
  settings: Record<string, unknown>;
  qa: {
    qa_status?: string;
    ray_miss_pct?: number;
    resolution?: number;
    normal_convention?: string;
    bit_depth_normal?: number;
    has_tangents?: boolean;
    textures_embedded?: number;
    baked_glb_bytes?: number;
    elapsed_ms?: number;
    warnings?: string[];
  };
  qa_status?: string | null;
  warnings: string[];
  artifact?: {
    asset_id: string;
    filename: string;
    version?: string | null;
    byte_size: number;
    download_url: string;
    thumbnail_url?: string | null;
    map_urls: Record<string, string>;
  } | null;
  error?: { message?: string } | null;
  created_at?: string | null;
  completed_at?: string | null;
}

export type EngineProfileId = 'unreal_5' | 'unity' | 'godot_4' | 'generic_gltf';

export interface EngineExportProfileDef {
  id: EngineProfileId;
  label: string;
  short_desc: string;
  default_container: 'fbx' | 'glb';
  supported_containers: Array<'fbx' | 'glb'>;
  axes_summary: string;
  normal_summary: string;
  collision_summary: string;
  lod_summary: string;
  notes: string[];
}

export interface EngineExportProfilesResponse {
  profiles: EngineExportProfileDef[];
  fbx_supported: boolean;
  fbx_runtime: string;
  texture_resolutions: string[];
  pivot_modes: Array<{ id: 'keep' | 'bottom_center'; label: string }>;
}

export interface EngineExportInventoryResponse {
  workspace_id: string;
  source_asset_id: string;
  source_filename: string;
  has_baked: boolean;
  baked_filename?: string | null;
  baked_maps: string[];
  lod_count: number;
  lod_labels: string[];
  has_collision: boolean;
  collision_part_count: number;
}

export interface EngineExportPackageRequest {
  source_asset_id: string;
  engine_profile: EngineProfileId;
  container_format: 'auto' | 'fbx' | 'glb';
  include_lods: boolean;
  include_collision: boolean;
  include_baked_maps: boolean;
  pivot_mode: 'keep' | 'bottom_center';
  target_height_m: number | null;
  texture_resolution: string;
  pack_orm: boolean;
  normal_convention: 'auto' | 'opengl' | 'directx';
  asset_name?: string;
}

export interface LODProfileDefinition {
  id: string;
  label: string;
  description: string;
  ratios: number[];
  max_error: number;
  preserve_boundary: boolean;
  protect_sharp_features: boolean;
  preserve_uv_seams: boolean;
}

export interface LODProfilesResponse {
  default_profile: string;
  default_lod_count: number;
  min_lod_count: number;
  max_lod_count: number;
  lod0_semantics: string;
  supported_formats: string[];
  unsupported_formats: string[];
  bounds: {
    ratio: { min: number; max: number; unit: string };
    max_error: { min: number; max: number; unit: string };
  };
  profiles: LODProfileDefinition[];
}

export interface LODCapabilityResponse {
  supported: boolean;
  workspace_id: string;
  source_asset_id: string;
  source: {
    filename: string;
    format: string;
    byte_size: number;
    triangle_count?: number;
    vertex_count?: number;
    material_count?: number;
    submesh_count?: number;
    texture_count?: number;
    node_count?: number;
    attributes?: string[];
  };
  reason: string | null;
  error_code: string | null;
}

export interface LODLevelResult {
  asset_id: string;
  level: number;
  label: string;
  filename: string;
  relative_path: string;
  format: string;
  byte_size: number;
  sha256: string;
  target_ratio: number;
  target_triangles: number;
  triangle_count: number;
  vertex_count: number;
  actual_ratio_pct: number;
  reduction_from_prev_pct: number;
  material_count: number;
  submesh_count: number;
  node_count: number;
  deviation_metric: {
    name: string;
    unit: string;
    threshold: number;
    warning_threshold: number;
    value: number;
    mean_deviation_pct: number;
    quadric_error: number;
    status: 'pass' | 'warn' | 'fail';
  };
  preservation: Record<string, boolean>;
  qa_status: 'pass' | 'warn' | 'fail';
  warnings: string[];
  download_url: string;
}

export interface LODOperationRecord {
  operation_id: string;
  job_id?: string | null;
  workspace_id: string;
  source_asset_id: string;
  execution_status: string;
  persistence_status: string;
  progress: number;
  config?: Record<string, unknown>;
  source?: LODCapabilityResponse['source'] & { sha256?: string; immutable_verified?: boolean };
  levels: LODLevelResult[];
  qa_status?: 'pass' | 'warn' | 'fail' | null;
  warnings: string[];
  error?: { message?: string; error_code?: string } | null;
  created_at?: string | null;
  completed_at?: string | null;
}

export interface LODWorkspaceAssetsResponse {
  workspace_id: string;
  source_asset_id: string;
  operations: LODOperationRecord[];
}

export interface LODGenerateRequest {
  workspace_id: string;
  asset_id?: string;
  mesh_file_id?: string;
  lod_preset: string;
  lod_count: number;
  level_ratios?: number[];
  max_error?: number;
  preserve_boundary?: boolean;
  protect_sharp_features?: boolean;
  preserve_uv_seams?: boolean;
  parent_operation_id?: string;
}

export interface LODGenerateResponse {
  job_id: string;
  operation_id: string;
  workspace_id: string;
  source_asset_id: string;
  status: string;
  message: string;
  reused?: boolean;
}

export interface WorkspaceOperationOutputAsset {
  asset_id: string;
  filename: string;
  file_type: string;
  asset_type?: string | null;
  format: string;
  size_bytes: number;
  created_at?: string | null;
  thumbnail_url?: string | null;
  download_url: string;
  can_load_in_viewer: boolean;
}

export interface WorkspaceOperationOutput {
  operation_id: string;
  operation_type: string;
  created_at?: string | null;
  outputs: WorkspaceOperationOutputAsset[];
}

export interface WorkspaceOperationOutputsResponse {
  workspace_id: string;
  source_asset_id: string;
  category: WorkspaceOutputCategory;
  operations: WorkspaceOperationOutput[];
}

class ApiClient {
  private client: AxiosInstance;
  private config: ApiConfig;

  constructor(config: ApiConfig) {
    this.config = config;
    this.client = axios.create({
      baseURL: config.baseURL,
      timeout: config.timeout || 30000,
      headers: {
        'Content-Type': 'application/json'
      }
    });

    // Set auth token if provided
    if (config.apiKey) {
      this.client.defaults.headers.common['Authorization'] = `Bearer ${config.apiKey}`;
    }

    this.setupInterceptors();
  }

  private setupInterceptors() {
    // Request interceptor
    this.client.interceptors.request.use(
      (config) => {
        // If uploading FormData, ensure Content-Type is not forced to application/json
        // Only delete Content-Type if explicitly set by the caller.
        // Axios auto-sets 'multipart/form-data; boundary=...' when Content-Type is absent.
        // Some proxies require explicit header, so we only delete if it's 'application/json'
        // or explicitly set to 'multipart/form-data' without boundary.
        if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
          if (config.headers) {
            const contentType = config.headers['Content-Type'] || (config.headers as any)['content-type'];
            // Only remove if it's application/json (default axios default) or malformed multipart
            if (contentType && (contentType === 'application/json' || 
                (contentType.startsWith('multipart/form-data') && !contentType.includes('boundary=')))) {
              delete config.headers['Content-Type'];
              delete (config.headers as any)['content-type'];
            }
          }
          if (!config.timeout || config.timeout < 600000) {
            config.timeout = 600000;
          }
        }
        return config;
      },
      (error) => {
        console.error('[API] Request error:', error);
        return Promise.reject(error);
      }
    );

    // Response interceptor
    this.client.interceptors.response.use(
      (response) => response,
      (error: AxiosError) => {
        const apiError = this.handleError(error);
        if (!axios.isCancel(error) && error.code !== 'ERR_CANCELED') {
          console.error('[API] Response error:', apiError);
        }
        return Promise.reject(apiError);
      }
    );
  }

  private handleError(error: AxiosError): ApiError {
    const apiError = new Error() as ApiError;
    
    if (error.response) {
      // Server responded with error status
      const errorData = error.response.data as any; // Use any to handle different error response formats
      
      // Extract error message with priority: detail > message > default
      let errorMessage = 'An error occurred';
      let errorCode = 'API_ERROR';
      
      if (errorData) {
        // Handle FastAPI style errors with detail field
        if (errorData.detail) {
          errorMessage = typeof errorData.detail === 'string' 
            ? errorData.detail 
            : JSON.stringify(errorData.detail);
        } else if (errorData.message) {
          errorMessage = errorData.message;
        }
        
        // Extract error code
        if (errorData.error) {
          errorCode = errorData.error;
        } else if (errorData.code) {
          errorCode = errorData.code;
        }
      }
      
      // Fallback to HTTP status text if no detailed message
      if (errorMessage === 'An error occurred' && error.response.statusText) {
        errorMessage = `${error.response.status} ${error.response.statusText}`;
      }
      
      apiError.message = errorMessage;
      apiError.code = errorCode;
      apiError.status = error.response.status;
      apiError.response = errorData;
    } else if (error.code === 'ECONNABORTED' || error.message?.toLowerCase().includes('timeout')) {
      apiError.message = 'Request timed out. Please try again.';
      apiError.code = 'TIMEOUT_ERROR';
    } else if (error.request) {
      // Request was made but no response received
      apiError.message = 'No response from server. Please check your internet connection and try again.';
      apiError.code = 'NETWORK_ERROR';
    } else {
      // Something else happened
      apiError.message = error.message || 'Unknown error occurred';
      apiError.code = 'UNKNOWN_ERROR';
    }

    return apiError;
  }

  private async retry<T>(
    operation: () => Promise<T>,
    retries: number = this.config.retries || 2
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (retries > 0) {
        await new Promise(resolve => setTimeout(resolve, 300));
        return this.retry(operation, retries - 1);
      }
      throw error;
    }
  }

  // Update configuration
  updateConfig(newConfig: Partial<ApiConfig>) {
    this.config = { ...this.config, ...newConfig };
    
    // Update base URL if changed
    if (newConfig.baseURL) {
      this.client.defaults.baseURL = newConfig.baseURL;
    }
    
    // Update auth header if API key changed
    if (newConfig.apiKey !== undefined) {
      if (newConfig.apiKey) {
        this.client.defaults.headers.common['Authorization'] = `Bearer ${newConfig.apiKey}`;
      } else {
        delete this.client.defaults.headers.common['Authorization'];
      }
    }
  }

  // System Management Endpoints
  async getHealthStatus(): Promise<HealthStatus> {
    const response = await this.retry(() => 
      this.client.get<HealthStatus>('/api/v1/system/health')
    );
    return response.data;
  }

  async getSystemStatus(): Promise<SystemStatus> {
      const response = await this.retry(() =>
        this.client.get<SystemStatus>('/api/v1/system/status')
      );
      return response.data;
    }

    async getSystemStats(): Promise<SystemStats> {
      const response = await this.client.get<SystemStats>('/api/v1/system/stats');
      return response.data;
    }

  private inFlightModels = new Map<string, Promise<AvailableModels>>();
  private modelsCache = new Map<string, { data: AvailableModels; expiresAt: number }>();

  async getAvailableModels(feature?: string): Promise<AvailableModels> {
    const cacheKey = feature || '';
    const cached = this.modelsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const existing = this.inFlightModels.get(cacheKey);
    if (existing) {
      return existing;
    }
    const params = feature ? { feature } : {};
    const request = this.retry(() =>
      this.client.get<AvailableModels>('/api/v1/system/models', { params })
    ).then((response) => {
      this.modelsCache.set(cacheKey, { data: response.data, expiresAt: Date.now() + 10_000 });
      return response.data;
    }).finally(() => {
      this.inFlightModels.delete(cacheKey);
    });
    this.inFlightModels.set(cacheKey, request);
    return request;
  }

  async getAvailableFeatures(): Promise<FeaturesResponse> {
    const response = await this.retry(() => 
      this.client.get<FeaturesResponse>('/api/v1/system/features')
    );
    return response.data;
  }


  // Job Management Endpoints
  async getJobStatus(jobId: string): Promise<JobInfo> {
    const response = await this.retry(() => 
      this.client.get<JobInfo>(`/api/v1/system/jobs/${jobId}`)
    );
    return response.data;
  }

  async getJobResultInfo(jobId: string): Promise<JobResultInfo> {
    const response = await this.retry(() => 
      this.client.get<JobResultInfo>(`/api/v1/system/jobs/${jobId}/info`)
    );
    return response.data;
  }


  async getJobsHistory(params?: JobsHistoryParams): Promise<JobsHistoryResponse> {
    const response = await this.retry(() => 
      this.client.get<JobsHistoryResponse>('/api/v1/system/jobs/history', { params })
    );
    return response.data;
  }

  async cancelGenerationJob(jobId: string): Promise<{ job_id: string; status: string; cancelled: boolean; message: string }> {
    const response = await this.client.post<{ job_id: string; status: string; cancelled: boolean; message: string }>(
      `/api/v1/generate/cancel/${encodeURIComponent(jobId)}`
    );
    return response.data;
  }

  async retryPostprocess(jobId: string): Promise<{ job_id: string; status: string; postprocess_status: string; result?: any }> {
    const response = await this.client.post<{ job_id: string; status: string; postprocess_status: string; result?: any }>(
      `/api/v1/system/jobs/${encodeURIComponent(jobId)}/postprocess/retry`
    );
    return response.data;
  }

  async deleteJob(jobId: string): Promise<BaseApiResponse & { asset_workspace_deleted?: boolean; asset_workspace_status?: 'deleted' | 'missing' | 'not_recorded' | 'failed' | string; cleanup_error?: string | null }> {
    const response = await this.client.delete<BaseApiResponse & { asset_workspace_deleted?: boolean; asset_workspace_status?: 'deleted' | 'missing' | 'not_recorded' | 'failed' | string; cleanup_error?: string | null }>(
      `/api/v1/system/jobs/${jobId}`
    );
    return response.data;
  }

  async getStorageBreakdown(): Promise<{
    success: boolean;
    data: {
      root_path: string;
      total_bytes: number;
      total_mb: number;
      total_gb: number;
      categories: Record<
        'mesh' | 'texture' | 'rigging' | 'temp',
        { bytes: number; count: number; percent: number; size_mb: number; size_gb: number }
      >;
    };
  }> {
    const response = await this.retry(() =>
      this.client.get('/api/v1/system/storage-breakdown')
    );
    return response.data;
  }

  async cleanupStorage(daysOld: number = 7, dryRun: boolean = false): Promise<{
    success: boolean;
    dry_run: boolean;
    days_old: number;
    files_affected: number;
    freed_bytes: number;
    freed_mb: number;
    message: string;
  }> {
    const response = await this.client.post(
      '/api/v1/system/storage-cleanup',
      null,
      { params: { days_old: daysOld, dry_run: dryRun } }
    );
    return response.data;
  }

  // NEW File Upload Endpoints
  async uploadImageFile(
    file: File,
    onProgress?: (loadedBytes: number, totalBytes?: number) => void,
    signal?: AbortSignal,
    workspaceId?: string,
  ): Promise<FileUploadResponse> {
    const formData = new FormData();
    formData.append('file', file);
    if (workspaceId) formData.append('workspace_id', workspaceId);

    const response = await this.client.post<FileUploadResponse>(
      '/api/v1/file-upload/image',
      formData,
      {
        headers: {
          'Content-Type': 'multipart/form-data'
        },
        signal,
        onUploadProgress: (progressEvent) => {
          if (onProgress) onProgress(progressEvent.loaded, progressEvent.total);
        }
      }
    );
    return response.data;
  }

  async getWorkspaceOperationOutputs(
    workspaceId: string,
    sourceAssetId: string,
    category: WorkspaceOutputCategory,
    signal?: AbortSignal,
  ): Promise<WorkspaceOperationOutputsResponse> {
    const response = await this.client.get<WorkspaceOperationOutputsResponse>(
      `/api/v1/system/workspace/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(sourceAssetId)}/outputs`,
      { params: { category }, signal },
    );
    return response.data;
  }

  async getLODProfiles(signal?: AbortSignal): Promise<LODProfilesResponse> {
    const response = await this.client.get<LODProfilesResponse>('/api/v1/lod/profiles', { signal });
    return response.data;
  }

  async checkLODCapability(
    workspaceId: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<LODCapabilityResponse> {
    const response = await this.client.get<LODCapabilityResponse>('/api/v1/lod/capability', {
      params: { workspace_id: workspaceId, asset_id: assetId },
      signal,
    });
    return response.data;
  }

  async getWorkspaceAssetLODs(
    workspaceId: string,
    sourceAssetId: string,
    signal?: AbortSignal,
  ): Promise<LODWorkspaceAssetsResponse> {
    const response = await this.client.get<LODWorkspaceAssetsResponse>(
      `/api/v1/lod/workspace/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(sourceAssetId)}`,
      { signal },
    );
    return response.data;
  }

  async generateMeshLODs(
    payload: LODGenerateRequest,
    signal?: AbortSignal,
  ): Promise<LODGenerateResponse> {
    const response = await this.client.post<LODGenerateResponse>('/api/v1/lod', payload, { signal });
    return response.data;
  }

  async getCollisionProfiles(signal?: AbortSignal): Promise<CollisionProfilesResponse> {
    const response = await this.client.get<CollisionProfilesResponse>('/api/v1/collision/profiles', { signal });
    return response.data;
  }

  async checkCollisionCapability(
    workspaceId: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<CollisionCapabilityResponse> {
    const response = await this.client.get<CollisionCapabilityResponse>('/api/v1/collision/capability', {
      params: { workspace_id: workspaceId, asset_id: assetId },
      signal,
    });
    return response.data;
  }

  async getWorkspaceAssetCollision(
    workspaceId: string,
    sourceAssetId: string,
    signal?: AbortSignal,
  ): Promise<CollisionWorkspaceAssetsResponse> {
    const response = await this.client.get<CollisionWorkspaceAssetsResponse>(
      `/api/v1/collision/workspace/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(sourceAssetId)}`,
      { signal },
    );
    return response.data;
  }

  async getBakeProfiles(signal?: AbortSignal): Promise<BakeProfilesResponse> {
    const response = await this.client.get<BakeProfilesResponse>('/api/v1/bake/profiles', { signal });
    return response.data;
  }

  async listBakeCandidates(
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<{ workspace_id: string; active_mesh_asset_id?: string | null; candidates: BakeCandidateMesh[] }> {
    const response = await this.client.get(
      `/api/v1/bake/workspace/${encodeURIComponent(workspaceId)}/candidates`,
      { signal },
    );
    return response.data;
  }

  async checkBakeCapability(
    workspaceId: string,
    lowAssetId: string,
    highAssetId?: string | null,
    signal?: AbortSignal,
  ): Promise<BakeCapabilityResponse> {
    const response = await this.client.get<BakeCapabilityResponse>('/api/v1/bake/capability', {
      params: {
        workspace_id: workspaceId,
        low_asset_id: lowAssetId,
        ...(highAssetId ? { high_asset_id: highAssetId } : {}),
      },
      signal,
    });
    return response.data;
  }

  async getWorkspaceAssetBakes(
    workspaceId: string,
    lowAssetId: string,
    signal?: AbortSignal,
  ): Promise<{ workspace_id: string; low_asset_id: string; operations: BakeOperationRecord[] }> {
    const response = await this.client.get(
      `/api/v1/bake/workspace/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(lowAssetId)}`,
      { signal },
    );
    return response.data;
  }

  async getEngineExportProfiles(signal?: AbortSignal): Promise<EngineExportProfilesResponse> {
    const response = await this.client.get<EngineExportProfilesResponse>('/api/v1/system/export/profiles', {
      signal,
    });
    return response.data;
  }

  async getWorkspaceExportInventory(
    workspaceId: string,
    sourceAssetId: string,
    signal?: AbortSignal,
  ): Promise<EngineExportInventoryResponse> {
    const response = await this.client.get<EngineExportInventoryResponse>(
      `/api/v1/system/workspaces/${encodeURIComponent(workspaceId)}/export-inventory`,
      {
        params: { source_asset_id: sourceAssetId },
        signal,
      },
    );
    return response.data;
  }

  async exportEnginePackage(
    workspaceId: string,
    request: EngineExportPackageRequest,
  ): Promise<Blob> {
    const response = await this.client.post(
      `/api/v1/system/workspaces/${encodeURIComponent(workspaceId)}/export-package`,
      request,
      { responseType: 'blob', timeout: 180_000 },
    );
    return response.data;
  }

  async downloadWorkspaceMesh(assetId: string): Promise<Blob> {
    const response = await this.client.get(
      `/api/v1/system/jobs/${encodeURIComponent(assetId)}/download`,
      { responseType: 'blob' },
    );
    return response.data;
  }

  async replaceWorkspaceMeshFile(workspaceId: string, assetId: string, file: File): Promise<FileUploadResponse> {
    return this.uploadMeshFile(file, undefined, undefined, workspaceId, assetId);
  }

  async uploadMeshFile(
    file: File,
    onProgress?: (loadedBytes: number, totalBytes?: number) => void,
    signal?: AbortSignal,
    workspaceId?: string,
    assetId?: string,
  ): Promise<FileUploadResponse> {
    const formData = new FormData();
    formData.append('file', file);
    if (assetId && !workspaceId) throw new Error('workspaceId is required when replacing an asset');
    if (workspaceId) formData.append('workspace_id', workspaceId);
    if (assetId) formData.append('asset_id', assetId);

    const response = await this.client.post<FileUploadResponse>(
      '/api/v1/file-upload/mesh',
      formData,
      {
        headers: {
          'Content-Type': 'multipart/form-data'
        },
        signal,
        onUploadProgress: (progressEvent) => {
          if (onProgress) onProgress(progressEvent.loaded, progressEvent.total);
        }
      }
    );
    return response.data;
  }


  // Mesh Generation Endpoints
  async generateMesh(request: ImageToMeshRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/generate',
      request
    );
    return response.data;
  }

  async textMeshPainting(request: MeshPaintingRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/texture',
      request
    );
    return response.data;
  }

  async imageMeshPainting(request: MeshPaintingRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/texture',
      request
    );
    return response.data;
  }


  // Mesh Segmentation Endpoints
  async segmentMesh(request: MeshSegmentationRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/segment',
      request
    );
    return response.data;
  }


  // Auto Rigging Endpoints
  async generateRig(request: AutoRiggingRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/rig',
      request
    );
    return response.data;
  }


  // Supported Formats Endpoints



  // Mesh Retopology Endpoints
  async retopologizeMesh(request: MeshRetopologyRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/retopo',
      request
    );
    return response.data;
  }

  async refineMesh(request: MeshRefinementRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/refine',
      request
    );
    return response.data;
  }



  // Mesh UV Unwrapping Endpoints
  async unwrapMeshUV(request: MeshUVUnwrappingRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/unwrap',
      request
    );
    return response.data;
  }




  // Motion Generation Endpoints (ARDY)
  async generateMotion(request: MotionGenerationRequest): Promise<BaseApiResponse> {
    const response = await this.client.post<BaseApiResponse>(
      '/api/v1/motion',
      request
    );
    return response.data;
  }




  // ─── Log Management Endpoints ───────────────────────────────────────────────

  async getLogs(limit: number = 100, level?: string): Promise<any[]> {
    const params: any = { lines: String(limit) };
    if (level) params.level = level.toUpperCase();
    const response = await this.client.get('/api/v1/system/logs', { params });
    const rawLogs = response?.data?.logs || (response as any)?.logs || [];
    return rawLogs.map((log: any, index: number) => ({
      id: log.id || `log-${index}-${Date.now()}`,
      timestamp: log.timestamp || log.ts || new Date().toISOString(),
      level: (log.level || 'info').toLowerCase(),
      source: log.source || log.logger || 'system',
      message: log.message || '',
    }));
  }

  async clearLogs(): Promise<void> {
    await this.client.delete('/api/v1/system/logs/files/master.log');
  }

  /** Fire-and-forget client activity log to backend master.log. */
  logActivity(type: string, detail: string): void {
    fetch('/api/v1/system/logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, detail }),
    }).catch(() => {});
  }

  // Utility methods
  async checkConnection(): Promise<boolean> {
    try {
      await this.getHealthStatus();
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Fast health check with minimal timeout and retries for app initialization
   */
  async quickHealthCheck(): Promise<boolean> {
    try {
      // Create a quick health check with minimal timeout and no retries
      const response = await this.client.get<HealthStatus>('/api/v1/system/health', {
        timeout: 5000, // 5 second timeout
        // No retry wrapper - fail fast
      });
      return response.data.status === 'healthy';
    } catch (error) {
      return false;
    }
  }

  getConfig(): ApiConfig {
    return { ...this.config };
  }

  get<T = any>(path: string, ...args: any[]): Promise<T> {
    return this.client.get(path, ...args).then((response) => response.data);
  }

  post<T = any>(path: string, data?: any, ...args: any[]): Promise<T> {
    return this.client.post(path, data, ...args).then((response) => response.data);
  }

  // Phase 3 Workflow Endpoints (/api/v1/workflows)
  async getWorkflowCatalog(): Promise<{ nodes: any[] }> {
    return this.client.get('/api/v1/workflows/catalog').then((r) => r.data);
  }

  async validateWorkflow(payload: {
    definition: Record<string, any>;
    workspace_id?: string | null;
    runtime_inputs?: Record<string, any>;
    require_model_weights?: boolean;
  }): Promise<{
    valid: boolean;
    execution_order: string[];
    diagnostics: Array<{
      id: string;
      severity: 'error' | 'warning';
      message: string;
      node_id?: string | null;
      port_id?: string | null;
    }>;
  }> {
    return this.client.post('/api/v1/workflows/validate', payload).then((r) => r.data);
  }

  async importWorkflow(definition: Record<string, any>): Promise<{
    definition: Record<string, any>;
    validation: { valid: boolean; execution_order: string[]; diagnostics: any[] };
  }> {
    return this.client.post('/api/v1/workflows/import', { definition }).then((r) => r.data);
  }

  async exportWorkflow(workflowId: string): Promise<Record<string, any>> {
    return this.client.get(`/api/v1/workflows/${encodeURIComponent(workflowId)}/export`).then((r) => r.data);
  }

  async listWorkflows(workspaceId?: string | null): Promise<{ workflows: any[] }> {
    return this.client
      .get('/api/v1/workflows', { params: workspaceId ? { workspace_id: workspaceId } : undefined })
      .then((r) => r.data);
  }

  async getWorkflow(workflowId: string): Promise<{ workflow: any }> {
    return this.client.get(`/api/v1/workflows/${encodeURIComponent(workflowId)}`).then((r) => r.data);
  }

  async createWorkflow(payload: {
    name: string;
    description?: string;
    workspace_id?: string | null;
    definition: Record<string, any>;
  }): Promise<{ workflow: any }> {
    return this.client.post('/api/v1/workflows', payload).then((r) => r.data);
  }

  async updateWorkflow(
    workflowId: string,
    payload: {
      name?: string;
      description?: string;
      expected_revision: number;
      definition: Record<string, any>;
    },
  ): Promise<{ workflow: any }> {
    return this.client.put(`/api/v1/workflows/${encodeURIComponent(workflowId)}`, payload).then((r) => r.data);
  }

  async deleteWorkflow(workflowId: string): Promise<{ deleted: boolean; workflow_id: string }> {
    return this.client.delete(`/api/v1/workflows/${encodeURIComponent(workflowId)}`).then((r) => r.data);
  }

  async startWorkflowRun(payload: {
    workspace_id: string;
    workflow_id?: string | null;
    definition?: Record<string, any>;
    runtime_inputs?: Record<string, any>;
    idempotency_key?: string;
    require_model_weights?: boolean;
  }): Promise<{ run: any; attempts: any[]; deduplicated: boolean }> {
    return this.client.post('/api/v1/workflows/runs', payload).then((r) => r.data);
  }

  async getWorkflowRun(runId: string): Promise<{ run: any; attempts: any[] }> {
    return this.client.get(`/api/v1/workflows/runs/${encodeURIComponent(runId)}`).then((r) => r.data);
  }

  async cancelWorkflowRun(runId: string): Promise<{ run: any }> {
    return this.client.post(`/api/v1/workflows/runs/${encodeURIComponent(runId)}/cancel`).then((r) => r.data);
  }

  async retryWorkflowRun(runId: string): Promise<{ run: any; attempts: any[] }> {
    return this.client.post(`/api/v1/workflows/runs/${encodeURIComponent(runId)}/retry`).then((r) => r.data);
  }

  // Agent Endpoints
  async agentChat(request: AgentChatRequest, options?: { signal?: AbortSignal }): Promise<AgentChatResponse> {
    const response = await this.client.post<AgentChatResponse>('/api/v1/agent/chat', request, {
      signal: options?.signal,
      timeout: 120_000,
    });
    return response.data;
  }

  async getAgentHealth(): Promise<AgentHealthResponse> {
    const response = await this.client.get<AgentHealthResponse>('/api/v1/agent/health');
    return response.data;
  }

  async getAgentModelOptions(): Promise<AgentModelOptions> {
    const response = await this.client.get<AgentModelOptions>('/api/v1/agent/model-options');
    return response.data;
  }

  async listAgentModels(params?: {
    apiBaseUrl?: string;
    apiKey?: string;
  }): Promise<AgentModelsListResponse> {
    const body: Record<string, string> = {};
    if (params?.apiBaseUrl?.trim()) body.apiBaseUrl = params.apiBaseUrl.trim();
    if (params?.apiKey?.trim()) body.apiKey = params.apiKey.trim();
    const response = await this.client.post<AgentModelsListResponse>('/api/v1/agent/models', body);
    return response.data;
  }

  async compactAgentConversation(conversationId: string): Promise<{ conversation_id: string; tokens_saved: number }> {
    const response = await this.client.post(`/api/v1/agent/conversations/${encodeURIComponent(conversationId)}/compact`);
    return response.data;
  }

  async listAgentConversations(): Promise<{ conversations: AgentConversationSummary[] }> {
    const response = await this.client.get('/api/v1/agent/conversations');
    return response.data;
  }

  async getAgentConversation(conversationId: string): Promise<AgentConversation> {
    const response = await this.client.get(`/api/v1/agent/conversations/${encodeURIComponent(conversationId)}`);
    return response.data;
  }

  async upsertAgentConversation(
    conversationId: string,
    payload: AgentConversationUpsertRequest,
  ): Promise<AgentConversationSummary> {
    const response = await this.client.put(
      `/api/v1/agent/conversations/${encodeURIComponent(conversationId)}`,
      payload,
    );
    return response.data;
  }

  async deleteAgentConversation(conversationId: string): Promise<{ conversation_id: string; deleted: boolean }> {
    const response = await this.client.delete(`/api/v1/agent/conversations/${encodeURIComponent(conversationId)}`);
    return response.data;
  }
  async getAgentToolApprovalStatus(approvalId: string): Promise<AgentToolApprovalStatus> {
    const response = await this.client.get<AgentToolApprovalStatus>(
      `/api/v1/agent/tool-approvals/${encodeURIComponent(approvalId)}`,
    );
    return response.data;
  }

  async listAgentAvailableUploads(limit = 50): Promise<FileMetadata[]> {
    const response = await this.client.get<FileMetadata[]>('/api/v1/file-upload/list', {
      params: { limit },
    });
    return response.data;
  }


}

// Create singleton instance
let apiClient: ApiClient;

export const createApiClient = (config: ApiConfig): ApiClient => {
  apiClient = new ApiClient(config);
  return apiClient;
};

export const getApiClient = (): ApiClient => {
  if (!apiClient) {
    // ponytail: lazy same-origin default so callers work without explicit
    // init; the Next.js /api/v1 proxy route forwards to BACKEND_URL at runtime.
    apiClient = new ApiClient({ baseURL: '' });
  }
  return apiClient;
};

export const getApiUrl = (): string => {
  if (!apiClient) {
    return '';
  }
  return apiClient.getConfig().baseURL;
};

export default ApiClient; 
