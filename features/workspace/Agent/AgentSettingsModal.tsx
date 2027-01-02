'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Loader2, RefreshCw, RotateCcw, Sparkles, Upload, X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StudioSelect } from '@/components/ui/studio-select';
import { getApiClient } from '@/services/apiClient';
import type { AgentModelOptions, AgentModelSummary } from '@/types/api';

export const DEFAULT_AGENT_AVATAR = '/agent/avatar/hina-avatar.png';

export type AgentTone = 'chill' | 'concise' | 'technical';
export type AgentEffort = 'off' | 'auto' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | (string & {});

const EFFORT_TOKEN_RE = /^[a-z0-9_-]{1,24}$/;

export interface AgentPersonaSettings {
  name: string;
  avatarUrl: string | null;
  tone: AgentTone;
  customInstructions: string;
  reasoningEffort: AgentEffort;
  apiBaseUrl: string;
  apiModel: string;
  apiKeyConfigured?: boolean;
}

export const DEFAULT_AGENT_SETTINGS: AgentPersonaSettings = {
  name: 'Hina',
  avatarUrl: null,
  tone: 'chill',
  customInstructions: '',
  reasoningEffort: 'auto',
  apiBaseUrl: '',
  apiModel: '',
  apiKeyConfigured: false,
};

const STORAGE_KEY = 'formesh3d-agent-settings';

const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
const ALLOWED_AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg']);

export function normalizeAgentSettings(
  raw: Partial<AgentPersonaSettings> | null | undefined
): AgentPersonaSettings {
  const parsed = raw ?? {};
  const validAvatar =
    typeof parsed.avatarUrl === 'string' &&
    (parsed.avatarUrl.startsWith('data:image/png;base64,') ||
      parsed.avatarUrl.startsWith('data:image/jpeg;base64,'))
      ? parsed.avatarUrl
      : null;
  const rawEffort = typeof parsed.reasoningEffort === 'string' ? parsed.reasoningEffort.trim().toLowerCase() : '';
  return {
    name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 40) : 'Hina',
    avatarUrl: validAvatar,
    tone: parsed.tone === 'concise' || parsed.tone === 'technical' || parsed.tone === 'chill' ? parsed.tone : 'chill',
    customInstructions: typeof parsed.customInstructions === 'string' ? parsed.customInstructions.slice(0, 500) : '',
    reasoningEffort: EFFORT_TOKEN_RE.test(rawEffort) ? (rawEffort as AgentEffort) : 'auto',
    apiBaseUrl: typeof parsed.apiBaseUrl === 'string' ? parsed.apiBaseUrl.slice(0, 256) : '',
    apiModel: typeof parsed.apiModel === 'string' ? parsed.apiModel.slice(0, 120) : '',
    apiKeyConfigured: Boolean(parsed.apiKeyConfigured),
  };
}

export function loadAgentSettings(): AgentPersonaSettings {
  if (typeof window === 'undefined') return DEFAULT_AGENT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_AGENT_SETTINGS;
    return normalizeAgentSettings(JSON.parse(raw) as Partial<AgentPersonaSettings>);
  } catch {
    return DEFAULT_AGENT_SETTINGS;
  }
}

export interface SaveAgentSettingsOptions {
  apiKey?: string;
  clearApiKey?: boolean;
}

export async function saveAgentSettings(
  settings: AgentPersonaSettings,
  options?: SaveAgentSettingsOptions
): Promise<AgentPersonaSettings> {
  const { apiKeyConfigured: _omit, ...rest } = settings;
  const cleanApiKey = options?.apiKey?.trim();
  const payload = {
    ...rest,
    name: (rest.name ?? '').trim() || 'Hina',
    apiBaseUrl: (rest.apiBaseUrl ?? '').trim() || null,
    apiModel: (rest.apiModel ?? '').trim() || null,
    ...(cleanApiKey ? { apiKey: cleanApiKey } : {}),
    ...(options?.clearApiKey ? { clearApiKey: true } : {}),
  };
  const res = await fetch('/api/v1/agent/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `Failed to save settings (${res.status})`;
    try {
      const err = (await res.json()) as { detail?: string | Array<{ msg?: string }> };
      if (typeof err.detail === 'string') detail = err.detail;
      else if (Array.isArray(err.detail) && typeof err.detail[0]?.msg === 'string') detail = err.detail[0].msg;
    } catch {
      // Keep the status-based message when the body is not JSON
    }
    throw new Error(detail);
  }
  const saved = normalizeAgentSettings((await res.json()) as Partial<AgentPersonaSettings>);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Ignore storage quota errors
  }
  return saved;
}

