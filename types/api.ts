// Base API Response Types
export interface BaseApiResponse {
  job_id?: string;
  status: JobStatus;
  message: string;
}

export interface ErrorResponse {
  error: string;
  message: string;
  detail?: string;
}

// Job Management Types
export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface JobInfo {
  job_id: string;
  status: JobStatus;
  created_at: string;
  completed_at?: string;
  processing_time?: number;
  model_preference?: string;
  progress?: number;
  stage?: string;
  message?: string;
  logs?: { stage: string; progress: number; message: string; level: string; timestamp: string }[];
  error?: string | null;
  result?: {
    output_mesh_path?: string;
    thumbnail_path?: string;
    mesh_url?: string;
    model_url?: string;
    active_model_url?: string;
    thumbnail_url?: string;
    source_model_url?: string;
    high_fidelity_url?: string;
    game_ready_url?: string;
    zip_url?: string;
    asset_root?: string;
    postprocess_status?: string;
    production_status?: 'ready' | 'degraded' | 'failed' | string;
    degraded_reasons?: string[];
    generation_info?: {
      model_used: string;
      parameters: Record<string, any>;
      thumbnail_generated?: boolean;
    };
    quality_mode?: string;
    target_polycount?: number;
    texture_resolution?: number;
    master_to_derivative?: Record<string, any>;
    quality_trace?: Record<string, any>;
    lod_validation?: Record<string, any>;
    artifacts?: Record<string, any>;
    [key: string]: any;
  };
  input_image_url?: string;
  input_image_file_info?: {
    filename: string;
    file_size_bytes: number;
    file_size_mb: number;
    content_type: string;
    file_extension: string;
  };
}

export interface JobResultInfo {
  job_id: string;
  status: JobStatus;
  file_info: {
    file_exists: boolean;
    file_size_mb: number;
    file_extension: string;
    content_type: string;
  };
  generation_info: {
    model_used: string;
    processing_time: number;
  };
  mesh_download_urls: {
    direct_download: string;
    base64_download: string;
  };
  thumbnail_download_urls: {
    direct_download: string;
    base64_download: string;
  };
  result_metadata?: Record<string, any>;
}

// Jobs History Types
export interface HistoricalJob {
  job_id: string;
  status: JobStatus;
  feature: string;
  created_at: string;
  completed_at?: string;
  model_preference?: string;
  processing_time?: number;
  output_mesh_path?: string;
  thumbnail_path?: string;
  mesh_url?: string;
  thumbnail_url?: string;
  production_status?: 'ready' | 'degraded' | 'failed' | string;
  degraded_reasons?: string[];
  high_fidelity_url?: string;
  game_ready_url?: string;
  quality_mode?: string;
  target_polycount?: number;
  texture_resolution?: number;
  input_image_url?: string;
  input_image_file_info?: {
    filename: string;
    file_size_bytes: number;
    file_size_mb: number;
    content_type: string;
    file_extension: string;
  };
}

export interface JobsHistoryPagination {
  limit: number;
  offset: number;
  total: number;
  has_more: boolean;
}

export interface JobsHistoryFilters {
  status?: JobStatus | null;
  feature?: string | null;
  start_date?: string | null;
  end_date?: string | null;
}

export interface JobsHistoryResponse {
  jobs: HistoricalJob[];
  pagination: JobsHistoryPagination;
  filters: JobsHistoryFilters;
  timestamp: number;
}

export interface JobsHistoryParams {
  limit?: number;
  offset?: number;
  status?: JobStatus;
  feature?: string;
  start_date?: string;
  end_date?: string;
}

// System Status Types
export interface SystemStatus {
  timestamp: string;
  status?: string;
  system: {
    cpu_usage: number;
    memory: {
      total: number;
      available: number;
      used: number;
      percent: number;
    };
    disk: {
      total: number;
      free: number;
      used: number;
      percent: number;
    };
  };
  gpu: Array<{
    id: number;
    name: string;
    memory_total: number;
    memory_used: number;
    memory_free: number;
    memory_utilization: number;
    gpu_utilization: number;
    temperature: number;
  }>;
  models: {
    loaded: number;
    available: number;
    total_vram_used: number;
  };
  queue: {
    pending_jobs: number;
    processing_jobs: number;
    completed_jobs: number;
  };
  // Compatibility metrics retained for Workspace status and monitoring widgets
  gpu_utilization?: number;
  vram_used_mb?: number;
  vram_total_mb?: number;
  cpu_usage?: number;
  cpu_name?: string;
  cpu_cores?: number;
  cpu_threads?: number;
  ram_usage?: number;
  ram_total?: number;
  storage_used_gb?: number;
  storage_total_gb?: number;
  gpu_temp?: number;
  cuda_available?: boolean;
  gpus?: Array<{
    index: number;
    name: string;
    vram_mb: number;
    vram_used_mb: number;
    utilization: number;
    temperature: number;
  }>;
}

