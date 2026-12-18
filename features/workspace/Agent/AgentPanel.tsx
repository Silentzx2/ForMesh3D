'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Box, CheckCircle2, Image as ImageIcon, Loader2, MessageSquare, Plus, RotateCcw, Sparkles, Trash2, Upload, User, Workflow, X } from 'lucide-react';
import { toast } from "@/components/motion/animated-toast-stack";
import { getApiClient } from '@/services/apiClient';
import { uploadMeshAsset } from '@/features/workspace/types';
import { StudioAgent } from '@/components/icons/hugeicons-components';
import { ContextMeter, type ContextSegment } from '@/components/agents/context-meter';
import {
  Message,
  MessageAvatar,
  MessageBubble,
  MessageBubbleContent,
  MessageContent,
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
import { StreamingResponse } from '@/components/agents/streaming-response';
import { TodoList, type TodoItem } from '@/components/agents/todo-list';
import {
  ToolApproval,
  type ToolApprovalStatus,
} from '@/components/agents/tool-approval';
import { useWorkspaceAssets, useWorkspaceTool } from '@/features/workspace/store/workspaceSlices';
import { useAgent } from './useAgent';
import { ThinkingToggle } from '@/components/agents/thinking-toggle';
import type { AgentToolCall } from '@/types/api';

import {
  Alert,
  AlertClose,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
} from '@/components/motion/alert';

interface ChatMessage {
  id: string;
  from: 'user' | 'assistant';
  text: string;
  thinking?: string;
  timestamp: string;
  toolCalls?: AgentToolCall[];
  duration?: number;
  isStreaming?: boolean;
}

interface ChatThread {
  id: string;
  title: string;
  updatedAt: number;
  backendConversationId?: string;
  messages: ChatMessage[];
}

const STORAGE_KEY = 'formesh3d.agent.threads.v1';

function createThread(): ChatThread {
  return {
    id: `thread-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: 'New chat',
    updatedAt: Date.now(),
    messages: INITIAL_MESSAGES,
  };
}

function loadThreads(): ChatThread[] {
  if (typeof window === 'undefined') return [createThread()];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [createThread()];
    const parsed = JSON.parse(raw) as ChatThread[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [createThread()];
  } catch {
    return [createThread()];
  }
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
  },
];

const CONTEXT_LIMIT = 8_192;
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

const ChatMessageRow = React.memo(function ChatMessageRow({
  msg,
  onRetry,
}: {
  msg: ChatMessage;
  onRetry?: () => void;
}) {
  return (
    <Message from={msg.from} className="group/msg" animateIn>
      <MessageAvatar>
        {msg.from === 'assistant' ? (
          <StudioAgent className="h-3.5 w-3.5 text-primary" />
        ) : (
          <User className="h-3.5 w-3.5" />
        )}
      </MessageAvatar>
      <MessageContent>
        <MessageHeader>
          <span className="font-medium text-[hsl(var(--foreground))]">
            {msg.from === 'assistant' ? 'Agent' : 'You'}
          </span>
          <span className="font-mono text-[10px] opacity-70">
            {msg.timestamp}
          </span>
          {msg.from === 'user' && onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              title="Retry prompt"
              aria-label="Retry prompt"
              className="ml-1 inline-flex h-5 w-5 items-center justify-center rounded-md text-[hsl(var(--muted-foreground))] opacity-0 transition-opacity hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] group-hover/msg:opacity-100 focus-visible:opacity-100 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          ) : null}
        </MessageHeader>
        <MessageBubble variant={msg.from === 'user' ? 'solid' : 'soft'} animateIn>
          <MessageBubbleContent className="space-y-2">
            {msg.from === 'assistant' && msg.thinking ? (
              <AgentActivity
                items={[
                  {
                    id: `${msg.id}-thinking`,
                    type: 'text',
                    content: (
                      <p className="whitespace-pre-wrap text-[11px] leading-relaxed">
                        {msg.thinking}
                      </p>
                    ),
                  },
                ]}
                status={msg.isStreaming && !msg.text ? 'working' : 'complete'}
                duration={msg.duration ?? 1}
                collapseOnComplete
              />
            ) : null}
            {msg.from === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0 && (
              <AgentActivity
                items={msg.toolCalls.map((tc) => ({
                  id: tc.tool,
                  type: 'tool' as const,
                  action: tc.tool,
                  target: tc.operation_id || tc.tool,
                  status: tc.status === 'completed' ? 'complete' : 'error',
                }))}
                status="complete"
                duration={msg.duration}
                collapseOnComplete
              />
            )}
            {msg.from === 'assistant' && msg.id !== 'welcome-1' ? (
              <StreamingResponse
                status={msg.isStreaming ? 'streaming' : 'complete'}
                copyText={msg.text}
              >
                <p className="whitespace-pre-wrap">{msg.text}</p>
              </StreamingResponse>
            ) : (
              <p className="whitespace-pre-wrap">{msg.text}</p>
            )}
          </MessageBubbleContent>
        </MessageBubble>
      </MessageContent>
    </Message>
  );
});

export const AgentPanel: React.FC = () => {
  const { activeTool } = useWorkspaceTool();
  const { workspaceId, selectedAssetId, currentAsset, refreshAssets } = useWorkspaceAssets();

  const {
    thinkingMode,
    isResponding,
    isUnconfigured,
    sendMessageStream,
    stopGeneration,
    clearConversation,
    setConversationId,
    compactConversation,
    toggleThinking,
  } = useAgent({
    workspaceId: workspaceId ?? undefined,
    autoConnect: true,
  });

  const [threads, setThreads] = useState<ChatThread[]>(() => loadThreads());
  const [activeThreadId, setActiveThreadId] = useState<string>(() => threads[0]?.id ?? '');
  const activeThread = React.useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? threads[0],
    [threads, activeThreadId],
  );
  const messages = activeThread?.messages ?? INITIAL_MESSAGES;

  const setMessages = useCallback(
    (updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
      setThreads((prev) =>
        prev.map((thread) => {
          if (thread.id !== (activeThread?.id ?? activeThreadId)) return thread;
          const nextMessages = typeof updater === 'function' ? updater(thread.messages) : updater;
          const firstUser = nextMessages.find((m) => m.from === 'user')?.text;
          return {
            ...thread,
            title: firstUser ? firstUser.slice(0, 42) : thread.title,
            updatedAt: Date.now(),
            messages: nextMessages,
          };
        }),
      );
    },
    [activeThread?.id, activeThreadId],
  );

  useEffect(() => {
    try {
      const serializable = threads.slice(0, 30).map((t) => ({
        ...t,
        messages: t.messages.map((m) => ({ ...m, isStreaming: false })),
      }));
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(serializable));
    } catch {
      // Ignore storage quota errors
    }
  }, [threads]);

  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [pendingApproval, setPendingApproval] = useState<{
    prompt: string;
    status: ToolApprovalStatus;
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
    previewUrl?: string;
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
      setAttachedFile((prev) => (prev ? { ...prev, progress: pct } : prev));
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

  const handleSend = useCallback((prompt: string, skipApproval = false) => {
    if (isResponding) return;

    if (attachedFile && (attachedFile.status === 'uploading' || attachedFile.status === 'verifying')) {
      toast.info('Please wait for the file upload to finish.');
      return;
    }
    if (attachedFile?.status === 'error') {
      toast.error('Remove or retry the failed attachment before sending.');
      return;
    }

    if (isUnconfigured) {
      toast.warning('Agent runtime not configured. Run "Agent Runtime Install" in Manager.');
      setShowSetupWarning(true);
      return;
    }

    const attachmentNote = attachedFile
      ? attachedFile.kind === 'image'
        ? `[Attached image: ${attachedFile.name}${attachedFile.fileId ? ` (file_id: ${attachedFile.fileId})` : ''}]\n`
        : `[Attached 3D mesh: ${attachedFile.name}${attachedFile.assetId ? ` (asset_id: ${attachedFile.assetId})` : ''}]\n`
      : '';
    const effectivePrompt = `${attachmentNote}${prompt}`;

    const now = new Date();
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      from: 'user',
      text: effectivePrompt,
      timestamp: formatTime(now),
    };
    setMessages((prev) => [...prev, userMsg]);
    if (attachedFile) clearAttachedFile();

    if (!skipApproval && /workflow|\/workflow/i.test(prompt)) {
      setPendingApproval({ prompt: effectivePrompt, status: 'pending' });
      return;
    }

    setPendingApproval(null);

    const activeAssetId =
      attachedFile?.assetId || currentAsset?.asset_id || currentAsset?.id || selectedAssetId || undefined;
    const streamMsgId = `assistant-${Date.now()}`;
    let streamCreated = false;

    void sendMessageStream(
      effectivePrompt,
      { activeAssetId, activeTool },
      (delta) => {
        setMessages((prev) => {
          if (!streamCreated) {
            streamCreated = true;
            return [
              ...prev,
              {
                id: streamMsgId,
                from: 'assistant',
                text: delta,
                timestamp: formatTime(new Date()),
                isStreaming: true,
              },
            ];
          }
          return prev.map((m) => (m.id === streamMsgId ? { ...m, text: m.text + delta } : m));
        });
      },
      (thinkingDelta) => {
        setMessages((prev) => {
          if (!streamCreated) {
            streamCreated = true;
            return [
              ...prev,
              {
                id: streamMsgId,
                from: 'assistant',
                text: '',
                thinking: thinkingDelta,
                timestamp: formatTime(new Date()),
                isStreaming: true,
              },
            ];
          }
          return prev.map((m) =>
            m.id === streamMsgId ? { ...m, thinking: (m.thinking ?? '') + thinkingDelta } : m,
          );
        });
      },
    )
      .then((result) => {
        if (!result) {
          setMessages((prev) =>
            prev.map((m) => (m.id === streamMsgId ? { ...m, isStreaming: false } : m)),
          );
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

        if (response.conversation_id) {
          const targetThreadId = activeThread?.id ?? activeThreadId;
          setThreads((prev) =>
            prev.map((t) =>
              t.id === targetThreadId ? { ...t, backendConversationId: response.conversation_id } : t,
            ),
          );
        }

        setMessages((prev) => {
          if (!streamCreated) {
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
                isStreaming: false,
              },
            ];
          }
          return prev.map((m) =>
            m.id === streamMsgId
              ? {
                  ...m,
                  text: response.message || m.text,
                  thinking: response.thinking || m.thinking,
                  toolCalls: response.tool_calls,
                  duration,
                  isStreaming: false,
                }
              : m,
          );
        });
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'Agent request failed';
        toast.error(message);
        setMessages((prev) => {
          if (streamCreated) {
            return prev.map((m) =>
              m.id === streamMsgId ? { ...m, text: m.text || message, isStreaming: false } : m,
            );
          }
          return [
            ...prev,
            {
              id: `assistant-err-${Date.now()}`,
              from: 'assistant',
              text: message,
              timestamp: formatTime(new Date()),
            },
          ];
        });
      });
  }, [isResponding, isUnconfigured, attachedFile, currentAsset, selectedAssetId, activeTool, sendMessageStream, refreshAssets, activeThread?.id, activeThreadId, setMessages]);

  const handleStop = useCallback(() => {
    stopGeneration();
    setTodos((prev) =>
      prev.map((item) =>
        item.status === 'in-progress' ? { ...item, status: 'cancelled' } : item,
      ),
    );
  }, [stopGeneration]);

  const handleCompact = useCallback(() => {
    if (isCompacting) return;
    setIsCompacting(true);
    void compactConversation().then((res) => {
      setMessages((prev) => (prev.length > 2 ? [prev[0], prev[prev.length - 1]] : prev));
      setTodos((prev) =>
        prev.map((item, index) => (index === prev.length - 1 ? { ...item, detail: undefined } : item)),
      );
      toast.info(res ? `Context compacted (${res.tokens_saved} tokens saved)` : 'Context compacted');
    }).finally(() => {
      setIsCompacting(false);
    });
  }, [isCompacting, compactConversation]);

  const handleNewChat = useCallback(() => {
    if (isResponding) stopGeneration();
    const fresh = createThread();
    setThreads((prev) => [fresh, ...prev]);
    setActiveThreadId(fresh.id);
    setTodos([]);
    setPendingApproval(null);
    setConversationId(undefined);
  }, [isResponding, stopGeneration, setConversationId]);

  const handleSelectThread = useCallback(
    (thread: ChatThread) => {
      if (isResponding) stopGeneration();
      setActiveThreadId(thread.id);
      setTodos([]);
      setPendingApproval(null);
      setConversationId(thread.backendConversationId);
    },
    [isResponding, stopGeneration, setConversationId],
  );

  const handleDeleteThread = useCallback(
    (thread: ChatThread) => {
      if (thread.backendConversationId) {
        clearConversation(thread.backendConversationId);
      }
      setThreads((prev) => {
        const remaining = prev.filter((t) => t.id !== thread.id);
        if (remaining.length === 0) {
          const fresh = createThread();
          setActiveThreadId(fresh.id);
          setConversationId(undefined);
          return [fresh];
        }
        if (thread.id === activeThreadId) {
          setActiveThreadId(remaining[0].id);
          setConversationId(remaining[0].backendConversationId);
        }
        return remaining;
      });
    },
    [activeThreadId, clearConversation, setConversationId],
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

  const isEmpty = messages.length <= 1 && !isResponding && !pendingApproval;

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
              {attachedFile.previewUrl ? (
                <img
                  src={attachedFile.previewUrl}
                  alt={attachedFile.name}
                  className="h-7 w-7 shrink-0 rounded-md object-cover ring-1 ring-white/10"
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
              <div className="h-0.5 w-full bg-[hsl(var(--surface-3))]">
                <motion.div
                  className="h-full bg-[hsl(var(--brand-yellow))]"
                  initial={{ width: 0 }}
                  animate={{ width: `${attachedFile.progress}%` }}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                />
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
            handleSend(`Build or review a workflow for the ${activeTool} tool`);
            return;
          }
        }}
      onCommand={(command) => {
        if (command === 'inspect') {
          handleSend(
            currentAsset
              ? `Inspect active mesh "${currentAsset.name}" (${currentAsset.faces} faces, ${currentAsset.vertices} vertices)`
              : 'Inspect active mesh',
          );
        } else if (command === 'retopo') {
          handleSend('Suggest quad retopology parameters for the active mesh');
        } else if (command === 'workflow') {
          handleSend(`Build a generation workflow for ${activeTool}`);
        }
      }}
      onSubmit={(value) => handleSend(value)}
      loading={isResponding}
      onStop={handleStop}
      minRows={isEmpty ? 2 : 1}
      maxRows={5}
      placeholder="Ask the agent or type / for commands…"
      trailingAction={
        <div className="flex items-center gap-1.5">
          <ContextMeter
            segments={contextSegments}
            limit={CONTEXT_LIMIT}
            onCompact={handleCompact}
            compacting={isCompacting}
            side="top"
            align="end"
            compact
            panelClassName="bottom-[92px] -right-[70px]"
          />
          <ThinkingToggle
            mode={thinkingMode}
            onChange={(mode) => {
              void toggleThinking(mode)
                .then((res) => toast.info(`Thinking mode: ${res.thinking}`))
                .catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Failed to toggle thinking'));
            }}
            disabled={isUnconfigured || isResponding}
            size="sm"
          />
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
            onClick={handleNewChat}
            aria-label="New chat"
            className="flex w-full items-center gap-2 rounded-xl border border-border bg-[hsl(var(--surface-3))] px-3 py-2 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--surface-1))] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New chat</span>
          </button>
        </div>

        <div className="px-3 pb-1 text-[10px] font-medium tracking-wide text-[hsl(var(--muted-foreground))]">
          Recent
        </div>

        <div className="no-scrollbar flex-1 space-y-1 overflow-y-auto p-2">
          {threads.map((thread) => {
            const isActive = thread.id === activeThread?.id;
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
                  onClick={() => handleSelectThread(thread)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  <span className="truncate">{thread.title}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteThread(thread)}
                  aria-label={`Delete ${thread.title}`}
                  className="rounded-md p-1 opacity-0 transition-opacity hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--destructive))] group-hover:opacity-100 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Right Main Area: Seamless Agent Chat with Drag & Drop */}
      <section
        aria-label="Agent chat"
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            if (!isDraggingFile) setIsDraggingFile(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDraggingFile(false);
          }
        }}
        onDrop={(e) => {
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
          {isDraggingFile && (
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
              <AlertTitle>Agent runtime not configured</AlertTitle>
              <AlertDescription>
                Run &ldquo;Agent Runtime Install&rdquo; in Manager to enable local agent chat.
              </AlertDescription>
            </AlertContent>
            <AlertClose />
          </Alert>
        </div>

        {isEmpty ? (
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
              </div>

              <div className="mt-4 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-3">
                {STARTER_CARDS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={card.title}
                      type="button"
                      onClick={() => handleSend(card.prompt)}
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
                  onRetry={
                    msg.from === 'user'
                      ? () => handleSend(msg.text, true)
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
                  setPendingApproval({ prompt: promptToRun, status: 'approved' });
                  handleSend(promptToRun, true);
                }}
                onDeny={() => {
                  setPendingApproval((curr) => (curr ? { ...curr, status: 'denied' } : null));
                }}
              />
            )}

            {isResponding && !messages[messages.length - 1]?.isStreaming && (
              <Message from="assistant" animateIn>
                <MessageAvatar>
                  <StudioAgent className="h-3.5 w-3.5 text-primary" />
                </MessageAvatar>
                <MessageContent>
                  <MessageHeader>
                    <span className="font-medium text-[hsl(var(--foreground))]">
                      Agent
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

        {!isEmpty && (
          <div className="shrink-0 px-4 pb-4 pt-1">
            <div className="mx-auto w-full max-w-3xl">
              {composer}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
