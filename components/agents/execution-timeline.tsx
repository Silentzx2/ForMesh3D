"use client";
import { Activity, CheckCircle2, Circle, CircleX, LoaderCircle, ListChecks, Wrench } from "lucide-react";
import type { AgentToolCall } from "@/types/api";
type MessageStatus = "streaming" | "complete" | "error" | "cancelled";
type ItemStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
function normalizeStatus(value: unknown): ItemStatus {
  const status = String(value ?? "").toLowerCase();
  if (["completed", "complete", "succeeded", "success"].includes(status)) return "completed";
  if (["failed", "error", "interrupted"].includes(status)) return "failed";
  if (["cancelled", "canceled"].includes(status)) return "cancelled";
  if (["running", "processing", "in_progress", "pending"].includes(status)) return "running";
  return "queued";
}
function StatusGlyph({ status }: { status: ItemStatus }) {
  if (status === "completed") return <CheckCircle2 className="size-3.5 text-[var(--status-success)]" />;
  if (status === "failed") return <CircleX className="size-3.5 text-[var(--status-danger)]" />;
  if (status === "cancelled") return <Circle className="size-3.5 text-muted-foreground" />;
  if (status === "running") return <LoaderCircle className="size-3.5 animate-spin text-[hsl(var(--brand-yellow))]" />;
  return <Circle className="size-3.5 text-muted-foreground/50" />;
}
function statusText(status: ItemStatus) {
  return status === "completed" ? "Done" : status === "failed" ? "Failed" : status === "cancelled" ? "Cancelled" : status === "running" ? "In progress" : "Queued";
}
export function AgentExecutionTimeline({ toolCalls, messageStatus, hasThinking, phase }: {
  toolCalls: AgentToolCall[]; messageStatus: MessageStatus; hasThinking: boolean; phase?: string;
}) {
  const planSteps = toolCalls.flatMap((call) => call.tool === "update_plan" && Array.isArray(call.plan_steps) ? call.plan_steps : []);
  const visibleCalls = toolCalls.filter((call) => call.tool !== "update_plan");
  const hasRunning = messageStatus === "streaming" || visibleCalls.some((call) => call.status === "pending");
  const finalStatus: ItemStatus = messageStatus === "error" ? "failed" : messageStatus === "cancelled" ? "cancelled" : messageStatus === "complete" ? "completed" : "running";
  return (
    <section aria-label="Agent execution timeline" className="mb-2 rounded-xl border border-border bg-[hsl(var(--surface-1))] px-3 py-2.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground"><Activity className="size-3.5 text-[hsl(var(--brand-yellow))]" />Execution</div>
        <span className="text-[10px] text-muted-foreground">{hasRunning ? (phase || "Working") : statusText(finalStatus)}</span>
      </div>
      <ol className="space-y-2">
        {hasThinking ? <li className="flex items-start gap-2"><span className="mt-0.5"><StatusGlyph status={hasRunning ? "running" : "completed"} /></span><div className="min-w-0 flex-1"><div className="text-[11px] font-medium text-foreground">Reasoning</div><div className="text-[10px] text-muted-foreground">Agent analysis and response preparation</div></div></li> : null}
        {planSteps.length ? <li className="flex items-start gap-2"><span className="mt-0.5"><ListChecks className="size-3.5 text-muted-foreground" /></span><div className="min-w-0 flex-1"><div className="mb-1 text-[11px] font-medium text-foreground">Plan</div><ul className="space-y-1.5">{planSteps.map((step) => { const status = normalizeStatus(step.status); return <li key={step.id} className="flex items-start gap-2"><span className="mt-0.5"><StatusGlyph status={status} /></span><span className="min-w-0 flex-1 text-[10px] text-muted-foreground"><span className="text-foreground/90">{step.title}</span>{step.detail ? <span className="block">{step.detail}</span> : null}</span><span className="shrink-0 text-[9px] text-muted-foreground">{statusText(status)}</span></li>; })}</ul></div></li> : null}
        {visibleCalls.map((call, index) => { const status = normalizeStatus(call.status); const backgroundId = call.operation_id || call.job_id; return <li key={call.call_id || call.tool + "-" + index} className="flex items-start gap-2"><span className="mt-0.5"><Wrench className="size-3.5 text-muted-foreground" /></span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-x-2 gap-y-0.5"><span className="text-[11px] font-medium text-foreground">{call.tool.replace(/_/g, " ")}</span><span className="text-[9px] text-muted-foreground">{statusText(status)}</span></div>{backgroundId ? <div className="mt-0.5 break-all font-mono text-[9px] text-muted-foreground">{call.operation_id ? "Operation" : "Job"} · {backgroundId}</div> : null}{call.error ? <div className="mt-0.5 text-[10px] text-[var(--status-danger)]">{call.error}</div> : null}</div><StatusGlyph status={status} /></li>; })}
        <li className="flex items-start gap-2 border-t border-border pt-2"><span className="mt-0.5"><StatusGlyph status={finalStatus} /></span><div className="min-w-0 flex-1"><div className="text-[11px] font-medium text-foreground">Assistant response</div><div className="text-[10px] text-muted-foreground">{messageStatus === "streaming" ? "Response is still streaming" : statusText(finalStatus)}</div></div></li>
      </ol>
    </section>
  );
}
