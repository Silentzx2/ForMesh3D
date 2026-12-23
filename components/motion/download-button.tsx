"use client";
// Adapted from beui.dev/micro-interactions/download-button (sound/i18n stripped to match project conventions)

import {
  AnimatePresence,
  type AnimationPlaybackControls,
  animate,
  type HTMLMotionProps,
  motion,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const EASE_IN = [0.55, 0, 1, 0.45] as const;
const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const;
const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const SPRING_GLIDE = { stiffness: 700, damping: 50, mass: 0.5 } as const;
const SPRING_PRESS = { type: "spring", stiffness: 500, damping: 30, mass: 0.6 } as const;
const SPRING_SWAP = { type: "spring", stiffness: 460, damping: 30, mass: 0.55 } as const;

export const downloadButtonMessages = {
  download: "Download",
  downloading: "Downloading",
  downloaded: "Downloaded",
  progress: "Download progress",
};

export type DownloadButtonMessages = typeof downloadButtonMessages;

type Phase = "idle" | "downloading" | "done";

export interface DownloadButtonProps
  extends Omit<HTMLMotionProps<"button">, "children" | "onChange"> {
  /** Runs the download. Call `report` with progress from 0 to 1 to move the fill; return a promise to finish when it settles. */
  onDownload?: (report: (progress: number) => void) => unknown;
  labels?: Partial<DownloadButtonMessages>;
}

const WIDE = 192;
const ROUND = 40;
const DONE_MS = 1300;
const DEMO_SECONDS = 2.4;
const STRIPE = 16;

const EXIT = { duration: 0.14, ease: EASE_OUT } as const;
const FADE = { duration: 0.16, ease: EASE_OUT } as const;
const DRAW = { duration: 0.32, ease: EASE_OUT, delay: 0.22 } as const;
const POP = { ...SPRING_PRESS, delay: 0.18 } as const;
const DROP = { duration: 0.9, ease: EASE_IN, repeat: Number.POSITIVE_INFINITY } as const;
const DRIFT = { duration: 0.7, ease: "linear" as const, repeat: Number.POSITIVE_INFINITY };

export function DownloadButton({
  onDownload,
  labels,
  className,
  onClick,
  ...rest
}: DownloadButtonProps) {
  const reduce = Boolean(useReducedMotion());
  const [phase, setPhase] = useState<Phase>("idle");
  const [percent, setPercent] = useState(0);

  const target = useMotionValue(0);
  const smooth = useSpring(target, SPRING_GLIDE);
  const progress = reduce ? target : smooth;
  const right = useTransform(progress, (value) => `${(1 - value) * 100}%`);
  const clip = useMotionTemplate`inset(0 ${right} 0 0)`;
  const edgeX = useTransform(progress, (value) => `${(value - 1) * 100}%`);
  const fillOpacity = useMotionValue(0);
  const drainRef = useRef<AnimationPlaybackControls | null>(null);

  const report = (value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    target.set(clamped);
    setPercent(Math.round(clamped * 100));
  };

  const reset = () => {
    target.jump(0);
    smooth.jump(0);
    setPercent(0);
  };

  useEffect(() => {
    if (phase !== "done") return;
    const id = setTimeout(() => {
      setPhase("idle");
      const drain = animate(fillOpacity, 0, { duration: 0.3, ease: EASE_OUT });
      drainRef.current = drain;
      drain.then(() => {
        if (drainRef.current !== drain) return;
        drainRef.current = null;
        target.jump(0);
        smooth.jump(0);
        setPercent(0);
      });
    }, DONE_MS);
    return () => clearTimeout(id);
  }, [phase, fillOpacity, target, smooth]);

  const start = async () => {
    drainRef.current?.stop();
    drainRef.current = null;
    reset();
    fillOpacity.set(1);
    setPhase("downloading");
    try {
      if (onDownload) await onDownload(report);
      else await animate(0, 1, { duration: DEMO_SECONDS, ease: EASE_IN_OUT, onUpdate: report });
    } catch {
      fillOpacity.set(0);
      reset();
      setPhase("idle");
      return;
    }
    report(1);
    setPhase("done");
  };

  const instant = { duration: 0 };
  const done = phase === "done";
  const label =
    labels?.[phase === "idle" ? "download" : phase === "downloading" ? "downloading" : "downloaded"] ??
    downloadButtonMessages[phase === "idle" ? "download" : phase === "downloading" ? "downloading" : "downloaded"];

  const content = (onFill: boolean) => (
    <motion.span
      aria-hidden={onFill || undefined}
      className="flex items-center justify-center gap-2 whitespace-nowrap"
      initial={false}
      animate={{ opacity: done ? 0 : 1, scale: done && !reduce ? 0.9 : 1 }}
      transition={done ? FADE : { ...FADE, delay: 0.12 }}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="size-4 shrink-0 overflow-hidden"
      >
        <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
        <motion.g
          initial={false}
          animate={
            phase === "downloading" && !reduce
              ? { y: [-12, 0, 3], opacity: [0, 1, 0] }
              : { y: 0, opacity: 1 }
          }
          transition={phase === "downloading" && !reduce ? { ...DROP, times: [0, 0.6, 1] } : SPRING_PRESS}
        >
          <path d="M12 3v11" />
          <path d="M7.5 9.5L12 14l4.5-4.5" />
        </motion.g>
      </svg>
      <span className="inline-flex items-center gap-1">
        <span>{label}</span>
        {phase === "downloading" ? (
          <motion.span
            className="inline-block w-[4ch] text-left tabular-nums"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={FADE}
          >
            {percent}%
          </motion.span>
        ) : null}
      </span>
    </motion.span>
  );

  return (
    <>
      <motion.button
        type="button"
        aria-busy={phase === "downloading" || undefined}
        aria-label={done ? (labels?.downloaded ?? downloadButtonMessages.downloaded) : undefined}
        whileTap={reduce || phase !== "idle" ? undefined : { scale: 0.96 }}
        initial={false}
        animate={{ width: done ? ROUND : WIDE }}
        transition={{ width: reduce ? instant : SPRING_SWAP, scale: SPRING_PRESS }}
        onClick={(event) => {
          onClick?.(event);
          if (event.defaultPrevented || phase !== "idle") return;
          void start();
        }}
        className={cn(
          "relative isolate inline-flex h-10 items-center justify-center overflow-hidden rounded-full border border-border bg-background text-sm font-medium text-foreground transition-colors duration-200",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          "disabled:pointer-events-none disabled:opacity-50",
          phase === "idle" && "hover:bg-muted/60",
          className,
        )}
        {...rest}
      >
        {content(false)}

        <motion.span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center overflow-hidden bg-primary text-primary-foreground"
          style={{ clipPath: clip, opacity: fillOpacity }}
        >
          {!reduce ? (
            <motion.span
              className="absolute inset-y-0 -left-4 -right-4"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(-45deg, transparent 0 6px, color-mix(in oklab, currentColor 12%, transparent) 6px 8px)",
              }}
              initial={false}
              animate={phase === "downloading" ? { x: [0, -STRIPE], opacity: 1 } : { x: 0, opacity: 0 }}
              transition={phase === "downloading" ? { x: DRIFT, opacity: FADE } : FADE}
            />
          ) : null}
          <motion.span className="absolute inset-0" style={{ x: edgeX }}>
            <motion.span
              className="absolute inset-y-0 right-0 w-10 bg-gradient-to-r from-transparent to-white/30"
              initial={false}
              animate={{ opacity: phase === "downloading" ? 1 : 0 }}
              transition={FADE}
            />
          </motion.span>
          <span className="relative">{content(true)}</span>
        </motion.span>

        <AnimatePresence>
          {done ? (
            <motion.svg
              key="check"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.75}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="absolute size-5 text-primary-foreground"
              initial={{ scale: reduce ? 1 : 0.4, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: reduce ? 1 : 0.6, opacity: 0, transition: EXIT }}
              transition={{ scale: reduce ? instant : POP, opacity: { ...FADE, delay: reduce ? 0 : 0.16 } }}
            >
              <motion.path
                d="M4.5 12.5l5 5L19.5 7"
                initial={{ pathLength: reduce ? 1 : 0 }}
                animate={{ pathLength: 1 }}
                transition={reduce ? instant : DRAW}
              />
            </motion.svg>
          ) : null}
        </AnimatePresence>

        {phase === "downloading" ? (
          <span
            role="progressbar"
            aria-label={labels?.progress ?? downloadButtonMessages.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="sr-only"
          />
        ) : null}
      </motion.button>
      <span aria-live="polite" className="sr-only">
        {done ? (labels?.downloaded ?? downloadButtonMessages.downloaded) : ""}
      </span>
    </>
  );
}
