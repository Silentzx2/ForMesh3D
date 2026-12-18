'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Cpu, Image as ImageIcon, RotateCcw, Sparkles, User, Workflow } from 'lucide-react';
import { toast } from "@/components/motion/animated-toast-stack";
import { StudioAgent } from '@/components/icons/hugeicons-components';
import { CameraTriad } from '@/features/workspace/Viewport/CameraTriad';
import { DownloadButton } from '@/components/motion/download-button';
import { DeleteButton } from '@/components/motion/delete-button';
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
import { AgentProgress } from '@/components/agents/loading-states/agent-progress';
import { ThinkingShimmer } from '@/components/agents/loading-states/thinking-shimmer';
import {
  PromptInput,
  type PromptAction,
  type PromptCommand,
  type PromptModel,
} from '@/components/agents/prompt-input';
import { AgentActivity } from '@/components/agents/agent-activity';
import { TodoList, type TodoItem } from '@/components/agents/todo-list';
import {
  ToolApproval,
  type ToolApprovalStatus,
} from '@/components/agents/tool-approval';
import {
  ImageGeneration,
  type ImageGenerationStatus,
} from '@/components/agents/image-generation';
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
  timestamp: string;
  toolCalls?: AgentToolCall[];
  duration?: number;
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

const CONTEXT_LIMIT = 32_000;
const SYSTEM_PROMPT_TOKENS = 720;
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const STARTER_PROMPTS = [
  'Generate a stylized mecha helmet',
  'Inspect active mesh',
  'Build a generation workflow',
] as const;

type LoadingEffectMode = 'shimmer' | 'progress';
const LOADING_EFFECT_MODES: readonly LoadingEffectMode[] = ['shimmer', 'progress'];

const AGENT_MODELS: PromptModel[] = [
  { value: 'studio-auto', label: 'Studio Auto', icon: <Sparkles /> },
  { value: 'mesh-architect', label: 'Mesh Architect', icon: <Box /> },
  { value: 'pipeline-planner', label: 'Pipeline Planner', icon: <Cpu /> },
];

const AGENT_ACTIONS: PromptAction[] = [
  { value: 'attach-mesh', label: 'Active Mesh Context', description: 'Include current viewport mesh stats', icon: <Box /> },
  { value: 'attach-image', label: 'Reference Image', description: 'Attach an image for 3D guidance', icon: <ImageIcon /> },
  { value: 'attach-workflow', label: 'Workflow Graph', description: 'Reference current node pipeline', icon: <Workflow /> },
];

const AGENT_COMMANDS: PromptCommand[] = [
  { value: 'inspect', label: 'Inspect Mesh', description: 'Check topology, UVs & bounds', icon: <Box /> },
  { value: 'retopo', label: 'Retopo Plan', description: 'Suggest quad remesh parameters', icon: <Sparkles /> },
  { value: 'workflow', label: 'Build Workflow', description: 'Draft a formesh3d.workflow DAG', icon: <Workflow /> },
];

const ChatMessageRow = React.memo(function ChatMessageRow({
  msg,
}: {
  msg: ChatMessage;
}) {
  return (
    <Message from={msg.from} animateIn>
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
        </MessageHeader>
        <MessageBubble variant={msg.from === 'user' ? 'solid' : 'soft'} animateIn>
          <MessageBubbleContent className="space-y-2">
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
            <p>{msg.text}</p>
          </MessageBubbleContent>
        </MessageBubble>
      </MessageContent>
    </Message>
  );
});

