'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import type * as THREE from 'three';
import {
  useWorkspaceExecution,
  useWorkspaceAssets,
  useWorkspaceGenerationActions,
} from '../store/WorkspaceContext';
import { useFeatureAvailability } from '@/hooks/useFeatureAvailability';
import { ActiveMeshBar, isValidMeshAsset } from '../components';
import { useAnimationStore } from '@/stores/useAnimationStore';
import { useViewerStore } from '@/stores/useViewerStore';
import { useRigStore } from '@/stores/useRigStore';
import { loadBundledMotionLibrary } from '../rig/bundledLibrary';
import { buildRoleSourceNameMap, retargetHumanoidClip } from '../rig/retarget';
import { exportAnimatedModelAsGlb, exportMultiClipGlb } from '../dynamic/exportAnimatedGlb';
import {
  listMotionPresets,
  saveAnimatedMeshToWorkspace,
  listUploadedMotionClips,
  uploadMotionClip,
  deleteUploadedMotionClip,
  getMotionClipFromUrl,
  getPresetThumbnailUrl,
  motionClipV1ToThreeClip,
  extractTargetRestQuaternions,
  type MotionPresetItem,
  type MotionClipV1,
} from '@/services/motionClient';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import {
  listSavedMotionClips,
  saveMotionClip,
  deleteSavedMotionClip,
  type SavedMotionClipRecord,
} from '@/services/motionStorage';
import {
  Film,
  RotateCw,
  StudioAnimate,
  Trash2,
  Download,
  Settings2,
  ChevronRight,
} from '@/components/icons/hugeicons-components';
import { HugeiconsIcon } from '@hugeicons/react';
import { Cancel, SearchIcon, UploadIcon } from '@hugeicons/core-free-icons';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';
import { ModelAdvancedParams, setPathValue } from '../components/ModelAdvancedParams';
import { toast } from "@/components/motion/animated-toast-stack";

type LibraryTab = 'preset' | 'saved' | 'bundled';
type LoadStatus = 'loading' | 'ready' | 'empty' | 'error';

const DURATION_MIN = 0.5;
const DURATION_MAX = 30.0;
const PREMADE_CATEGORIES = ['All', 'Idle', 'Walk', 'Run', 'Action'] as const;
type PremadeCategory = (typeof PREMADE_CATEGORIES)[number];

function matchesPremadeCategory(name: string, category: PremadeCategory): boolean {
  if (category === 'All') return true;
  if (category === 'Idle') return /\b(idle|stand|breath|wait)\b/i.test(name);
  if (category === 'Walk') return /\b(walk|stroll|march|step)\b/i.test(name);
  if (category === 'Run') return /\b(run|sprint|jog|dash)\b/i.test(name);
  return !/\b(idle|stand|breath|wait|walk|stroll|march|step|run|sprint|jog|dash)\b/i.test(name);
}

interface PresetCardProps {
  preset: MotionPresetItem;
  isActive: boolean;
  isExportSelected: boolean;
  isBusy: boolean;
  onSelect: (preset: MotionPresetItem) => void;
  onToggleExport: (presetId: string) => void;
}

const PresetCard: React.FC<PresetCardProps> = ({ preset, isActive, isExportSelected, isBusy, onSelect, onToggleExport }) => {
  const [imgFailed, setImgFailed] = useState(false);
  const thumbUrl = getPresetThumbnailUrl(preset);

  return (
    <div className={`relative rounded-xl border p-2 transition-colors ${isActive
      ? 'bg-[hsl(var(--primary))]/15 border-[hsl(var(--primary))] text-[hsl(var(--foreground))]'
      : 'bg-[hsl(var(--surface-2))] border-border text-[hsl(var(--foreground))]'}`}>
      <button type="button" onClick={() => onSelect(preset)} disabled={isBusy} className="w-full text-left cursor-pointer flex flex-col gap-1.5 disabled:cursor-not-allowed disabled:opacity-60">
        <div className="w-full aspect-square rounded-lg bg-[hsl(var(--surface-0))] border border-border overflow-hidden flex items-center justify-center">
          {thumbUrl && !imgFailed ? (
            <img src={thumbUrl} alt={preset.name} onError={() => setImgFailed(true)} className="w-full h-full object-cover" />
          ) : (
            <Film className="w-6 h-6 text-[hsl(var(--muted-foreground))]" />
          )}
        </div>
        <div className="min-w-0 space-y-0.5 pr-1">
          <div className="text-xs font-medium text-white truncate">{preset.name}</div>
          {(preset.duration !== null || preset.fps !== null) && (
            <div className="text-[11px] font-mono text-[hsl(var(--muted-foreground))] truncate">
              {[
                preset.duration !== null ? `${preset.duration.toFixed(1)}s` : null,
                preset.fps !== null ? `${preset.fps} FPS` : null,
              ].filter(Boolean).join(' · ')}
            </div>
          )}
        </div>
      </button>
      <button
        type="button"
        onClick={() => onToggleExport(preset.id)}
        disabled={isBusy}
        aria-pressed={isExportSelected}
        aria-label={isExportSelected ? 'Remove preset from workspace export selection' : 'Select preset for workspace export'}
        className={`absolute top-3 right-3 min-w-6 h-6 px-1.5 rounded-md border text-[10px] font-semibold cursor-pointer ${isExportSelected
          ? 'bg-[hsl(var(--primary))] text-black border-[hsl(var(--primary))]'
          : 'bg-black/60 text-white border-border hover:bg-black/80'}`}
      >
        {isExportSelected ? '✓' : '+'}
      </button>
    </div>
  );
};

