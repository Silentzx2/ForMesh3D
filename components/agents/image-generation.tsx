"use client";
// Adapted from beui.dev/components/agents/image-generation for 3D mesh generation output.

import { Check, CircleAlert, RotateCcw } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

export type ImageGenerationStatus =
  | "idle"
  | "queued"
  | "generating"
  | "refining"
  | "complete"
  | "error";

export interface ImageGenerationProps {
  children?: ReactNode;
  status?: ImageGenerationStatus;
  label?: string;
  prompt?: string;
  resolution?: string;
  aspectRatio?: CSSProperties["aspectRatio"];
  size?: "compact" | "fluid";
  fill?: boolean;
  interactive?: boolean;
  statusText?: string;
  showStatus?: boolean;
  onRetry?: () => void;
  className?: string;
  mediaClassName?: string;
  statusClassName?: string;
}

const DEFAULT_STATUS_TEXT: Record<ImageGenerationStatus, string> = {
  idle: "Idle — waiting for prompt",
  queued: "Waiting to generate mesh",
  generating: "Generating 3D mesh",
  refining: "Refining mesh topology",
  complete: "Mesh ready",
  error: "Generation failed",
};

const MEDIA_STATE: Record<
  ImageGenerationStatus,
  { opacity: number; scale: number }
> = {
  idle: { opacity: 1, scale: 1 },
  queued: { opacity: 0, scale: 1.02 },
  generating: { opacity: 0, scale: 1.015 },
  refining: { opacity: 0.65, scale: 1.005 },
  complete: { opacity: 1, scale: 1 },
  error: { opacity: 0.28, scale: 1 },
};

const OVERLAY_OPACITY: Record<ImageGenerationStatus, number> = {
  idle: 0,
  queued: 1,
  generating: 1,
  refining: 0.48,
  complete: 0,
  error: 0,
};

const DOT_GAP = 12;
const TWO_PI = Math.PI * 2;

function DitherMark({
  status,
  reduce,
}: {
  status: ImageGenerationStatus;
  reduce: boolean;
}) {
  if (status === "idle") {
    return <span aria-hidden="true" className="size-2 rounded-full bg-[hsl(var(--muted-foreground))]/60" />;
  }
  if (status === "complete") {
    return <Check aria-hidden="true" className="size-3.5 text-[hsl(var(--status-success))]" />;
  }
  if (status === "error") {
    return <CircleAlert aria-hidden="true" className="size-3.5 text-[hsl(var(--status-danger))]" />;
  }

  return (
    <motion.span
      aria-hidden="true"
      animate={reduce ? undefined : { rotate: 360 }}
      transition={{ duration: 2.4, ease: "linear", repeat: Number.POSITIVE_INFINITY }}
      className="grid size-3.5 grid-cols-2 place-items-center gap-0.5 text-[hsl(var(--primary))]"
    >
      <span className="size-1 rounded-[1px] bg-current" />
      <span className="size-1 rounded-[1px] bg-current opacity-55" />
      <span className="size-1 rounded-[1px] bg-current opacity-55" />
      <span className="size-1 rounded-[1px] bg-current" />
    </motion.span>
  );
}

function DitherField({
  interactive,
  reduce,
  status,
}: {
  interactive: boolean;
  reduce: boolean;
  status: ImageGenerationStatus;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [canHover, setCanHover] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    setCanHover(mq.matches);
    const update = () => setCanHover(mq.matches);
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    let frame = 0;
    let width = 0;
    let height = 0;
    let dotColor = "#ffffff";
    const pointer = { x: 0, y: 0, targetX: 0, targetY: 0, inside: false };
    const pointerEnabled = interactive && canHover && !reduce;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = rect.width || canvas.clientWidth || 320;
      height = rect.height || canvas.clientHeight || 240;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      dotColor = window.getComputedStyle(canvas).color;
      pointer.x = width / 2;
      pointer.y = height / 2;
      pointer.targetX = pointer.x;
      pointer.targetY = pointer.y;
      if (reduce) draw(0);
    };

    const draw = (time: number) => {
      context.clearRect(0, 0, width, height);

      if (!pointer.inside) {
        pointer.targetX =
          width / 2 + (reduce ? 0 : Math.sin(time / 1700) * width * 0.12);
        pointer.targetY =
          height / 2 + (reduce ? 0 : Math.cos(time / 2100) * height * 0.1);
      }

      const follow = reduce ? 1 : pointer.inside ? 0.16 : 0.045;
      pointer.x += (pointer.targetX - pointer.x) * follow;
      pointer.y += (pointer.targetY - pointer.y) * follow;

      const radius = Math.min(width, height) * 0.36;
      const columns = Math.ceil(width / DOT_GAP) + 1;
      const rows = Math.ceil(height / DOT_GAP) + 1;
      const offsetX = (width - (columns - 1) * DOT_GAP) / 2;
      const offsetY = (height - (rows - 1) * DOT_GAP) / 2;

      context.fillStyle = dotColor;

      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const anchorX = offsetX + column * DOT_GAP;
          const anchorY = offsetY + row * DOT_GAP;
          const deltaX = anchorX - pointer.x;
          const deltaY = anchorY - pointer.y;
          const distance = Math.hypot(deltaX, deltaY);
          const proximity = Math.max(0, 1 - distance / radius);
          const influence = proximity * proximity * (3 - 2 * proximity);
          const displacement = influence * influence * 9;
          const directionX = distance > 0 ? deltaX / distance : 0;
          const directionY = distance > 0 ? deltaY / distance : 0;
          const x = anchorX + directionX * displacement;
          const y = anchorY + directionY * displacement;
          const dotRadius = 0.7 + influence * 0.9;

          context.globalAlpha = 0.16 + influence * 0.7;
          context.beginPath();
          context.arc(x, y, dotRadius, 0, TWO_PI);
          context.fill();
        }
      }

      context.globalAlpha = 1;
      if (!reduce) frame = window.requestAnimationFrame(draw);
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!pointerEnabled) return;
      const rect = canvas.getBoundingClientRect();
      pointer.inside = true;
      pointer.targetX = event.clientX - rect.left;
      pointer.targetY = event.clientY - rect.top;
    };

    const handlePointerLeave = () => {
      pointer.inside = false;
    };

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);

    resize();
    resizeObserver?.observe(canvas);
    canvas.addEventListener("pointermove", handlePointerMove, { passive: true });
    canvas.addEventListener("pointerleave", handlePointerLeave);
    draw(0);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, [canHover, interactive, reduce]);

  return (
    <motion.div
      aria-hidden="true"
      initial={false}
      animate={{ opacity: OVERLAY_OPACITY[status] }}
      transition={{ duration: reduce ? 0 : 0.4, ease: EASE_OUT }}
      className="absolute inset-0 overflow-hidden bg-[hsl(var(--surface-2))]"
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 size-full text-[hsl(var(--foreground))]"
      />
    </motion.div>
  );
}

