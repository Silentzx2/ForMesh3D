"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { getApiClient } from '@/services/apiClient';
import type {
  AgentChatRequest,
  AgentChatResponse,
  AgentHealthResponse,
  AgentToolCall,
} from '@/types/api';

export type AgentToolEvent =
  | { type: 'tool_call'; id: string; tool: string; arguments: Record<string, unknown>; status: 'pending' }
  | {
      type: 'tool_result';
      id: string;
      tool: string;
      status: 'completed' | 'failed' | 'cancelled';
      operation_id?: string;
      job_id?: string;
      workspace_id?: string;
      asset_id?: string;
      route_path?: string;
      thumbnail_url?: string;
      result_summary?: string;
      error?: string;
      plan_steps?: Array<{ id: string; title: string; status: string; detail?: string }>;
      workflow_id?: string;
      run_id?: string;
      workflow_definition?: Record<string, unknown>;
      workflow_run?: Record<string, unknown>;
    }
  | {
      type: 'approval_required';
      id: string;
      approval_id: string;
      conversation_id: string;
      workspace_id?: string;
      tool: string;
      arguments: Record<string, unknown>;
      expires_at: string;
    }
  | { type: 'activity'; id: string; label: string }
  | { type: 'agent_activity'; agent_id: string; agent_name: string; status: 'running' | 'completed' | 'failed' | 'cancelled'; task?: string; tool?: string };

export interface AgentStreamContext {
  conversationId?: string;
  requestId?: string;
  workspaceId?: string;
  activeAssetId?: string;
  activeTool?: string;
  activeImageFileId?: string;
  activeImageName?: string;
  resend?: boolean;
  agentName?: string;
  agentTone?: 'chill' | 'concise' | 'technical';
  customInstructions?: string;
  reasoningEffort?: string;
}

interface AgentState {
  isResponding: boolean;
  isDisabled: boolean;
  error: string | null;
  health: AgentHealthResponse | null;
  conversationId: string | undefined;
}

interface UseAgentOptions {
  workspaceId?: string;
  conversationId?: string;
  autoConnect?: boolean;
}

function isCanceledError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && (err.name === 'CanceledError' || err.name === 'AbortError')) return true;
  return false;
}

/** Agent turn mutex - proper async lock instead of boolean flag */
class AgentTurnLock {
  private lock: Promise<void> | null = null;
  private resolve: (() => void) | null = null;
  private isLocked = false;

  tryAcquire(): (() => void) | null {
    if (this.isLocked) return null;
    this.isLocked = true;
    this.lock = new Promise<void>((resolve) => { this.resolve = resolve; });
    return () => this.release();
  }

  async acquire(): Promise<() => void> {
    if (this.isLocked && this.lock) {
      await this.lock;
    }
    return this.tryAcquire()!;
  }

  private release(): void {
    this.isLocked = false;
    if (this.resolve) {
      this.resolve();
      this.resolve = null;
      this.lock = null;
    }
  }

  get locked(): boolean {
    return this.isLocked;
  }
}

const agentTurnLock = new AgentTurnLock();

function getHttpStatus(err: unknown): number | undefined {
  return typeof err === 'object' && err !== null && 'status' in err
    ? (err as { status?: number }).status
    : undefined;
}

