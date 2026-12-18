'use client';

import React, { useRef, useState } from 'react';
import { RotateCcw, SlidersHorizontal, Sparkles, Upload, X } from 'lucide-react';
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
  temperature: 0.7,
  maxTokens: 512,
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
      temperature: typeof parsed.temperature === 'number' ? Math.min(1.5, Math.max(0, parsed.temperature)) : 0.7,
      maxTokens: typeof parsed.maxTokens === 'number' ? Math.min(2048, Math.max(128, Math.round(parsed.maxTokens))) : 512,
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
  settings,
  onChange,
  thinkingMode,
  onThinkingChange,
  thinkingDisabled,
}: AgentSettingsModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);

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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md border-border bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="h-4 w-4 text-[hsl(var(--brand-yellow))]" />
            Agent Settings
          </DialogTitle>
          <DialogDescription className="text-xs text-[hsl(var(--muted-foreground))]">
            Customize {settings.name}&apos;s persona, avatar, and internal generation parameters.
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="persona" className="mt-1">
          <TabsList className="grid w-full grid-cols-2 bg-[hsl(var(--surface-0))]">
            <TabsTrigger value="persona" className="text-xs">Persona &amp; Avatar</TabsTrigger>
            <TabsTrigger value="internal" className="text-xs">Model &amp; Internal</TabsTrigger>
          </TabsList>

          <TabsContent value="persona" className="mt-4 space-y-4">
            <div className="flex items-center gap-4">
              <div className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-border bg-[hsl(var(--surface-2))]">
                <img
                  src={settings.avatarUrl || DEFAULT_AGENT_AVATAR}
                  alt={settings.name}
                  className="h-full w-full object-cover"
                />
              </div>
              <div className="flex flex-1 flex-col gap-1.5">
                <div className="flex items-center gap-2">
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
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-[hsl(var(--surface-2))] px-3 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--surface-3))] cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5 text-[hsl(var(--brand-yellow))]" />
                    Upload avatar
                  </button>
                  {settings.avatarUrl ? (
                    <button
                      type="button"
                      onClick={() => update({ avatarUrl: null })}
                      aria-label="Remove avatar"
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-xs text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))] cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                      Reset
                    </button>
                  ) : null}
                </div>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                  PNG or JPG up to 5 MB (resized locally to 96×96).
                </p>
                {avatarError ? <p className="text-[11px] text-[hsl(var(--destructive))]">{avatarError}</p> : null}
              </div>
            </div>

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

            <div className="space-y-1.5">
              <Label htmlFor="agent-instructions" className="text-xs">
                Custom Instructions <span className="text-[hsl(var(--muted-foreground))]">(optional)</span>
              </Label>
              <Textarea
                id="agent-instructions"
                value={settings.customInstructions}
                maxLength={500}
                rows={3}
                onChange={(e) => update({ customInstructions: e.target.value })}
                placeholder="e.g., Reply in Hinglish, keep answers short, prefer Unreal Engine 5 export defaults..."
                className="resize-none bg-[hsl(var(--surface-0))] text-xs"
              />
            </div>
          </TabsContent>

          <TabsContent value="internal" className="mt-4 space-y-4">
            <div className="flex items-center justify-between rounded-xl border border-border bg-[hsl(var(--surface-0))] px-3 py-2.5">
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
                min={128}
                max={2048}
                step={64}
                onValueChange={([val]) => update({ maxTokens: val })}
              />
            </div>

            <div className="flex justify-end pt-1">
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
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