async function resizeAvatarToDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image file'));
      el.src = objectUrl;
    });
    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    const scale = Math.max(size / img.width, size / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    ctx.drawImage(img, (size - drawW) / 2, (size - drawH) / 2, drawW, drawH);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface AgentSettingsPageProps {
  onClose: () => void;
  settings: AgentPersonaSettings;
  onChange: (next: AgentPersonaSettings) => void;
  modelOptions?: AgentModelOptions | null;
}

const EFFORT_LABELS: Record<string, string> = {
  off: 'Off (no thinking)',
  none: 'None',
  auto: 'Auto (model default)',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
};

export function formatEffortLabel(effort: string): string {
  const key = effort.trim().toLowerCase();
  if (EFFORT_LABELS[key]) return EFFORT_LABELS[key];
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ') || effort;
}

type ApiKeyDraftAction =
  | { mode: 'keep' }
  | { mode: 'replace'; value: string }
  | { mode: 'clear' };

type SettingsSaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved' }
  | { status: 'error'; error: string };

type ModelDiscoveryState = {
  key: string;
  status: 'loading' | 'ready';
  models: AgentModelSummary[];
  error: string | null;
};

export function AgentSettingsPage({
  onClose,
  settings,
  onChange,
  modelOptions,
}: AgentSettingsPageProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const modelsRequestSeqRef = useRef(0);
  const normalizedIncoming = normalizeAgentSettings(settings);
  const incomingJson = JSON.stringify(normalizedIncoming);
  const prevIncomingJsonRef = useRef(incomingJson);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [isDraggingAvatar, setIsDraggingAvatar] = useState(false);
  const [draft, setDraft] = useState<AgentPersonaSettings>(() => normalizedIncoming);
  const [apiKeyAction, setApiKeyAction] = useState<ApiKeyDraftAction>({ mode: 'keep' });
  const [discovery, setDiscovery] = useState<ModelDiscoveryState | null>(null);
  const [modelsRefreshTick, setModelsRefreshTick] = useState(0);
  const [saveState, setSaveState] = useState<SettingsSaveState>({ status: 'idle' });

  const trimmedApiKey = apiKeyAction.mode === 'replace' ? apiKeyAction.value.trim() : '';
  const clearApiKey = apiKeyAction.mode === 'clear';
  const apiKeyInput = apiKeyAction.mode === 'replace' ? apiKeyAction.value : '';
  const dirty =
    JSON.stringify(draft) !== incomingJson ||
    trimmedApiKey.length > 0 ||
    clearApiKey;

  useEffect(() => {
    if (prevIncomingJsonRef.current === incomingJson) return;
    prevIncomingJsonRef.current = incomingJson;
    if (!dirty || savingRef.current) {
      setDraft(normalizedIncoming);
    }
  }, [incomingJson, normalizedIncoming, dirty]);

  const trimmedBaseUrl = (draft.apiBaseUrl ?? '').trim();
  const savedBaseUrl = (settings.apiBaseUrl ?? '').trim();
  const endpointChanged = Boolean(savedBaseUrl) && trimmedBaseUrl.replace(/\/+$/, '') !== savedBaseUrl.replace(/\/+$/, '');
  const canDiscoverModels =
    trimmedBaseUrl.startsWith('https://') &&
    (trimmedApiKey.length > 0 || (Boolean(draft.apiKeyConfigured) && !clearApiKey && !endpointChanged));
  const discoveryKey = canDiscoverModels ? `${trimmedBaseUrl}|${trimmedApiKey}|${modelsRefreshTick}` : '';

  useEffect(() => {
    const reqSeq = ++modelsRequestSeqRef.current;
    if (!canDiscoverModels) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setDiscovery({ key: discoveryKey, status: 'loading', models: [], error: null });
      void getApiClient()
        .listAgentModels({
          apiBaseUrl: trimmedBaseUrl,
          apiKey: trimmedApiKey || undefined,
        })
        .then((res) => {
          if (cancelled || reqSeq !== modelsRequestSeqRef.current) return;
          setDiscovery({
            key: discoveryKey,
            status: 'ready',
            models: res.models ?? [],
            error: res.error ?? null,
          });
        })
        .catch(() => {
          if (cancelled || reqSeq !== modelsRequestSeqRef.current) return;
          setDiscovery({
            key: discoveryKey,
            status: 'ready',
            models: [],
            error: 'Could not load models from provider.',
          });
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canDiscoverModels, discoveryKey, trimmedBaseUrl, trimmedApiKey]);

  const effortOptions = modelOptions?.effortOptions ?? ['off', 'auto', 'low', 'medium', 'high'];
  const effortValue = effortOptions.includes(draft.reasoningEffort) ? draft.reasoningEffort : (effortOptions[0] ?? 'auto');
  const activeDiscovery = canDiscoverModels && discovery?.key === discoveryKey ? discovery : null;
  const availableModels = activeDiscovery?.models ?? [];
  const modelsLoading = canDiscoverModels && (!activeDiscovery || activeDiscovery.status === 'loading');
  const modelsError = activeDiscovery?.error ?? null;

  const update = (patch: Partial<AgentPersonaSettings>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setSaveState((prev) => (prev.status === 'idle' ? prev : { status: 'idle' }));
  };

  const handleSave = async () => {
    if (savingRef.current) return;
    const apiBaseUrl = (draft.apiBaseUrl ?? '').trim();
    if (apiBaseUrl && !apiBaseUrl.startsWith('https://')) {
      setSaveState({ status: 'error', error: 'Endpoint must start with https://' });
      return;
    }
    if (/[\r\n\0]/.test(trimmedApiKey)) {
      setSaveState({ status: 'error', error: 'API key cannot contain newlines or control characters.' });
      return;
    }
    savingRef.current = true;
    setSaveState({ status: 'saving' });
    try {
      const saved = await saveAgentSettings(draft, {
        apiKey: apiKeyAction.mode === 'replace' && trimmedApiKey ? trimmedApiKey : undefined,
        clearApiKey: apiKeyAction.mode === 'clear' ? true : undefined,
      });
      prevIncomingJsonRef.current = JSON.stringify(saved);
      onChange(saved);
      setDraft(saved);
      setApiKeyAction({ mode: 'keep' });
      setSaveState({ status: 'saved' });
    } catch (err) {
      setSaveState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Failed to save settings',
      });
    } finally {
      savingRef.current = false;
    }
  };

  const handleAvatarFile = async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const isAllowedType =
      ALLOWED_AVATAR_MIME_TYPES.has(file.type) || ext === 'png' || ext === 'jpg' || ext === 'jpeg';
    if (!isAllowedType) {
      setAvatarError('Only PNG or JPG images are allowed.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_AVATAR_FILE_BYTES) {
      setAvatarError('Image must be 5 MB or smaller.');
      return;
    }
    try {
      setAvatarError(null);
      const dataUrl = await resizeAvatarToDataUrl(file);
      update({ avatarUrl: dataUrl });
    } catch {
      setAvatarError('Could not read that image.');
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-y-auto bg-[hsl(var(--surface-0))] px-4 py-6 sm:px-8">
      <div className="mx-auto w-full max-w-2xl space-y-6 rounded-2xl border border-border bg-[hsl(var(--surface-1))] p-5 shadow-[0_8px_28px_rgba(0,0,0,0.45)] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="flex min-w-0 flex-1 basis-[220px] items-start gap-3">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back to chat"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-[hsl(var(--foreground))]">
                <Sparkles className="h-4 w-4 shrink-0 text-[hsl(var(--brand-yellow))]" />
                Agent Settings
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[hsl(var(--muted-foreground))]">
                Customize {draft.name || 'Hina'}&apos;s avatar, persona, and hosted model connection.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDraft({
                  ...DEFAULT_AGENT_SETTINGS,
                  apiKeyConfigured: settings.apiKeyConfigured,
                });
                setApiKeyAction({ mode: 'keep' });
                setAvatarError(null);
                setSaveState({ status: 'idle' });
              }}
              className="inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-border px-2.5 sm:px-3 text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" />
              Reset defaults
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saveState.status === 'saving' || !dirty}
              className="inline-flex h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-[hsl(var(--brand-yellow))] bg-[hsl(var(--brand-yellow))] px-3 text-xs font-semibold text-black transition-colors hover:bg-[hsl(var(--brand-yellow))]/90 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              {saveState.status === 'saving' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : saveState.status === 'saved' ? (
                <Check className="h-3.5 w-3.5" />
              ) : null}
              {saveState.status === 'saving' ? 'Saving…' : saveState.status === 'saved' ? 'Saved' : 'Save'}
            </button>
          </div>
        </div>
        {saveState.status === 'error' ? (
          <p className="text-xs text-[var(--status-danger)]">{saveState.error}</p>
        ) : dirty ? (
          <p className="text-xs text-[hsl(var(--muted-foreground))]">Unsaved changes</p>
        ) : null}

        <Tabs defaultValue="persona" className="w-full">
          <TabsList className="grid w-full grid-cols-2 border border-border bg-[hsl(var(--surface-2))] p-1">
            <TabsTrigger value="persona" className="text-xs data-[state=active]:bg-[hsl(var(--foreground))] data-[state=active]:text-[hsl(var(--background))]">Persona &amp; Avatar</TabsTrigger>
            <TabsTrigger value="internal" className="text-xs data-[state=active]:bg-[hsl(var(--foreground))] data-[state=active]:text-[hsl(var(--background))]">Model &amp; Internal</TabsTrigger>
          </TabsList>

          <TabsContent value="persona" className="mt-5 space-y-5">
            <div className="rounded-2xl border border-border bg-[hsl(var(--surface-2))] p-4">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-1))]">
                  <img
                    src={draft.avatarUrl || DEFAULT_AGENT_AVATAR}
                    alt={draft.name || 'Hina'}
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="flex-1 space-y-2">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label="Drop PNG or JPG avatar image or click to upload"
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!isDraggingAvatar) setIsDraggingAvatar(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setIsDraggingAvatar(false);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setIsDraggingAvatar(false);
                      const file = e.dataTransfer?.files?.[0];
                      if (file) void handleAvatarFile(file);
                    }}
                    className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-4 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer ${
                      isDraggingAvatar
                        ? 'border-[hsl(var(--brand-yellow))] bg-[hsl(var(--brand-yellow))]/10'
                        : 'border-border bg-[hsl(var(--surface-0))] hover:border-[hsl(var(--primary))]/60 hover:bg-[hsl(var(--surface-1))]'
                    }`}
                  >
                    <Upload className={`h-4 w-4 ${isDraggingAvatar ? 'text-[hsl(var(--brand-yellow))]' : 'text-[hsl(var(--muted-foreground))]'}`} />
                    <span className="text-xs font-medium text-[hsl(var(--foreground))]">
                      {isDraggingAvatar ? 'Drop image to set avatar' : 'Drag & drop avatar or click to upload'}
                    </span>
                    <span className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      PNG or JPG up to 5 MB (resized locally to 96×96)
                    </span>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".png,.jpg,.jpeg,image/png,image/jpeg"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void handleAvatarFile(file);
                    }}
                  />
                  <div className="flex items-center justify-between gap-2">
                    {avatarError ? (
                      <p className="text-[11px] text-[hsl(var(--destructive))]">{avatarError}</p>
                    ) : (
                      <span />
                    )}
                    {draft.avatarUrl ? (
                      <button
                        type="button"
                        onClick={() => update({ avatarUrl: null })}
                        aria-label="Reset avatar to default"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2.5 text-[11px] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                        Reset avatar
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="agent-name" className="text-xs">Agent Name</Label>
                <Input
                  id="agent-name"
                  value={draft.name}
                  maxLength={40}
                  onChange={(e) => update({ name: e.target.value })}
                  placeholder="Hina"
                  className="h-9 bg-[hsl(var(--surface-0))] text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Tone &amp; Style</Label>
                <StudioSelect
                  value={draft.tone}
                  onValueChange={(v) => update({ tone: v as AgentTone })}
                  ariaLabel="Tone and style"
                  triggerClassName="h-9 bg-[hsl(var(--surface-0))] text-xs"
                  options={[
                    { value: 'chill', label: 'Chill & Friendly (Default)' },
                    { value: 'concise', label: 'Concise & Direct' },
                    { value: 'technical', label: 'Technical & Precise' },
                  ]}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="agent-instructions" className="text-xs">
                Custom Instructions <span className="text-[hsl(var(--muted-foreground))]">(optional)</span>
              </Label>
              <Textarea
                id="agent-instructions"
                value={draft.customInstructions}
                maxLength={500}
                rows={4}
                onChange={(e) => update({ customInstructions: e.target.value })}
                placeholder="e.g., Reply in Hinglish, keep answers short, prefer Unreal Engine 5 export defaults..."
                className="resize-none bg-[hsl(var(--surface-0))] text-xs"
              />
              <p className="text-right text-[10px] text-[hsl(var(--muted-foreground))]">
                {draft.customInstructions.length}/500
              </p>
            </div>
          </TabsContent>

          <TabsContent value="internal" className="mt-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-[hsl(var(--surface-2))] px-4 py-3 sm:flex-nowrap">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium">Reasoning Effort</p>
                <p className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                  {modelOptions
                    ? `${modelOptions.modelId}${modelOptions.contextSize ? ` · ${modelOptions.contextSize.toLocaleString()} token context` : ''}${modelOptions.maxOutputTokens ? ` · ${modelOptions.maxOutputTokens.toLocaleString()} output tokens` : ''}`
                    : 'Model metadata loads from the hosted provider.'}
                </p>
              </div>
              <StudioSelect
                value={effortValue}
                onValueChange={(v) => update({ reasoningEffort: v as AgentEffort })}
                ariaLabel="Reasoning effort"
                disabled={effortOptions.length <= 1}
                triggerClassName="w-auto h-8 min-w-[130px] bg-[hsl(var(--surface-1))]"
                options={effortOptions.map((effort) => ({
                  value: effort,
                  label: formatEffortLabel(effort),
                }))}
              />
            </div>

            <div className="space-y-3 rounded-2xl border border-border bg-[hsl(var(--surface-2))] p-4">
              <div>
                <p className="text-xs font-medium text-[hsl(var(--foreground))]">Hosted OpenAI-compatible API</p>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Context window and output limits are resolved automatically from the provider&apos;s model metadata.
                </p>
              </div>
              <div className="space-y-3 border-t border-border pt-3">
                <div className="space-y-1.5">
                  <Label htmlFor="agent-api-base-url" className="text-xs">
                    HTTPS Endpoint URL
                  </Label>
                  <Input
                    id="agent-api-base-url"
                    value={draft.apiBaseUrl}
                    onChange={(e) => update({ apiBaseUrl: e.target.value })}
                    placeholder="https://provider.example/v1"
                    className="h-9 bg-[hsl(var(--surface-0))] text-xs font-mono"
                  />
                  {trimmedBaseUrl && !trimmedBaseUrl.startsWith('https://') ? (
                    <p className="text-[11px] text-[var(--status-danger)]">
                      Endpoint must start with https:// (private/local IPs blocked).
                    </p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="agent-api-model" className="text-xs">
                      Model
                    </Label>
                    {canDiscoverModels ? (
                      <button
                        type="button"
                        onClick={() => setModelsRefreshTick((n) => n + 1)}
                        disabled={modelsLoading}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`h-3 w-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                        {modelsLoading ? 'Loading models…' : 'Refresh models'}
                      </button>
                    ) : null}
                  </div>
                  {availableModels.length > 0 ? (
                    <StudioSelect
                      id="agent-api-model"
                      ariaLabel="Model"
                      value={draft.apiModel}
                      onValueChange={(value) => update({ apiModel: value })}
                      placeholder="Select a model"
                      triggerClassName="h-9 bg-[hsl(var(--surface-0))] text-xs font-mono"
                      options={[
                        ...(draft.apiModel && !availableModels.some((m) => m.id === draft.apiModel)
                          ? [{ value: draft.apiModel, label: draft.apiModel }]
                          : []),
                        ...availableModels.map((m) => ({
                          value: m.id,
                          label: m.label ?? m.id,
                          description: m.contextSize ? `${Math.round(m.contextSize / 1000)}k context` : undefined,
                        })),
                      ]}
                    />
                  ) : (
                    <Input
                      id="agent-api-model"
                      value={draft.apiModel}
                      onChange={(e) => update({ apiModel: e.target.value })}
                      placeholder={canDiscoverModels && modelsLoading ? 'Fetching models…' : 'model-id'}
                      className="h-9 bg-[hsl(var(--surface-0))] text-xs font-mono"
                    />
                  )}
                  {modelsError ? (
                    <p className="text-[11px] text-[var(--status-warning)]">{modelsError}</p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="agent-api-key" className="text-xs">
                      API Key
                    </Label>
                    {draft.apiKeyConfigured ? (
                      <button
                        type="button"
                        onClick={() => {
                          setApiKeyAction((prev) => (prev.mode === 'clear' ? { mode: 'keep' } : { mode: 'clear' }));
                          setSaveState((prev) => (prev.status === 'idle' ? prev : { status: 'idle' }));
                        }}
                        className="text-[11px] font-medium text-[hsl(var(--muted-foreground))] underline-offset-2 hover:text-[hsl(var(--foreground))] hover:underline cursor-pointer"
                      >
                        {clearApiKey ? 'Undo clear' : 'Clear saved key'}
                      </button>
                    ) : null}
                  </div>
                  <Input
                    id="agent-api-key"
                    name="apiKey"
                    type="password"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={apiKeyInput}
                    onChange={(e) => {
                      const nextValue = e.target.value;
                      setApiKeyAction(nextValue ? { mode: 'replace', value: nextValue } : { mode: 'keep' });
                      setSaveState((prev) => (prev.status === 'idle' ? prev : { status: 'idle' }));
                    }}
                    placeholder={
                      draft.apiKeyConfigured && !clearApiKey && !endpointChanged
                        ? 'Configured in .env (enter new key to replace)'
                        : 'sk-...'
                    }
                    aria-describedby="agent-api-key-help"
                    className="h-9 bg-[hsl(var(--surface-0))] text-xs font-mono"
                  />
                  <p id="agent-api-key-help" className="text-[11px] text-[hsl(var(--muted-foreground))]">
                    Saved directly to server .env (write-only; never unmasked or returned to the browser).
                  </p>
                </div>
                <div
                  role="status"
                  className={`rounded-xl border px-3 py-2 text-[11px] ${
                    (clearApiKey || endpointChanged) && !trimmedApiKey && draft.apiKeyConfigured
                      ? 'border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 text-[var(--status-warning)]'
                      : draft.apiKeyConfigured
                        ? 'border-[var(--status-success)]/40 bg-[var(--status-success)]/10 text-[var(--status-success)]'
                        : 'border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 text-[var(--status-warning)]'
                  }`}
                >
                  {endpointChanged && !trimmedApiKey && draft.apiKeyConfigured
                    ? 'Endpoint changed: enter a new API key or the saved key will be cleared on save.'
                    : clearApiKey && !trimmedApiKey
                      ? 'AGENT_API_KEY will be cleared from server .env when you save.'
                      : draft.apiKeyConfigured
                        ? 'AGENT_API_KEY detected in server .env.'
                        : 'Enter an API key above and save, or set AGENT_API_KEY in server .env.'}
                </div>
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

interface AgentSettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AgentPersonaSettings;
  onChange: (next: AgentPersonaSettings) => void;
  modelOptions?: AgentModelOptions | null;
}

export function AgentSettingsModal({
  open,
  onOpenChange,
  ...rest
}: AgentSettingsModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl border-border bg-[hsl(var(--surface-1))] p-0 text-[hsl(var(--foreground))]">
        <DialogHeader className="sr-only">
          <DialogTitle>Agent Settings</DialogTitle>
          <DialogDescription>Customize agent persona, avatar, and model settings.</DialogDescription>
        </DialogHeader>
        <AgentSettingsPage onClose={() => onOpenChange(false)} {...rest} />
      </DialogContent>
    </Dialog>
  );
}
