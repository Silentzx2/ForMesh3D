"use client";
// Adapted from beui.dev/components/agents/context-meter using project tokens.

import { ChevronDown, LoaderCircle, Shrink, TriangleAlert } from "lucide-react";
import {
  AnimatePresence,
  animate,
  motion,
  type MotionValue,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type Transition,
  type Variants,
} from "motion/react";
import { type ComponentProps, useCallback, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const MORPH_OPEN = { type: "spring", duration: 0.5, bounce: 0.2 } as const;
const MORPH_CLOSE = { type: "spring", duration: 0.4, bounce: 0.12 } as const;
const INSTANT = { duration: 0 } as const;
const FILL = { type: "spring", duration: 0.55, bounce: 0.18 } as const;
const BAR_DELAY = 0.12;
const BAR_STAGGER = 0.05;
const CONTENT_OUT = { duration: 0.12, ease: EASE_OUT } as const;
const PILL_RADIUS = 16;
const PANEL_RADIUS = 16;
const ROW = "flex h-8 items-center gap-1.5 pr-3 pl-2 text-xs font-medium";
const RING = 16;
const STROKE = 2;
const R = (RING - STROKE) / 2;
const SHADES = ["bg-primary", "bg-primary/65", "bg-primary/40", "bg-primary/25"];

const spacing = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const formatTokens = (tokens: number) => spacing.format(tokens).toLowerCase();

export interface ContextSegment {
  key: string;
  label: string;
  tokens: number;
}

export interface ContextMeterProps
  extends Omit<ComponentProps<"div">, "children" | "onChange"> {
  segments: ContextSegment[];
  limit: number;
  warnAt?: number;
  dangerAt?: number;
  onCompact?: () => void;
  compacting?: boolean;
  side?: "top" | "bottom";
  align?: "start" | "end";
  compact?: boolean;
  panelClassName?: string;
}

type Level = "normal" | "warning" | "danger";

const LEVEL_TEXT: Record<Level, string> = {
  normal: "text-primary",
  warning: "text-[hsl(var(--status-warning))]",
  danger: "text-destructive",
};

const LIST: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.03, delayChildren: 0.06 } },
};
const ITEM: Variants = {
  hidden: { opacity: 0, y: 4, filter: "blur(2px)" },
  show: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: 0.22, ease: EASE_OUT } },
};

function AnimatedNumber({
  value,
  reduce,
  className,
}: {
  value: number;
  reduce: boolean;
  className?: string;
}) {
  const [display, setDisplay] = useState(value);
  const fromRef = useRef(value);
  useEffect(() => {
    if (reduce) {
      fromRef.current = value;
      setDisplay(value);
      return;
    }
    const controls = animate(fromRef.current, value, {
      duration: 0.6,
      ease: EASE_OUT,
      onUpdate: (v) => setDisplay(v),
    });
    fromRef.current = value;
    return () => controls.stop();
  }, [value, reduce]);
  return <span className={cn("tabular-nums", className)}>{formatTokens(Math.round(display))}</span>;
}

function Ring({ progress, level, size = RING }: { progress: MotionValue<number>; level: Level; size?: number }) {
  const arcOpacity = useTransform(progress, (value) => (value > 0.001 ? 1 : 0));
  const r = (size - STROKE) / 2;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      className={cn("shrink-0 -rotate-90 transition-colors duration-200", LEVEL_TEXT[level])}
    >
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={STROKE} className="opacity-20" />
      <motion.circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth={STROKE}
        strokeLinecap="round"
        style={{ pathLength: progress, opacity: arcOpacity }}
      />
    </svg>
  );
}

