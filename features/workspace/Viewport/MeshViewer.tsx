'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';

import {
  useWorkspaceViewport,
  useWorkspaceTool,
  useWorkspaceAssets,
  useWorkspaceExecution,
  useWorkspaceGenerationSettings,
} from '../store/WorkspaceContext';
import type { EnvironmentSettings, ShadingMode } from '../types';
import { useViewerStore } from '@/stores/useViewerStore';
import { useAnimationStore } from '@/stores/useAnimationStore';
import { useRigStore, buildRigTree, createBoneId, type RigBone } from '@/stores/useRigStore';
import { buildBoneSegments, computeSkinWeightsAsync } from '../rig/skinWeights';
import { getApiClient } from '@/services/apiClient';
import { resolveCssColor } from '@/lib/utils';
import { AgentProgress } from '@/components/agents/loading-states/agent-progress';
import { collectMeshStats } from './meshStats';
import { loadGLBWithProgress } from '../lib/glbCache';
import {
  ENABLE_BROWSER_DRACO_PREVIEW,
  ensureDracoPreview,
  getCachedDracoPreview,
  getDracoPreviewOwnerId,
  getDracoPreviewRevision,
  invalidateDracoPreview,
} from '../lib/dracoPreview';
import {
  applyTextureAnisotropy,
  computeTargetQuaternion,
  resetMeshOrientation,
  applyQuaternionAroundCenter,
  detectQualityTier,
  getTargetPixelRatio,
  adaptPixelRatioForFrameTime,
  LIGHTING_PRESETS,
  QUALITY_CONFIGS,
  type QualityTier,
  type LightingMode,
} from './meshOrientation';
import { VIEWPORT_EVENTS, dispatchCameraQuaternionSync, type MeshOrientationAxis, type CameraPresetKey } from './viewportEvents';

import { toast } from "@/components/motion/animated-toast-stack";
import { HugeiconsIcon } from '@hugeicons/react';
import { RefreshCw, SparklesIcon, AlertCircle } from '@hugeicons/core-free-icons';

// Setup shared loaders with Draco (WASM preloaded) and Meshopt decompression
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('/draco/gltf/');
if (typeof window !== 'undefined') {
  dracoLoader.preload();
}

const sharedGLTFLoader = new GLTFLoader();
sharedGLTFLoader.setDRACOLoader(dracoLoader);
sharedGLTFLoader.setMeshoptDecoder(MeshoptDecoder);

const sharedOBJLoader = new OBJLoader();
const sharedFBXLoader = new FBXLoader();
const sharedSTLLoader = new STLLoader();
const sharedPLYLoader = new PLYLoader();

const TEXTURE_MAP_KEYS = [
  'map', 'normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap', 'aoMap',
  'emissiveMap', 'alphaMap', 'displacementMap', 'specularMap', 'lightMap',
  'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap',
  'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'iridescenceMap',
  'iridescenceThicknessMap', 'specularColorMap', 'specularIntensityMap', 'anisotropyMap',
] as const;

/** Neutral PBR look for raw (untextured) imports so white defaults do not blow out under studio HDR. */
function createRawMeshMaterial(vertexColors: boolean): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: resolveCssColor(vertexColors ? 'var(--three-white)' : 'var(--three-material-9ca3af)'),
    roughness: 0.6,
    metalness: 0.02,
    vertexColors,
    side: THREE.DoubleSide,
  });
}

/** Replace legacy/white untextured loader materials with a neutral studio-safe PBR material. */
function normalizeLoadedMeshMaterials(object: THREE.Object3D): void {
  const replacements = new Map<THREE.Material, THREE.Material>();

  const normalizeMaterial = (material: THREE.Material, hasVertexColors: boolean): THREE.Material => {
    const cached = replacements.get(material);
    if (cached) return cached;

    const source = material as THREE.MeshStandardMaterial;
    const isSupported =
      material instanceof THREE.MeshStandardMaterial ||
      material instanceof THREE.MeshPhysicalMaterial ||
      material instanceof THREE.MeshPhongMaterial ||
      material instanceof THREE.MeshLambertMaterial ||
      material instanceof THREE.MeshBasicMaterial;
    if (!isSupported) return material;
    if (TEXTURE_MAP_KEYS.some((key) => Boolean((source as unknown as Record<string, unknown>)[key]))) {
      return material;
    }

    const luminance = source.color
      ? 0.2126 * source.color.r + 0.7152 * source.color.g + 0.0722 * source.color.b
      : 1;
    const isLegacy = material instanceof THREE.MeshPhongMaterial || material instanceof THREE.MeshLambertMaterial;
    const isBrightDefault = luminance >= 0.75;
    if (!isLegacy && !isBrightDefault) return material;

    const replacement = new THREE.MeshStandardMaterial({
      color: isBrightDefault
        ? resolveCssColor(hasVertexColors ? 'var(--three-white)' : 'var(--three-material-9ca3af)')
        : source.color.clone(),
      roughness: 0.6,
      metalness: 0.02,
      vertexColors: hasVertexColors || Boolean(source.vertexColors),
      side: isBrightDefault ? THREE.DoubleSide : material.side,
      transparent: material.transparent,
      opacity: material.opacity,
      alphaTest: material.alphaTest,
      depthWrite: material.depthWrite,
      flatShading: Boolean((material as THREE.MeshPhongMaterial).flatShading),
    });
    replacement.name = material.name;
    if (source.emissive && source.emissive.getHex() !== 0) {
      replacement.emissive.copy(source.emissive);
      replacement.emissiveIntensity = source.emissiveIntensity ?? 1;
    }
    replacements.set(material, replacement);
    return replacement;
  };

  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const hasVertexColors = Boolean(child.geometry?.getAttribute('color'));
    if (Array.isArray(child.material)) {
      child.material = child.material.map((material) => normalizeMaterial(material, hasVertexColors));
    } else if (child.material) {
      child.material = normalizeMaterial(child.material, hasVertexColors);
    }
    // Honor vertex colors embedded in PLY/OBJ geometry even when the material was reused.
    if (hasVertexColors) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        const standard = material as THREE.MeshStandardMaterial;
        if ('vertexColors' in standard && !standard.vertexColors) {
          standard.vertexColors = true;
          standard.needsUpdate = true;
        }
      }
    }
  });
}

/**
 * Extract outer polygon edges from an OBJ text when it contains quads/n-gons,
 * so wireframe overlay shows true quad topology instead of triangulated diagonals.
 */
function extractObjQuadEdgesGeometry(objText: string): THREE.BufferGeometry | null {
  const verts: number[] = [];
  const edgePositions: number[] = [];
  let hasQuadOrNgon = false;

  const lines = objText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line[0] === '#') continue;
    if (line[0] === 'v' && (line[1] === ' ' || line[1] === '\t')) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        verts.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
      }
    } else if (line[0] === 'f' && (line[1] === ' ' || line[1] === '\t')) {
      const parts = line.split(/\s+/).slice(1);
      if (parts.length < 3) continue;
      if (parts.length >= 4) hasQuadOrNgon = true;
      const vCount = verts.length / 3;
      const indices: number[] = [];
      for (const p of parts) {
        const raw = parseInt(p.split('/')[0], 10);
        if (Number.isNaN(raw)) continue;
        const idx = raw > 0 ? raw - 1 : vCount + raw;
        if (idx >= 0 && idx < vCount) indices.push(idx);
      }
      for (let j = 0; j < indices.length; j++) {
        const a = indices[j] * 3;
        const b = indices[(j + 1) % indices.length] * 3;
        edgePositions.push(
          verts[a], verts[a + 1], verts[a + 2],
          verts[b], verts[b + 1], verts[b + 2],
        );
      }
    }
  }

  if (!hasQuadOrNgon || edgePositions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));
  return geom;
}

export type LightTone = 'studio' | 'sunset' | 'arctic' | 'noir' | 'cyberpunk' | 'overcast';

export interface EnvironmentPreset {
  id: string;
  label: string;
  settings: {
    ambientIntensity: number;
    keyLightIntensity: number;
    fillLightIntensity: number;
    rimLightIntensity: number;
    exposure: number;
    toneMapping?: 'neutral' | 'aces';
    lightTone: LightTone;
    backgroundColor: string;
    gridVisible: boolean;
    floorShadowOpacity: number;
    autoRotate: boolean;
  };
}

export const LIGHT_TONES: Record<LightTone, { label: string; key: string; fill: string; rim: string }> = {
  studio: { label: 'Studio Softbox', key: 'var(--light-studio-key)', fill: 'var(--light-studio-fill)', rim: 'var(--light-studio-rim)' },
  sunset: { label: 'Golden Sunset', key: 'var(--light-sunset-key)', fill: 'var(--light-sunset-fill)', rim: 'var(--light-sunset-rim)' },
  arctic: { label: 'Arctic Rim', key: 'var(--light-arctic-key)', fill: 'var(--light-arctic-fill)', rim: 'var(--light-arctic-rim)' },
  noir: { label: 'Rim Noir', key: 'var(--light-noir-key)', fill: 'var(--light-noir-fill)', rim: 'var(--light-noir-rim)' },
  cyberpunk: { label: 'Neon Dual-Tone', key: 'var(--light-cyberpunk-key)', fill: 'var(--light-cyberpunk-fill)', rim: 'var(--light-cyberpunk-rim)' },
  overcast: { label: 'Daylight Overcast', key: 'var(--light-overcast-key)', fill: 'var(--light-overcast-fill)', rim: 'var(--light-overcast-rim)' },
};

const DEFAULT_VIEWPORT_BACKGROUND =
  'var(--viewport-bg-default)';

export const BACKGROUND_OPTIONS = [
  {
    id: 'studio-vignette',
    label: 'Studio Vignette',
    value: DEFAULT_VIEWPORT_BACKGROUND,
    preview: DEFAULT_VIEWPORT_BACKGROUND,
  },
  { id: 'studio-dark', label: 'Studio Dark', value: 'var(--viewport-bg-studio)', preview: 'var(--viewport-bg-studio-preview)' },
  { id: 'dark-gray', label: 'Dark Charcoal', value: 'var(--viewport-bg-charcoal)', preview: 'var(--viewport-bg-charcoal)' },
  { id: 'slate', label: 'Pure Black', value: 'var(--viewport-bg-black)', preview: 'var(--viewport-bg-black)' },
];

export const ENVIRONMENT_PRESETS: EnvironmentPreset[] = [
  {
    id: 'studio',
    label: 'Studio Gold',
    settings: {
      ambientIntensity: 0.65,
      keyLightIntensity: 1.5,
      fillLightIntensity: 0.7,
      rimLightIntensity: 1.2,
      exposure: 1.0,
      toneMapping: 'neutral',
      lightTone: 'studio',
      backgroundColor: DEFAULT_VIEWPORT_BACKGROUND,
      gridVisible: true,
      floorShadowOpacity: 0.2,
      autoRotate: false,
    },
  },
];

interface MeshViewerProps {
  className?: string;
  /** Pause rendering while another workspace view covers the 3D stage. */
  paused?: boolean;
}

let sharedUVCheckerTexture: THREE.CanvasTexture | null = null;
function getUVCheckerTexture(): THREE.CanvasTexture {
  if (!sharedUVCheckerTexture && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const squares = 16;
      const step = 512 / squares;
      for (let i = 0; i < squares; i++) {
        for (let j = 0; j < squares; j++) {
          const isDark = (i + j) % 2 === 1;
          ctx.fillStyle = resolveCssColor(isDark ? 'var(--uv-tile-dark)' : 'var(--checker-light)');
          ctx.fillRect(i * step, j * step, step, step);

          // Grid coordinates indicator: accent corner dot for orientation
          if (i === 0 && j === 0) {
            ctx.fillStyle = resolveCssColor('var(--status-error)'); // Red origin marker (0,0)
            ctx.fillRect(i * step, j * step, step * 0.35, step * 0.35);
          } else if ((i + j) % 4 === 0) {
            ctx.fillStyle = resolveCssColor(isDark ? 'var(--color-blue-500)' : 'var(--color-blue-400)'); // Blue coordinate accent
            ctx.fillRect(i * step + step * 0.35, j * step + step * 0.35, step * 0.3, step * 0.3);
          }

          // Subtle inner tile borders
          ctx.strokeStyle = resolveCssColor(isDark ? 'var(--uv-tile-border-dark)' : 'var(--uv-tile-border-light)');
          ctx.lineWidth = 1;
          ctx.strokeRect(i * step, j * step, step, step);
        }
      }
    }
    sharedUVCheckerTexture = new THREE.CanvasTexture(canvas);
    sharedUVCheckerTexture.wrapS = THREE.RepeatWrapping;
    sharedUVCheckerTexture.wrapT = THREE.RepeatWrapping;
    sharedUVCheckerTexture.repeat.set(4, 4);
    sharedUVCheckerTexture.needsUpdate = true;
  }
  return sharedUVCheckerTexture!;
}

const disposeMaterialTextures = (m: any) => {
  if (!m) return;
  const textureKeys = [
    'map', 'normalMap', 'roughnessMap', 'metalnessMap',
    'aoMap', 'emissiveMap', 'lightMap', 'alphaMap',
    'bumpMap', 'displacementMap'
  ];
  for (const k of textureKeys) {
    if (m[k] && typeof m[k].dispose === 'function') {
      m[k].dispose();
    }
  }
};

const disposeObject3D = (obj: THREE.Object3D) => {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry?.dispose();
      const orig = child.userData?.__originalMaterial;
      if (orig) {
        if (Array.isArray(orig)) {
          orig.forEach((m) => {
            disposeMaterialTextures(m);
            m?.dispose?.();
          });
        } else {
          disposeMaterialTextures(orig);
          orig?.dispose?.();
        }
      }
      const helperMats = [
        child.userData?.__clayMaterial,
        child.userData?.__normalMaterial,
        child.userData?.__goldMaterial,
        child.userData?.__chromeMaterial,
        child.userData?.__wireMaterial,
        child.userData?.__uvCheckerMaterial,
      ];
      helperMats.forEach((m) => {
        disposeMaterialTextures(m);
        m?.dispose?.();
      });
      if (child.material && child.material !== orig && !helperMats.includes(child.material)) {
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => {
            if (m?.userData?.__isSharedHologram) return;
            disposeMaterialTextures(m);
            m?.dispose?.();
          });
        } else if (!child.material.userData?.__isSharedHologram) {
          disposeMaterialTextures(child.material);
          child.material?.dispose?.();
        }
      }
    } else if (child instanceof THREE.LineSegments || child instanceof THREE.Line) {
      child.geometry?.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => m?.dispose?.());
      } else {
        child.material?.dispose?.();
      }
    }
  });
};

const COLLISION_HULL_PALETTE = [
  'var(--three-hull-1)', // sky cyan
  'var(--three-hull-2)', // emerald mint
  'var(--three-hull-3)', // amber gold
  'var(--three-hull-4)', // rose magenta
  'var(--three-hull-5)', // violet
  'var(--three-hull-6)', // bright teal
  'var(--three-hull-7)', // warm orange
  'var(--three-hull-8)', // lime
];

const applyCollisionNormalization = (
  object: THREE.Object3D,
  norm: { center: THREE.Vector3; sizeY: number; scale: number } | null
) => {
  object.position.set(0, 0, 0);
  object.scale.setScalar(1);
  if (norm) {
    object.position.sub(norm.center.clone().multiplyScalar(norm.scale));
    object.position.y += (norm.sizeY * norm.scale) / 2;
    object.scale.setScalar(norm.scale);
    return;
  }
  const box = new THREE.Box3().setFromObject(object);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  const scale = maxDim > 0 ? 2.0 / maxDim : 1.0;
  object.position.sub(center.clone().multiplyScalar(scale));
  object.position.y += (size.y * scale) / 2;
  object.scale.setScalar(scale);
};

interface EnvironmentSettingsSyncProps {
  environmentSettingsRef: React.MutableRefObject<EnvironmentSettings | null>;
  environmentAutoRotateRef: React.MutableRefObject<boolean>;
  sceneRef: React.MutableRefObject<THREE.Scene | null>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  invalidateRenderRef: React.MutableRefObject<() => void>;
}

/** Keeps the Three scene and stage background in sync without re-rendering the whole viewer. */
const EnvironmentSettingsSync = ({
  environmentSettingsRef,
  environmentAutoRotateRef,
  sceneRef,
  containerRef,
  invalidateRenderRef,
}: EnvironmentSettingsSyncProps) => {
  const { environmentSettings } = useWorkspaceGenerationSettings();

  useEffect(() => {
    environmentSettingsRef.current = environmentSettings;
    environmentAutoRotateRef.current = environmentSettings.autoRotate;

    const container = containerRef.current;
    if (container) {
      container.style.background =
        environmentSettings.backgroundColor && environmentSettings.backgroundColor !== 'transparent'
          ? environmentSettings.backgroundColor
          : DEFAULT_VIEWPORT_BACKGROUND;
    }

    const scene = sceneRef.current;
    if (scene) {
      scene.environmentIntensity = environmentSettings.environmentStrength;
      scene.environmentRotation.y = THREE.MathUtils.degToRad(environmentSettings.environmentRotation);
      invalidateRenderRef.current();
    }
  }, [
    environmentSettings,
    environmentSettingsRef,
    environmentAutoRotateRef,
    sceneRef,
    containerRef,
    invalidateRenderRef,
  ]);

  return null;
};

interface ViewportOverlaysProps {
  modelLoadStatus: 'empty' | 'loading' | 'loaded' | 'error';
  hasModel: boolean;
  loadError: string | null;
  reducedMotion: boolean;
  onRetryLoad: () => void;
  modelGroupRef: React.MutableRefObject<THREE.Group | null>;
  invalidateRenderRef: React.MutableRefObject<() => void>;
}