export interface ModelParameterSpec {
  type: 'integer' | 'number' | 'boolean' | 'string';
  default: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<string | number | boolean>;
  widget: 'slider' | 'number' | 'toggle' | 'select' | 'pills' | 'text' | 'hidden';
  owner: 'model' | 'platform' | 'post_processing' | 'adapter_internal';
  visibility: 'visible' | 'hidden';
  description?: string;
  adapter_path?: string;
}

// Available Models Types
export interface ModelRuntimeDetails {
  id: string;
  feature: string;
  name?: string;
  label?: string;
  description?: string;
  model_name?: string;
  model_type?: 'mesh' | 'texture' | 'rigging' | 'retopology' | 'uv' | 'motion' | string;
  ui_label?: string;
  ui_tag?: string;
  ui_note?: string;
  ui_badge?: string;
  enabled?: boolean;
  default_for_feature?: boolean;
  status: 'ready' | 'weights_missing' | 'gpu_unavailable' | string;
  weights_available: boolean;
  weights_downloadable: boolean;
  readiness_reason: string;
  cuda_available: boolean;
  vram_requirement?: number | null;
  max_workers?: number | null;
  supported_inputs?: string[];
  supported_outputs?: string[];
  model_path?: string | null;
  capabilities?: Record<string, any>;
  parameter_schema_version?: number;
  parameters?: Record<string, ModelParameterSpec>;
  default_parameters?: Record<string, unknown>;
}

export interface AvailableModels {
  available_models: Record<string, string[]>;
  weights_status?: Record<string, boolean>;
  model_details?: Record<string, ModelRuntimeDetails>;
  total_features: number;
  total_models: number;
}

export interface FeatureInfo {
  name: string;
  model_count: number;
  models: string[];
}

export interface FeaturesResponse {
  features: FeatureInfo[];
  total_features: number;
}

// File Upload Types - NEW
export interface FileUploadResponse {
  file_id: string;
  workspace_id?: string;
  asset_id?: string;
  filename: string;
  file_type: 'image' | 'mesh';
  file_size_mb: number;
  upload_time: string;
  expires_at: string;
  url?: string;
  thumbnail_url?: string;
  mesh_stats?: {
    polygon_count?: number;
    vertex_count?: number;
    topology?: 'Triangle' | 'Quad' | 'Adaptive';
    dimensions?: { x: number; y: number; z: number };
    bounding_box?: { min: number[]; max: number[]; extent?: number[]; diagonal?: number };
    object_count?: number;
    component_count?: number;
    material_count?: number;
    mesh_details?: Record<string, unknown>;
  };
  approval_status?: 'approved' | 'needs_review' | 'failed';
  warning?: string;
  validation?: unknown;
}

export interface FileMetadata {
  file_id: string;
  filename: string;
  file_type: 'image' | 'mesh';
  file_size_mb: number;
  file_size_bytes?: number;
  upload_time: string;
  expires_at: string | null;
  is_available: boolean;
  workspace_id?: string | null;
  asset_id?: string | null;
  thumbnail_url?: string | null;
}

// Mesh Generation Types - UPDATED
export interface ImageToMeshRequest {
  image_path?: string;
  image_base64?: string;
  image_file_id?: string; // preferred method
  texture_image_path?: string;
  texture_image_base64?: string;
  texture_image_file_id?: string;
  texture_enabled?: boolean;
  generate_texture?: boolean;
  texture_resolution?: number;
  texture_settings?: Record<string, any>;
  workspace_id?: string;
  parent_operation_id?: string;
  output_format: OutputFormat;
  model_preference?: string;
  model_parameters?: Record<string, any>;
  preprocessing_artifact_id?: string;
  preprocessing_review_override?: boolean;
  enhancement_enabled?: boolean;
  enable_printability_check?: boolean;
  enable_auto_repair?: boolean;
  enable_auto_rig?: boolean;
  auto_rig_mode?: 'skeleton' | 'skin' | 'full';

}

export interface MeshPaintingRequest {
  text_prompt?: string;
  image_path?: string;
  image_base64?: string;
  image_file_id?: string; // preferred method
  mesh_path?: string;
  mesh_base64?: string;
  mesh_file_id?: string; // preferred method
  texture_resolution?: number;
  output_format: OutputFormat;
  model_preference?: string;
  model_parameters?: Record<string, any>;
}


// Mesh Segmentation Types - UPDATED
export interface MeshSegmentationRequest {
  mesh_path?: string;
  mesh_base64?: string;
  mesh_file_id?: string; // preferred method
  // num_parts: number;
  output_format: 'glb' | 'json';
  model_preference?: string;
  model_parameters?: Record<string, any>;
}

