"use client";
// beui.dev/components/agents/loading-states/agent-progress (CSS-composited + isolated timer)

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

const AGENT_GRID_KEYFRAMES =
  "@keyframes beui-agent-cell{0%,100%{opacity:0.28;transform:scale(0.72)}50%{opacity:1;transform:scale(1)}}" +
  "@media (prefers-reduced-motion: reduce){.beui-agent-cell{animation:none !important;opacity:0.65;transform:none}}";

const GRID_CELLS = [
  { id: "top-left", delay: "0s" },
  { id: "top-center", delay: "0.14s" },
  { id: "top-right", delay: "0.28s" },
  { id: "middle-left", delay: "0.42s" },
  { id: "middle-center", delay: "0.56s" },
  { id: "middle-right", delay: "0.7s" },
  { id: "bottom-left", delay: "0.84s" },
  { id: "bottom-center", delay: "0.98s" },
  { id: "bottom-right", delay: "1.12s" },
];

export interface AgentProgressProps {
  /** Verb describing the agent's current activity. */
  label?: string;
  /** Controlled elapsed time in seconds. */
  elapsedSeconds?: number;
  /** Starting time for the internal timer, in seconds. */
  initialSeconds?: number;
  /** Whether the internal timer should advance. Ignored when elapsedSeconds is provided. */
  running?: boolean;
  /** Classes merged onto the root element. */
  className?: string;
  /** Render only the elapsed timer, without the activity label or grid. */
  timerOnly?: boolean;
}

function formatElapsed(totalSeconds: number) {
  const safeSeconds = Math.max(0, totalSeconds);
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = safeSeconds % 60;
  const seconds = remainder.toFixed(1);
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

function ElapsedTimer({
  elapsedSeconds,
  initialSeconds,
  running,
  className,
}: {
  elapsedSeconds?: number;
  initialSeconds: number;
  running: boolean;
  className?: string;
}) {
  const [internalSeconds, setInternalSeconds] = useState(initialSeconds);

  useEffect(() => {
    if (elapsedSeconds !== undefined || !running) return;

    const startedAt = performance.now() - initialSeconds * 1000;
    const timer = window.setInterval(() => {
      setInternalSeconds((performance.now() - startedAt) / 1000);
    }, 100);

    return () => window.clearInterval(timer);
  }, [elapsedSeconds, initialSeconds, running]);

  return (
    <span
      aria-hidden="true"
      className={cn("tabular-nums", className ?? "text-muted-foreground/70")}
    >
      {formatElapsed(elapsedSeconds ?? internalSeconds)}
    </span>
  );
}

export function AgentProgress({
  label = "Churning",
  elapsedSeconds,
  initialSeconds = 0,
  running = true,
  className,
  timerOnly = false,
}: AgentProgressProps) {
  if (timerOnly) {
    return (
      <span
        role="status"
        aria-label="In progress"
        className={cn("font-mono text-sm font-semibold tabular-nums", className)}
      >
        <ElapsedTimer
          elapsedSeconds={elapsedSeconds}
          initialSeconds={initialSeconds}
          running={running}
          className="text-foreground"
        />
      </span>
    );
  }

  return (
    <>
      <style>{AGENT_GRID_KEYFRAMES}</style>
      <span
        role="status"
        aria-label={`${label}, in progress`}
        className={cn(
          "inline-flex items-center gap-3 font-mono text-sm text-muted-foreground",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 grid-cols-3 gap-[2px]"
        >
          {GRID_CELLS.map(({ id, delay }) => (
            <span
              key={id}
              style={{
                animation: `beui-agent-cell 1.55s cubic-bezier(0.77, 0, 0.175, 1) ${delay} infinite`,
              }}
              className="beui-agent-cell rounded-[1px] bg-current will-change-transform"
            />
          ))}
        </span>
        <span className="font-sans font-medium">{label}</span>
        <ElapsedTimer
          elapsedSeconds={elapsedSeconds}
          initialSeconds={initialSeconds}
          running={running}
        />
      </span>
    </>
  );
}