export function ImageGeneration({
  children,
  status = "idle",
  label,
  prompt,
  resolution = "GLB · 3D Mesh",
  aspectRatio = "16 / 10",
  size = "fluid",
  fill = false,
  interactive = true,
  statusText,
  showStatus = true,
  onRetry,
  className,
  mediaClassName,
  statusClassName,
}: ImageGenerationProps) {
  const reduce = useReducedMotion() ?? false;
  const active =
    status === "queued" || status === "generating" || status === "refining";
  const mediaState = MEDIA_STATE[status];
  const resolvedStatusText = statusText ?? DEFAULT_STATUS_TEXT[status];
  const resolvedLabel =
    label ?? (prompt ? `${resolvedStatusText}: ${prompt}` : resolvedStatusText);

  return (
    <div
      data-slot="image-generation"
      data-state={status}
      aria-busy={active}
      className={cn("w-full", fill && "flex min-h-0 flex-1 flex-col", className)}
    >
      <div
        className={cn(
          "w-full",
          size === "compact" && "mx-auto max-w-52",
          fill && "flex min-h-0 flex-1 flex-col",
        )}
      >
        <div
          role="img"
          aria-label={resolvedLabel}
          style={fill ? undefined : { aspectRatio }}
          className={cn(
            "relative isolate w-full overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-0))]",
            fill && "min-h-0 flex-1",
          )}
        >
          <motion.div
            aria-hidden={children ? undefined : true}
            initial={false}
            animate={{ opacity: mediaState.opacity, scale: mediaState.scale }}
            transition={{ duration: reduce ? 0 : 0.4, ease: EASE_OUT }}
            className={cn(
              "absolute inset-0 flex items-center justify-center",
              mediaClassName,
            )}
          >
            {children}
          </motion.div>

          <AnimatePresence initial={false}>
            {active ? (
              <motion.div
                key="dither-field"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reduce ? 0 : 0.25, ease: EASE_OUT }}
                className="absolute inset-0"
              >
                <DitherField
                  interactive={interactive}
                  reduce={reduce}
                  status={status}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>

          {resolution ? (
            <span className="absolute top-3 left-3 z-10 rounded-full border border-border bg-[hsl(var(--surface-1))] px-2.5 py-0.5 font-mono text-[10px] tabular-nums text-[hsl(var(--muted-foreground))]">
              {resolution}
            </span>
          ) : null}
        </div>

        {showStatus || prompt ? (
          <div className="mt-2.5 shrink-0 text-left">
            {showStatus ? (
              <div
                aria-live="polite"
                className={cn(
                  "flex min-h-5 items-center gap-2 text-xs font-medium text-[hsl(var(--foreground))]",
                  status === "error" && "text-[hsl(var(--status-danger))]",
                  statusClassName,
                )}
              >
                <DitherMark status={status} reduce={reduce} />
                <span>{resolvedStatusText}</span>
              </div>
            ) : null}
            {prompt ? (
              <p className="mt-0.5 truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                “{prompt}”
              </p>
            ) : null}
          </div>
        ) : null}

        {status === "error" && onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-[hsl(var(--surface-2))] px-3 text-xs font-medium text-[hsl(var(--foreground))] outline-none transition-colors hover:bg-[hsl(var(--surface-3))] focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            <RotateCcw aria-hidden="true" className="size-3.5" />
            Try again
          </button>
        ) : null}
      </div>
    </div>
  );
}
