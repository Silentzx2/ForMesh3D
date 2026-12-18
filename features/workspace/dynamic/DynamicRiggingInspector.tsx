'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import * as THREE from 'three';
import { invalidateViewportRender } from '../Viewport/viewportEvents';
import { useWorkspaceExecution } from '../store/WorkspaceContext';
import { useViewerStore } from '@/stores/useViewerStore';
import { RealModelPreviewCanvas } from './RealModelPreviewCanvas';
import { CANONICAL_BONES, BoneJoint, findBoneInHierarchy, applyBoneRotationDeg } from './rigBones';
import {
  Bone,
  ChevronDown,
  RotateCw,
  Sparkles,
} from '@/components/icons/hugeicons-components';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { toast } from "@/components/motion/animated-toast-stack";

export const DynamicRiggingInspector: React.FC = () => {
  const { setHoveredPartId } = useWorkspaceExecution();
  const activeModelObject = useViewerStore((s) => s.activeModelObject);
  const [bones, setBones] = useState<BoneJoint[]>(CANONICAL_BONES);
  const [selectedBoneId, setSelectedBoneId] = useState<string>('arm_l');
  const [orbitYaw, setOrbitYaw] = useState<number>(0);
  const [symmetrySnap, setSymmetrySnap] = useState<boolean>(true);
  const [xrayMode, setXrayMode] = useState<boolean>(true);
  const [boneDropdownOpen, setBoneDropdownOpen] = useState(false);
  const boneDropdownRef = useRef<HTMLDivElement | null>(null);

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

  // Pose editing needs both a mapped bone and a skinned mesh to actually deform.
  const rigControlsDisabled = !hasSkinnedRig || availableBones.length === 0;

  // Close the bone dropdown on any outside click.
  useEffect(() => {
    if (!boneDropdownOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!boneDropdownRef.current?.contains(event.target as Node)) setBoneDropdownOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [boneDropdownOpen]);

  useEffect(() => {
    setBoneDropdownOpen(false);
    const syncedBones = CANONICAL_BONES.map((bone) => {
      const target = activeModelObject ? findBoneInHierarchy(activeModelObject, bone.id) : null;
      if (!target) return bone;

      // Preserve the rig's captured rest pose and expose the current edit offset in the UI.
      const rest = (target.userData.__restRot as [number, number, number] | undefined) || [
        target.rotation.x,
        target.rotation.y,
        target.rotation.z,
      ];
      if (!target.userData.__restRot) target.userData.__restRot = rest;
      return {
        ...bone,
        rot: [
          Math.round(THREE.MathUtils.radToDeg(target.rotation.x - rest[0])),
          Math.round(THREE.MathUtils.radToDeg(target.rotation.y - rest[1])),
          Math.round(THREE.MathUtils.radToDeg(target.rotation.z - rest[2])),
        ] as [number, number, number],
      };
    });
    setBones(syncedBones);
    const firstAvailable = syncedBones.find((bone) =>
      activeModelObject ? Boolean(findBoneInHierarchy(activeModelObject, bone.id)) : false
    );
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
  const activeBoneId = selectedBone.id;

  const handleRotationChange = (axis: 0 | 1 | 2, val: number) => {
    if (!hasSkinnedRig || !availableBones.some((bone) => bone.id === activeBoneId)) return;
    setBones((prev) =>
      prev.map((b) => {
        if (b.id === activeBoneId) {
          const newRot: [number, number, number] = [...b.rot];
          newRot[axis] = val;
          return { ...b, rot: newRot };
        }
        if (symmetrySnap) {
          if (activeBoneId.endsWith('_l') && b.id === activeBoneId.replace('_l', '_r')) {
            const mirrored: [number, number, number] = [...b.rot];
            mirrored[axis] = axis === 1 ? -val : val;
            return { ...b, rot: mirrored };
          }
          if (activeBoneId.endsWith('_r') && b.id === activeBoneId.replace('_r', '_l')) {
            const mirrored: [number, number, number] = [...b.rot];
            mirrored[axis] = axis === 1 ? -val : val;
            return { ...b, rot: mirrored };
          }
        }
        return b;
      })
    );

    if (activeModelObject) {
      const target = findBoneInHierarchy(activeModelObject, activeBoneId);
      if (target) {
        const current = bones.find((b) => b.id === activeBoneId)?.rot || [0, 0, 0];
        const next: [number, number, number] = [...current];
        next[axis] = val;
        applyBoneRotationDeg(target, next[0], next[1], next[2]);
      }
      if (symmetrySnap) {
        const oppId = activeBoneId.endsWith('_l')
          ? activeBoneId.replace('_l', '_r')
          : activeBoneId.endsWith('_r')
          ? activeBoneId.replace('_r', '_l')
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

  const resetSelectedBone = () => {
    if (!hasSkinnedRig || !activeModelObject) return;
    const oppositeId = activeBoneId.endsWith('_l')
      ? activeBoneId.replace('_l', '_r')
      : activeBoneId.endsWith('_r')
      ? activeBoneId.replace('_r', '_l')
      : null;
    setBones((prev) => prev.map((bone) =>
      bone.id === activeBoneId || (symmetrySnap && oppositeId && bone.id === oppositeId)
        ? { ...bone, rot: [0, 0, 0] as [number, number, number] }
        : bone,
    ));
    const selectedTarget = findBoneInHierarchy(activeModelObject, activeBoneId);
    if (selectedTarget) applyBoneRotationDeg(selectedTarget, 0, 0, 0);
    if (symmetrySnap && oppositeId) {
      const oppositeTarget = findBoneInHierarchy(activeModelObject, oppositeId);
      if (oppositeTarget) applyBoneRotationDeg(oppositeTarget, 0, 0, 0);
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


  return (
    <div className="space-y-2 select-none text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            Armature Inspector
          </span>
          {isRealRig && (
            <span className="text-[9px] font-mono font-semibold px-1.5 py-0.2 rounded bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))] border border-[hsl(var(--status-success))]/25 flex items-center gap-0.5">
              <Sparkles className="w-2.5 h-2.5" />
              <span>Real Bones</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 bg-black/40 p-0.5 rounded-lg border border-border">
          {([ { label: 'Front', yaw: 0 }, { label: '3/4', yaw: 35 }, { label: 'Side', yaw: 90 } ] as const).map((view) => (
            <button
              key={view.label}
              type="button"
              onClick={() => setOrbitYaw(view.yaw)}
              className={`h-6 px-2 rounded text-[10px] font-semibold transition-[color,background-color,border-color,opacity,transform,box-shadow] cursor-pointer ${
                orbitYaw === view.yaw ? 'bg-white text-black shadow-sm' : 'text-[hsl(var(--muted-foreground))] hover:text-white'
              }`}
            >
              {view.label}
            </button>
          ))}
        </div>
      </div>

      <RealModelPreviewCanvas
        mode="rigging"
        onHoverId={(id) => setHoveredPartId(id)}
        xrayBones={xrayMode}
        orbitYaw={orbitYaw}
        bones={bones}
      />

      {isRealRig && skinnedMeshCount === 0 && (
        <div role="status" className="rounded-lg border border-[hsl(var(--status-warning))]/25 bg-[hsl(var(--status-warning))]/10 px-2.5 py-2 text-[10px] leading-relaxed text-[hsl(var(--status-warning))]">
          Skeleton bones were found, but no skinned mesh is bound to them. Pose edits will not deform the model; use a saved rig artifact or run Auto Rigging.
        </div>
      )}
      {!isRealRig && (
        <div role="status" className="rounded-lg border border-[hsl(var(--status-warning))]/25 bg-[hsl(var(--status-warning))]/10 px-2.5 py-2 text-[10px] leading-relaxed text-[hsl(var(--status-warning))]">
          No skeleton is loaded in the viewport. Bone editing and pose presets are disabled.
        </div>
      )}
      {isRealRig && availableBones.length === 0 && (
        <div role="alert" className="rounded-lg border border-[hsl(var(--status-warning))]/25 bg-[hsl(var(--status-warning))]/10 px-2.5 py-2 text-[10px] leading-relaxed text-[hsl(var(--status-warning))]">
          A skeleton was detected, but its bone names do not match the supported aliases. Pose controls are unavailable for this rig.
        </div>
      )}

      {/* Bone Rotation Sliders */}
      <div className="space-y-1.5 p-2 rounded-xl bg-[hsl(var(--surface-1))] border border-border">
        <div className="flex items-center justify-between gap-2">
          <label id="rigging-bone-select-label" className="flex items-center gap-1.5 min-w-0">
            <Bone className="w-3.5 h-3.5 text-[hsl(var(--primary))] flex-shrink-0" />
            <span className="text-xs font-semibold text-white truncate">Bone</span>
          </label>
          <div ref={boneDropdownRef} className="relative max-w-[65%] min-w-0">
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={boneDropdownOpen}
              aria-labelledby="rigging-bone-select-label"
              aria-label="Select bone"
              onClick={() => setBoneDropdownOpen((prev) => !prev)}
              disabled={rigControlsDisabled}
              className="w-full h-7 px-2 rounded-md border border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] hover:bg-[hsl(var(--surface-1))] hover:border-[hsl(var(--primary))]/45 flex items-center justify-between gap-1 text-[10px] text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span className="truncate">{selectedBone.name}</span>
              <ChevronDown
                className={`w-3 h-3 text-[hsl(var(--muted-foreground))] flex-shrink-0 transition-transform ${boneDropdownOpen ? 'rotate-180' : ''}`}
              />
            </button>
            {boneDropdownOpen && !rigControlsDisabled && (
              <div
                role="listbox"
                aria-labelledby="rigging-bone-select-label"
                className="absolute top-full mt-1 right-0 w-48 rounded-xl bg-[hsl(var(--surface-2))] border border-border shadow-2xl p-1 z-40 space-y-0.5 max-h-52 overflow-y-auto"
              >
                {availableBones.map((bone) => (
                  <button
                    key={bone.id}
                    type="button"
                    role="option"
                    aria-selected={selectedBone.id === bone.id}
                    onClick={() => {
                      setSelectedBoneId(bone.id);
                      setBoneDropdownOpen(false);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[10px] transition-colors cursor-pointer truncate ${
                      selectedBone.id === bone.id
                        ? 'bg-[hsl(var(--foreground))] text-[hsl(var(--background))] font-semibold'
                        : 'text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))]'
                    }`}
                  >
                    {bone.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              resetSelectedBone();
              toast.info(`Reset rotation for ${selectedBone.name}`);
            }}
            disabled={rigControlsDisabled}
            className="text-[10px] text-[hsl(var(--muted-foreground))] hover:text-white flex items-center gap-1 cursor-pointer font-mono disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <SimpleTooltip label="Reset bone rotation">
              <RotateCw className="w-2.5 h-2.5" />
              <span>Reset</span>
            </SimpleTooltip>
          </button>
        </div>

        {([ { label: 'Pitch (X)', axis: 0 as const }, { label: 'Yaw (Y)', axis: 1 as const }, { label: 'Roll (Z)', axis: 2 as const } ]).map(({ label, axis }) => (
          <div key={label} className="space-y-0.5">
            <div className="flex justify-between text-[10px] font-mono text-[hsl(var(--muted-foreground))]">
              <span>{label}</span>
              <span className="text-[hsl(var(--primary))] font-semibold">{selectedBone.rot[axis]}°</span>
            </div>
            <input
              type="range"
              min={-180}
              max={180}
              step={5}
              value={selectedBone.rot[axis]}
              disabled={rigControlsDisabled}
              onChange={(e) => handleRotationChange(axis, parseInt(e.target.value, 10))}
              className="w-full h-1 rounded-full appearance-none cursor-pointer bg-[hsl(var(--surface-2))] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-2.5 [&::-webkit-slider-thumb]:h-2.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[hsl(var(--primary))]"
            />
          </div>
        ))}
      </div>

      {/* Instant Pose Presets */}
      <div className="space-y-1">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] block px-0.5">
          Pose Presets
        </span>
        <div className="grid grid-cols-4 gap-1">
          {([ { id: 't_pose', label: 'T-Pose' }, { id: 'a_pose', label: 'A-Pose' }, { id: 'combat', label: 'Combat' }, { id: 'sitting', label: 'Sitting' } ] as const).map((pose) => (
            <button
              key={pose.id}
              type="button"
              onClick={() => applyPosePreset(pose.id)}
              disabled={rigControlsDisabled}
              className="h-7 rounded-lg text-xs font-semibold bg-black/30 hover:bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white border border-border flex items-center justify-center transition-[color,background-color,border-color,opacity,transform,box-shadow] cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>{pose.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Switches & Metrics */}
      <div className="space-y-1.5 p-2 rounded-xl bg-[hsl(var(--surface-1))] border border-border">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">Symmetry Mirroring</span>
          <button
            type="button"
            role="switch"
            aria-checked={symmetrySnap}
            onClick={() => setSymmetrySnap(!symmetrySnap)}
            disabled={rigControlsDisabled}
            className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${symmetrySnap ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'}`}
          >
            <div className={`w-3 h-3 rounded-full shadow-sm transition-transform ${symmetrySnap ? 'translate-x-3 bg-black' : 'translate-x-0 bg-white'}`} />
          </button>
        </div>
        <div className="flex items-center justify-between border-t border-border pt-1.5">
          <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">X-Ray Bones Mode</span>
          <button
            type="button"
            role="switch"
            aria-checked={xrayMode}
            onClick={() => setXrayMode(!xrayMode)}
            disabled={!isRealRig}
            className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${xrayMode ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'}`}
          >
            <div className={`w-3 h-3 rounded-full shadow-sm transition-transform ${xrayMode ? 'translate-x-3 bg-black' : 'translate-x-0 bg-white'}`} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <div className="p-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-border flex items-center justify-between">
          <span className="text-[10px] text-[hsl(var(--muted-foreground))]">Total Bones</span>
          <span className="font-mono text-[11px] font-semibold text-white">{realBoneCount} Bones</span>
        </div>
        <div className="p-1.5 rounded-lg bg-[hsl(var(--surface-1))] border border-border flex items-center justify-between">
          <span className="text-[10px] text-[hsl(var(--muted-foreground))]">Skinned Meshes</span>
          <span className="font-mono text-[11px] font-semibold text-white">{skinnedMeshCount}</span>
        </div>
      </div>


    </div>
  );
};
