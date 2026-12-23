"use client";
// Adapted from beui.dev/components/agents/loading-states/thinking-shimmer.

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const TEXT_SHIMMER_KEYFRAMES =
  "@keyframes beui-text-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}" +
  "@media (prefers-reduced-motion: reduce){.beui-text-shimmer{animation:none !important}}";

export interface ThinkingShimmerProps {
  children?: ReactNode;
  duration?: number;
  className?: string;
}

export function ThinkingShimmer({
  children = "Thinking…",
  duration = 1.8,
  className,
}: ThinkingShimmerProps) {
  return (
    <>
      <style>{TEXT_SHIMMER_KEYFRAMES}</style>
      <span
        style={{ animation: `beui-text-shimmer ${duration}s linear infinite` }}
        className={cn(
          "beui-text-shimmer inline-block bg-[length:200%_100%] bg-clip-text font-medium text-transparent bg-[linear-gradient(110deg,hsl(var(--muted-foreground))_30%,hsl(var(--foreground))_50%,hsl(var(--muted-foreground))_70%)]",
          className,
        )}
      >
        {children}
      </span>
    </>
  );
}
