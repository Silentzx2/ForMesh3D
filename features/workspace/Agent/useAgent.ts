"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { getApiClient } from '@/services/apiClient';
import type {
  AgentChatRequest,
  AgentChatResponse,
  AgentHealthResponse,
  AgentThinkingMode,
} from '@/types/api';

interface AgentState {
  isResponding: boolean;
  isDisabled: boolean;
  error: string | null;
  health: AgentHealthResponse | null;
  thinkingMode: AgentThinkingMode;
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
    thinkingMode: 'off',
    conversationId: initialConversationId,
  });

  const apiClient = getApiClient();
  const abortControllerRef = useRef<AbortController | null>(null);
  const conversationIdRef = useRef<string | undefined>(initialConversationId);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const checkHealth = useCallback(async () => {
    try {
      const [health, thinkingRes] = await Promise.all([
        apiClient.getAgentHealth(),
        apiClient.getAgentThinking().catch(() => null),
      ]);
      if (isMountedRef.current) {
        setState((prev) => ({
          ...prev,
          health,
          isDisabled: false,
          error: null,
          thinkingMode: thinkingRes?.thinking ?? prev.thinkingMode,
        }));
      }
    } catch (err) {
      if (!isMountedRef.current) return;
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
    const interval = setInterval(() => {
      void checkHealth();
    }, 30000);
    return () => clearInterval(interval);
  }, [autoConnect, checkHealth]);

  const toggleThinking = useCallback(async (mode: AgentThinkingMode) => {
    try {
      const response = await apiClient.toggleAgentThinking({ thinking: mode });
      if (isMountedRef.current) {
        setState((prev) => ({ ...prev, thinkingMode: response.thinking, error: null }));
      }
      return response;
    } catch (err) {
      if (isMountedRef.current) {
        const message = err instanceof Error ? err.message : String(err);
        setState((prev) => ({ ...prev, error: message }));
      }
      throw err;
    }
  }, [apiClient]);

  const sendMessageStream = useCallback(async (
    message: string,
    context: { activeAssetId?: string; activeTool?: string } | undefined,
    onDelta: (delta: string) => void,
    onThinking?: (delta: string) => void,
  ): Promise<{ response: AgentChatResponse & { thinking?: string }; duration: number } | undefined> => {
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
            | { type: 'done'; conversation_id: string; message: string; thinking?: string; state: 'completed' | 'tool_calling' | 'error'; tool_calls?: AgentChatResponse['tool_calls'] }
            | { type: 'error'; detail?: string };

          if (evt.type === 'thinking' && evt.delta) {
            accumulatedThinking += evt.delta;
            onThinking?.(evt.delta);
          } else if (evt.type === 'token' && evt.delta) {
            accumulated += evt.delta;
            onDelta(evt.delta);
          } else if (evt.type === 'error') {
            throw new Error(evt.detail || 'Streaming failed');
          } else if (evt.type === 'done') {
            finalPayload = {
              conversation_id: evt.conversation_id,
              message: evt.message || accumulated,
              thinking: evt.thinking || accumulatedThinking,
              state: evt.state || 'completed',
              tool_calls: evt.tool_calls || [],
            };
          }
        }
      }

      if (!isMountedRef.current) return undefined;

      const response: AgentChatResponse & { thinking?: string } = finalPayload ?? {
        conversation_id: conversationIdRef.current || '',
        message: accumulated,
        thinking: accumulatedThinking,
        state: 'completed',
        tool_calls: [],
      };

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

      return { response, duration };
    } catch (err) {
      if (!isMountedRef.current) return undefined;

      if (isCanceledError(err)) {
        setState((prev) => ({ ...prev, isResponding: false }));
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
      throw err;
    }
  }, [workspaceId]);

  const sendMessage = useCallback(async (
    message: string,
    context?: { activeAssetId?: string; activeTool?: string },
  ): Promise<{ response: AgentChatResponse; duration: number } | undefined> => {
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

      if (!isMountedRef.current) return undefined;

      conversationIdRef.current = response.conversation_id;
      const duration = Math.max(0.1, Number(((Date.now() - startedAt) / 1000).toFixed(1)));

      setState((prev) => ({
        ...prev,
        isResponding: false,
        isDisabled: false,
        conversationId: response.conversation_id,
      }));

      return { response, duration };
    } catch (err) {
      if (!isMountedRef.current) return undefined;

      if (isCanceledError(err)) {
        setState((prev) => ({ ...prev, isResponding: false }));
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
      throw err;
    }
  }, [apiClient, workspaceId]);

  const stopGeneration = useCallback(() => {
    abortControllerRef.current?.abort();
    setState((prev) => ({ ...prev, isResponding: false }));
  }, []);

  const compactConversation = useCallback(async () => {
    const id = conversationIdRef.current;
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
    abortControllerRef.current?.abort();
    conversationIdRef.current = id;
    setState((prev) => ({
      ...prev,
      isResponding: false,
      error: null,
      conversationId: id,
    }));
  }, []);

  const clearConversation = useCallback((idToDelete?: string) => {
    abortControllerRef.current?.abort();
    const id = idToDelete ?? conversationIdRef.current;
    if (!idToDelete || idToDelete === conversationIdRef.current) {
      conversationIdRef.current = undefined;
      setState((prev) => ({
        ...prev,
        isResponding: false,
        error: null,
        conversationId: undefined,
      }));
    }
    if (id) {
      void apiClient.deleteAgentConversation(id).catch(() => undefined);
    }
  }, [apiClient]);

  return {
    isResponding: state.isResponding,
    isDisabled: state.isDisabled,
    error: state.error,
    health: state.health,
    thinkingMode: state.thinkingMode,
    conversationId: state.conversationId,
    isUnconfigured: state.isDisabled,
    sendMessage,
    sendMessageStream,
    stopGeneration,
    clearConversation,
    setConversationId,
    compactConversation,
    toggleThinking,
    checkHealth,
  };
}
