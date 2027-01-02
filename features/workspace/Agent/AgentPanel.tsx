'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AnimatePresence, motion } from 'motion/react';
import { Box, CheckCircle2, FolderOpen, History, Image as ImageIcon, MessageSquare, PanelLeftClose, Plus, RotateCcw, Settings2, Sparkles, SquarePen, Trash2, Upload, User, Workflow, X } from 'lucide-react';
import { LiquidThinkingDots, PrecisionRingLoader } from '@/components/ui/studio-loaders';
import { toast } from "@/components/motion/animated-toast-stack";
import { getApiClient } from '@/services/apiClient';
import { uploadMeshAsset } from '@/features/workspace/types';
import { ContextMeter, type ContextSegment } from '@/components/agents/context-meter';
import {
  Message,
  MessageAvatar,
  MessageBubble,
  MessageBubbleContent,
  MessageContent,
  MessageFooter,
  MessageGroup,
  MessageHeader,
} from '@/components/agents/message';
import { MessageScroller } from '@/components/agents/message-scroller';
import { ThinkingShimmer } from '@/components/agents/loading-states/thinking-shimmer';
import {
  PromptInput,
  type PromptAction,
  type PromptCommand,
} from '@/components/agents/prompt-input';
import { AgentActivity } from '@/components/agents/agent-activity';
import { AgentExecutionTimeline } from '@/components/agents/execution-timeline';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/motion/card';
import { StreamingResponse } from '@/components/agents/streaming-response';
import { ToolResult, ToolResultOutput } from '@/components/agents/tool-result';
import { AgentOperationResult } from '@/components/agents/operation-result';
import { AgentJobResult } from '@/components/agents/job-result';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TodoList, type TodoItem } from '@/components/agents/todo-list';
import { AgentWorkspace, type AgentWorkspaceActivity, type ExternalAgentWorkflow } from './AgentWorkspace';
import {
  ToolApproval,
  type ToolApprovalStatus,
} from '@/components/agents/tool-approval';
import { useWorkspaceAssets, useWorkspaceTool } from '@/features/workspace/store/workspaceSlices';
import { parseAgentConversationId } from '@/features/workspace/lib/workspaceRouteContract';
import { useAgent, type AgentToolEvent } from './useAgent';
import {
  AgentSettingsPage,
  DEFAULT_AGENT_AVATAR,
  DEFAULT_AGENT_SETTINGS,
  formatEffortLabel,
  loadAgentSettings,
  normalizeAgentSettings,
  saveAgentSettings,
  type AgentPersonaSettings,
} from './AgentSettingsModal';
import { StudioSelect } from '@/components/ui/studio-select';
import type { AgentModelOptions, AgentModelSummary, AgentToolCall, AgentToolApprovalStatus, FileMetadata } from '@/types/api';

import {
  Alert,
  AlertClose,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
} from '@/components/motion/alert';

interface ChatAttachment {
  kind: 'image' | 'mesh';
  name: string;
  fileId?: string;
  assetId?: string;
  workspaceId?: string;
  previewUrl?: string;
  thumbnailUrl?: string;
}

interface AgentAttachmentDraft extends ChatAttachment {
  localId: string;
  size: number;
  status: 'uploading' | 'verifying' | 'ready' | 'error';
  progress: number;
  error?: string;
}

function attachmentPreviewSrc(attachment: ChatAttachment): string | undefined {
  if (attachment.kind === 'image') {
    return attachment.fileId
      ? `/api/v1/file-upload/download/${encodeURIComponent(attachment.fileId)}`
      : attachment.previewUrl;
  }
  if (attachment.thumbnailUrl) return attachment.thumbnailUrl;
  const id = attachment.fileId || attachment.assetId;
  return id ? `/api/v1/file-upload/thumbnail/${encodeURIComponent(id)}` : undefined;
}

type MessageStatus = 'streaming' | 'complete' | 'error' | 'cancelled';

// ============================================================
// Explicit State Machines (FSMs) for Agent Panel
// ============================================================

/** Conversation lifecycle states */
type ConversationState = 'draft' | 'loading' | 'ready' | 'error' | 'not_found';

/** Valid transitions for ConversationState */
const CONVERSATION_TRANSITIONS: Record<ConversationState, ConversationState[]> = {
  draft: ['loading'],
  loading: ['ready', 'error', 'not_found'],
  ready: ['loading', 'error'],
  error: ['loading', 'ready'],
  not_found: ['loading'],
};