export const AgentPanel: React.FC = () => {
  // Hook returns
  const hook = useAgent({
    workspaceId: undefined,
    conversationId: undefined,
    autoConnect: true,
  });

  // Local state
  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_MESSAGES);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [loadingMode, setLoadingMode] = useState<LoadingEffectMode>('shimmer');
  const [meshStatus, setMeshStatus] = useState<ImageGenerationStatus>('idle');
  const [activePrompt, setActivePrompt] = useState<string | undefined>(undefined);
  const [pendingApproval, setPendingApproval] = useState<{
    prompt: string;
    status: ToolApprovalStatus;
  } | null>(null);
  const [showSetupWarning, setShowSetupWarning] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [isResponding, setIsResponding] = useState(false);

  // Refs
  const timersRef = useRef<number[]>([]);
  const compactTimerRef = useRef<number | null>(null);

  // Hook state
  const { thinkingMode, isReady, isUnconfigured, sendMessage, stopGeneration, clearConversation, compactConversation, toggleThinking } = hook;

  // Show warning if agent not configured
  useEffect(() => {
    if (isUnconfigured) {
      setShowSetupWarning(true);
    }
  }, [isUnconfigured]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);
  useEffect(() => () => {
    if (compactTimerRef.current !== null) window.clearTimeout(compactTimerRef.current);
  }, []);

  const handleSend = useCallback((prompt: string) => {
    if (isResponding) return;

    // Check if agent is ready
    if (!isReady && isUnconfigured) {
      toast.warning('Agent runtime not configured. Run "Agent Runtime Install" in Manager.');
      setShowSetupWarning(true);
      return;
    }

    const now = new Date();
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      from: 'user',
      text: prompt,
      timestamp: formatTime(now),
    };
    setMessages((prev) => [...prev, userMsg]);

    if (/workflow|\/workflow/i.test(prompt)) {
      setPendingApproval({ prompt, status: 'pending' });
      return;
    }

    setPendingApproval(null);
    clearTimers();

    const nextMode = LOADING_EFFECT_MODES[Math.floor(Math.random() * LOADING_EFFECT_MODES.length)];
    setLoadingMode(nextMode);
    setActivePrompt(prompt);
    setIsResponding(true);
    setMeshStatus('generating');

    sendMessage(prompt, {
      activeAssetId: undefined, // Could be from workspace context
      activeTool: undefined,
    }).then((response) => {
      if (!response) {
        clearTimers();
        setMeshStatus('error');
        return;
      }

      if (response.tool_calls && response.tool_calls.length > 0) {
        setTodos(
          response.tool_calls.map((tc, index) => ({
            id: tc.operation_id || `${tc.tool}-${index}`,
            title: tc.tool,
            status: tc.status === 'completed' ? 'completed' : 'cancelled',
          })),
        );
      }

      const assistantMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        from: 'assistant',
        text: response.message,
        timestamp: formatTime(new Date()),
        toolCalls: response.tool_calls,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    }).catch(() => {
      clearTimers();
      setMeshStatus('error');
    }).finally(() => {
      setIsResponding(false);
    });

    // Simulate progress for UI
    const t1 = window.setTimeout(() => {
      setMeshStatus('refining');
    }, 650);

    const t2 = window.setTimeout(() => {
      setMeshStatus('complete');
    }, 1400);

    timersRef.current.push(t1, t2);
  }, [isResponding, isReady, isUnconfigured, sendMessage, messages.length]);

  const handleStop = useCallback(() => {
    clearTimers();
    stopGeneration();
    setIsResponding(false);
    setMeshStatus('error');
    setTodos((prev) =>
      prev.map((item) =>
        item.status === 'in-progress' ? { ...item, status: 'cancelled' } : item,
      ),
    );
  }, [clearTimers, stopGeneration]);

  const handleCompact = useCallback(() => {
    if (isCompacting) return;
    setIsCompacting(true);
    compactTimerRef.current = window.setTimeout(() => {
      setMessages((prev) => (prev.length > 2 ? [prev[0], prev[prev.length - 1]] : prev));
      setTodos((prev) =>
        prev.map((item, index) => (index === prev.length - 1 ? { ...item, detail: undefined } : item)),
      );
      setIsCompacting(false);
      compactTimerRef.current = null;
      toast.info('Context compacted');
      compactConversation();
    }, 550);
  }, [isCompacting, compactConversation]);

  const handleReset = useCallback(() => {
    clearTimers();
    if (compactTimerRef.current !== null) {
      window.clearTimeout(compactTimerRef.current);
      compactTimerRef.current = null;
    }
    setIsCompacting(false);
    setIsResponding(false);
    setMessages(INITIAL_MESSAGES);
    setTodos([]);
    setMeshStatus('idle');
    setActivePrompt(undefined);
    setPendingApproval(null);
    clearConversation();
  }, [clearTimers, clearConversation]);

  const contextSegments: ContextSegment[] = [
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
    {
      key: 'plan',
      label: 'Agent plan',
      tokens: todos.reduce((sum, item) => sum + estimateTokens(`${item.title} ${item.detail ?? ''}`), 0),
    },
  ];

  return (
    <div className="flex h-full w-full gap-2 overflow-hidden bg-[hsl(var(--surface-0))] p-2 text-[hsl(var(--foreground))]">

      {/* Left Pane: Slim Agent Chat */}
      <section
        aria-label="Agent chat"
        className="relative flex w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-0))] shadow-[0_8px_28px_var(--overlay-black-55),0_2px_10px_var(--overlay-black-40)] md:w-[380px] lg:w-[440px] xl:w-[480px]"
      >
        <header className="relative z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-[hsl(var(--surface-1))] px-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--brand-yellow))]/15 text-[hsl(var(--brand-yellow))]">
              <StudioAgent className="h-3.5 w-3.5" />
            </div>
            <h2 className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[hsl(var(--foreground))]">
              Agent
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleReset}
              aria-label="Reset conversation"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-[hsl(var(--surface-2))] px-2.5 py-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>New</span>
            </button>
          </div>
        </header>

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

        {/* Scrollable Message List with beUI MessageScroller + compact auto-hide rail */}
        <MessageScroller
          navigation="rail"
          busy={isResponding}
          viewportClassName="px-3.5 py-3.5"
          contentClassName="flex w-full flex-col gap-3"
        >
          {todos.length > 0 && <TodoList items={todos} title="Agent Plan" defaultOpen={false} />}

          <MessageGroup spacing="default">
            {messages.map((msg) => (
              <ChatMessageRow key={msg.id} msg={msg} />
            ))}

            {messages.length === 1 && !isResponding && (
              <div className="flex flex-wrap gap-1.5 pl-8">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => handleSend(prompt)}
                    className="rounded-full border border-border bg-[hsl(var(--surface-1))] px-2.5 py-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))] transition-colors hover:border-[hsl(var(--primary))]/50 hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {pendingApproval && (
              <ToolApproval
                tool="formesh3d.workflow.run"
                title="Run 3D workflow pipeline?"
                description={pendingApproval.prompt}
                status={pendingApproval.status}
                parameters={[
                  { id: 'p-1', label: 'Target', value: 'mesh_synthesis -> output.glb' },
                  { id: 'p-2', label: 'Device', value: 'Scheduler managed' },
                ]}
                onApprove={() => {
                  const promptToRun = pendingApproval.prompt;
                  setPendingApproval({ prompt: promptToRun, status: 'approved' });
                  handleSend(promptToRun);
                }}
                onDeny={() => {
                  setPendingApproval((curr) => (curr ? { ...curr, status: 'denied' } : null));
                }}
              />
            )}

            {isResponding && (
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
                      {loadingMode === 'shimmer' ? (
                        <ThinkingShimmer className="text-xs">Thinking…</ThinkingShimmer>
                      ) : (
                        <AgentProgress label="Working" className="text-xs" />
                      )}
                    </MessageBubbleContent>
                  </MessageBubble>
                </MessageContent>
              </Message>
            )}
          </MessageGroup>
        </MessageScroller>

        {/* Composer with PromptInput, ThinkingToggle & compact ContextMeter */}
        <div className="shrink-0 border-t border-border bg-[hsl(var(--surface-1))] p-3">
          <PromptInput
            models={AGENT_MODELS}
            actions={AGENT_ACTIONS}
            commands={AGENT_COMMANDS}
            onAction={(action) => handleSend(`Use context: ${action}`)}
            onSubmit={handleSend}
            loading={isResponding}
            onStop={handleStop}
            minRows={1}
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
                  onChange={toggleThinking}
                  disabled={!isReady || isResponding}
                  size="sm"
                />
              </div>
            }
          />
        </div>
      </section>

      {/* Right Pane: Large 3D Mesh Output Stage */}
      <aside
        aria-label="Mesh output stage"
        className="hidden min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-1))] shadow-[0_8px_28px_var(--overlay-black-55),0_2px_10px_var(--overlay-black-40)] md:flex"
      >
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
          <span className="text-[13px] font-semibold tracking-[-0.01em] text-[hsl(var(--foreground))]">
            Mesh Output
          </span>
          <span className="rounded-md border border-border bg-[hsl(var(--surface-2))] px-1.5 py-0.5 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
            GLB
          </span>
        </header>

        <div className="relative flex min-h-0 flex-1 flex-col p-4">
          {meshStatus === 'complete' && (
            <div className="pointer-events-auto absolute top-6 right-6 z-20">
              <CameraTriad standalone />
            </div>
          )}

          <ImageGeneration
            fill
            status={meshStatus}
            prompt={activePrompt}
            resolution="GLB · MESH"
            size="fluid"
            onRetry={() => {
              if (activePrompt) handleSend(activePrompt);
            }}
          >
            <div className="flex flex-col items-center justify-center gap-2.5 p-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--brand-yellow))]">
                <Box className="h-6 w-6" />
              </div>
              <p className="text-sm font-semibold text-[hsl(var(--foreground))]">
                {meshStatus === 'complete' ? '3D Mesh Ready' : 'Mesh Output Stage'}
              </p>
              <p className="max-w-xs text-xs text-[hsl(var(--muted-foreground))]">
                {meshStatus === 'complete'
                  ? 'Generated GLB mesh output is ready in this stage.'
                  : 'Send a prompt to activate 3D mesh generation.'}
              </p>
            </div>
          </ImageGeneration>

          {meshStatus === 'complete' && (
            <div className="pointer-events-auto absolute bottom-6 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2">
              <DownloadButton
                onDownload={async (report) => {
                  report(0.35);
                  await new Promise((resolve) => setTimeout(resolve, 350));
                  report(0.75);
                  await new Promise((resolve) => setTimeout(resolve, 250));
                  report(1);
                  toast.success('Preparing GLB download…');
                }}
              />
              <DeleteButton
                onDelete={async () => {
                  await new Promise((resolve) => setTimeout(resolve, 400));
                  setMeshStatus('idle');
                  setActivePrompt(undefined);
                  toast.info('Mesh output cleared');
                }}
              />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
