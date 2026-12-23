"use client";
// Adapted from beui.dev/components/agents/tool-approval using project tokens.

import {
  Check,
  ChevronDown,
  CircleAlert,
  LoaderCircle,
  ShieldCheck,
  X,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";

const SPRING_SWAP = {
  type: "spring",
  stiffness: 460,
  damping: 30,
  mass: 0.55,
} as const;

export type ToolApprovalStatus =
  | "pending"
  | "approving"
  | "approved"
  | "denied"
  | "running"
  | "complete"
  | "error";

export interface ToolApprovalParameter {
  id: string;
  label: ReactNode;
  value: ReactNode;
}

export interface ToolApprovalProps {
  tool: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  parameters?: ToolApprovalParameter[];
  status?: ToolApprovalStatus;
  defaultOpen?: boolean;
  onApprove?: () => void;
  onDeny?: () => void;
  onReconcile?: () => void;
  className?: string;
}

function getStatusBadgeClass(status: ToolApprovalStatus) {
  if (status === "pending") {
    return "border-[hsl(var(--brand-yellow))]/40 bg-[hsl(var(--brand-yellow))]/15 text-[hsl(var(--brand-yellow))]";
  }
  if (status === "approving" || status === "running") {
    return "border-border bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))]";
  }
  if (status === "approved" || status === "complete") {
    return "border-[var(--status-success)]/30 bg-[var(--status-success)]/15 text-[var(--status-success)]";
  }
  return "border-[var(--status-danger)]/30 bg-[var(--status-danger)]/15 text-[var(--status-danger)]";
}

const STATUS_LABEL: Record<ToolApprovalStatus, string> = {
  pending: "Approval required",
  approving: "Approving",
  approved: "Approved",
  denied: "Denied",
  running: "Running",
  complete: "Completed",
  error: "Failed",
};

export function ToolApproval({
  tool,
  title = "Allow this tool to run?",
  description,
  parameters = [],
  status = "pending",
  defaultOpen = false,
  onApprove,
  onDeny,
  onReconcile,
  className,
}: ToolApprovalProps) {
  const reduce = useReducedMotion() ?? false;
  const baseId = useId();
  const detailsId = `${baseId}-details`;
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    if (status !== "pending") setOpen(false);
  }, [status]);

  const busy = status === "approving" || status === "running";
  const pending = status === "pending";
  const error = status === "error";

  return (
    <div
      data-state={status}
      aria-busy={busy}
      className={cn(
        "w-full overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-1))] text-xs",
        className,
      )}
    >
      <div className="flex items-start gap-2.5 p-3">
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))]",
            pending && "text-[hsl(var(--brand-yellow))]",
            error && "text-[var(--status-danger)]",
          )}
        >
          {busy ? (
            <LoaderCircle className={cn("size-3.5", !reduce && "animate-spin")} />
          ) : error ? (
            <CircleAlert className="size-3.5" />
          ) : status === "denied" ? (
            <X className="size-3.5" />
          ) : status === "approved" || status === "complete" ? (
            <Check className="size-3.5 text-[var(--status-success)]" />
          ) : (
            <ShieldCheck className="size-3.5" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium text-[hsl(var(--foreground))]">{title}</div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                {tool}
              </div>
            </div>
            <span
              className={cn(
                "shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                getStatusBadgeClass(status),
              )}
            >
              {STATUS_LABEL[status]}
            </span>
          </div>

          {description ? (
            <p className="mt-1.5 text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
              {description}
            </p>
          ) : null}

          {parameters.length > 0 ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen((o) => !o)}
              className="mt-1.5 inline-flex items-center gap-1 rounded-full text-[11px] font-medium text-[hsl(var(--muted-foreground))] outline-none transition-colors hover:text-[hsl(var(--foreground))] focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <span>View details</span>
              <motion.span
                aria-hidden="true"
                animate={{ rotate: open ? 180 : 0 }}
                transition={reduce ? { duration: 0 } : SPRING_SWAP}
              >
                <ChevronDown className="size-3" />
              </motion.span>
            </button>
          ) : null}
        </div>
      </div>

      {parameters.length > 0 && open ? (
        <dl
          id={detailsId}
          className="mx-3 mb-3 grid gap-1.5 rounded-xl border border-border bg-[hsl(var(--surface-0))] p-2.5"
        >
          {parameters.map((parameter) => (
            <div
              key={parameter.id}
              className="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)] items-center gap-2 text-[11px]"
            >
              <dt className="text-[hsl(var(--muted-foreground))]">{parameter.label}</dt>
              <dd className="min-w-0 break-words font-mono text-[hsl(var(--foreground))]/90">
                {parameter.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2.5 text-[11px] text-[var(--status-danger)]" role="alert">
          <span>Approval result needs reconciliation. Do not repeat the action until its server state is checked.</span>
          {onReconcile ? (
            <button type="button" onClick={onReconcile} className="rounded-full border border-border px-2.5 py-1 font-medium text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              Check status
            </button>
          ) : null}
        </div>
      ) : null}

      {pending ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border px-3 py-2.5">
          <button
            type="button"
            onClick={onApprove}
            className="rounded-full bg-[hsl(var(--brand-yellow))] px-3 py-1 text-[11px] font-semibold text-black transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            Allow once
          </button>
          <button
            type="button"
            onClick={onDeny}
            className="rounded-full px-2.5 py-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            Deny
          </button>
        </div>
      ) : null}
    </div>
  );
}
