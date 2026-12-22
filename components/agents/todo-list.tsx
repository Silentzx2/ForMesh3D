"use client";
// Adapted from beui.dev/components/agents/todo-list using project tokens.

import { ChevronDown, ListTodo } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const SPRING_SWAP = {
  type: "spring",
  stiffness: 460,
  damping: 30,
  mass: 0.55,
} as const;

export type TodoItemStatus =
  | "pending"
  | "in-progress"
  | "completed"
  | "failed"
  | "cancelled";

export interface TodoItem {
  id: string;
  title: ReactNode;
  status?: TodoItemStatus;
  progress?: number;
  detail?: ReactNode;
}

export interface TodoListProps {
  items: TodoItem[];
  title?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  collapseOnComplete?: boolean;
  maxHeight?: number;
  className?: string;
}

function TodoStatusIcon({
  status,
  progress,
}: {
  status: TodoItemStatus;
  progress?: number;
}) {
  const reduce = useReducedMotion() ?? false;
  const normalizedProgress =
    progress === undefined ? 0.68 : Math.min(100, Math.max(0, progress)) / 100;

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={cn(
        "mx-0.5 size-4 shrink-0 overflow-visible text-[hsl(var(--muted-foreground))]",
        status === "in-progress" && "text-[hsl(var(--brand-yellow))]",
        status === "completed" && "text-[var(--status-success)]",
        (status === "cancelled" || status === "failed") && "text-[var(--status-danger)]",
      )}
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        fill="currentColor"
        fillOpacity={status === "completed" ? 0.1 : 0}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray={status === "pending" ? "2 3" : undefined}
        strokeLinecap="round"
        className={cn(status === "in-progress" && "opacity-25")}
      />
      {status === "in-progress" && (
        <motion.circle
          cx="12"
          cy="12"
          r="9"
          pathLength="1"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          animate={
            progress === undefined && !reduce
              ? { rotate: 360 }
              : { pathLength: normalizedProgress }
          }
          transition={
            progress === undefined && !reduce
              ? { duration: 1.1, repeat: Infinity, ease: "linear" }
              : { duration: 0.2 }
          }
          style={{
            strokeDasharray: progress === undefined ? "0.68 1" : undefined,
            transformOrigin: "12px 12px",
          }}
        />
      )}
      {status === "completed" && (
        <path
          d="M7.5 12.25 10.5 15.25 16.75 8.75"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {(status === "cancelled" || status === "failed") && (
        <path
          d="M8.5 8.5 15.5 15.5M15.5 8.5 8.5 15.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

export function TodoList({
  items,
  title = "To-dos",
  open,
  defaultOpen = true,
  onOpenChange,
  collapseOnComplete = true,
  maxHeight = 200,
  className,
}: TodoListProps) {
  const reduce = useReducedMotion() ?? false;
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const contentId = `${baseId}-content`;

  const completed = items.filter((item) => item.status === "completed").length;
  const allComplete = items.length > 0 && completed === items.length;
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const currentOpen = open ?? internalOpen;

  useEffect(() => {
    if (open !== undefined) return;
    if (allComplete && collapseOnComplete) {
      setInternalOpen(false);
    }
  }, [allComplete, collapseOnComplete, open]);

  const toggle = () => {
    const next = !currentOpen;
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  return (
    <div
      role="region"
      aria-label="Agent task list"
      className={cn(
        "w-full rounded-2xl border border-border bg-[hsl(var(--surface-1))]",
        className,
      )}
    >
      <button
        id={triggerId}
        type="button"
        aria-expanded={currentOpen}
        aria-controls={contentId}
        onClick={toggle}
        className="group flex h-10 w-full items-center gap-2 rounded-2xl px-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
      >
        <span
          aria-hidden="true"
          className={cn(
            "grid size-5 shrink-0 place-items-center",
            allComplete
              ? "text-[var(--status-success)]"
              : "text-[hsl(var(--muted-foreground))]",
          )}
        >
          <ListTodo className="size-3.5" />
        </span>
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium text-[hsl(var(--foreground))]">
          {title}
        </h3>
        <span
          className={cn(
            "shrink-0 font-mono text-[11px] font-medium tabular-nums",
            allComplete
              ? "text-[var(--status-success)]"
              : "text-[hsl(var(--muted-foreground))]",
          )}
        >
          {completed}/{items.length}
        </span>
        <motion.span
          aria-hidden="true"
          animate={{ rotate: currentOpen ? 180 : 0 }}
          transition={reduce ? { duration: 0 } : SPRING_SWAP}
          className="text-[hsl(var(--muted-foreground))]/60 transition-colors group-hover:text-[hsl(var(--foreground))]"
        >
          <ChevronDown className="size-3.5" />
        </motion.span>
      </button>

      <div
        id={contentId}
        role="region"
        aria-labelledby={triggerId}
        aria-hidden={!currentOpen}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
          currentOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          <div
            className="no-scrollbar overflow-y-auto px-2 pb-2"
            style={{ maxHeight }}
          >
            {items.length ? (
              <ol aria-live="polite" className="space-y-0.5">
                {items.map((item) => {
                  const status = item.status ?? "pending";
                  return (
                    <li
                      key={item.id}
                      className="flex min-h-7 items-center gap-2 rounded-xl px-1.5 py-1"
                    >
                      <TodoStatusIcon status={status} progress={item.progress} />
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-xs leading-5",
                          status === "pending" && "text-[hsl(var(--muted-foreground))]/70",
                          status === "in-progress" && "text-[hsl(var(--foreground))] font-medium",
                          status === "completed" && "text-[hsl(var(--muted-foreground))]/60 line-through",
                          (status === "cancelled" || status === "failed") && "text-[hsl(var(--muted-foreground))]/55",
                        )}
                      >
                        {item.title}
                      </span>
                      {item.detail ? (
                        <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--muted-foreground))]/60">
                          {item.detail}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="px-1.5 py-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                No tasks yet
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
