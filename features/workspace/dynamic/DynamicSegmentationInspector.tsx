'use client';

import React, { useState, useMemo, useCallback } from 'react';
import * as THREE from 'three';
import { invalidateViewportRender } from '../Viewport/viewportEvents';
import { useWorkspaceExecution } from '../store/WorkspaceContext';
import { useViewerStore } from '@/stores/useViewerStore';
import { RealModelPreviewCanvas } from './RealModelPreviewCanvas';
import {
  Scissors,
  Eye,
  EyeOff,
  Sparkles,
} from '@/components/icons/hugeicons-components';
import { toast } from "@/components/motion/animated-toast-stack";

interface SegmentPart {
  id: string;
  name: string;
  color: string;
  faces: number;
  trianglePercent: number;
  visible: boolean;
}

const PART_PALETTE = [
  'var(--seg-part-1)', // Blue (Head)
  'var(--seg-part-2)', // Green (Torso)
  'var(--seg-part-3)', // Amber (Left Arm)
  'var(--seg-part-4)', // Red (Right Arm)
  'var(--seg-part-5)', // Purple (Left Leg)
  'var(--seg-part-6)', // Pink (Right Leg)
  'var(--seg-part-7)', // Cyan (Weapon/Prop)
  'var(--seg-part-8)', // Orange (Backpack/Gear)
];