export function useAgent(options: UseAgentOptions = {}) {
  const { workspaceId, conversationId: initialConversationId, autoConnect = true } = options;

  const [state, setState] = useState<AgentState>({
    isResponding: false,
    isDisabled: false,
    error: null,
    health: null,
    conversationId: initialConversationId,
  });

  const apiClient = getApiClient();
  const abortControllerRef = useRef<AbortController | null>(null);
  const conversationIdRef = useRef<string | undefined>(initialConversationId);
  const isMountedRef = useRef(true);
  const healthRequestSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const checkHealth = useCallback(async () => {
    const seq = ++healthRequestSeqRef.current;
    try {
      const health = await apiClient.getAgentHealth();
      if (isMountedRef.current && seq === healthRequestSeqRef.current) {
        const unconfigured = health.status === 'unconfigured';
        setState((prev) => ({
          ...prev,
          health,
          isDisabled: unconfigured,
          error: unconfigured ? 'Agent provider is not configured. Open Agent settings.' : null,
        }));
      }
    } catch (err) {
      if (!isMountedRef.current || seq !== healthRequestSeqRef.current) return;
      const status = getHttpStatus(err);
      const message = err instanceof Error ? err.message : String(err);
      setState((prev) => ({
        ...prev,
        isDisabled: status === 503,
        error: message,
      }));
    }
  }, [apiClient]);

  useEffect(() => {
    if (!autoConnect) return;
    void checkHealth();
  }, [autoConnect, checkHealth]);

  const sendMessageStream = useCallback(async (
    message: string,
    context: AgentStreamContext | undefined,
    onDelta: (delta: string) => void,
    onThinking?: (delta: string) => void,
    onToolEvent?: (event: AgentToolEvent) => void,
    onStarted?: () => void,
  ): Promise<{ response: AgentChatResponse & { thinking?: string }; duration: number } | undefined> => {
    // Try to acquire turn lock - fail fast if another turn is in progress
    const releaseLock = agentTurnLock.tryAcquire();
    if (!releaseLock) {
      // Another turn is already in progress
      return undefined;
    }
    onStarted?.();
    abortControllerRef.current?.abort();
    abortControllerRef.current = new AbortController();

    const startedAt = Date.now();
    setState((prev) => ({ ...prev, isResponding: true, error: null }));

    try {
      const request: AgentChatRequest = {
        message,
        conversation_id: context?.conversationId ?? conversationIdRef.current,
        request_id: context?.requestId,
        workspace_id: context?.workspaceId || workspaceId,
        resend: context?.resend || undefined,
        context: context && (
          context.activeAssetId ||
          context.activeTool ||
          context.activeImageFileId ||
          context.agentName ||
          context.agentTone ||
          context.customInstructions ||
          context.reasoningEffort !== undefined
        )
          ? {
              workspace_id: context.workspaceId,
              active_asset_id: context.activeAssetId,
              active_image_file_id: context.activeImageFileId,
              active_image_name: context.activeImageName,
              active_tool: context.activeTool,
              agent_name: context.agentName,
              agent_tone: context.agentTone,
              custom_instructions: context.customInstructions || undefined,
              reasoning_effort: context.reasoningEffort,
            }
          : undefined,
      };

      const resp = await fetch('/api/v1/agent/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: abortControllerRef.current.signal,
      });

      if (!resp.ok || !resp.body) {
        const text = await resp.text().catch(() => '');
        const err = new Error(text || `HTTP ${resp.status}`) as Error & { status?: number };
        err.status = resp.status;
        throw err;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalPayload: (AgentChatResponse & { thinking?: string }) | null = null;
      let accumulated = '';
      let accumulatedThinking = '';
      const streamedToolCalls: AgentToolCall[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === '[DONE]') continue;
          const evt = JSON.parse(jsonStr) as
            | { type: 'token'; delta: string }
            | { type: 'thinking'; delta: string }
            | { type: 'tool_call'; id: string; tool: string; arguments: Record<string, unknown>; status?: 'pending' }
            | {
                type: 'tool_result';
                id: string;
                tool: string;
                status: 'completed' | 'failed' | 'cancelled';
                operation_id?: string;
                job_id?: string;
                workspace_id?: string;
                asset_id?: string;
                route_path?: string;
                thumbnail_url?: string;
                result_summary?: string;
                error?: string;
                plan_steps?: Array<{ id: string; title: string; status: string; detail?: string }>;
                workflow_id?: string;
                run_id?: string;
                workflow_definition?: Record<string, unknown>;
                workflow_run?: Record<string, unknown>;
              }
            | {
                type: 'approval_required';
                id: string;
                approval_id: string;
                conversation_id: string;
                workspace_id?: string;
                tool: string;
                arguments: Record<string, unknown>;
                expires_at: string;
              }
            | { type: 'activity'; label: string }
            | { type: 'agent_activity'; agent_id: string; agent_name: string; status: 'running' | 'completed' | 'failed' | 'cancelled'; task?: string; tool?: string }
            | { type: 'done'; conversation_id: string; message: string; thinking?: string; state: 'completed' | 'tool_calling' | 'error'; tool_calls?: AgentChatResponse['tool_calls'] }
            | { type: 'error'; detail?: string };

          if (evt.type === 'activity' && evt.label) {
            onToolEvent?.({ type: 'activity', id: `activity-${Date.now()}`, label: evt.label });
          } else if (evt.type === 'agent_activity') {
            onToolEvent?.(evt);
          } else if (evt.type === 'thinking' && evt.delta) {
            accumulatedThinking += evt.delta;
            onThinking?.(evt.delta);
          } else if (evt.type === 'token' && evt.delta) {
            accumulated += evt.delta;
            onDelta(evt.delta);
          } else if (evt.type === 'tool_call') {
            streamedToolCalls.push({
              call_id: evt.id,
              tool: evt.tool,
              arguments: evt.arguments,
              status: 'pending',
            });
            onToolEvent?.({ type: 'tool_call', id: evt.id, tool: evt.tool, arguments: evt.arguments, status: 'pending' });
          } else if (evt.type === 'approval_required') {
            onToolEvent?.({
              type: 'approval_required',
              id: evt.id,
              approval_id: evt.approval_id,
              conversation_id: evt.conversation_id,
              workspace_id: evt.workspace_id,
              tool: evt.tool,
              arguments: evt.arguments,
              expires_at: evt.expires_at,
            });
          } else if (evt.type === 'tool_result') {
            const match = [...streamedToolCalls].reverse().find(
              (tc) => (tc.call_id ? tc.call_id === evt.id : tc.tool === evt.tool) && tc.status === 'pending',
            );
            if (match) {
              match.status = evt.status;
              match.operation_id = evt.operation_id;
              match.job_id = evt.job_id;
              match.workspace_id = evt.workspace_id;
              match.asset_id = evt.asset_id;
              match.route_path = evt.route_path;
              match.thumbnail_url = evt.thumbnail_url;
              match.result_summary = evt.result_summary;
              match.error = evt.error;
              match.plan_steps = evt.plan_steps;
              match.workflow_id = evt.workflow_id;
              match.run_id = evt.run_id;
              match.workflow_definition = evt.workflow_definition;
              match.workflow_run = evt.workflow_run;
            }
            onToolEvent?.({
              type: 'tool_result',
              id: evt.id,
              tool: evt.tool,
              status: evt.status,
              operation_id: evt.operation_id,
              job_id: evt.job_id,
              workspace_id: evt.workspace_id,
              asset_id: evt.asset_id,
              route_path: evt.route_path,
              thumbnail_url: evt.thumbnail_url,
              result_summary: evt.result_summary,
              error: evt.error,
              plan_steps: evt.plan_steps,
              workflow_id: evt.workflow_id,
              run_id: evt.run_id,
              workflow_definition: evt.workflow_definition,
              workflow_run: evt.workflow_run,
            });
          } else if (evt.type === 'error') {
            throw new Error(evt.detail || 'Streaming failed');
          } else if (evt.type === 'done') {
            finalPayload = {
              conversation_id: evt.conversation_id,
              message: evt.message || accumulated,
              thinking: evt.thinking || accumulatedThinking,
              state: evt.state || 'completed',
              tool_calls: evt.tool_calls && evt.tool_calls.length > 0 ? evt.tool_calls : streamedToolCalls,
            };
          }
        }
      }

      if (!isMountedRef.current) {
        releaseLock();
        return undefined;
      }
      if (!finalPayload) {
        throw new Error('Agent stream ended before the completion event was received.');
      }

      const response: AgentChatResponse & { thinking?: string } = finalPayload;

      if (response.conversation_id) {
        conversationIdRef.current = response.conversation_id;
      }
      const duration = Math.max(0.1, Number(((Date.now() - startedAt) / 1000).toFixed(1)));

      setState((prev) => ({
        ...prev,
        isResponding: false,
        isDisabled: false,
        conversationId: response.conversation_id || prev.conversationId,
      }));

      releaseLock();
      return { response, duration };
    } catch (err) {
      if (!isMountedRef.current) {
        releaseLock();
        return undefined;
      }

      if (isCanceledError(err)) {
        setState((prev) => ({ ...prev, isResponding: false }));
        releaseLock();
        return undefined;
      }

      const status = getHttpStatus(err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      setState((prev) => ({
        ...prev,
        isResponding: false,
        isDisabled: status === 503 ? true : prev.isDisabled,
        error: errorMessage,
      }));
      releaseLock();
      throw err;
    }
  }, [workspaceId]);

  const sendMessage = useCallback(async (
    message: string,
    context?: { activeAssetId?: string; activeTool?: string },
  ): Promise<{ response: AgentChatResponse; duration: number } | undefined> => {
    const releaseLock = agentTurnLock.tryAcquire();
    if (!releaseLock) {
      return undefined;
    }
    abortControllerRef.current?.abort();
    abortControllerRef.current = new AbortController();

    const startedAt = Date.now();
    setState((prev) => ({ ...prev, isResponding: true, error: null }));

    try {
      const request: AgentChatRequest = {
        message,
        conversation_id: conversationIdRef.current,
        workspace_id: workspaceId,
        context: context && (context.activeAssetId || context.activeTool)
          ? {
              active_asset_id: context.activeAssetId,
              active_tool: context.activeTool,
            }
          : undefined,
      };

      const response = await apiClient.agentChat(request, {
        signal: abortControllerRef.current.signal,
      });

      if (!isMountedRef.current) {
        releaseLock();
        return undefined;
      }

      conversationIdRef.current = response.conversation_id;
      const duration = Math.max(0.1, Number(((Date.now() - startedAt) / 1000).toFixed(1)));

      setState((prev) => ({
        ...prev,
        isResponding: false,
        isDisabled: false,
        conversationId: response.conversation_id,
      }));

      releaseLock();
      return { response, duration };
    } catch (err) {
      if (!isMountedRef.current) {
        releaseLock();
        return undefined;
      }

      if (isCanceledError(err)) {
        setState((prev) => ({ ...prev, isResponding: false }));
        releaseLock();
        return undefined;
      }

      const status = getHttpStatus(err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      setState((prev) => ({
        ...prev,
        isResponding: false,
        isDisabled: status === 503 ? true : prev.isDisabled,
        error: errorMessage,
      }));
      releaseLock();
      throw err;
    }
  }, [apiClient, workspaceId]);

  const stopGeneration = useCallback(() => {
    abortControllerRef.current?.abort();
    setState((prev) => ({ ...prev, isResponding: false }));
  }, []);

  const compactConversation = useCallback(async (targetConversationId?: string) => {
    const id = targetConversationId ?? conversationIdRef.current;
    if (!id) return null;
    try {
      return await apiClient.compactAgentConversation(id);
    } catch (err) {
      if (isMountedRef.current) {
        setState((prev) => ({ ...prev, error: err instanceof Error ? err.message : String(err) }));
      }
      return null;
    }
  }, [apiClient]);

  const setConversationId = useCallback((id?: string) => {
    conversationIdRef.current = id;
    setState((prev) => {
      if (prev.conversationId === id) return prev;
      return { ...prev, conversationId: id };
    });
  }, []);

  const clearConversation = useCallback(async (idToDelete?: string): Promise<boolean> => {
    const id = idToDelete ?? conversationIdRef.current;
    const deletingActive = !idToDelete || idToDelete === conversationIdRef.current;
    if (deletingActive) {
      abortControllerRef.current?.abort();
      conversationIdRef.current = undefined;
      setState((prev) => ({
        ...prev,
        isResponding: false,
        error: null,
        conversationId: undefined,
      }));
    }
    if (!id) return false;
    const result = await apiClient.deleteAgentConversation(id);
    return result.deleted;
  }, [apiClient]);

  return {
    isResponding: state.isResponding,
    isDisabled: state.isDisabled,
    error: state.error,
    health: state.health,
    conversationId: state.conversationId,
    isUnconfigured: state.isDisabled,
    sendMessage,
    sendMessageStream,
    stopGeneration,
    clearConversation,
    setConversationId,
    compactConversation,
    checkHealth,
  };
}
