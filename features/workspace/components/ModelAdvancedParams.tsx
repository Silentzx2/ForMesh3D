'use client';

import React from 'react';
import type { ModelRuntimeDetails } from '@/types/api';

export interface ModelAdvancedParamsProps {
  modelDetails?: ModelRuntimeDetails;
  values: Record<string, unknown>;
  onChange: (key: string, value: string | number | boolean) => void;
}

const SKIP_KEYS = new Set([
  'seed', 'texture_resolution', 'textureResolution', 'target_polycount',
  'poly_type', 'remesh_option', 'dense_sampler_params',
  'sparse_512_sampler_params', 'sparse_1024_sampler_params',
  'resolution_768_sampler_params',
]);

function friendlyLabel(key: string): string {
  return key.replace(/^enable_|^use_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export type ParamKind =
  | { kind: 'pills'; options: (string | number)[] }
  | { kind: 'toggle' }
  | { kind: 'slider'; min: number; max: number; step: number }
  | { kind: 'select'; options: string[] }
  | { kind: 'number' }
  | { kind: 'text' };

export function resolveKind(key: string, value: unknown, caps: Record<string, any>): ParamKind | null {
  if (typeof value === 'boolean') return { kind: 'toggle' };
  if (Array.isArray(value) || (typeof value === 'object' && value !== null)) return null;

  // Resolution families: key<_resolution> pairs with a *_resolutions capability.
  if (key.endsWith('_resolution')) {
    const stem = key.replace(/_resolution$/, '');
    const cap = caps[`${stem}_resolutions`] ?? caps[`supported_${stem}_resolutions`] ?? caps.supported_geometry_resolutions;
    if (Array.isArray(cap)) return { kind: 'pills', options: cap as (string | number)[] };
  }

  const rangeKey = key === 'num_inference_steps' ? 'inference_steps'
    : key === 'guidance_scale' ? 'guidance_scale' : null;
  const range = rangeKey ? caps[rangeKey] : null;
  if (range && typeof range === 'object' && typeof range.min === 'number' && typeof range.max === 'number') {
    return { kind: 'slider', min: range.min, max: range.max, step: Number(range.step) || 1 };
  }

  if (key === 'method' || key === 'output_format' || key === 'checkpoint' || key === 'pipeline_type') {
    const capOptions = caps[`supported_${key === 'method' ? 'methods' : `${key}s`}`];
    if (Array.isArray(capOptions) && capOptions.length > 0) {
      return { kind: 'select', options: capOptions.map(String) };
    }
    return typeof value === 'string' ? { kind: 'text' } : { kind: 'number' };
  }

  if (key.includes('steps') || key.startsWith('num_') || key.startsWith('chunk_') || key.endsWith('_threshold')) {
    return { kind: 'number' };
  }
  if (typeof value === 'number') return { kind: 'number' };
  if (typeof value === 'string') return { kind: 'text' };
  return null;
}

export function lowestValue(key: string, defaultValue: unknown, caps: Record<string, any>): unknown {
  const kind = resolveKind(key, defaultValue, caps);
  if (!kind) return defaultValue;
  if (kind.kind === 'pills') return kind.options[0];
  if (kind.kind === 'slider') return kind.min;
  if (kind.kind === 'toggle') return false;
  if (kind.kind === 'select' && kind.options.length > 0) return kind.options[0];
  return defaultValue;
}

export function buildLowDefaults(modelDetails?: ModelRuntimeDetails): Record<string, string | number | boolean> {
  const defaults = (modelDetails?.default_parameters ?? {}) as Record<string, unknown>;
  const caps = (modelDetails?.capabilities ?? {}) as Record<string, any>;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (SKIP_KEYS.has(key) || value === null || typeof value === 'object') continue;
    const low = lowestValue(key, value, caps);
    if (typeof low === 'string' || typeof low === 'number' || typeof low === 'boolean') out[key] = low;
  }
  return out;
}

export const ModelAdvancedParams: React.FC<ModelAdvancedParamsProps> = ({ modelDetails, values, onChange }) => {
  const defaults = (modelDetails?.default_parameters ?? {}) as Record<string, unknown>;
  const caps = (modelDetails?.capabilities ?? {}) as Record<string, any>;
  const entries = Object.entries(defaults).filter(
    ([key, value]) => !SKIP_KEYS.has(key) && value !== null && typeof value !== 'object',
  );
  // Warning is derived from values, not clicks — survives refresh/external updates.
  const highSettingKeys = entries.filter(([key, defaultValue]) => {
    const low = lowestValue(key, defaultValue, caps);
    const current = values[key] ?? defaultValue;
    if (typeof low === 'number' && typeof current === 'number') return current > low;
    if (typeof low === 'boolean') return current === true && low === false;
    if (typeof low === 'string' || typeof low === 'number') return current !== low;
    return false;
  }).map(([key]) => key);
  if (entries.length === 0) return null;

  return (
    <div className="space-y-2.5">
      <p className="text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
        {modelDetails?.name || 'Model'} parameters
      </p>
      {entries.map(([key, defaultValue]) => {
        const current = values[key] ?? defaultValue;
        const kind = resolveKind(key, current, caps);
        if (!kind) return null;
        const label = friendlyLabel(key);

        if (kind.kind === 'toggle') {
          return (
            <label key={key} className="flex items-center justify-between gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer">
              <span>{label}</span>
              <input
                type="checkbox"
                role="switch"
                aria-checked={Boolean(current)}
                checked={Boolean(current)}
                onChange={(e) => onChange(key, e.target.checked)}
                className="w-4 h-4 accent-[hsl(var(--primary))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
              />
            </label>
          );
        }

        if (kind.kind === 'pills') {
          return (
            <div key={key} className="space-y-1">
              <span id={`param-label-${key}`} className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <div role="group" aria-labelledby={`param-label-${key}`} className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))]">
                {Array.from(new Set(kind.options)).map((opt) => (
                  <button
                    key={String(opt)}
                    type="button"
                    aria-pressed={current === opt}
                    onClick={() => onChange(key, opt as string | number)}
                    className={`h-6.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] ${
                      current === opt
                        ? 'bg-primary text-primary-foreground'
                        : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))]'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>
          );
        }

        if (kind.kind === 'slider') {
          return (
            <label key={key} className="block space-y-1">
              <span className="flex items-center justify-between text-[11px] text-[hsl(var(--foreground))] font-medium">
                <span>{label}</span>
                <span className="font-mono tabular-nums text-[hsl(var(--muted-foreground))]">{String(current)}</span>
              </span>
              <input
                type="range"
                min={kind.min}
                max={kind.max}
                step={kind.step}
                value={Number(current)}
                aria-valuetext={String(current)}
                onChange={(e) => onChange(key, Number(e.target.value))}
                className="w-full h-6 accent-[hsl(var(--primary))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
              />
            </label>
          );
        }

        if (kind.kind === 'select' && kind.options.length > 0) {
          return (
            <label key={key} className="block space-y-1">
              <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <select
                value={String(current)}
                onChange={(e) => onChange(key, e.target.value)}
                className="w-full h-7 rounded-lg px-2 text-xs bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
              >
                {kind.options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
              </select>
            </label>
          );
        }

        if (kind.kind === 'text') {
          return (
            <label key={key} className="block space-y-1">
              <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <input
                type="text"
                value={String(current)}
                onChange={(e) => onChange(key, e.target.value)}
                className="w-full h-7 rounded-lg px-2 text-xs font-mono bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
              />
            </label>
          );
        }

        return (
          <label key={key} className="block space-y-1">
            <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
            <input
              type="number"
              value={Number(current)}
              step={Number.isInteger(defaultValue) ? 1 : 'any'}
              min={typeof lowestValue(key, defaultValue, caps) === 'number' ? Math.max(0, Number(lowestValue(key, defaultValue, caps))) : undefined}
              onChange={(e) => { if (e.target.value !== '') onChange(key, Number(e.target.value)); }}
              className="w-full h-7 rounded-lg px-2 text-xs font-mono bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]"
            />
          </label>
        );
      })}
      <p aria-live="polite" role="status" className={highSettingKeys.length > 0
        ? 'text-[11px] leading-snug rounded-lg px-2 py-1.5 border border-[hsl(var(--destructive))]/50 bg-[hsl(var(--destructive))]/15 text-[hsl(var(--foreground))]'
        : 'sr-only'}>
        {highSettingKeys.length > 0
          ? 'Higher settings can use more VRAM and may run out of memory on smaller GPUs.'
          : ''}
      </p>
    </div>
  );
};
