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

const SWAP_TRANSITION = { duration: 0.16, ease: [0.16, 1, 0.3, 1] } as const;

function ModeIcon({ mode }: { mode: ThinkingMode }) {
  if (mode === "on") return <BrainCircuit className="h-3.5 w-3.5" />;
  if (mode === "auto") return <Sparkles className="h-3.5 w-3.5" />;
  return <Brain className="h-3.5 w-3.5" />;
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
    <button
      type="button"
      onClick={() => onChange(nextMode)}
      disabled={disabled}
      title={`${currentConfig.label} (click to switch)`}
      aria-label={`Thinking mode: ${currentConfig.label}`}
      aria-pressed={mode !== "off"}
      className={cn(
        "relative inline-flex items-center justify-center rounded-full border transition-[background-color,border-color,transform] duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer",
        SIZE_CLASSES[size],
        mode === "on" &&
          "border-[hsl(var(--brand-yellow))] bg-[hsl(var(--brand-yellow))]",
        mode === "auto" &&
          "border-[hsl(var(--primary))]/50 bg-[hsl(var(--surface-3))]",
        mode === "off" &&
          "border-border bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-3))]",
        disabled && "pointer-events-none opacity-40",
        className,
      )}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={mode}
          initial={reduce ? { opacity: 1 } : { opacity: 0, scale: 0.75, rotate: -30 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.75, rotate: 30 }}
          transition={reduce ? { duration: 0 } : SWAP_TRANSITION}
          className={cn("flex items-center justify-center", currentConfig.iconClass)}
        >
          <ModeIcon mode={mode} />
        </motion.span>
      </AnimatePresence>
    </button>
  );
}