export function ContextMeter({
  segments,
  limit,
  warnAt = 0.8,
  dangerAt = 0.95,
  onCompact,
  compacting = false,
  side = "top",
  align = "start",
  compact = false,
  panelClassName,
  className,
  ...props
}: ContextMeterProps) {
  const reduce = useReducedMotion() ?? false;
  const baseId = useId();
  const surfaceId = `${baseId}-surface`;
  const panelId = `${baseId}-panel`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);

  const used = segments.reduce((sum, segment) => sum + Math.max(0, segment.tokens), 0);
  const share = limit > 0 ? Math.min(1, used / limit) : 0;
  const percent = Math.round(share * 100);
  const level: Level = percent >= dangerAt * 100 ? "danger" : percent >= warnAt * 100 ? "warning" : "normal";
  const usedText = formatTokens(used);
  const limitText = formatTokens(limit);

  const close = useCallback((now = false) => {
    setInstant(now);
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(true);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close(true);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, close]);

  const progress = useMotionValue(share);
  useEffect(() => {
    if (reduce) {
      progress.set(share);
      return;
    }
    const controls = animate(progress, share, FILL);
    return () => controls.stop();
  }, [share, reduce, progress]);

  let running = 0;
  const ends = segments.map((segment) => {
    running += Math.max(0, segment.tokens);
    return limit > 0 ? Math.min(1, running / limit) : 0;
  });
  const morph = reduce || instant ? INSTANT : MORPH_OPEN;
  const fold = reduce || instant ? INSTANT : MORPH_CLOSE;
  const rowClass = compact ? "flex h-6 items-center gap-0.5 px-1 text-[10px] font-medium" : ROW;
  const anchor = cn("absolute", side === "top" ? "bottom-0" : "top-0", align === "start" ? "left-0" : "right-0");
  const pillContent = (
    <>
      <Ring progress={progress} level={level} size={compact ? 13 : RING} />
      <span className="tabular-nums">{percent}%</span>
    </>
  );

  return (
    <div ref={rootRef} className={cn("relative inline-flex", className)} {...props}>
      <div aria-hidden inert className={cn(rowClass, "invisible rounded-full border border-transparent")}>
        {pillContent}
      </div>

      <AnimatePresence initial={false} mode="popLayout">
        {!open ? (
          <motion.button
            key="pill"
            ref={triggerRef}
            layoutId={surfaceId}
            type="button"
            aria-expanded={false}
            aria-controls={panelId}
            aria-label={`Context window: ${percent}% used, ${usedText} of ${limitText} tokens`}
            onClick={(event) => {
              setInstant(event.detail === 0);
              setOpen(true);
            }}
            transition={fold}
            style={{ borderRadius: PILL_RADIUS }}
            className={cn(
              rowClass,
              anchor,
              "z-10 bg-transparent text-[hsl(var(--muted-foreground))] outline-none transition-colors hover:text-[hsl(var(--foreground))] focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
            )}
          >
            <motion.span layout="position" className="flex items-center gap-1.5">
              {pillContent}
            </motion.span>
          </motion.button>
        ) : (
          <motion.div
            key="panel"
            layoutId={surfaceId}
            transition={morph}
            style={{ borderRadius: PANEL_RADIUS }}
            className={cn(
              anchor,
              "pointer-events-auto z-40 w-72 max-w-[calc(100vw-2rem)] overflow-hidden border border-border bg-background text-foreground shadow-[0_12px_32px_var(--overlay-black-55)]",
              panelClassName,
            )}
          >
            <div id={panelId} className={cn("flex", side === "top" ? "flex-col-reverse" : "flex-col")}>
              <motion.button
                type="button"
                layout="position"
                aria-expanded
                aria-controls={panelId}
                aria-label="Hide context breakdown"
                onClick={(event) => close(event.detail === 0)}
                className={cn(ROW, "w-full outline-none focus-visible:bg-muted/60 cursor-pointer")}
              >
                {align === "end" && (
                  <ChevronDown
                    aria-hidden="true"
                    className={cn("size-4 text-muted-foreground", side === "bottom" && "rotate-180")}
                  />
                )}
                {align === "end" && <span className="flex-1" />}
                {pillContent}
                {align === "start" && <span className="flex-1" />}
                {align === "start" && (
                  <ChevronDown
                    aria-hidden="true"
                    className={cn("size-4 text-muted-foreground", side === "bottom" && "rotate-180")}
                  />
                )}
              </motion.button>

              <motion.div layout="position" initial={false} animate={{ opacity: 1 }} transition={{ layout: morph, opacity: CONTENT_OUT }}>
                <motion.div
                  initial={reduce || instant ? false : "hidden"}
                  animate="show"
                  variants={LIST}
                  className="px-3 pt-1 pb-3"
                >
                  <motion.div variants={ITEM} className="flex items-center gap-2">
                    <p className="flex min-w-0 flex-1 items-baseline gap-1.5 tabular-nums">
                      <AnimatedNumber value={used} reduce={reduce || instant} className="text-xl font-semibold tracking-tight" />
                      <span className="text-xs text-muted-foreground">/ {limitText} tokens</span>
                    </p>
                    {onCompact && (
                      <button
                        type="button"
                        disabled={compacting}
                        aria-busy={compacting}
                        aria-label={compacting ? "Compacting" : "Compact context"}
                        title={compacting ? "Compacting" : "Compact context"}
                        onClick={onCompact}
                        className={cn(
                          "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none cursor-pointer",
                          level !== "normal" && LEVEL_TEXT[level],
                        )}
                      >
                        {compacting ? (
                          <LoaderCircle aria-hidden="true" className={cn("size-4", !reduce && "animate-spin")} />
                        ) : (
                          <Shrink aria-hidden="true" className="size-4" />
                        )}
                      </button>
                    )}
                  </motion.div>

                  <motion.div variants={ITEM} className="mt-2">
                    <div aria-hidden="true" className="relative h-2 overflow-hidden rounded-full bg-muted">
                      {segments
                        .map((segment, index) => ({ segment, index }))
                        .reverse()
                        .map(({ segment, index }) => (
                          <motion.div
                            key={segment.key}
                            className={cn("absolute inset-0 origin-left", SHADES[Math.min(index, SHADES.length - 1)])}
                            initial={{ scaleX: 0 }}
                            animate={{ scaleX: ends[index] }}
                            transition={{ ...(reduce ? INSTANT : FILL), delay: reduce ? 0 : BAR_DELAY + index * BAR_STAGGER }}
                          />
                        ))}
                      {segments.map((segment, index) => (
                        <motion.div
                          key={`${segment.key}-edge`}
                          className="absolute inset-0"
                          initial={{ x: "0%" }}
                          animate={{ x: `${ends[index] * 100}%` }}
                          transition={{ ...(reduce ? INSTANT : FILL), delay: reduce ? 0 : BAR_DELAY + index * BAR_STAGGER }}
                        >
                          <span className="absolute inset-y-0 -left-px w-0.5 bg-background" />
                        </motion.div>
                      ))}
                    </div>
                  </motion.div>

                  <ul className="mt-3 space-y-1.5 text-xs">
                    {segments.map((segment, index) => {
                      const tokens = Math.max(0, segment.tokens);
                      return (
                        <motion.li key={segment.key} variants={ITEM} className="flex items-center gap-2">
                          <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", SHADES[Math.min(index, SHADES.length - 1)])} />
                          <span className="min-w-0 flex-1 truncate">{segment.label}</span>
                          <span className="text-muted-foreground tabular-nums">{formatTokens(tokens)}</span>
                          <span className="w-[4ch] text-right text-muted-foreground tabular-nums">
                            {limit > 0 ? Math.round((tokens / limit) * 100) : 0}%
                          </span>
                        </motion.li>
                      );
                    })}
                    <motion.li variants={ITEM} className="flex items-center gap-2 text-muted-foreground">
                      <span aria-hidden="true" className="size-2 shrink-0 rounded-full border border-border" />
                      <span className="min-w-0 flex-1 truncate">Free</span>
                      <span className="tabular-nums">{formatTokens(Math.max(0, limit - used))}</span>
                      <span className="w-[4ch] text-right tabular-nums">{100 - percent}%</span>
                    </motion.li>
                  </ul>

                  {level !== "normal" && (
                    <motion.p variants={ITEM} className={cn("mt-3 flex items-start gap-1.5 text-xs", LEVEL_TEXT[level])}>
                      <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                      {level === "danger" ? "Almost full. Older messages may be dropped." : "Nearing the limit. Compact to free up space."}
                    </motion.p>
                  )}
                </motion.div>
              </motion.div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
