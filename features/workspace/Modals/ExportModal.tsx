import React, { useState, useEffect, useRef, useReducer } from 'react';
import * as THREE from 'three';
import { useWorkspace } from '../store/WorkspaceContext';
import { HugeiconsIcon } from '@hugeicons/react';
import { Archive, BookmarkIcon, Cancel, DownloadIcon, FileBoxIcon, LoaderCircle, Plus, ShieldCheckIcon, Trash2, TriangleAlertIcon } from '@hugeicons/core-free-icons';
import { downloadArtifact } from '../lib/artifactDownload';
import { exportUiReducer, initialExportUiState } from '../lib/exportUiState';
import { settingsPersistence, type ExportQuickProfile } from '@/services/settingsPersistence';
import { SimplifyModifier } from 'three/examples/jsm/modifiers/SimplifyModifier.js';
import { cloneObjectForExport, exportThreeObject, downloadBlob, type ClientSupportedExportFormat } from '../utils/clientExporters';
import { useViewerStore } from '@/stores/useViewerStore';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';

const ARCHIVE_CATEGORY_OPTIONS = [
  { id: 'mesh', label: 'Mesh' },
  { id: 'texture', label: 'Texture' },
  { id: 'retopology', label: 'Retopo' },
  { id: 'uv', label: 'UV' },
  { id: 'segmentation', label: 'Segment' },
  { id: 'rigging', label: 'Rigging' },
  { id: 'animation', label: 'Animation' },
  { id: 'thumbnails', label: 'Thumbnails' },
  { id: 'metadata', label: 'Metadata' },
] as const;

