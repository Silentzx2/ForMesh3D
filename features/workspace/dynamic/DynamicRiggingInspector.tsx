'use client';

import React, { useState, useMemo, useEffect, useReducer, useRef } from 'react';
import * as THREE from 'three';
import { invalidateViewportRender } from '../Viewport/viewportEvents';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { useWorkspace } from '../store/WorkspaceContext';
import { useViewerStore } from '@/stores/useViewerStore';
import { RealModelPreviewCanvas } from './RealModelPreviewCanvas';
import { downloadArtifact } from '../lib/artifactDownload';
import { exportUiReducer, initialExportUiState } from '../lib/exportUiState';
import { downloadBlob } from '../utils/clientExporters';
import {
  Bone,
  RotateCw,
  Sparkles,
  Download,
} from '@/components/icons/hugeicons-components';
import { toast } from 'sonner';

interface BoneJoint {
  id: string;
  name: string;
  parent: string | null;
  pos: [number, number, number];
  rot: [number, number, number];
  category: 'spine' | 'head' | 'arm_l' | 'arm_r' | 'leg_l' | 'leg_r';
}

const CANONICAL_BONES: BoneJoint[] = [
  { id: 'root', name: 'Root / Hips', parent: null, pos: [0, 0, 0], rot: [0, 0, 0], category: 'spine' },
  { id: 'spine', name: 'Spine Core', parent: 'root', pos: [0, 0.22, 0], rot: [0, 0, 0], category: 'spine' },
  { id: 'chest', name: 'Chest / Ribs', parent: 'spine', pos: [0, 0.44, 0], rot: [0, 0, 0], category: 'spine' },
  { id: 'neck', name: 'Neck Base', parent: 'chest', pos: [0, 0.62, 0], rot: [0, 0, 0], category: 'head' },
  { id: 'head', name: 'Head Cranium', parent: 'neck', pos: [0, 0.82, 0], rot: [0, 0, 0], category: 'head' },
  { id: 'shoulder_l', name: 'Left Shoulder', parent: 'chest', pos: [-0.28, 0.48, 0], rot: [0, 0, 0], category: 'arm_l' },
  { id: 'arm_l', name: 'Left Upper Arm', parent: 'shoulder_l', pos: [-0.55, 0.46, 0], rot: [0, 0, 0], category: 'arm_l' },
  { id: 'hand_l', name: 'Left Hand & Wrist', parent: 'arm_l', pos: [-0.85, 0.44, 0], rot: [0, 0, 0], category: 'arm_l' },
  { id: 'shoulder_r', name: 'Right Shoulder', parent: 'chest', pos: [0.28, 0.48, 0], rot: [0, 0, 0], category: 'arm_r' },
  { id: 'arm_r', name: 'Right Upper Arm', parent: 'shoulder_r', pos: [0.55, 0.46, 0], rot: [0, 0, 0], category: 'arm_r' },
  { id: 'hand_r', name: 'Right Hand & Wrist', parent: 'arm_r', pos: [0.85, 0.44, 0], rot: [0, 0, 0], category: 'arm_r' },
  { id: 'hip_l', name: 'Left Hip Joint', parent: 'root', pos: [-0.18, -0.05, 0], rot: [0, 0, 0], category: 'leg_l' },
  { id: 'knee_l', name: 'Left Knee', parent: 'hip_l', pos: [-0.22, -0.48, 0], rot: [0, 0, 0], category: 'leg_l' },
  { id: 'foot_l', name: 'Left Foot Ankle', parent: 'knee_l', pos: [-0.24, -0.88, 0.08], rot: [0, 0, 0], category: 'leg_l' },
  { id: 'hip_r', name: 'Right Hip Joint', parent: 'root', pos: [0.18, -0.05, 0], rot: [0, 0, 0], category: 'leg_r' },
  { id: 'knee_r', name: 'Right Knee', parent: 'hip_r', pos: [0.22, -0.48, 0], rot: [0, 0, 0], category: 'leg_r' },
  { id: 'foot_r', name: 'Right Foot Ankle', parent: 'knee_r', pos: [0.24, -0.88, 0.08], rot: [0, 0, 0], category: 'leg_r' },
];