/** Isolates frequent execution/job updates from the heavy WebGL viewer component. */
const ViewportOverlays = React.memo(function ViewportOverlays({
  modelLoadStatus,
  hasModel,
  loadError,
  reducedMotion,
  onRetryLoad,
  modelGroupRef,
  invalidateRenderRef,
}: ViewportOverlaysProps) {
  const { activeTool } = useWorkspaceTool();
  const {
    isExecuting,
    executionStatus,
    executionProgress,
    executionStep,
    activeTask,
    hoveredPartId,
  } = useWorkspaceExecution();

  const emptyStateCopy = (() => {
    switch (activeTool) {
      case 'texture':
        return { title: 'Ready to Texture a Model?', description: 'Load a model or image to prepare its materials.' };
      case 'remesh':
        return { title: 'Ready to Optimize Topology?', description: 'Load a mesh to refine its topology and polygon density.' };
      case 'uv':
        return { title: 'Ready to Unwrap UVs?', description: 'Load a mesh to inspect UVs or create an atlas.' };
      case 'segment':
        return { title: 'Ready to Segment a Model?', description: 'Load a mesh to inspect and separate its parts.' };
      case 'rigging':
        return { title: 'Ready to Rig a Model?', description: 'Load a character mesh to prepare its skeleton.' };
      case 'animation':
        return { title: 'Ready to Animate a Model?', description: 'Load a rigged mesh to preview or generate motion.' };
      default:
        return { title: 'Ready For A New 3D Model?', description: 'Generate a model from an image or prompt, or load an existing mesh.' };
    }
  })();

  useEffect(() => {
    const group = modelGroupRef.current;
    if (!group || !hoveredPartId) {
      group?.traverse((child) => {
        if (child instanceof THREE.Mesh && child.userData.__hoverOriginalMaterial) {
          child.material = child.userData.__hoverOriginalMaterial;
          delete child.userData.__hoverOriginalMaterial;
        }
      });
      invalidateRenderRef.current();
      return;
    }

    // Parse part index from id like "p1" -> 0, "p2" -> 1, etc.
    const match = hoveredPartId.match(/^p(\d+)$/);
    if (!match) return;
    const meshIndex = parseInt(match[1], 10) - 1;

    let meshCount = 0;
    const hoverMaterials: THREE.Material[] = [];
    group.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        if (meshCount === meshIndex) {
          if (!child.userData.__hoverOriginalMaterial) {
            child.userData.__hoverOriginalMaterial = child.material;
          }
          const hoverMat = new THREE.MeshStandardMaterial({
            color: resolveCssColor('hsl(var(--primary))'),
            emissive: resolveCssColor('hsl(var(--primary))'),
            emissiveIntensity: 0.5,
            roughness: 0.2,
            metalness: 0.1,
          });
          hoverMaterials.push(hoverMat);
          child.material = hoverMat;
        }
        meshCount++;
      }
    });
    invalidateRenderRef.current();

    return () => {
      group.traverse((child) => {
        if (child instanceof THREE.Mesh && child.userData.__hoverOriginalMaterial) {
          child.material = child.userData.__hoverOriginalMaterial;
          delete child.userData.__hoverOriginalMaterial;
        }
      });
      hoverMaterials.forEach((m) => m.dispose());
    };
  }, [hoveredPartId, invalidateRenderRef, modelGroupRef]);

  const isTerminalExecution =
    executionStatus === 'cancelled' ||
    executionStatus === 'failed' ||
    executionStatus === 'interrupted' ||
    executionStatus === 'completed' ||
    activeTask?.status === 'cancelled' ||
    activeTask?.status === 'failed' ||
    activeTask?.status === 'interrupted' ||
    activeTask?.status === 'completed';

  const isActivelyGenerating =
    !isTerminalExecution &&
    (executionStatus === 'queued' ||
      executionStatus === 'running' ||
      activeTask?.status === 'queued' ||
      activeTask?.status === 'running');

  type ViewportUIStatus = 'idle' | 'empty' | 'loading' | 'executing' | 'error';
  const viewportStatus: ViewportUIStatus = loadError
    ? 'error'
    : (isExecuting || isActivelyGenerating)
      ? 'executing'
      : modelLoadStatus === 'loading'
        ? 'loading'
        : !hasModel
          ? 'empty'
          : 'idle';

  return (
    <>
      {/* Sleek Empty State Watermark matching Reference */}
      {viewportStatus === 'empty' && (
        <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center z-10">
          <div className="flex flex-col items-center text-center px-4 max-w-sm select-none">
            {/* ForMesh3D Studio Gold Brand Mark */}
            <div className="w-14 h-14 rounded-2xl bg-[hsl(var(--surface-1))] border border-primary/40 flex items-center justify-center shadow-[0_4px_24px_var(--overlay-black-40)] mb-4 ring-1 ring-white/10">
              <HugeiconsIcon icon={SparklesIcon} size={28} className="text-primary" />
            </div>

            <h2 className="text-xl font-bold tracking-tight text-white drop-shadow-[0_2px_10px_var(--overlay-black-60)] mb-1.5">
              {emptyStateCopy.title}
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))] font-medium drop-shadow-[0_1px_4px_var(--overlay-black-50)]">
              {emptyStateCopy.description}
            </p>
          </div>
        </div>
      )}

      {viewportStatus === 'loading' && (
        <div role="status" aria-live="polite" className="absolute inset-0 pointer-events-none flex items-center justify-center z-10">
          <div className="relative flex flex-col items-center gap-3.5 px-6 py-5 rounded-2xl border border-border bg-zinc-950/90 shadow-[0_12px_40px_var(--overlay-black-65)]">
            <div className="relative w-12 h-12 flex items-center justify-center">
              <svg viewBox="0 0 48 48" className={`w-12 h-12 ${reducedMotion ? '' : 'animate-spin'}`} style={{ animationDuration: '2.4s' }} aria-hidden="true">
                <circle cx="24" cy="24" r="20" fill="none" style={{ stroke: 'var(--overlay-white-08)' }} strokeWidth="2.5" />
                <circle cx="24" cy="24" r="20" fill="none" stroke="hsl(var(--primary))" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="34 92" />
              </svg>
              <svg viewBox="0 0 24 24" className="w-5 h-5 absolute text-primary" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M12 2.5 20.5 7.2v9.6L12 21.5 3.5 16.8V7.2L12 2.5Z" />
                <path d="M12 21.5V12m0 0 8.5-4.8M12 12 3.5 7.2" opacity="0.65" />
              </svg>
            </div>
            <div className="flex flex-col items-center gap-1.5">
              <span className="text-xs font-medium tracking-wide text-[hsl(var(--foreground))]">Loading 3D model…</span>
              <div className="w-36 h-1 rounded-full bg-[hsl(var(--surface-2))] overflow-hidden">
                <div className={`h-full w-1/2 rounded-full bg-gradient-to-r from-transparent via-[hsl(var(--primary))] to-transparent ${reducedMotion ? '' : 'animate-pulse'}`} />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Generation / 3D Operation Status — Rich center synthesis stage when no mesh is shown, compact HUD when mesh is visible */}
      {isActivelyGenerating && !hasModel && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-20 pointer-events-none flex flex-col items-center justify-center px-4"
        >
          <div className="relative flex flex-col items-center gap-4 px-7 py-6 rounded-3xl border border-border bg-zinc-950/90 shadow-[0_20px_60px_var(--overlay-black-70)] max-w-xs w-full">
            <div className="relative w-20 h-20 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full bg-[radial-gradient(circle,hsl(var(--primary)/0.25),transparent_70%)]" />
              <svg viewBox="0 0 80 80" className={`w-20 h-20 absolute ${reducedMotion ? '' : 'animate-spin'}`} style={{ animationDuration: '5s' }} aria-hidden="true">
                <circle cx="40" cy="40" r="36" fill="none" style={{ stroke: 'var(--overlay-white-08)' }} strokeWidth="1.5" strokeDasharray="4 6" />
                <circle cx="40" cy="40" r="36" fill="none" stroke="hsl(var(--primary))" strokeWidth="2" strokeLinecap="round" strokeDasharray="42 184" />
              </svg>
              <svg viewBox="0 0 64 64" className={`w-14 h-14 absolute ${reducedMotion ? '' : 'animate-spin'}`} style={{ animationDuration: '3.2s', animationDirection: 'reverse' }} aria-hidden="true">
                <circle cx="32" cy="32" r="28" fill="none" style={{ stroke: 'var(--status-success)' }} strokeWidth="1.5" strokeLinecap="round" strokeDasharray="24 152" />
              </svg>
              <svg viewBox="0 0 32 32" className={`w-8 h-8 relative text-primary drop-shadow-[0_0_10px_hsl(var(--primary)/0.6)] ${reducedMotion ? '' : 'animate-pulse'}`} fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M16 3 27 9.3v13.4L16 29 5 22.7V9.3L16 3Z" />
                <path d="M16 29V16m0 0 11-6.7M16 16 5 9.3" opacity="0.7" />
              </svg>
            </div>
            <div className="w-full flex flex-col items-center gap-2 text-center">
              <span className="text-xs font-semibold tracking-wide text-[hsl(var(--foreground))]">
                {executionStep || (executionStatus === 'queued' ? 'Queued for synthesis…' : 'Synthesizing 3D mesh…')}
              </span>
              <div className="w-full h-1.5 rounded-full bg-[hsl(var(--surface-2))] border border-border overflow-hidden">
                <div
                  className="h-full rounded-full transition-[color,background-color,border-color,opacity,transform,box-shadow,width] duration-300 bg-gradient-to-r from-[hsl(var(--primary))] via-sky-400 to-[hsl(var(--primary))]"
                  style={{ width: `${Math.max(4, Math.min(100, Math.round(executionProgress)))}%` }}
                />
              </div>
              <span className="text-[11px] text-[hsl(var(--muted-foreground))] font-mono tabular-nums">
                {Math.round(executionProgress)}%
              </span>
            </div>
          </div>
        </div>
      )}

      {isActivelyGenerating && hasModel && (
        <div
          role="status"
          aria-live="polite"
          className="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 pointer-events-none flex items-center gap-3 px-4 py-2.5 rounded-2xl border border-border bg-zinc-950/90 shadow-[0_10px_32px_var(--overlay-black-65)]"
        >
          <svg viewBox="0 0 24 24" className={`w-4 h-4 shrink-0 ${reducedMotion ? '' : 'animate-spin'}`} style={{ animationDuration: '1.4s' }} aria-hidden="true">
            <circle cx="12" cy="12" r="9" fill="none" style={{ stroke: 'var(--overlay-white-14)' }} strokeWidth="2.5" />
            <circle cx="12" cy="12" r="9" fill="none" stroke="hsl(var(--primary))" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="18 39" />
          </svg>
          <div className="flex flex-col gap-1 min-w-[180px]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] font-medium tracking-wide text-[hsl(var(--foreground))] truncate max-w-[160px]">
                {modelLoadStatus === 'loading' && activeTask?.status === 'completed'
                  ? 'Loading 3D mesh…'
                  : (executionStep || (executionStatus === 'queued' ? 'Queued…' : 'Processing…'))}
              </span>
              <span className="text-[10px] text-[hsl(var(--muted-foreground))] font-mono tabular-nums">
                {Math.round(executionProgress)}%
              </span>
            </div>
            <div className="w-full h-1 rounded-full bg-[hsl(var(--surface-2))] overflow-hidden">
              <div
                className="h-full rounded-full transition-[color,background-color,border-color,opacity,transform,box-shadow,width] duration-300 bg-gradient-to-r from-[hsl(var(--primary))] to-sky-400"
                style={{ width: `${Math.max(4, Math.min(100, Math.round(executionProgress)))}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {isActivelyGenerating && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 pointer-events-none rounded-xl border border-border bg-[hsl(var(--surface-1))] px-3 py-1.5 shadow-lg">
          <AgentProgress
            key={activeTask?.id ?? 'active-gen'}
            timerOnly
            initialSeconds={activeTask?.startedAt ? Math.max(0, (Date.now() - activeTask.startedAt) / 1000) : 0}
          />
        </div>
      )}

      {/* Error Card — retry button */}
      {viewportStatus === 'error' && (
        <div role="alert" className="absolute top-16 bottom-auto left-1/2 -translate-x-1/2 z-30 px-4 py-3 rounded-xl bg-red-950/90 border border-[hsl(var(--status-danger))]/30 text-[hsl(var(--status-danger))] shadow-xl  text-xs leading-relaxed">
          <div className="flex items-start gap-2">
            <span>{loadError ?? 'Failed to load 3D model'}</span>
          </div>
          <button
            type="button"
            onClick={onRetryLoad}
            aria-label="Retry loading model"
            className="mt-2.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--overlay-btn-bg)] text-[var(--overlay-btn-fg)] text-[10px] font-semibold cursor-pointer transition-colors duration-200 hover:bg-[var(--overlay-btn-bg)]/90 focus-visible:ring-2 focus-visible:ring-[var(--viewport-bg-black)]"
          >
            <HugeiconsIcon icon={RefreshCw} size={14} className="text-[var(--overlay-btn-fg)]" />
            <span>Retry</span>
          </button>
        </div>
      )}
    </>
  );
});

export const MeshViewer = React.memo(function MeshViewer({ className = '', paused = false }: MeshViewerProps) {
  const pausedRef = useRef(paused);
  const pauseAnimRef = useRef<() => void>(() => {});
  const containerRef = useRef<HTMLDivElement>(null);

  const {
    shadingMode,
    showWireframe,
    wireframeMode,
    showGrid,
    isTurntable,
    viewportResetTrigger,
  } = useWorkspaceViewport();
  const { currentAsset, updateAssetProperties } = useWorkspaceAssets();
  const environmentSettingsRef = useRef<EnvironmentSettings | null>(null);

  const loadedModelUrl = useViewerStore((state) => state.loadedModelUrl);
  const selectionRequestId = useViewerStore((state) => state.selectionRequestId);
  const hologramSpeed = useViewerStore((state) => state.hologramSpeed);
  const hologramStrength = useViewerStore((state) => state.hologramStrength);
  const hologramOpacity = useViewerStore((state) => state.hologramOpacity);
  const hologramColor = useViewerStore((state) => state.hologramColor);
  // Subscribed (not snapshot) so lighting/quality changes re-run the sync effect.
  const lightingMode = useViewerStore((state) => state.lightingMode);
  const qualityTier = useViewerStore((state) => state.qualityTier);

  const [loadState, setLoadState] = useState<
    | { status: 'empty'; hasModel: false; error: null }
    | { status: 'loading'; hasModel: boolean; error: null }
    | { status: 'loaded'; hasModel: true; error: null }
    | { status: 'error'; hasModel: false; error: string }
  >({ status: 'empty', hasModel: false, error: null });
  const hasModel = loadState.hasModel;
  const [retryKey, setRetryKey] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const reducedMotionRef = useRef(false);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [webglInitKey, setWebglInitKey] = useState(0);

  const handleRetryLoad = useCallback(() => {
    setLoadState((prev) => ({ status: 'empty', hasModel: false, error: null }));
    setRetryKey((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handler = () => setReducedMotion(mq.matches);
    handler();
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);
  const shadingModeRef = useRef(shadingMode);
  const showWireframeRef = useRef(showWireframe);
  const wireframeModeRef = useRef(wireframeMode);
  useEffect(() => {
    shadingModeRef.current = shadingMode;
    showWireframeRef.current = showWireframe;
    wireframeModeRef.current = wireframeMode;
    reducedMotionRef.current = reducedMotion;
    invalidateRenderRef.current();
  }, [shadingMode, showWireframe, wireframeMode, reducedMotion]);

  // Three.js instances stored in refs to avoid React re-render overhead
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | THREE.OrthographicCamera | null>(null);
  const perspCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const targetPixelRatioRef = useRef(1);
  const controlsRef = useRef<OrbitControls | null>(null);
  const rigTransformRef = useRef<TransformControls | null>(null);
  const rigGroupRef = useRef<THREE.Group | null>(null);
  const bakedPreviewUrl = useViewerStore((state) => state.bakedPreviewUrl);
  const bakedPreviewVisible = useViewerStore((state) => state.bakedPreviewVisible);
  const bakedMapPreviewKey = useViewerStore((state) => state.bakedMapPreviewKey);
  const bakedMapPreviewUrl = useViewerStore((state) => state.bakedMapPreviewUrl);
  const bakedChannelMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const bakedChannelTexRef = useRef<THREE.Texture | null>(null);
  const collisionGroupRef = useRef<THREE.Group | null>(null);
  const visualNormalizationRef = useRef<{ center: THREE.Vector3; sizeY: number; scale: number } | null>(null);
  const [visualModelRevision, setVisualModelRevision] = useState(0);
  const loadedCollisionUrlRef = useRef<string | null>(null);
  const hologramMaterialRef = useRef<THREE.ShaderMaterial | null>(null);
  const isExploded = useViewerStore((state) => state.isExploded);
  const cameraProjection = useViewerStore((state) => state.cameraProjection);
  const collisionOverlayUrl = useViewerStore((state) => state.collisionOverlayUrl);
  const collisionOverlaySourceAssetId = useViewerStore((state) => state.collisionOverlaySourceAssetId);
  const collisionOverlayVisible = useViewerStore((state) => state.collisionOverlayVisible);
  const collisionOverlayWireframe = useViewerStore((state) => state.collisionOverlayWireframe);
  const collisionOverlayOpacity = useViewerStore((state) => state.collisionOverlayOpacity);
  const environmentAutoRotateRef = useRef(false);
  const invalidateRenderRef = useRef<() => void>(() => {});

  useEffect(() => {
    pausedRef.current = paused;
    if (paused) {
      pauseAnimRef.current();
    } else {
      invalidateRenderRef.current();
    }
  }, [paused]);
  const fitCameraToModelRef = useRef<(object: THREE.Object3D) => void>(() => {});
  const isTurntableRef = useRef(isTurntable);
  isTurntableRef.current = isTurntable;
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const gridHelperRef = useRef<THREE.GridHelper | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const boundExternalClipRef = useRef<THREE.AnimationClip | null>(null);
  const lastDeltaTimestampRef = useRef<number>(0);

  // ── Orientation state machine (implicit, ref-based) ──
  // States: IDLE | ORIENTING | RESETTING
  // orientationStartRef/targetOrientationRef hold absolute mesh orientations;
  // each frame applies the world delta from the group's real quaternion.
  const targetOrientationRef = useRef<THREE.Quaternion>(new THREE.Quaternion());
  const orientationStartRef = useRef<THREE.Quaternion>(new THREE.Quaternion());
  const orientationProgressRef = useRef(0); // 0 → 1 interpolation
  const isOrientingRef = useRef(false);
  const ORIENT_SPEED = 8; // per second

  // ── Lighting & quality state machine (implicit, ref-based) ──
  // States: IDLE | ADJUSTING
  const lightingTargetRef = useRef<{
    ambientIntensity: number;
    keyLightIntensity: number;
    keyLightColor: string;
    fillLightIntensity: number;
    fillLightColor: string;
    rimLightIntensity: number;
    rimLightColor: string;
    exposure: number;
  } | null>(null);
  const lightingProgressRef = useRef(0);
  const isLightingAdjustingRef = useRef(false);
  const LIGHTING_SPEED = 4; // per second for smooth intensity transitions

  const disposeMixer = useCallback((resetStore = true) => {
    const mixer = mixerRef.current;
    if (mixer) {
      mixer.stopAllAction();
      mixer.uncacheRoot(mixer.getRoot());
      mixerRef.current = null;
    }
    boundExternalClipRef.current = null;
    if (resetStore) {
      useAnimationStore.getState().clearClipOnAssetSwitch();
      useAnimationStore.getState().setLoadedSkeletonBoneNames(null);
    }
  }, []);
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
  const rimLightRef = useRef<THREE.DirectionalLight | null>(null);
  const envRenderTargetRef = useRef<THREE.WebGLRenderTarget | null>(null);

  // 1. Initialize Scene, Camera, Renderer, Lights, Controls
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    // Scene
    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // Cameras (Perspective + Orthographic share OrbitControls cleanly)
    const perspCamera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
    perspCamera.position.set(0, 1.2, 3.2);
    perspCameraRef.current = perspCamera;

    const aspect = width / height || 1;
    const orthoHalfH = 1.4;
    const orthoCamera = new THREE.OrthographicCamera(
      -orthoHalfH * aspect,
      orthoHalfH * aspect,
      orthoHalfH,
      -orthoHalfH,
      0.1,
      100,
    );
    orthoCamera.position.copy(perspCamera.position);
    orthoCameraRef.current = orthoCamera;

    const initialProj = useViewerStore.getState().cameraProjection;
    const camera: THREE.PerspectiveCamera | THREE.OrthographicCamera =
      initialProj === 'orthographic' ? orthoCamera : perspCamera;
    cameraRef.current = camera;

    // Renderer with preserveDrawingBuffer enabled for high-res snapshot capture.
    // Pre-check WebGL availability with an offscreen canvas BEFORE constructing
    // WebGLRenderer. getContext() returns null silently when WebGL is disabled,
    // blacklisted, or sandboxed — no throw, no Three.js console spam. Only call
    // the constructor when a context is actually available; keep try/catch as a
    // safety net for any other constructor failure.
    const webglProbe = document.createElement('canvas');
    const webglContext =
      webglProbe.getContext('webgl') || webglProbe.getContext('webgl2');
    if (!webglContext) {
      const msg = 'WebGL context is not available in this browser/environment.';
      setWebglError(msg);
      rendererRef.current = null;
      console.warn('[MeshViewer] WebGL not available:', msg);
      return;
    }
    let renderer: THREE.WebGLRenderer;
    // Detect device capability for performance-conscious defaults
    const qualityTier = detectQualityTier(webglContext);
    const qc = QUALITY_CONFIGS[qualityTier];
    webglContext.getExtension('WEBGL_lose_context')?.loseContext();
    webglProbe.width = 0;
    webglProbe.height = 0;
    // Store quality tier in store for UI controls
    useViewerStore.getState().setQualityTier(qualityTier);
    const pixelRatio = getTargetPixelRatio(window.devicePixelRatio, qualityTier);
    targetPixelRatioRef.current = pixelRatio;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: qc.antialias,
        alpha: true,
        preserveDrawingBuffer: false,
        failIfMajorPerformanceCaveat: false,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown WebGL error';
      setWebglError(msg);
      rendererRef.current = null;
      console.warn('[MeshViewer] WebGL context creation failed:', msg);
      return;
    }

    renderer.setSize(width, height);
    renderer.setPixelRatio(pixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = qc.toneMapping as THREE.ToneMapping;
    renderer.toneMappingExposure = environmentSettingsRef.current?.exposure ?? LIGHTING_PRESETS.studio.exposure;
    rendererRef.current = renderer;

    container.appendChild(renderer.domElement);

    // WebGL context loss / restore handling
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      setWebglError('WebGL context was lost');
    };
    const handleContextRestored = () => {
      setWebglError(null);
      invalidateRenderRef.current();
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    // OrbitControls: buttery damped orbit (lower damping factor = longer smooth glide).
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.045;
    controls.rotateSpeed = 1.1;
    controls.panSpeed = 1.2;
    controls.zoomSpeed = 2.5;
    controls.target.set(0, 0, 0);
    controls.maxDistance = 10;
    controls.minDistance = 0.3;
    controlsRef.current = controls;

    // Studio HDR environment (Poly Haven studio_small_03, local asset) with PMREM prefilter.
    scene.environmentIntensity = environmentSettingsRef.current?.environmentStrength ?? 1;
    scene.environmentRotation.set(0, THREE.MathUtils.degToRad(environmentSettingsRef.current?.environmentRotation ?? 0), 0);
    let envCancelled = false;
    new HDRLoader().loadAsync('/hdri/studio_small_03_1k.hdr').then((hdr) => {
      if (envCancelled) {
        hdr.dispose();
        return;
      }
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      const pmrem = new THREE.PMREMGenerator(renderer);
      pmrem.compileEquirectangularShader();
      const target = pmrem.fromEquirectangular(hdr);
      pmrem.dispose();
      hdr.dispose();
      if (envCancelled) {
        target.dispose();
        return;
      }
      envRenderTargetRef.current?.dispose();
      envRenderTargetRef.current = target;
      scene.environment = target.texture;
      scene.environmentIntensity = environmentSettingsRef.current?.environmentStrength ?? 1;
      scene.environmentRotation.y = THREE.MathUtils.degToRad(environmentSettingsRef.current?.environmentRotation ?? 0);
      invalidateRenderRef.current();
    }).catch((err) => {
      if (!envCancelled) console.warn('[MeshViewer] Studio HDR environment failed to load:', err);
    });

    const storeLightingMode = useViewerStore.getState().lightingMode;
    const preset = LIGHTING_PRESETS[storeLightingMode] ?? LIGHTING_PRESETS.studio;

    const ambientLight = new THREE.AmbientLight(resolveCssColor('var(--three-white)'), preset.ambientIntensity);
    ambientLightRef.current = ambientLight;
    scene.add(ambientLight);

    const hemiLight = new THREE.HemisphereLight(resolveCssColor('var(--three-white)'), resolveCssColor('var(--three-hemisphere-ground)'), 0.1);
    hemiLight.position.set(0, 10, 0);
    hemiLight.matrixAutoUpdate = false;
    hemiLight.updateMatrix();
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(resolveCssColor(preset.keyLightColor), preset.keyLightIntensity);
    keyLight.position.set(4.5, 6.5, 3.2);
    keyLight.matrixAutoUpdate = false;
    keyLight.updateMatrix();
    keyLightRef.current = keyLight;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(resolveCssColor(preset.fillLightColor), preset.fillLightIntensity);
    fillLight.position.set(-6, 3, 3);
    fillLight.matrixAutoUpdate = false;
    fillLight.updateMatrix();
    fillLightRef.current = fillLight;
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(resolveCssColor(preset.rimLightColor), preset.rimLightIntensity);
    rimLight.position.set(-4, 4, -6);
    rimLight.matrixAutoUpdate = false;
    rimLight.updateMatrix();
    rimLightRef.current = rimLight;
    scene.add(rimLight);

    // Ground Grid — large neutral studio floor extending to the horizon, soft/low contrast.
    const grid = new THREE.GridHelper(200, 200, resolveCssColor('var(--three-grid-major)'), resolveCssColor('var(--three-grid-minor)'));
    grid.position.y = -0.001;
    grid.matrixAutoUpdate = false;
    grid.updateMatrix();
    const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
    for (const material of gridMaterials) {
      material.transparent = true;
      material.opacity = 0.26;
      material.depthWrite = false;
    }
    gridHelperRef.current = grid;
    scene.add(grid);

    // Model root group
    const modelGroup = new THREE.Group();
    modelGroupRef.current = modelGroup;
    scene.add(modelGroup);

    // Non-destructive collision hull overlay root (always independent of visual mesh)
    const collisionGroup = new THREE.Group();
    collisionGroup.name = '__collisionOverlayGroup';
    collisionGroup.visible = false;
    collisionGroupRef.current = collisionGroup;
    scene.add(collisionGroup);

    // Render on demand. OrbitControls emits "change" while damping settles;
    // imported model animations and the optional turntable keep their own RAF alive.
    let animId: number | null = null;
    let resizeRafId: number | null = null;
    let isDisposed = false;
    let wasKeepAnimating = false;
    let previousFrameTimestamp: number | null = null;
    let averageFrameIntervalMs = 16.67;
    let frameSamples = 0;
    let consecutiveSlowSamples = 0;
    let lastPixelRatioChangeMs = -Infinity;
    const lastSyncedQuat = new THREE.Quaternion(0, 0, 0, 1);
    const syncedQuatTuple: [number, number, number, number] = [0, 0, 0, 1];
    const scratchSlerpQ = new THREE.Quaternion();
    const scratchInvQ = new THREE.Quaternion();
    const scratchDeltaQ = new THREE.Quaternion();
    const scratchZoomOffset = new THREE.Vector3();
    let pendingZoomFactor = 1;
    let hasSyncedInitialQuat = false;
    let lastWidth = width;
    let lastHeight = height;

    const renderFrame = (timestamp: number) => {
      animId = null;
      if (isDisposed || pausedRef.current) return;

      // Only pace DPR across continuous animated frames; idle/event-driven gaps must not count as slow frames.
      if (!wasKeepAnimating || previousFrameTimestamp === null) {
        averageFrameIntervalMs = 16.67;
        frameSamples = 0;
        consecutiveSlowSamples = 0;
      } else {
        const frameInterval = timestamp - previousFrameTimestamp;
        if (frameInterval > 0 && frameInterval <= 50) {
          averageFrameIntervalMs = frameSamples === 0
            ? frameInterval
            : averageFrameIntervalMs + (frameInterval - averageFrameIntervalMs) * 0.15;
          frameSamples += 1;
          consecutiveSlowSamples = averageFrameIntervalMs > 21 ? consecutiveSlowSamples + 1 : 0;

          if (timestamp - lastPixelRatioChangeMs >= 500) {
            const currentPixelRatio = renderer.getPixelRatio();
            const nextPixelRatio = adaptPixelRatioForFrameTime(
              currentPixelRatio,
              targetPixelRatioRef.current,
              averageFrameIntervalMs,
            );
            const isLowering = nextPixelRatio < currentPixelRatio;
            const hasEnoughSamples = isLowering ? consecutiveSlowSamples >= 15 : frameSamples >= 15;
            if (hasEnoughSamples && Math.abs(nextPixelRatio - currentPixelRatio) >= 0.0625) {
              renderer.setPixelRatio(nextPixelRatio);
              lastPixelRatioChangeMs = timestamp;
              frameSamples = 0;
              consecutiveSlowSamples = 0;
            }
          }
        } else if (frameInterval > 50) {
          consecutiveSlowSamples = 0;
        }
      }
      previousFrameTimestamp = timestamp;

      const nowMs = performance.now();
      const delta = lastDeltaTimestampRef.current > 0
        ? Math.min((nowMs - lastDeltaTimestampRef.current) / 1000, 0.1)
        : 1 / 60;
      lastDeltaTimestampRef.current = nowMs;
      const activeCam = cameraRef.current ?? camera;
      let keepAnimating = false;

      // Smooth damped wheel zoom (Tripo-style exponential glide, frame-rate independent)
      if (Math.abs(pendingZoomFactor - 1) > 1e-4) {
        const lerpAlpha = 1 - Math.exp(-Math.max(delta, 1 / 120) * 18);
        const step = Math.pow(pendingZoomFactor, lerpAlpha);
        pendingZoomFactor /= step;
        if (Math.abs(pendingZoomFactor - 1) <= 1e-4) pendingZoomFactor = 1;

        if (activeCam instanceof THREE.OrthographicCamera) {
          activeCam.zoom = THREE.MathUtils.clamp(activeCam.zoom / step, 0.25, 12);
          activeCam.updateProjectionMatrix();
        } else {
          scratchZoomOffset.copy(activeCam.position).sub(controls.target);
          const nextDist = THREE.MathUtils.clamp(
            scratchZoomOffset.length() * step,
            controls.minDistance,
            controls.maxDistance,
          );
          scratchZoomOffset.setLength(nextDist);
          activeCam.position.copy(controls.target).add(scratchZoomOffset);
        }
        keepAnimating = true;
      }

      controls.update();

      const quatChanged = !hasSyncedInitialQuat || (1 - Math.abs(lastSyncedQuat.dot(activeCam.quaternion))) > 1e-5;
      if (quatChanged) {
        lastSyncedQuat.copy(activeCam.quaternion);
        hasSyncedInitialQuat = true;
        syncedQuatTuple[0] = activeCam.quaternion.x;
        syncedQuatTuple[1] = activeCam.quaternion.y;
        syncedQuatTuple[2] = activeCam.quaternion.z;
        syncedQuatTuple[3] = activeCam.quaternion.w;
        dispatchCameraQuaternionSync(syncedQuatTuple);
      }

      const animState = useAnimationStore.getState();
      if (mixerRef.current && animState.isPlaying) {
        mixerRef.current.update(delta);
        keepAnimating = true;
      }

      if (animState.isPlaying && animState.duration > 0) {
        animState.tickPlayback(performance.now());
        keepAnimating = true;
      }

      const hasRenderedModel = Boolean(modelGroupRef.current && modelGroupRef.current.children.length > 0);
      if (hasRenderedModel && modelGroupRef.current && isTurntableRef.current) {
        modelGroupRef.current.rotation.y += 0.008;
        keepAnimating = true;
      }

      if (hasRenderedModel && environmentAutoRotateRef.current && scene.environment) {
        scene.environmentRotation.y = (scene.environmentRotation.y + delta * 0.16) % (Math.PI * 2);
        keepAnimating = true;
      }

      if (rigGroupRef.current?.visible && modelGroupRef.current) {
        rigGroupRef.current.position.copy(modelGroupRef.current.position);
        rigGroupRef.current.quaternion.copy(modelGroupRef.current.quaternion);
        rigGroupRef.current.scale.copy(modelGroupRef.current.scale);
      }
      if (collisionGroupRef.current?.visible && modelGroupRef.current) {
        collisionGroupRef.current.position.copy(modelGroupRef.current.position);
        collisionGroupRef.current.quaternion.copy(modelGroupRef.current.quaternion);
        collisionGroupRef.current.scale.copy(modelGroupRef.current.scale);
      }

      // ── Orientation state machine: smooth quaternion interpolation ──
      // No Euler angles → no gimbal lock. Interpolates current → target quaternion.
      if (isOrientingRef.current && modelGroupRef.current && cameraRef.current) {
        const progress = Math.min(1, orientationProgressRef.current + delta * ORIENT_SPEED);
        orientationProgressRef.current = progress;

        // Slerp between absolute start and target orientations (zero per-frame allocations).
        scratchSlerpQ.copy(orientationStartRef.current).slerp(targetOrientationRef.current, progress);
        scratchInvQ.copy(modelGroupRef.current.quaternion).invert();
        scratchDeltaQ.copy(scratchSlerpQ).multiply(scratchInvQ);

        // Apply delta around the mesh's world center (no sinking/drifting)
        applyQuaternionAroundCenter(modelGroupRef.current, scratchDeltaQ);

        if (progress >= 1) {
          isOrientingRef.current = false;
          orientationProgressRef.current = 0;
        } else {
          keepAnimating = true;
        }
      }

      // ── Lighting state machine: smooth intensity interpolation ──
      if (isLightingAdjustingRef.current && lightingTargetRef.current) {
        const progress = Math.min(1, lightingProgressRef.current + delta * LIGHTING_SPEED);
        lightingProgressRef.current = progress;

        const target = lightingTargetRef.current;

        // Ambient
        if (ambientLightRef.current) {
          ambientLightRef.current.intensity =
            ambientLightRef.current.intensity +
            (target.ambientIntensity - ambientLightRef.current.intensity) * progress;
        }
        // Key light
        if (keyLightRef.current) {
          keyLightRef.current.intensity =
            keyLightRef.current.intensity +
            (target.keyLightIntensity - keyLightRef.current.intensity) * progress;
          keyLightRef.current.color.set(resolveCssColor(target.keyLightColor));
        }
        // Fill light
        if (fillLightRef.current) {
          fillLightRef.current.intensity =
            fillLightRef.current.intensity +
            (target.fillLightIntensity - fillLightRef.current.intensity) * progress;
          fillLightRef.current.color.set(resolveCssColor(target.fillLightColor));
        }
        // Rim light
        if (rimLightRef.current) {
          rimLightRef.current.intensity =
            rimLightRef.current.intensity +
            (target.rimLightIntensity - rimLightRef.current.intensity) * progress;
          rimLightRef.current.color.set(resolveCssColor(target.rimLightColor));
        }
        // Exposure
        if (rendererRef.current) {
          rendererRef.current.toneMappingExposure =
            rendererRef.current.toneMappingExposure +
            (target.exposure - rendererRef.current.toneMappingExposure) * progress;
        }

        if (progress >= 1) {
          isLightingAdjustingRef.current = false;
          lightingProgressRef.current = 0;
          // Snap to exact target values
          if (ambientLightRef.current) ambientLightRef.current.intensity = target.ambientIntensity;
          if (keyLightRef.current) keyLightRef.current.intensity = target.keyLightIntensity;
          if (fillLightRef.current) fillLightRef.current.intensity = target.fillLightIntensity;
          if (rimLightRef.current) rimLightRef.current.intensity = target.rimLightIntensity;
          if (rendererRef.current) rendererRef.current.toneMappingExposure = target.exposure;
        } else {
          keepAnimating = true;
        }
      }

      if (
        shadingModeRef.current === 'hologram' &&
        hologramMaterialRef.current &&
        modelGroup.visible &&
        modelGroup.children.length > 0
      ) {
        if (!reducedMotionRef.current) {
          hologramMaterialRef.current.uniforms.uTime.value += Math.min(delta, 0.05);
          keepAnimating = true;
        }
      }
      renderer.setRenderTarget(null);
      renderer.render(scene, cameraRef.current ?? camera);

      wasKeepAnimating = keepAnimating;
      if (keepAnimating) scheduleRender();
    };
    const scheduleRender = () => {
      if (isDisposed || pausedRef.current || animId !== null || document.hidden) return;
      animId = requestAnimationFrame(renderFrame);
    };
    invalidateRenderRef.current = scheduleRender;
    pauseAnimRef.current = () => {
      if (animId !== null) {
        cancelAnimationFrame(animId);
        animId = null;
      }
    };
    controls.addEventListener('change', scheduleRender);
    const handleViewportInvalidation = () => scheduleRender();
    window.addEventListener(VIEWPORT_EVENTS.INVALIDATE_RENDER, handleViewportInvalidation);
    const handleVisibilityChange = () => {
      if (document.hidden) {
        wasKeepAnimating = false;
        previousFrameTimestamp = null;
        averageFrameIntervalMs = 16.67;
        frameSamples = 0;
        consecutiveSlowSamples = 0;
        if (animId !== null) {
          cancelAnimationFrame(animId);
          animId = null;
        }
      } else {
        lastDeltaTimestampRef.current = performance.now();
        scheduleRender();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const handleWheel = (event: WheelEvent) => {
      if (!controls.enabled || !controls.enableZoom) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const modeScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1;
      const clampedDelta = THREE.MathUtils.clamp(event.deltaY * modeScale, -160, 160);
      if (clampedDelta === 0) return;
      // Exponential dolly scale; 2.6 tuned so one wheel notch zooms noticeably faster.
      const factor = Math.pow(0.95, (-clampedDelta / 100) * 2.6);
      pendingZoomFactor = THREE.MathUtils.clamp(pendingZoomFactor * factor, 0.2, 5);
      scheduleRender();
    };
    const handleShiftKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Shift') {
        controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
      }
    };
    const handleShiftKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift') {
        controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      }
    };
    const handleWindowBlur = () => {
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    };
    renderer.domElement.addEventListener('wheel', handleWheel, { passive: false, capture: true });
    window.addEventListener('keydown', handleShiftKeyDown);
    window.addEventListener('keyup', handleShiftKeyUp);
    window.addEventListener('blur', handleWindowBlur);

    const handleDoubleClick = () => {
      const rigState = useRigStore.getState();
      if (rigState.isRigMode && rigState.mode === 'add') return;
      pendingZoomFactor = 1;
      const grp = modelGroupRef.current;
      if (grp && grp.children.length > 0) {
        fitCameraToModelRef.current(grp);
        return;
      }
      const activeCam = cameraRef.current ?? perspCamera;
      activeCam.position.set(0, 1.2, 3.2);
      activeCam.lookAt(0, 0, 0);
      if (activeCam instanceof THREE.OrthographicCamera) {
        activeCam.zoom = 1;
        activeCam.updateProjectionMatrix();
      }
      controls.target.set(0, 0, 0);
      controls.update();
      scheduleRender();
    };
    renderer.domElement.addEventListener('dblclick', handleDoubleClick);
    scheduleRender();

    // Resize observer (coalesced to one rAF per frame; ignores <1px jitter)
    let pendingResizeWidth = width;
    let pendingResizeHeight = height;
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width: w, height: h } = entry.contentRect;
        if (w > 0 && h > 0) {
          pendingResizeWidth = w;
          pendingResizeHeight = h;
        }
      }
      if (Math.abs(pendingResizeWidth - lastWidth) < 1 && Math.abs(pendingResizeHeight - lastHeight) < 1) {
        return;
      }
      if (resizeRafId !== null || isDisposed) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        if (isDisposed) return;
        const w = pendingResizeWidth;
        const h = pendingResizeHeight;
        if (w <= 0 || h <= 0 || (Math.abs(w - lastWidth) < 1 && Math.abs(h - lastHeight) < 1)) return;
        lastWidth = w;
        lastHeight = h;
        const nextAspect = w / h;
        perspCamera.aspect = nextAspect;
        perspCamera.updateProjectionMatrix();
        const halfH = orthoCamera.top || 1.4;
        orthoCamera.left = -halfH * nextAspect;
        orthoCamera.right = halfH * nextAspect;
        orthoCamera.updateProjectionMatrix();
        renderer.setSize(w, h);
        invalidateRenderRef.current();
      });
    });
    resizeObserver.observe(container);

    // Cleanup on unmount
    return () => {
      isDisposed = true;
      pauseAnimRef.current = () => {};
      if (animId !== null) cancelAnimationFrame(animId);
      if (resizeRafId !== null) cancelAnimationFrame(resizeRafId);
      invalidateRenderRef.current = () => {};
      controls.removeEventListener('change', scheduleRender);
      window.removeEventListener(VIEWPORT_EVENTS.INVALIDATE_RENDER, handleViewportInvalidation);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      renderer.domElement.removeEventListener('wheel', handleWheel, { capture: true });
      window.removeEventListener('keydown', handleShiftKeyDown);
      window.removeEventListener('keyup', handleShiftKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      renderer.domElement.removeEventListener('dblclick', handleDoubleClick);
      resizeObserver.disconnect();
      disposeMixer(true);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      if (renderer.domElement.parentElement) {
        renderer.domElement.parentElement.removeChild(renderer.domElement);
      }
      disposeObject3D(scene);
      if (hologramMaterialRef.current) {
        hologramMaterialRef.current.dispose();
        hologramMaterialRef.current = null;
      }
      envCancelled = true;
      envRenderTargetRef.current?.dispose();
      envRenderTargetRef.current = null;
      renderer.dispose();
      sceneRef.current = null;
      cameraRef.current = null;
      perspCameraRef.current = null;
      orthoCameraRef.current = null;
      rendererRef.current = null;
      controlsRef.current = null;
      modelGroupRef.current = null;
      collisionGroupRef.current = null;
      loadedCollisionUrlRef.current = null;
    };
  }, [webglInitKey]);

  useEffect(() => {
    if (!currentAsset || currentAsset.category !== 'generation' || currentAsset.fileSize) return;

    const jobId = currentAsset.id.startsWith('local_')
      ? currentAsset.id.slice('local_'.length)
      : currentAsset.id;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) return;

    let cancelled = false;
    void getApiClient().getJobResultInfo(jobId).then((result) => {
      const fileSizeMb = Number(result.file_info?.file_size_mb);
      if (!cancelled && Number.isFinite(fileSizeMb) && fileSizeMb > 0) {
        updateAssetProperties(currentAsset.id, { fileSize: `${fileSizeMb.toFixed(1)} MB` });
      }
    }).catch((error) => {
      if (!cancelled) console.warn('[MeshViewer] Could not read generated mesh file size:', error);
    });

    return () => {
      cancelled = true;
    };
  }, [currentAsset?.id, currentAsset?.category, currentAsset?.fileSize, updateAssetProperties]);

  // 2. Camera Preset Event Listener
  useEffect(() => {
    const handleCameraPreset = (e: CustomEvent<string>) => {
      if (!cameraRef.current || !controlsRef.current) return;
      const cam = cameraRef.current;
      const ctrl = controlsRef.current;
      const target = ctrl.target;
      const dist = cam.position.distanceTo(target) || 3.0;

      switch (e.detail) {
        case 'front':
          cam.up.set(0, 1, 0);
          cam.position.set(target.x, target.y, target.z + dist);
          break;
        case 'back':
          cam.up.set(0, 1, 0);
          cam.position.set(target.x, target.y, target.z - dist);
          break;
        case 'top':
          cam.up.set(0, 0, -1);
          cam.position.set(target.x, target.y + dist, target.z + 0.0001);
          break;
        case 'bottom':
          cam.up.set(0, 0, 1);
          cam.position.set(target.x, target.y - dist, target.z - 0.0001);
          break;
        case 'side':
        case 'left':
          cam.up.set(0, 1, 0);
          cam.position.set(target.x - dist, target.y, target.z);
          break;
        case 'right':
          cam.up.set(0, 1, 0);
          cam.position.set(target.x + dist, target.y, target.z);
          break;
        default:
          cam.up.set(0, 1, 0);
          cam.position.set(target.x + dist * 0.7, target.y + dist * 0.5, target.z + dist * 0.7);
          break;
      }
      cam.lookAt(target);
      ctrl.update();
      invalidateRenderRef.current();
    };

    window.addEventListener('setCameraPreset', handleCameraPreset as EventListener);
    return () => window.removeEventListener('setCameraPreset', handleCameraPreset as EventListener);
  }, []);

  // XYZ is an independent mesh-orientation controller; it never changes the viewer camera.

  // 3. Viewport Lighting & Exposure Listeners
  useEffect(() => {
    const handleExposure = (e: CustomEvent<number>) => {
      if (rendererRef.current && typeof e.detail === 'number') {
        rendererRef.current.toneMappingExposure = e.detail;
        invalidateRenderRef.current();
      }
    };

    // Instant 3-point key/fill/rim colour response to a lighting tone change.
    const handleLighting = (e: CustomEvent<{ tone?: LightTone }>) => {
      const tone = e.detail?.tone;
      if (tone && LIGHT_TONES[tone]) {
        const t = LIGHT_TONES[tone];
        if (keyLightRef.current) keyLightRef.current.color.set(resolveCssColor(t.key));
        if (fillLightRef.current) fillLightRef.current.color.set(resolveCssColor(t.fill));
        if (rimLightRef.current) rimLightRef.current.color.set(resolveCssColor(t.rim));
        invalidateRenderRef.current();
      }
    };

    window.addEventListener('setViewportExposure', handleExposure as EventListener);
    window.addEventListener('setViewportLighting', handleLighting as EventListener);

    // ── Orientation state machine listeners ──
    const handleMeshOrientation = (e: CustomEvent<MeshOrientationAxis>) => {
      const group = modelGroupRef.current;
      const camera = cameraRef.current;
      if (!group || !camera) return;

      const worldDirection = new THREE.Vector3(0, 0, -1);
      worldDirection.applyQuaternion(camera.quaternion);
      worldDirection.normalize();

      const targetQuat = computeTargetQuaternion(group, e.detail, worldDirection);
      // computeTargetQuaternion returns a delta; store the absolute target.
      targetOrientationRef.current.copy(targetQuat).multiply(group.quaternion);
      orientationStartRef.current.copy(group.quaternion);
      orientationProgressRef.current = 0;
      isOrientingRef.current = true;
      // Publish active axis for XYZ gizmo visual feedback
      useViewerStore.getState().setMeshOrientationAxis(e.detail);
      invalidateRenderRef.current();
    };

    const handleCameraPreset = (e: CustomEvent<CameraPresetKey>) => {
      if (e.detail === 'perspective') {
        const group = modelGroupRef.current;
        if (!group) return;
        // Reset mesh orientation to identity + fit camera
        targetOrientationRef.current.set(0, 0, 0, 1);
        orientationStartRef.current.copy(group.quaternion);
        orientationProgressRef.current = 0;
        isOrientingRef.current = true;
        useViewerStore.getState().setMeshOrientationAxis(null);
        invalidateRenderRef.current();
      }
    };

    const handleOrbitDelta = (e: CustomEvent<{ deltaX: number; deltaY: number }>) => {
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      if (!camera || !controls) return;
      const offset = camera.position.clone().sub(controls.target);
      const spherical = new THREE.Spherical().setFromVector3(offset);
      spherical.theta -= (e.detail?.deltaX ?? 0) * 0.012;
      spherical.phi = Math.max(0.06, Math.min(Math.PI - 0.06, spherical.phi - (e.detail?.deltaY ?? 0) * 0.012));
      offset.setFromSpherical(spherical);
      camera.position.copy(controls.target).add(offset);
      camera.lookAt(controls.target);
      controls.update();
      invalidateRenderRef.current();
    };

    window.addEventListener(VIEWPORT_EVENTS.SET_MESH_ORIENTATION, handleMeshOrientation as EventListener);
    window.addEventListener(VIEWPORT_EVENTS.SET_CAMERA_PRESET, handleCameraPreset as EventListener);
    window.addEventListener(VIEWPORT_EVENTS.ORBIT_CAMERA_DELTA, handleOrbitDelta as EventListener);

    return () => {
      window.removeEventListener('setViewportExposure', handleExposure as EventListener);
      window.removeEventListener('setViewportLighting', handleLighting as EventListener);
      window.removeEventListener(VIEWPORT_EVENTS.SET_MESH_ORIENTATION, handleMeshOrientation as EventListener);
      window.removeEventListener(VIEWPORT_EVENTS.SET_CAMERA_PRESET, handleCameraPreset as EventListener);
      window.removeEventListener(VIEWPORT_EVENTS.ORBIT_CAMERA_DELTA, handleOrbitDelta as EventListener);
    };
  }, []);

  // 4a. Camera Button — capture mesh only (hides grid/axes helpers)
  const captureSnapshot = useCallback(() => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) {
      toast.error('3D Viewport is not ready for snapshot');
      return;
    }

    requestAnimationFrame(() => {
      try {
        const currentRenderer = rendererRef.current;
        const currentScene = sceneRef.current;
        const currentCamera = cameraRef.current;
        if (!currentRenderer || !currentScene || !currentCamera) return;

        const dom = currentRenderer.domElement;
        const origWidth = dom.width;
        const origHeight = dom.height;
        const origPixelRatio = currentRenderer.getPixelRatio();
        currentRenderer.setSize(1280, 720, false);
        currentRenderer.setPixelRatio(1);

        const helpersToHide: THREE.Object3D[] = [];
        currentScene.traverse((child) => {
          if (
            (child as any).isGridHelper ||
            (child as any).isAxesHelper ||
            (child as any).isHelper
          ) {
            child.visible = false;
            helpersToHide.push(child);
          }
        });

        currentRenderer.render(currentScene, currentCamera);
        helpersToHide.forEach((h) => (h.visible = true));

        currentRenderer.domElement.toBlob(
          (blob) => {
            currentRenderer.setSize(origWidth, origHeight, false);
            currentRenderer.setPixelRatio(origPixelRatio);
            invalidateRenderRef.current();

            if (!blob) {
              toast.error('Failed to create snapshot image');
              return;
            }
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;

            const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
            const parts = pathname.replace('/workspace/', '').split('/');
            const routeName = parts.length > 1 && parts[parts.length - 1]
              ? parts[parts.length - 1]
              : 'mesh';
            a.download = `${routeName}-mesh.png`;

            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
            toast.success(`Snapshot saved as ${routeName}-mesh.png`);
          },
          'image/png',
          1.0
        );
      } catch (err: any) {
        console.error('Failed to capture snapshot:', err);
        toast.error('Failed to capture snapshot');
      }
    });
  }, [rendererRef, sceneRef, cameraRef, toast]);

  // 4b. Listen for camera button click from tool rail — capture mesh only
  useEffect(() => {
    const handleSnapshotEvent = () => {
      captureSnapshot();
    };

    window.addEventListener('takeViewportSnapshot', handleSnapshotEvent as EventListener);
    return () => window.removeEventListener('takeViewportSnapshot', handleSnapshotEvent as EventListener);
  }, [captureSnapshot]);

  // Sync lighting & quality state with Three.js scene lights & exposure
  // Implicit state machine: IDLE | ADJUSTING — smooth intensity transitions
  const hasMountedLightingRef = useRef(false);
  useEffect(() => {
    const qc = QUALITY_CONFIGS[qualityTier];
    const preset = LIGHTING_PRESETS[lightingMode] ?? LIGHTING_PRESETS.studio;

    if (hasMountedLightingRef.current) {
      lightingTargetRef.current = {
        ambientIntensity: preset.ambientIntensity,
        keyLightIntensity: preset.keyLightIntensity,
        keyLightColor: preset.keyLightColor,
        fillLightIntensity: preset.fillLightIntensity,
        fillLightColor: preset.fillLightColor,
        rimLightIntensity: preset.rimLightIntensity,
        rimLightColor: preset.rimLightColor,
        exposure: preset.exposure,
      };
      lightingProgressRef.current = 0;
      isLightingAdjustingRef.current = true;
    } else {
      hasMountedLightingRef.current = true;
    }

    if (rendererRef.current) {
      rendererRef.current.toneMapping = qc.toneMapping as THREE.ToneMapping;
      const targetPixelRatio = getTargetPixelRatio(window.devicePixelRatio, qualityTier);
      targetPixelRatioRef.current = targetPixelRatio;
      rendererRef.current.setPixelRatio(targetPixelRatio);
    }
    invalidateRenderRef.current();
  }, [lightingMode, qualityTier]);

  // Lighting interpolation in render loop

  // 4. Grid, Wireframe & Shading Mode Toggle
  useEffect(() => {
    if (gridHelperRef.current) {
      gridHelperRef.current.visible = showGrid !== false;
      invalidateRenderRef.current();
    }
  }, [showGrid]);

  // Helper to cleanly apply shading mode to a mesh without corrupting original materials
  const applyShadingToMesh = useCallback((mesh: THREE.Mesh, mode: ShadingMode, wireframe: boolean) => {
    if (!mesh.userData.__originalMaterial && mesh.material) {
      mesh.userData.__originalMaterial = mesh.material;
    }
    const orig = mesh.userData.__originalMaterial;
    if (!orig) return;

    const showExternalWireframe = wireframe || mode === 'wireframe';

    // External triangle wireframe overlay (solid mesh underneath hides internal/back faces)
    let overlayChild = mesh.children.find((c) => c.userData?.__isWireframeOverlay) as THREE.Object3D | undefined;
    if (showExternalWireframe) {
      const quadEdges = mesh.userData?.__quadEdgesGeometry as THREE.BufferGeometry | undefined;
      const overlayColor = resolveCssColor(mode === 'wireframe' ? 'var(--three-overlay-wireframe)' : 'var(--three-overlay-solid)');
      const overlayOpacity = mode === 'wireframe' ? 0.85 : 0.45;
      if (!overlayChild) {
        if (quadEdges) {
          const lineMat = new THREE.LineBasicMaterial({
            color: overlayColor,
            depthWrite: false,
            transparent: true,
            opacity: overlayOpacity,
          });
          overlayChild = new THREE.LineSegments(quadEdges, lineMat);
        } else {
          const overlayMat = new THREE.MeshBasicMaterial({
            color: overlayColor,
            wireframe: true,
            depthWrite: false,
            transparent: true,
            opacity: overlayOpacity,
          });
          overlayChild = new THREE.Mesh(mesh.geometry, overlayMat);
        }
        overlayChild.userData.__isWireframeOverlay = true;
        overlayChild.renderOrder = 1;
        overlayChild.raycast = () => {};
        mesh.add(overlayChild);
      } else if (
        (overlayChild instanceof THREE.Mesh && overlayChild.material instanceof THREE.MeshBasicMaterial) ||
        (overlayChild instanceof THREE.LineSegments && overlayChild.material instanceof THREE.LineBasicMaterial)
      ) {
        overlayChild.material.color.set(overlayColor);
        overlayChild.material.opacity = overlayOpacity;
      }
      overlayChild.visible = true;
    } else if (overlayChild) {
      overlayChild.visible = false;
    }

    // Baked channel map diagnostic preview overrides shading while preserving wireframe & original material
    if (bakedChannelMatRef.current) {
      mesh.material = bakedChannelMatRef.current;
      return;
    }

    // Wireframe shading mode: dark solid base occludes internal faces so only external wireframe shows
    if (mode === 'wireframe') {
      if (!mesh.userData.__wireBaseMaterial) {
        mesh.userData.__wireBaseMaterial = new THREE.MeshStandardMaterial({
          color: resolveCssColor('var(--three-wire-base)'),
          roughness: 0.9,
          metalness: 0.05,
        });
      }
      mesh.material = mesh.userData.__wireBaseMaterial;
    } else if (mode === 'normals' || mode === 'matcap-normal') {
      if (!mesh.userData.__normalMaterial) {
        mesh.userData.__normalMaterial = new THREE.MeshNormalMaterial({ wireframe: false });
      }
      mesh.material = mesh.userData.__normalMaterial;
    } else if (mode === 'clay') {
      if (!mesh.userData.__clayMaterial) {
        mesh.userData.__clayMaterial = new THREE.MeshStandardMaterial({
          color: resolveCssColor('var(--three-clay)'),
          roughness: 0.85,
          metalness: 0.05,
        });
      }
      mesh.material = mesh.userData.__clayMaterial;
    } else if (mode === 'matcap-gold') {
      if (!mesh.userData.__goldMaterial) {
        mesh.userData.__goldMaterial = new THREE.MeshStandardMaterial({
          color: resolveCssColor('var(--primary)'),
          roughness: 0.25,
          metalness: 0.85,
        });
      }
      mesh.material = mesh.userData.__goldMaterial;
    } else if (mode === 'matcap-chrome') {
      if (!mesh.userData.__chromeMaterial) {
        mesh.userData.__chromeMaterial = new THREE.MeshStandardMaterial({
          color: resolveCssColor('var(--three-white)'),
          roughness: 0.05,
        });
      }
      mesh.material = mesh.userData.__chromeMaterial;
    } else if (mode === 'uv-checker') {
      if (!mesh.userData.__uvCheckerMaterial) {
        mesh.userData.__uvCheckerMaterial = new THREE.MeshStandardMaterial({
          map: getUVCheckerTexture(),
          roughness: 0.4,
          metalness: 0.05,
        });
      }
      mesh.material = mesh.userData.__uvCheckerMaterial;
    } else if (mode === 'hologram') {
      if (!hologramMaterialRef.current) {
        const hologramState = useViewerStore.getState();
        const holoMat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 },
            uSpeed: { value: hologramState.hologramSpeed },
            uStrength: { value: hologramState.hologramStrength },
            uOpacity: { value: hologramState.hologramOpacity },
            uColor: { value: new THREE.Color(hologramState.hologramColor) },
            uBaseColor: { value: new THREE.Color(resolveCssColor('var(--three-hologram-base)')) },
            uScanlineColor: { value: new THREE.Color(resolveCssColor('var(--three-hologram-scan)')) },
          },
          vertexShader: /* glsl */ `
            varying vec3 vNormal;
            varying vec3 vViewPosition;
            varying vec3 vModelNormal;
            varying vec3 vModelPosition;
            void main() {
              vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
              vViewPosition = -mvPosition.xyz;
              vNormal = normalize(normalMatrix * normal);
              vModelNormal = normalize(normal);
              vModelPosition = position;
              gl_Position = projectionMatrix * mvPosition;
            }
          `,
          fragmentShader: /* glsl */ `
            uniform float uTime;
            uniform float uSpeed;
            uniform float uStrength;
            uniform float uOpacity;
            uniform vec3 uColor;
            uniform vec3 uBaseColor;
            uniform vec3 uScanlineColor;
            varying vec3 vNormal;
            varying vec3 vViewPosition;
            varying vec3 vModelNormal;
            varying vec3 vModelPosition;

            float fresnelTerm(vec3 viewDir, vec3 n, float power) {
              float facing = clamp(dot(viewDir, n), 0.0, 1.0);
              return pow(max(1.0 - facing, 0.001), power);
            }

            float gridAxis(float coordinate, float width) {
              float cell = abs(fract(coordinate - 0.5) - 0.5);
              float derivative = max(fwidth(coordinate), 0.00001);
              float halfWidth = width * 0.5;
              float band = max(halfWidth, derivative);
              float line = 1.0 - smoothstep(band - derivative, band + derivative, cell);
              return line * min(1.0, halfWidth / band);
            }

            float gridPlane(vec2 coordinate, float width) {
              return max(gridAxis(coordinate.x, width), gridAxis(coordinate.y, width));
            }

            float modelGrid(vec3 modelPos, vec3 modelN, float scale, float width) {
              vec3 coordinate = modelPos * scale;
              vec3 weight = modelN * modelN;
              weight /= max(weight.x + weight.y + weight.z, 0.0001);
              return gridPlane(coordinate.yz, width) * weight.x
                + gridPlane(coordinate.xz, width) * weight.y
                + gridPlane(coordinate.xy, width) * weight.z;
            }

            vec3 compressHighlightEnergy(vec3 color) {
              vec3 positiveColor = max(color, vec3(0.0));
              float luminance = dot(positiveColor, vec3(0.2126, 0.7152, 0.0722));
              float knee = 0.72;
              float ceiling = 1.05;
              float shoulderRange = ceiling - knee;
              float compressed = luminance <= knee
                ? luminance
                : knee + shoulderRange * (1.0 - exp(-(luminance - knee) / shoulderRange));
              return positiveColor * (compressed / max(luminance, 0.0001));
            }

            void main() {
              vec3 viewDir = normalize(vViewPosition);
              vec3 viewDeriv = cross(dFdx(vViewPosition), dFdy(vViewPosition));
              float derivLen = dot(viewDeriv, viewDeriv);
              vec3 fallbackNormal = viewDeriv * inversesqrt(max(derivLen, 0.00000001));
              float vNormLen = dot(vNormal, vNormal);
              vec3 normal = vNormLen > 0.00000001 ? vNormal * inversesqrt(vNormLen) : fallbackNormal;
              if (!gl_FrontFacing) {
                normal *= -1.0;
                fallbackNormal *= -1.0;
              }
              if (vNormLen > 0.00000001 && derivLen > 0.00000001 && dot(normal, fallbackNormal) < 0.0) {
                normal = fallbackNormal;
              }

              float yPercent = clamp(vModelPosition.y * 0.5, 0.0, 1.0);
              vec3 lightDir = normalize(vec3(-0.35, 0.72, 0.58));
              float diffuse = max(dot(normal, lightDir), 0.0);
              float backLight = pow(max(dot(-normal, lightDir), 0.0), 2.0);

              float fresnelPower = 1.7;
              float rim = fresnelTerm(viewDir, normal, fresnelPower);
              float sharpRim = fresnelTerm(viewDir, normal, fresnelPower * 2.8 + 0.5);

              // Technical tri-planar edge grid on grazing silhouette
              float grazing = 1.0 - abs(dot(normal, viewDir));
              float edgeMask = pow(smoothstep(0.0, 1.0, grazing), 1.4);
              vec3 modelN = normalize(vModelNormal);
              float grid = modelGrid(vModelPosition, modelN, 17.5, 0.07) * edgeMask * 0.45;

              float scanSpeed = 0.85 * uSpeed;
              float scanWidth = 0.82;
              float sweepPos = fract(uTime * scanSpeed * 0.12);
              float sweepDist = abs(fract(yPercent - sweepPos + 0.5) - 0.5);
              float scanBeam = exp(-sweepDist * (75.0 / scanWidth));
              float scanHalo = exp(-sweepDist * 14.0);
              float scanTailDist = fract(sweepPos - yPercent + 1.0);
              float scanTail = (1.0 - smoothstep(0.0, 0.28, scanTailDist)) * step(0.002, scanTailDist);

              float microScan = 0.5 + 0.5 * sin((yPercent * 44.0 - uTime * scanSpeed * 2.0) * 6.2831853);
              microScan = pow(microScan, 15.0);

              float scanGain = 0.22 * inversesqrt(scanWidth);
              float breathing = 0.72 + 0.28 * sin(uTime * 1.35 + vModelPosition.x * 2.5 + vModelPosition.z * 1.5);
              float pulse = mix(1.0, breathing, 0.22);

              float glowIntensity = 0.35 * uStrength;
              vec3 shadedBase = uBaseColor * (0.055 + diffuse * 0.28 + backLight * 0.08);
              vec3 cyanEnergy = uColor * (
                rim * glowIntensity * 1.25
                + sharpRim * glowIntensity * 0.95
                + microScan * 0.22 * scanGain
                + grid * 1.15
              );
              vec3 scanEnergy = uScanlineColor * (
                scanBeam * 2.05 * scanGain
                + scanHalo * 0.32 * scanGain
                + scanTail * 0.18 * scanGain
              );

              vec3 effectColor = shadedBase + (cyanEnergy + scanEnergy) * pulse;
              effectColor += uColor * (0.025 + scanTail * 0.06 * scanGain);
              effectColor = compressHighlightEnergy(effectColor);

              float baseAlpha = (0.95 * uOpacity) * (0.28 + diffuse * 0.16 + rim * 0.42);
              float detailAlpha = microScan * 0.08 + grid * 0.3;
              float alpha = clamp(baseAlpha + detailAlpha, 0.0, 1.0);
              gl_FragColor = vec4(effectColor, alpha);
            }
          `,
          transparent: true,
          depthTest: true,
          depthWrite: false,
          blending: THREE.NormalBlending,
          side: THREE.DoubleSide,
        });
        holoMat.userData = { __isSharedHologram: true };
        hologramMaterialRef.current = holoMat;
      }
      mesh.material = hologramMaterialRef.current;
    } else {
      // 'textured' or default
      mesh.material = orig;
    }

    // Offset the solid base triangles (WebGL ignores polygonOffset on GL_LINES wireframe).
    const baseMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of baseMaterials) {
      if (!mat) continue;
      if (!mat.userData.__origPolygonOffset) {
        mat.userData.__origPolygonOffset = {
          polygonOffset: mat.polygonOffset,
          polygonOffsetFactor: mat.polygonOffsetFactor,
          polygonOffsetUnits: mat.polygonOffsetUnits,
        };
      }
      const origOffset = mat.userData.__origPolygonOffset as {
        polygonOffset: boolean;
        polygonOffsetFactor: number;
        polygonOffsetUnits: number;
      };
      const nextOffset = showExternalWireframe ? true : origOffset.polygonOffset;
      const nextFactor = showExternalWireframe ? 1 : origOffset.polygonOffsetFactor;
      const nextUnits = showExternalWireframe ? 1 : origOffset.polygonOffsetUnits;
      if (
        mat.polygonOffset !== nextOffset ||
        mat.polygonOffsetFactor !== nextFactor ||
        mat.polygonOffsetUnits !== nextUnits
      ) {
        mat.polygonOffset = nextOffset;
        mat.polygonOffsetFactor = nextFactor;
        mat.polygonOffsetUnits = nextUnits;
        mat.needsUpdate = true;
      }
    }
  }, [getUVCheckerTexture]);

  const effectiveShadingMode: ShadingMode = shadingMode || 'textured';

  useEffect(() => {
    const group = modelGroupRef.current;
    if (!group || group.children.length === 0) return;

    const meshes: THREE.Mesh[] = [];
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && !child.userData?.__isWireframeOverlay) {
        meshes.push(child);
      }
    });
    if (meshes.length === 0) return;

    const groupCenter = new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3());
    const childBox = new THREE.Box3();
    const childCenter = new THREE.Vector3();
    const offset = new THREE.Vector3();

    meshes.forEach((mesh, idx) => {
      if (!mesh.userData.__explodeOrigPos) {
        mesh.userData.__explodeOrigPos = mesh.position.clone();
      }
      const origPos = mesh.userData.__explodeOrigPos as THREE.Vector3;
      if (!isExploded || meshes.length <= 1) {
        mesh.position.copy(origPos);
      } else {
        mesh.position.copy(origPos);
        mesh.updateWorldMatrix(true, false);
        childBox.setFromObject(mesh);
        childBox.getCenter(childCenter);
        offset.subVectors(childCenter, groupCenter);
        if (offset.lengthSq() < 1e-5) {
          const angle = (idx / meshes.length) * Math.PI * 2;
          offset.set(Math.cos(angle), 0.2, Math.sin(angle));
        }
        offset.normalize().multiplyScalar(0.55);
        mesh.position.copy(origPos).add(offset);
      }
      mesh.updateMatrix();
    });
    invalidateRenderRef.current();
  }, [isExploded, hasModel]);

  useEffect(() => {
    const material = hologramMaterialRef.current;
    if (!material) return;
    material.uniforms.uSpeed.value = hologramSpeed;
    material.uniforms.uStrength.value = hologramStrength;
    material.uniforms.uOpacity.value = hologramOpacity;
    (material.uniforms.uColor.value as THREE.Color).set(hologramColor);
    invalidateRenderRef.current();
  }, [hologramSpeed, hologramStrength, hologramOpacity, hologramColor]);

  useEffect(() => {
    modelGroupRef.current?.traverse((child) => {
      if (child instanceof THREE.Mesh && !child.userData?.__isWireframeOverlay) {
        applyShadingToMesh(child, effectiveShadingMode, Boolean(showWireframe));
      }
    });
    invalidateRenderRef.current();
  }, [showWireframe, wireframeMode, effectiveShadingMode, applyShadingToMesh]);

  // Apply or clear single baked texture map (Normal / AO / Curvature / ORM / Base Color) onto loaded 3D mesh
  useEffect(() => {
    let cancelled = false;
    const disposeBakedChannel = () => {
      bakedChannelMatRef.current?.dispose();
      bakedChannelMatRef.current = null;
      bakedChannelTexRef.current?.dispose();
      bakedChannelTexRef.current = null;
    };
    const reapplyAll = () => {
      modelGroupRef.current?.traverse((child) => {
        if (child instanceof THREE.Mesh && !child.userData?.__isWireframeOverlay) {
          applyShadingToMesh(child, effectiveShadingMode, Boolean(showWireframe));
        }
      });
      invalidateRenderRef.current();
    };

    if (!bakedMapPreviewUrl) {
      disposeBakedChannel();
      reapplyAll();
      return () => {
        cancelled = true;
      };
    }

    const loader = new THREE.TextureLoader();
    loader.load(
      bakedMapPreviewUrl,
      (tex) => {
        if (cancelled) {
          tex.dispose();
          return;
        }
        disposeBakedChannel();
        tex.flipY = false;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.colorSpace =
          bakedMapPreviewKey === 'base_color' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.needsUpdate = true;
        bakedChannelTexRef.current = tex;
        bakedChannelMatRef.current = new THREE.MeshBasicMaterial({
          map: tex,
          toneMapped: false,
        });
        reapplyAll();
      },
      undefined,
      () => {
        if (cancelled) return;
        disposeBakedChannel();
        reapplyAll();
      },
    );

    return () => {
      cancelled = true;
      disposeBakedChannel();
    };
  }, [bakedMapPreviewUrl, bakedMapPreviewKey, effectiveShadingMode, showWireframe, applyShadingToMesh]);

  // 3. Reset Camera / Fit to screen helper
  const fitCameraToModel = useCallback((object: THREE.Object3D) => {
    if (!cameraRef.current || !controlsRef.current) return;

    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const fov = (perspCameraRef.current?.fov ?? 45) * (Math.PI / 180);
    let cameraZ = Math.abs(maxDim / 2 / Math.tan(fov / 2)) * 1.5;
    cameraZ = Math.max(cameraZ, 2.0);

    cameraRef.current.position.set(center.x, center.y + maxDim * 0.35, center.z + cameraZ);
    cameraRef.current.lookAt(center);
    if (cameraRef.current instanceof THREE.OrthographicCamera) {
      const el = rendererRef.current?.domElement;
      const aspect = el && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : 1;
      const halfH = Math.max(maxDim * 0.85, 1.0);
      cameraRef.current.left = -halfH * aspect;
      cameraRef.current.right = halfH * aspect;
      cameraRef.current.top = halfH;
      cameraRef.current.bottom = -halfH;
      cameraRef.current.zoom = 1;
      cameraRef.current.updateProjectionMatrix();
    }
    controlsRef.current.target.copy(center);
    controlsRef.current.update();
    invalidateRenderRef.current();
  }, []);
  fitCameraToModelRef.current = fitCameraToModel;

  useEffect(() => {
    const persp = perspCameraRef.current;
    const ortho = orthoCameraRef.current;
    const controls = controlsRef.current;
    const current = cameraRef.current;
    if (!persp || !ortho || !controls || !current) return;

    const targetCam = cameraProjection === 'orthographic' ? ortho : persp;
    if (targetCam === current) return;

    targetCam.position.copy(current.position);
    targetCam.quaternion.copy(current.quaternion);
    if (targetCam instanceof THREE.OrthographicCamera) {
      const dist = Math.max(targetCam.position.distanceTo(controls.target), 0.5);
      const halfH = dist * Math.tan(THREE.MathUtils.degToRad(persp.fov) * 0.5);
      const el = rendererRef.current?.domElement;
      const aspect = el && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : persp.aspect || 1;
      targetCam.left = -halfH * aspect;
      targetCam.right = halfH * aspect;
      targetCam.top = halfH;
      targetCam.bottom = -halfH;
      targetCam.zoom = 1;
      targetCam.updateProjectionMatrix();
    }
    cameraRef.current = targetCam;
    controls.object = targetCam;
    if (rigTransformRef.current) {
      rigTransformRef.current.camera = targetCam;
    }
    controls.update();
    invalidateRenderRef.current();
  }, [cameraProjection]);

  // 3b. Rig Mode overlay: SkeletonHelper, InstancedMesh joint pickers, raycast add-bone, TransformControls
  useEffect(() => {
    const scene = sceneRef.current;
    const renderer = rendererRef.current;
    const controls = controlsRef.current;
    const modelGroup = modelGroupRef.current;
    const activeCam = cameraRef.current;
    if (!scene || !renderer || !controls || !modelGroup || !activeCam) return;

    const rigGroup = new THREE.Group();
    rigGroup.name = '__rigging_skeleton_helper';
    rigGroup.visible = false;
    scene.add(rigGroup);
    rigGroupRef.current = rigGroup;

    const bonesContainer = new THREE.Group();
    bonesContainer.name = '__rigging_bones_root';
    rigGroup.add(bonesContainer);

    const jointGeom = new THREE.SphereGeometry(1, 12, 8);
    const jointMat = new THREE.MeshBasicMaterial({
      depthTest: false,
      transparent: true,
      opacity: 0.92,
    });

    let jointCapacity = 128;
    let jointInstancedMesh = new THREE.InstancedMesh(jointGeom, jointMat, jointCapacity);
    jointInstancedMesh.name = '__rigging_joints_instanced';
    jointInstancedMesh.renderOrder = 999;
    jointInstancedMesh.frustumCulled = false;
    jointInstancedMesh.count = 0;
    rigGroup.add(jointInstancedMesh);

    const transform = new TransformControls(activeCam, renderer.domElement);
    transform.setMode('translate');
    transform.setSize(0.75);
    const gizmoHelper = transform.getHelper();
    gizmoHelper.name = '__rigging_skeleton_helper';
    gizmoHelper.visible = false;
    scene.add(gizmoHelper);
    rigTransformRef.current = transform;

    let boneLines: THREE.LineSegments | null = null;
    let boneMap = new Map<string, THREE.Bone>();
    let instanceBoneIds: string[] = [];
    let lastStructureKey = '';
    let isDraggingGizmo = false;
    let justFinishedGizmoDrag = false;
    let dragStartSnapshot: RigBone[] | null = null;
    let cachedJointRadius = 0.025;
    let boundArmatureGroup: THREE.Group | null = null;
    let boundBoneMap = new Map<string, THREE.Bone>();
    let boundOrderedIds: string[] = [];
    let lastHandledBindReqId = useRigStore.getState().bindRequestId;
    let activeBindAbort: AbortController | null = null;

    const tmpVec = new THREE.Vector3();
    const tmpScale = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpMat = new THREE.Matrix4();
    const tmpColor = new THREE.Color();
    const selectedColor = new THREE.Color(resolveCssColor('hsl(var(--primary))'));
    const defaultJointColor = new THREE.Color(resolveCssColor('var(--three-joint-default)'));
    const modelBox = new THREE.Box3();
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const worldPoint = new THREE.Vector3();
    const planeNormal = new THREE.Vector3();
    const fallbackPlane = new THREE.Plane();

    const refreshJointRadius = () => {
      modelBox.setFromObject(modelGroup);
      const size = modelBox.isEmpty() ? 1.5 : modelBox.getSize(tmpVec).length();
      cachedJointRadius = Math.max(0.015, size * 0.014);
    };

    const ensureJointCapacity = (needed: number) => {
      if (needed <= jointCapacity) return;
      jointCapacity = Math.max(jointCapacity * 2, needed);
      rigGroup.remove(jointInstancedMesh);
      jointInstancedMesh.dispose();
      jointInstancedMesh = new THREE.InstancedMesh(jointGeom, jointMat, jointCapacity);
      jointInstancedMesh.name = '__rigging_joints_instanced';
      jointInstancedMesh.renderOrder = 999;
      jointInstancedMesh.frustumCulled = false;
      rigGroup.add(jointInstancedMesh);
    };

    const updateJointInstances = (bones: readonly RigBone[], selectedId: string | null) => {
      tmpScale.set(cachedJointRadius, cachedJointRadius, cachedJointRadius);
      tmpQuat.identity();

      ensureJointCapacity(bones.length);
      instanceBoneIds = [];
      let count = 0;

      for (let i = 0; i < bones.length; i++) {
        const b = bones[i];
        if (!b.visible) continue;
        const threeBone = boneMap.get(b.id);
        if (!threeBone) continue;
        threeBone.getWorldPosition(tmpVec);
        tmpMat.compose(tmpVec, tmpQuat, tmpScale);
        jointInstancedMesh.setMatrixAt(count, tmpMat);
        tmpColor.copy(b.id === selectedId ? selectedColor : defaultJointColor);
        jointInstancedMesh.setColorAt(count, tmpColor);
        instanceBoneIds.push(b.id);
        count += 1;
      }

      jointInstancedMesh.count = count;
      jointInstancedMesh.instanceMatrix.needsUpdate = true;
      if (jointInstancedMesh.instanceColor) {
        jointInstancedMesh.instanceColor.needsUpdate = true;
      }
    };

    /** Draw one segment per visible bone → visible parent; hidden bones drop their segment. */
    const updateBoneLines = (bones: readonly RigBone[]) => {
      if (!boneLines) return;
      const position = boneLines.geometry.getAttribute('position') as THREE.BufferAttribute;
      const visibleIds = new Set(bones.filter((b) => b.visible).map((b) => b.id));
      let cursor = 0;
      for (const bone of bones) {
        if (!bone.visible || !bone.parentId || !visibleIds.has(bone.parentId)) continue;
        const child = boneMap.get(bone.id);
        const parent = boneMap.get(bone.parentId);
        if (!child || !parent) continue;
        child.getWorldPosition(tmpVec);
        bonesContainer.worldToLocal(tmpVec);
        position.setXYZ(cursor++, tmpVec.x, tmpVec.y, tmpVec.z);
        parent.getWorldPosition(tmpVec);
        bonesContainer.worldToLocal(tmpVec);
        position.setXYZ(cursor++, tmpVec.x, tmpVec.y, tmpVec.z);
      }
      boneLines.geometry.setDrawRange(0, cursor);
      position.needsUpdate = true;
    };

    const syncBoundArmaturePositions = () => {
      if (boundBoneMap.size === 0) return;
      bonesContainer.updateMatrixWorld(true);
      for (const id of boundOrderedIds) {
        const previewBone = boneMap.get(id);
        const boundBone = boundBoneMap.get(id);
        if (!previewBone || !boundBone) continue;
        previewBone.getWorldPosition(tmpVec);
        const parent = boundBone.parent;
        if (parent) {
          parent.updateWorldMatrix(true, false);
          parent.worldToLocal(tmpVec);
        }
        boundBone.position.copy(tmpVec);
        boundBone.name = previewBone.name;
      }
      if (boundArmatureGroup) {
        boundArmatureGroup.updateMatrixWorld(true);
      } else {
        useViewerStore.getState().activeModelObject?.updateMatrixWorld(true);
      }
    };

    const adoptImportedBoundBones = () => {
      if (boundBoneMap.size > 0) return;
      const activeRoot = useViewerStore.getState().activeModelObject;
      if (!activeRoot) return;
      const imported = new Map<string, THREE.Bone>();
      const ordered: string[] = [];
      activeRoot.traverse((node) => {
        if (node instanceof THREE.Bone && typeof node.userData?.__rigId === 'string') {
          imported.set(node.userData.__rigId, node);
          ordered.push(node.userData.__rigId);
        }
      });
      if (imported.size > 0) {
        boundBoneMap = imported;
        boundOrderedIds = ordered;
        boundArmatureGroup = activeRoot.getObjectByName('__rig_armature') as THREE.Group | null;
      }
    };

    /** Detach a pre-existing imported skeleton before a Rig Mode bind replaces it. */
    const removeImportedBones = (bones: readonly THREE.Bone[]) => {
      const imported = new Set<THREE.Object3D>(bones);
      const nearestKeptParent = (bone: THREE.Bone) => {
        let parent = bone.parent;
        while (parent && imported.has(parent)) parent = parent.parent;
        return parent;
      };
      for (const bone of bones) {
        const parent = nearestKeptParent(bone);
        if (!parent) continue;
        for (const child of [...bone.children]) {
          if (!imported.has(child)) parent.attach(child);
        }
      }
      for (const bone of bones) {
        const parent = bone.parent;
        if (parent && !imported.has(parent)) parent.remove(bone);
      }
    };

    const executeBind = async (reqId: number) => {
      activeBindAbort?.abort();
      const abortController = new AbortController();
      activeBindAbort = abortController;

      try {
        const state = useRigStore.getState();
        const orderedBones = buildRigTree(state.bones).map((n) => n.bone);
        let activeRoot = useViewerStore.getState().activeModelObject;
        if (!activeRoot || orderedBones.length === 0) {
          throw new Error('Load a mesh and add at least one bone before binding.');
        }

        rigGroup.position.copy(modelGroup.position);
        rigGroup.quaternion.copy(modelGroup.quaternion);
        rigGroup.scale.copy(modelGroup.scale);
        rigGroup.updateMatrixWorld(true);
        bonesContainer.updateMatrixWorld(true);
        activeRoot.updateMatrixWorld(true);

        const boneWorldPositions: [number, number, number][] = [];
        for (const b of orderedBones) {
          const previewBone = boneMap.get(b.id);
          if (previewBone) {
            previewBone.getWorldPosition(tmpVec);
            boneWorldPositions.push([tmpVec.x, tmpVec.y, tmpVec.z]);
          } else {
            boneWorldPositions.push([b.position[0], b.position[1], b.position[2]]);
          }
        }
        const segments = buildBoneSegments(orderedBones, boneWorldPositions);

        const prevArmature = activeRoot.getObjectByName('__rig_armature');
        const prevImportedBones = prevArmature ? [] : Array.from(boundBoneMap.values());
        if (prevArmature) {
          prevArmature.parent?.remove(prevArmature);
        }

        // Convert bare root Mesh (e.g. STL/PLY) into a Group wrapper before adding armature + SkinnedMesh
        if (activeRoot instanceof THREE.Mesh && !(activeRoot instanceof THREE.SkinnedMesh)) {
          const wrapper = new THREE.Group();
          wrapper.name = activeRoot.name || 'RiggedModel';
          wrapper.position.copy(activeRoot.position);
          wrapper.quaternion.copy(activeRoot.quaternion);
          wrapper.scale.copy(activeRoot.scale);
          activeRoot.position.set(0, 0, 0);
          activeRoot.quaternion.identity();
          activeRoot.scale.set(1, 1, 1);
          const parent = activeRoot.parent;
          if (parent) {
            parent.remove(activeRoot);
            parent.add(wrapper);
          }
          wrapper.add(activeRoot);
          activeRoot = wrapper;
          activeRoot.updateMatrixWorld(true);
          useViewerStore.getState().setActiveModelObject(activeRoot);
        }

        const armatureGroup = new THREE.Group();
        armatureGroup.name = '__rig_armature';
        activeRoot.add(armatureGroup);

        const nextBoundMap = new Map<string, THREE.Bone>();
        const nextBoundBones: THREE.Bone[] = [];
        const nextOrderedIds: string[] = [];

        for (let i = 0; i < orderedBones.length; i++) {
          const b = orderedBones[i];
          const [wx, wy, wz] = boneWorldPositions[i];
          const threeBone = new THREE.Bone();
          threeBone.name = b.name;
          threeBone.userData.__rigId = b.id;
          const parentObj: THREE.Object3D =
            b.parentId && nextBoundMap.has(b.parentId) ? nextBoundMap.get(b.parentId)! : armatureGroup;
          parentObj.add(threeBone);
          parentObj.updateWorldMatrix(true, false);
          tmpVec.set(wx, wy, wz);
          parentObj.worldToLocal(tmpVec);
          threeBone.position.copy(tmpVec);
          nextBoundMap.set(b.id, threeBone);
          nextBoundBones.push(threeBone);
          nextOrderedIds.push(b.id);
        }
        armatureGroup.updateMatrixWorld(true);

        const skeleton = new THREE.Skeleton(nextBoundBones);
        skeleton.calculateInverses();

        const targetMeshes: THREE.Mesh[] = [];
        activeRoot.traverse((node) => {
          if (
            node instanceof THREE.Mesh &&
            !node.userData?.__isWireframeOverlay &&
            !node.userData?.__isSeamLine &&
            node.name !== '__rigging_skeleton_helper'
          ) {
            targetMeshes.push(node);
          }
        });

        if (targetMeshes.length === 0) {
          throw new Error('No bindable mesh geometry found in active model.');
        }

        const totalVertices = targetMeshes.reduce(
          (acc, m) => acc + (m.geometry.getAttribute('position')?.count ?? 0),
          0,
        );
        let processedVertices = 0;

        for (const srcMesh of targetMeshes) {
          if (abortController.signal.aborted || useRigStore.getState().bindRequestId !== reqId) {
            return;
          }
          const posAttr = srcMesh.geometry.getAttribute('position');
          if (!posAttr || posAttr.count === 0) continue;

          srcMesh.updateWorldMatrix(true, false);

          // Transform vertex positions to world space using Three.js native
          // applyMatrix4 (C++ backed) instead of a per-vertex JS loop, so
          // binding large meshes does not block the main thread.
          const vCount = posAttr.count;
          const worldVerts = new Float32Array(vCount * 3);
          const worldAttr = new THREE.BufferAttribute(worldVerts, 3);
          worldAttr.copy(posAttr as THREE.BufferAttribute);
          worldAttr.applyMatrix4(srcMesh.matrixWorld);

          const { skinIndices, skinWeights } = await computeSkinWeightsAsync(worldVerts, segments, {
            signal: abortController.signal,
            onProgress: (p) => {
              if (totalVertices > 0) {
                const overall = (processedVertices + p * vCount) / totalVertices;
                useRigStore.getState().setBindProgress(overall);
              }
            },
          });
          processedVertices += vCount;

          if (abortController.signal.aborted || useRigStore.getState().bindRequestId !== reqId) {
            return;
          }

          let skinned: THREE.SkinnedMesh;
          if (srcMesh instanceof THREE.SkinnedMesh) {
            skinned = srcMesh;
          } else {
            skinned = new THREE.SkinnedMesh(srcMesh.geometry, srcMesh.material);
            skinned.name = srcMesh.name;
            skinned.position.copy(srcMesh.position);
            skinned.quaternion.copy(srcMesh.quaternion);
            skinned.scale.copy(srcMesh.scale);
            skinned.castShadow = srcMesh.castShadow;
            skinned.receiveShadow = srcMesh.receiveShadow;
            skinned.visible = srcMesh.visible;
            skinned.frustumCulled = srcMesh.frustumCulled;
            skinned.renderOrder = srcMesh.renderOrder;
            skinned.userData = { ...srcMesh.userData };
            while (srcMesh.children.length > 0) {
              skinned.add(srcMesh.children[0]);
            }
            const parent = srcMesh.parent;
            if (parent) {
              parent.add(skinned);
              parent.remove(srcMesh);
            }
          }

          skinned.matrixAutoUpdate = true;
          skinned.updateMatrixWorld(true);
          skinned.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
          skinned.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
          skinned.bind(skeleton, skinned.matrixWorld);
        }

        if (abortController.signal.aborted || useRigStore.getState().bindRequestId !== reqId) {
          return;
        }

        if (prevImportedBones.length > 0) removeImportedBones(prevImportedBones);
        boundArmatureGroup = armatureGroup;
        boundBoneMap = nextBoundMap;
        boundOrderedIds = nextOrderedIds;
        useRigStore.getState().completeBind();
        const animState = useAnimationStore.getState();
        animState.setLoadedSkeletonBoneNames(orderedBones.map((b) => b.name));
        if (animState.activeThreeClip) {
          // The old mixer is bound to bones that were just replaced; force a rebind.
          boundExternalClipRef.current = null;
          animState.setCurrentTime(animState.currentTime);
        }
        invalidateRenderRef.current();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (useRigStore.getState().bindRequestId === reqId) {
          useRigStore.getState().failBind(err instanceof Error ? err.message : 'Skin binding failed.');
        }
      } finally {
        if (activeBindAbort === abortController) {
          activeBindAbort = null;
        }
      }
    };

    const syncRigScene = () => {
      const state = useRigStore.getState();
      if (state.bindStatus === 'binding' && state.bindRequestId !== lastHandledBindReqId) {
        lastHandledBindReqId = state.bindRequestId;
        void executeBind(state.bindRequestId);
      } else if (state.bindStatus !== 'binding' && activeBindAbort) {
        activeBindAbort.abort();
        activeBindAbort = null;
      }

      if (state.bones.length === 0) {
        boundArmatureGroup = null;
        boundBoneMap.clear();
        boundOrderedIds = [];
      } else if (state.hasBoundSkin && boundBoneMap.size === 0) {
        adoptImportedBoundBones();
      }

      renderer.domElement.style.cursor = state.isRigMode && state.mode === 'add' ? 'crosshair' : '';

      if (!state.isRigMode) {
        rigGroup.visible = false;
        transform.detach();
        gizmoHelper.visible = false;
        invalidateRenderRef.current();
        return;
      }

      const structureKey = state.bones.map((b) => `${b.id}:${b.parentId ?? ''}`).join('|');
      if (structureKey !== lastStructureKey || !rigGroup.visible) {
        refreshJointRadius();
      }
      rigGroup.position.copy(modelGroup.position);
      rigGroup.quaternion.copy(modelGroup.quaternion);
      rigGroup.scale.copy(modelGroup.scale);
      rigGroup.visible = true;

      if (structureKey !== lastStructureKey) {
        lastStructureKey = structureKey;
        transform.detach();
        if (boneLines) {
          boneLines.geometry.dispose();
          (boneLines.material as THREE.Material).dispose();
          boneLines = null;
        }
        bonesContainer.clear();
        boneMap = new Map<string, THREE.Bone>();

        for (const b of state.bones) {
          const tb = new THREE.Bone();
          tb.name = b.name;
          tb.position.set(b.position[0], b.position[1], b.position[2]);
          boneMap.set(b.id, tb);
        }
        for (const b of state.bones) {
          const tb = boneMap.get(b.id);
          if (!tb) continue;
          const parent = b.parentId ? boneMap.get(b.parentId) : undefined;
          if (parent && parent !== tb) parent.add(tb);
          else bonesContainer.add(tb);
        }
        bonesContainer.updateMatrixWorld(true);

        if (state.bones.length > 1) {
          const lineGeometry = new THREE.BufferGeometry();
          lineGeometry.setAttribute(
            'position',
            new THREE.BufferAttribute(new Float32Array(state.bones.length * 6), 3),
          );
          lineGeometry.setDrawRange(0, 0);
          const lineMaterial = new THREE.LineBasicMaterial({
            color: resolveCssColor('var(--three-material-9ca3af)'),
            depthTest: false,
            transparent: true,
            opacity: 0.85,
          });
          boneLines = new THREE.LineSegments(lineGeometry, lineMaterial);
          boneLines.name = '__rigging_skeleton_helper';
          boneLines.renderOrder = 998;
          boneLines.frustumCulled = false;
          bonesContainer.add(boneLines);
        }
      } else if (!isDraggingGizmo) {
        for (const b of state.bones) {
          const tb = boneMap.get(b.id);
          if (tb) {
            tb.name = b.name;
            tb.position.set(b.position[0], b.position[1], b.position[2]);
          }
        }
        bonesContainer.updateMatrixWorld(true);
      }

      updateJointInstances(state.bones, state.selectedId);
      updateBoneLines(state.bones);
      if (state.hasBoundSkin && !isDraggingGizmo) {
        syncBoundArmaturePositions();
      }

      const selectedBone = state.selectedId ? boneMap.get(state.selectedId) : undefined;
      if (selectedBone && state.mode !== 'add') {
        if (transform.object !== selectedBone) {
          transform.attach(selectedBone);
        }
        gizmoHelper.visible = true;
      } else {
        transform.detach();
        gizmoHelper.visible = false;
      }

      invalidateRenderRef.current();
    };

    const onDraggingChanged = (event: { value: unknown }) => {
      const dragging = Boolean(event.value);
      isDraggingGizmo = dragging;
      controls.enabled = !dragging;
      if (dragging) {
        justFinishedGizmoDrag = false;
        dragStartSnapshot = useRigStore.getState().bones.map((b) => ({
          ...b,
          position: [b.position[0], b.position[1], b.position[2]],
        }));
      } else {
        justFinishedGizmoDrag = true;
        queueMicrotask(() => {
          justFinishedGizmoDrag = false;
        });
        if (dragStartSnapshot) {
          const currentBones = useRigStore.getState().bones;
          const changed = currentBones.some((b, idx) => {
            const prev = dragStartSnapshot?.[idx];
            return (
              !prev ||
              prev.position[0] !== b.position[0] ||
              prev.position[1] !== b.position[1] ||
              prev.position[2] !== b.position[2]
            );
          });
          if (changed) {
            useRigStore.getState().pushUndoSnapshot(dragStartSnapshot);
          }
          dragStartSnapshot = null;
        }
        syncRigScene();
      }
    };

    const onObjectChange = () => {
      const attached = transform.object;
      const state = useRigStore.getState();
      if (!attached || !state.selectedId) return;
      state.moveBone(
        state.selectedId,
        [attached.position.x, attached.position.y, attached.position.z],
        false,
      );
      bonesContainer.updateMatrixWorld(true);
      updateJointInstances(useRigStore.getState().bones, state.selectedId);
      updateBoneLines(useRigStore.getState().bones);
      if (state.hasBoundSkin) {
        syncBoundArmaturePositions();
      }
      invalidateRenderRef.current();
    };

    transform.addEventListener('dragging-changed', onDraggingChanged);
    transform.addEventListener('objectChange', onObjectChange);

    let downX = 0;
    let downY = 0;
    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 0) {
        downX = e.clientX;
        downY = e.clientY;
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== 0 || isDraggingGizmo || justFinishedGizmoDrag) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;

      const state = useRigStore.getState();
      const cam = cameraRef.current;
      if (!state.isRigMode || !cam) return;

      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      ndc.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, cam);

      if (state.mode === 'add') {
        const meshTargets: THREE.Object3D[] = [];
        modelGroup.traverse((obj) => {
          if (obj instanceof THREE.Mesh && obj.name !== '__rigging_skeleton_helper') {
            meshTargets.push(obj);
          }
        });
        const hits = raycaster.intersectObjects(meshTargets, false);
        if (hits.length > 0) {
          worldPoint.copy(hits[0].point);
        } else {
          modelBox.setFromObject(modelGroup);
          if (modelBox.isEmpty()) {
            worldPoint.set(0, 0, 0);
          } else {
            modelBox.getCenter(tmpVec);
            cam.getWorldDirection(planeNormal);
            fallbackPlane.setFromNormalAndCoplanarPoint(planeNormal, tmpVec);
            if (!raycaster.ray.intersectPlane(fallbackPlane, worldPoint)) {
              worldPoint.copy(tmpVec);
            }
          }
        }

        const parentBone = state.selectedId ? boneMap.get(state.selectedId) : undefined;
        if (parentBone) {
          parentBone.updateWorldMatrix(true, false);
          parentBone.worldToLocal(worldPoint);
        } else {
          rigGroup.updateWorldMatrix(true, false);
          rigGroup.worldToLocal(worldPoint);
        }
        state.addBone([worldPoint.x, worldPoint.y, worldPoint.z]);
      } else {
        const jointHits = jointInstancedMesh.count > 0
          ? raycaster.intersectObject(jointInstancedMesh, false)
          : [];
        const hitId = jointHits[0]?.instanceId !== undefined
          ? instanceBoneIds[jointHits[0].instanceId]
          : undefined;
        if (hitId) state.selectBone(hitId);
        else if (state.selectedId) state.selectBone(null);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const unsubscribe = useRigStore.subscribe(syncRigScene);
    syncRigScene();

    return () => {
      unsubscribe();
      activeBindAbort?.abort();
      activeBindAbort = null;
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.style.cursor = '';
      transform.removeEventListener('dragging-changed', onDraggingChanged);
      transform.removeEventListener('objectChange', onObjectChange);
      transform.detach();
      transform.dispose();
      scene.remove(gizmoHelper);
      if (boneLines) {
        boneLines.geometry.dispose();
        (boneLines.material as THREE.Material).dispose();
        boneLines = null;
      }
      scene.remove(rigGroup);
      rigGroupRef.current = null;
      jointInstancedMesh.dispose();
      jointGeom.dispose();
      jointMat.dispose();
      rigTransformRef.current = null;
    };
  }, [webglInitKey]);


  useEffect(() => {
    if (modelGroupRef.current && modelGroupRef.current.children.length > 0) {
      fitCameraToModel(modelGroupRef.current);
    }
  }, [viewportResetTrigger, fitCameraToModel]);

  // 4. Load 3D Model when URL changes
  const assetFormat = currentAsset?.format?.toLowerCase();
  const assetFileId = currentAsset?.source?.fileId || currentAsset?.fileId;
  const assetFileUrl = assetFileId
    ? assetFileId.startsWith('job-')
      ? `/api/v1/system/jobs/${encodeURIComponent(assetFileId.slice(4))}/download?artifact_format=${assetFormat || 'glb'}`
      : `/api/v1/file-upload/download/${encodeURIComponent(assetFileId)}`
    : null;
  const artifactUrl =
    currentAsset?.artifacts?.gameReadyFormats?.[assetFormat || ''] ||
    currentAsset?.artifacts?.gameReady ||
    currentAsset?.artifacts?.source ||
    currentAsset?.artifacts?.lods?.[0] ||
    currentAsset?.artifacts?.rigged ||
    (assetFormat === 'fbx' ? currentAsset?.artifacts?.riggedFbx : null) ||
    currentAsset?.artifacts?.collision;
  const isMeshAsset = currentAsset && currentAsset.category !== 'texture' &&
    currentAsset.format !== 'IMAGE' && currentAsset.format !== 'FILE';
  const baseModelUrl =
    currentAsset?.source?.viewUrl ||
    currentAsset?.source?.localUrl ||
    (isMeshAsset ? artifactUrl || assetFileUrl : null) ||
    (currentAsset ? null : loadedModelUrl) ||
    null;
  const modelUrl = bakedPreviewVisible && bakedPreviewUrl ? bakedPreviewUrl : baseModelUrl;

  useEffect(() => {
    invalidateRenderRef.current();
  }, [isTurntable]);

  useEffect(() => {
    const selectionState = useViewerStore.getState();
    const requestId = selectionState.selectionRequestId;
    const tracksSelection = selectionState.assetSelectionState === 'loading';
    if (!modelUrl || !modelGroupRef.current) {
      if (!modelUrl && tracksSelection) selectionState.failAssetLoad(requestId, 'Selected asset has no renderable model URL.');
      if (rendererRef.current) rendererRef.current.localClippingEnabled = false;
      setLoadState({ status: 'empty', hasModel: false, error: null });
      const group = modelGroupRef.current;
      if (group) {
        while (group.children.length > 0) {
          const child = group.children[0];
          group.remove(child);
          disposeObject3D(child);
        }
      }
      visualNormalizationRef.current = null;
      useViewerStore.getState().setActiveModelObject(null);
      useViewerStore.getState().setModelStats(null);
      useRigStore.getState().clearRig();
      disposeMixer(true);
      invalidateRenderRef.current();
      return;
    }

    const abortController = new AbortController();
    let isCancelled = false;
    setLoadState((prev) => ({ status: 'loading', hasModel: prev.hasModel, error: null }));

    // Clear previous model from scene
    const group = modelGroupRef.current;
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      disposeObject3D(child);
    }
    visualNormalizationRef.current = null;
    useViewerStore.getState().setActiveModelObject(null);
    useViewerStore.getState().setModelStats(null);
    useRigStore.getState().clearRig();
    disposeMixer(true);
    invalidateRenderRef.current();

    const previewOwnerId = getDracoPreviewOwnerId(currentAsset);
    const previewRevision = getDracoPreviewRevision(currentAsset);

    const detectedExt = modelUrl.split('?')[0].split('#')[0].split('.').pop()?.toLowerCase();
    const queryFormat = modelUrl.match(/[?&]artifact_format=([a-z0-9]+)/i)?.[1]?.toLowerCase();
    const knownFormats = ['glb', 'gltf', 'obj', 'fbx', 'stl', 'ply'];
    const format = (assetFormat && knownFormats.includes(assetFormat))
      ? assetFormat
      : (queryFormat && knownFormats.includes(queryFormat))
        ? queryFormat
        : (detectedExt && knownFormats.includes(detectedExt))
          ? detectedExt
          : 'glb';
    const handleObjectLoaded = (
      object: THREE.Object3D,
      animations?: THREE.AnimationClip[],
      previewSource?: { fromPreview?: boolean; rawGlbBuffer?: ArrayBuffer | null },
    ) => {
      if (isCancelled || !modelGroupRef.current) {
        disposeObject3D(object);
        return;
      }

      const maxAnisotropy = Math.min(
        8,
        rendererRef.current?.capabilities.getMaxAnisotropy() ?? 1,
      );
      applyTextureAnisotropy(object, maxAnisotropy);
      normalizeLoadedMeshMaterials(object);

      if (
        ENABLE_BROWSER_DRACO_PREVIEW &&
        !previewSource?.fromPreview &&
        previewOwnerId &&
        previewRevision &&
        previewSource?.rawGlbBuffer
      ) {
        void ensureDracoPreview({
          assetId: previewOwnerId,
          revision: previewRevision,
          glbBuffer: previewSource.rawGlbBuffer,
          signal: abortController.signal,
        });
      }

      // Capture native geometry bounds once, before viewport normalization.
      const box = new THREE.Box3().setFromObject(object);
      const stats = collectMeshStats(object, box);
      useViewerStore.getState().setModelStats(stats);
      if (tracksSelection) useViewerStore.getState().completeAssetLoad(requestId, modelUrl, currentAsset?.name ?? null, stats);

      // Center and normalize model dimensions to fit comfortably inside unit space
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z);
      const scale = maxDim > 0 ? 2.0 / maxDim : 1.0;
      visualNormalizationRef.current = { center: center.clone(), sizeY: size.y, scale };

      object.position.sub(center.clone().multiplyScalar(scale));
      // Sit on ground
      object.position.y += (size.y * scale) / 2;
      object.scale.setScalar(scale);

      const hasAnimations = Boolean(animations && animations.length > 0);
      const boneNames: string[] = [];
      object.traverse((child) => {
        if ((child as THREE.Bone).isBone && child.name) {
          boneNames.push(child.name);
        }
        if (child instanceof THREE.Mesh) {
          child.frustumCulled = true;
          if (!hasAnimations) {
            child.matrixAutoUpdate = false;
            child.updateMatrix();
          }
          applyShadingToMesh(child, shadingModeRef.current, Boolean(showWireframeRef.current));
        }
      });

      // Hook up animations if available
      if (animations && animations.length > 0) {
        try {
          const mixer = new THREE.AnimationMixer(object);
          mixerRef.current = mixer;
          boundExternalClipRef.current = animations[0];
          const action = mixer.clipAction(animations[0]);
          action.play();
          useAnimationStore.getState().bindEmbeddedClip(animations[0]);
          mixer.setTime(0);
        } catch {
          // Skip if animation mixer cannot bind
        }
      }

      group.add(object);
      group.updateMatrixWorld(true);
      useAnimationStore.getState().setLoadedSkeletonBoneNames(boneNames.length > 0 ? boneNames : null);
      useViewerStore.getState().setActiveModelObject(object);

      const loadedBones: THREE.Bone[] = [];
      let hasSkinnedMesh = false;
      object.traverse((child) => {
        if (child instanceof THREE.Bone) loadedBones.push(child);
        if (child instanceof THREE.SkinnedMesh && child.skeleton) hasSkinnedMesh = true;
      });
      if (loadedBones.length > 0) {
        const boneIdMap = new Map<THREE.Bone, string>();
        const modelSpacePosMap = new Map<THREE.Bone, [number, number, number]>();
        const worldVec = new THREE.Vector3();
        for (const b of loadedBones) {
          const id = createBoneId();
          b.userData.__rigId = id;
          boneIdMap.set(b, id);
          b.getWorldPosition(worldVec);
          group.worldToLocal(worldVec);
          modelSpacePosMap.set(b, [worldVec.x, worldVec.y, worldVec.z]);
        }
        const extractedRigBones: RigBone[] = loadedBones.map((b, idx) => {
          const id = boneIdMap.get(b)!;
          const parentBone = b.parent instanceof THREE.Bone ? b.parent : null;
          const parentId = parentBone ? boneIdMap.get(parentBone) ?? null : null;
          const pos = modelSpacePosMap.get(b)!;
          const parentPos = parentBone ? modelSpacePosMap.get(parentBone) : undefined;
          const relPos: [number, number, number] = parentPos
            ? [pos[0] - parentPos[0], pos[1] - parentPos[1], pos[2] - parentPos[2]]
            : pos;
          return {
            id,
            name: b.name || `Bone_${idx + 1}`,
            parentId,
            position: relPos,
            role: null,
            visible: true,
          };
        });
        useRigStore.getState().loadExistingBones(extractedRigBones, hasSkinnedMesh);
      }

      fitCameraToModel(object);
      setVisualModelRevision((rev) => rev + 1);
      invalidateRenderRef.current();
      setLoadState({ status: 'loaded', hasModel: true, error: null });
    };

    const handleLoadFailure = (msg: string) => {
      if (!isCancelled) {
        setLoadState({ status: 'error', hasModel: false, error: msg });
        if (tracksSelection) useViewerStore.getState().failAssetLoad(requestId, msg);
      }
    };

    const loadCanonicalModel = () => {
      if (isCancelled || abortController.signal.aborted) return;
      getApiClient().logActivity('viewer_load_start', `${format.toUpperCase()} ${currentAsset?.name || modelUrl}`);
      if (format === 'glb' || format === 'gltf') {
        void loadGLBWithProgress(modelUrl, undefined, abortController.signal).then((buffer) => {
          if (isCancelled || abortController.signal.aborted) return;
          if (format === 'glb' && (buffer.byteLength < 12 || new DataView(buffer).getUint32(0, true) !== 0x46546C67)) {
            const head = new TextDecoder('utf-8', { fatal: false }).decode(buffer.slice(0, 64)).trimStart();
            if (head.startsWith('Kaydara FBX Binary')) {
              const fbx = sharedFBXLoader.parse(buffer, '');
              getApiClient().logActivity('viewer_load_ok', `FBX ${currentAsset?.name || modelUrl} (${buffer.byteLength} bytes)`);
              handleObjectLoaded(fbx, fbx.animations);
              return;
            }
            if (/^(?:#|v |vn |vt |o |g |mtllib |usemtl )/m.test(head)) {
              const objText = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
              const obj = sharedOBJLoader.parse(objText);
              const quadEdgesGeo = extractObjQuadEdgesGeometry(objText);
              if (quadEdgesGeo) {
                obj.traverse((child) => {
                  if ((child as THREE.Mesh).isMesh) child.userData.__quadEdgesGeometry = quadEdgesGeo;
                });
              }
              getApiClient().logActivity('viewer_load_ok', `OBJ ${currentAsset?.name || modelUrl} (${objText.length} chars)`);
              handleObjectLoaded(obj);
              return;
            }
            throw new Error('Invalid GLB data (expected glTF binary header)');
          }
          const basePath = modelUrl.startsWith('blob:') || modelUrl.startsWith('data:')
            ? ''
            : new URL('.', new URL(modelUrl, window.location.href)).href;
          sharedGLTFLoader.parse(
            buffer,
            basePath,
            (gltf) => {
              if (isCancelled || abortController.signal.aborted) return;
              getApiClient().logActivity('viewer_load_ok', `${format.toUpperCase()} ${currentAsset?.name || modelUrl} (${buffer.byteLength} bytes)`);
              handleObjectLoaded(gltf.scene, gltf.animations, {
                rawGlbBuffer: format === 'glb' ? buffer : null,
              });
            },
            (err) => {
              if (isCancelled || abortController.signal.aborted) return;
              const msg = err instanceof Error ? err.message : 'Invalid model file';
              getApiClient().logActivity('viewer_load_error', `${format.toUpperCase()} ${currentAsset?.name || modelUrl}: ${msg}`);
              handleLoadFailure(`Failed to load 3D model: ${msg}`);
            }
          );
        }).catch((err: unknown) => {
          if (isCancelled || abortController.signal.aborted) return;
          const msg = err instanceof Error ? err.message : 'Network error';
          getApiClient().logActivity('viewer_load_error', `${format.toUpperCase()} ${currentAsset?.name || modelUrl}: ${msg}`);
          handleLoadFailure(`Failed to load 3D model: ${msg}`);
        });
      } else if (format === 'obj') {
        void fetch(modelUrl, { signal: abortController.signal })
          .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.text();
          })
          .then((objText) => {
            if (isCancelled || abortController.signal.aborted) return;
            const obj = sharedOBJLoader.parse(objText);
            const quadEdgesGeo = extractObjQuadEdgesGeometry(objText);
            if (quadEdgesGeo) {
              obj.traverse((child) => {
                if ((child as THREE.Mesh).isMesh) {
                  child.userData.__quadEdgesGeometry = quadEdgesGeo;
                }
              });
            }
            getApiClient().logActivity('viewer_load_ok', `OBJ ${currentAsset?.name || modelUrl} (${objText.length} chars)`);
            handleObjectLoaded(obj);
          })
          .catch((err: unknown) => {
            if (isCancelled || abortController.signal.aborted) return;
            const msg = (err as any)?.message || 'Error';
            getApiClient().logActivity('viewer_load_error', `OBJ ${currentAsset?.name || modelUrl}: ${msg}`);
            handleLoadFailure(`Failed to load OBJ: ${msg}`);
          });
      } else if (format === 'fbx') {
        sharedFBXLoader.load(
          modelUrl,
          (fbx) => {
            if (isCancelled || abortController.signal.aborted) return;
            handleObjectLoaded(fbx, fbx.animations);
          },
          undefined,
          (err: unknown) => {
            if (isCancelled || abortController.signal.aborted) return;
            handleLoadFailure(`Failed to load FBX: ${(err as any)?.message || 'Error'}`);
          }
        );
      } else if (format === 'stl') {
        sharedSTLLoader.load(
          modelUrl,
          (geom) => {
            if (isCancelled || abortController.signal.aborted) return;
            if (!geom.getAttribute('normal')) geom.computeVertexNormals();
            const mesh = new THREE.Mesh(geom, createRawMeshMaterial(false));
            handleObjectLoaded(mesh);
          },
          undefined,
          (err: unknown) => {
            if (isCancelled || abortController.signal.aborted) return;
            handleLoadFailure(`Failed to load STL: ${(err as any)?.message || 'Error'}`);
          }
        );
      } else if (format === 'ply') {
        sharedPLYLoader.load(
          modelUrl,
          (geom) => {
            if (isCancelled || abortController.signal.aborted) return;
            if (!geom.getAttribute('normal')) geom.computeVertexNormals();
            const mesh = new THREE.Mesh(geom, createRawMeshMaterial(Boolean(geom.getAttribute('color'))));
            handleObjectLoaded(mesh);
          },
          undefined,
          (err: unknown) => {
            if (isCancelled || abortController.signal.aborted) return;
            handleLoadFailure(`Failed to load PLY: ${(err as any)?.message || 'Error'}`);
          }
        );
      }
    };

    if (ENABLE_BROWSER_DRACO_PREVIEW && previewOwnerId && previewRevision) {
      void getCachedDracoPreview(previewOwnerId, previewRevision, abortController.signal)
        .then((previewBuffer) => {
          if (isCancelled || abortController.signal.aborted) return;
          if (!previewBuffer) {
            loadCanonicalModel();
            return;
          }
          sharedGLTFLoader.parse(
            previewBuffer,
            '',
            (gltf) => {
              if (isCancelled || abortController.signal.aborted) return;
              handleObjectLoaded(gltf.scene, gltf.animations, { fromPreview: true });
            },
            () => {
              if (isCancelled || abortController.signal.aborted) return;
              // Corrupt/unsupported cached preview: evict once and fall back to canonical original.
              void invalidateDracoPreview(previewOwnerId);
              loadCanonicalModel();
            },
          );
        })
        .catch(() => {
          loadCanonicalModel();
        });
    } else {
      loadCanonicalModel();
    }

    return () => {
      isCancelled = true;
      abortController.abort();
    };
  }, [modelUrl, assetFormat, fitCameraToModel, applyShadingToMesh, retryKey, selectionRequestId]);

  // 6b. Non-destructive Collision Overlay loader & transform alignment
  const collisionSourceAssetId =
    currentAsset?.operation_type === 'collision' || currentAsset?.operation_type === 'lod'
      ? currentAsset?.source_asset_id || currentAsset?.sourceAssetId || currentAsset?.asset_id || currentAsset?.id
      : currentAsset?.asset_id || currentAsset?.id;

  useEffect(() => {
    const colGroup = collisionGroupRef.current;
    if (!colGroup) return;

    const clearOverlayGroup = () => {
      while (colGroup.children.length > 0) {
        const child = colGroup.children[0];
        colGroup.remove(child);
        disposeObject3D(child);
      }
      loadedCollisionUrlRef.current = null;
      colGroup.visible = false;
      invalidateRenderRef.current();
    };

    if (!collisionOverlayUrl || !collisionOverlayVisible) {
      colGroup.visible = false;
      if (!collisionOverlayUrl) {
        clearOverlayGroup();
      } else {
        invalidateRenderRef.current();
      }
      return;
    }

    if (
      collisionOverlaySourceAssetId &&
      collisionSourceAssetId &&
      collisionOverlaySourceAssetId !== collisionSourceAssetId
    ) {
      clearOverlayGroup();
      useViewerStore.getState().setCollisionOverlayStatus('hidden', null);
      return;
    }

    // Re-align existing overlay root cleanly when visual model normalization updates
    if (loadedCollisionUrlRef.current === collisionOverlayUrl && colGroup.children.length > 0) {
      applyCollisionNormalization(colGroup.children[0], visualNormalizationRef.current);
      colGroup.visible = true;
      useViewerStore.getState().setCollisionOverlayStatus('visible', null);
      invalidateRenderRef.current();
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    useViewerStore.getState().setCollisionOverlayStatus('loading', null);

    void loadGLBWithProgress(collisionOverlayUrl, undefined, controller.signal)
      .then((buffer) => {
        if (cancelled || controller.signal.aborted || !collisionGroupRef.current) return;
        const basePath =
          collisionOverlayUrl.startsWith('blob:') || collisionOverlayUrl.startsWith('data:')
            ? ''
            : new URL('.', new URL(collisionOverlayUrl, window.location.href)).href;
        sharedGLTFLoader.parse(
          buffer,
          basePath,
          (gltf) => {
            if (cancelled || controller.signal.aborted || !collisionGroupRef.current) {
              disposeObject3D(gltf.scene);
              return;
            }
            clearOverlayGroup();
            const overlayRoot = gltf.scene;
            const viewerState = useViewerStore.getState();
            let hullIdx = 0;
            const meshesToDecorate: THREE.Mesh[] = [];
            overlayRoot.traverse((child) => {
              if (child instanceof THREE.Mesh) meshesToDecorate.push(child);
            });
            for (const mesh of meshesToDecorate) {
              const colorHex = resolveCssColor(COLLISION_HULL_PALETTE[hullIdx % COLLISION_HULL_PALETTE.length]);
              hullIdx += 1;
              const fillMat = new THREE.MeshBasicMaterial({
                color: colorHex,
                transparent: true,
                opacity: viewerState.collisionOverlayOpacity,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -1,
                polygonOffsetUnits: -1,
                side: THREE.FrontSide,
              });
              fillMat.userData.__isCollisionFill = true;
              mesh.material = fillMat;
              mesh.castShadow = false;
              mesh.receiveShadow = false;

              if (mesh.geometry) {
                const edgesGeom = new THREE.EdgesGeometry(mesh.geometry, 1);
                const edgesMat = new THREE.LineBasicMaterial({
                  color: colorHex,
                  transparent: true,
                  opacity: Math.min(0.95, viewerState.collisionOverlayOpacity + 0.5),
                  depthWrite: false,
                });
                edgesMat.userData.__isCollisionEdge = true;
                const edgesLine = new THREE.LineSegments(edgesGeom, edgesMat);
                edgesLine.name = `${mesh.name || 'hull'}_edges`;
                edgesLine.visible = viewerState.collisionOverlayWireframe;
                edgesLine.userData.__isCollisionEdgeLine = true;
                mesh.add(edgesLine);
              }
            }

            applyCollisionNormalization(overlayRoot, visualNormalizationRef.current);
            colGroup.add(overlayRoot);
            if (modelGroupRef.current) {
              colGroup.position.copy(modelGroupRef.current.position);
              colGroup.quaternion.copy(modelGroupRef.current.quaternion);
              colGroup.scale.copy(modelGroupRef.current.scale);
            }
            colGroup.visible = viewerState.collisionOverlayVisible;
            loadedCollisionUrlRef.current = collisionOverlayUrl;
            viewerState.setCollisionOverlayStatus('visible', null);
            invalidateRenderRef.current();
          },
          (err) => {
            if (cancelled) return;
            const msg = err instanceof Error ? err.message : 'Invalid collision overlay GLB';
            clearOverlayGroup();
            useViewerStore.getState().setCollisionOverlayStatus('error', msg);
          }
        );
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Failed to load collision overlay';
        clearOverlayGroup();
        useViewerStore.getState().setCollisionOverlayStatus('error', msg);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    collisionOverlayUrl,
    collisionOverlaySourceAssetId,
    collisionOverlayVisible,
    visualModelRevision,
    webglInitKey,
    collisionSourceAssetId,
  ]);

  // Instant visual sync for collision overlay wireframe & opacity without refetching GLB
  useEffect(() => {
    const colGroup = collisionGroupRef.current;
    if (!colGroup) return;
    colGroup.visible = Boolean(collisionOverlayVisible && colGroup.children.length > 0);
    colGroup.traverse((child) => {
      if (child.userData?.__isCollisionEdgeLine) {
        child.visible = collisionOverlayWireframe;
        if (child instanceof THREE.LineSegments && child.material instanceof THREE.LineBasicMaterial) {
          child.material.opacity = Math.min(0.95, collisionOverlayOpacity + 0.5);
        }
      } else if (child instanceof THREE.Mesh && !Array.isArray(child.material) && child.material?.userData?.__isCollisionFill) {
        child.material.opacity = collisionOverlayOpacity;
      }
    });
    invalidateRenderRef.current();
  }, [collisionOverlayVisible, collisionOverlayWireframe, collisionOverlayOpacity]);

  // 7. Single animation clock & external clip binding subscription
  useEffect(() => {
    const unsub = useAnimationStore.subscribe((state) => {
      const activeClip = state.activeThreeClip;
      const root = modelGroupRef.current?.children[0] ?? null;

      if (activeClip && root && activeClip !== boundExternalClipRef.current) {
        disposeMixer(false);
        try {
          const mixer = new THREE.AnimationMixer(root);
          mixerRef.current = mixer;
          boundExternalClipRef.current = activeClip;
          const action = mixer.clipAction(activeClip);
          action.play();
          mixer.setTime(state.currentTime);
        } catch {
          disposeMixer(false);
        }
      } else if (!activeClip && boundExternalClipRef.current) {
        disposeMixer(false);
      }

      if (mixerRef.current && (state.isPlaying || state.currentTime >= 0)) {
        if (!state.isPlaying) {
          mixerRef.current.setTime(state.currentTime);
        }
        invalidateRenderRef.current();
      }
    });
    return unsub;
  }, [disposeMixer]);

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full overflow-hidden select-none ${className}`}
      style={{ background: DEFAULT_VIEWPORT_BACKGROUND }}
    >
      {/* Soft focus vignette: darkens viewport edges without blurring the mesh itself */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[1]"
        style={{
          background:
            'radial-gradient(ellipse 70% 64% at 50% 48%, transparent 42%, rgba(0,0,0,0.2) 72%, rgba(0,0,0,0.58) 100%)',
        }}
      />
      {/* WebGL unavailable fallback — shown when the renderer cannot create a context */}
      {webglError && (
        <div className="absolute top-0 left-0 right-0 z-50 flex flex-col items-center justify-center p-2 bg-black/90 text-white text-center border-b border-primary/40">
          <HugeiconsIcon icon={AlertCircle} size={20} className="text-primary mr-2" />
          <span className="text-xs text-[hsl(var(--foreground))] font-medium">
            WebGL not available — 3D viewport disabled. {webglError}
          </span>
        </div>
      )}
      <EnvironmentSettingsSync
        environmentSettingsRef={environmentSettingsRef}
        environmentAutoRotateRef={environmentAutoRotateRef}
        sceneRef={sceneRef}
        containerRef={containerRef}
        invalidateRenderRef={invalidateRenderRef}
      />
      <ViewportOverlays
        modelLoadStatus={loadState.status}
        hasModel={hasModel}
        loadError={loadState.error}
        reducedMotion={reducedMotion}
        onRetryLoad={handleRetryLoad}
        modelGroupRef={modelGroupRef}
        invalidateRenderRef={invalidateRenderRef}
      />
    </div>
  );
});