export const DynamicSegmentationInspector: React.FC = () => {
  const { setHoveredPartId } = useWorkspaceExecution();
  const activeModelObject = useViewerStore((s) => s.activeModelObject);
  const [highlightBoundaries, setHighlightBoundaries] = useState(false);
  const [colorizeViewport, setColorizeViewport] = useState(true);
  const [selectedPartId, setSelectedPartId] = useState<string | null>('p1');
  const [viewAngle, setViewAngle] = useState<'front' | 'ortho' | 'side'>('ortho');

  // Extract REAL submesh parts from loaded model
  const { realParts, isRealModelData } = useMemo(() => {
    if (!activeModelObject) return { realParts: null, isRealModelData: false };

    const childMeshes: THREE.Mesh[] = [];
    activeModelObject.traverse((c) => {
      if (c instanceof THREE.Mesh && c.geometry && !c.userData?.__isWireframeOverlay) {
        childMeshes.push(c);
      }
    });

    if (childMeshes.length === 0) return { realParts: null, isRealModelData: false };

    let totalFaces = 0;
    childMeshes.forEach((m) => {
      const count = m.geometry.index ? m.geometry.index.count / 3 : m.geometry.attributes.position.count / 3;
      totalFaces += count;
    });

    const computed = childMeshes.map((m, idx) => {
      const count = m.geometry.index ? m.geometry.index.count / 3 : m.geometry.attributes.position.count / 3;
      const trianglePercent = Math.round((count / Math.max(1, totalFaces)) * 1000) / 10;
      return {
        id: `p${idx + 1}`,
        name: m.name ? m.name.replace(/_/g, ' ') : `Part ${idx + 1}`,
        color: PART_PALETTE[idx % PART_PALETTE.length],
        faces: Math.round(count),
        trianglePercent,
        visible: m.visible,
      };
    });

    return { realParts: computed, isRealModelData: true };
  }, [activeModelObject]);

  const [parts, setParts] = useState<SegmentPart[]>([]);
  const [explodeAmount, setExplodeAmount] = useState(0);

  React.useEffect(() => {
    setExplodeAmount(0);
    if (realParts && realParts.length > 0) {
      setParts(realParts);
      setSelectedPartId(realParts[0]?.id || null);
    } else {
      setParts([]);
      setSelectedPartId(null);
    }
  }, [realParts]);

  React.useEffect(() => {
    if (!activeModelObject) return;
    const meshes: THREE.Mesh[] = [];
    activeModelObject.traverse((c) => {
      if (c instanceof THREE.Mesh && c.geometry && !c.userData?.__isWireframeOverlay) {
        meshes.push(c);
      }
    });
    if (meshes.length < 2) return;

    // Cache each part's original local position and explode direction once (in activeModelObject local space)
    // so MeshViewer world scaling never distorts offsets and dragging the slider never drifts.
    if (!activeModelObject.userData.__explodeInitialized) {
      const localModelBox = new THREE.Box3();
      const partLocalCenters: THREE.Vector3[] = [];
      meshes.forEach((m) => {
        if (!m.userData.__origPos) {
          m.userData.__origPos = m.position.clone();
        }
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        const box = (m.geometry.boundingBox ? m.geometry.boundingBox.clone() : new THREE.Box3());
        const center = box.getCenter(new THREE.Vector3()).add(m.userData.__origPos as THREE.Vector3);
        partLocalCenters.push(center);
        box.translate(m.userData.__origPos as THREE.Vector3);
        localModelBox.union(box);
      });
      const localCenter = localModelBox.getCenter(new THREE.Vector3());
      const localRadius = Math.max(1e-4, localModelBox.getSize(new THREE.Vector3()).length() * 0.35);
      meshes.forEach((m, idx) => {
        const dir = partLocalCenters[idx].clone().sub(localCenter);
        if (dir.lengthSq() < 1e-8) {
          const angle = (idx / meshes.length) * Math.PI * 2;
          dir.set(Math.cos(angle), 0.35, Math.sin(angle));
        }
        m.userData.__explodeDir = dir.normalize();
      });
      activeModelObject.userData.__explodeRadius = localRadius;
      activeModelObject.userData.__explodeInitialized = true;
    }

    const radius = (activeModelObject.userData.__explodeRadius as number) || 1;
    meshes.forEach((m) => {
      const orig = (m.userData.__origPos as THREE.Vector3) || new THREE.Vector3();
      if (explodeAmount === 0) {
        m.position.copy(orig);
      } else {
        const dir = (m.userData.__explodeDir as THREE.Vector3) || new THREE.Vector3(0, 1, 0);
        m.position.copy(orig).addScaledVector(dir, (explodeAmount / 100) * radius);
      }
      m.updateMatrixWorld(true);
    });
    invalidateViewportRender();

    // Restore this model's original part positions when the slider effect reruns,
    // the active model changes, or the inspector unmounts.
    return () => {
      meshes.forEach((mesh) => {
        const original = mesh.userData.__origPos as THREE.Vector3 | undefined;
        if (original) {
          mesh.position.copy(original);
          mesh.updateMatrixWorld(true);
        }
      });
      invalidateViewportRender();
    };
  }, [activeModelObject, explodeAmount]);

  const totalFaces = useMemo(() => parts.reduce((acc, p) => acc + p.faces, 0), [parts]);
  const visibleCount = useMemo(() => parts.filter((p) => p.visible).length, [parts]);

  const handleSelectId = useCallback((id: string) => {
    setSelectedPartId(id);
    const p = parts.find((x) => x.id === id);
    if (p) toast.info(`Selected Part: ${p.name}`);
  }, [parts]);

  const handleHoverId = useCallback((id: string | null) => {
    setHoveredPartId(id);
  }, [setHoveredPartId]);

  // Toggle visibility of individual part and update activeModelObject mesh in Three.js scene
  const togglePartVisibility = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const partIndex = parts.findIndex((part) => part.id === id);
    const part = parts[partIndex];
    if (!part) return;
    const nextVis = !part.visible;

    if (activeModelObject) {
      let meshIdx = 0;
      activeModelObject.traverse((node) => {
        if (node instanceof THREE.Mesh && !node.userData?.__isWireframeOverlay) {
          if (meshIdx === partIndex || node.name === part.name) {
            node.visible = nextVis;
          }
          meshIdx++;
        }
      });
    }

    setParts((prev) => prev.map((item) => item.id === id ? { ...item, visible: nextVis } : item));
    invalidateViewportRender();
  };

  const toggleAllVisibility = () => {
    const allVisible = visibleCount === parts.length;
    const nextVis = !allVisible;
    setParts((prev) => prev.map((p) => ({ ...p, visible: nextVis })));
    if (activeModelObject) {
      activeModelObject.traverse((node) => {
        if (node instanceof THREE.Mesh && !node.userData?.__isWireframeOverlay) {
          node.visible = nextVis;
        }
      });
      invalidateViewportRender();
    }
    toast.info(allVisible ? 'Hidden all parts' : 'Showing all parts');
  };


  return (
    <div className="space-y-2 select-none text-xs">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            Segmented Mesh
          </span>
          {isRealModelData && (
            <span className="text-[9px] font-mono font-semibold px-1.5 py-0.2 rounded bg-[hsl(var(--status-success))]/15 text-[hsl(var(--status-success))] border border-[hsl(var(--status-success))]/25 flex items-center gap-0.5">
              <Sparkles className="w-2.5 h-2.5" />
              <span>Real Mesh</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 bg-black/40 p-0.5 rounded-lg border border-border">
          {(['ortho', 'front', 'side'] as const).map((angle) => (
            <button
              key={angle}
              type="button"
              onClick={() => setViewAngle(angle)}
              className={`h-6 px-2 rounded text-[10px] font-semibold transition-[color,background-color,border-color,opacity,transform,box-shadow,width] capitalize cursor-pointer ${
                viewAngle === angle ? 'bg-white text-black shadow-sm' : 'text-[hsl(var(--muted-foreground))] hover:text-white'
              }`}
            >
              {angle}
            </button>
          ))}
        </div>
      </div>

      {/* Real 3D Segmented Mesh Canvas */}
      <RealModelPreviewCanvas
        mode="segmentation"
        selectedId={selectedPartId}
        onSelectId={handleSelectId}
        onHoverId={handleHoverId}
        parts={parts}
        highlightBoundaries={highlightBoundaries}
        colorizeViewport={colorizeViewport}
        viewAngle={viewAngle}
      />

      {/* Parts Proportion Ribbon */}
      <div className="p-2 rounded-xl bg-black/40 border border-border space-y-1.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Scissors className="w-3.5 h-3.5 text-[hsl(var(--primary))]" aria-hidden="true" />
            <span className="text-xs font-semibold text-white">Triangle Distribution</span>
          </div>
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[hsl(var(--primary))]/15 text-[hsl(var(--primary))] font-mono font-semibold border border-[hsl(var(--primary))]/30">
            {parts.length} Parts
          </span>
        </div>
        <div className="h-1.5 w-full rounded-full overflow-hidden flex bg-[hsl(var(--surface-1))] border border-border">
          {parts.map((p) => (
            <div
              key={p.id}
              style={{
                width: `${p.trianglePercent}%`,
                backgroundColor: p.visible ? p.color : 'var(--overlay-white-10)',
              }}
              className={`h-full transition-[color,background-color,border-color,opacity,transform,box-shadow,width] duration-150 ${selectedPartId === p.id ? 'ring-1 ring-white' : ''}`}
            />
          ))}
        </div>
        <div className="flex justify-between text-[10px] font-mono text-[hsl(var(--muted-foreground))]">
          <span>{totalFaces.toLocaleString()} tris</span>
          <span>{visibleCount}/{parts.length} Active</span>
        </div>
      </div>

      {/* Explode / Separate Parts Slider */}
      {parts.length > 1 && (
        <div className="p-2 rounded-lg bg-[hsl(var(--surface-0))] border border-border space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[hsl(var(--muted-foreground))] font-semibold uppercase tracking-wider">Explode Parts</span>
            <span className="font-mono text-[hsl(var(--primary))]">{explodeAmount}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={explodeAmount}
            onChange={(e) => setExplodeAmount(Number(e.target.value))}
            aria-label="Explode Parts"
            className="w-full h-1.5 accent-[hsl(var(--primary))] cursor-pointer"
          />
        </div>
      )}

      {/* Part Hierarchy List */}
      <div className="space-y-1">
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
            Part Hierarchy
          </span>
          <div className="flex items-center gap-2">
            {selectedPartId && parts.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  setParts((prev) => prev.map((p) => ({ ...p, visible: p.id === selectedPartId })));
                  if (activeModelObject) {
                    const idx = parts.findIndex((p) => p.id === selectedPartId);
                    let mIdx = 0;
                    activeModelObject.traverse((n) => {
                      if (n instanceof THREE.Mesh && !n.userData?.__isWireframeOverlay) {
                        n.visible = mIdx === idx;
                        mIdx++;
                      }
                    });
                    invalidateViewportRender();
                  }
                }}
                className="text-[10px] text-[hsl(var(--muted-foreground))] hover:text-white cursor-pointer font-semibold"
              >
                Isolate
              </button>
            )}
            <button
              type="button"
              onClick={toggleAllVisibility}
              className="text-[10px] text-[hsl(var(--primary))] hover:underline cursor-pointer font-semibold"
            >
              {visibleCount === parts.length ? 'Hide All' : 'Show All'}
            </button>
          </div>
        </div>

        <div className="space-y-1 max-h-[200px] overflow-y-auto pr-0.5">
          {parts.map((part) => {
            const isSelected = selectedPartId === part.id;
            return (
              <div
                key={part.id}
                onClick={() => setSelectedPartId(isSelected ? null : part.id)}
                className={`p-1.5 rounded-lg border flex items-center justify-between transition-[color,background-color,border-color,opacity,transform,box-shadow,width] cursor-pointer ${
                  isSelected
                    ? 'bg-[hsl(var(--surface-1))] border-[hsl(var(--primary))] text-white'
                    : 'bg-[hsl(var(--surface-1))] border-border hover:border-border text-[hsl(var(--muted-foreground))]'
                } ${!part.visible ? 'opacity-40' : ''}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: part.color }}
                  />
                  <div className="min-w-0">
                    <span className="text-xs font-semibold block truncate leading-tight text-white">
                      {part.name}
                    </span>
                    <span className="text-[9px] font-mono text-[hsl(var(--muted-foreground))] block">
                      {part.faces.toLocaleString()} tris · {part.trianglePercent}%
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => togglePartVisibility(part.id, e)}
                  className="p-1 rounded hover:bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:text-white transition-colors cursor-pointer"
                  aria-label={part.visible ? 'Hide Part' : 'Show Part'}
                >
                  {part.visible ? <Eye className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" /> : <EyeOff className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" />}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Viewport Sync Controls */}
      <div className="space-y-1.5 p-2 rounded-xl bg-[hsl(var(--surface-1))] border border-border">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">Highlight Part Seams</span>
          <button
            type="button"
            role="switch"
            aria-checked={highlightBoundaries}
            onClick={() => setHighlightBoundaries(!highlightBoundaries)}
            className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${highlightBoundaries ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'}`}
          >
            <div className={`w-3 h-3 rounded-full shadow-sm transition-transform ${highlightBoundaries ? 'translate-x-3 bg-black' : 'translate-x-0 bg-white'}`} />
          </button>
        </div>
        <div className="flex items-center justify-between border-t border-border pt-1.5">
          <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">Colorize Viewport</span>
          <button
            type="button"
            role="switch"
            aria-checked={colorizeViewport}
            onClick={() => setColorizeViewport(!colorizeViewport)}
            className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${colorizeViewport ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-[hsl(var(--surface-4))]'}`}
          >
            <div className={`w-3 h-3 rounded-full shadow-sm transition-transform ${colorizeViewport ? 'translate-x-3 bg-black' : 'translate-x-0 bg-white'}`} />
          </button>
        </div>
      </div>


    </div>
  );
};
