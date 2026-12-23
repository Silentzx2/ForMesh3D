"use client";

import { useEffect, useState } from "react";
import { getApiClient } from "@/services/apiClient";
import { ToolResult, ToolResultOutput } from "@/components/agents/tool-result";

interface OperationSnapshot {
  operation_id: string;
  workspace_id: string;
  execution_status: string;
  persistence_status?: string;
  progress: number;
  stage?: string | null;
  error?: { message?: string } | string | null;
  result?: { asset_id?: string; warnings?: string[] } | null;
}

interface AgentOperationResultProps {
  operationId: string;
  workspaceId: string;
  tool: string;
  invocationId?: string;
  onStatusChange?: (
    invocationId: string,
    status: "completed" | "failed" | "cancelled",
    detail?: string,
  ) => void;
}

const TERMINAL = new Set(["completed", "succeeded", "failed", "cancelled", "canceled", "interrupted", "error"]);

function statusOf(value: string): "running" | "success" | "error" | "cancelled" {
  const status = value.toLowerCase();
  if (status === "completed" || status === "succeeded") return "success";
  if (status === "failed" || status === "error" || status === "interrupted") return "error";
  if (status === "cancelled" || status === "canceled") return "cancelled";
  return "running";
}

export function AgentOperationResult({
  operationId,
  workspaceId,
  tool,
  invocationId,
  onStatusChange,
}: AgentOperationResultProps) {
  const [snapshot, setSnapshot] = useState<OperationSnapshot | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const poll = async () => {
      try {
        const result = await getApiClient().get<OperationSnapshot>(
          `/api/v1/system/workspace/operations/${encodeURIComponent(operationId)}`,
          { signal: controller.signal },
        );
        if (disposed) return;
        if (result.workspace_id !== workspaceId || result.operation_id !== operationId) {
          const detail = "Operation identity did not match the active workspace.";
          setPollError(detail);
          if (invocationId) onStatusChange?.(invocationId, "failed", detail);
          return;
        }
        setSnapshot(result);
        setPollError(null);
        const terminal = String(result.execution_status).toLowerCase();
        const persistence = String(result.persistence_status || "").toLowerCase();
        const persistencePending = terminal === "completed" && persistence === "saving";
        if (invocationId && TERMINAL.has(terminal) && !persistencePending) {
          const persistenceFailed = persistence === "save_failed";
          const finalStatus = terminal === "cancelled" || terminal === "canceled"
            ? "cancelled"
            : terminal === "completed" && !persistenceFailed
              ? "completed"
              : "failed";
          const detail = typeof result.error === "string" ? result.error : result.error?.message;
          onStatusChange?.(
            invocationId,
            finalStatus,
            detail || (persistenceFailed ? "Operation finished but output persistence failed." : result.stage || undefined),
          );
        } else {
          timer = setTimeout(() => { void poll(); }, 2500);
        }
      } catch (error) {
        if (disposed || controller.signal.aborted) return;
        const status = typeof error === "object" && error !== null && "status" in error
          ? (error as { status?: number }).status
          : undefined;
        if (status === 404) {
          const detail = "Operation record was not found.";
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
  }, [operationId, workspaceId, invocationId, onStatusChange]);

  const rawStatus = snapshot?.execution_status?.toLowerCase() ?? "queued";
  const persistenceStatus = snapshot?.persistence_status?.toLowerCase();
  const resultStatus = pollError || persistenceStatus === "save_failed"
    ? "error"
    : persistenceStatus === "saving"
      ? "running"
      : statusOf(rawStatus);
  const progress = snapshot && Number.isFinite(snapshot.progress)
    ? Math.max(0, Math.min(100, snapshot.progress <= 1 ? snapshot.progress * 100 : snapshot.progress))
    : null;
  const errorText = typeof snapshot?.error === "string"
    ? snapshot.error
    : snapshot?.error?.message;

  return (
    <ToolResult
      tool={tool}
      title={tool.replace(/_/g, " ")}
      status={resultStatus}
      kind="request"
      meta={snapshot ? `${rawStatus}${persistenceStatus ? ` · ${persistenceStatus}` : ""}` : "checking status"}
      defaultOpen={resultStatus === "running" || resultStatus === "error"}
      collapseOnComplete
      copyText={JSON.stringify(snapshot ?? { operation_id: operationId, error: pollError }, null, 2)}
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{pollError || errorText || (persistenceStatus === "save_failed" ? "Output persistence failed." : snapshot?.stage) || "Waiting for operation status…"}</span>
          {progress !== null ? <span className="shrink-0 tabular-nums">{progress.toFixed(0)}%</span> : null}
        </div>
        {progress !== null ? (
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Operation progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="h-full rounded-full bg-[hsl(var(--brand-yellow))] transition-[width] duration-300" style={{ width: `${progress}%` }} />
          </div>
        ) : null}
        {snapshot?.result?.asset_id ? (
          <p className="text-[11px] text-muted-foreground">Output asset: <span className="font-mono">{snapshot.result.asset_id}</span></p>
        ) : null}
        {snapshot?.result?.warnings?.length ? (
          <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted-foreground">
            {snapshot.result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
          </ul>
        ) : null}
        {pollError ? <ToolResultOutput>{pollError}</ToolResultOutput> : null}
      </div>
    </ToolResult>
  );
}