export const AnimationPanel: React.FC = () => {
  const {
    isExecuting,
    executionProgress,
    executionStep,
    cancelExecution,
  } = useWorkspaceExecution();
  const { currentAsset, workspaceId, addAsset } = useWorkspaceAssets();
  const { runMotionGeneration } = useWorkspaceGenerationActions();

  const activeModelObject = useViewerStore((s) => s.activeModelObject);
  const loadedSkeletonBoneNames = useAnimationStore((s) => s.loadedSkeletonBoneNames);
  const retargetMapping = useAnimationStore((s) => s.retargetMapping);
  const activeMotionClip = useAnimationStore((s) => s.activeMotionClip);
  const activeThreeClip = useAnimationStore((s) => s.activeThreeClip);
  const clipState = useAnimationStore((s) => s.clipState);
  const isClipTransitioning = ['loading_clip', 'validating_clip', 'binding_clip'].includes(clipState);
  const hasRootMotion = useAnimationStore((s) => s.hasRootMotion);
  const setClipState = useAnimationStore((s) => s.setClipState);
  const setIsPlaying = useAnimationStore((s) => s.setIsPlaying);
  const bindMotionClip = useAnimationStore((s) => s.bindMotionClip);
  const bindEmbeddedClip = useAnimationStore((s) => s.bindEmbeddedClip);
  const setClipError = useAnimationStore((s) => s.setClipError);

  const hasValidMesh = isValidMeshAsset(currentAsset);
  const hasRiggedMesh = hasValidMesh && Boolean(loadedSkeletonBoneNames?.length);
  const sourceCandidate = (currentAsset as any)?.asset_id || currentAsset?.id;
  const sourceAssetId = typeof sourceCandidate === 'string' && /^ast_[a-f0-9]{12}$/i.test(sourceCandidate)
    ? sourceCandidate
    : null;
  const targetWorkspaceId = workspaceId || currentAsset?.workspace_id || null;

  // Create Motion state
  const [motionPrompt, setMotionPrompt] = useState<string>('');
  const [duration, setDuration] = useState<number>(4.0);
  const [seed, setSeed] = useState<number | ''>('');
  const [checkpoint, setCheckpoint] = useState<string>('ARDY-Core-RP-20FPS-Horizon40');
  const [actionState, setActionState] = useState<'idle' | 'submitting' | 'uploading_preview'>('idle');
  const isSubmitting = actionState === 'submitting';
  const isPreviewUploading = actionState === 'uploading_preview';

  const { modelDetails } = useFeatureAvailability();
  const ardyDetail = modelDetails?.ardy_motion_generation;

  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [modelAdvancedParams, setModelAdvancedParams] = useState<Record<string, unknown>>({});

  // Library tabs & search
  const [activeTab, setActiveTab] = useState<LibraryTab>('preset');
  const [searchQuery, setSearchQuery] = useState('');
  const [premadeCategory, setPremadeCategory] = useState<PremadeCategory>('All');

  // Preset state
  const [presetStatus, setPresetStatus] = useState<LoadStatus>('loading');
  const [presets, setPresets] = useState<MotionPresetItem[]>([]);
  const [selectedExportPresetIds, setSelectedExportPresetIds] = useState<string[]>([]);
  const isBatchExporting = clipState === 'exporting';
  const [presetError, setPresetError] = useState<string | null>(null);

  // My Presets state (server uploads/generated copies + IndexedDB cache)
  const [savedStatus, setSavedStatus] = useState<LoadStatus>('loading');
  const [savedClips, setSavedClips] = useState<SavedMotionClipRecord[]>([]);
  const [uploadedClips, setUploadedClips] = useState<MotionPresetItem[]>([]);
  const [savedError, setSavedError] = useState<string | null>(null);

  // Bundled CC0 UAL clips (browser GLB, retargeted through humanoid roles)
  const [bundledStatus, setBundledStatus] = useState<LoadStatus>('loading');
  const [bundledClips, setBundledClips] = useState<THREE.AnimationClip[]>([]);
  const [bundledError, setBundledError] = useState<string | null>(null);

  // NPZ preview upload
  const npzInputRef = useRef<HTMLInputElement>(null);
  const clipRequestIdRef = useRef(0);

  const loadPresets = useCallback(async () => {
    setPresetStatus('loading');
    setPresetError(null);
    try {
      const res = await listMotionPresets();
      setPresets(res.presets);
      setPresetStatus(res.presets.length > 0 ? 'ready' : 'empty');
    } catch (err: unknown) {
      setPresetError(err instanceof Error ? err.message : 'Failed to load presets.');
      setPresetStatus('error');
    }
  }, []);

  const loadSaved = useCallback(async () => {
    setSavedStatus('loading');
    setSavedError(null);
    try {
      const [localResult, uploadsResult] = await Promise.allSettled([
        listSavedMotionClips(),
        listUploadedMotionClips(),
      ]);

      const records = localResult.status === 'fulfilled' ? localResult.value : [];
      const uploads = uploadsResult.status === 'fulfilled' ? uploadsResult.value.presets : [];

      setSavedClips(records);
      setUploadedClips(uploads);

      if (records.length === 0 && uploads.length === 0) {
        if (localResult.status === 'rejected' && uploadsResult.status === 'rejected') {
          setSavedError('Failed to load saved or uploaded clips.');
          setSavedStatus('error');
          return;
        }
        setSavedStatus('empty');
      } else {
        setSavedStatus('ready');
      }
    } catch (err: unknown) {
      setSavedError(err instanceof Error ? err.message : 'Failed to read My Presets.');
      setSavedStatus('error');
    }
  }, []);

  const loadBundled = useCallback(async () => {
    setBundledStatus('loading');
    setBundledError(null);
    try {
      const library = await loadBundledMotionLibrary();
      setBundledClips(library.clips);
      setBundledStatus(library.clips.length > 0 ? 'ready' : 'empty');
    } catch (err: unknown) {
      setBundledError(err instanceof Error ? err.message : 'Failed to load bundled clips.');
      setBundledStatus('error');
    }
  }, []);

  useEffect(() => {
    void loadPresets();
    void loadSaved();
  }, [loadPresets, loadSaved]);

  useEffect(() => {
    if (activeTab === 'bundled') void loadBundled();
  }, [activeTab, loadBundled]);

  useEffect(() => {
    if (activeMotionClip?.id) void loadSaved();
  }, [activeMotionClip?.id, loadSaved]);

  useEffect(() => {
    clipRequestIdRef.current += 1;
  }, [currentAsset?.id]);

  useEffect(() => {
    setSelectedExportPresetIds([]);
  }, [currentAsset?.id]);

  const bindValidatedClip = useCallback(
    (clip: MotionClipV1) => {
      if (!hasRiggedMesh) {
        toast.error('Select or upload a rigged 3D mesh before applying a motion clip.');
        return;
      }
      setClipState('binding_clip', null);
      const { threeClip, mappedJointCount } = motionClipV1ToThreeClip(
        clip,
        loadedSkeletonBoneNames,
        retargetMapping,
        { inPlace: !hasRootMotion, restQuaternions: extractTargetRestQuaternions(activeModelObject) }
      );
      bindMotionClip(clip, threeClip, mappedJointCount);
    },
    [hasRiggedMesh, loadedSkeletonBoneNames, retargetMapping, hasRootMotion, activeModelObject, setClipState, bindMotionClip]
  );

  const handleSelectPreset = async (preset: MotionPresetItem) => {
    if (!hasRiggedMesh) {
      toast.error('Please select or upload a 3D mesh first.');
      return;
    }
    const reqId = ++clipRequestIdRef.current;
    try {
      setClipState('loading_clip', null);
      const clip = await getMotionClipFromUrl(preset.clip_url);
      if (clipRequestIdRef.current !== reqId) return;

      setClipState('validating_clip', null);
      bindValidatedClip(clip);
    } catch (err: unknown) {
      if (clipRequestIdRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : 'Failed to load preset clip.';
      setClipError(msg);
      toast.error(msg);
    }
  };

  const handleSelectBundled = (clip: THREE.AnimationClip) => {
    if (!hasRiggedMesh || !activeModelObject) {
      toast.error('Select or upload a rigged 3D mesh first.');
      return;
    }
    const skinnedMeshes: THREE.SkinnedMesh[] = [];
    activeModelObject.traverse((node) => {
      const skinned = node as THREE.SkinnedMesh;
      if (skinned.isSkinnedMesh && skinned.skeleton) skinnedMeshes.push(skinned);
    });
    const bones = useRigStore.getState().bones;
    if (!skinnedMeshes[0] || Object.keys(buildRoleSourceNameMap(bones)).length === 0) {
      toast.error('Assign a humanoid role to at least one bone before playing bundled clips.');
      return;
    }
    const reqId = ++clipRequestIdRef.current;
    setClipState('binding_clip', null);
    void loadBundledMotionLibrary().then((library) => {
      if (clipRequestIdRef.current !== reqId) return;
      const converted = retargetHumanoidClip(skinnedMeshes[0], library.sourceMesh, clip, bones);
      bindEmbeddedClip(converted);
    }).catch((err: unknown) => {
      if (clipRequestIdRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : 'Failed to retarget bundled clip.';
      setClipError(msg);
      toast.error(msg);
    });
  };

  const toggleExportPreset = (presetId: string) => {
    setSelectedExportPresetIds((current) => current.includes(presetId)
      ? current.filter((id) => id !== presetId)
      : [...current, presetId]);
  };

  const handleSaveSelectedPresets = async () => {
    if (isBatchExporting || isClipTransitioning || useAnimationStore.getState().clipState === 'exporting') return;
    if (!hasRiggedMesh || !activeModelObject || !targetWorkspaceId || !sourceAssetId ||
        (currentAsset as any)?.asset_type === 'animated_mesh' || selectedExportPresetIds.length === 0) {
      toast.error('Select the original rigged workspace mesh and at least one preset.');
      return;
    }

    const previousClipState = useAnimationStore.getState().clipState;
    const previousClipError = useAnimationStore.getState().clipError;
    const restoreClipState = previousClipState === 'playing' ? 'paused' : previousClipState;
    setIsPlaying(false);
    setClipState('exporting', null);
    let savedCount = 0;
    const savedAssets: any[] = [];
    const failures: string[] = [];
    const failedPresetIds: string[] = [];
    try {
      for (const presetId of selectedExportPresetIds) {
        const preset = presets.find((item) => item.id === presetId);
        if (!preset) {
          failures.push(presetId + ': preset is no longer available');
          continue;
        }
        try {
          const clip = await getMotionClipFromUrl(preset.clip_url);
          const { threeClip } = motionClipV1ToThreeClip(
            clip,
            loadedSkeletonBoneNames,
            retargetMapping,
            { inPlace: !hasRootMotion, restQuaternions: extractTargetRestQuaternions(activeModelObject) }
          );
          const glb = await exportAnimatedModelAsGlb({ activeModelObject, activeThreeClip: threeClip });
          const saved = await saveAnimatedMeshToWorkspace({
            workspaceId: targetWorkspaceId,
            sourceAssetId,
            motionClipId: clip.id,
            clipName: clip.name,
            glb,
          });
          savedAssets.push({
            id: saved.asset_id,
            asset_id: saved.asset_id,
            asset_type: 'animated_mesh',
            workspace_id: saved.workspace_id,
            operation_id: saved.operation_id,
            operation_type: 'animation',
            source_asset_id: saved.source_asset_id,
            motion_clip_id: saved.motion_clip_id,
            is_base_mesh: false,
            name: saved.name,
            category: 'mesh',
            thumbnail: '',
            meshType: 'custom',
            faces: 0,
            vertices: 0,
            triangles: 0,
            statsAvailable: false,
            topology: 'Triangle',
            format: 'GLB',
            dateCreated: saved.dateCreated || new Date().toISOString(),
            tags: ['Animation', 'Workspace'],
            fileId: saved.asset_id,
            source: saved.source,
          } as any);
          savedCount += 1;
        } catch (error) {
          failures.push(preset.name + ': ' + (error instanceof Error ? error.message : 'save failed'));
          failedPresetIds.push(presetId);
        }
      }
      savedAssets.forEach((asset) => addAsset(asset));
      if (savedCount > 0) toast.success('Saved ' + savedCount + ' animated mesh asset' + (savedCount === 1 ? '' : 's') + ' to workspace');
      if (failures.length > 0) toast.warning(failures.length + ' preset export(s) failed: ' + failures.slice(0, 2).join('; '));
      setSelectedExportPresetIds(failedPresetIds);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save selected animation presets');
    } finally {
      if (useAnimationStore.getState().clipState === 'exporting') setClipState(restoreClipState, previousClipError);
    }
  };

  const handleExportCombinedGlb = async () => {
    if (isBatchExporting || isClipTransitioning || useAnimationStore.getState().clipState === 'exporting') return;
    if (!hasRiggedMesh || !activeModelObject || selectedExportPresetIds.length < 2) {
      toast.error('Select a rigged mesh and at least two presets to export a combined GLB.');
      return;
    }

    setIsPlaying(false);
    setClipState('exporting', null);
    const clips: THREE.AnimationClip[] = [];
    const failures: string[] = [];
    try {
      const restQuaternions = extractTargetRestQuaternions(activeModelObject);
      for (const presetId of selectedExportPresetIds) {
        const preset = presets.find((item) => item.id === presetId);
        if (!preset) continue;
        try {
          const clip = await getMotionClipFromUrl(preset.clip_url);
          const { threeClip } = motionClipV1ToThreeClip(
            clip,
            loadedSkeletonBoneNames,
            retargetMapping,
            { inPlace: !hasRootMotion, restQuaternions }
          );
          clips.push(threeClip);
        } catch (error) {
          failures.push(preset.name + ': ' + (error instanceof Error ? error.message : 'conversion failed'));
        }
      }
      if (clips.length === 0) {
        toast.error('No selected presets could be converted for combined export.');
        return;
      }
      await exportMultiClipGlb(activeModelObject, clips, `${currentAsset?.name || 'character'}_combined`);
      toast.success(`Exported combined GLB with ${clips.length} animation clips`);
      if (failures.length > 0) toast.warning(`${failures.length} preset(s) skipped: ${failures.slice(0, 2).join('; ')}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Combined GLB export failed');
    } finally {
      if (useAnimationStore.getState().clipState === 'exporting') setClipState('paused', null);
    }
  };

  const handleSelectSaved = (record: SavedMotionClipRecord) => {
    if (!hasRiggedMesh) {
      toast.error('Please select or upload a 3D mesh first.');
      return;
    }
    try {
      setClipState('validating_clip', null);
      bindValidatedClip(record.clip);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to bind saved clip.';
      setClipError(msg);
      toast.error(msg);
    }
  };

  const handleDeleteSaved = async (id: string, isServerUpload: boolean, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (isServerUpload) {
        await deleteUploadedMotionClip(id);
      }
      await deleteSavedMotionClip(id).catch(() => {});
      await loadSaved();
      toast.success('Removed saved clip');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete saved clip.');
    }
  };

  const handleNpzUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (npzInputRef.current) npzInputRef.current.value = '';
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.npz')) {
      toast.error('Please select a .npz motion file.');
      return;
    }

    if (actionState !== 'idle') return;
    const reqId = ++clipRequestIdRef.current;
    setActionState('uploading_preview');
    try {
      setClipState('loading_clip', null);
      const clip = await uploadMotionClip(file);
      if (clipRequestIdRef.current !== reqId) return;

      setClipState('validating_clip', null);
      await saveMotionClip(clip, 'preset').catch((cacheError) => {
        console.warn('Motion clip local cache unavailable:', cacheError);
      });
      await loadSaved();
      setActiveTab('saved');

      if (hasRiggedMesh) {
        bindValidatedClip(clip);
      } else {
        setClipState('ready', null);
        toast.success(`Imported "${clip.name}". Select a rigged mesh to play.`);
      }
    } catch (err: unknown) {
      if (clipRequestIdRef.current !== reqId) return;
      const msg = err instanceof Error ? err.message : 'NPZ upload failed.';
      setClipError(msg);
      toast.error(msg);
    } finally {
      setActionState('idle');
    }
  };

  const handleGenerate = async () => {
    if (actionState !== 'idle') return;
    if (!hasRiggedMesh) {
      toast.error('Please select or upload a 3D mesh first.');
      return;
    }
    if (!motionPrompt.trim()) {
      toast.error('Please enter a motion description.');
      return;
    }
    const clampedDuration = Math.min(DURATION_MAX, Math.max(DURATION_MIN, duration));
    setActionState('submitting');
    try {
      await runMotionGeneration({
        prompt: motionPrompt.trim(),
        duration: clampedDuration,
        seed: seed === '' ? undefined : Number(seed),
        modelParameters: { checkpoint, ...modelAdvancedParams },
      });
    } catch (err: unknown) {
      toast.error(`Animation generation failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setActionState('idle');
    }
  };

  const handleCancel = async () => {
    try {
      await cancelExecution();
      toast.info('Animation cancelled');
    } catch (err: unknown) {
      toast.error(`Cancel failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredPresets = presets.filter((p) => {
    if (!matchesPremadeCategory(p.name, premadeCategory)) return false;
    return !normalizedQuery || p.name.toLowerCase().includes(normalizedQuery);
  });

  const uploadedIdSet = new Set(uploadedClips.map((u) => u.id));
  const mergedSavedItems = [
    ...uploadedClips.map((u) => ({
      id: u.id,
      name: u.name,
      duration: u.duration,
      fps: u.fps,
      subtitle: [
        u.duration !== null ? `${u.duration.toFixed(1)}s` : null,
        u.fps !== null ? `${u.fps} FPS` : null,
        u.source === 'generated' ? 'Generated' : 'Uploaded',
      ]
        .filter(Boolean)
        .join(' · '),
      isServerUpload: true,
      presetItem: u,
      localRecord: null as SavedMotionClipRecord | null,
    })),
    ...savedClips
      .filter((c) => !uploadedIdSet.has(c.id))
      .map((c) => ({
        id: c.id,
        name: c.name,
        duration: c.clip.duration,
        fps: c.clip.fps,
        subtitle: `${c.clip.duration.toFixed(1)}s · ${c.clip.fps} FPS · ${c.clip.joint_names.length}J · Local cache`,
        isServerUpload: false,
        presetItem: null as MotionPresetItem | null,
        localRecord: c,
      })),
  ];

  const filteredSaved = normalizedQuery
    ? mergedSavedItems.filter((c) => c.name.toLowerCase().includes(normalizedQuery))
    : mergedSavedItems;
  const filteredBundled = normalizedQuery
    ? bundledClips.filter((c) => c.name.toLowerCase().includes(normalizedQuery))
    : bundledClips;

  const durationPct = Math.round(((duration - DURATION_MIN) / (DURATION_MAX - DURATION_MIN)) * 100);

  return (
    <div className="flex flex-col h-full w-full bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between py-3 px-3.5 border-b border-border flex-shrink-0">
        <div className="flex items-center gap-2">
          <StudioAnimate className="w-4 h-4 text-[hsl(var(--primary))]" />
          <h2 className="text-[13px] font-semibold text-[hsl(var(--foreground))] tracking-[-0.01em]">Animation</h2>
        </div>
        <button
          type="button"
          onClick={() => npzInputRef.current?.click()}
          disabled={isPreviewUploading}
          className="h-7 px-2.5 rounded-lg bg-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--brand-yellow))]/90 border border-[hsl(var(--brand-yellow))] text-xs font-semibold text-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <SimpleTooltip label="Import an NPZ motion clip into My Presets">
            <HugeiconsIcon icon={UploadIcon} size={14} className="text-black" />
            <span>{isPreviewUploading ? 'Importing...' : 'Import NPZ'}</span>
          </SimpleTooltip>
        </button>
        <input
          ref={npzInputRef}
          type="file"
          accept=".npz"
          onChange={handleNpzUpload}
          className="hidden"
        />
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0 workspace-tool-body">
        <ActiveMeshBar />
        {hasValidMesh && !hasRiggedMesh && (
          <p role="status" className="text-xs text-[var(--status-warning)]">The selected mesh has no loaded skeleton. Run Auto Rigging and select the rigged asset before generating or applying motion.</p>
        )}

        {/* Create Motion Card */}
        <section
          aria-label="Create Motion"
          className="p-3 rounded-xl bg-[hsl(var(--surface-2))] border border-border space-y-2.5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-white">Create Motion</h3>
            <span className="text-[11px] font-mono text-[hsl(var(--muted-foreground))]">ARDY 20 FPS</span>
          </div>

          <textarea
            rows={3}
            value={motionPrompt}
            onChange={(e) => setMotionPrompt(e.target.value)}
            placeholder="Describe a motion... e.g. &quot;Make the character walk forward&quot;"
            aria-label="Motion prompt"
            className="w-full px-2.5 py-2 rounded-lg bg-[hsl(var(--surface-1))] border border-[var(--overlay-white-14)] hover:border-[hsl(var(--primary))]/45 focus:border-[hsl(var(--primary))] focus:outline-none text-xs text-white placeholder:text-[hsl(var(--muted-foreground))] resize-none"
          />

          {/* Duration (0.5s - 30.0s) */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="motion-duration-slider" className="text-[hsl(var(--muted-foreground))] font-medium">
                Duration
              </label>
              <span className="font-mono text-[11px] text-white bg-[hsl(var(--surface-0))] px-1.5 py-0.5 rounded border border-border">
                {duration.toFixed(1)} s
              </span>
            </div>
            <input
              id="motion-duration-slider"
              type="range"
              min={DURATION_MIN}
              max={DURATION_MAX}
              step={0.5}
              value={duration}
              onChange={(e) => setDuration(parseFloat(e.target.value))}
              style={{
                background: `linear-gradient(to right, hsl(var(--primary)) 0%, hsl(var(--primary)) ${durationPct}%, var(--overlay-white-08) ${durationPct}%, var(--overlay-white-08) 100%)`,
              }}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer focus:outline-none [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-[hsl(var(--primary))]"
            />
          </div>

          {/* Motion Model Checkpoint */}
          <div className="flex items-center gap-1.5">
            <label htmlFor="motion-checkpoint-select" className="text-xs text-[hsl(var(--muted-foreground))] font-medium shrink-0">
              Model
            </label>
            <select
              id="motion-checkpoint-select"
              value={checkpoint}
              onChange={(e) => setCheckpoint(e.target.value)}
              className="flex-1 min-w-0 h-7 px-2 rounded-lg bg-[hsl(var(--surface-0))] border border-[var(--overlay-white-14)] text-xs text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-1))] hover:border-[hsl(var(--primary))]/45 focus:outline-none focus:border-[hsl(var(--primary))] cursor-pointer"
            >
              <option value="ARDY-Core-RP-20FPS-Horizon40">Core 20 FPS (Default)</option>
              <option value="ARDY-SOMA-RP-30FPS-KimodoRep-Horizon60">SOMA KimodoRep 30 FPS</option>
            </select>
          </div>

          {/* Seed */}
          <div className="flex items-center gap-1.5">
            <label htmlFor="motion-seed-input" className="text-xs text-[hsl(var(--muted-foreground))] font-medium shrink-0">
              Seed
            </label>
            <input
              id="motion-seed-input"
              type="number"
              min={0}
              placeholder="Random"
              value={seed}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === '') {
                  setSeed('');
                } else {
                  const parsed = parseInt(raw, 10);
                  if (!Number.isNaN(parsed) && parsed >= 0) setSeed(parsed);
                }
              }}
              className="flex-1 min-w-0 h-7 px-2 rounded-lg bg-[hsl(var(--surface-1))] border border-[var(--overlay-white-14)] hover:border-[hsl(var(--primary))]/45 text-xs font-mono text-white placeholder:text-[hsl(var(--muted-foreground))] focus:border-[hsl(var(--primary))] focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
            <button
              type="button"
              onClick={() => setSeed(Math.floor(Math.random() * 900000) + 100000)}
              aria-label="Randomize seed"
              className="h-7 px-2 rounded-lg bg-[hsl(var(--surface-3))] hover:bg-white/15 border border-border text-[hsl(var(--foreground))] text-[11px] font-medium flex items-center gap-1 cursor-pointer shrink-0"
            >
              <SimpleTooltip label="Randomize seed">
                <RotateCw className="w-3 h-3" />
                <span>New</span>
              </SimpleTooltip>
            </button>
          </div>

          {/* Advanced Settings Flyout Trigger */}
          <button
            type="button"
            onClick={() => setIsAdvancedOpen(!isAdvancedOpen)}
            aria-expanded={isAdvancedOpen}
            className="w-full h-9 px-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] flex items-center justify-between text-left hover:bg-[hsl(var(--surface-3))] transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
          >
            <span className="flex items-center gap-2">
              <Settings2 size={14} className="text-[hsl(var(--primary))]" />
              <span className="text-xs font-medium text-[hsl(var(--foreground))]">Advanced Motion Settings</span>
            </span>
            <ChevronRight
              className={`w-3.5 h-3.5 text-[hsl(var(--muted-foreground))] transition-transform duration-150 ${
                isAdvancedOpen ? 'rotate-90 text-[hsl(var(--primary))]' : ''
              }`}
            />
          </button>

          {isAdvancedOpen && (
            <AdvancedSettingsFlyout
              label="Advanced Motion Settings"
              open={isAdvancedOpen}
              onOpenChange={setIsAdvancedOpen}
              id="animation-advanced"
            >
              <ModelAdvancedParams
                modelDetails={ardyDetail}
                values={modelAdvancedParams}
                onChange={(path, value) => {
                  setModelAdvancedParams((prev) => setPathValue(prev, path, value));
                }}
                skipKeys={['checkpoint']}
              />
            </AdvancedSettingsFlyout>
          )}

          {/* Primary Generate / Progress Line */}
          {isExecuting ? (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[hsl(var(--foreground))] truncate">{executionStep || 'Generating motion...'}</span>
                <span className="font-mono text-[11px] text-[hsl(var(--primary))] font-semibold">
                  {Math.round(executionProgress)}%
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[hsl(var(--surface-0))] overflow-hidden">
                <div
                  className="h-full bg-[hsl(var(--primary))] transition-[color,background-color,border-color,opacity,transform,box-shadow,width] duration-300"
                  style={{ width: `${Math.max(4, Math.min(100, Math.round(executionProgress)))}%` }}
                />
              </div>
              <button
                type="button"
                onClick={handleCancel}
                className="w-full h-7 rounded-lg bg-[var(--status-danger)] hover:brightness-90 border border-[var(--status-danger)] text-white text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <HugeiconsIcon icon={Cancel} size={13} />
                <span>Cancel</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleGenerate}
              disabled={!hasRiggedMesh || !motionPrompt.trim() || isSubmitting}
              className="w-full h-10 rounded-[10px] studio-cta-primary font-bold text-xs flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-55 disabled:cursor-not-allowed disabled:shadow-none"
            >
              <span>{isSubmitting ? 'Queueing...' : 'Generate'}</span>
            </button>
          )}
        </section>

        {/* Preset / Saved Library */}
        <section aria-label="Motion Library" className="space-y-2">
          {/* Tabs */}
          <div className="flex items-center justify-between border-b border-border pb-1.5">
            <div className="flex items-center gap-3" role="tablist" aria-label="Motion clip sources">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'preset'}
                onClick={() => setActiveTab('preset')}
                className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                  activeTab === 'preset'
                    ? 'text-white border-[hsl(var(--primary))]'
                    : 'text-[hsl(var(--muted-foreground))] border-transparent hover:text-[hsl(var(--foreground))]'
                }`}
              >
                Premade
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'saved'}
                onClick={() => {
                  setActiveTab('saved');
                  void loadSaved();
                }}
                className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                  activeTab === 'saved'
                    ? 'text-white border-[hsl(var(--primary))]'
                    : 'text-[hsl(var(--muted-foreground))] border-transparent hover:text-[hsl(var(--foreground))]'
                }`}
              >
                My Presets ({mergedSavedItems.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'bundled'}
                onClick={() => setActiveTab('bundled')}
                className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                  activeTab === 'bundled'
                    ? 'text-white border-[hsl(var(--primary))]'
                    : 'text-[hsl(var(--muted-foreground))] border-transparent hover:text-[hsl(var(--foreground))]'
                }`}
              >
                Bundled
              </button>
            </div>

            <button
              type="button"
              onClick={() => (activeTab === 'preset'
                ? void loadPresets()
                : activeTab === 'saved'
                  ? void loadSaved()
                  : void loadBundled())}
              aria-label="Refresh motion list"
              className="p-1 rounded-md text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] cursor-pointer"
            >
              <SimpleTooltip label="Refresh">
                <RotateCw className="w-4 h-4" />
              </SimpleTooltip>
            </button>
          </div>

          {/* Search */}
          <div className="relative">
            <HugeiconsIcon icon={SearchIcon} size={14} className="text-[hsl(var(--muted-foreground))] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search clips..."
              aria-label="Search motion clips"
              className="w-full h-7.5 pl-8 pr-2.5 rounded-lg bg-[hsl(var(--surface-1))] border border-[var(--overlay-white-14)] hover:border-[hsl(var(--primary))]/45 text-xs text-white placeholder:text-[hsl(var(--muted-foreground))] focus:border-[hsl(var(--primary))] focus:outline-none"
            />
          </div>

          {/* Tab Panel: Premade */}
          {activeTab === 'preset' && (
            <div role="tabpanel" aria-label="Premade motion clips" className="space-y-2">
              {/* Category Filter Pills */}
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Premade category filters">
                {PREMADE_CATEGORIES.map((category) => (
                  <button
                    key={category}
                    type="button"
                    onClick={() => setPremadeCategory(category)}
                    aria-pressed={premadeCategory === category}
                    className={`h-6 px-2 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                      premadeCategory === category
                        ? 'bg-[hsl(var(--primary))] text-black border-[hsl(var(--primary))]'
                        : 'bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] border-border hover:text-white'
                    }`}
                  >
                    {category}
                  </button>
                ))}
              </div>

              {presetStatus === 'loading' && (
                <div className="grid grid-cols-2 gap-2">
                  {[0, 1, 2, 3].map((idx) => (
                    <div key={idx} className="h-28 rounded-xl bg-[hsl(var(--surface-2))] border border-border animate-pulse" />
                  ))}
                </div>
              )}
              {presetStatus === 'error' && (
                <div role="alert" className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-xs text-[var(--status-danger)] space-y-2">
                  <p>{presetError || 'Unable to load presets.'}</p>
                  <button
                    type="button"
                    onClick={() => void loadPresets()}
                    className="px-2.5 py-1 rounded-md bg-[hsl(var(--surface-2))] hover:bg-white/15 text-white text-[11px] font-medium cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}
              {presetStatus === 'empty' && (
                <div className="p-4 rounded-xl bg-[hsl(var(--surface-2))] border border-border text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No premade presets are available yet. Import an NPZ file or generate a motion clip to view it in My Presets.
                </div>
              )}
              {presetStatus === 'ready' && filteredPresets.length === 0 && (
                <div className="p-4 rounded-xl bg-[hsl(var(--surface-2))] border border-border text-center text-xs text-[hsl(var(--muted-foreground))]">
                  {normalizedQuery
                    ? <>No presets match &quot;{searchQuery}&quot;.</>
                    : <>No {premadeCategory} presets found.</>}
                </div>
              )}
              {presetStatus === 'ready' && filteredPresets.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-col gap-1.5">
                    <SimpleTooltip label="Each selected preset is exported as a separate immutable animated GLB in this workspace">
                    <button
                      type="button"
                      onClick={() => void handleSaveSelectedPresets()}
                      disabled={isBatchExporting || isClipTransitioning || !hasRiggedMesh || !activeModelObject || selectedExportPresetIds.length === 0 ||
                        !targetWorkspaceId || !sourceAssetId || (currentAsset as any)?.asset_type === 'animated_mesh'}
                      className="w-full h-7 rounded-lg bg-[hsl(var(--primary))] text-black text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      {isBatchExporting ? 'Saving selected...' : 'Save selected to Workspace (' + selectedExportPresetIds.length + ')'}
                    </button>
                    </SimpleTooltip>
                    {selectedExportPresetIds.length > 1 && (
                      <SimpleTooltip label="Pack all selected presets into a single multi-clip .glb file for Unity, Unreal, or Godot">
                        <button
                          type="button"
                          onClick={() => void handleExportCombinedGlb()}
                          disabled={isBatchExporting || isClipTransitioning || !hasRiggedMesh || !activeModelObject}
                          className="w-full h-7 rounded-lg bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))] border border-border text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                        >
                          <Download className="w-3 h-3 text-[hsl(var(--primary))]" />
                          <span>{isBatchExporting ? 'Exporting Combined...' : `Export Combined GLB (${selectedExportPresetIds.length})`}</span>
                        </button>
                      </SimpleTooltip>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                  {filteredPresets.map((preset) => (
                    <PresetCard
                      key={preset.id}
                      preset={preset}
                      isActive={activeMotionClip?.id === preset.id}
                      isExportSelected={selectedExportPresetIds.includes(preset.id)}
                      isBusy={isBatchExporting || isClipTransitioning}
                      onSelect={handleSelectPreset}
                      onToggleExport={toggleExportPreset}
                    />
                  ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab Panel: My Presets (server-backed) */}
          {activeTab === 'saved' && (
            <div role="tabpanel" aria-label="My user motion presets" className="space-y-1.5">
              {savedStatus === 'loading' && (
                <div className="space-y-1.5">
                  {[0, 1].map((idx) => (
                    <div key={idx} className="h-12 rounded-xl bg-[hsl(var(--surface-2))] border border-border animate-pulse" />
                  ))}
                </div>
              )}
              {savedStatus === 'error' && (
                <div role="alert" className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-xs text-[var(--status-danger)] space-y-2">
                  <p>{savedError || 'Unable to read the My Presets library.'}</p>
                  <button
                    type="button"
                    onClick={() => void loadSaved()}
                    className="px-2.5 py-1 rounded-md bg-[hsl(var(--surface-2))] hover:bg-white/15 text-white text-[11px] font-medium cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}
              {savedStatus === 'empty' && (
                <div className="p-4 rounded-xl bg-[hsl(var(--surface-2))] border border-border text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No user presets yet. Import an NPZ file or generate a motion clip to save it here.
                </div>
              )}
              {savedStatus === 'ready' && filteredSaved.length === 0 && (
                <div className="p-4 rounded-xl bg-[hsl(var(--surface-2))] border border-border text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No My Presets match &quot;{searchQuery}&quot;.
                </div>
              )}
              {savedStatus === 'ready' && filteredSaved.length > 0 && (
                <div className="space-y-1.5">
                  {filteredSaved.map((item) => {
                    const isActive = activeMotionClip?.id === item.id;
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (item.presetItem) {
                            void handleSelectPreset(item.presetItem);
                          } else if (item.localRecord) {
                            handleSelectSaved(item.localRecord);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (item.presetItem) {
                              void handleSelectPreset(item.presetItem);
                            } else if (item.localRecord) {
                              handleSelectSaved(item.localRecord);
                            }
                          }
                        }}
                        className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-[hsl(var(--primary))]/15 border-[hsl(var(--primary))] text-[hsl(var(--foreground))]'
                            : 'bg-[hsl(var(--surface-2))] border-border hover:border-border text-[hsl(var(--foreground))]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-white truncate">{item.name}</div>
                          <div className="text-[11px] font-mono text-[hsl(var(--muted-foreground))]">{item.subtitle}</div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {item.isServerUpload && (
                            <SimpleTooltip label="Download .npz">
                              <a
                                href={`/api/v1/motion/clips/${encodeURIComponent(item.id)}/download`}
                                download={`${item.name.replace(/[^a-zA-Z0-9_-]/g, '_') || item.id}.npz`}
                                onClick={(e) => e.stopPropagation()}
                                aria-label={`Download ${item.name} NPZ`}
                                className="p-1.5 rounded-lg text-[hsl(var(--muted-foreground))] hover:text-primary hover:bg-[hsl(var(--surface-2))] cursor-pointer"
                              >
                                <Download className="w-4 h-4" />
                              </a>
                            </SimpleTooltip>
                          )}
                          <button
                            type="button"
                            onClick={(e) => void handleDeleteSaved(item.id, item.isServerUpload, e)}
                            aria-label={`Delete ${item.name}`}
                            className="p-1.5 rounded-lg text-[hsl(var(--muted-foreground))] hover:text-[var(--status-danger)] hover:bg-[hsl(var(--surface-2))] cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Tab Panel: Bundled CC0 clips (Quaternius UAL) */}
          {activeTab === 'bundled' && (
            <div role="tabpanel" aria-label="Bundled CC0 motion clips" className="space-y-2">
              <p className="text-[10px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                Quaternius Universal Animation Library (CC0), retargeted in place through your bone roles.
              </p>
              {bundledStatus === 'loading' && (
                <div className="space-y-1.5">
                  {[0, 1, 2].map((idx) => (
                    <div key={idx} className="h-10 rounded-xl bg-[hsl(var(--surface-2))] border border-border animate-pulse" />
                  ))}
                </div>
              )}
              {bundledStatus === 'error' && (
                <div role="alert" className="p-3 rounded-xl bg-[var(--status-danger)]/10 border border-[var(--status-danger)]/30 text-xs text-[var(--status-danger)] space-y-2">
                  <p>{bundledError || 'Unable to load bundled clips.'}</p>
                  <button
                    type="button"
                    onClick={() => void loadBundled()}
                    className="px-2.5 py-1 rounded-md bg-[hsl(var(--surface-2))] hover:bg-white/15 text-white text-[11px] font-medium cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}
              {bundledStatus === 'empty' && (
                <div className="p-4 rounded-xl bg-[hsl(var(--surface-2))] border border-border text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No clips are bundled in this build.
                </div>
              )}
              {bundledStatus === 'ready' && filteredBundled.length === 0 && (
                <div className="p-4 rounded-xl bg-[hsl(var(--surface-2))] border border-border text-center text-xs text-[hsl(var(--muted-foreground))]">
                  No bundled clips match &quot;{searchQuery}&quot;.
                </div>
              )}
              {bundledStatus === 'ready' && filteredBundled.length > 0 && (
                <div className="space-y-1.5">
                  {filteredBundled.map((clip) => {
                    const isActive = activeThreeClip?.name === clip.name;
                    return (
                      <button
                        key={clip.name}
                        type="button"
                        onClick={() => handleSelectBundled(clip)}
                        disabled={isClipTransitioning}
                        aria-pressed={isActive}
                        className={`w-full flex items-center justify-between gap-2 p-2.5 rounded-xl border text-left transition-colors cursor-pointer disabled:opacity-50 ${
                          isActive
                            ? 'bg-[hsl(var(--primary))]/15 border-[hsl(var(--primary))] text-[hsl(var(--foreground))]'
                            : 'bg-[hsl(var(--surface-2))] border-border hover:border-border text-[hsl(var(--foreground))]'
                        }`}
                      >
                        <span className="text-xs font-medium text-white truncate">{clip.name}</span>
                        <span className="text-[11px] font-mono text-[hsl(var(--muted-foreground))] shrink-0">{clip.duration.toFixed(1)}s</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
