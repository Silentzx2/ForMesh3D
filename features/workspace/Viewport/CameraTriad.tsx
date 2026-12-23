'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Quaternion, Vector3 } from 'three';
import { useViewerStore } from '@/stores/useViewerStore';
import {
  VIEWPORT_EVENTS,
  dispatchMeshOrientation,
  dispatchOrbitCameraDelta,
  type MeshOrientationAxis,
} from './viewportEvents';

interface AxisPole {
  id: string;
  label: string;
  ariaLabel: string;
  axis: MeshOrientationAxis;
  dir: [number, number, number];
  color: string;
  isPositive: boolean;
}

const AXIS_POLES: readonly AxisPole[] = [
  { id: 'px', label: 'X', ariaLabel: 'Orient mesh with positive X facing the current view', axis: 'positive-x', dir: [1, 0, 0], color: 'var(--axis-x)', isPositive: true },
  { id: 'nx', label: '-X', ariaLabel: 'Orient mesh with negative X facing the current view', axis: 'negative-x', dir: [-1, 0, 0], color: 'var(--axis-x)', isPositive: false },
  { id: 'py', label: 'Y', ariaLabel: 'Orient mesh with positive Y facing the current view', axis: 'positive-y', dir: [0, 1, 0], color: 'var(--axis-y)', isPositive: true },
  { id: 'ny', label: '-Y', ariaLabel: 'Orient mesh with negative Y facing the current view', axis: 'negative-y', dir: [0, -1, 0], color: 'var(--axis-y)', isPositive: false },
  { id: 'pz', label: 'Z', ariaLabel: 'Orient mesh with positive Z facing the current view', axis: 'positive-z', dir: [0, 0, 1], color: 'var(--axis-z)', isPositive: true },
  { id: 'nz', label: '-Z', ariaLabel: 'Orient mesh with negative Z facing the current view', axis: 'negative-z', dir: [0, 0, -1], color: 'var(--axis-z)', isPositive: false },
];

const SIZE = 72;
const CENTER = SIZE / 2;
const RADIUS = 23;
const Y_AXIS = new Vector3(0, 1, 0);
const X_AXIS = new Vector3(1, 0, 0);
const Z_AXIS = new Vector3(0, 0, 1);

const INITIAL_POSITIONS: Record<string, { x: number; y: number; z: number }> = {
  px: { x: 54, y: 43, z: 0.2 },
  nx: { x: 18, y: 29, z: -0.2 },
  py: { x: 36, y: 13, z: 0.3 },
  ny: { x: 36, y: 59, z: -0.3 },
  pz: { x: 18, y: 43, z: 0.5 },
  nz: { x: 54, y: 29, z: -0.5 },
};

interface CameraTriadProps {
  /** Drive the gizmo locally when no MeshViewer is mounted (e.g. the Agent output stage). */
  standalone?: boolean;
}

/**
 * Live-synced, smooth & interactive XYZ axis controller.
 * Keeps the crisp original triad styling while smoothly slerping with the MeshViewer camera.
 */
