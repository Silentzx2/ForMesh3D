"use client";

import { Brain, BrainCircuit, Sparkles } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export type ThinkingMode = "off" | "on" | "auto";

interface ThinkingToggleProps {
  mode: ThinkingMode;
  onChange: (mode: ThinkingMode) => void;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "md" | "lg";
}

const MODE_ORDER: ThinkingMode[] = ["off", "on", "auto"];

const MODES: Record<ThinkingMode, { label: string; iconClass: string }> = {
  off: { label: "Thinking Off", iconClass: "text-[hsl(var(--muted-foreground))]" },
  on: { label: "Thinking On", iconClass: "text-[hsl(var(--surface-0))]" },
  auto: { label: "Thinking Auto", iconClass: "text-[hsl(var(--foreground))]" },
};

const SIZE_CLASSES: Record<"sm" | "md" | "lg", string> = {
  sm: "h-7 w-7",
  md: "h-8 w-8",
  lg: "h-10 w-10",
};

const SPRING_PRESS = { type: "spring", stiffness: 480, damping: 28, mass: 0.55 } as const;

function ModeIcon({ mode, reduce }: { mode: ThinkingMode; reduce: boolean }) {
  if (mode === "on") {
    return (
      <motion.span
        animate={reduce ? undefined : { scale: [1, 1.09, 1] }}
        transition={reduce ? undefined : { duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
        className="flex items-center justify-center"
      >
        <BrainCircuit className="h-4 w-4" />
      </motion.span>
    );
  }
  if (mode === "auto") {
    return (
      <motion.span
        animate={reduce ? undefined : { rotate: [0, 8, -6, 0], scale: [1, 1.06, 1] }}
        transition={reduce ? undefined : { duration: 3, repeat: Infinity, ease: "easeInOut" }}
        className="flex items-center justify-center"
      >
        <Sparkles className="h-4 w-4" />
      </motion.span>
    );
  }
  return <Brain className="h-4 w-4" />;
}

export function ThinkingToggle({
  mode,
  onChange,
  disabled,
  className,
  size = "md",
}: ThinkingToggleProps) {
  const reduce = useReducedMotion() ?? false;
  const currentConfig = MODES[mode];
  const nextMode = MODE_ORDER[(MODE_ORDER.indexOf(mode) + 1) % MODE_ORDER.length];

  return (
    <motion.button
      type="button"
      onClick={() => onChange(nextMode)}
      disabled={disabled}
      title={`${currentConfig.label} (click to switch)`}
      aria-label={`Thinking mode: ${currentConfig.label}`}
      aria-pressed={mode !== "off"}
      whileHover={disabled || reduce ? undefined : { scale: 1.06 }}
      whileTap={disabled || reduce ? undefined : { scale: 0.92 }}
      transition={SPRING_PRESS}
      className={cn(
        "relative inline-flex items-center justify-center overflow-hidden rounded-full border transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
        SIZE_CLASSES[size],
        mode === "on" &&
          "border-[hsl(var(--brand-yellow))] bg-[hsl(var(--brand-yellow))] shadow-[0_2px_8px_var(--overlay-black-40)]",
        mode === "auto" &&
          "border-[hsl(var(--primary))]/50 bg-[hsl(var(--surface-3))] shadow-[0_2px_8px_var(--overlay-black-40)]",
        mode === "off" &&
          "border-border bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))]",
        disabled && "pointer-events-none opacity-40",
        className,
      )}
    >
      {/* Subtle inner shimmer ring when active */}
      {mode !== "off" && !disabled && !reduce && (
        <motion.span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full"
          animate={{ opacity: [0.18, 0.45, 0.18] }}
          transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
          style={{
            background:
              mode === "on"
                ? "radial-gradient(circle at 50% 35%, rgba(255,255,255,0.45), transparent 70%)"
                : "radial-gradient(circle at 50% 35%, hsl(var(--primary)/0.35), transparent 70%)",
          }}
        />
      )}

      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={mode}
          initial={
            reduce
              ? { opacity: 1, scale: 1, rotate: 0 }
              : { opacity: 0, scale: 0.55, rotate: -45, filter: "blur(4px)" }
          }
          animate={{ opacity: 1, scale: 1, rotate: 0, filter: "blur(0px)" }}
          exit={
            reduce
              ? { opacity: 0, scale: 1 }
              : { opacity: 0, scale: 0.55, rotate: 45, filter: "blur(4px)" }
          }
          transition={
            reduce
              ? { duration: 0 }
              : { duration: 0.24, ease: [0.16, 1, 0.3, 1] }
          }
          className={cn("relative z-10 flex items-center justify-center", currentConfig.iconClass)}
        >
          <ModeIcon mode={mode} reduce={reduce} />
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}
