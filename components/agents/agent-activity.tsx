"use client";
// Adapted from beui.dev/components/agents/agent-activity using project tokens.

import {
  Brain,
  Check,
  ChevronDown,
  Circle,
  FileText,
  MessageSquare,
  PencilLine,
  Search,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { ThinkingShimmer } from "@/components/agents/loading-states/thinking-shimmer";
import { cn } from "@/lib/utils";

const SPRING_SWAP = {
  type: "spring",
  stiffness: 460,
  damping: 30,
  mass: 0.55,
} as const;

export type AgentActivityStatus = "working" | "complete";
export type AgentStepStatus = "pending" | "active" | "complete";

export interface AgentActivityStep {
  id: string;
  type: "step";
  label: ReactNode;
  status?: AgentStepStatus;
  meta?: ReactNode;
}

export interface AgentActivityText {
  id: string;
  type: "text";
  content: ReactNode;
}

export interface AgentActivityTool {
  id: string;
  type: "tool";
  action: "read" | "edit" | "run" | string;
  target: ReactNode;
  additions?: number;
  deletions?: number;
}

export interface AgentActivityTrace {
  id: string;
  type: "trace";
  kind: "thinking" | "message" | "write" | "run" | "read" | string;
  label: ReactNode;
  detail?: ReactNode;
}

export type AgentActivityItem =
  | AgentActivityStep
  | AgentActivityText
  | AgentActivityTool
  | AgentActivityTrace;

export interface AgentActivityProps {
  items: AgentActivityItem[];
  status?: AgentActivityStatus;
  duration?: number;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  collapseOnComplete?: boolean;
  activeLabel?: ReactNode;
  summary?: ReactNode;
  maxHeight?: number;
  className?: string;
}

function ActivityRow({ item }: { item: AgentActivityItem }) {
  if (item.type === "text") {
    return (
      <div className="rounded-md px-1.5 py-1 text-xs leading-5 text-[hsl(var(--muted-foreground))]">
        {item.content}
      </div>
    );
  }

  if (item.type === "tool") {
    const Icon =
      item.action === "read"
        ? FileText
        : item.action === "edit" || item.action === "write"
          ? PencilLine
          : item.action === "run"
            ? SquareTerminal
            : Wrench;
    const actionLabel =
      item.action.charAt(0).toUpperCase() + item.action.slice(1);

    return (
      <div className="flex min-h-7 min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-xs">
        <Icon className="size-3.5 shrink-0 text-[hsl(var(--muted-foreground))]/70" />
        <span className="shrink-0 font-medium text-[hsl(var(--foreground))]/90">
          {actionLabel}
        </span>
        <span className="min-w-0 flex-1 truncate rounded-full bg-[hsl(var(--surface-3))] px-2 py-0.5 font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
          {item.target}
        </span>
      </div>
    );
  }

  if (item.type === "trace") {
    const Icon =
      item.kind === "thinking"
        ? Brain
        : item.kind === "message"
          ? MessageSquare
          : item.kind === "write"
            ? PencilLine
            : item.kind === "run"
              ? SquareTerminal
              : item.kind === "search"
                ? Search
                : Wrench;

    return (
      <div className="grid min-h-7 grid-cols-[1rem_auto_minmax(0,1fr)] items-center gap-2 rounded-md px-1.5 py-0.5 text-xs">
        <Icon className="size-3.5 text-[hsl(var(--muted-foreground))]/70" />
        <span className="font-medium text-[hsl(var(--foreground))]/90">
          {item.label}
        </span>
        {item.detail ? (
          <span className="min-w-0 truncate rounded-full bg-[hsl(var(--surface-3))] px-2 py-0.5 font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
            {item.detail}
          </span>
        ) : (
          <span />
        )}
      </div>
    );
  }

  const state = item.status ?? "complete";
  return (
    <div className="flex min-h-6 items-start gap-2 rounded-md px-1.5 py-0.5 text-xs">
      <span
        aria-hidden="true"
        className="mt-0.5 grid size-4 shrink-0 place-items-center text-[hsl(var(--muted-foreground))]/70"
      >
        {state === "complete" ? (
          <Check className="size-3.5 text-[hsl(var(--status-success))]" strokeWidth={2} />
        ) : state === "active" ? (
          <span className="size-1.5 rounded-full bg-[hsl(var(--primary))]" />
        ) : (
          <Circle className="size-2.5" strokeWidth={1.6} />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 leading-5",
          state === "pending"
            ? "text-[hsl(var(--muted-foreground))]/55"
            : "text-[hsl(var(--foreground))]/90",
        )}
      >
        {item.label}
      </span>
      {item.meta ? (
        <span className="shrink-0 font-mono text-[10px] leading-5 text-[hsl(var(--muted-foreground))]/60">
          {item.meta}
        </span>
      ) : null}
    </div>
  );
}

export function AgentActivity({
  items,
  status = "complete",
  duration = 0,
  open,
  defaultOpen = false,
  onOpenChange,
  collapseOnComplete = true,
  activeLabel = "Working through it…",
  summary,
  maxHeight = 180,
  className,
}: AgentActivityProps) {
  const reduce = useReducedMotion() ?? false;
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const contentId = `${baseId}-content`;

  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const currentOpen = open ?? internalOpen;

  useEffect(() => {
    if (open !== undefined) return;
    if (status === "complete" && collapseOnComplete) {
      setInternalOpen(false);
    }
  }, [status, collapseOnComplete, open]);

  const working = status === "working";
  const expanded = working || currentOpen;

  const toggle = () => {
    const next = !currentOpen;
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const completedSummary =
    summary ??
    (duration > 0
      ? `Completed ${items.length} step${items.length === 1 ? "" : "s"} · ${duration.toFixed(1)}s`
      : `Completed ${items.length} step${items.length === 1 ? "" : "s"}`);

  return (
    <div
      data-state={working ? "working" : expanded ? "open" : "closed"}
      aria-busy={working}
      className={cn("w-full text-xs", className)}
    >
      {working ? (
        <div
          id={triggerId}
          role="status"
          className="flex h-6 min-w-0 items-center text-[hsl(var(--muted-foreground))]"
        >
          <ThinkingShimmer className="text-xs">{activeLabel}</ThinkingShimmer>
        </div>
      ) : (
        <button
          id={triggerId}
          type="button"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={toggle}
          className="group flex h-6 min-w-0 items-center gap-1.5 rounded-full text-left font-medium text-[hsl(var(--muted-foreground))] outline-none transition-colors hover:text-[hsl(var(--foreground))] focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
        >
          <span className="truncate">{completedSummary}</span>
          <motion.span
            aria-hidden="true"
            animate={{ rotate: expanded ? 180 : 0 }}
            transition={reduce ? { duration: 0 } : SPRING_SWAP}
            className="inline-flex shrink-0 text-[hsl(var(--muted-foreground))]/70 group-hover:text-[hsl(var(--foreground))]"
          >
            <ChevronDown className="size-3.5" />
          </motion.span>
        </button>
      )}

      <div
        id={contentId}
        role="region"
        aria-labelledby={triggerId}
        aria-hidden={!expanded}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
          expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          <div
            className="no-scrollbar overflow-y-auto pt-1.5 space-y-0.5"
            style={{ maxHeight }}
          >
            {items.map((item) => (
              <ActivityRow key={item.id} item={item} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