export const CameraTriad: React.FC<CameraTriadProps> = ({ standalone = false }) => {
  const meshOrientationAxis = useViewerStore((state) => state.meshOrientationAxis);
  const [standaloneAxis, setStandaloneAxis] = useState<MeshOrientationAxis | null>(null);
  const activeAxis = standalone ? standaloneAxis : meshOrientationAxis;
  const lineRefs = useRef<Record<string, SVGLineElement | null>>({});
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const applyProjectionRef = useRef<((q: Quaternion) => void) | null>(null);
  const targetQuatRef = useRef(new Quaternion(-0.18, 0.36, 0.07, 0.91).normalize());
  const currentQuatRef = useRef(new Quaternion(-0.18, 0.36, 0.07, 0.91).normalize());
  const rafRef = useRef<number | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const lastPosRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const tmpInv = new Quaternion();
    const tmpVec = new Vector3();

    const applyProjection = (q: Quaternion) => {
      tmpInv.copy(q).invert();
      for (const pole of AXIS_POLES) {
        tmpVec.set(pole.dir[0], pole.dir[1], pole.dir[2]).applyQuaternion(tmpInv);
        const x = CENTER + tmpVec.x * RADIUS;
        const y = CENTER - tmpVec.y * RADIUS;
        const z = tmpVec.z;

        const depthRatio = (z + 1) * 0.5;
        const depthOpacity = 0.48 + 0.52 * depthRatio;
        const depthScale = 0.9 + 0.14 * depthRatio;

        const line = lineRefs.current[pole.id];
        if (line) {
          line.setAttribute('x2', x.toFixed(2));
          line.setAttribute('y2', y.toFixed(2));
          line.style.opacity = depthOpacity.toFixed(2);
        }
        const btn = buttonRefs.current[pole.id];
        if (btn) {
          btn.style.left = `${x.toFixed(2)}px`;
          btn.style.top = `${y.toFixed(2)}px`;
          btn.style.zIndex = String(Math.round((z + 1) * 10));
          btn.style.opacity = depthOpacity.toFixed(2);
          btn.style.transform = `translate(-50%, -50%) scale(${depthScale.toFixed(3)})`;
        }
      }
    };

    applyProjectionRef.current = applyProjection;
    const tick = () => {
      rafRef.current = null;
      const cur = currentQuatRef.current;
      const tgt = targetQuatRef.current;
      if (cur.angleTo(tgt) > 0.001) {
        cur.slerp(tgt, 0.38);
        applyProjection(cur);
        rafRef.current = requestAnimationFrame(tick);
      } else {
        cur.copy(tgt);
        applyProjection(cur);
      }
    };

    const onQuatSync = (e: CustomEvent<[number, number, number, number]>) => {
      if (!Array.isArray(e.detail) || e.detail.length !== 4) return;
      targetQuatRef.current.set(e.detail[0], e.detail[1], e.detail[2], e.detail[3]).normalize();
      currentQuatRef.current.copy(targetQuatRef.current);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      applyProjection(currentQuatRef.current);
    };

    applyProjection(currentQuatRef.current);
    window.addEventListener(VIEWPORT_EVENTS.CAMERA_QUATERNION_SYNC, onQuatSync as EventListener);
    return () => {
      applyProjectionRef.current = null;
      window.removeEventListener(VIEWPORT_EVENTS.CAMERA_QUATERNION_SYNC, onQuatSync as EventListener);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = { x: e.clientX, y: e.clientY, moved: false };
    lastPosRef.current = { x: e.clientX, y: e.clientY };
    suppressClickRef.current = false;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!lastPosRef.current || !dragStartRef.current) return;
    const dx = e.clientX - lastPosRef.current.x;
    const dy = e.clientY - lastPosRef.current.y;
    lastPosRef.current = { x: e.clientX, y: e.clientY };

    const totalDist = Math.hypot(e.clientX - dragStartRef.current.x, e.clientY - dragStartRef.current.y);
    if (totalDist > 4) {
      dragStartRef.current.moved = true;
      suppressClickRef.current = true;
    }

    if (dragStartRef.current.moved && (dx !== 0 || dy !== 0)) {
      dispatchOrbitCameraDelta(dx, dy);
      if (standalone) {
        // No MeshViewer mounted: orbit the gizmo itself so the control still responds.
        const yaw = new Quaternion().setFromAxisAngle(Y_AXIS, dx * 0.012);
        const pitch = new Quaternion().setFromAxisAngle(X_AXIS, dy * 0.012);
        currentQuatRef.current.premultiply(yaw).premultiply(pitch).normalize();
        targetQuatRef.current.copy(currentQuatRef.current);
        applyProjectionRef.current?.(currentQuatRef.current);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStartRef.current = null;
    lastPosRef.current = null;
    if (suppressClickRef.current) {
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 40);
    }
  };

  return (
    <div
      role="group"
      aria-label="Mesh orientation XYZ controls"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className="relative w-[72px] h-[72px] shrink-0 rounded-full select-none touch-none cursor-grab active:cursor-grabbing transition-colors duration-150 hover:bg-[hsl(var(--surface-2))]"
    >
      <svg
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="absolute inset-0 pointer-events-none"
        aria-hidden="true"
      >
        {AXIS_POLES.filter((pole) => pole.isPositive).map((pole) => {
          const init = INITIAL_POSITIONS[pole.id];
          return (
            <line
              key={pole.id}
              ref={(el) => {
                lineRefs.current[pole.id] = el;
              }}
              x1={CENTER}
              y1={CENTER}
              x2={init.x}
              y2={init.y}
              style={{ stroke: activeAxis === pole.axis ? 'var(--axis-active)' : pole.color }}
              strokeWidth={activeAxis === pole.axis ? 3 : 2}
              strokeLinecap="round"
            />
          );
        })}
        <circle cx={CENTER} cy={CENTER} r={2} style={{ fill: 'var(--axis-center)' }} />
      </svg>

      {AXIS_POLES.map((pole) => {
        const isActive = activeAxis === pole.axis;
        const init = INITIAL_POSITIONS[pole.id];
        return (
          <button
            key={pole.id}
            ref={(el) => {
              buttonRefs.current[pole.id] = el;
            }}
            type="button"
            onClick={() => {
              if (suppressClickRef.current) return;
              if (standalone) {
                const dir = new Vector3(pole.dir[0], pole.dir[1], pole.dir[2]);
                const q = new Quaternion().setFromUnitVectors(Z_AXIS, dir);
                currentQuatRef.current.copy(q);
                targetQuatRef.current.copy(q);
                applyProjectionRef.current?.(q);
                setStandaloneAxis(pole.axis);
              }
              dispatchMeshOrientation(pole.axis);
            }}
            aria-label={pole.ariaLabel}
            style={{
              backgroundColor: isActive ? 'var(--axis-active)' : pole.color,
              width: pole.isPositive ? 17 : 10,
              height: pole.isPositive ? 17 : 10,
              left: init.x,
              top: init.y,
              zIndex: Math.round((init.z + 1) * 10),
              transform: 'translate(-50%, -50%)',
            }}
            className={`absolute rounded-full flex items-center justify-center cursor-pointer transition-[box-shadow,filter] duration-150 hover:brightness-110 hover:ring-2 hover:ring-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              isActive
                ? 'text-[var(--axis-label-fg)] shadow-lg shadow-[hsl(var(--primary))]/50 ring-2 ring-[hsl(var(--primary))]'
                : pole.isPositive
                ? 'text-[9px] font-black leading-none text-[var(--axis-label-fg)] shadow-sm'
                : 'border border-black/35'
            }`}
          >
            {isActive ? '●' : pole.isPositive ? pole.label : null}
          </button>
        );
      })}
    </div>
  );
};
