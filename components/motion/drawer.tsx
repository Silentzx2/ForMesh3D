"use client";
// Adapted from beui.dev/components/motion/drawer

import {
  AnimatePresence,
  motion,
  type PanInfo,
  useDragControls,
  useReducedMotion,
} from "motion/react";
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Layer, openLayer, ownsEscape } from "@/lib/layers";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const EASE_DRAWER = [0.32, 0.72, 0, 1] as const;
const SLIDE_IN = { duration: 0.45, ease: EASE_DRAWER } as const;
const SLIDE_OUT = { duration: 0.3, ease: EASE_DRAWER } as const;
const FLING = 500;
const DISMISS_SHARE = 0.35;
const NO_DRAG =
  "input, textarea, select, [contenteditable='true'], [role='slider'], [data-drawer-no-drag]";

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "left" | "right";
  children: ReactNode;
  className?: string;
  backdropClassName?: string;
  ariaLabel?: string;
  dismissable?: boolean;
}

export function Drawer({
  open,
  onOpenChange,
  side = "right",
  children,
  className,
  backdropClassName,
  ariaLabel,
  dismissable = true,
}: DrawerProps) {
  const reduce = useReducedMotion() ?? false;
  const panelRef = useRef<HTMLDivElement>(null);
  const dragControls = useDragControls();
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open || !panelRef.current) return;
    const panel = panelRef.current;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.focus({ preventScroll: true });

    const layer: Layer = {
      contains: (target) => panel.contains(target),
      traps: true,
      escape: dismissable,
    };
    const closeLayer = openLayer(layer);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dismissable && ownsEscape(layer, event)) {
        event.preventDefault();
        onOpenChangeRef.current(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKeyDown);
      closeLayer();
      if (returnFocus?.isConnected) {
        returnFocus.focus({ preventScroll: true });
      }
    };
  }, [open, dismissable]);

  const offscreen = side === "right" ? "100%" : "-100%";
  const toward = side === "right" ? 1 : -1;

  const startSwipe = (event: PointerEvent<HTMLDivElement>) => {
    if (!dismissable || event.pointerType === "mouse") return;
    if ((event.target as Element).closest(NO_DRAG)) return;
    dragControls.start(event);
  };

  const endSwipe = (_: unknown, info: PanInfo) => {
    const distance = info.offset.x * toward;
    const speed = info.velocity.x * toward;
    const width = panelRef.current?.offsetWidth ?? 320;
    if (speed > FLING || distance > width * DISMISS_SHARE) onOpenChange(false);
  };

  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.button
          key="drawer-backdrop"
          type="button"
          aria-label="Close"
          tabIndex={-1}
          onClick={() => dismissable && onOpenChange(false)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.2, ease: EASE_OUT } }}
          transition={{ duration: 0.25, ease: EASE_OUT }}
          className={cn(
            "fixed inset-0 z-[60] h-full w-full cursor-default bg-black/45 md:backdrop-blur-sm",
            backdropClassName,
          )}
        />
      ) : null}
      {open ? (
        <motion.div
          key="drawer-panel"
          ref={panelRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
          initial={reduce ? { opacity: 0 } : { x: offscreen }}
          animate={reduce ? { opacity: 1 } : { x: 0 }}
          exit={
            reduce
              ? { opacity: 0, transition: { duration: 0.15, ease: EASE_OUT } }
              : { x: offscreen, transition: SLIDE_OUT }
          }
          transition={reduce ? { duration: 0.2, ease: EASE_OUT } : SLIDE_IN}
          drag="x"
          dragControls={dragControls}
          dragListener={false}
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={side === "right" ? { left: 0.04, right: 1 } : { left: 1, right: 0.04 }}
          dragMomentum={false}
          onPointerDown={startSwipe}
          onDragEnd={endSwipe}
          className={cn(
            "fixed inset-y-0 z-[60] flex w-80 max-w-[85vw] touch-pan-y flex-col bg-[hsl(var(--surface-1))] md:shadow-[0_8px_24px_-8px_rgb(0_0_0/0.4)] outline-none",
            side === "right"
              ? "right-0 rounded-l-2xl border-l border-border"
              : "left-0 rounded-r-2xl border-r border-border",
            className,
          )}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
