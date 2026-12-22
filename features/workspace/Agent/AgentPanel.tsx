'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AnimatePresence, motion } from 'motion/react';
import { Box, CheckCircle2, FolderOpen, History, Image as ImageIcon, Loader2, MessageSquare, MessageSquarePlus, MessagesSquare, Plus, RotateCcw, Settings2, Sparkles, Trash2, Upload, User, Workflow, X } from 'lucide-react';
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
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/motion/card';
import { StreamingResponse } from '@/components/agents/streaming-response';
import { ToolResult, ToolResultOutput } from '@/components/agents/tool-result';
import { Drawer } from '@/components/motion/drawer';
import { TodoList, type TodoItem } from '@/components/agents/todo-list';
import { RightAssetsPanel } from '../RightPanel/RightAssetsPanel';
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
  loadAgentSettings,
  type AgentPersonaSettings,
} from './AgentSettingsModal';
import { StudioSelect } from '@/components/ui/studio-select';
import type { AgentModelOptions, AgentToolCall } from '@/types/api';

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

/** Agent turn mutex - proper async lock instead of boolean flag */
class AgentTurnLock {
  private lock: Promise<void> | null = null;
  private resolve: (() => void) | null = null;
  private isLocked = false;

  /** Try to acquire the lock. Returns a release function if acquired, null if busy. */
  tryAcquire(): (() => void) | null {
    if (this.isLocked) return null;
    this.isLocked = true;
    this.lock = new Promise<void>((resolve) => { this.resolve = resolve; });
    return () => this.release();
  }

  /** Acquire the lock, waiting if necessary. Returns a release function. */
  async acquire(): Promise<() => void> {
    if (this.isLocked && this.lock) {
      await this.lock;
    }
    return this.tryAcquire()!;
  }

  /** Release the lock */
  private release(): void {
    this.isLocked = false;
    if (this.resolve) {
      this.resolve();
      this.resolve = null;
      this.lock = null;
    }
  }

  /** Check if currently locked */
  get locked(): boolean {
    return this.isLocked;
  }
}

// Single instance for the component lifetime
const agentTurnLock = new AgentTurnLock();

interface ChatMessage {
  id: string;
  from: 'user' | 'assistant';
  text: string;
  thinking?: string;
  timestamp: string;
  toolCalls?: AgentToolCall[];
  attachment?: ChatAttachment;
  phase?: string;
  duration?: number;
  status?: MessageStatus;
}

