import type { GenerationSettings } from '../features/workspace/types';

export type GenerationMode = 'image-to-3d';
export type QualityPreset = 'low-poly' | 'standard' | 'high-poly' | 'ultra' | 'draft';
export type GenerationStatus = 'idle' | 'uploading' | 'queued' | 'processing' | 'generating' | 'texturing' | 'completed' | 'failed' | 'cancelled';
export type ExportFormat = 'glb' | 'fbx' | 'obj' | 'stl';
export type ViewerMode = 'solid' | 'wireframe' | 'texture' | 'material';

export type WorkspaceType =
  | 'mesh-generation'
  | 'texture-generation'
  | 'remesh'
  | 'post-processing';

export interface GenerationConfig {
  mode: GenerationMode;
  prompt: string;
  referenceImage?: string;
  quality: QualityPreset;
  generateTexture: boolean;
  autoRig: boolean;
  negativePrompt?: string;
  stylePreset?: string;
  model?: string;
  steps?: number;
  cfgScale?: number;
  seed?: string;
  workspace?: WorkspaceType;
  low_vram?: boolean;
}

export interface GenerationResult {
  modelUrl: string;
  thumbnailUrl: string;
  polygonCount: number;
  vertexCount: number;
  textureResolution?: string;
  hasRig: boolean;
  downloadUrls: Partial<Record<ExportFormat, string>>;
  fileSize: number;
}

export interface LogEntry {
  id: string;
  timestamp: Date;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface GenerationJob {
  id: string;
  status: GenerationStatus;
  config: GenerationConfig;
  progress: number;
  estimatedSeconds: number;
  elapsedSeconds: number;
  logs: LogEntry[];
  result?: GenerationResult;
  createdAt: Date;
  updatedAt: Date;
}

export interface RecentPrompt {
  id: string;
  text: string;
  mode: GenerationMode;
  thumbnailUrl?: string;
  createdAt: Date;
}

export interface BatchQueueItem {
  id: string;
  imageFileId: string;
  preprocessingArtifactId?: string | null;
  preprocessingMetadata?: any;
  aiModel: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  result?: GenerationResult;
  error?: string;
  jobId?: string; // Associated generation job ID
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  // Output and production settings captured when the item is enqueued.
  textureQuality?: GenerationSettings['textureQuality'];
  texture_resolution?: GenerationSettings['texture_resolution'];
  textureResolution?: GenerationSettings['textureResolution'];
  quadTopology?: GenerationSettings['quadTopology'];
  topologyMode?: GenerationSettings['topologyMode'];
  seed?: GenerationSettings['seed'];
  removeBackground?: GenerationSettings['removeBackground'];
  autoOptimizeSettings?: GenerationSettings['autoOptimizeSettings'];
  generateTexture?: GenerationSettings['generateTexture'];
  highResolutionNormalBaking?: GenerationSettings['highResolutionNormalBaking'];
  generateLOD?: GenerationSettings['generateLOD'];
  lodPreset?: GenerationSettings['lodPreset'];
  lodCount?: GenerationSettings['lodCount'];
  candidateCount?: GenerationSettings['candidateCount'];
  partCountRange?: GenerationSettings['partCountRange'];
  rigType?: GenerationSettings['rigType'];
  exportFormats?: GenerationSettings['exportFormats'];
  slicerHandoff?: GenerationSettings['slicerHandoff'];
  generateCollision?: GenerationSettings['generateCollision'];
  enablePrintabilityCheck?: GenerationSettings['enablePrintabilityCheck'];
  enableAutoRepair?: GenerationSettings['enableAutoRepair'];
  enableAutoRig?: GenerationSettings['enableAutoRig'];
  autoRigMode?: GenerationSettings['autoRigMode'];
  enablePostprocess?: GenerationSettings['enablePostprocess'];
  preprocessingPreviewUrl?: string | null;
  preprocessingReviewOverride?: GenerationSettings['preprocessingReviewOverride'];
  enhancementEnabled?: GenerationSettings['enhancementEnabled'];
}

export interface ViewerState {
  mode: ViewerMode;
  autoRotate: boolean;
  showGrid: boolean;
  showWireframe: boolean;
  fullscreen: boolean;
  showStats: boolean;
}

export interface UploadedImage {
  file: File;
  preview: string;
  width: number;
  height: number;
  url?: string;
}

export interface Feature {
  title: string;
  description: string;
  icon: string;
  gradient: string;
}

export interface ApiResponse<T> {
  data: T;
  message?: string;
  success?: boolean;
}

export interface ProviderOption {
  id: string;
  label: string;
  available: boolean;
  vramMb?: number;
  description?: string;
  vram_required_mb?: number;
  supports_text_to_3d?: boolean;
  supports_image_to_3d?: boolean;
  low_vram_supported?: boolean;
  low_vram_required_mb?: number;
  workspace_compatibility?: WorkspaceType[];
  colab_incompatible?: boolean;
  colab_skip_reason?: string | null;
}

export interface RuntimeOptions {
  three_d_models: ProviderOption[];
  texture_models: ProviderOption[];
  render_qualities: ProviderOption[];
  resolutions: ProviderOption[];
  texture_resolutions?: ProviderOption[];
  output_formats: ProviderOption[];
  vram_limits: number[];
  gpu_options: ProviderOption[];
  active_provider: string;
  colab_detected?: boolean;
  colab_detected_vram_mb?: number;
  colab_preparation_limit_mb?: number | null;
}

export interface InstallProgress {
  model_id: string;
  phase: string;
  progress: number;
  percent: number;
  speed_mbps: number;
  speed_bps?: number;
  downloaded_mb: number;
  bytes_downloaded?: number;
  total_mb: number;
  bytes_total?: number;
  eta_seconds: number;
  status: 'idle' | 'starting' | 'downloading' | 'extracting' | 'installing' | 'completed' | 'failed' | 'error';
  log?: string;
  error?: string;
}

export interface ProjectLayer {
  id: string;
  type: 'texture' | 'lod' | 'remesh' | 'part_separation';
  name: string;
  enabled: boolean;
  visible: boolean;
  data: any;
  sourceTab: string;
  timestamp: Date;
}

export interface ProjectAsset {
  id: string;
  name: string;
  modelUrl: string | null;
  modelData: any;
  layers: ProjectLayer[];
  metadata: {
    prompt: string;
    model: string;
    quality: string;
    createdAt: Date;
    thumbnailUrl?: string | null;
  };
}