/** Check if a conversation state transition is valid */
function canTransitionConversation(from: ConversationState, to: ConversationState): boolean {
  return CONVERSATION_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Safely transition conversation state with validation */
function transitionConversation(
  current: ConversationState,
  next: ConversationState
): ConversationState | null {
  if (canTransitionConversation(current, next)) {
    return next;
  }
  console.warn(`Invalid conversation transition: ${current} -> ${next}`);
  return null;
}

/** Message lifecycle states */
type MessageState = 'streaming' | 'complete' | 'error' | 'cancelled';

/** Valid transitions for MessageState */
const MESSAGE_TRANSITIONS: Record<MessageState, MessageState[]> = {
  streaming: ['complete', 'error', 'cancelled'],
  complete: ['streaming'],  // retry/resend
  error: ['streaming'],     // retry
  cancelled: [],            // terminal
};

/** Check if a message state transition is valid */
function canTransitionMessage(from: MessageState, to: MessageState): boolean {
  return MESSAGE_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Safely transition message state with validation.
 * Returns the next state if valid, null if invalid. */
function transitionMessage(
  current: MessageState,
  next: MessageState
): MessageState | null {
  if (canTransitionMessage(current, next)) {
    return next;
  }
  console.warn(`Invalid message transition: ${current} -> ${next}`);
  return null;
}

/** Tool call lifecycle states */
type ToolCallState = 'pending' | 'completed' | 'failed' | 'cancelled';

/** Valid transitions for ToolCallState */
const TOOL_CALL_TRANSITIONS: Record<ToolCallState, ToolCallState[]> = {
  pending: ['completed', 'failed', 'cancelled'],
  completed: [],
  failed: ['pending'],      // retry
  cancelled: [],
};

/** Check if a tool call transition is valid */
function canTransitionToolCall(from: ToolCallState, to: ToolCallState): boolean {
  return TOOL_CALL_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Safely transition tool call state with validation.
 * Returns the next state if valid, null if invalid. */
function transitionToolCall(
  current: ToolCallState,
  next: ToolCallState
): ToolCallState | null {
  if (canTransitionToolCall(current, next)) {
    return next;
  }
  console.warn(`Invalid tool call transition: ${current} -> ${next}`);
  return null;
}

/** Attachment upload lifecycle states */
type AttachmentState = 'uploading' | 'verifying' | 'ready' | 'error';

/** Valid transitions for AttachmentState */
const ATTACHMENT_TRANSITIONS: Record<AttachmentState, AttachmentState[]> = {
  uploading: ['verifying', 'error'],
  verifying: ['ready', 'error'],
  ready: ['uploading', 'error'],  // replace file
  error: ['uploading'],            // retry
};

/** Check if an attachment transition is valid */
function canTransitionAttachment(from: AttachmentState, to: AttachmentState): boolean {
  return ATTACHMENT_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Safely transition attachment state with validation.
 * Returns the next state if valid, null if invalid. */
function transitionAttachment(
  current: AttachmentState,
  next: AttachmentState
): AttachmentState | null {
  if (canTransitionAttachment(current, next)) {
    return next;
  }
  console.warn(`Invalid attachment transition: ${current} -> ${next}`);
  return null;
}

interface PendingAgentApproval {
  prompt: string;
  status: ToolApprovalStatus;
  messageId?: string;
  approvalId?: string;
  callId?: string;
  conversationId?: string;
  workspaceId?: string;
  tool?: string;
  arguments?: Record<string, unknown>;
}

interface ChatMessage {
  id: string;
  from: 'user' | 'assistant';
  text: string;
  thinking?: string;
  timestamp: string;
  toolCalls?: AgentToolCall[];
  attachment?: ChatAttachment;
  attachments?: ChatAttachment[];
  phase?: string;
  duration?: number;
  status?: MessageStatus;
}

interface AgentOption {
  id: string;
  label: string;
  description?: string;
  selected?: boolean;
}

interface AgentOptionsPayload {
  title: string;
  description?: string;
  multi_select: boolean;
  options: AgentOption[];
}

function parseAgentOptions(source: string): { text: string; options?: AgentOptionsPayload } {
  const start = source.indexOf('<agent-options>');
  if (start < 0) return { text: source };
  const end = source.indexOf('</agent-options>', start);
  if (end < 0) return { text: source + "\n\nThe Agent returned an incomplete options block. Its full response is preserved; ask it to restate the choices in plain text." };
  const raw = source.slice(start + '<agent-options>'.length, end).trim();
  const text = (source.slice(0, start) + source.slice(end + '</agent-options>'.length)).trim();
  try {
    const value = JSON.parse(raw) as Partial<AgentOptionsPayload>;
    if (typeof value.title !== 'string' || !value.title.trim() || !Array.isArray(value.options) || typeof value.multi_select !== 'boolean') {
      return { text: `${text}${text ? '\n\n' : ''}The Agent's choices could not be rendered. Ask it to list them in text.` };
    }
    const seenIds = new Set<string>();
    const options = value.options
      .filter((item): item is AgentOption =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        /^[a-zA-Z0-9_-]{1,48}$/.test(item.id) &&
        typeof item.label === 'string' &&
        item.label.length > 0 &&
        item.label.length <= 100 &&
        !seenIds.has(item.id) &&
        Boolean(seenIds.add(item.id))
      )
      .slice(0, 6);
    if (options.length === 0) {
      return { text: `${text}${text ? '\n\n' : ''}The Agent returned no usable choices. Ask it to list them in text.` };
    }
    return {
      text,
      options: {
        title: value.title.slice(0, 100),
        description: typeof value.description === 'string' ? value.description.slice(0, 240) : undefined,
        multi_select: value.multi_select,
        options,
      },
    };
  } catch {
    return { text: `${text}${text ? '\n\n' : ''}The Agent's choices could not be rendered. Ask it to list them in text.` };
  }
}

function AgentOptionSelection({
  payload,
  onSubmit,
}: {
  payload: AgentOptionsPayload;
  onSubmit: (selection: string) => Promise<boolean>;
}) {
  const [selected, setSelected] = useState<string[]>(
    () => payload.options.filter((option) => option.selected).map((option) => option.id),
  );
  const [submitState, setSubmitState] = useState<
    | { status: 'idle' }
    | { status: 'submitting' }
    | { status: 'submitted' }
    | { status: 'error'; message: string }
  >({ status: 'idle' });
  const isLocked = submitState.status === 'submitting' || submitState.status === 'submitted';

  const toggle = (id: string) => {
    if (isLocked) return;
    setSelected((current) => payload.multi_select
      ? current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
      : [id]);
  };

  return (
    <section className="mt-3 rounded-xl border border-border bg-[hsl(var(--surface-1))] p-3" aria-label="Agent workflow options">
      <div className="text-xs font-semibold text-[hsl(var(--foreground))]">{payload.title}</div>
      {payload.description ? <p className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">{payload.description}</p> : null}
      <div className="mt-2 space-y-1.5">
        {payload.options.map((option) => {
          const checked = selected.includes(option.id);
          return (
            <button
              key={option.id}
              type="button"
              role={payload.multi_select ? "checkbox" : "radio"}
              aria-checked={checked}
              disabled={isLocked}
              onClick={() => toggle(option.id)}
              className="flex w-full items-start gap-2 rounded-lg border border-border bg-[hsl(var(--surface-2))] p-2 text-left transition-colors hover:bg-[hsl(var(--surface-3))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded border ${checked ? 'border-[hsl(var(--brand-yellow))] bg-[hsl(var(--brand-yellow))] text-black' : 'border-border'}`}>
                {checked ? <CheckCircle2 className="size-3" /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-medium text-[hsl(var(--foreground))]">{option.label}</span>
                {option.description ? <span className="mt-0.5 block text-[10px] text-[hsl(var(--muted-foreground))]">{option.description}</span> : null}
              </span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        disabled={isLocked || (!payload.multi_select && selected.length === 0)}
        onClick={() => {
          if (isLocked) return;
          const chosen = payload.options.filter((option) => selected.includes(option.id));
          const skipped = payload.options.filter((option) => !selected.includes(option.id));
          const selection = `My workflow selection: selected [${chosen.map((item) => `${item.id}: ${item.label}`).join('; ') || 'none'}]; not selected [${skipped.map((item) => item.id).join(', ') || 'none'}]. Continue using only selected optional steps.`;
          setSubmitState({ status: 'submitting' });
          void onSubmit(selection).then((accepted) => {
            if (accepted) {
              setSubmitState({ status: 'submitted' });
            } else {
              setSubmitState({
                status: 'error',
                message: 'The turn was not started or the conversation could not be saved. You can try again.',
              });
            }
          }).catch((error: unknown) => {
            setSubmitState({
              status: 'error',
              message: error instanceof Error ? error.message : 'The selection could not be submitted.',
            });
          });
        }}
        className="mt-3 rounded-full bg-[hsl(var(--brand-yellow))] px-3 py-1.5 text-[11px] font-semibold text-black transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitState.status === 'submitting' ? 'Starting…' : submitState.status === 'submitted' ? 'Submitted' : 'Confirm selection'}
      </button>
      {submitState.status === 'error' ? <p className="mt-2 text-[11px] text-[var(--status-danger)]" role="alert">{submitState.message}</p> : null}
    </section>
  );
}

const ATTACHMENT_NOTE_RE = /^\[Attached (image|3D mesh): (.+?)(?: \((file_id|asset_id): ([^)]+)\))?\]\n?/;

function splitAttachmentNote(text: string): { text: string; attachment?: ChatAttachment } {
  const match = text.match(ATTACHMENT_NOTE_RE);
  if (!match) return { text };
  const kind = match[1] === 'image' ? 'image' : 'mesh';
  const id = match[4];
  return {
    text: text.slice(match[0].length),
    attachment: {
      kind,
      name: match[2],
      fileId: kind === 'image' ? id : undefined,
      assetId: kind === 'mesh' ? id : undefined,
    },
  };
}

interface ThreadSummary {
  id: string;
  title: string;
  updatedAt: number;
  workspaceId?: string;
  version?: number;
}

function generateConversationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'welcome-1',
    from: 'assistant',
    text: 'Agent ready. Ask me about your 3D meshes, workflows, or upcoming tasks.',
    timestamp: 'Ready',
    status: 'complete',
  },
];

function summaryToThread(summary: {
  conversation_id: string;
  title: string;
  workspace_id?: string | null;
  updated_at?: string | null;
  version?: number;
}): ThreadSummary {
  const parsed = summary.updated_at ? Date.parse(summary.updated_at) : Number.NaN;
  return {
    id: summary.conversation_id,
    title: summary.title || 'New chat',
    updatedAt: Number.isFinite(parsed) ? parsed : Date.now(),
    workspaceId: summary.workspace_id ?? undefined,
    version: typeof summary.version === 'number' ? summary.version : 0,
  };
}

function normalizeStoredMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return INITIAL_MESSAGES;
  const messages: ChatMessage[] = [];
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index];
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (record.from !== 'user' && record.from !== 'assistant') continue;
    const from = record.from;
    let text = typeof record.text === 'string' ? record.text : '';
    let attachment =
      record.attachment && typeof record.attachment === 'object'
        ? (record.attachment as ChatAttachment)
        : undefined;
    const attachments = Array.isArray(record.attachments)
      ? record.attachments.filter((item): item is ChatAttachment =>
          Boolean(item) && typeof item === 'object' &&
          ((item as ChatAttachment).kind === 'image' || (item as ChatAttachment).kind === 'mesh') &&
          typeof (item as ChatAttachment).name === 'string',
        )
      : attachment ? [attachment] : [];
    if (from === 'user' && attachments.length === 0) {
      const split = splitAttachmentNote(text);
      if (split.attachment) {
        text = split.text;
        attachment = split.attachment;
        attachments.push(split.attachment);
      }
    }
    messages.push({
      id: typeof record.id === 'string' && record.id ? record.id : `stored-${index}`,
      from,
      text,
      thinking: typeof record.thinking === 'string' ? record.thinking : undefined,
      timestamp: typeof record.timestamp === 'string' ? record.timestamp : '',
      toolCalls: Array.isArray(record.toolCalls) ? (record.toolCalls as AgentToolCall[]) : undefined,
      attachment,
      attachments: attachments.length > 0 ? attachments : undefined,
      phase: typeof record.phase === 'string' ? record.phase : undefined,
      duration: typeof record.duration === 'number' ? record.duration : undefined,
      status: from === 'assistant' ? 'complete' : undefined,
    });
  }
  return messages.length > 0 ? messages : INITIAL_MESSAGES;
}

function titleForMessages(messages: ChatMessage[]): string {
  const firstUser = messages.find((msg) => msg.from === 'user');
  return firstUser?.text.trim().slice(0, 42) || 'New chat';
}

const SYSTEM_PROMPT_TOKENS = 1_650;
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const STARTER_CARDS = [
  {
    title: 'Generate 3D Concept',
    description: 'Draft a stylized mecha helmet',
    prompt: 'Generate a stylized mecha helmet',
    icon: Sparkles,
  },
  {
    title: 'Inspect Active Mesh',
    description: 'Analyze faces, vertices & UVs',
    prompt: 'Inspect active mesh',
    icon: Box,
  },
  {
    title: 'Build Workflow',
    description: 'Plan a multi-step 3D pipeline',
    prompt: 'Build a generation workflow',
    icon: Workflow,
  },
] as const;

const AGENT_ACTIONS: PromptAction[] = [
  { value: 'attach-image', label: 'Upload Image', description: 'Attach a reference image', icon: <ImageIcon /> },
  { value: 'attach-mesh', label: 'Upload Mesh', description: 'Attach a GLB/OBJ/FBX/STL mesh', icon: <Box /> },
  { value: 'attach-workflow', label: 'Workflow Graph', description: 'Reference current node pipeline', icon: <Workflow /> },
];

const AGENT_COMMANDS: PromptCommand[] = [
  { value: 'inspect', label: 'Inspect Mesh', description: 'Check topology, UVs & bounds', icon: <Box /> },
  { value: 'retopo', label: 'Retopo Plan', description: 'Suggest quad remesh parameters', icon: <Sparkles /> },
  { value: 'workflow', label: 'Build Workflow', description: 'Draft a formesh3d.workflow DAG', icon: <Workflow /> },
];

const FLOWCHART_EDGE_RE =
  /^\s*([a-zA-Z0-9_-]+)(?:\[\("([^"]+)"\)\]|\["([^"]+)"\]|\[([^\]]+)\]|\(([^)]+)\))?\s*-->\s*([a-zA-Z0-9_-]+)(?:\[\("([^"]+)"\)\]|\["([^"]+)"\]|\[([^\]]+)\]|\(([^)]+)\))?\s*$/;

function parseFlowchart(code: string): {
  direction: 'TD' | 'LR';
  nodes: Array<{ id: string; label: string; isDb: boolean }>;
  edges: Array<{ from: string; to: string }>;
} | null {
  const lines = code.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const header = lines[0].match(/^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i);
  if (!header) return null;
  const direction: 'TD' | 'LR' = /^L|^R/i.test(header[1]) ? 'LR' : 'TD';
  const nodeMap = new Map<string, { id: string; label: string; isDb: boolean }>();
  const edges: Array<{ from: string; to: string }> = [];

  for (const line of lines.slice(1)) {
    const m = line.match(FLOWCHART_EDGE_RE);
    if (!m) continue;
    const [, fromId, fromDb, fromQ, fromB, fromP, toId, toDb, toQ, toB, toP] = m;
    const fromLabel = fromDb || fromQ || fromB || fromP;
    const toLabel = toDb || toQ || toB || toP;
    if (!nodeMap.has(fromId)) {
      nodeMap.set(fromId, { id: fromId, label: fromLabel || fromId, isDb: Boolean(fromDb) });
    } else if (fromLabel) {
      nodeMap.set(fromId, { id: fromId, label: fromLabel, isDb: Boolean(fromDb) || nodeMap.get(fromId)!.isDb });
    }
    if (!nodeMap.has(toId)) {
      nodeMap.set(toId, { id: toId, label: toLabel || toId, isDb: Boolean(toDb) });
    } else if (toLabel) {
      nodeMap.set(toId, { id: toId, label: toLabel, isDb: Boolean(toDb) || nodeMap.get(toId)!.isDb });
    }
    edges.push({ from: fromId, to: toId });
  }
  if (edges.length === 0) return null;
  return { direction, nodes: Array.from(nodeMap.values()), edges };
}

function FlowchartBlock({ code }: { code: string }) {
  const parsed = React.useMemo(() => parseFlowchart(code), [code]);
  if (!parsed) {
    return (
      <pre className="my-2 overflow-x-auto rounded-lg bg-[hsl(var(--surface-0))] p-2.5">
        <code className="font-mono text-[11px]">{code}</code>
      </pre>
    );
  }
  const byId = new Map(parsed.nodes.map((n) => [n.id, n]));
  const hasBackEdge = (from: string, to: string) => {
    const fromIdx = parsed.nodes.findIndex((n) => n.id === from);
    const toIdx = parsed.nodes.findIndex((n) => n.id === to);
    return toIdx < fromIdx;
  };
  const nextByFrom = new Map<string, string[]>();
  const backEdges: Array<{ from: string; to: string }> = [];
  for (const e of parsed.edges) {
    if (hasBackEdge(e.from, e.to)) {
      backEdges.push(e);
      continue;
    }
    const list = nextByFrom.get(e.from) ?? [];
    list.push(e.to);
    nextByFrom.set(e.from, list);
  }

  // Group nodes into topological levels (BFS from order 0).
  const levelMap = new Map<string, number>();
  for (const n of parsed.nodes) levelMap.set(n.id, 0);
  for (let i = 0; i < parsed.nodes.length; i++) {
    for (const [from, tos] of nextByFrom) {
      const fl = levelMap.get(from) ?? 0;
      for (const to of tos) {
        if ((levelMap.get(to) ?? 0) < fl + 1) levelMap.set(to, fl + 1);
      }
    }
  }
  const levels: Array<Array<{ id: string; label: string; isDb: boolean }>> = [];
  for (const n of parsed.nodes) {
    const lv = levelMap.get(n.id) ?? 0;
    while (levels.length <= lv) levels.push([]);
    levels[lv].push(n);
  }

  const isHorizontal = parsed.direction === 'LR';
  return (
    <div className="my-2 overflow-x-auto rounded-xl border border-border bg-[hsl(var(--surface-1))] p-3">
      <div className="mb-2 flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
        <span>Diagram</span>
        <span className="font-mono">{parsed.direction}</span>
      </div>
      <div className={`flex ${isHorizontal ? 'flex-row items-center' : 'flex-col items-center'} gap-1.5`}>
        {levels.map((row, idx) => (
          <React.Fragment key={idx}>
            <div className={`flex flex-wrap items-center justify-center gap-2 ${isHorizontal ? 'flex-col' : 'flex-row'}`}>
              {row.map((node) => (
                <div
                  key={node.id}
                  className={`rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-medium leading-tight ${
                    node.isDb
                      ? 'rounded-full border-[hsl(var(--brand-yellow))]/60 bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))]'
                      : 'border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))]'
                  }`}
                >
                  {node.label}
                </div>
              ))}
            </div>
            {idx < levels.length - 1 ? (
              <span
                aria-hidden="true"
                className="select-none text-[12px] leading-none text-[hsl(var(--brand-yellow))]"
              >
                {isHorizontal ? '→' : '↓'}
              </span>
            ) : null}
          </React.Fragment>
        ))}
      </div>
      {backEdges.length > 0 ? (
        <div className="mt-2 flex flex-wrap justify-center gap-1.5 border-t border-border pt-2">
          {backEdges.map((edge, idx) => (
            <span
              key={idx}
              className="rounded-md bg-[hsl(var(--surface-2))] px-2 py-0.5 text-[10px] text-[hsl(var(--muted-foreground))]"
            >
              ↺ {byId.get(edge.from)?.label ?? edge.from} → {byId.get(edge.to)?.label ?? edge.to}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

type GeneratedMeshJobPayload = {
  status?: string;
  error?: string | null;
  workspace_id?: string;
  route_path?: string;
  active_mesh_asset_id?: string;
  active_mesh_asset?: { asset_id?: string } | null;
  result?: { asset_id?: string; error?: string; workspace_id?: string } | null;
};

function GeneratedMeshCard({
  toolCall,
  onStatusChange,
}: {
  toolCall: AgentToolCall;
  onStatusChange: (invocationId: string, status: "completed" | "failed" | "cancelled", detail?: string) => void;
}) {
  const router = useRouter();
  const jobId = toolCall.job_id;
  const [thumbnailUrl, setThumbnailUrl] = useState<string | undefined>(toolCall.thumbnail_url);
  const [workspaceId, setWorkspaceId] = useState<string | undefined>(toolCall.workspace_id);
  const [routePath, setRoutePath] = useState<string | undefined>(toolCall.route_path);
  const [jobStatus, setJobStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>(toolCall.error);
  const [isOpening, setIsOpening] = useState(false);

  useEffect(() => {
    if (!jobId || thumbnailUrl || error || toolCall.status === 'failed') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const raw = (await getApiClient().getJobStatus(jobId)) as unknown as GeneratedMeshJobPayload;
        if (cancelled) return;
        const status = String(raw.status || '').toLowerCase();
        setJobStatus(status);
        const resolvedWorkspace = raw.workspace_id || raw.result?.workspace_id;
        if (resolvedWorkspace) setWorkspaceId(String(resolvedWorkspace));
        const resolvedRoute =
          typeof raw.route_path === 'string' && raw.route_path.startsWith('/workspace/')
            ? raw.route_path
            : resolvedWorkspace
              ? `/workspace/generate/${encodeURIComponent(String(resolvedWorkspace))}`
              : undefined;
        if (resolvedRoute) setRoutePath(resolvedRoute);
        const resolvedAsset = raw.active_mesh_asset_id || raw.active_mesh_asset?.asset_id || raw.result?.asset_id;
        if (status === 'completed') {
          setThumbnailUrl(`/api/v1/system/jobs/${encodeURIComponent(String(resolvedAsset || jobId))}/thumbnail`);
          onStatusChange(toolCall.call_id || jobId, 'completed', 'Generation completed');
          return;
        }
        if (['failed', 'cancelled', 'error', 'interrupted'].includes(status)) {
          const detail = raw.error || raw.result?.error || `Generation ${status}`;
          setError(detail);
          onStatusChange(
            toolCall.call_id || jobId,
            status === 'cancelled' ? 'cancelled' : 'failed',
            detail,
          );
          return;
        }
        timer = setTimeout(() => { void poll(); }, 2500);
      } catch (err: unknown) {
        if (cancelled) return;
        const status = typeof err === 'object' && err !== null && 'status' in err
          ? (err as { status?: number }).status
          : undefined;
        if (status === 404) {
          setError('Mesh job was not found.');
          onStatusChange(toolCall.call_id || jobId, 'failed', 'Mesh job was not found.');
          return;
        }
        timer = setTimeout(() => { void poll(); }, 4000);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, thumbnailUrl, error, toolCall.status, toolCall.call_id, onStatusChange]);

  const handleOpen = useCallback(async () => {
    if (isOpening) return;
    setIsOpening(true);
    try {
      let target = routePath || (workspaceId ? `/workspace/generate/${encodeURIComponent(workspaceId)}` : undefined);
      if (!target && jobId) {
        // Only re-fetch if we don't have the target yet
        const raw = (await getApiClient().getJobStatus(jobId)) as unknown as GeneratedMeshJobPayload;
        const resolvedWorkspace = raw.workspace_id || raw.result?.workspace_id;
        target =
          typeof raw.route_path === 'string' && raw.route_path.startsWith('/workspace/')
            ? raw.route_path
            : resolvedWorkspace
              ? `/workspace/generate/${encodeURIComponent(String(resolvedWorkspace))}`
              : undefined;
      }
      if (!target) {
        toast.error('The generated mesh workspace is not ready yet.');
        return;
      }
      router.push(target);
    } catch {
      toast.error('Could not open the generated mesh.');
    } finally {
      setIsOpening(false);
    }
  }, [isOpening, routePath, workspaceId, jobId, router]);

  return (
    <div className="w-[260px] max-w-full">
      <button
        type="button"
        onClick={() => { void handleOpen(); }}
        disabled={isOpening}
        aria-label="Load generated mesh in the Generate panel"
        aria-busy={!thumbnailUrl && !error}
        className="group relative block w-full overflow-hidden rounded-xl border border-border bg-[hsl(var(--surface-2))] text-left shadow-sm transition-colors hover:border-[hsl(var(--foreground))]/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait cursor-pointer"
      >
        <div className="relative flex h-40 w-full items-center justify-center bg-[hsl(var(--surface-1))]">
          {thumbnailUrl ? (
            <img
              src={thumbnailUrl}
              alt="Generated mesh thumbnail"
              loading="lazy"
              className="h-full w-full object-contain"
            />
          ) : error ? (
            <span className="px-3 text-center text-[11px] text-[var(--status-danger)]">{error}</span>
          ) : (
            <span className="flex items-center gap-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
              <PrecisionRingLoader size="sm" />
              {jobStatus === 'completed' ? 'Loading preview…' : 'Generating mesh…'}
            </span>
          )}
          {thumbnailUrl ? (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55 text-xs font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
              Click to load
            </span>
          ) : null}
        </div>
      </button>
    </div>
  );
}

const ChatMessageRow = React.memo(function ChatMessageRow({
  msg,
  onRetry,
  agentName,
  agentAvatarUrl,
  onOperationStatusChange,
  onSubmitOptions,
}: {
  msg: ChatMessage;
  onRetry?: () => void;
  agentName?: string;
  agentAvatarUrl?: string | null;
  onOperationStatusChange: (
    invocationId: string,
    status: "completed" | "failed" | "cancelled",
    detail?: string,
  ) => void;
  onSubmitOptions: (selection: string) => Promise<boolean>;
}) {
  const parsedOptions = parseAgentOptions(msg.text);
  return (
    <Message from={msg.from} className="group/msg" animateIn>
      <MessageAvatar className={msg.from === 'assistant' ? 'border-[hsl(var(--brand-yellow))]/40' : undefined}>
        {msg.from === 'assistant' ? (
          <img
            src={agentAvatarUrl || DEFAULT_AGENT_AVATAR}
            alt={agentName || 'Hina'}
            className="h-full w-full rounded-full object-cover"
          />
        ) : (
          <User className="h-3.5 w-3.5" />
        )}
      </MessageAvatar>
      <MessageContent>
        <MessageHeader>
          <span className="font-medium text-[hsl(var(--foreground))]">
            {msg.from === 'assistant' ? (agentName || 'Hina') : 'You'}
          </span>
          <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
            {msg.timestamp}
          </span>
        </MessageHeader>
        {msg.from === 'user' && (msg.attachments?.length || msg.attachment) ? (
          <div className="mb-2 flex max-w-full flex-wrap gap-2">
            {(msg.attachments?.length ? msg.attachments : msg.attachment ? [msg.attachment] : []).map((attachment, index) => (
              <div key={`${attachment.kind}-${attachment.fileId || attachment.assetId || index}`} className="w-[220px] max-w-full">
                <Card size="compact" className="gap-0 overflow-hidden border-border bg-[hsl(var(--surface-2))] py-0 text-[hsl(var(--foreground))] shadow-sm">
                  <div className="flex h-28 w-full items-center justify-center bg-[hsl(var(--surface-1))] p-2">
                    {attachmentPreviewSrc(attachment) ? (
                      <img src={attachmentPreviewSrc(attachment)} alt={attachment.name} className="max-h-24 w-full rounded-lg object-contain" />
                    ) : <Box className="h-12 w-12 text-[hsl(var(--brand-yellow))]" />}
                  </div>
                  <CardHeader className="gap-0.5 border-t border-border px-3 py-2">
                    <CardTitle as="div" className="truncate text-[11px] font-medium">{attachment.name}</CardTitle>
                    <CardDescription className="text-[10px] text-[hsl(var(--muted-foreground))]">
                      {attachment.kind === 'image' ? 'Reference image' : 'Reference 3D mesh'}
                    </CardDescription>
                  </CardHeader>
                </Card>
              </div>
            ))}
          </div>
        ) : null}
        <MessageBubble variant={msg.from === 'user' ? 'solid' : 'outline'} animateIn>
          <MessageBubbleContent
            className={
              msg.from === 'user'
                ? 'space-y-2 border border-border bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))]'
                : 'max-w-[92%] space-y-2.5 border border-border bg-[hsl(var(--surface-1))] px-3.5 py-2.5 text-[hsl(var(--foreground))] shadow-sm'
            }
            style={
              msg.from === 'user'
                ? { background: 'hsl(var(--surface-3))', color: 'hsl(var(--foreground))' }
                : undefined
            }
          >
            {msg.from === 'assistant' && ((msg.thinking && msg.thinking.trim()) || (msg.status === 'streaming' && !(msg.toolCalls && msg.toolCalls.length > 0))) ? (
              <div className="rounded-lg border border-border bg-[hsl(var(--surface-2))] px-2.5 py-1">
                <AgentActivity
                  items={(msg.thinking && msg.thinking.trim())
                    ? msg.thinking
                        .split('\n')
                        .filter((line) => line.trim().length > 0)
                        .map((line, index) => ({
                          id: `${msg.id}-thinking-${index}`,
                          type: 'text' as const,
                          content: line,
                        }))
                    : []}
                  contentType="text"
                  status={
                    msg.status === 'streaming'
                      ? 'working'
                      : msg.status === 'error'
                        ? 'failed'
                        : msg.status === 'cancelled'
                          ? 'cancelled'
                          : 'complete'
                  }
                  activeLabel={msg.phase || 'Thinking…'}
                  duration={msg.duration ?? 1}
                  collapseOnComplete={true}
                  className="text-xs"
                />
              </div>
            ) : null}
            {msg.from === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0 ? (
              <>
                <AgentExecutionTimeline toolCalls={msg.toolCalls} messageStatus={msg.status ?? 'complete'} hasThinking={Boolean(msg.thinking?.trim())} phase={msg.phase} />
                <div className="mb-2 flex flex-col gap-1.5">
                {msg.toolCalls.map((tc, index) => {
                  if (tc.tool === 'generate_mesh' && tc.job_id && tc.status !== 'failed' && !tc.error) {
                    return <GeneratedMeshCard key={`${msg.id}-mesh-${index}`} toolCall={tc} onStatusChange={onOperationStatusChange} />;
                  }
                  if (tc.operation_id && tc.workspace_id) {
                    return (
                      <AgentOperationResult
                        key={`${msg.id}-operation-${index}`}
                        operationId={tc.operation_id}
                        workspaceId={tc.workspace_id}
                        tool={tc.tool}
                        invocationId={tc.call_id}
                        onStatusChange={onOperationStatusChange}
                      />
                    );
                  }
                  if (tc.job_id) {
                    return (
                      <AgentJobResult
                        key={`${msg.id}-job-${index}`}
                        jobId={tc.job_id}
                        workspaceId={tc.workspace_id}
                        tool={tc.tool}
                        invocationId={tc.call_id}
                        onStatusChange={onOperationStatusChange}
                      />
                    );
                  }
                  const outputText = tc.error
                    ? `Error: ${tc.error}`
                    : tc.result_summary || (tc.operation_id ? `Operation ID: ${tc.operation_id}` : '');
                  if (!outputText && tc.status !== 'pending') return null;
                  const resultStatus =
                    tc.status === 'pending'
                      ? 'running'
                      : tc.status === 'cancelled'
                        ? 'cancelled'
                        : tc.status === 'failed' || tc.error
                          ? 'error'
                          : 'success';
                  return (
                    <ToolResult
                      key={`${msg.id}-tr-${index}`}
                      tool={tc.tool}
                      title={tc.tool.replace(/_/g, ' ')}
                      status={resultStatus}
                      kind="request"
                      meta={tc.operation_id ? `op:${tc.operation_id.slice(0, 8)}` : undefined}
                      defaultOpen={false}
                      collapseOnComplete={true}
                      copyText={outputText || undefined}
                    >
                      <ToolResultOutput>
                        {outputText || 'Running tool…'}
                      </ToolResultOutput>
                    </ToolResult>
                  );
                })}
                </div>
              </>
            ) : null}
            {msg.from === 'assistant' && msg.id !== 'welcome-1' ? (
              <StreamingResponse
                status={msg.status === 'streaming' ? 'streaming' : 'complete'}
                copyText={parsedOptions.text}
              >
                <div className="text-[13px] leading-[1.55] text-[hsl(var(--foreground))] [&_h1]:mt-3 [&_h1]:mb-1.5 [&_h1]:text-sm [&_h1]:font-semibold [&_h2]:mt-2.5 [&_h2]:mb-1 [&_h2]:text-[13px] [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:mb-1 [&_h3]:text-[13px] [&_h3]:font-medium [&_p]:my-0 [&_p+p]:mt-2.5 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-4 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-4 [&_li]:my-0 [&_strong]:font-semibold [&_code]:rounded [&_code]:bg-[hsl(var(--surface-2))] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11px] [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-[hsl(var(--surface-0))] [&_pre]:p-2.5 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_a]:underline [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      pre: ({ children }) => {
                        const child = React.isValidElement<{ className?: string; children?: React.ReactNode }>(children)
                          ? children
                          : null;
                        const raw = child ? String(child.props.children ?? '').replace(/\n$/, '') : '';
                        const cls = child?.props.className || '';
                        if (
                          child &&
                          (cls === 'language-mermaid' || /^(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)\b/i.test(raw.trim()))
                        ) {
                          return <FlowchartBlock code={raw} />;
                        }
                        return <pre>{children}</pre>;
                      },
                      img: ({ src, alt }) => {
                        const safeSrc =
                          typeof src === 'string' &&
                          /^\/agent\/[a-zA-Z0-9_/-]+\.(png|jpe?g|webp)$/i.test(src) &&
                          !src.includes('..')
                            ? src
                            : null;
                        if (!safeSrc) return null;
                        return (
                          <span className="my-2 block">
                            <img
                              src={safeSrc}
                              alt={alt || 'Agent guide'}
                              loading="lazy"
                              className="max-h-64 w-auto max-w-full rounded-xl border border-border bg-[hsl(var(--surface-1))] object-contain"
                            />
                            {alt ? (
                              <span className="mt-1 block text-[10px] text-[hsl(var(--muted-foreground))]">
                                {alt}
                              </span>
                            ) : null}
                          </span>
                        );
                      },
                      a: ({ href, children }) => {
                        const safeHref =
                          typeof href === 'string' &&
                          !href.startsWith('//') &&
                          (href.startsWith('https://') ||
                            href.startsWith('http://') ||
                            href.startsWith('/'))
                            ? href
                            : null;
                        if (!safeHref) return <span>{children}</span>;
                        return (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="break-words font-medium text-[hsl(var(--brand-yellow))] underline decoration-[hsl(var(--brand-yellow))]/50 underline-offset-2 hover:decoration-[hsl(var(--brand-yellow))]"
                          >
                            {children}
                          </a>
                        );
                      },
                    }}
                  >
                    {parsedOptions.text}
                  </ReactMarkdown>
                  {parsedOptions.options && msg.status !== 'streaming' ? (
                    <AgentOptionSelection payload={parsedOptions.options} onSubmit={onSubmitOptions} />
                  ) : null}
                </div>
              </StreamingResponse>
            ) : (
              <p className="whitespace-pre-wrap">{msg.text}</p>
            )}
          </MessageBubbleContent>
        </MessageBubble>
        {msg.from === 'user' && onRetry ? (
          <MessageFooter className="justify-end">
            <button
              type="button"
              onClick={onRetry}
              title="Resend message"
              aria-label="Resend message"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Resend</span>
            </button>
          </MessageFooter>
        ) : null}
      </MessageContent>
    </Message>
  );
});

export const AgentPanel: React.FC = () => {
  const { activeTool } = useWorkspaceTool();
  const { workspaceId, selectedAssetId, currentAsset, refreshAssets } = useWorkspaceAssets();

  const {
    isResponding,
    isUnconfigured,
    sendMessageStream,
    stopGeneration,
    clearConversation,
    setConversationId,
    compactConversation,
    checkHealth,
  } = useAgent({
    workspaceId: workspaceId ?? undefined,
    autoConnect: true,
  });

  const pathname = usePathname();
  const pathConversationId = React.useMemo(
    () => parseAgentConversationId(pathname || ''),
    [pathname],
  );
  const [routeConversationId, setRouteConversationId] = useState<string | null>(pathConversationId);
  useEffect(() => {
    setRouteConversationId(pathConversationId);
  }, [pathConversationId]);
  useEffect(() => {
    const handlePopState = () => {
      setRouteConversationId(parseAgentConversationId(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [threadsStatus, setThreadsStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const [threadsReloadToken, setThreadsReloadToken] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [agentWorkflowSync, setAgentWorkflowSync] = useState<ExternalAgentWorkflow | null>(null);
  const [agentActivities, setAgentActivities] = useState<AgentWorkspaceActivity[]>([]);
  const [agentSettings, setAgentSettings] = useState<AgentPersonaSettings>(DEFAULT_AGENT_SETTINGS);
  const [sessionEffort, setSessionEffort] = useState<AgentPersonaSettings['reasoningEffort'] | null>(null);
  const [modelOptions, setModelOptions] = useState<AgentModelOptions | null>(null);
  const [availableModels, setAvailableModels] = useState<AgentModelSummary[]>([]);
  const [isSwitchingModel, setIsSwitchingModel] = useState(false);
  const modelOptionsSeqRef = useRef(0);
  const modelsListSeqRef = useRef(0);
  const switchingModelRef = useRef(false);
  const compactingRef = useRef(false);
  const uploadPickerSeqRef = useRef(0);

  const toggleSettingsPanel = useCallback(() => {
    setIsDraggingFile(false);
    setHistoryOpen(false);
    setChatCollapsed(false);
    setSettingsOpen((prev) => !prev);
  }, []);

  useEffect(() => {
    const seq = ++modelOptionsSeqRef.current;
    let cancelled = false;
    setModelOptions(null);
    void checkHealth();
    void getApiClient()
      .getAgentModelOptions()
      .then((options) => {
        if (cancelled || seq !== modelOptionsSeqRef.current) return;
        setModelOptions(options);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [agentSettings.apiBaseUrl, agentSettings.apiModel, agentSettings.apiKeyConfigured, checkHealth]);

  useEffect(() => {
    const seq = ++modelsListSeqRef.current;
    const baseUrl = (agentSettings.apiBaseUrl ?? '').trim();
    if (!baseUrl || !agentSettings.apiKeyConfigured) {
      setAvailableModels([]);
      return;
    }
    let cancelled = false;
    void getApiClient()
      .listAgentModels({ apiBaseUrl: baseUrl })
      .then((res) => {
        if (cancelled || seq !== modelsListSeqRef.current) return;
        setAvailableModels(res.models ?? []);
      })
      .catch(() => {
        if (!cancelled && seq === modelsListSeqRef.current) setAvailableModels([]);
      });
    return () => {
      cancelled = true;
    };
  }, [agentSettings.apiBaseUrl, agentSettings.apiKeyConfigured]);

  const handleSelectChatModel = useCallback(
    async (nextModel: string) => {
      if (!nextModel || nextModel === agentSettings.apiModel || switchingModelRef.current || isResponding) return;
      switchingModelRef.current = true;
      setIsSwitchingModel(true);
      try {
        const saved = await saveAgentSettings({ ...agentSettings, apiModel: nextModel });
        setAgentSettings(saved);
        setSessionEffort(null);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to switch agent model.');
      } finally {
        switchingModelRef.current = false;
        setIsSwitchingModel(false);
      }
    },
    [agentSettings, isResponding]
  );

  useEffect(() => {
    setAgentSettings(loadAgentSettings());
    let cancelled = false;
    void fetch('/api/v1/agent/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Partial<AgentPersonaSettings> | null) => {
        if (cancelled || !data) return;
        const hydrated = normalizeAgentSettings(data);
        setAgentSettings(hydrated);
        try {
          window.localStorage.setItem('formesh3d-agent-settings', JSON.stringify(hydrated));
        } catch {
          // Ignore storage quota errors
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const [conversationStatus, setConversationStatus] = useState<
    'draft' | 'loading' | 'ready' | 'not_found' | 'error'
  >(pathConversationId ? 'loading' : 'draft');
  const [conversationError, setConversationError] = useState<string | null>(null);
  const [conversationReloadToken, setConversationReloadToken] = useState(0);
  const [messages, setMessagesState] = useState<ChatMessage[]>(INITIAL_MESSAGES);
  const messagesRef = useRef<ChatMessage[]>(INITIAL_MESSAGES);
  const loadedConversationIdRef = useRef<string | null>(null);
  const pendingSaveRef = useRef<Promise<boolean> | null>(null);
  const saveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const deletedConversationIdsRef = useRef<Set<string>>(new Set());
  const conversationVersionsRef = useRef<Map<string, number>>(new Map());
  const activeConversationIdRef = useRef<string | null>(routeConversationId);
  const activeWorkspaceIdRef = useRef<string | undefined>(workspaceId ?? undefined);

  useEffect(() => {
    const conversationChanged = activeConversationIdRef.current !== routeConversationId;
    const workspaceChanged = activeWorkspaceIdRef.current !== (workspaceId ?? undefined);
    if (conversationChanged) activeConversationIdRef.current = routeConversationId;
    if (workspaceChanged) activeWorkspaceIdRef.current = workspaceId ?? undefined;
    if ((conversationChanged || workspaceChanged) && isResponding) stopGeneration();
  }, [routeConversationId, workspaceId, isResponding, stopGeneration]);

  const replaceMessages = useCallback((next: ChatMessage[]) => {
    messagesRef.current = next;
    setMessagesState(next);
  }, []);

  const updateMessages = useCallback(
    (updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
      const next = typeof updater === 'function' ? updater(messagesRef.current) : updater;
      messagesRef.current = next;
      setMessagesState(next);
    },
    [],
  );

  const navigateToConversation = useCallback((id: string | null) => {
    const target = id ? `/workspace/agent/c/${encodeURIComponent(id)}` : '/workspace/agent';
    if (typeof window !== 'undefined' && window.location.pathname !== target) {
      window.history.pushState({ conversationId: id }, '', target);
    }
    setRouteConversationId(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setThreadsStatus('loading');
    setThreadsError(null);
    void getApiClient()
      .listAgentConversations()
      .then((res) => {
        if (cancelled) return;
        const conversations = res.conversations ?? [];
        for (const conversation of conversations) {
          conversationVersionsRef.current.set(
            conversation.conversation_id,
            typeof conversation.version === 'number' ? conversation.version : 0,
          );
        }
        setThreads(conversations.map(summaryToThread));
        setThreadsStatus('ready');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setThreadsStatus('error');
        setThreadsError(err instanceof Error ? err.message : 'Failed to load conversations');
      });
    return () => {
      cancelled = true;
    };
  }, [threadsReloadToken]);

  useEffect(() => {
    setTodos([]);
    setAgentActivities([]);
    setPendingApproval(null);
    if (!routeConversationId) {
      loadedConversationIdRef.current = null;
      replaceMessages(INITIAL_MESSAGES);
      setAgentWorkflowSync((prev) => ({ nonce: (prev?.nonce ?? 0) + 1, reset: true }));
      setConversationError(null);
      setConversationStatus(s => transitionConversation(s, 'draft') ?? s);
      setConversationId(undefined);
      return;
    }

    setConversationId(routeConversationId);
    if (loadedConversationIdRef.current === routeConversationId) {
      setConversationError(null);
      setConversationStatus(s => transitionConversation(s, 'ready') ?? s);
      return;
    }

    let cancelled = false;
    setConversationStatus(s => transitionConversation(s, 'loading') ?? s);
    setConversationError(null);
    void getApiClient()
      .getAgentConversation(routeConversationId)
      .then((conversation) => {
        if (cancelled) return;
        loadedConversationIdRef.current = conversation.conversation_id;
        conversationVersionsRef.current.set(
          conversation.conversation_id,
          typeof conversation.version === 'number' ? conversation.version : 0,
        );
        const hydrated = normalizeStoredMessages(conversation.messages);
        replaceMessages(hydrated);
        const restoredWorkflow: Partial<ExternalAgentWorkflow> = {};
        let hasRestoredWorkflow = false;
        for (const msg of hydrated) {
          for (const tc of msg.toolCalls ?? []) {
            if (tc.workflow_definition || tc.workflow_id || tc.run_id || tc.workflow_run) {
              hasRestoredWorkflow = true;
              restoredWorkflow.workflowId = tc.workflow_id ?? restoredWorkflow.workflowId ?? null;
              restoredWorkflow.runId = tc.run_id ?? restoredWorkflow.runId ?? null;
              restoredWorkflow.definition = tc.workflow_definition ?? restoredWorkflow.definition ?? null;
              restoredWorkflow.runRecord = tc.workflow_run ?? restoredWorkflow.runRecord ?? null;
            }
          }
        }
        if (hasRestoredWorkflow) {
          setAgentWorkflowSync((prev) => ({
            nonce: (prev?.nonce ?? 0) + 1,
            ...restoredWorkflow,
          }));
        } else {
          setAgentWorkflowSync((prev) => ({ nonce: (prev?.nonce ?? 0) + 1, reset: true }));
        }
        const summary = summaryToThread(conversation);
        setThreads((prev) => {
          const exists = prev.some((thread) => thread.id === summary.id);
          const next = exists
            ? prev.map((thread) => (thread.id === summary.id ? summary : thread))
            : [summary, ...prev];
          return next.sort((a, b) => b.updatedAt - a.updatedAt);
        });
        setConversationStatus(s => transitionConversation(s, 'ready') ?? s);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const status = typeof err === 'object' && err !== null && 'status' in err
          ? (err as { status?: number }).status
          : undefined;
        if (status === 404) {
          setConversationStatus(s => transitionConversation(s, 'not_found') ?? s);
          setConversationError('This conversation no longer exists.');
        } else {
          setConversationStatus(s => transitionConversation(s, 'error') ?? s);
          setConversationError(err instanceof Error ? err.message : 'Failed to load conversation');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [routeConversationId, conversationReloadToken, replaceMessages, setConversationId]);

  const persistConversation = useCallback(
    (conversationId: string, nextMessages: ChatMessage[]): Promise<boolean> => {
      if (deletedConversationIdsRef.current.has(conversationId)) {
        return Promise.resolve(false);
      }
      const title = titleForMessages(nextMessages);
      const attachmentWorkspaceId = nextMessages
        .flatMap((message) => message.attachments ?? (message.attachment ? [message.attachment] : []))
        .map((attachment) => attachment.workspaceId)
        .find((id): id is string => Boolean(id));
      const serialized = nextMessages.map((message) => ({
        ...message,
        status: message.status === 'streaming' ? ('complete' as const) : message.status,
        phase: undefined,
      }));
      const savePromise = saveQueueRef.current.catch(() => false).then(async () => {
        if (deletedConversationIdsRef.current.has(conversationId)) return false;
        try {
          const expectedVersion = conversationVersionsRef.current.get(conversationId) ?? 0;
          const saved = await getApiClient().upsertAgentConversation(conversationId, {
            title,
            workspace_id: workspaceId || attachmentWorkspaceId || undefined,
            expected_version: expectedVersion,
            messages: serialized as unknown as Array<Record<string, unknown>>,
          });
          if (typeof saved.version === 'number') {
            conversationVersionsRef.current.set(conversationId, saved.version);
          }
          if (deletedConversationIdsRef.current.has(conversationId)) return false;
          const summary = summaryToThread(saved);
          setThreads((prev) => {
            const exists = prev.some((thread) => thread.id === summary.id);
            const next = exists
              ? prev.map((thread) => (thread.id === summary.id ? summary : thread))
              : [summary, ...prev];
            return next.sort((a, b) => b.updatedAt - a.updatedAt);
          });
          return true;
        } catch (err: unknown) {
          toast.error(err instanceof Error ? `Failed to save chat: ${err.message}` : 'Failed to save chat');
          return false;
        }
      });
      saveQueueRef.current = savePromise;
      pendingSaveRef.current = savePromise;
      return savePromise;
    },
    [workspaceId],
  );

  const [todos, setTodos] = useState<TodoItem[]>([]);
  const handleOperationStatusChange = useCallback((
    invocationId: string,
    status: "completed" | "failed" | "cancelled",
    detail?: string,
  ) => {
    if (!messagesRef.current.some((message) => message.toolCalls?.some((call) => (call.call_id || call.operation_id) === invocationId))) {
      return;
    }
    setTodos((previous) => previous.map((item) =>
      item.id === invocationId ? { ...item, status, detail: detail || item.detail } : item
    ));
    const nextMessages = messagesRef.current.map((message) => ({
      ...message,
      toolCalls: message.toolCalls?.map((call) => (call.call_id || call.operation_id) === invocationId
        ? {
            ...call,
            status,
            ...(status === "failed" ? { error: detail || call.error || "Operation failed." } : {}),
            ...(status === "cancelled" ? { error: detail || call.error } : {}),
            ...(status === "completed" ? { error: undefined } : {}),
          }
        : call),
    }));
    updateMessages(nextMessages);
    if (routeConversationId) void persistConversation(routeConversationId, nextMessages);
  }, [routeConversationId, persistConversation, updateMessages]);
  const [pendingApproval, setPendingApproval] = useState<PendingAgentApproval | null>(null);

  useEffect(() => {
    if (pendingApproval?.conversationId && pendingApproval.conversationId !== routeConversationId) {
      setPendingApproval(null);
    }
  }, [routeConversationId, pendingApproval?.conversationId]);

  const applyApprovalSnapshot = useCallback((
    current: PendingAgentApproval,
    snapshot: AgentToolApprovalStatus,
  ) => {
    const activeConversationId = routeConversationId;
    const callId = current.callId || snapshot.call_id;
    const hasPendingMessage = Boolean(current.messageId) && messagesRef.current.some((message) =>
      message.id === current.messageId && message.toolCalls?.some((call) => call.call_id === callId),
    );
    if (!hasPendingMessage || (current.conversationId && activeConversationId && current.conversationId !== activeConversationId)) {
      return;
    }
    if (snapshot.status === 'pending') {
      setPendingApproval((previous) => previous?.approvalId === current.approvalId
        ? { ...current, status: 'pending', prompt: 'The server confirms this approval is still pending. You may approve once or deny it.' }
        : previous);
      return;
    }
    if (snapshot.status === 'running') {
      setPendingApproval((previous) => previous?.approvalId === current.approvalId
        ? { ...current, status: 'running', prompt: 'Approval was consumed. The server is still resolving the exact tool invocation.' }
        : previous);
      return;
    }
    if (snapshot.status === 'unknown') {
      setPendingApproval((previous) => previous?.approvalId === current.approvalId
        ? { ...current, status: 'error', prompt: 'The server could not determine the approval outcome. Check status again before taking any action.' }
        : previous);
      return;
    }

    const completed = snapshot.status === 'completed';
    const result = snapshot.result && typeof snapshot.result === 'object' ? snapshot.result : {};
    const resultString = (key: string) => typeof result[key] === 'string' ? result[key] as string : undefined;
    const error = snapshot.error || (
      snapshot.status === 'denied' ? 'Denied by user'
        : snapshot.status === 'expired' ? 'Approval expired before execution'
          : 'Approved tool execution failed'
    );
    const operationId = resultString('operation_id');
    const jobId = resultString('job_id');
    const resultSummary = resultString('result_summary') || resultString('message');
    const resultStatus = resultString('status') || resultString('state') || '';
    const operationRunning = completed && Boolean(operationId || jobId) &&
      /\b(?:queued|running|processing|pending)\b/i.test(`${resultStatus} ${resultSummary || ''}`);
    const nextMessages = messagesRef.current.map((message) => message.id !== current.messageId
      ? message
      : {
          ...message,
          phase: completed ? 'Approved action accepted' : 'Approved action did not complete',
          toolCalls: (message.toolCalls || []).map((call) => call.call_id !== callId
            ? call
            : {
                ...call,
                status: completed ? 'completed' as const : 'failed' as const,
                operation_id: operationId || call.operation_id,
                job_id: jobId || call.job_id,
                workspace_id: resultString('workspace_id') || snapshot.workspace_id || call.workspace_id,
                asset_id: resultString('asset_id') || call.asset_id,
                route_path: resultString('route_path') || call.route_path,
                thumbnail_url: resultString('thumbnail_url') || call.thumbnail_url,
                result_summary: resultSummary || (operationRunning ? 'Operation queued; waiting for its terminal status.' : completed ? 'Action accepted by the backend.' : undefined),
                error: completed ? undefined : error,
              }),
        });
    updateMessages(nextMessages);
    const conversationId = current.conversationId || routeConversationId;
    if (conversationId) void persistConversation(conversationId, nextMessages);
    setTodos((previous) => previous.map((item) => item.id === callId
      ? {
          ...item,
          status: completed ? operationRunning ? 'in-progress' : 'completed' : 'failed',
          detail: completed ? resultSummary || (operationRunning ? 'Operation queued; waiting for its terminal status.' : 'Action accepted.') : error,
        }
      : item));
    setPendingApproval((previous) => previous?.approvalId === current.approvalId
      ? {
          ...current,
          status: completed ? 'complete' : snapshot.status === 'denied' ? 'denied' : 'error',
          prompt: completed ? resultString('result_summary') || 'Action accepted. Its operation may continue in the workspace.' : error,
        }
      : previous);
  }, [persistConversation, routeConversationId, updateMessages]);

  const reconcileApprovalStatus = useCallback(async (current?: PendingAgentApproval) => {
    const target = current || pendingApproval;
    if (!target?.approvalId) return;
    setPendingApproval((previous) => previous?.approvalId === target.approvalId
      ? { ...previous, status: 'running', prompt: 'Checking authoritative approval and invocation status…' }
      : previous);
    try {
      const snapshot = await getApiClient().getAgentToolApprovalStatus(target.approvalId);
      applyApprovalSnapshot(target, snapshot);
    } catch (error: unknown) {
      setPendingApproval((previous) => previous?.approvalId === target.approvalId
        ? {
            ...previous,
            status: 'error',
            prompt: error instanceof Error
              ? `Could not verify approval status: ${error.message}. Check status again before retrying.`
              : 'Could not verify approval status. Check status again before retrying.',
          }
        : previous);
    }
  }, [applyApprovalSnapshot, pendingApproval]);

  useEffect(() => {
    const current = pendingApproval;
    if (!current?.approvalId || current.status !== 'running') return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const snapshot = await getApiClient().getAgentToolApprovalStatus(current.approvalId!);
        if (!active) return;
        applyApprovalSnapshot(current, snapshot);
        if (snapshot.status === 'running') timer = window.setTimeout(poll, 2500);
      } catch {
        if (active) timer = window.setTimeout(poll, 3500);
      }
    };
    timer = window.setTimeout(poll, 1200);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [pendingApproval?.approvalId, pendingApproval?.status, applyApprovalSnapshot]);

  useEffect(() => {
    if (pendingApproval || !routeConversationId || loadedConversationIdRef.current !== routeConversationId) return;
    for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
      const message = messages[messageIndex];
      const pendingCall = message.toolCalls?.find(
        (call) => call.status === 'pending' && Boolean(call.approval_id),
      );
      if (!pendingCall?.approval_id) continue;
      const restored: PendingAgentApproval = {
        prompt: "Restoring one-time approval status from the server…",
        status: 'running',
        messageId: message.id,
        approvalId: pendingCall.approval_id,
        callId: pendingCall.call_id,
        conversationId: routeConversationId,
        workspaceId: pendingCall.arguments?.workspace_id as string | undefined,
        tool: pendingCall.tool,
        arguments: pendingCall.arguments,
      };
      setPendingApproval(restored);
      void reconcileApprovalStatus(restored);
      return;
    }
  }, [messages, pendingApproval, routeConversationId, reconcileApprovalStatus]);
  const [showSetupWarning, setShowSetupWarning] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<AgentAttachmentDraft[]>([]);
  const [uploadPicker, setUploadPicker] = useState<
    | { status: 'closed' }
    | { status: 'loading' }
    | { status: 'ready'; items: FileMetadata[] }
    | { status: 'error'; error: string }
  >({ status: 'closed' });

  const compactTimerRef = useRef<number | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const meshInputRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRefs = useRef<Map<string, AbortController>>(new Map());
  const uploadKindRef = useRef<Map<'image' | 'mesh', string>>(new Map());
  const previewUrlsRef = useRef<Set<string>>(new Set());

  const clearAttachedFiles = useCallback(() => {
    for (const controller of uploadAbortRefs.current.values()) controller.abort();
    uploadAbortRefs.current.clear();
    uploadKindRef.current.clear();
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    previewUrlsRef.current.clear();
    setAttachedFiles([]);
  }, []);

  const removeAttachedFile = useCallback((localId: string) => {
    uploadAbortRefs.current.get(localId)?.abort();
    uploadAbortRefs.current.delete(localId);
    setAttachedFiles((previous) => {
      const removed = previous.find((item) => item.localId === localId);
      if (removed && uploadKindRef.current.get(removed.kind) === localId) uploadKindRef.current.delete(removed.kind);
      if (removed?.previewUrl) {
        URL.revokeObjectURL(removed.previewUrl);
        previewUrlsRef.current.delete(removed.previewUrl);
      }
      return previous.filter((item) => item.localId !== localId);
    });
  }, []);

  const handleAttachFile = useCallback(async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const isImage = file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
    const isMesh = ['glb', 'gltf', 'obj', 'ply', 'fbx', 'stl'].includes(ext);
    if (!isImage && !isMesh) {
      toast.error('Unsupported file. Drop an image (PNG/JPG/WEBP) or 3D mesh (GLB/OBJ/FBX/STL).');
      return;
    }

    const kind = isImage ? 'image' : 'mesh';
    const activeUploadId = uploadKindRef.current.get(kind);
    if (activeUploadId) {
      uploadAbortRefs.current.get(activeUploadId)?.abort();
      uploadAbortRefs.current.delete(activeUploadId);
      uploadKindRef.current.delete(kind);
    }
    const otherWorkspaceId = attachedFiles.find((item) => item.kind !== kind)?.workspaceId;
    if (workspaceId && otherWorkspaceId && workspaceId !== otherWorkspaceId) {
      toast.error('The attached image and mesh must belong to the active workspace.');
      return;
    }
    const targetWorkspaceId = workspaceId || otherWorkspaceId;
    for (const previous of attachedFiles.filter((item) => item.kind === kind)) {
      uploadAbortRefs.current.get(previous.localId)?.abort();
      uploadAbortRefs.current.delete(previous.localId);
      if (previous.previewUrl) {
        URL.revokeObjectURL(previous.previewUrl);
        previewUrlsRef.current.delete(previous.previewUrl);
      }
    }

    const localId = `agent-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    uploadAbortRefs.current.set(localId, controller);
    uploadKindRef.current.set(kind, localId);
    const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
    if (previewUrl) previewUrlsRef.current.add(previewUrl);
    const draft: AgentAttachmentDraft = {
      localId, kind, name: file.name, size: file.size,
      status: 'uploading', progress: 0, previewUrl, workspaceId: targetWorkspaceId,
    };
    setAttachedFiles((previous) => {
      for (const replaced of previous.filter((item) => item.kind === kind)) {
        if (replaced.previewUrl) {
          URL.revokeObjectURL(replaced.previewUrl);
          previewUrlsRef.current.delete(replaced.previewUrl);
        }
      }
      return [...previous.filter((item) => item.kind !== kind), draft];
    });

    const onProgress = (loaded: number, total?: number) => {
      const denominator = total && total > 0 ? total : file.size || 1;
      const progress = Math.min(99, Math.max(0, Math.round((loaded / denominator) * 100)));
      setAttachedFiles((previous) => previous.map((item) =>
        item.localId === localId && item.status === 'uploading'
          ? { ...item, progress: Math.max(item.progress, progress) }
          : item,
      ));
    };

    try {
      if (isImage) {
        const result = await getApiClient().uploadImageFile(file, onProgress, controller.signal, targetWorkspaceId);
        if (controller.signal.aborted) return;
        setAttachedFiles((previous) => previous.map((item) => item.localId === localId
          ? {
              ...item, status: 'ready', progress: 100,
              fileId: result.file_id, assetId: result.asset_id,
              workspaceId: result.workspace_id || workspaceId || undefined,
              thumbnailUrl: result.thumbnail_url,
            }
          : item));
        toast.success(`Attached image: ${file.name}`);
      } else {
        const asset = await uploadMeshAsset(file, {
          onProgress,
          onStage: (stage) => setAttachedFiles((previous) => previous.map((item) =>
            item.localId === localId ? { ...item, status: stage } : item,
          )),
          signal: controller.signal,
          workspaceId: targetWorkspaceId,
        });
        if (controller.signal.aborted) return;
        void refreshAssets();
        setAttachedFiles((previous) => previous.map((item) => item.localId === localId
          ? {
              ...item, status: 'ready', progress: 100,
              fileId: asset.fileId, assetId: asset.asset_id || asset.id,
              workspaceId: asset.workspace_id,
              thumbnailUrl: asset.thumbnail || `/api/v1/file-upload/thumbnail/${encodeURIComponent(asset.fileId || asset.asset_id || asset.id)}`,
            }
          : item));
      }
    } catch (error: unknown) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'CanceledError')) return;
      const message = error instanceof Error ? error.message : 'Failed to attach file';
      setAttachedFiles((previous) => previous.map((item) =>
        item.localId === localId ? { ...item, status: 'error', error: message } : item,
      ));
      toast.error(message);
    } finally {
      if (uploadAbortRefs.current.get(localId) === controller) uploadAbortRefs.current.delete(localId);
      if (uploadKindRef.current.get(kind) === localId) uploadKindRef.current.delete(kind);
    }
  }, [attachedFiles, refreshAssets, workspaceId]);

  const loadExistingUploads = useCallback(async () => {
    const seq = ++uploadPickerSeqRef.current;
    const workspaceAtStart = workspaceId ?? undefined;
    setUploadPicker({ status: 'loading' });
    try {
      const response = await getApiClient().listAgentAvailableUploads(50);
      if (seq !== uploadPickerSeqRef.current || activeWorkspaceIdRef.current !== workspaceAtStart) return;
      const items = response.filter((item) =>
        item.is_available && Boolean(item.workspace_id) && (!workspaceAtStart || item.workspace_id === workspaceAtStart),
      );
      setUploadPicker({ status: 'ready', items });
    } catch (error: unknown) {
      if (seq !== uploadPickerSeqRef.current || activeWorkspaceIdRef.current !== workspaceAtStart) return;
      setUploadPicker({
        status: 'error',
        error: error instanceof Error ? error.message : 'Could not load workspace uploads.',
      });
    }
  }, [workspaceId]);

  const selectExistingUpload = useCallback((item: FileMetadata) => {
    const kind = item.file_type;
    const otherAttachment = attachedFiles.find((draft) => draft.kind !== kind);
    if (!item.workspace_id) {
      toast.error('This upload has no verified workspace association and cannot be attached to Agent chat.');
      return;
    }
    if (kind === 'mesh' && !item.asset_id) {
      toast.error('This mesh upload has no verified asset ID and cannot be attached to Agent chat.');
      return;
    }
    if (workspaceId && item.workspace_id !== workspaceId) {
      toast.error('This upload does not belong to the active workspace.');
      return;
    }
    if (otherAttachment?.workspaceId && item.workspace_id !== otherAttachment.workspaceId) {
      toast.error('The attached image and mesh must belong to the same workspace.');
      return;
    }
    const localId = `existing-${item.file_id}`;
    const activeUploadId = uploadKindRef.current.get(kind);
    if (activeUploadId) {
      uploadAbortRefs.current.get(activeUploadId)?.abort();
      uploadAbortRefs.current.delete(activeUploadId);
      uploadKindRef.current.delete(kind);
    }
    for (const previous of attachedFiles.filter((draft) => draft.kind === kind)) {
      uploadAbortRefs.current.get(previous.localId)?.abort();
      uploadAbortRefs.current.delete(previous.localId);
      if (previous.previewUrl) {
        URL.revokeObjectURL(previous.previewUrl);
        previewUrlsRef.current.delete(previous.previewUrl);
      }
    }
    setAttachedFiles((previous) => {
      for (const replaced of previous.filter((draft) => draft.kind === kind)) {
        if (replaced.previewUrl) {
          URL.revokeObjectURL(replaced.previewUrl);
          previewUrlsRef.current.delete(replaced.previewUrl);
        }
      }
      return [
      ...previous.filter((draft) => draft.kind !== kind),
      {
        localId, kind, name: item.filename,
        size: item.file_size_bytes ?? Math.round(item.file_size_mb * 1024 * 1024),
        status: 'ready', progress: 100,
        fileId: item.file_id,
        assetId: item.asset_id || undefined,
        workspaceId: item.workspace_id || workspaceId || undefined,
        thumbnailUrl: item.thumbnail_url || undefined,
      },
      ];
    });
    setUploadPicker({ status: 'closed' });
  }, [attachedFiles, workspaceId]);

  useEffect(() => {
    if (attachedFiles.some((item) => item.workspaceId && workspaceId && item.workspaceId !== workspaceId)) {
      clearAttachedFiles();
    }
  }, [attachedFiles, workspaceId, clearAttachedFiles]);

  useEffect(() => {
    uploadPickerSeqRef.current += 1;
    clearAttachedFiles();
    setUploadPicker({ status: 'closed' });
  }, [routeConversationId, workspaceId, clearAttachedFiles]);

  useEffect(() => () => {
    for (const controller of uploadAbortRefs.current.values()) controller.abort();
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    uploadAbortRefs.current.clear();
    uploadKindRef.current.clear();
    previewUrlsRef.current.clear();
    if (compactTimerRef.current !== null) window.clearTimeout(compactTimerRef.current);
  }, []);

  useEffect(() => {
    setShowSetupWarning(isUnconfigured);
  }, [isUnconfigured]);

  const handleSend = useCallback(async (prompt: string, skipApproval = false, resendMessageId?: string): Promise<boolean> => {
    if (isResponding || (conversationStatus !== 'draft' && conversationStatus !== 'ready')) return false;
    const routeIdAtStart = routeConversationId;
    const turnWorkspaceIdAtStart = workspaceId ?? undefined;

    const resendTarget = resendMessageId
      ? messagesRef.current.find((m) => m.id === resendMessageId && m.from === 'user')
      : undefined;

    if (!resendTarget) {
      if (attachedFiles.some((item) => item.status === 'uploading' || item.status === 'verifying')) {
        toast.info('Please wait for all attachments to finish uploading.');
        return false;
      }
      if (attachedFiles.some((item) => item.status === 'error')) {
        toast.error('Remove or retry failed attachments before sending.');
        return false;
      }
    }

    if (isUnconfigured) {
      toast.warning('Agent provider not configured. Open Agent settings to configure the hosted API endpoint and model.');
      setShowSetupWarning(true);
      return false;
    }

    if (pendingSaveRef.current) {
      await pendingSaveRef.current;
    }
    if (
      activeConversationIdRef.current !== routeIdAtStart ||
      activeWorkspaceIdRef.current !== turnWorkspaceIdAtStart
    ) {
      return false;
    }

    const previousMessages = messagesRef.current;
    const previousTodos = todos;
    const pendingAttachments: ChatAttachment[] = resendTarget
      ? (resendTarget.attachments ?? (resendTarget.attachment ? [resendTarget.attachment] : []))
      : attachedFiles;
    const pendingImages = pendingAttachments.filter((item) => item.kind === 'image');
    const pendingMeshes = pendingAttachments.filter((item) => item.kind === 'mesh');
    if (pendingImages.length > 1 || pendingMeshes.length > 1) {
      toast.error('Agent chat supports one reference image and one reference mesh per turn. Remove duplicate references before resending.');
      return false;
    }
    const pendingImage = pendingImages[0];
    const pendingMesh = pendingMeshes[0];
    const attachmentWorkspaceIds = new Set(
      pendingAttachments.map((item) => item.workspaceId).filter((id): id is string => Boolean(id)),
    );
    if (
      pendingAttachments.length > 1 &&
      (attachmentWorkspaceIds.size !== 1 || pendingAttachments.some((item) => !item.workspaceId))
    ) {
      toast.error('The attached image and mesh must be available in the same workspace. Remove one or select matching workspace uploads.');
      return false;
    }
    if (workspaceId && pendingAttachments.some((item) => item.workspaceId && item.workspaceId !== workspaceId)) {
      toast.error('An attachment belongs to a different workspace. Remove it or switch to its workspace.');
      return false;
    }
    const displayPrompt = resendTarget
      ? resendTarget.text
      : prompt.trim() || (
          pendingImage && pendingMesh ? 'Use the attached reference image and 3D mesh'
            : pendingImage ? 'Generate a 3D mesh from this image'
              : pendingMesh ? 'Use the attached 3D mesh'
                : ''
        );
    if (!displayPrompt) return false;

    let conversationId = routeConversationId;
    let targetMessageId = resendTarget?.id;
    let nextMessages: ChatMessage[];

    if (resendTarget) {
      const index = messagesRef.current.findIndex((m) => m.id === resendTarget.id);
      if (index < 0) return false;
      nextMessages = messagesRef.current.slice(0, index + 1);
      updateMessages(() => nextMessages);
      setTodos([]);
      if (!conversationId) {
        conversationId = generateConversationId();
        activeConversationIdRef.current = conversationId;
        navigateToConversation(conversationId);
      }
    } else {
      const userMsgId = `user-${Date.now()}`;
      targetMessageId = userMsgId;
      const userMsg: ChatMessage = {
        id: userMsgId,
        from: 'user',
        text: displayPrompt,
        timestamp: formatTime(new Date()),
        status: 'complete',
        attachments: pendingAttachments.map((item) => ({
          kind: item.kind,
          name: item.name,
          fileId: item.fileId,
          assetId: item.assetId,
          workspaceId: item.workspaceId,
          thumbnailUrl: item.thumbnailUrl,
        })),
        attachment: pendingAttachments.length === 1 ? {
          kind: pendingAttachments[0].kind,
          name: pendingAttachments[0].name,
          fileId: pendingAttachments[0].fileId,
          assetId: pendingAttachments[0].assetId,
          workspaceId: pendingAttachments[0].workspaceId,
          thumbnailUrl: pendingAttachments[0].thumbnailUrl,
        } : undefined,
      };
      if (!conversationId) {
        conversationId = generateConversationId();
        activeConversationIdRef.current = conversationId;
        nextMessages = [...INITIAL_MESSAGES, userMsg];
        navigateToConversation(conversationId);
      } else {
        nextMessages = [...messagesRef.current, userMsg];
      }
      updateMessages(() => nextMessages);
    }

    const activeConversationId = conversationId;
    activeConversationIdRef.current = activeConversationId;
    activeWorkspaceIdRef.current = turnWorkspaceIdAtStart;
    loadedConversationIdRef.current = activeConversationId;
    setConversationId(activeConversationId);
    setConversationStatus(s => transitionConversation(s, 'ready') ?? s);
    setConversationError(null);

    const saved = await persistConversation(activeConversationId, nextMessages);
    if (!saved) {
      if (activeConversationIdRef.current === activeConversationId) {
        updateMessages(previousMessages);
        setTodos(previousTodos);
        setConversationStatus('error');
        setConversationError('The chat save could not be confirmed. Reload this conversation before sending again.');
      }
      return false;
    }
    if (
      activeConversationIdRef.current !== activeConversationId ||
      activeWorkspaceIdRef.current !== turnWorkspaceIdAtStart
    ) {
      const rollbackSaved = await persistConversation(activeConversationId, previousMessages);
      if (!rollbackSaved) {
        toast.error('Could not roll back the unsent message after the workspace or conversation changed. Reload the previous chat before retrying.');
      }
      return false;
    }
    if (!resendTarget && attachedFiles.length > 0) clearAttachedFiles();

    if (!skipApproval && /workflow|\/workflow/i.test(displayPrompt)) {
      setPendingApproval({
        prompt: displayPrompt,
        status: 'pending',
        messageId: targetMessageId,
        conversationId: activeConversationId,
        workspaceId: pendingImage?.workspaceId || pendingMesh?.workspaceId || workspaceId || undefined,
      });
      return true;
    }

    setPendingApproval(null);
    setAgentActivities([{
      agent_id: 'formesh3d_orchestrator',
      agent_name: 'Coordinator',
      status: 'running',
      task: 'Starting coordination',
    }]);

    const activeAssetId =
      pendingMesh?.assetId || (!pendingImage
        ? currentAsset?.asset_id || currentAsset?.id || selectedAssetId || undefined
        : undefined);
    const streamMsgId = `assistant-${Date.now()}`;

    let streamStarted = false;
    const streamPromise = sendMessageStream(
      displayPrompt,
      {
        conversationId: activeConversationId,
        requestId: targetMessageId,
        workspaceId: pendingImage?.workspaceId || pendingMesh?.workspaceId || workspaceId || undefined,
        activeAssetId,
        activeTool,
        activeImageFileId: pendingImage?.fileId,
        activeImageName: pendingImage?.name,
        resend: Boolean(resendTarget),
        agentName: agentSettings.name,
        agentTone: agentSettings.tone,
        customInstructions: agentSettings.customInstructions,
        reasoningEffort: sessionEffort ?? agentSettings.reasoningEffort,
      },
      (delta) => {
        if (activeConversationIdRef.current !== activeConversationId || activeWorkspaceIdRef.current !== turnWorkspaceIdAtStart) return;
        updateMessages((prev) => {
          if (!prev.some((m) => m.id === streamMsgId)) {
            return [
              ...prev,
              {
                id: streamMsgId,
                from: 'assistant',
                text: delta,
                timestamp: formatTime(new Date()),
                status: 'streaming',
              },
            ];
          }
          return prev.map((m) =>
            m.id === streamMsgId ? { ...m, text: m.text + delta, phase: undefined } : m,
          );
        });
      },
      (thinkingDelta) => {
        if (activeConversationIdRef.current !== activeConversationId || activeWorkspaceIdRef.current !== turnWorkspaceIdAtStart) return;
        updateMessages((prev) => {
          if (!prev.some((m) => m.id === streamMsgId)) {
            return [
              ...prev,
              {
                id: streamMsgId,
                from: 'assistant',
                text: '',
                thinking: thinkingDelta,
                timestamp: formatTime(new Date()),
                status: 'streaming',
              },
            ];
          }
          return prev.map((m) =>
            m.id === streamMsgId ? { ...m, thinking: (m.thinking ?? '') + thinkingDelta } : m,
          );
        });
      },
      (evt: AgentToolEvent) => {
        if (activeConversationIdRef.current !== activeConversationId || activeWorkspaceIdRef.current !== turnWorkspaceIdAtStart) return;
        if (evt.type === 'agent_activity') {
          setAgentActivities((previous) => {
            const next = previous.filter((item) => item.agent_id !== evt.agent_id);
            const previousAgent = previous.find((item) => item.agent_id === evt.agent_id);
            return [...next, {
              agent_id: evt.agent_id,
              agent_name: evt.agent_name,
              status: evt.status,
              task: evt.task ?? previousAgent?.task,
              tool: evt.status === 'running' ? evt.tool ?? previousAgent?.tool : undefined,
            }].slice(-8);
          });
        } else if (evt.type === 'activity') {
          setTodos((prev) => {
            const activity = { id: 'agent-activity', title: evt.label, status: 'in-progress' as const };
            return prev.some((item) => item.id === activity.id)
              ? prev.map((item) => item.id === activity.id ? activity : item)
              : [...prev, activity];
          });
        } else if (evt.type === 'tool_call') {
          setTodos((prev) => {
            const withoutActivity = prev.filter((item) => item.id !== 'agent-activity');
            if (withoutActivity.some((item) => item.id === evt.id)) return withoutActivity;
            return [...withoutActivity, { id: evt.id, title: evt.tool, status: 'in-progress' as const }];
          });
        } else if (evt.type === 'approval_required') {
          setPendingApproval({
            prompt: "This destructive action will run only after your approval. Approval expires automatically.",
            status: 'pending',
            messageId: streamMsgId,
            approvalId: evt.approval_id,
            callId: evt.id,
            conversationId: evt.conversation_id,
            workspaceId: evt.workspace_id,
            tool: evt.tool,
            arguments: evt.arguments,
          });
          setTodos((prev) => prev.map((item) =>
            item.id === evt.id ? { ...item, detail: 'Waiting for explicit approval' } : item
          ));
        } else {
          if (evt.workflow_definition || evt.workflow_id || evt.run_id || evt.workflow_run) {
            setAgentWorkflowSync((prev) => ({
              nonce: (prev?.nonce ?? 0) + 1,
              workflowId: evt.workflow_id ?? prev?.workflowId ?? null,
              runId: evt.run_id ?? prev?.runId ?? null,
              definition: evt.workflow_definition ?? null,
              runRecord: evt.workflow_run ?? null,
            }));
          }
          if (evt.tool === 'update_plan' && Array.isArray(evt.plan_steps) && evt.plan_steps.length > 0) {
            setTodos(
              evt.plan_steps.map((step) => ({
                id: step.id,
                title: step.title,
                status:
                  step.status === 'completed'
                    ? 'completed'
                    : step.status === 'failed'
                      ? 'failed'
                      : step.status === 'in_progress'
                        ? 'in-progress'
                        : 'pending',
                detail: step.detail,
              })),
            );
          } else {
            const stillRunning = /\b(?:queued|running|processing)\b/i.test(evt.result_summary || '');
            setTodos((prev) =>
              prev.map((item) =>
                item.id === evt.id
                  ? {
                      ...item,
                      status: evt.status === 'failed' ? 'failed' : evt.status === 'cancelled' ? 'cancelled' : stillRunning ? 'in-progress' : 'completed',
                      detail: evt.error || evt.result_summary || evt.operation_id,
                    }
                  : item,
              ),
            );
          }
        }
        updateMessages((prev) => {
          const base = prev.some((m) => m.id === streamMsgId)
            ? prev
            : [
                ...prev,
                {
                  id: streamMsgId,
                  from: 'assistant' as const,
                  text: '',
                  timestamp: formatTime(new Date()),
                  status: 'streaming' as const,
                  toolCalls: [],
                },
              ];
          return base.map((m) => {
            if (m.id !== streamMsgId) return m;
            const toolCalls = [...(m.toolCalls ?? [])];
            if (evt.type === 'activity') {
              return { ...m, phase: evt.label };
            }
            if (evt.type === 'agent_activity') {
              return { ...m, phase: `${evt.agent_name} · ${evt.task || evt.status}` };
            }
            if (evt.type === 'tool_call') {
              toolCalls.push({ call_id: evt.id, tool: evt.tool, arguments: evt.arguments, status: 'pending' });
              return { ...m, toolCalls, phase: `Running ${evt.tool}…` };
            }
            if (evt.type === 'approval_required') {
              for (let i = toolCalls.length - 1; i >= 0; i--) {
                if (toolCalls[i].call_id === evt.id) {
                  toolCalls[i] = { ...toolCalls[i], approval_id: evt.approval_id };
                  break;
                }
              }
              return { ...m, toolCalls, phase: 'Waiting for your approval…' };
            }
            for (let i = toolCalls.length - 1; i >= 0; i--) {
              if ((toolCalls[i].call_id ? toolCalls[i].call_id === evt.id : toolCalls[i].tool === evt.tool) && toolCalls[i].status === 'pending') {
                toolCalls[i] = {
                  ...toolCalls[i],
                  status: evt.status,
                  operation_id: evt.operation_id,
                  job_id: evt.job_id,
                  workspace_id: evt.workspace_id,
                  asset_id: evt.asset_id,
                  route_path: evt.route_path,
                  thumbnail_url: evt.thumbnail_url,
                  result_summary: evt.result_summary,
                  error: evt.error,
                };
                break;
              }
            }
            return { ...m, toolCalls, phase: 'Reviewing tool result…' };
          });
        });
      },
      () => { streamStarted = true; },
    );
    if (!streamStarted) {
      updateMessages(previousMessages);
      setTodos(previousTodos);
      const rollbackSaved = await persistConversation(activeConversationId, previousMessages);
      if (!rollbackSaved) {
        setConversationStatus('error');
        setConversationError('The turn was not started and the chat rollback could not be confirmed. Reload this conversation before retrying.');
      }
      toast.info('Another Agent turn is already active. The unsent message was rolled back.');
      return false;
    }
    void streamPromise.then((result) => {
        if (activeConversationIdRef.current !== activeConversationId || activeWorkspaceIdRef.current !== turnWorkspaceIdAtStart) return;
        if (!result) {
          updateMessages((prev) =>
            prev.map((m) =>
              m.id === streamMsgId ? { ...m, status: 'cancelled', phase: undefined } : m,
            ),
          );
          void persistConversation(activeConversationId, messagesRef.current);
          return;
        }

        const { response, duration } = result;
        if (response.tool_calls && response.tool_calls.length > 0) {
          setTodos(
            response.tool_calls.map((tc, index) => ({
              id: tc.call_id || tc.operation_id || `${tc.tool}-${index}`,
              title: tc.tool,
              status: tc.status === 'pending' || /\b(?:queued|running|processing)\b/i.test(tc.result_summary || '')
                ? 'in-progress'
                : tc.status === 'failed'
                  ? 'failed'
                  : tc.status === 'cancelled'
                    ? 'cancelled'
                    : 'completed',
              detail: tc.error || tc.result_summary || tc.operation_id,
            })),
          );
          if (response.tool_calls.some((tc) => tc.status === 'completed')) {
            void refreshAssets();
          }
        }

        updateMessages((prev) => {
          if (!prev.some((m) => m.id === streamMsgId)) {
            return [
              ...prev,
              {
                id: streamMsgId,
                from: 'assistant',
                text: response.message,
                thinking: response.thinking,
                timestamp: formatTime(new Date()),
                toolCalls: response.tool_calls,
                duration,
                status: response.state === 'error' ? 'error' : 'complete',
              },
            ];
          }
          return prev.map((m) =>
            m.id === streamMsgId
              ? {
                  ...m,
                  text: response.message || m.text,
                  thinking: response.thinking || m.thinking,
                  toolCalls: response.tool_calls.length > 0 ? response.tool_calls : m.toolCalls,
                  phase: undefined,
                  duration,
                  status: response.state === 'error' ? 'error' : 'complete',
                }
              : m,
          );
        });
        void persistConversation(activeConversationId, messagesRef.current);
      })
      .catch((err: unknown) => {
        if (activeConversationIdRef.current !== activeConversationId || activeWorkspaceIdRef.current !== turnWorkspaceIdAtStart) return;
        const message = err instanceof Error ? err.message : 'Agent request failed';
        toast.error(message);
        updateMessages((prev) => {
          if (prev.some((m) => m.id === streamMsgId)) {
            return prev.map((m) =>
              m.id === streamMsgId
                ? { ...m, text: m.text || message, status: 'error', phase: undefined }
                : m,
            );
          }
          return [
            ...prev,
            {
              id: `assistant-err-${Date.now()}`,
              from: 'assistant',
              text: message,
              timestamp: formatTime(new Date()),
              status: 'error',
            },
          ];
        });
        void persistConversation(activeConversationId, messagesRef.current);
      });
    return true;
  }, [
    isResponding,
    isUnconfigured,
    conversationStatus,
    workspaceId,
    todos,
    attachedFiles,
    agentSettings,
    sessionEffort,
    routeConversationId,
    currentAsset,
    selectedAssetId,
    activeTool,
    workspaceId,
    sendMessageStream,
    refreshAssets,
    updateMessages,
    persistConversation,
    navigateToConversation,
    setConversationId,
    clearAttachedFiles,
    attachedFiles,
  ]);

  const handleStop = useCallback(() => {
    const activeCalls = messagesRef.current
      .flatMap((message) => message.toolCalls || [])
      .filter((call) =>
        Boolean(call.operation_id || call.job_id) &&
        call.status !== 'failed' &&
        call.status !== 'cancelled' &&
        (call.status === 'pending' || /\b(?:queued|running|processing)\b/i.test(call.result_summary || '')),
      );
    stopGeneration();
    updateMessages((previous) =>
      previous.map((message) => (message.status === 'streaming'
        ? { ...message, status: 'cancelled', phase: 'Response stopped; cancelling accepted work…' }
        : message)),
    );
    if (activeCalls.length === 0) {
      setTodos((previous) => previous.map((item) =>
        item.status === 'in-progress'
          ? { ...item, detail: 'Response stopped; no cancellable job ID was available.' }
          : item
      ));
      toast.info('Agent response stopped. No accepted job was available to cancel.');
      if (routeConversationId) void persistConversation(routeConversationId, messagesRef.current);
      return;
    }

    void Promise.allSettled(activeCalls.map(async (call) => {
      const result = call.operation_id
        ? await getApiClient().post<{ success?: boolean; operation_id?: string; status?: string }>(
            `/api/v1/system/workspace/operations/${encodeURIComponent(call.operation_id)}/cancel`,
            {},
          )
        : await getApiClient().cancelGenerationJob(call.job_id!);
      const cancelled = (result as { cancelled?: boolean; status?: string }).cancelled === true ||
        String((result as { status?: string }).status || '').toLowerCase() === 'cancelled';
      if (!cancelled) throw new Error(`Cancellation was not confirmed for ${call.operation_id || call.job_id}`);
      return { call, result };
    })).then((outcomes) => {
      const succeeded: AgentToolCall[] = [];
      let failedCount = 0;
      for (const outcome of outcomes) {
        if (outcome.status === 'fulfilled') {
          succeeded.push(outcome.value.call);
        } else {
          failedCount += 1;
        }
      }
      const nextMessages = messagesRef.current.map((message) => ({
        ...message,
        toolCalls: message.toolCalls?.map((call) => succeeded.some((done) => done.call_id === call.call_id)
          ? { ...call, status: 'cancelled' as const, result_summary: 'Cancelled by user' }
          : call),
      }));
      updateMessages(nextMessages);
      if (routeConversationId) void persistConversation(routeConversationId, nextMessages);
      setTodos((previous) => previous.map((item) =>
        succeeded.some((done) => done.call_id === item.id)
          ? { ...item, status: 'cancelled', detail: 'Cancellation confirmed by backend' }
          : failedCount > 0 && item.status === 'in-progress'
            ? { ...item, detail: 'Cancellation not confirmed; check operation status.' }
            : item
      ));
      if (failedCount > 0) {
        toast.error(`Stopped the response, but ${failedCount} job cancellation(s) were not confirmed.`);
      } else {
        toast.info(`Agent response stopped; cancelled ${succeeded.length} active operation(s).`);
      }
    });
  }, [stopGeneration, updateMessages, persistConversation, routeConversationId]);

  const handleCompact = useCallback(() => {
    const convIdAtStart = routeConversationId;
    if (compactingRef.current || isCompacting || !convIdAtStart || isResponding) return;
    compactingRef.current = true;
    setIsCompacting(true);
    void compactConversation(convIdAtStart).then((res) => {
      if (!res) {
        toast.error('Failed to compact conversation context.');
        return;
      }
      if (activeConversationIdRef.current !== convIdAtStart) return;
      const previous = messagesRef.current;
      const compacted = previous.length > 2 ? [previous[0], previous[previous.length - 1]] : previous;
      updateMessages(() => compacted);
      void persistConversation(convIdAtStart, compacted);
      setTodos((prev) =>
        prev.map((item, index) => (index === prev.length - 1 ? { ...item, detail: undefined } : item)),
      );
      toast.info(`Context compacted (${res.tokens_saved} tokens saved)`);
    }).finally(() => {
      compactingRef.current = false;
      setIsCompacting(false);
    });
  }, [isCompacting, isResponding, routeConversationId, compactConversation, updateMessages, persistConversation]);

  const handleNewChat = useCallback(() => {
    if (isResponding) stopGeneration();
    loadedConversationIdRef.current = null;
    replaceMessages(INITIAL_MESSAGES);
    setTodos([]);
    setPendingApproval(null);
    setAgentWorkflowSync((prev) => ({ nonce: (prev?.nonce ?? 0) + 1, reset: true }));
    setConversationError(null);
    setConversationStatus(s => transitionConversation(s, 'draft') ?? s);
    setConversationId(undefined);
    navigateToConversation(null);
  }, [isResponding, stopGeneration, replaceMessages, setConversationId, navigateToConversation]);

  const handleSelectThread = useCallback(
    (thread: ThreadSummary) => {
      if (isResponding) stopGeneration();
      if (thread.id === routeConversationId) return;
      setTodos([]);
      setPendingApproval(null);
      navigateToConversation(thread.id);
    },
    [isResponding, stopGeneration, routeConversationId, navigateToConversation],
  );

  const handleDeleteThread = useCallback(
    async (thread: ThreadSummary) => {
      deletedConversationIdsRef.current.add(thread.id);
      conversationVersionsRef.current.delete(thread.id);
      if (thread.id === routeConversationId && isResponding) stopGeneration();
      try {
        if (pendingSaveRef.current) await pendingSaveRef.current;
        await clearConversation(thread.id);
      } catch (err: unknown) {
        deletedConversationIdsRef.current.delete(thread.id);
        toast.error(err instanceof Error ? err.message : 'Failed to delete conversation');
        return;
      }
      const remaining = threads.filter((item) => item.id !== thread.id);
      setThreads(remaining);
      if (thread.id === routeConversationId) {
        if (remaining.length > 0) {
          navigateToConversation(remaining[0].id);
        } else {
          handleNewChat();
        }
      }
    },
    [routeConversationId, isResponding, stopGeneration, clearConversation, threads, navigateToConversation, handleNewChat],
  );

  const contextSegments: ContextSegment[] = React.useMemo(() => {
    const segments: ContextSegment[] = [
      { key: 'system', label: 'System prompt', tokens: SYSTEM_PROMPT_TOKENS },
      {
        key: 'messages',
        label: 'Conversation',
        tokens: messages.reduce(
          (sum, msg) =>
            sum +
            estimateTokens(msg.text) +
            (msg.toolCalls?.reduce((activitySum, item) => activitySum + estimateTokens(JSON.stringify(item)), 0) ?? 0),
          0,
        ),
      },
    ];
    if (todos.length > 0) {
      segments.push({
        key: 'plan',
        label: 'Agent tools',
        tokens: todos.reduce((sum, item) => sum + estimateTokens(`${item.title} ${item.detail ?? ''}`), 0),
      });
    }
    return segments;
  }, [messages, todos]);

  const canCompose = conversationStatus === 'draft' || conversationStatus === 'ready';
  const isEmpty = canCompose && messages.length <= 1 && !isResponding && !pendingApproval;
  const effortOptions = modelOptions?.effortOptions ?? [];
  const preferredEffort = sessionEffort ?? agentSettings.reasoningEffort;
  const effectiveEffort = effortOptions.includes(preferredEffort)
    ? preferredEffort
    : (effortOptions[0] ?? 'auto');
  const contextLimit = modelOptions?.contextSize ?? null;

  const uploadPickerOpen = uploadPicker.status !== 'closed';
  const uploadPickerLoading = uploadPicker.status === 'loading';

  const composer = (
    <div className="space-y-2">
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={() => {
            if (uploadPickerOpen) {
              uploadPickerSeqRef.current += 1;
              setUploadPicker({ status: 'closed' });
            } else {
              void loadExistingUploads();
            }
          }}
          disabled={uploadPickerLoading || isResponding}
          aria-expanded={uploadPickerOpen}
          aria-controls="agent-existing-uploads"
          className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-[10px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] disabled:opacity-50"
        >
          <FolderOpen className="size-3" />
          {uploadPickerLoading ? 'Loading uploads…' : 'Use existing upload'}
        </button>
      </div>
      {uploadPickerOpen ? (
        <div
          id="agent-existing-uploads"
          role="dialog"
          aria-label="Select an existing workspace upload"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              uploadPickerSeqRef.current += 1;
              setUploadPicker({ status: 'closed' });
            }
          }}
          className="liquid-glass max-h-56 overflow-y-auto rounded-2xl p-2.5"
        >
          <div className="mb-1.5 flex items-center justify-between border-b border-border pb-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">Existing Uploads</span>
            <button
              type="button"
              onClick={() => {
                uploadPickerSeqRef.current += 1;
                setUploadPicker({ status: 'closed' });
              }}
              aria-label="Close existing uploads"
              className="grid h-5 w-5 place-items-center rounded text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {uploadPicker.status === 'loading' ? (
            <div className="flex items-center gap-2 p-2 text-[11px] text-[hsl(var(--muted-foreground))]">
              <PrecisionRingLoader size="sm" />
              <span>Loading workspace uploads…</span>
            </div>
          ) : uploadPicker.status === 'error' ? (
            <div className="space-y-2 p-2 text-[11px] text-[var(--status-danger)]" role="alert">
              <p>{uploadPicker.error}</p>
              <button type="button" onClick={() => void loadExistingUploads()} className="rounded-md border border-border px-2 py-1 text-[hsl(var(--foreground))]">Retry</button>
            </div>
          ) : uploadPicker.items.length === 0 ? (
            <p className="p-2 text-[11px] text-[hsl(var(--muted-foreground))]">No available uploads in this workspace.</p>
          ) : (
            <div role="group" aria-label="Available uploads" className="space-y-1">
              {uploadPicker.items.map((item) => (
                <button
                  key={item.file_id}
                  type="button"
                  aria-pressed={attachedFiles.some((draft) => draft.fileId === item.file_id)}
                  onClick={() => selectExistingUpload(item)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-[hsl(var(--surface-2))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {item.thumbnail_url ? <img src={item.thumbnail_url} alt="" className="size-8 shrink-0 rounded object-contain" /> : <Box className="size-5 shrink-0 text-[hsl(var(--brand-yellow))]" />}
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{item.filename}</span>
                  <span className="shrink-0 text-[10px] text-[hsl(var(--muted-foreground))]">{item.file_type}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
      <AnimatePresence>
        {attachedFiles.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {attachedFiles.map((attachedFile) => (
              <motion.div
                key={attachedFile.localId}
                initial={{ opacity: 0, y: 6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.97 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                className={`relative inline-flex max-w-full flex-col overflow-hidden rounded-xl border bg-[hsl(var(--surface-2))] text-xs shadow-sm ${attachedFile.status === 'error' ? 'border-[hsl(var(--destructive))]/60' : 'border-border'}`}
              >
                <div className="flex items-center gap-2.5 px-2.5 py-1.5">
                  {attachedFile.previewUrl || attachedFile.thumbnailUrl ? (
                    <img src={attachedFile.previewUrl || attachedFile.thumbnailUrl} alt={attachedFile.name} className="h-7 w-7 shrink-0 rounded-md object-contain ring-1 ring-white/10" />
                  ) : <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[hsl(var(--surface-3))]"><Box className="h-4 w-4 text-[hsl(var(--brand-yellow))]" /></div>}
                  <div className="min-w-0 flex-1">
                    <p className="max-w-[220px] truncate font-medium text-[hsl(var(--foreground))]">{attachedFile.name}</p>
                    <p className="flex items-center gap-1.5 text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                      {attachedFile.status === 'uploading' ? <><PrecisionRingLoader size="xs" /><span>Uploading {attachedFile.progress}%</span></> : null}
                      {attachedFile.status === 'verifying' ? <><PrecisionRingLoader size="xs" /><span>Verifying…</span></> : null}
                      {attachedFile.status === 'ready' ? <><CheckCircle2 className="size-2.5 text-emerald-400" /><span>Ready</span></> : null}
                      {attachedFile.status === 'error' ? <span className="text-[hsl(var(--destructive))]">{attachedFile.error || 'Upload failed'}</span> : null}
                      <span>·</span><span>{attachedFile.size >= 1048576 ? `${(attachedFile.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(attachedFile.size / 1024))} KB`}</span>
                    </p>
                  </div>
                  <button type="button" onClick={() => removeAttachedFile(attachedFile.localId)} aria-label={`Remove ${attachedFile.name}`} className="rounded-md p-1 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))]">
                    <X className="size-3.5" />
                  </button>
                </div>
                {(attachedFile.status === 'uploading' || attachedFile.status === 'verifying') ? (
                  <div className="px-2.5 pb-2"><div className="h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--surface-3))]"><motion.div className="h-full rounded-full bg-[hsl(var(--brand-yellow))]" initial={{ width: '8%' }} animate={{ width: `${Math.max(8, attachedFile.progress)}%` }} transition={{ duration: 0.15, ease: 'easeOut' }} /></div></div>
                ) : null}
              </motion.div>
            ))}
          </div>
        ) : null}
      </AnimatePresence>
      <PromptInput
        actions={AGENT_ACTIONS}
        commands={AGENT_COMMANDS}
        onAction={(action) => {
          if (action === 'attach-image') {
            imageInputRef.current?.click();
            return;
          }
          if (action === 'attach-mesh') {
            meshInputRef.current?.click();
            return;
          }
          if (action === 'attach-workflow') {
            void handleSend(`Build or review a workflow for the ${activeTool} tool`);
            return;
          }
        }}
      onCommand={(command) => {
        if (command === 'inspect') {
          void handleSend(
            currentAsset
              ? `Inspect active mesh "${currentAsset.name}" (${currentAsset.faces} faces, ${currentAsset.vertices} vertices)`
              : 'Inspect active mesh',
          );
        } else if (command === 'retopo') {
          void handleSend('Suggest quad retopology parameters for the active mesh');
        } else if (command === 'workflow') {
          void handleSend(`Build a generation workflow for ${activeTool}`);
        }
      }}
      onSubmit={(value) => { void handleSend(value); }}
      loading={isResponding}
      onStop={handleStop}
      minRows={isEmpty ? 2 : 1}
      maxRows={5}
      placeholder="Ask the agent or type / for commands…"
      trailingAction={
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
          {contextLimit ? (
            <ContextMeter
              segments={contextSegments}
              limit={contextLimit}
              onCompact={handleCompact}
              compacting={isCompacting}
              side="top"
              align="end"
              compact
              panelClassName="bottom-[92px] -right-[70px]"
            />
          ) : null}
          {agentSettings.apiKeyConfigured &&
          (agentSettings.apiBaseUrl ?? '').trim() &&
          (availableModels.length > 0 || (agentSettings.apiModel ?? '').trim()) ? (
            <StudioSelect
              value={agentSettings.apiModel ?? ''}
              onValueChange={(value) => {
                void handleSelectChatModel(value);
              }}
              placeholder="Select model"
              ariaLabel="Agent model"
              disabled={isResponding || isSwitchingModel}
              triggerClassName="w-auto min-w-0 max-w-[112px] sm:max-w-[130px] h-7 rounded-full border-border bg-[hsl(var(--surface-2))] px-2 text-[11px] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))]"
              options={[
                ...((agentSettings.apiModel ?? '').trim() &&
                !availableModels.some((m) => m.id === (agentSettings.apiModel ?? '').trim())
                  ? [{ value: (agentSettings.apiModel ?? '').trim(), label: (agentSettings.apiModel ?? '').trim() }]
                  : []),
                ...availableModels.map((m) => ({
                  value: m.id,
                  label: m.label ?? m.id,
                  description: m.contextSize ? `${Math.round(m.contextSize / 1000)}k ctx` : undefined,
                })),
              ]}
            />
          ) : null}
          {effortOptions.length > 1 ? (
            <StudioSelect
              value={effectiveEffort}
              onValueChange={(value) =>
                setSessionEffort(value as AgentPersonaSettings['reasoningEffort'])
              }
              ariaLabel="Reasoning effort"
              disabled={isUnconfigured || isResponding}
              triggerClassName="w-auto min-w-0 max-w-[108px] h-7 rounded-full border-border bg-[hsl(var(--surface-2))] px-2 text-[11px] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))]"
              options={effortOptions.map((effort) => ({
                value: effort,
                label: formatEffortLabel(effort),
              }))}
            />
          ) : null}
          <SimpleTooltip label="Agent settings" side="top">
            <button
              type="button"
              onClick={toggleSettingsPanel}
              aria-label="Agent settings"
              aria-pressed={settingsOpen}
              className={`grid h-7 w-7 place-items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer ${
                settingsOpen
                  ? 'border-[hsl(var(--brand-yellow))] bg-[hsl(var(--surface-3))] text-[hsl(var(--brand-yellow))]'
                  : 'border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))]'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>
          </SimpleTooltip>
        </div>
      }
    />
    </div>
  );

  return (
    <div className="flex h-full w-full overflow-hidden bg-[hsl(var(--surface-0))] text-[hsl(var(--foreground))]">
      {/* Main Area: Floating Agent Chat Card (history drawer removed, logic preserved) */}
      <section
        aria-label="Agent chat"
        onDragOver={(e) => {
          if (settingsOpen) return;
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            if (!isDraggingFile) setIsDraggingFile(true);
          }
        }}
        onDragLeave={(e) => {
          if (settingsOpen) return;
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDraggingFile(false);
          }
        }}
        onDrop={(e) => {
          if (settingsOpen) return;
          e.preventDefault();
          setIsDraggingFile(false);
          const droppedFiles = Array.from(e.dataTransfer?.files || []);
          const selectedKinds = new Set<string>();
          let skippedSameKind = false;
          for (const file of droppedFiles) {
            const extension = file.name.split('.').pop()?.toLowerCase() || '';
            const kind = file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(extension)
              ? 'image'
              : ['glb', 'gltf', 'obj', 'ply', 'fbx', 'stl'].includes(extension) ? 'mesh' : 'unsupported';
            if (kind === 'unsupported') continue;
            if (selectedKinds.has(kind)) {
              skippedSameKind = true;
              continue;
            }
            selectedKinds.add(kind);
            void handleAttachFile(file);
          }
          if (skippedSameKind) toast.info('Agent chat accepts one image and one mesh per turn. Extra same-type files were skipped.');
        }}
        className={`liquid-glass relative h-full w-full md:w-[390px] lg:w-[416px] shrink-0 flex-col overflow-hidden border-r border-white/10 shadow-[4px_0_24px_rgba(0,0,0,0.45)] ${
          chatCollapsed ? 'hidden' : 'flex'
        }`}
      >
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            for (const file of files) void handleAttachFile(file);
          }}
        />
        <input
          ref={meshInputRef}
          type="file"
          accept=".glb,.gltf,.obj,.ply,.fbx,.stl"
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            for (const file of files) void handleAttachFile(file);
          }}
        />

        <AnimatePresence>
          {isDraggingFile && !settingsOpen && (
            <motion.div
              key="agent-drop-overlay"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center bg-[#141518]/90 p-5"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 6 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: 4 }}
                transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                className="relative flex h-full w-full flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-[hsl(var(--brand-yellow))] bg-[hsl(var(--surface-2))]/95 shadow-2xl"
              >
                <motion.div
                  animate={{ y: [0, -4, 0] }}
                  transition={{ duration: 1.4, repeat: Number.POSITIVE_INFINITY, ease: 'easeInOut' }}
                  className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[hsl(var(--brand-yellow))]/40 bg-[hsl(var(--brand-yellow))]/10"
                >
                  <Upload className="h-6 w-6 text-[hsl(var(--brand-yellow))]" />
                </motion.div>
                <div className="text-center">
                  <p className="text-sm font-semibold tracking-tight text-[hsl(var(--foreground))]">
                    Drop image or 3D mesh to attach
                  </p>
                  <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                    Uploads immediately into the chat composer
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                  {['PNG', 'JPG', 'WEBP', 'GLB', 'OBJ', 'FBX', 'STL'].map((fmt) => (
                    <span
                      key={fmt}
                      className="rounded-md border border-border bg-[hsl(var(--surface-3))] px-2 py-0.5 text-[10px] font-medium tracking-wide text-[hsl(var(--muted-foreground))]"
                    >
                      {fmt}
                    </span>
                  ))}
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="flex shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.03] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <img
              src={agentSettings.avatarUrl || DEFAULT_AGENT_AVATAR}
              alt={agentSettings.name || 'Hina'}
              className="h-6 w-6 shrink-0 rounded-full border border-white/15 object-cover"
            />
            <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[hsl(var(--foreground))]">
              {agentSettings.name || 'Hina'}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
              <SimpleTooltip label="Chat history" side="bottom">
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label="Chat history"
                    className="liquid-glass-chip grid h-7 w-7 place-items-center rounded-full text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))] cursor-pointer"
                  >
                    <History className="h-3.5 w-3.5" />
                  </button>
                </PopoverTrigger>
              </SimpleTooltip>
              <PopoverContent
                align="end"
                sideOffset={6}
                className="liquid-glass w-72 rounded-2xl p-1.5 text-[hsl(var(--foreground))] shadow-xl"
              >
                <div className="flex items-center justify-between border-b border-border px-2 py-1.5">
                  <span className="text-[11px] font-semibold tracking-tight text-[hsl(var(--foreground))]">
                    Chat history
                  </span>
                  <span className="font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                    {threads.length}
                  </span>
                </div>
                <div className="mt-1 max-h-64 space-y-0.5 overflow-y-auto">
                  {threadsStatus === 'loading' && threads.length === 0 ? (
                    <div className="flex items-center gap-2 px-2 py-3 text-xs text-[hsl(var(--muted-foreground))]">
                      <PrecisionRingLoader size="sm" />
                      <span>Loading chats…</span>
                    </div>
                  ) : threadsStatus === 'error' && threads.length === 0 ? (
                    <div className="space-y-2 px-2 py-3 text-center text-[11px] text-[var(--status-danger)]" role="alert">
                      <p>{threadsError || 'Failed to load conversations.'}</p>
                      <button
                        type="button"
                        onClick={() => setThreadsReloadToken((n) => n + 1)}
                        className="rounded-md border border-border px-2.5 py-1 text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))] cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  ) : threads.length === 0 ? (
                    <p className="px-2 py-3 text-center text-[11px] text-[hsl(var(--muted-foreground))]">
                      No saved chats yet
                    </p>
                  ) : (
                    threads.map((thread) => {
                      const active = thread.id === routeConversationId;
                      return (
                        <div
                          key={thread.id}
                          className={`group flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors ${
                            active
                              ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))]'
                              : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-1))] hover:text-[hsl(var(--foreground))]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setHistoryOpen(false);
                              setSettingsOpen(false);
                              handleSelectThread(thread);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                active ? 'bg-[hsl(var(--brand-yellow))]' : 'bg-transparent'
                              }`}
                            />
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {thread.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                              {formatTime(new Date(thread.updatedAt))}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteThread(thread);
                            }}
                            aria-label={`Delete ${thread.title}`}
                            className="grid h-5 w-5 shrink-0 place-items-center rounded text-[hsl(var(--muted-foreground))] opacity-60 transition-opacity hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--destructive))] group-hover:opacity-100 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </PopoverContent>
            </Popover>
            <SimpleTooltip label="Start a new chat" side="bottom">
              <button
                type="button"
                onClick={() => {
                  setHistoryOpen(false);
                  setSettingsOpen(false);
                  handleNewChat();
                }}
                aria-label="New chat"
                className="liquid-glass-chip inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium text-[hsl(var(--foreground))] transition-colors hover:border-[hsl(var(--brand-yellow))] cursor-pointer"
              >
                <SquarePen className="h-3 w-3 text-[hsl(var(--brand-yellow))]" />
                <span>New</span>
              </button>
            </SimpleTooltip>
            <span className="h-3.5 w-px bg-white/10" />
            <SimpleTooltip label="Show Agent Workspace" side="bottom">
              <button
                type="button"
                onClick={() => {
                  setHistoryOpen(false);
                  setSettingsOpen(false);
                  setChatCollapsed(true);
                }}
                aria-label="Show Agent Workspace"
                className="liquid-glass-chip grid h-7 w-7 place-items-center rounded-full text-[hsl(var(--muted-foreground))] transition-colors hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            </SimpleTooltip>
          </div>
        </div>

        <div className={showSetupWarning ? 'shrink-0 border-b border-border px-2.5 py-2' : undefined}>
          <Alert
            variant="destructive"
            open={showSetupWarning}
            onOpenChange={setShowSetupWarning}
            dismissLabel="Dismiss setup warning"
          >
            <AlertIcon />
            <AlertContent>
              <AlertTitle>Agent provider not configured</AlertTitle>
              <AlertDescription>
                Open Agent settings to configure the hosted API endpoint, model, and API key.
              </AlertDescription>
            </AlertContent>
            <AlertClose />
          </Alert>
        </div>

        {settingsOpen ? (
          <AgentSettingsPage
            onClose={() => setSettingsOpen(false)}
            settings={agentSettings}
            onChange={(next) => {
              setAgentSettings(next);
              setSessionEffort(null);
            }}
            modelOptions={modelOptions}
          />
        ) : conversationStatus === 'loading' ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-xs text-[hsl(var(--muted-foreground))]">
            <PrecisionRingLoader size="md" />
            <p>Loading conversation…</p>
          </div>
        ) : conversationStatus === 'not_found' ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <MessageSquare className="h-8 w-8 text-[hsl(var(--muted-foreground))]" />
            <div>
              <p className="text-sm font-medium text-[hsl(var(--foreground))]">Conversation not found</p>
              <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                {conversationError || 'This chat is no longer saved.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleNewChat}
              className="rounded-lg border border-border bg-[hsl(var(--surface-3))] px-3 py-1.5 text-xs text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))] cursor-pointer"
            >
              Start new chat
            </button>
          </div>
        ) : conversationStatus === 'error' ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm font-medium text-[hsl(var(--foreground))]">Failed to load conversation</p>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {conversationError || 'Try again or start a new chat.'}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  loadedConversationIdRef.current = null;
                  setConversationReloadToken((token) => token + 1);
                }}
                className="rounded-lg border border-border bg-[hsl(var(--surface-3))] px-3 py-1.5 text-xs text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-2))] cursor-pointer"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={handleNewChat}
                className="rounded-lg border border-border px-3 py-1.5 text-xs text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] cursor-pointer"
              >
                New chat
              </button>
            </div>
          </div>
        ) : isEmpty ? (
          <div className="flex flex-1 flex-col justify-between px-3 pt-4 pb-2.5">
            <div className="my-auto flex flex-col items-center pb-3 text-center">
              <h2 className="text-sm font-medium tracking-[-0.01em] text-[hsl(var(--foreground))]">
                What are we designing today?
              </h2>
              <p className="mt-1 text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                Describe a 3D asset or pipeline to start.
              </p>

              <div className="mt-3.5 grid w-full grid-cols-1 gap-1.5">
                {STARTER_CARDS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={card.title}
                      type="button"
                      onClick={() => { void handleSend(card.prompt); }}
                      className="group flex items-center gap-2.5 rounded-lg border border-border bg-[hsl(var(--surface-1))] px-2.5 py-2 text-left transition-colors hover:border-[hsl(var(--brand-yellow))] hover:bg-[hsl(var(--surface-3))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                    >
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--brand-yellow))]">
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-[hsl(var(--foreground))]">
                          {card.title}
                        </div>
                        <div className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                          {card.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="w-full pt-2">
              {composer}
            </div>
          </div>
        ) : (
          <MessageScroller
            navigation="rail"
            busy={isResponding}
            viewportClassName="px-3.5 py-3.5"
            contentClassName="flex w-full flex-col gap-3"
          >
            {todos.length > 0 && <TodoList items={todos} title="Agent Plan" defaultOpen={false} />}

            <MessageGroup spacing="default">
              {messages.slice(1).map((msg) => (
                <ChatMessageRow
                  key={msg.id}
                  msg={msg}
                  agentName={agentSettings.name}
                  agentAvatarUrl={agentSettings.avatarUrl}
                  onOperationStatusChange={handleOperationStatusChange}
                  onSubmitOptions={(selection) => handleSend(selection)}
                  onRetry={
                    msg.from === 'user' && !isResponding
                      ? () => { void handleSend(msg.text, true, msg.id); }
                      : undefined
                  }
                />
              ))}

            {pendingApproval && (
              <ToolApproval
                tool={pendingApproval.tool || `formesh3d.${activeTool}.run`}
                title={pendingApproval.approvalId ? "Approve destructive action?" : "Run agent workflow?"}
                description={pendingApproval.prompt}
                status={pendingApproval.status}
                parameters={pendingApproval.arguments
                  ? Object.entries(pendingApproval.arguments).slice(0, 8).map(([key, value]) => ({
                      id: key,
                      label: key,
                      value: typeof value === 'string' ? value : JSON.stringify(value),
                    }))
                  : [
                      { id: 'p-1', label: 'Tool', value: activeTool },
                      { id: 'p-2', label: 'Asset', value: currentAsset?.name || 'None selected' },
                    ]}
                onApprove={() => {
                  const current = pendingApproval;
                  if (current.approvalId) {
                    setPendingApproval({ ...current, status: 'approving', prompt: 'Submitting one-time approval…' });
                    void getApiClient().post<AgentToolCall>(
                      `/api/v1/agent/tool-approvals/${encodeURIComponent(current.approvalId)}/execute`,
                      {},
                    ).then((result) => {
                      applyApprovalSnapshot(current, {
                        approval_id: current.approvalId!,
                        conversation_id: current.conversationId || routeConversationId || '',
                        call_id: current.callId || result.call_id || '',
                        workspace_id: current.workspaceId || result.workspace_id,
                        tool: current.tool || result.tool,
                        status: result.status === 'completed' ? 'completed' : 'failed',
                        result: result as unknown as Record<string, unknown>,
                        error: result.error,
                      });
                    }).catch((error: unknown) => {
                      const details = typeof error === 'object' && error !== null
                        ? error as { status?: number; response?: { status?: number; data?: { detail?: string } }; message?: string }
                        : undefined;
                      const status = details?.status ?? details?.response?.status;
                      const detail = details?.response?.data?.detail || details?.message || String(error);
                      if (status === 409 && detail.toLowerCase().includes('active turn')) {
                        setPendingApproval((previous) => previous?.approvalId === current.approvalId
                          ? { ...previous, status: 'pending', prompt: 'This conversation is busy. The server has not consumed this approval; wait for the active turn, then approve once.' }
                          : previous);
                      } else {
                        void reconcileApprovalStatus({ ...current, status: 'running', prompt: 'Approval request outcome is uncertain. Reconciling with the server…' });
                      }
                    });
                    return;
                  }
                  const promptToRun = current.prompt;
                  const approvalMessageId = current.messageId;
                  setPendingApproval({ prompt: promptToRun, status: 'approved', messageId: approvalMessageId });
                  void handleSend(promptToRun, true, approvalMessageId);
                }}
                onDeny={() => {
                  const current = pendingApproval;
                  if (current.approvalId) {
                    setPendingApproval({ ...current, status: 'approving', prompt: 'Recording denial with the server…' });
                    void getApiClient().post(
                      `/api/v1/agent/tool-approvals/${encodeURIComponent(current.approvalId)}/deny`,
                      {},
                    ).then(() => {
                      applyApprovalSnapshot(current, {
                        approval_id: current.approvalId!,
                        conversation_id: current.conversationId || routeConversationId || '',
                        call_id: current.callId || '',
                        workspace_id: current.workspaceId,
                        tool: current.tool || '',
                        status: 'denied',
                        error: 'Denied by user',
                      });
                    }).catch(() => {
                      void reconcileApprovalStatus({ ...current, status: 'running', prompt: 'Denial outcome is uncertain. Reconciling with the server…' });
                    });
                    return;
                  }
                  setPendingApproval((previous) => previous ? { ...previous, status: 'denied' } : null);
                }}
                onReconcile={() => { void reconcileApprovalStatus(); }}
              />
            )}

            {isResponding && messages[messages.length - 1]?.status !== 'streaming' && (
              <Message from="assistant" animateIn>
                <MessageAvatar>
                  <img
                    src={agentSettings.avatarUrl || DEFAULT_AGENT_AVATAR}
                    alt={agentSettings.name || 'Hina'}
                    className="h-full w-full rounded-full object-cover"
                  />
                </MessageAvatar>
                <MessageContent>
                  <MessageHeader>
                    <span className="font-medium text-[hsl(var(--foreground))]">
                      {agentSettings.name || 'Hina'}
                    </span>
                  </MessageHeader>
                  <MessageBubble variant="outline">
                    <MessageBubbleContent>
                      <div className="flex items-center gap-2">
                        <LiquidThinkingDots />
                        <ThinkingShimmer className="text-xs">Thinking…</ThinkingShimmer>
                      </div>
                    </MessageBubbleContent>
                  </MessageBubble>
                </MessageContent>
              </Message>
            )}
          </MessageGroup>
        </MessageScroller>
        )}

        {!settingsOpen && canCompose && !isEmpty && (
          <div className="shrink-0 px-4 pb-3 pt-1">
            <div className="mx-auto w-full max-w-3xl">
              {composer}
              <p className="mt-1.5 text-center text-[10px] text-[hsl(var(--muted-foreground))]/80">
                {agentSettings.name || 'Hina'} can make mistakes. Verify important details and check{' '}
                <a
                  href="https://github.com/Silentzx2/ForMesh3D"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2 hover:text-[hsl(var(--foreground))]"
                >
                  GitHub
                </a>{' '}
                for exact source.
              </p>
            </div>
          </div>
        )}
      </section>

      <AgentWorkspace
        agentActivities={agentActivities}
        chatCollapsed={chatCollapsed}
        onExpandChat={() => setChatCollapsed(false)}
        externalWorkflow={agentWorkflowSync}
        onSelectTemplate={(prompt) => { void handleSend(prompt); }}
      />
    </div>
  );
};