function summarizeArgs(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  const entries = Object.entries(args).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (entries.length === 0) return '';
  return entries
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ')
    .slice(0, 120);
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
}): ThreadSummary {
  const parsed = summary.updated_at ? Date.parse(summary.updated_at) : Number.NaN;
  return {
    id: summary.conversation_id,
    title: summary.title || 'New chat',
    updatedAt: Number.isFinite(parsed) ? parsed : Date.now(),
    workspaceId: summary.workspace_id ?? undefined,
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
    if (from === 'user' && !attachment) {
      const split = splitAttachmentNote(text);
      if (split.attachment) {
        text = split.text;
        attachment = split.attachment;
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

function GeneratedMeshCard({ toolCall }: { toolCall: AgentToolCall }) {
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
          return;
        }
        if (['failed', 'cancelled', 'error', 'interrupted'].includes(status)) {
          setError(raw.error || raw.result?.error || `Generation ${status}`);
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
  }, [jobId, thumbnailUrl, error, toolCall.status]);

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
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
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
}: {
  msg: ChatMessage;
  onRetry?: () => void;
  agentName?: string;
  agentAvatarUrl?: string | null;
}) {
  return (
    <Message from={msg.from} className="group/msg" animateIn>
      <MessageAvatar>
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
          <span className="font-mono text-[10px] opacity-70">
            {msg.timestamp}
          </span>
        </MessageHeader>
        {msg.from === 'user' && msg.attachment ? (
          <div className="mb-2 w-[260px] max-w-full">
            <Card
              size="compact"
              className="gap-0 overflow-hidden border-border bg-[hsl(var(--surface-2))] py-0 text-[hsl(var(--foreground))] shadow-sm"
            >
              <div className="flex max-h-48 w-full items-center justify-center bg-[hsl(var(--surface-1))] p-2">
                {attachmentPreviewSrc(msg.attachment) ? (
                  <img
                    src={attachmentPreviewSrc(msg.attachment)}
                    alt={msg.attachment.name}
                    className="max-h-44 w-full rounded-lg object-contain"
                  />
                ) : (
                  <Box className="h-12 w-12 text-[hsl(var(--brand-yellow))]" />
                )}
              </div>
              <CardHeader className="gap-0.5 border-t border-border px-3 py-2">
                <CardTitle as="div" className="truncate text-[11px] font-medium">
                  {msg.attachment.name}
                </CardTitle>
                <CardDescription className="text-[10px] text-[hsl(var(--muted-foreground))]">
                  {msg.attachment.kind === 'image' ? 'Reference image' : 'Reference 3D mesh'}
                </CardDescription>
              </CardHeader>
            </Card>
          </div>
        ) : null}
        <MessageBubble variant={msg.from === 'user' ? 'solid' : 'soft'} animateIn>
          <MessageBubbleContent
            className={
              msg.from === 'user'
                ? 'space-y-2 border border-border bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))]'
                : 'space-y-2'
            }
            style={
              msg.from === 'user'
                ? { background: 'hsl(var(--surface-3))', color: 'hsl(var(--foreground))' }
                : undefined
            }
          >
            {msg.from === 'assistant' && ((msg.thinking && msg.thinking.trim()) || (msg.toolCalls && msg.toolCalls.length > 0) || msg.status === 'streaming') ? (
              <AgentActivity
                items={[
                  ...(msg.thinking && msg.thinking.trim()
                    ? msg.thinking
                        .split('\n')
                        .filter((line) => line.trim().length > 0)
                        .map((line, index) => ({
                          id: `${msg.id}-thinking-${index}`,
                          type: 'text' as const,
                          content: line,
                        }))
                    : []),
                  ...(msg.toolCalls ?? []).map((tc, index) => {
                    const argsText = summarizeArgs(tc.arguments);
                    return {
                      id: `${msg.id}-tool-${index}`,
                      type: 'step' as const,
                      label: (
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span className="font-medium">{tc.tool}</span>
                          {argsText ? (
                            <span className="min-w-0 truncate font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                              {argsText}
                            </span>
                          ) : null}
                        </span>
                      ),
                      status:
                        tc.status === 'pending'
                          ? ('active' as const)
                          : ('complete' as const),
                      meta:
                        tc.status === 'pending'
                          ? 'running'
                          : tc.error
                            ? `failed: ${tc.error}`
                            : tc.result_summary || tc.operation_id || 'done',
                    };
                  }),
                ]}
                status={msg.status === 'streaming' && !msg.text ? 'working' : 'complete'}
                activeLabel={msg.phase || 'Thinking…'}
                duration={msg.duration ?? 1}
                collapseOnComplete={true}
              />
            ) : null}
            {msg.from === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0 ? (
              <div className="mb-2 space-y-1.5">
                {msg.toolCalls.map((tc, index) => {
                  if (tc.tool === 'generate_mesh' && tc.status !== 'failed' && !tc.error) {
                    return <GeneratedMeshCard key={`${msg.id}-mesh-${index}`} toolCall={tc} />;
                  }
                  const outputText = tc.error
                    ? `Error: ${tc.error}`
                    : tc.result_summary || (tc.operation_id ? `Operation ID: ${tc.operation_id}` : '');
                  if (!outputText && tc.status !== 'pending') return null;
                  const resultStatus =
                    tc.status === 'pending'
                      ? 'running'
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
            ) : null}
            {msg.from === 'assistant' && msg.id !== 'welcome-1' ? (
              <StreamingResponse
                status={msg.status === 'streaming' ? 'streaming' : 'complete'}
                copyText={msg.text}
              >
                <div className="space-y-2 text-[13px] leading-relaxed [&_h1]:text-sm [&_h1]:font-semibold [&_h2]:text-[13px] [&_h2]:font-semibold [&_h3]:text-[13px] [&_h3]:font-medium [&_p]:my-1 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-4 [&_li]:my-0.5 [&_strong]:font-semibold [&_code]:rounded [&_code]:bg-[hsl(var(--surface-3))] [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11px] [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[hsl(var(--surface-0))] [&_pre]:p-2.5 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_a]:underline [&_table]:my-2 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1">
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
                    {msg.text}
                  </ReactMarkdown>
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

const EFFORT_LABELS: Record<string, string> = {
  off: 'Off (no thinking)',
  auto: 'Auto',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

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
  const [assetsDrawerOpen, setAssetsDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [agentSettings, setAgentSettings] = useState<AgentPersonaSettings>(DEFAULT_AGENT_SETTINGS);
  const [sessionEffort, setSessionEffort] = useState<AgentPersonaSettings['reasoningEffort'] | null>(null);
  const [modelOptions, setModelOptions] = useState<AgentModelOptions | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getApiClient()
      .getAgentModelOptions()
      .then((options) => {
        if (cancelled) return;
        setModelOptions(options);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [agentSettings.apiBaseUrl, agentSettings.apiModel]);

  useEffect(() => {
    setAgentSettings(loadAgentSettings());
    let cancelled = false;
    void fetch('/api/v1/agent/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Partial<AgentPersonaSettings> | null) => {
        if (cancelled || !data) return;
        const hydrated: AgentPersonaSettings = {
          name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : DEFAULT_AGENT_SETTINGS.name,
          avatarUrl: typeof data.avatarUrl === 'string' && data.avatarUrl.startsWith('data:image/') ? data.avatarUrl : null,
          tone: data.tone === 'concise' || data.tone === 'technical' || data.tone === 'chill' ? data.tone : 'chill',
          customInstructions: typeof data.customInstructions === 'string' ? data.customInstructions : '',
          reasoningEffort:
            typeof data.reasoningEffort === 'string' &&
            ['off', 'auto', 'low', 'medium', 'high'].includes(data.reasoningEffort)
              ? (data.reasoningEffort as AgentPersonaSettings['reasoningEffort'])
              : DEFAULT_AGENT_SETTINGS.reasoningEffort,
          apiBaseUrl: typeof data.apiBaseUrl === 'string' ? data.apiBaseUrl : '',
          apiModel: typeof data.apiModel === 'string' ? data.apiModel : '',
          apiKeyConfigured: Boolean(data.apiKeyConfigured),
        };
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
  const deletedConversationIdsRef = useRef<Set<string>>(new Set());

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
        setThreads((res.conversations ?? []).map(summaryToThread));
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
    setPendingApproval(null);
    if (!routeConversationId) {
      loadedConversationIdRef.current = null;
      replaceMessages(INITIAL_MESSAGES);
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
        replaceMessages(normalizeStoredMessages(conversation.messages));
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
      const serialized = nextMessages.map((message) => ({
        ...message,
        status: message.status === 'streaming' ? ('complete' as const) : message.status,
        phase: undefined,
      }));
      const savePromise = getApiClient()
        .upsertAgentConversation(conversationId, {
          title,
          workspace_id: workspaceId ?? undefined,
          messages: serialized as unknown as Array<Record<string, unknown>>,
        })
        .then((saved) => {
          const summary = summaryToThread(saved);
          setThreads((prev) => {
            const exists = prev.some((thread) => thread.id === summary.id);
            const next = exists
              ? prev.map((thread) => (thread.id === summary.id ? summary : thread))
              : [summary, ...prev];
            return next.sort((a, b) => b.updatedAt - a.updatedAt);
          });
          return true;
        })
        .catch((err: unknown) => {
          toast.error(err instanceof Error ? `Failed to save chat: ${err.message}` : 'Failed to save chat');
          return false;
        });
      pendingSaveRef.current = savePromise;
      return savePromise;
    },
    [workspaceId],
  );

  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [pendingApproval, setPendingApproval] = useState<{
    prompt: string;
    status: ToolApprovalStatus;
    messageId?: string;
  } | null>(null);
  const [showSetupWarning, setShowSetupWarning] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [attachedFile, setAttachedFile] = useState<{
    kind: 'image' | 'mesh';
    name: string;
    size: number;
    status: 'uploading' | 'verifying' | 'ready' | 'error';
    progress: number;
    fileId?: string;
    assetId?: string;
    workspaceId?: string;
    previewUrl?: string;
    thumbnailUrl?: string;
    error?: string;
  } | null>(null);

  const compactTimerRef = useRef<number | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const meshInputRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);

  const clearAttachedFile = useCallback(() => {
    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
    }
    setAttachedFile((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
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

    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
    }
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
    setAttachedFile((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return {
        kind: isImage ? 'image' : 'mesh',
        name: file.name,
        size: file.size,
        status: 'uploading',
        progress: 0,
        previewUrl,
      };
    });

    const onProgress = (loaded: number, total?: number) => {
      const denom = total && total > 0 ? total : file.size || 1;
      const pct = Math.min(99, Math.max(0, Math.round((loaded / denom) * 100)));
      setAttachedFile((prev) =>
        prev && prev.status === 'uploading' ? { ...prev, progress: Math.max(prev.progress, pct) } : prev,
      );
    };

    try {
      if (isImage) {
        const res = await getApiClient().uploadImageFile(file, onProgress, controller.signal);
        if (controller.signal.aborted) return;
        setAttachedFile((prev) =>
          prev
            ? {
                ...prev,
                status: 'ready',
                progress: 100,
                fileId: res.file_id,
                assetId: res.asset_id,
                workspaceId: res.workspace_id,
                thumbnailUrl: res.thumbnail_url,
              }
            : prev,
        );
        toast.success(`Attached image: ${file.name}`);
      } else {
        const asset = await uploadMeshAsset(file, {
          onProgress,
          onStage: (stage) => {
            setAttachedFile((prev) => (prev ? { ...prev, status: stage } : prev));
          },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        void refreshAssets();
        setAttachedFile((prev) =>
          prev
            ? {
                ...prev,
                status: 'ready',
                progress: 100,
                fileId: asset.fileId,
                assetId: asset.asset_id || asset.id,
                workspaceId: asset.workspace_id,
                thumbnailUrl: asset.thumbnail || `/api/v1/file-upload/thumbnail/${encodeURIComponent(asset.fileId || asset.asset_id || asset.id)}`,
              }
            : prev,
        );
      }
    } catch (err: unknown) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'CanceledError')) {
        return;
      }
      const message = err instanceof Error ? err.message : 'Failed to attach file';
      setAttachedFile((prev) => (prev ? { ...prev, status: 'error', error: message } : prev));
      toast.error(message);
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
      }
    }
  }, [refreshAssets]);

  useEffect(() => {
    if (isUnconfigured) {
      setShowSetupWarning(true);
    }
  }, [isUnconfigured]);

  useEffect(() => () => {
    if (compactTimerRef.current !== null) window.clearTimeout(compactTimerRef.current);
    if (uploadAbortRef.current) uploadAbortRef.current.abort();
  }, []);

  const handleSend = useCallback(async (prompt: string, skipApproval = false, resendMessageId?: string) => {
    if (isResponding) return;

    const resendTarget = resendMessageId
      ? messagesRef.current.find((m) => m.id === resendMessageId && m.from === 'user')
      : undefined;

    if (!resendTarget) {
      if (attachedFile && (attachedFile.status === 'uploading' || attachedFile.status === 'verifying')) {
        toast.info('Please wait for the file upload to finish.');
        return;
      }
      if (attachedFile?.status === 'error') {
        toast.error('Remove or retry the failed attachment before sending.');
        return;
      }
    }

    if (isUnconfigured) {
      toast.warning('Agent provider not configured. Open Agent settings to configure the hosted API endpoint and model.');
      setShowSetupWarning(true);
      return;
    }

    if (pendingSaveRef.current) {
      await pendingSaveRef.current;
    }

    const pendingAttachment = resendTarget ? (resendTarget.attachment ?? null) : attachedFile;
    const displayPrompt = resendTarget
      ? resendTarget.text
      : prompt.trim() || (
          pendingAttachment
            ? pendingAttachment.kind === 'image'
              ? 'Generate a 3D mesh from this image'
              : 'Use the attached 3D mesh'
            : ''
        );
    if (!displayPrompt) return;

    let conversationId = routeConversationId;
    let targetMessageId = resendTarget?.id;
    let nextMessages: ChatMessage[];

    if (resendTarget) {
      const index = messagesRef.current.findIndex((m) => m.id === resendTarget.id);
      if (index < 0) return;
      nextMessages = messagesRef.current.slice(0, index + 1);
      updateMessages(() => nextMessages);
      setTodos([]);
      if (!conversationId) {
        conversationId = generateConversationId();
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
        attachment: pendingAttachment
          ? {
              kind: pendingAttachment.kind,
              name: pendingAttachment.name,
              fileId: pendingAttachment.fileId,
              assetId: pendingAttachment.assetId,
              workspaceId: pendingAttachment.workspaceId,
              previewUrl: pendingAttachment.previewUrl,
              thumbnailUrl: pendingAttachment.thumbnailUrl,
            }
          : undefined,
      };
      if (!conversationId) {
        conversationId = generateConversationId();
        nextMessages = [...INITIAL_MESSAGES, userMsg];
        navigateToConversation(conversationId);
      } else {
        nextMessages = [...messagesRef.current, userMsg];
      }
      updateMessages(() => nextMessages);
      if (attachedFile) clearAttachedFile();
    }

    const activeConversationId = conversationId;
    loadedConversationIdRef.current = activeConversationId;
    setConversationId(activeConversationId);
    setConversationStatus(s => transitionConversation(s, 'ready') ?? s);
    setConversationError(null);

    const saved = await persistConversation(activeConversationId, nextMessages);
    if (!saved) return;

    if (!skipApproval && /workflow|\/workflow/i.test(displayPrompt)) {
      setPendingApproval({ prompt: displayPrompt, status: 'pending', messageId: targetMessageId });
      return;
    }

    setPendingApproval(null);

    const activeAssetId =
      pendingAttachment?.assetId || currentAsset?.asset_id || currentAsset?.id || selectedAssetId || undefined;
    const streamMsgId = `assistant-${Date.now()}`;

    void sendMessageStream(
      displayPrompt,
      {
        conversationId: activeConversationId,
        workspaceId: pendingAttachment?.workspaceId || workspaceId || undefined,
        activeAssetId,
        activeTool,
        activeImageFileId: pendingAttachment?.kind === 'image' ? pendingAttachment.fileId : undefined,
        activeImageName: pendingAttachment?.kind === 'image' ? pendingAttachment.name : undefined,
        resend: Boolean(resendTarget),
        agentName: agentSettings.name,
        agentTone: agentSettings.tone,
        customInstructions: agentSettings.customInstructions,
        reasoningEffort: sessionEffort ?? agentSettings.reasoningEffort,
      },
      (delta) => {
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
        if (evt.type === 'activity') {
          setTodos((prev) => [
            ...prev,
            { id: evt.id, title: evt.label, status: 'in-progress' },
          ]);
        } else if (evt.type === 'tool_call') {
          setTodos((prev) => [
            ...prev.map((item) =>
              item.status === 'in-progress' ? { ...item, status: 'completed' as const } : item,
            ),
            { id: evt.id, title: evt.tool, status: 'in-progress' as const },
          ]);
        } else {
          setTodos((prev) =>
            prev.map((item) =>
              item.id === evt.id
                ? {
                    ...item,
                    status: evt.status === 'completed' ? 'completed' : 'cancelled',
                    detail: evt.error || evt.result_summary || evt.operation_id,
                  }
                : item,
            ),
          );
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
            if (evt.type === 'tool_call') {
              toolCalls.push({ call_id: evt.id, tool: evt.tool, arguments: evt.arguments, status: 'pending' });
              return { ...m, toolCalls, phase: `Running ${evt.tool}…` };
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
    )
      .then((result) => {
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
              id: tc.operation_id || `${tc.tool}-${index}`,
              title: tc.tool,
              status: tc.status === 'completed' ? 'completed' : 'cancelled',
              detail: tc.error || tc.operation_id,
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
  }, [
    isResponding,
    isUnconfigured,
    attachedFile,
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
    clearAttachedFile,
  ]);

  const handleStop = useCallback(() => {
    stopGeneration();
    setTodos((prev) =>
      prev.map((item) =>
        item.status === 'in-progress' ? { ...item, status: 'cancelled' } : item,
      ),
    );
    updateMessages((prev) =>
      prev.map((m) => (m.status === 'streaming' ? { ...m, status: 'cancelled', phase: undefined } : m)),
    );
    if (routeConversationId) {
      void persistConversation(routeConversationId, messagesRef.current);
    }
  }, [stopGeneration, updateMessages, persistConversation, routeConversationId]);

  const handleCompact = useCallback(() => {
    if (isCompacting || !routeConversationId) return;
    setIsCompacting(true);
    void compactConversation().then((res) => {
      const previous = messagesRef.current;
      const compacted = previous.length > 2 ? [previous[0], previous[previous.length - 1]] : previous;
      updateMessages(() => compacted);
      void persistConversation(routeConversationId, compacted);
      setTodos((prev) =>
        prev.map((item, index) => (index === prev.length - 1 ? { ...item, detail: undefined } : item)),
      );
      toast.info(res ? `Context compacted (${res.tokens_saved} tokens saved)` : 'Context compacted');
    }).finally(() => {
      setIsCompacting(false);
    });
  }, [isCompacting, routeConversationId, compactConversation, updateMessages, persistConversation]);

  const handleNewChat = useCallback(() => {
    if (isResponding) stopGeneration();
    loadedConversationIdRef.current = null;
    replaceMessages(INITIAL_MESSAGES);
    setTodos([]);
    setPendingApproval(null);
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
  const effortOptions = modelOptions?.effortOptions ?? ['off', 'auto', 'low', 'medium', 'high'];
  const preferredEffort = sessionEffort ?? agentSettings.reasoningEffort;
  const effectiveEffort = effortOptions.includes(preferredEffort)
    ? preferredEffort
    : (effortOptions[0] ?? 'auto');
  const contextLimit = modelOptions?.contextSize ?? null;

  const composer = (
    <div className="space-y-2">
      <AnimatePresence>
        {attachedFile ? (
          <motion.div
            key="attached-file-pill"
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className={`relative inline-flex max-w-full flex-col overflow-hidden rounded-xl border bg-[hsl(var(--surface-2))] text-xs shadow-sm ${
              attachedFile.status === 'error'
                ? 'border-[hsl(var(--destructive))]/60'
                : 'border-border'
            }`}
          >
            <div className="flex items-center gap-2.5 px-2.5 py-1.5">
              {attachedFile.previewUrl || attachedFile.thumbnailUrl ? (
                <img
                  src={attachedFile.previewUrl || attachedFile.thumbnailUrl}
                  alt={attachedFile.name}
                  className="h-7 w-7 shrink-0 rounded-md object-contain ring-1 ring-white/10"
                />
              ) : (
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[hsl(var(--surface-3))]">
                  <Box className="h-4 w-4 text-[hsl(var(--brand-yellow))]" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="max-w-[220px] truncate font-medium text-[hsl(var(--foreground))]">
                  {attachedFile.name}
                </p>
                <p className="flex items-center gap-1.5 text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                  {attachedFile.status === 'uploading' && (
                    <>
                      <Loader2 className="h-2.5 w-2.5 animate-spin text-[hsl(var(--brand-yellow))]" />
                      <span>Uploading {attachedFile.progress}%</span>
                    </>
                  )}
                  {attachedFile.status === 'verifying' && (
                    <>
                      <Loader2 className="h-2.5 w-2.5 animate-spin text-[hsl(var(--brand-yellow))]" />
                      <span>Verifying…</span>
                    </>
                  )}
                  {attachedFile.status === 'ready' && (
                    <>
                      <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" />
                      <span>Ready</span>
                    </>
                  )}
                  {attachedFile.status === 'error' && (
                    <span className="text-[hsl(var(--destructive))]">
                      {attachedFile.error || 'Upload failed'}
                    </span>
                  )}
                  <span>·</span>
                  <span>
                    {attachedFile.size >= 1048576
                      ? `${(attachedFile.size / 1048576).toFixed(1)} MB`
                      : `${Math.max(1, Math.round(attachedFile.size / 1024))} KB`}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={clearAttachedFile}
                aria-label="Remove attachment"
                className="rounded-md p-1 text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {(attachedFile.status === 'uploading' || attachedFile.status === 'verifying') && (
              <div className="px-2.5 pb-2">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--surface-3))]">
                  <motion.div
                    className={`h-full rounded-full bg-[hsl(var(--brand-yellow))] ${
                      attachedFile.status === 'verifying' || attachedFile.progress === 0 ? 'animate-pulse' : ''
                    }`}
                    initial={{ width: '8%' }}
                    animate={{ width: `${Math.max(8, attachedFile.progress)}%` }}
                    transition={{ duration: 0.15, ease: 'easeOut' }}
                  />
                </div>
              </div>
            )}
          </motion.div>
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
        <div className="flex items-center gap-1.5">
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
          {effortOptions.length > 1 ? (
            <StudioSelect
              value={effectiveEffort}
              onValueChange={(value) =>
                setSessionEffort(value as AgentPersonaSettings['reasoningEffort'])
              }
              ariaLabel="Reasoning effort"
              disabled={isUnconfigured || isResponding}
              triggerClassName="w-auto h-7 rounded-full border-border bg-[hsl(var(--surface-2))] px-2.5 text-[11px] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))]"
              options={effortOptions.map((effort) => ({
                value: effort,
                label: `Effort: ${EFFORT_LABELS[effort] ?? effort}`,
              }))}
            />
          ) : null}
          <button
            type="button"
            onClick={() => setAssetsDrawerOpen(true)}
            title="Open workspace assets"
            aria-label="Open workspace assets"
            className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-[hsl(var(--surface-2))] px-2.5 text-[11px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Assets</span>
          </button>
        </div>
      }
    />
    </div>
  );

  return (
    <div className="flex h-full w-full overflow-hidden bg-[hsl(var(--surface-0))] text-[hsl(var(--foreground))]">
      {/* Left Sidebar: Seamless ChatGPT-style History Rail (matches workspace panel surface-2) */}
      <aside
        aria-label="Chat history"
        className="hidden w-60 shrink-0 flex-col border-r border-border bg-[hsl(var(--surface-2))] md:flex"
      >
        <div className="shrink-0 p-2.5">
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              handleNewChat();
            }}
            aria-label="New chat"
            className="flex w-full items-center gap-2 rounded-xl border border-border bg-[hsl(var(--surface-3))] px-3 py-2 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--surface-1))] cursor-pointer"
          >
            <MessageSquarePlus className="h-3.5 w-3.5 text-[hsl(var(--brand-yellow))]" />
            <span>New chat</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 px-3 pb-1 text-[10px] font-medium tracking-wide text-[hsl(var(--muted-foreground))]">
          <History className="h-3 w-3" />
          <span>Recent</span>
        </div>

        <div className="no-scrollbar flex-1 space-y-1 overflow-y-auto p-2">
          {threadsStatus === 'loading' ? (
            <div className="space-y-2 px-2.5 py-2">
              <div className="h-4 w-3/4 animate-pulse rounded bg-[hsl(var(--surface-3))]" />
              <div className="h-4 w-2/3 animate-pulse rounded bg-[hsl(var(--surface-3))]" />
              <div className="h-4 w-4/5 animate-pulse rounded bg-[hsl(var(--surface-3))]" />
            </div>
          ) : threadsStatus === 'error' ? (
            <div className="space-y-2 px-2.5 py-2 text-[11px] text-[hsl(var(--muted-foreground))]">
              <p>{threadsError || 'Failed to load conversations.'}</p>
              <button
                type="button"
                onClick={() => setThreadsReloadToken((token) => token + 1)}
                className="rounded-md border border-border px-2 py-1 text-[10px] text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))] cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : threads.length === 0 ? (
            <p className="px-2.5 py-2 text-[11px] text-[hsl(var(--muted-foreground))]">
              No saved chats yet.
            </p>
          ) : (
            threads.map((thread) => {
              const isActive = thread.id === routeConversationId;
              return (
                <div
                  key={thread.id}
                  className={`group flex items-center gap-1.5 rounded-xl px-2.5 py-2 text-xs transition-colors ${
                    isActive
                      ? 'bg-[hsl(var(--surface-3))] text-[hsl(var(--foreground))] font-medium'
                      : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))]/60 hover:text-[hsl(var(--foreground))]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(false);
                      handleSelectThread(thread);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                  >
                    <MessagesSquare
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isActive ? 'text-[hsl(var(--brand-yellow))]' : 'opacity-70'
                      }`}
                    />
                    <span className="truncate">{thread.title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { void handleDeleteThread(thread); }}
                    aria-label={`Delete ${thread.title}`}
                    className="rounded-md p-1 opacity-0 transition-opacity hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--destructive))] group-hover:opacity-100 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="shrink-0 border-t border-border bg-[hsl(var(--surface-1))] p-2.5">
          <button
            type="button"
            onClick={() => {
              setIsDraggingFile(false);
              setSettingsOpen((prev) => !prev);
            }}
            aria-label="Agent settings"
            aria-pressed={settingsOpen}
            className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-xs shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer ${
              settingsOpen
                ? 'border-[hsl(var(--brand-yellow))]/70 bg-[hsl(var(--surface-3))] font-medium text-[hsl(var(--foreground))]'
                : 'border-border bg-[hsl(var(--surface-2))] font-medium text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))]'
            }`}
          >
            <img
              src={agentSettings.avatarUrl || DEFAULT_AGENT_AVATAR}
              alt={agentSettings.name || 'Hina'}
              className="h-7 w-7 shrink-0 rounded-full border border-border object-cover"
            />
            <div className="min-w-0 flex-1 text-left">
              <span className="block truncate leading-tight">
                {agentSettings.name || 'Hina'}
              </span>
              <span className="block text-[10px] font-normal leading-tight text-[hsl(var(--muted-foreground))]">
                Agent settings
              </span>
            </div>
            <Settings2
              className={`h-4 w-4 shrink-0 ${
                settingsOpen ? 'text-[hsl(var(--brand-yellow))]' : 'text-[hsl(var(--muted-foreground))]'
              }`}
            />
          </button>
        </div>
      </aside>

      {/* Right Main Area: Seamless Agent Chat with Drag & Drop */}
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
          const file = e.dataTransfer?.files?.[0];
          if (file) void handleAttachFile(file);
        }}
        className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#141518]"
        style={{
          backgroundImage:
            'radial-gradient(65% 45% at 50% 0%, hsl(var(--brand-yellow) / 0.035), transparent 70%)',
        }}
      >
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleAttachFile(file);
          }}
        />
        <input
          ref={meshInputRef}
          type="file"
          accept=".glb,.gltf,.obj,.ply,.fbx,.stl"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleAttachFile(file);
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
        <div className={showSetupWarning ? 'shrink-0 border-b border-border px-3.5 py-2.5' : undefined}>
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
                Open Agent settings to configure the hosted API endpoint and model, and set AGENT_API_KEY in server .env.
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
            <Loader2 className="h-4 w-4 animate-spin text-[hsl(var(--brand-yellow))]" />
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
          <div className="flex flex-1 flex-col items-center justify-center px-6 pb-8">
            <div className="flex w-full max-w-2xl flex-col items-center">
              <h2 className="text-center text-2xl font-semibold tracking-tight text-[hsl(var(--foreground))]">
                What are we building today?
              </h2>
              <p className="mt-1.5 text-center text-xs text-[hsl(var(--muted-foreground))]">
                Inspect meshes, plan retopology &amp; UVs, or run 3D workflows.
              </p>

              <div className="mt-6 w-full">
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

              <div className="mt-4 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-3">
                {STARTER_CARDS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={card.title}
                      type="button"
                      onClick={() => { void handleSend(card.prompt); }}
                      className="group flex flex-col items-start gap-1.5 rounded-2xl border border-border bg-[hsl(var(--surface-2))] p-3.5 text-left transition-colors hover:border-[hsl(var(--primary))]/40 hover:bg-[hsl(var(--surface-3))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                    >
                      <div className="flex items-center gap-2 text-xs font-medium text-[hsl(var(--foreground))]">
                        <Icon className="h-3.5 w-3.5 text-[hsl(var(--brand-yellow))]" />
                        <span>{card.title}</span>
                      </div>
                      <span className="text-[11px] leading-4 text-[hsl(var(--muted-foreground))]">
                        {card.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <MessageScroller
            navigation="rail"
            busy={isResponding}
            viewportClassName="px-4 py-5"
            contentClassName="mx-auto flex w-full max-w-3xl flex-col gap-3"
          >
            {todos.length > 0 && <TodoList items={todos} title="Agent Plan" defaultOpen={false} />}

            <MessageGroup spacing="default">
              {messages.slice(1).map((msg) => (
                <ChatMessageRow
                  key={msg.id}
                  msg={msg}
                  agentName={agentSettings.name}
                  agentAvatarUrl={agentSettings.avatarUrl}
                  onRetry={
                    msg.from === 'user' && !isResponding
                      ? () => { void handleSend(msg.text, true, msg.id); }
                      : undefined
                  }
                />
              ))}

            {pendingApproval && (
              <ToolApproval
                tool={`formesh3d.${activeTool}.run`}
                title="Run agent workflow?"
                description={pendingApproval.prompt}
                status={pendingApproval.status}
                parameters={[
                  { id: 'p-1', label: 'Tool', value: activeTool },
                  { id: 'p-2', label: 'Asset', value: currentAsset?.name || 'None selected' },
                ]}
                onApprove={() => {
                  const promptToRun = pendingApproval.prompt;
                  const approvalMessageId = pendingApproval.messageId;
                  setPendingApproval({ prompt: promptToRun, status: 'approved', messageId: approvalMessageId });
                  void handleSend(promptToRun, true, approvalMessageId);
                }}
                onDeny={() => {
                  setPendingApproval((curr) => (curr ? { ...curr, status: 'denied' } : null));
                }}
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
                      <ThinkingShimmer className="text-xs">Thinking…</ThinkingShimmer>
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

      <Drawer
        open={assetsDrawerOpen}
        onOpenChange={setAssetsDrawerOpen}
        side="right"
        ariaLabel="Workspace assets"
        className="w-72 sm:w-80 overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-[hsl(var(--brand-yellow))]" />
            <span className="text-xs font-semibold tracking-tight text-[hsl(var(--foreground))]">
              Workspace Assets
            </span>
          </div>
          <button
            type="button"
            onClick={() => setAssetsDrawerOpen(false)}
            aria-label="Close workspace assets"
            className="grid h-7 w-7 place-items-center rounded-lg text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-hidden">
          <RightAssetsPanel />
        </div>
      </Drawer>
    </div>
  );
};