const BONE_ALIASES: Record<string, string[]> = {
  root: ['root', 'hips', 'pelvis', 'hip'],
  spine: ['spine', 'spine1', 'spine01', 'torso'],
  chest: ['chest', 'spine2', 'spine02', 'upperchest'],
  neck: ['neck', 'neck1'],
  head: ['head', 'cranium'],
  shoulder_l: ['shoulder_l', 'leftshoulder', 'l_shoulder', 'clavicle_l', 'leftclavicle'],
  arm_l: ['arm_l', 'leftarm', 'leftupperarm', 'upperarm_l', 'l_arm', 'l_upperarm'],
  hand_l: ['hand_l', 'lefthand', 'l_hand', 'wrist_l', 'leftwrist'],
  shoulder_r: ['shoulder_r', 'rightshoulder', 'r_shoulder', 'clavicle_r', 'rightclavicle'],
  arm_r: ['arm_r', 'rightarm', 'rightupperarm', 'upperarm_r', 'r_arm', 'r_upperarm'],
  hand_r: ['hand_r', 'righthand', 'r_hand', 'wrist_r', 'rightwrist'],
  hip_l: ['hip_l', 'leftupleg', 'leftthigh', 'thigh_l', 'l_thigh', 'l_hip'],
  knee_l: ['knee_l', 'leftleg', 'leftcalf', 'calf_l', 'shin_l', 'l_knee', 'l_leg'],
  foot_l: ['foot_l', 'leftfoot', 'l_foot', 'ankle_l'],
  hip_r: ['hip_r', 'rightupleg', 'rightthigh', 'thigh_r', 'r_thigh', 'r_hip'],
  knee_r: ['knee_r', 'rightleg', 'rightcalf', 'calf_r', 'shin_r', 'r_knee', 'r_leg'],
  foot_r: ['foot_r', 'rightfoot', 'r_foot', 'ankle_r'],
};

function findBoneInHierarchy(root: THREE.Object3D, targetIdOrName: string): THREE.Bone | null {
  const aliases = BONE_ALIASES[targetIdOrName] || [targetIdOrName];
  const normalizedAliases = aliases.map((a) => a.toLowerCase().replace(/[^a-z0-9]/g, ''));

  let exactMatch: THREE.Bone | null = null;
  let partialMatch: THREE.Bone | null = null;

  root.traverse((node) => {
    if (exactMatch) return;
    if (node instanceof THREE.Bone) {
      if (!node.userData.__restRot) {
        node.userData.__restRot = [node.rotation.x, node.rotation.y, node.rotation.z];
      }
      const nodeLower = node.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (node.name === targetIdOrName || normalizedAliases.includes(nodeLower)) {
        exactMatch = node;
      } else if (!partialMatch && normalizedAliases.some((a) => nodeLower.includes(a))) {
        partialMatch = node;
      }
    }
  });
  return exactMatch || partialMatch;
}

function applyBoneRotationDeg(bone: THREE.Bone, rx: number, ry: number, rz: number) {
  const rest = (bone.userData.__restRot as [number, number, number] | undefined) || [
    bone.rotation.x,
    bone.rotation.y,
    bone.rotation.z,
  ];
  if (!bone.userData.__restRot) bone.userData.__restRot = rest;
  bone.rotation.set(
    rest[0] + THREE.MathUtils.degToRad(rx),
    rest[1] + THREE.MathUtils.degToRad(ry),
    rest[2] + THREE.MathUtils.degToRad(rz)
  );
  bone.updateMatrixWorld(true);
}