// Auto Rigging Types - UPDATED
export interface AutoRiggingRequest {
  mesh_path?: string;
  mesh_file_id?: string; // preferred method
  rig_mode: 'skeleton' | 'skin' | 'full' | 'humanoid' | 'quadruped' | 'generic' | string;
  output_format: 'fbx' | 'glb';
  model_preference?: string;
  model_parameters?: Record<string, any>;
}

// Motion Generation Types
export interface MotionGenerationRequest {
  prompt: string;
  duration?: number;
  seed?: number | null;
  output_format?: 'json' | 'bvh';
  model_preference?: string;
  model_parameters?: {
    checkpoint?: string;
    post_process?: boolean;
    num_steps?: number;
    guidance_scale?: number;
    [key: string]: any;
  };
}

export interface MotionCheckpointsResponse {
  checkpoints: string[];
  default: string;
}

export interface MotionAvailableModelsResponse {
  models: Array<{
    id: string;
    name: string;
    description: string;
    vram_requirement_mb: number;
    device_support: string[];
    supported_formats: string[];
  }>;
}

// Mesh Retopology Types
export interface MeshRetopologyRequest {
  mesh_file_id : string; // preferred method
  target_vertex_count?: number;
  poly_type?: 'tri' | 'quad';
  output_format: OutputFormat;
  seed?: number;
  model_preference?: string;
  model_parameters?: Record<string, any>;
}

export interface MeshRefinementRequest {
  mesh_file_id?: string;
  mesh_path?: string;
  mesh_base64?: string;
  image_file_id?: string;
  image_path?: string;
  image_base64?: string;
  resolution?: 512 | 1024 | 1536;
  num_inference_steps?: number;
  seed?: number;
  remove_background?: boolean;
  sequential_cpu_offload?: boolean;
  preserve_transform?: boolean;
  output_format: 'glb' | 'obj';
  model_preference?: string;
  model_parameters?: Record<string, any>;
  workspace_id?: string;
  parent_operation_id?: string;
}

export interface RetopologyAvailableModels {
  available_models: string[];
  models_details: {
    [key: string]: {
      description: string;
      target_vertices: number;
      recommended_for: string;
    };
  };
}

// Mesh UV Unwrapping Types
export interface MeshUVUnwrappingRequest {
  mesh_file_id : string; // preferred method
  distortion_threshold?: number;
  pack_method?: 'blender';
  save_individual_parts?: boolean;
  save_visuals?: boolean;
  output_format: 'obj' | 'glb';
  model_preference?: string;
  model_parameters?: Record<string, any>;
}

export interface UVUnwrappingAvailableModels {
  available_models: string[];
  models_details: {
    [key: string]: {
      description: string;
      method: string;
      features: string[];
      recommended_for: string;
    };
  };
}

export interface UVPackMethods {
  pack_methods: {
    [key: string]: {
      description: string;
      requirements: string;
      speed: string;
      features?: string[];
    };
  };
}

// Legacy Upload Types (keeping for backward compatibility)
export interface UploadResponse {
  file_id?: string;
  filename?: string;
  file_path?: string;
  original_filename?: string;
  file_type?: string;
  file_size_mb?: number;
  size?: number;
  content_type?: string;
  message?: string;
}

// Supported Formats Types
export interface SupportedFormats {
  input_formats: {
    text?: string[];
    image?: string[];
    mesh?: string[];
    base64?: string[];
  };
  output_formats: {
    mesh?: string[];
    texture?: string[];
  };
  upload_limits?: {
    image_max_size_mb: number;
    mesh_max_size_mb: number;
    image_max_resolution: [number, number];
  };
}

// Common Types
export type OutputFormat = 'glb' | 'obj' | 'fbx' | 'ply';
export type ImageFormat = 'png' | 'jpg' | 'jpeg' | 'webp' | 'bmp' | 'tiff';

// Health Check Types
export interface HealthStatus {
  status: 'healthy' | 'unhealthy';
  timestamp: string;
  uptime: number;
}

// File Upload Types
export interface FileUploadOptions {
  accept?: string;
  maxSize?: number;
  multiple?: boolean;
}

export interface UploadProgress {
  loaded: number;
  total: number;
  percentage: number;
}

// API Client Configuration
export interface ApiConfig {
  baseURL: string;
  timeout?: number;
  apiKey?: string;
  retries?: number;
}

// Model Parameters Types
export interface ParameterSchema {
  type: 'integer' | 'number' | 'boolean' | 'string';
  description: string;
  default: any;
  minimum?: number;
  maximum?: number;
  enum?: any[];
  required: boolean;
}

