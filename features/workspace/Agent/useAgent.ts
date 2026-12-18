"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { getApiClient } from '@/services/apiClient';
import type {
  AgentChatRequest,
  AgentChatResponse,
  AgentToolCall,
  AgentHealthResponse,
  AgentThinkingMode,
  AgentThinkingToggleResponse,
} from '@/types/api';

interface AgentState {
  messages: AgentMessage[];
  isResponding: boolean;
  error: string | null;
  health: AgentHealthResponse | null;
  thinkingMode: AgentThinkingMode;
}

interface AgentMessage {
  id: string;
  from: 'user' | 'assistant';
  text: string;
  timestamp: string;
  toolCalls?: AgentToolCall[];
  duration?: number;
}

interface UseAgentOptions {
  workspaceId?: string;
  conversationId?: string;
  autoConnect?: boolean;
}

export function useAgent(options: UseAgentOptions = {}) {
  const { workspaceId, conversationId, autoConnect = true } = options;

  const [state, setState] = useState<AgentState>({
    messages: [],
    isResponding: false,
    error: null,
    health: null,
    thinkingMode: 'off',
  });

  const apiClient = getApiClient();
  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  // Cleanup on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  // Check agent health on mount and periodically
  useEffect(() => {
    if (!autoConnect) return;

    const checkHealth = async () => {
      try {
        const health = await apiClient.getAgentHealth();
        if (isMountedRef.current) {
          setState((prev) => ({ ...prev, health }));
        }
      } catch (err) {
        if (isMountedRef.current) {
          setState((prev) => ({ ...prev, error: 'Failed to connect to agent: ' + String(err) }));
        }
      }
    };

    checkHealth();
    const interval = setInterval(checkHealth, 30000); // Check every 30s
    return () => clearInterval(interval);
  }, [autoConnect, apiClient]);

  // Toggle thinking mode
  const toggleThinking = useCallback(async (mode: AgentThinkingMode) => {
    try {
      const response = await apiClient.toggleAgentThinking({ thinking: mode });
      if (isMountedRef.current) {
        setState((prev) => ({ ...prev, thinkingMode: response.thinking }));
      }
      return response;
    } catch (err) {
      if (isMountedRef.current) {
        setState((prev) => ({ ...prev, error: 'Failed to toggle thinking: ' + String(err) }));
      }
      throw err;
    }
  }, [apiClient]);

  // Send message to agent
  const sendMessage = useCallback(async (message: string, context?: { activeAssetId?: string; activeTool?: string }) => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = new AbortController();

    const userMessage: AgentMessage = {
      id: `user-${Date.now()}`,
      from: 'user',
      text: message,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setState((prev) => ({
      ...prev,
      messages: [...prev.messages, userMessage],
      isResponding: true,
      error: null,
    }));

    try {
      const request: AgentChatRequest = {
        message,
        conversation_id: conversationId,
        workspace_id: workspaceId,
        context: context ? {
          active_asset_id: context.activeAssetId,
          active_tool: context.activeTool,
        } : undefined,
      };

      const response = await apiClient.agentChat(request, {
        signal: abortControllerRef.current.signal,
      });

      if (!isMountedRef.current) return;

      const assistantMessage: AgentMessage = {
        id: `assistant-${Date.now()}`,
        from: 'assistant',
        text: response.message,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        toolCalls: response.tool_calls,
      };

      setState((prev) => ({
        ...prev,
        messages: [...prev.messages, assistantMessage],
        isResponding: false,
      }));

      return response;
    } catch (err) {
      if (!isMountedRef.current) return;

      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && (err.name === 'CanceledError' || err.name === 'AbortError'))
      ) {
        return;
      }

      const errorMessage = String(err);
      setState((prev) => ({
        ...prev,
        isResponding: false,
        error: errorMessage,
        messages: [
          ...prev.messages,
          {
            id: `assistant-${Date.now()}`,
            from: 'assistant',
            text: `Error: ${errorMessage}`,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ],
      }));
    }
  }, [apiClient, conversationId, workspaceId]);

  // Stop generation
  const stopGeneration = useCallback(() => {
    abortControllerRef.current?.abort();
    setState((prev) => ({ ...prev, isResponding: false }));
  }, []);

  // Clear conversation
  const clearConversation = useCallback(() => {
    abortControllerRef.current?.abort();
    setState((prev) => ({
      ...prev,
      messages: [],
      isResponding: false,
      error: null,
    }));
  }, []);

  // Compact conversation
  const compactConversation = useCallback(async () => {
    try {
      await apiClient.compactAgentConversation(conversationId || '');
      if (isMountedRef.current) {
        setState((prev) => ({
          ...prev,
          messages: prev.messages.slice(-2),
        }));
      }
    } catch (err) {
      if (isMountedRef.current) {
        setState((prev) => ({ ...prev, error: 'Failed to compact: ' + String(err) }));
      }
    }
  }, [apiClient, conversationId]);

  // Delete conversation
  const deleteConversation = useCallback(async () => {
    try {
      await apiClient.deleteAgentConversation(conversationId || '');
      if (isMountedRef.current) {
        setState((prev) => ({
          ...prev,
          messages: [],
          isResponding: false,
        }));
      }
    } catch (err) {
      if (isMountedRef.current) {
        setState((prev) => ({ ...prev, error: 'Failed to delete: ' + String(err) }));
      }
    }
  }, [apiClient, conversationId]);

  return {
    // State
    messages: state.messages,
    isResponding: state.isResponding,
    error: state.error,
    health: state.health,
    thinkingMode: state.thinkingMode,
    isReady: state.health?.status === 'ready',
    isUnconfigured: state.health?.status === 'unloaded' && !state.error,

    // Actions
    sendMessage,
    stopGeneration,
    clearConversation,
    compactConversation,
    deleteConversation,
    toggleThinking,
    checkHealth: async () => {
      try {
        const health = await apiClient.getAgentHealth();
        if (isMountedRef.current) {
          setState((prev) => ({ ...prev, health }));
        }
      } catch (err) {
        if (isMountedRef.current) {
          setState((prev) => ({ ...prev, error: 'Failed to connect: ' + String(err) }));
        }
      }
    },
  };
}