export const ExportModal: React.FC = () => {
  const { isExportModalOpen, setIsExportModalOpen, currentAsset, workspaceVersions, workspaceId, activeMeshAssetId } = useWorkspace();
  const [exportState, dispatchExport] = useReducer(exportUiReducer, initialExportUiState);
  const exportLockRef = useRef(false);
  const isExporting = exportState.status === 'exporting';
  const error = exportState.status === 'failed' ? exportState.message : null;

  // Explicit 2-section tab, individual mesh selector, and archive categories
  const [exportTab, setExportTab] = useState<'individual' | 'archive'>('individual');
  const [selectedMeshId, setSelectedMeshId] = useState<string>('');
  const [archiveCategories, setArchiveCategories] = useState<string[]>(['mesh', 'texture']);

  // Quick Profiles
  const [profiles, setProfiles] = useState<ExportQuickProfile[]>(() => settingsPersistence.getExportProfiles());
  const [selectedProfileId, setSelectedProfileId] = useState<string>('default-glb');
  const [isCreatingProfile, setIsCreatingProfile] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');

  // Variant & Format states
  const [variant, setVariant] = useState<'source' | 'game_ready' | 'lod_package'>('game_ready');
  const [exportFormat, setExportFormat] = useState<'glb' | 'gltf' | 'fbx' | 'obj' | 'stl' | 'ply'>('glb');

  // Engine Options
  const [lodSelection, setLodSelection] = useState<string>('lod0');

  const meshOptions = React.useMemo(() => {
    const items: Array<{ id: string; label: string }> = [];
    const seen = new Set<string>();
    for (const v of workspaceVersions || []) {
      if (v?.asset_id && !seen.has(v.asset_id)) {
        seen.add(v.asset_id);
        items.push({ id: v.asset_id, label: v.version_label ? `${v.name || 'Mesh'} (${v.version_label})` : (v.name || v.asset_id) });
      }
    }
    if (currentAsset?.id && !seen.has(currentAsset.id)) {
      items.unshift({ id: currentAsset.id, label: currentAsset.name || 'Current Mesh' });
    }
    return items;
  }, [workspaceVersions, currentAsset]);

  // Load profiles and reset explicit selection when modal opens
  useEffect(() => {
    setProfiles(settingsPersistence.getExportProfiles());
    if (isExportModalOpen) {
      setSelectedMeshId(activeMeshAssetId || currentAsset?.id || meshOptions[0]?.id || '');
      dispatchExport({ type: 'reset' });
    }
  }, [isExportModalOpen, activeMeshAssetId, currentAsset?.id, meshOptions]);

  const handleApplyProfile = (profileId: string) => {
    setSelectedProfileId(profileId);
    const profile = profiles.find(p => p.id === profileId);
    if (!profile) return;
    setVariant(profile.variant);
    setExportFormat(profile.exportFormat);
    setExportTab(profile.packageZip ? 'archive' : 'individual');
    if (profile.lodSelection) setLodSelection(profile.lodSelection);
  };

  const handleSaveCurrentAsProfile = () => {
    const trimmed = newProfileName.trim();
    if (!trimmed) return;
    const saved = settingsPersistence.saveExportProfile({
      name: trimmed,
      variant,
      exportFormat,
      packageZip: exportTab === 'archive',
      lodSelection,
    });
    const refreshed = settingsPersistence.getExportProfiles();
    setProfiles(refreshed);
    setSelectedProfileId(saved.id);
    setNewProfileName('');
    setIsCreatingProfile(false);
  };

  const handleDeleteProfile = (profileId: string) => {
    settingsPersistence.deleteExportProfile(profileId);
    const refreshed = settingsPersistence.getExportProfiles();
    setProfiles(refreshed);
    if (refreshed.length > 0) {
      handleApplyProfile(refreshed[0].id);
    }
  };

  const assetName = currentAsset?.name || 'character';
  const assetBaseName = assetName.replace(/\.[^.]+$/, '');
  const qaScore = currentAsset?.qaScore ?? (currentAsset?.artifacts?.qaReport as any)?.game_ready_score;
  const qaStatus = currentAsset?.qaStatus ?? (currentAsset?.artifacts?.qaReport as any)?.status;
  const qaWarnings = currentAsset?.qaWarnings ?? (currentAsset?.artifacts?.qaReport as any)?.warnings ?? [];

  const handleExport = async () => {
    if (exportLockRef.current) return;
    exportLockRef.current = true;
    dispatchExport({ type: 'start' });
    try {
    const artifacts = currentAsset?.artifacts;
    const resolvedWsId = currentAsset?.workspace_id || workspaceId;
    const workspaceArchiveUrl = resolvedWsId && archiveCategories.length > 0
      ? `/api/v1/system/workspaces/${encodeURIComponent(resolvedWsId)}/archive?include=${encodeURIComponent(archiveCategories.join(','))}`
      : null;
    const sourceArtifact = artifacts?.source || currentAsset?.source?.viewUrl || currentAsset?.source?.localUrl;

    const sourceFilenameExtension = currentAsset?.source?.filename?.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
    const assetNameExtension = currentAsset?.name?.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
    const sourceFormatCandidate = sourceFilenameExtension || currentAsset?.format?.toLowerCase() || assetNameExtension || '';
    const sourceFormat = ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply'].includes(sourceFormatCandidate) ? sourceFormatCandidate : null;

    let selectedUrl: string | null = null;
    let downloadExtension: string = variant === 'lod_package' ? 'glb' : exportFormat;

    if (exportTab === 'archive') {
      if (!resolvedWsId) {
        dispatchExport({ type: 'failure', message: 'This asset has no workspace to archive yet.' });
        return;
      }
      if (archiveCategories.length === 0) {
        dispatchExport({ type: 'failure', message: 'Select at least one archive category.' });
        return;
      }
      selectedUrl = workspaceArchiveUrl;
      downloadExtension = 'tar.gz';
    } else if (selectedMeshId && selectedMeshId !== currentAsset?.id) {
      selectedUrl = `/api/v1/system/jobs/${encodeURIComponent(selectedMeshId)}/download?artifact_format=${exportFormat}`;
      downloadExtension = exportFormat;
    } else if (variant === 'lod_package') {
      if (lodSelection === 'all') {
        selectedUrl = packageUrl;
        downloadExtension = packageExtension;
      } else if (lodSelection === 'lod0') {
        selectedUrl = artifacts?.gameReadyFormats?.glb || artifacts?.gameReady || null;
        downloadExtension = 'glb';
      } else if (lodSelection === 'lod1') {
        selectedUrl = artifacts?.lods?.[0] || null;
        downloadExtension = 'glb';
      } else if (lodSelection === 'lod2') {
        selectedUrl = artifacts?.lods?.[1] || null;
        downloadExtension = 'glb';
      } else if (lodSelection === 'lod3') {
        selectedUrl = artifacts?.lods?.[2] || null;
        downloadExtension = 'glb';
      }
    } else if (variant === 'source') {
      const sourceFileId = currentAsset?.source?.fileId;
      const directSourceUrl = sourceFileId && !sourceFileId.startsWith('job-')
        ? `/api/v1/file-upload/download/${encodeURIComponent(sourceFileId)}`
        : null;
      selectedUrl = sourceFormat ? sourceArtifact || directSourceUrl : null;
      downloadExtension = sourceFormat || 'glb';
    } else {
      // variant === 'game_ready'
      if (exportFormat === 'glb') {
        selectedUrl = artifacts?.gameReadyFormats?.glb || artifacts?.gameReady || null;
      } else if (exportFormat === 'fbx') {
        selectedUrl = artifacts?.gameReadyFormats?.fbx || artifacts?.riggedFbx || null;
      } else {
        selectedUrl = artifacts?.gameReadyFormats?.[exportFormat] || null;
      }

      if (!selectedUrl && currentAsset?.category === 'generation') {
        // Prefer source.fileId which carries job-${jobId} for non-retained results
        // (matches MeshViewer's URL construction). Fall back to asset id lookup.
        const fileId = currentAsset.source?.fileId;
        if (fileId?.startsWith('job-')) {
          selectedUrl = `/api/v1/system/jobs/${encodeURIComponent(fileId.slice(4))}/download?artifact_format=${exportFormat}`;
        } else if (!fileId && currentAsset.id) {
          selectedUrl = `/api/v1/system/jobs/${encodeURIComponent(currentAsset.id)}/download?artifact_format=${exportFormat}`;
        }
      }
      downloadExtension = exportFormat;
    }

    if (!selectedUrl) {
      if (exportTab === 'archive') {
        dispatchExport({ type: 'failure', message: 'This asset has no workspace to archive yet. Export it into a workspace first.' });
        return;
      }
      if (variant === 'source') {
        dispatchExport({ type: 'failure', message: sourceFormat ? 'The original source master is not available. A viewport export is not a substitute for the source file.' : 'The original source format is not supported for direct export.' });
        return;
      }
      if (exportFormat === 'fbx' && variant === 'game_ready') {
        dispatchExport({ type: 'failure', message: 'No saved FBX artifact is available for this asset. Generate an FBX-capable rigged artifact first, or choose GLB/OBJ.' });
        return;
      }

      // On-demand LOD decimation fallback via Three.js SimplifyModifier
      if (variant === 'lod_package' && lodSelection === 'all') {
        dispatchExport({ type: 'failure', message: 'No workspace archive is available for the LOD bundle. Select one LOD level to generate a local GLB, or export the asset into a workspace first.' });
        return;
      }

      if (variant === 'lod_package' && lodSelection !== 'all') {
        const activeObj = useViewerStore.getState().activeModelObject;
        if (activeObj) {
          dispatchExport({ type: 'start' });
          try {
            const modifier = new SimplifyModifier();
            const exportSingleLod = async (lodLevel: string, ratio: number) => {
              const clone = cloneObjectForExport(activeObj);
              if (ratio < 1.0) {
                const meshes: THREE.Mesh[] = [];
                clone.traverse((node) => {
                  if (node instanceof THREE.Mesh && node.geometry) meshes.push(node);
                });
                if (meshes.some((mesh) => mesh instanceof THREE.SkinnedMesh)) {
                  throw new Error('Local LOD simplification does not preserve skin weights. Generate a saved LOD artifact for rigged models.');
                }
                const generatedGeometries: THREE.BufferGeometry[] = [];
                let simplifiedMeshCount = 0;
                try {
                  for (const mesh of meshes) {
                    const vertCount = mesh.geometry.attributes.position?.count || 0;
                    const countToRemove = Math.floor(vertCount * (1 - ratio));
                    if (countToRemove > 0 && vertCount > 20) {
                      const sourceGeometry = mesh.geometry.clone();
                      try {
                        const simplified = await modifier.modify(sourceGeometry, countToRemove);
                        const simplifiedVertexCount = simplified.attributes.position?.count || 0;
                        if (simplifiedVertexCount < 3 || simplifiedVertexCount >= vertCount) {
                          if (simplified !== sourceGeometry) simplified.dispose();
                          throw new Error('The simplifier did not produce a smaller valid mesh.');
                        }
                        mesh.geometry = simplified;
                        generatedGeometries.push(simplified);
                        simplifiedMeshCount += 1;
                        if (simplified !== sourceGeometry) sourceGeometry.dispose();
                      } catch (error) {
                        sourceGeometry.dispose();
                        throw new Error(`Could not simplify ${mesh.name || 'a mesh'} for ${lodLevel.toUpperCase()}: ${error instanceof Error ? error.message : 'unknown simplification error'}`);
                      }
                    }
                  }
                  if (ratio < 1.0 && simplifiedMeshCount === 0) {
                    throw new Error(`No mesh geometry could be simplified for ${lodLevel.toUpperCase()}.`);
                  }
                  const blob = await exportThreeObject(clone, 'glb');
                  downloadBlob(blob, `${assetBaseName}_${lodLevel.toUpperCase()}.glb`);
                } finally {
                  generatedGeometries.forEach((geometry) => geometry.dispose());
                }
              } else {
                // LOD0 requires no simplification, but must still export the full-resolution GLB.
                const blob = await exportThreeObject(clone, 'glb');
                downloadBlob(blob, `${assetBaseName}_${lodLevel.toUpperCase()}.glb`);
              }
            };

            const ratio = lodSelection === 'lod1' ? 0.5 : lodSelection === 'lod2' ? 0.25 : lodSelection === 'lod3' ? 0.125 : 1.0;
            await exportSingleLod(lodSelection, ratio);

            setIsExportModalOpen(false);
            return;
          } catch (lodErr: any) {
            console.error('On-demand LOD decimation error:', lodErr);
            dispatchExport({ type: 'failure', message: lodErr?.message || 'Failed to generate LOD level on demand' });
            return;
          } finally {
            dispatchExport({ type: 'finish' });
          }
        }
      }

      // Client-side Three.js exporter fallback for unbaked/local models
      const activeObj = useViewerStore.getState().activeModelObject;
      const clientFmt = (['glb', 'gltf', 'obj', 'stl', 'ply'].includes(downloadExtension) ? downloadExtension : 'glb') as ClientSupportedExportFormat;
      if (activeObj && clientFmt) {
        dispatchExport({ type: 'start' });
        try {
          const blob = await exportThreeObject(activeObj, clientFmt);
          downloadBlob(blob, `${assetBaseName}.${clientFmt}`);
          setIsExportModalOpen(false);
          return;
        } catch (clientErr: any) {
          console.error('Client export fallback failed:', clientErr);
        }
      }

      dispatchExport({ type: 'failure', message: variant === 'lod_package' ? `The requested ${lodSelection.toUpperCase()} artifact is not available yet.` : `The ${exportFormat.toUpperCase()} artifact is not available yet.` });
      return;
    }

    dispatchExport({ type: 'start' });

    try {
      await downloadArtifact(
        selectedUrl,
        `${assetBaseName}.${downloadExtension}`,
        downloadExtension as any,
      );
      setIsExportModalOpen(false);
    } catch (err) {
      // Only game-ready formats can be reconstructed from the viewport. Source, LOD and ZIP outputs are not interchangeable.
      const activeObj = useViewerStore.getState().activeModelObject;
      const clientFmt = variant === 'game_ready' && ['glb', 'gltf', 'obj', 'stl', 'ply'].includes(downloadExtension)
        ? downloadExtension as ClientSupportedExportFormat
        : null;
      if (activeObj && clientFmt) {
        try {
          const blob = await exportThreeObject(activeObj, clientFmt);
          downloadBlob(blob, `${assetBaseName}.${clientFmt}`);
          setIsExportModalOpen(false);
          return;
        } catch (clientErr) {
          console.error('Client export fallback also failed:', clientErr);
        }
      }
      dispatchExport({ type: 'failure', message: err instanceof Error ? err.message : 'Export failed.' });
    } finally {
      dispatchExport({ type: 'finish' });
    }
    } catch (error) {
      dispatchExport({ type: 'failure', message: error instanceof Error ? error.message : 'Export failed.' });
    } finally {
      dispatchExport({ type: 'finish' });
      exportLockRef.current = false;
    }
  };

  return (
    <Dialog open={isExportModalOpen} onOpenChange={(open) => setIsExportModalOpen(open)}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg max-h-[90vh] p-0 gap-0 flex flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[hsl(var(--surface-1))] shadow-2xl text-xs select-none">
        {/* Header */}
        <DialogHeader className="border-b border-white/[0.08] bg-[hsl(var(--surface-2))] px-4 sm:px-5 py-3.5 pr-12 flex-shrink-0 text-left">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/15 text-primary border border-primary/30">
              <HugeiconsIcon icon={FileBoxIcon} size={16} className="h-5 w-5 stroke-[2.2]" />
            </div>
            <div>
              <DialogTitle className="text-sm font-bold text-white">Export 3D Asset</DialogTitle>
              <DialogDescription className="text-[11px] text-zinc-400 truncate max-w-[200px] sm:max-w-[280px]">
                {assetName}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 p-4 sm:p-5 flex-1 overflow-y-auto scrollbar-thin scrollbar-thumb-zinc-700">
          {/* 2-Section Mode Switcher */}
          <div role="tablist" aria-label="Export mode" className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[hsl(var(--surface-0))] border border-white/[0.08]">
            <button
              type="button"
              role="tab"
              aria-selected={exportTab === 'individual'}
              onClick={() => { setExportTab('individual'); dispatchExport({ type: 'reset' }); }}
              disabled={isExporting}
              className={`h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                exportTab === 'individual'
                  ? 'bg-primary text-black shadow-sm'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              <HugeiconsIcon icon={FileBoxIcon} size={14} className="w-3.5 h-3.5 shrink-0" />
              <span>Individual Mesh</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={exportTab === 'archive'}
              onClick={() => { setExportTab('archive'); dispatchExport({ type: 'reset' }); }}
              disabled={isExporting}
              className={`h-8 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                exportTab === 'archive'
                  ? 'bg-primary text-black shadow-sm'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              <HugeiconsIcon icon={Archive} size={14} className="w-3.5 h-3.5 shrink-0" />
              <span>Workspace Archive</span>
            </button>
          </div>

          {exportTab === 'individual' && meshOptions.length > 0 && (
            <div className="space-y-1.5 p-3 rounded-xl border border-white/[0.08] bg-[hsl(var(--surface-2))]">
              <label htmlFor="export-mesh-select" className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
                Select Mesh Version
              </label>
              <select
                id="export-mesh-select"
                value={selectedMeshId}
                onChange={(e) => { setSelectedMeshId(e.target.value); dispatchExport({ type: 'reset' }); }}
                disabled={isExporting}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-white/[0.1] text-xs text-zinc-200 outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              >
                {meshOptions.map((opt) => (
                  <option key={opt.id} value={opt.id} className="bg-[hsl(var(--surface-1))] text-white">
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {exportTab === 'individual' ? (
          <>
          {/* QA Quality Score Banner */}
          {qaScore !== undefined && (
            <div className={`p-3 rounded-xl border flex items-center justify-between ${
              qaScore >= 80
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : qaScore >= 50
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
            }`}>
              <div className="flex items-center gap-2">
                <HugeiconsIcon icon={ShieldCheckIcon} size={16} className="w-4 h-4 text-[hsl(var(--neon-green))]" />
                <div>
                  <div className="font-bold text-xs flex items-center gap-1.5">
                    <span>Quality Score: {qaScore}/100</span>
                    <span className="text-[9px] uppercase px-1.5 py-0.2 rounded font-mono font-bold bg-black/30">
                      {qaStatus || (qaScore >= 80 ? 'PASS' : 'WARN')}
                    </span>
                  </div>
                  <div className="text-[10px] opacity-80">
                    {qaWarnings.length > 0 ? qaWarnings[0] : 'Asset validated for game engine compliance'}
                  </div>
                </div>
              </div>
              <span className="text-[10px] font-mono font-bold">
                {currentAsset?.faces?.toLocaleString() ?? 0} tris
              </span>
            </div>
          )}

          {/* Quick-Profile Selector */}
          <div className="space-y-2 p-3 rounded-xl border border-white/[0.08] bg-[hsl(var(--surface-2))]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <HugeiconsIcon icon={BookmarkIcon} size={16} className="w-4 h-4 text-primary" />
                <span className="text-xs font-bold text-white">Export Quick-Profile</span>
              </div>
              <div className="flex items-center gap-1.5">
                {!isCreatingProfile ? (
                  <button
                    type="button"
                    onClick={() => setIsCreatingProfile(true)}
                    disabled={isExporting}
                    className="px-2 py-1 rounded-lg text-[10px] font-bold bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 hover:text-white flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <HugeiconsIcon icon={Plus} size={14} className="w-3 h-3 text-primary" />
                    <span>Save Current</span>
                  </button>
                ) : null}
                {profiles.find(p => p.id === selectedProfileId && !p.isBuiltIn) && (
                  <button
                    type="button"
                    onClick={() => handleDeleteProfile(selectedProfileId)}
                    disabled={isExporting}
                    className="p-1 rounded-lg text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                  >
                    <SimpleTooltip label="Delete profile">
                      <HugeiconsIcon icon={Trash2} size={14} className="w-3.5 h-3.5" />
                    </SimpleTooltip>
                  </button>
                )}
              </div>
            </div>

            {isCreatingProfile ? (
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  placeholder="Profile Name (e.g. Unity Mobile)"
                  value={newProfileName}
                  onChange={e => setNewProfileName(e.target.value)}
                  disabled={isExporting}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (!e.nativeEvent.isComposing && e.keyCode !== 229) handleSaveCurrentAsProfile(); } if (e.key === 'Escape') setIsCreatingProfile(false); }}
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-white/[0.15] text-xs text-white outline-none focus:border-primary"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={handleSaveCurrentAsProfile}
                  disabled={isExporting || !newProfileName.trim()}
                  className="px-2.5 py-1.5 rounded-lg bg-primary text-black font-bold text-xs hover:brightness-105 cursor-pointer"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setIsCreatingProfile(false)}
                  className="p-1.5 text-zinc-400 hover:text-white cursor-pointer"
                >
                  <HugeiconsIcon icon={Cancel} size={14} className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <select
                  id="export-profile-select"
                  value={selectedProfileId}
                  onChange={e => { handleApplyProfile(e.target.value); dispatchExport({ type: 'reset' }); }}
                  disabled={isExporting}
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-white/[0.1] text-xs text-zinc-200 outline-none focus:border-primary cursor-pointer"
                >
                  {profiles.map(p => (
                    <option key={p.id} value={p.id} className="bg-[hsl(var(--surface-1))] text-white">
                      {p.name} {p.isBuiltIn ? '(Preset)' : '(Custom)'}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Section 1: Asset Variant */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">Asset Variant</label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'game_ready', label: 'Game-Ready', tip: 'Optimized budget' },
                { id: 'source', label: 'Source Master', tip: 'Original source asset' },
                { id: 'lod_package', label: 'LOD Package', tip: 'LOD0–LOD3 cascade' },
              ].map(v => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => { setVariant(v.id as any); dispatchExport({ type: 'reset' }); }}
                  aria-pressed={variant === v.id}
                  disabled={isExporting}
                  className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    variant === v.id
                      ? 'border-primary bg-[hsl(var(--surface-3))] text-white shadow-sm'
                      : 'border-white/[0.08] bg-[hsl(var(--surface-2))] text-zinc-300 hover:border-white/[0.16]'
                  }`}
                >
                  <span className={`block text-xs font-bold ${variant === v.id ? 'text-primary' : 'text-zinc-200'}`}>
                    {v.label}
                  </span>
                  <span className="block text-[9px] text-zinc-400 mt-0.5">{v.tip}</span>
                </button>
              ))}
            </div>
          </div>


          {/* Section 2: Format Selector */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">Target Format</label>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
              {[
                { id: 'glb', label: 'GLB', tip: 'Binary' },
                { id: 'gltf', label: 'GLTF', tip: 'JSON' },
                { id: 'fbx', label: 'FBX', tip: 'Autodesk' },
                { id: 'obj', label: 'OBJ', tip: 'Wavefront' },
                { id: 'stl', label: 'STL', tip: '3D Print' },
                { id: 'ply', label: 'PLY', tip: 'Polygon' },
              ].map(fmt => (
                <button
                  key={fmt.id}
                  type="button"
                  onClick={() => { setExportFormat(fmt.id as any); dispatchExport({ type: 'reset' }); }}
                  aria-pressed={exportFormat === fmt.id}
                  disabled={isExporting || variant !== 'game_ready' || (fmt.id === 'fbx' && !currentAsset?.artifacts?.gameReadyFormats?.fbx && !currentAsset?.artifacts?.riggedFbx)}
                  className={`p-2 rounded-xl border text-center transition-all cursor-pointer ${
                    exportFormat === fmt.id
                      ? 'border-primary bg-[hsl(var(--surface-3))] text-primary font-bold'
                      : 'border-white/[0.08] bg-[hsl(var(--surface-2))] text-zinc-300 hover:border-white/[0.16]'
                  }`}
                >
                  <span className="block text-xs">{fmt.label}</span>
                  <span className="block text-[8px] text-zinc-400 mt-0.5">{fmt.tip}</span>
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-500">
              Format applies to Game Ready exports. Source keeps its original format; LOD exports are GLB. GLB/GLTF preserve skinning, while animation clips export separately. OBJ/STL/PLY are static geometry formats; FBX requires a saved rigged artifact.
            </p>
          </div>

          {/* Section 3: Engine Options (LOD & Optimization) */}
          <div className="space-y-2.5 p-3.5 rounded-xl border border-white/[0.08] bg-[hsl(var(--surface-2))]">
            <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
              Engine &amp; Asset Optimization
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] text-zinc-400 block mb-1">LOD Cascade Selection</label>
                <select
                  id="export-lod-selection"
                  value={lodSelection}
                  onChange={e => { setLodSelection(e.target.value); dispatchExport({ type: 'reset' }); }}
                  disabled={isExporting || variant !== 'lod_package'}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-white/[0.1] text-xs text-zinc-200 outline-none focus:border-primary cursor-pointer"
                >
                  <option value="lod0" className="bg-[hsl(var(--surface-1))]">LOD 0 (Full Quality)</option>
                  <option value="lod1" className="bg-[hsl(var(--surface-1))]">LOD 1 (Medium - 50%)</option>
                  <option value="lod2" className="bg-[hsl(var(--surface-1))]">LOD 2 (Low - 25%)</option>
                  <option value="lod3" className="bg-[hsl(var(--surface-1))]">LOD 3 (Very Low - 12.5%)</option>
                  <option value="all" className="bg-[hsl(var(--surface-1))]">All LOD Levels (Workspace Archive)</option>
                </select>
                <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-500">
                  Browser-generated LODs support static meshes only. Rigged models need saved LOD artifacts to preserve skin weights.
                </p>
              </div>

              <div className="rounded-lg bg-[hsl(var(--surface-1))] border border-white/[0.1] px-2.5 py-2 text-[10px] text-zinc-400 leading-relaxed">
                {(exportTab === 'archive') || (variant === 'lod_package' && lodSelection === 'all')
                  ? 'The workspace archive includes files already present; this export does not generate new textures or collision meshes.'
                  : variant === 'source'
                  ? 'The source master is downloaded unchanged in its original format.'
                  : variant === 'lod_package'
                  ? 'Local LODs are GLB exports. Existing materials are retained when supported; texture baking is not performed.'
                  : ['glb', 'gltf', 'fbx'].includes(exportFormat)
                  ? 'Existing PBR maps are preserved when present. Texture baking is not performed.'
                  : 'OBJ/STL/PLY contain geometry only; material and texture sidecars are not generated.'}
              </div>
            </div>

            <p className="border-t border-white/[0.06] pt-2 text-[10px] text-zinc-400 leading-relaxed">
              Collision meshes are included in the workspace archive only when a collision artifact already exists. This export panel does not generate collision geometry.
            </p>
          </div>
          </>
          ) : (
          /* Section 2: Workspace Archive (.tar.gz) */
          <div className="space-y-3 p-3.5 rounded-xl border border-white/[0.08] bg-[hsl(var(--surface-2))]">
            <div className="flex items-center gap-2">
              <HugeiconsIcon icon={Archive} size={16} className="w-4 h-4 text-primary shrink-0" />
              <div>
                <span className="text-zinc-200 font-bold block text-xs">Workspace Archive (.tar.gz)</span>
                <span className="text-[10px] text-zinc-400">
                  Select categories to package. Master, game-ready, and source files are excluded.
                </span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {ARCHIVE_CATEGORY_OPTIONS.map((cat) => {
                const checked = archiveCategories.includes(cat.id);
                return (
                  <label
                    key={cat.id}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors duration-150 ${
                      checked
                        ? 'border-primary/50 bg-[hsl(var(--surface-3))] text-white'
                        : 'border-white/[0.06] bg-[hsl(var(--surface-1))] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isExporting}
                      onChange={() => {
                        setArchiveCategories((prev) =>
                          prev.includes(cat.id) ? prev.filter((c) => c !== cat.id) : [...prev, cat.id],
                        );
                        dispatchExport({ type: 'reset' });
                      }}
                      className="rounded accent-primary focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <span>{cat.label}</span>
                  </label>
                );
              })}
            </div>
            <div className="text-[10px] text-zinc-400 font-mono">
              Selected: {archiveCategories.length} {archiveCategories.length === 1 ? 'category' : 'categories'}
            </div>
          </div>
          )}

          {error && (
            <div role="alert" aria-live="polite" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-300 flex items-center gap-2">
              <HugeiconsIcon icon={TriangleAlertIcon} size={16} className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 border-t border-white/[0.08] bg-[hsl(var(--surface-2))] px-4 sm:px-5 py-3.5 flex-shrink-0">
          <span className="text-[10px] text-zinc-500 font-mono hidden sm:inline">
            {exportTab === 'archive' ? `Workspace Archive (.tar.gz) · ${archiveCategories.length} selected` : variant === 'source' ? `Source · ${currentAsset?.source?.filename?.match(/\.([^.]+)$/)?.[1]?.toUpperCase() || (currentAsset?.format && currentAsset.format !== 'FILE' ? currentAsset.format : 'Original')}` : variant === 'lod_package' ? `${lodSelection.toUpperCase()} · GLB` : `${exportFormat.toUpperCase()} · Individual Mesh`}
          </span>
          <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => setIsExportModalOpen(false)}
            disabled={isExporting}
            className="flex-1 sm:flex-initial rounded-xl px-4 h-8 text-xs font-semibold text-zinc-300 hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer flex items-center justify-center"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={isExporting || (exportTab === 'archive' && archiveCategories.length === 0)}
            className="flex-1 sm:flex-initial px-5 sm:px-6 h-8 text-xs font-semibold rounded-xl bg-primary text-black hover:brightness-105 shadow-md transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {isExporting ? (
              <>
                <HugeiconsIcon icon={LoaderCircle} size={16} className="h-4 w-4 animate-spin" />
                <span>Exporting…</span>
              </>
            ) : (
              <>
                <HugeiconsIcon icon={DownloadIcon} size={16} className="h-4 w-4 stroke-[2.5]" />
                <span>{exportTab === 'archive' ? 'Download .tar.gz' : `Export ${variant === 'source' ? `Source ${currentAsset?.source?.filename?.match(/\.([^.]+)$/)?.[1]?.toUpperCase() || (currentAsset?.format && currentAsset.format !== 'FILE' ? currentAsset.format : 'Original')}` : variant === 'lod_package' ? `${lodSelection.toUpperCase()} GLB` : exportFormat.toUpperCase()}`}</span>
              </>
            )}
          </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