export const DynamicRiggingInspector: React.FC = () => {
  const { currentAsset, setHoveredPartId } = useWorkspace();
  const activeModelObject = useViewerStore((s) => s.activeModelObject);
  const [bones, setBones] = useState<BoneJoint[]>(CANONICAL_BONES);
  const [selectedBoneId, setSelectedBoneId] = useState<string>('arm_l');
  const [orbitYaw, setOrbitYaw] = useState<number>(0);
  const [symmetrySnap, setSymmetrySnap] = useState<boolean>(true);
  const [xrayMode, setXrayMode] = useState<boolean>(true);
  const [exportState, dispatchExport] = useReducer(exportUiReducer, initialExportUiState);
  const exportLockRef = useRef(false);
  const isExporting = exportState.status === 'exporting';
  const exportError = exportState.status === 'failed' ? exportState.message : null;

  const { isRealRig, realBoneCount, skinnedMeshCount } = useMemo(() => {
    if (!activeModelObject) return { isRealRig: false, realBoneCount: 0, skinnedMeshCount: 0 };
    let boneCount = 0;
    let skinnedCount = 0;
    activeModelObject.traverse((node) => {
      if (node instanceof THREE.Bone) boneCount++;
      if (node instanceof THREE.SkinnedMesh) skinnedCount++;
    });
    return { isRealRig: boneCount > 0, realBoneCount: boneCount, skinnedMeshCount: skinnedCount };
  }, [activeModelObject]);

  const hasSkinnedRig = isRealRig && skinnedMeshCount > 0;

  const availableBones = useMemo(
    () => activeModelObject ? CANONICAL_BONES.filter((bone) => Boolean(findBoneInHierarchy(activeModelObject, bone.id))) : [],
    [activeModelObject],
  );

  useEffect(() => {
    setBones(CANONICAL_BONES);
    const firstAvailable = activeModelObject
      ? CANONICAL_BONES.find((bone) => Boolean(findBoneInHierarchy(activeModelObject, bone.id)))
      : undefined;
    setSelectedBoneId(firstAvailable?.id || 'arm_l');
  }, [activeModelObject]);

  useEffect(() => {
    if (!activeModelObject || !isRealRig || !xrayMode) return;
    activeModelObject.updateMatrixWorld(true);
    const helper = new THREE.SkeletonHelper(activeModelObject);
    helper.name = '__rigging_skeleton_helper';
    const mat = helper.material as THREE.LineBasicMaterial;
    mat.depthTest = false;
    mat.transparent = true;
    mat.opacity = 0.85;
    // SkeletonHelper operates in world space; attach to parent (scene) to avoid double-transforming
    const host = activeModelObject.parent ?? activeModelObject;
    host.add(helper);
    invalidateViewportRender();
    return () => {
      host.remove(helper);
      helper.geometry.dispose();
      mat.dispose();
      invalidateViewportRender();
    };
  }, [activeModelObject, isRealRig, xrayMode]);

  const selectedBone = availableBones.find((bone) => bone.id === selectedBoneId) || availableBones[0] || bones[0];

  const handleRotationChange = (axis: 0 | 1 | 2, val: number) => {
    if (!hasSkinnedRig || !availableBones.some((bone) => bone.id === selectedBoneId)) return;
    setBones((prev) =>
      prev.map((b) => {
        if (b.id === selectedBoneId) {
          const newRot: [number, number, number] = [...b.rot];
          newRot[axis] = val;
          return { ...b, rot: newRot };
        }
        if (symmetrySnap) {
          if (selectedBoneId.endsWith('_l') && b.id === selectedBoneId.replace('_l', '_r')) {
            const mirrored: [number, number, number] = [...b.rot];
            mirrored[axis] = axis === 1 ? -val : val;
            return { ...b, rot: mirrored };
          }
          if (selectedBoneId.endsWith('_r') && b.id === selectedBoneId.replace('_r', '_l')) {
            const mirrored: [number, number, number] = [...b.rot];
            mirrored[axis] = axis === 1 ? -val : val;
            return { ...b, rot: mirrored };
          }
        }
        return b;
      })
    );

    if (activeModelObject) {
      const target = findBoneInHierarchy(activeModelObject, selectedBoneId);
      if (target) {
        const current = bones.find((b) => b.id === selectedBoneId)?.rot || [0, 0, 0];
        const next: [number, number, number] = [...current];
        next[axis] = val;
        applyBoneRotationDeg(target, next[0], next[1], next[2]);
      }
      if (symmetrySnap) {
        const oppId = selectedBoneId.endsWith('_l')
          ? selectedBoneId.replace('_l', '_r')
          : selectedBoneId.endsWith('_r')
          ? selectedBoneId.replace('_r', '_l')
          : null;
        if (oppId) {
          const opp = findBoneInHierarchy(activeModelObject, oppId);
          if (opp) {
            const currentOpp = bones.find((b) => b.id === oppId)?.rot || [0, 0, 0];
            const nextOpp: [number, number, number] = [...currentOpp];
            nextOpp[axis] = axis === 1 ? -val : val;
            applyBoneRotationDeg(opp, nextOpp[0], nextOpp[1], nextOpp[2]);
          }
        }
      }
    }
    invalidateViewportRender();
  };

  const applyPosePreset = (pose: 't_pose' | 'a_pose' | 'combat' | 'sitting') => {
    if (!hasSkinnedRig || availableBones.length === 0) {
      toast.error('No supported rig bones are available. Load a rigged mesh first.');
      return;
    }
    const presetMap: Record<string, [number, number, number]> = {};
    bones.forEach((b) => { presetMap[b.id] = [0, 0, 0]; });

    if (pose === 'a_pose') {
      presetMap['arm_l'] = [0, 0, -45];
      presetMap['arm_r'] = [0, 0, 45];
    } else if (pose === 'combat') {
      presetMap['arm_l'] = [35, 15, -20];
      presetMap['arm_r'] = [35, -15, 20];
      presetMap['knee_l'] = [25, 0, 0];
      presetMap['knee_r'] = [-15, 0, 0];
      presetMap['spine'] = [10, 0, 0];
    } else if (pose === 'sitting') {
      presetMap['hip_l'] = [85, 0, 0];
      presetMap['hip_r'] = [85, 0, 0];
      presetMap['knee_l'] = [-85, 0, 0];
      presetMap['knee_r'] = [-85, 0, 0];
      presetMap['arm_l'] = [20, 0, -15];
      presetMap['arm_r'] = [20, 0, 15];
    }

    setBones((prev) => prev.map((b) => ({ ...b, rot: presetMap[b.id] || [0, 0, 0] })));

    let appliedBoneCount = 0;
    if (activeModelObject) {
      Object.entries(presetMap).forEach(([boneId, rot]) => {
        const bone = findBoneInHierarchy(activeModelObject, boneId);
        if (bone) {
          applyBoneRotationDeg(bone, rot[0], rot[1], rot[2]);
          appliedBoneCount++;
        }
      });
    }
    invalidateViewportRender();
    if (appliedBoneCount > 0) toast.success(`Applied ${pose.replace('_', ' ').toUpperCase()} to ${appliedBoneCount} bones`);
    else toast.error('No compatible bones were found for this pose.');
  };

  const handleExportRig = async () => {
    if (exportLockRef.current) return;
    exportLockRef.current = true;
    dispatchExport({ type: 'start' });
    toast.info(hasSkinnedRig ? 'Exporting the current rig pose...' : 'Retrieving the saved rigged model...');
    try {
      if (activeModelObject && hasSkinnedRig) {
        // Clone the full skeleton hierarchy so the exported GLB captures the
        // pose visible at click time without exporting viewport-only helpers.
        const exportTarget = cloneSkeleton(activeModelObject);
        const removeNodes: THREE.Object3D[] = [];
        exportTarget.traverse((node) => {
          if (
            node.name === '__rigging_skeleton_helper' ||
            node.userData?.__isWireframeOverlay ||
            node.userData?.__isSeamLine
          ) {
            removeNodes.push(node);
            return;
          }
          if (node instanceof THREE.Mesh) {
            if (node.userData?.__hoverOriginalMaterial) {
              node.material = node.userData.__hoverOriginalMaterial;
            } else if (node.userData?.__originalMaterial) {
              node.material = node.userData.__originalMaterial;
            }
            if (node.userData?.__origPos instanceof THREE.Vector3) {
              node.position.copy(node.userData.__origPos);
            }
          }
        });
        removeNodes.forEach((node) => node.parent?.remove(node));
        exportTarget.updateMatrixWorld(true);

        const exporter = new GLTFExporter();
        const result = await exporter.parseAsync(exportTarget, { binary: true });
        if (!(result instanceof ArrayBuffer)) {
          throw new Error('The GLB exporter did not return binary model data.');
        }
        downloadBlob(
          new Blob([result], { type: 'model/gltf-binary' }),
          `${currentAsset?.name || 'rigged_model'}.glb`,
        );
        toast.success('Current rig pose exported (.glb)');
        return;
      }

      const riggedArtifactUrl = currentAsset?.artifacts?.rigged;
      if (!riggedArtifactUrl) {
        throw new Error('No rigged GLB artifact is saved. Run rigging first or select a rigged mesh.');
      }
      await downloadArtifact(
        riggedArtifactUrl,
        `${currentAsset?.name || 'rigged_mesh'}.glb`,
        'glb',
      );
      toast.success('Saved rigged model exported (.glb)');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Rigged model export failed.';
      dispatchExport({ type: 'failure', message });
      toast.error('Export failed', { description: message });
    } finally {
      dispatchExport({ type: 'finish' });
      exportLockRef.current = false;
    }
  };

  return (
    <div className="space-y-2 select-none text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Armature Inspector
          </span>
          {isRealRig && (
            <span className="text-[9px] font-mono font-semibold px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 flex items-center gap-0.5">
              <Sparkles className="w-2.5 h-2.5" />
              <span>Real Bones</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 bg-black/40 p-0.5 rounded-lg border border-white/[0.06]">
          {([ { label: 'Front', yaw: 0 }, { label: '3/4', yaw: 35 }, { label: 'Side', yaw: 90 } ] as const).map((view) => (
            <button
              key={view.label}
              type="button"
              onClick={() => setOrbitYaw(view.yaw)}
              className={`h-6 px-2 rounded text-[10px] font-semibold transition-all cursor-pointer ${
                orbitYaw === view.yaw ? 'bg-white text-black shadow-sm' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {view.label}
            </button>
          ))}
        </div>
      </div>

      <RealModelPreviewCanvas
        mode="rigging"
        selectedId={selectedBoneId}
        onHoverId={(id) => setHoveredPartId(id)}
        xrayBones={xrayMode}
        orbitYaw={orbitYaw}
        bones={bones}
      />

      {isRealRig && skinnedMeshCount === 0 && (
        <div role="status" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[10px] leading-relaxed text-amber-200">
          Skeleton bones were found, but no skinned mesh is bound to them. Pose edits will not deform the model; use a saved rig artifact or run Auto Rigging.
        </div>
      )}
      {!isRealRig && (
        <div role="status" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[10px] leading-relaxed text-amber-200">
          No skeleton is loaded. Bone editing and pose presets are disabled; load a rigged mesh to use the armature inspector.
        </div>
      )}
      {isRealRig && availableBones.length === 0 && (
        <div role="alert" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[10px] leading-relaxed text-amber-200">
          A skeleton was detected, but its bone names do not match the supported aliases. Pose controls are unavailable for this rig.
        </div>
      )}

      {/* Bone Rotation Sliders */}
      <div className="space-y-1.5 p-2 rounded-xl bg-[hsl(var(--surface-1))] border border-white/[0.08]">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="rigging-bone-select" className="flex items-center gap-1.5 min-w-0">
            <Bone className="w-3.5 h-3.5 text-[hsl(var(--primary))] flex-shrink-0" />
            <span className="text-xs font-semibold text-white truncate">Bone</span>
          </label>
          <select
            id="rigging-bone-select"
            value={availableBones.some((bone) => bone.id === selectedBoneId) ? selectedBoneId : availableBones[0]?.id || ''}
            onChange={(event) => setSelectedBoneId(event.target.value)}
            disabled={!hasSkinnedRig || availableBones.length === 0 || isExporting}
            className="max-w-[65%] min-w-0 rounded-md border border-white/[0.12] bg-[hsl(var(--surface-2))] px-2 py-1 text-[10px] text-white disabled:opacity-40"
          >
            {availableBones.map((bone) => <option key={bone.id} value={bone.id}>{bone.name}</option>)}
          </select>
          <button
            type="button"
            onClick={() => {
              handleRotationChange(0, 0);
              handleRotationChange(1, 0);
              handleRotationChange(2, 0);
              toast.info(`Reset rotation for ${selectedBone.name}`);
            }}
            disabled={availableBones.length === 0 || isExporting}
            className="text-[10px] text-zinc-400 hover:text-white flex items-center gap-1 cursor-pointer font-mono disabled:opacity-40 disabled:cursor-not-allowed"
            title="Reset bone rotation"
          >
            <RotateCw className="w-2.5 h-2.5" />
            <span>Reset</span>
          </button>
        </div>

        {([ { label: 'Pitch (X)', axis: 0 as const }, { label: 'Yaw (Y)', axis: 1 as const }, { label: 'Roll (Z)', axis: 2 as const } ]).map(({ label, axis }) => (
          <div key={label} className="space-y-0.5">
            <div className="flex justify-between text-[10px] font-mono text-zinc-400">
              <span>{label}</span>
              <span className="text-[hsl(var(--primary))] font-semibold">{selectedBone.rot[axis]}°</span>
            </div>
            <input
              type="range"
              min={-180}
              max={180}
              step={5}
              value={selectedBone.rot[axis]}
              disabled={availableBones.length === 0 || isExporting}
              onChange={(e) => handleRotationChange(axis, parseInt(e.target.value, 10))}
              className="w-full h-1 rounded-full appearance-none cursor-pointer bg-white/10 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-2.5 [&::-webkit-slider-thumb]:h-2.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[hsl(var(--primary))]"
            />
          </div>
        ))}
      </div>

      {/* Instant Pose Presets */}
      <div className="space-y-1">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 block px-0.5">
          Pose Presets
        </span>
        <div className="grid grid-cols-4 gap-1">
          {([ { id: 't_pose', label: 'T-Pose' }, { id: 'a_pose', label: 'A-Pose' }, { id: 'combat', label: 'Combat' }, { id: 'sitting', label: 'Sitting' } ] as const).map((pose) => (
            <button
              key={pose.id}
              type="button"
              onClick={() => applyPosePreset(pose.id)}
              disabled={availableBones.length === 0 || isExporting}
              className="h-7 rounded-lg text-xs font-semibold bg-black/30 hover:bg-white/[0.08] text-zinc-300 hover:text-white border border-white/[0.04] flex items-center justify-center transition-all cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>{pose.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Switches & Metrics */}
      <div className="space-y-1.5 p-2 rounded-xl bg-[hsl(var(--surface-1))] border border-white/[0.08]">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-zinc-200 font-medium">Symmetry Mirroring</span>
          <button
            type="button"
            role="switch"
            aria-checked={symmetrySnap}
            onClick={() => setSymmetrySnap(!symmetrySnap)}
            disabled={availableBones.length === 0 || isExporting}
            className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${symmetrySnap ? 'bg-[hsl(var(--primary))]' : 'bg-white/15'}`}
          >
            <div className={`w-3 h-3 rounded-full bg-white shadow-sm transition-transform ${symmetrySnap ? 'translate-x-3 bg-black' : 'translate-x-0'}`} />
          </button>
        </div>
        <div className="flex items-center justify-between border-t border-white/[0.04] pt-1.5">
          <span className="text-[11px] text-zinc-200 font-medium">X-Ray Bones Mode</span>
          <button
            type="button"
            role="switch"
            aria-checked={xrayMode}
            onClick={() => setXrayMode(!xrayMode)}
            disabled={!isRealRig || isExporting}
            className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${xrayMode ? 'bg-[hsl(var(--primary))]' : 'bg-white/15'}`}
          >
            <div className={`w-3 h-3 rounded-full bg-white shadow-sm transition-transform ${xrayMode ? 'translate-x-3 bg-black' : 'translate-x-0'}`} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <div className="p-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-white/[0.08] flex items-center justify-between">
          <span className="text-[10px] text-zinc-400">Total Bones</span>
          <span className="font-mono text-[11px] font-semibold text-white">{realBoneCount} Bones</span>
        </div>
        <div className="p-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-white/[0.08] flex items-center justify-between">
          <span className="text-[10px] text-zinc-400">Skinned Meshes</span>
          <span className="font-mono text-[11px] font-semibold text-white">{skinnedMeshCount}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={handleExportRig}
        disabled={isExporting || (!hasSkinnedRig && !currentAsset?.artifacts?.rigged)}
        title={hasSkinnedRig ? 'Export the current rig pose from the viewport' : 'Download the saved rigged model artifact'}
        className="w-full h-8 px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-[0.98]"
      >
        <Download className="w-3.5 h-3.5 text-[hsl(var(--primary))]" aria-hidden="true" />
        <span>{isExporting ? 'Exporting Rigged GLB...' : 'Export Rigged Model (.GLB)'}</span>
      </button>
      {exportError && (
        <div role="alert" aria-live="polite" className="text-[10px] text-rose-400">{exportError}</div>
      )}
    </div>
  );
};
