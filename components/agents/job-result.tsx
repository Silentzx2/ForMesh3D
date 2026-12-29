"use client";

import { useEffect, useState } from "react";
import { getApiClient } from "@/services/apiClient";
import { ToolResult, ToolResultOutput } from "@/components/agents/tool-result";

interface JobSnapshot {
  job_id: string;
  workspace_id?: string | null;
  status: string;
  progress?: number | null;
  stage?: string | null;
  error?: string | { message?: string } | null;
  result?: { asset_id?: string; warnings?: string[] } | null;
}

interface AgentJobResultProps {
  jobId: string;
  workspaceId?: string;
  tool: string;
  invocationId?: string;
  onStatusChange?: (
    invocationId: string,
    status: "completed" | "failed" | "cancelled",
    detail?: string,
  ) => void;
}

const TERMINAL = new Set(["completed", "succeeded", "failed", "cancelled", "canceled", "interrupted", "error"]);

function normalizeStatus(value: string): "running" | "success" | "error" | "cancelled" {
  const status = value.toLowerCase();
  if (status === "completed" || status === "succeeded") return "success";
  if (status === "cancelled" || status === "canceled") return "cancelled";
  if (status === "failed" || status === "interrupted" || status === "error") return "error";
  return "running";
}

export function AgentJobResult({
  jobId,
  workspaceId,
  tool,
  invocationId,
  onStatusChange,
}: AgentJobResultProps) {
  const [snapshot, setSnapshot] = useState<JobSnapshot | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const poll = async () => {
      try {
        const result = await getApiClient().get<JobSnapshot>(
          `/api/v1/system/jobs/${encodeURIComponent(jobId)}`,
          { signal: controller.signal },
        );
        if (disposed) return;
        if (result.job_id !== jobId || (workspaceId && result.workspace_id && result.workspace_id !== workspaceId)) {
          const detail = "Job identity did not match the active workspace.";
          setPollError(detail);
          if (invocationId) onStatusChange?.(invocationId, "failed", detail);
          return;
        }
        setSnapshot(result);
        setPollError(null);
        const status = String(result.status || "").toLowerCase();
        if (invocationId && TERMINAL.has(status)) {
          const finalStatus = status === "completed" || status === "succeeded"
            ? "completed"
            : status === "cancelled" || status === "canceled"
              ? "cancelled"
              : "failed";
          const detail = typeof result.error === "string" ? result.error : result.error?.message;
          onStatusChange?.(invocationId, finalStatus, detail || result.stage || undefined);
        } else {
          timer = setTimeout(() => { void poll(); }, 2500);
        }
      } catch (error) {
        if (disposed || controller.signal.aborted) return;
        const status = typeof error === "object" && error !== null && "status" in error
          ? (error as { status?: number }).status
          : undefined;
        if (status === 404) {
          const detail = "Job record was not found.";
          setPollError(detail);
          if (invocationId) onStatusChange?.(invocationId, "failed", detail);
          return;
        }
        setPollError(error instanceof Error ? error.message : String(error));
        timer = setTimeout(() => { void poll(); }, 4000);
      }
    };

    void poll();
    return () => {
      disposed = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [jobId, workspaceId, invocationId, onStatusChange]);

  const rawStatus = snapshot?.status?.toLowerCase() ?? "queued";
  const resultStatus = pollError ? "error" : normalizeStatus(rawStatus);
  const progress = snapshot && typeof snapshot.progress === "number" && Number.isFinite(snapshot.progress)
    ? Math.max(0, Math.min(100, snapshot.progress <= 1 ? snapshot.progress * 100 : snapshot.progress))
    : null;
  const errorText = typeof snapshot?.error === "string" ? snapshot.error : snapshot?.error?.message;

  return (
    <ToolResult
      tool={tool}
      title={tool.replace(/_/g, " ")}
      status={resultStatus}
      kind="request"
      meta={snapshot ? rawStatus : "checking job status"}
      defaultOpen={resultStatus === "running" || resultStatus === "error"}
      collapseOnComplete
      copyText={JSON.stringify(snapshot ?? { job_id: jobId, error: pollError }, null, 2)}
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{pollError || errorText || snapshot?.stage || "Waiting for job status…"}</span>
          {progress !== null ? <span className="shrink-0 tabular-nums">{progress.toFixed(0)}%</span> : null}
        </div>
        {progress !== null ? (
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Job progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <div className="h-full rounded-full bg-[hsl(var(--brand-yellow))] transition-[width] duration-300" style={{ width: `${progress}%` }} />
          </div>
        ) : null}
        {snapshot?.result?.asset_id ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-[var(--status-success)]/25 bg-[var(--status-success)]/5 p-3">
            <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-[var(--status-success)]/10 text-[var(--status-success)]" aria-hidden="true">✓</span>
            <div className="min-w-0 flex-1"><div className="text-xs font-semibold text-foreground">Output artifact available</div><div className="mt-1 break-all font-mono text-[10px] text-muted-foreground">{snapshot.result.asset_id}</div></div>
          </div>
        ) : null}
        {snapshot?.result?.warnings?.length ? (
          <div className="rounded-xl border border-border bg-background/50 p-3">
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Warnings</div>
            <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted-foreground">{snapshot.result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
          </div>
        ) : null}
        {pollError ? <ToolResultOutput>{pollError}</ToolResultOutput> : null}
      </div>
    </ToolResult>
  );
}
