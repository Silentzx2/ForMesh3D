'use client';

import React, { useRef, useState } from 'react';
import { ArrowLeft, RotateCcw, SlidersHorizontal, Sparkles, Upload, X } from 'lucide-react';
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
import { Slider } from '@/components/ui/slider';
import { StudioSelect } from '@/components/ui/studio-select';
import { ThinkingToggle } from '@/components/agents/thinking-toggle';
import type { AgentThinkingMode } from '@/types/api';

export const DEFAULT_AGENT_AVATAR = '/agent/avatar/hina-avatar.png';

export type AgentTone = 'chill' | 'concise' | 'technical';

export interface AgentPersonaSettings {
  name: string;
  avatarUrl: string | null;
  tone: AgentTone;
  customInstructions: string;
  temperature: number;
  maxTokens: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentPersonaSettings = {
  name: 'Hina',
  avatarUrl: null,
  tone: 'chill',
  customInstructions: '',
  temperature: 0.3,
  maxTokens: 4096,
};

const STORAGE_KEY = 'formesh3d-agent-settings';

const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
const ALLOWED_AVATAR_MIME_TYPES = new Set(['image/png', 'image/jpeg']);

export function loadAgentSettings(): AgentPersonaSettings {
  if (typeof window === 'undefined') return DEFAULT_AGENT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_AGENT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AgentPersonaSettings>;
    const validAvatar =
      typeof parsed.avatarUrl === 'string' &&
      (parsed.avatarUrl.startsWith('data:image/png;base64,') ||
        parsed.avatarUrl.startsWith('data:image/jpeg;base64,'))
        ? parsed.avatarUrl
        : null;
    return {
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 40) : 'Hina',
      avatarUrl: validAvatar,
      tone: parsed.tone === 'concise' || parsed.tone === 'technical' || parsed.tone === 'chill' ? parsed.tone : 'chill',
      customInstructions: typeof parsed.customInstructions === 'string' ? parsed.customInstructions.slice(0, 500) : '',
      temperature: typeof parsed.temperature === 'number' ? Math.min(1.5, Math.max(0, parsed.temperature)) : 0.3,
      maxTokens: typeof parsed.maxTokens === 'number' ? Math.min(8192, Math.max(2048, Math.round(parsed.maxTokens))) : 4096,
    };
  } catch {
    return DEFAULT_AGENT_SETTINGS;
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function saveAgentSettings(settings: AgentPersonaSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void fetch('/api/v1/agent/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }).catch(() => {});
  }, 250);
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
  thinkingMode: AgentThinkingMode;
  onThinkingChange: (mode: AgentThinkingMode) => void;
  thinkingDisabled?: boolean;
}

export function AgentSettingsPage({
  onClose,
  settings,
  onChange,
  thinkingMode,
  onThinkingChange,
  thinkingDisabled,
}: AgentSettingsPageProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [isDraggingAvatar, setIsDraggingAvatar] = useState(false);

  const update = (patch: Partial<AgentPersonaSettings>) => {
    const next = { ...settings, ...patch };
    onChange(next);
    saveAgentSettings(next);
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
        <div className="flex items-center justify-between border-b border-border pb-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              aria-label="Back to chat"
              className="grid h-8 w-8 place-items-center rounded-xl border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight text-[hsl(var(--foreground))]">
                <Sparkles className="h-4 w-4 text-[hsl(var(--brand-yellow))]" />
                Agent Settings
              </h2>
              <p className="text-xs text-[hsl(var(--muted-foreground))]">
                Customize {settings.name || 'Hina'}&apos;s avatar, persona, and internal generation parameters.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              onChange(DEFAULT_AGENT_SETTINGS);
              saveAgentSettings(DEFAULT_AGENT_SETTINGS);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset defaults
          </button>
        </div>

        <Tabs defaultValue="persona" className="w-full">
          <TabsList className="grid w-full max-w-sm grid-cols-2 border border-border bg-[hsl(var(--surface-2))] p-1">
            <TabsTrigger value="persona" className="text-xs data-[state=active]:bg-[hsl(var(--foreground))] data-[state=active]:text-[hsl(var(--background))]">Persona &amp; Avatar</TabsTrigger>
            <TabsTrigger value="internal" className="text-xs data-[state=active]:bg-[hsl(var(--foreground))] data-[state=active]:text-[hsl(var(--background))]">Model &amp; Internal</TabsTrigger>
          </TabsList>

          <TabsContent value="persona" className="mt-5 space-y-5">
            <div className="rounded-2xl border border-border bg-[hsl(var(--surface-2))] p-4">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-1))]">
                  <img
                    src={settings.avatarUrl || DEFAULT_AGENT_AVATAR}
                    alt={settings.name || 'Hina'}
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
                    {settings.avatarUrl ? (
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
                  value={settings.name}
                  maxLength={40}
                  onChange={(e) => update({ name: e.target.value })}
                  placeholder="Hina"
                  className="h-9 bg-[hsl(var(--surface-0))] text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Tone &amp; Style</Label>
                <StudioSelect
                  value={settings.tone}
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
                value={settings.customInstructions}
                maxLength={500}
                rows={4}
                onChange={(e) => update({ customInstructions: e.target.value })}
                placeholder="e.g., Reply in Hinglish, keep answers short, prefer Unreal Engine 5 export defaults..."
                className="resize-none bg-[hsl(var(--surface-0))] text-xs"
              />
              <p className="text-right text-[10px] text-[hsl(var(--muted-foreground))]">
                {settings.customInstructions.length}/500
              </p>
            </div>
          </TabsContent>

          <TabsContent value="internal" className="mt-5 space-y-5">
            <div className="flex items-center justify-between rounded-2xl border border-border bg-[hsl(var(--surface-2))] px-4 py-3">
              <div>
                <p className="text-xs font-medium">Thinking Mode</p>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  Controls llama.cpp reasoning output
                </p>
              </div>
              <ThinkingToggle
                mode={thinkingMode}
                onChange={onThinkingChange}
                disabled={thinkingDisabled}
                size="sm"
              />
            </div>

            <div className="space-y-4 rounded-2xl border border-border bg-[hsl(var(--surface-2))] p-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <Label className="flex items-center gap-1.5 text-xs">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />
                    Temperature
                  </Label>
                  <span className="font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                    {settings.temperature.toFixed(2)}
                  </span>
                </div>
                <Slider
                  value={[settings.temperature]}
                  min={0}
                  max={1.5}
                  step={0.05}
                  onValueChange={([val]) => update({ temperature: val })}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <Label className="text-xs">Max Response Tokens</Label>
                  <span className="font-mono text-[11px] text-[hsl(var(--muted-foreground))]">
                    {settings.maxTokens}
                  </span>
                </div>
                <Slider
                  value={[settings.maxTokens]}
                  min={2048}
                  max={8192}
                  step={256}
                  onValueChange={([val]) => update({ maxTokens: val })}
                />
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
  thinkingMode: AgentThinkingMode;
  onThinkingChange: (mode: AgentThinkingMode) => void;
  thinkingDisabled?: boolean;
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