export interface ModelParametersResponse {
  model_id: string;
  feature_type: string;
  vram_requirement: number;
  schema: {
    parameters: Record<string, ParameterSchema>;
  };
  timestamp: string;
}


export interface InstallStatus {
  [modelId: string]: {
    components?: {
      native_build?: { status: string; progress?: number };
    };
  };
}

export interface RuntimeConfig {
  cuda_device?: string;
  max_vram_mb?: number;
  cpu_threads?: string;
  render_quality?: string;
  resolution?: string;
  texture_resolution?: string;
  output_format?: string;
  texture_model?: string;
  low_vram?: boolean;
  vram_mode?: string;
}

export interface GenerationSettings {
  default_provider?: string;
  render_quality?: string;
  output_format?: string;
  resolution?: string;
  steps?: number;
  low_vram?: boolean;
  batch_generation_enabled?: boolean;
}

export interface ProviderOption {
  id: string;
  name: string;
  label: string;
  available: boolean;
  vramMb: number;
  colab_incompatible: boolean;
  colab_skip_reason: string | null;
}

export interface RuntimeOptions {
  three_d_models: ProviderOption[];
  texture_models: ProviderOption[];
  render_qualities: ProviderOption[];
  resolutions: ProviderOption[];
  texture_resolutions: ProviderOption[];
  output_formats: ProviderOption[];
  gpu_options: ProviderOption[];
  vram_limits: number[];
  active_provider: string;
  colab_detected: boolean;
  colab_detected_vram_mb: number | null;
  colab_preparation_limit_mb: number | null;
}

// System Stats (for ResourceMonitor header component)
export interface SystemStats {
  timestamp: string;
  cpu_percent: number;
  ram_used_gb: number;
  ram_total_gb: number;
  ram_percent: number;
  gpu_percent: number;
  vram_used_gb: number;
  vram_total_gb: number;
  vram_percent: number;
  gpu_name?: string;
  gpu_temp_c?: number;
}

// Agent Types
export interface AgentChatRequest {
  message: string;
  conversation_id?: string;
  request_id?: string;
  workspace_id?: string;
  resend?: boolean;
  context?: {
    workspace_id?: string;
    active_asset_id?: string;
    active_image_file_id?: string;
    active_image_name?: string;
    active_tool?: string;
    agent_name?: string;
    agent_tone?: 'chill' | 'concise' | 'technical';
    custom_instructions?: string;
    reasoning_effort?: string;
  };
}

export interface AgentToolCall {
  call_id?: string;
  tool: string;
  arguments: Record<string, any>;
  status: 'completed' | 'failed' | 'pending' | 'cancelled';
  approval_id?: string;
  operation_id?: string;
  job_id?: string;
  workspace_id?: string;
  asset_id?: string;
  route_path?: string;
  thumbnail_url?: string;
  result_summary?: string;
  error?: string;
  plan_steps?: Array<{ id: string; title: string; status: string; detail?: string }>;
  workflow_id?: string;
  run_id?: string;
  workflow_definition?: Record<string, unknown>;
  workflow_run?: Record<string, unknown>;
}

export interface AgentChatResponse {
  conversation_id: string;
  message: string;
  state: 'completed' | 'tool_calling' | 'error';
  tool_calls: AgentToolCall[];
}

export interface AgentToolApprovalStatus {
  approval_id: string;
  conversation_id: string;
  call_id: string;
  workspace_id?: string | null;
  tool: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'denied' | 'expired' | 'unknown';
  result?: Record<string, unknown> | null;
  error?: string | null;
  expires_at?: string | null;
}

export interface AgentConversationSummary {
  conversation_id: string;
  title: string;
  workspace_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  version?: number;
}

export interface AgentConversation extends AgentConversationSummary {
  messages: Array<Record<string, unknown>>;
}

export interface AgentConversationUpsertRequest {
  title: string;
  workspace_id?: string;
  expected_version?: number;
  messages: Array<Record<string, unknown>>;
}

export interface AgentHealthResponse {
  status: 'ready' | 'unconfigured';
  runtime_loaded: boolean;
  model_loaded: boolean;
  uptime_seconds?: number;
  idle_seconds?: number;
  active_requests?: number;
}

export interface AgentModelOptions {
  modelId: string;
  contextSize?: number | null;
  maxOutputTokens?: number | null;
  supportsReasoning?: boolean | null;
  effortOptions: string[];
  defaultEffort: string;
  configured: boolean;
}

export interface AgentModelSummary {
  id: string;
  label?: string | null;
  contextSize?: number | null;
  supportsReasoning?: boolean | null;
}

export interface AgentModelsListResponse {
  models: AgentModelSummary[];
  configured: boolean;
  error?: string | null;
}

// Error Types
export interface ApiError extends Error {
  code?: string;
  status?: number;
  response?: ErrorResponse;
} 