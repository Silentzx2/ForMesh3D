'use client';

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ModelRuntimeDetails } from '@/types/api';

export interface ModelAdvancedParamsProps {
  modelDetails?: ModelRuntimeDetails;
  values: Record<string, unknown>;
  onChange: (path: string, value: string | number | boolean) => void;
  skipKeys?: string[];
  useDefaultSkipKeys?: boolean;
}

const SKIP_KEYS = new Set([
  'seed', 'texture_resolution', 'textureResolution', 'target_polycount',
  'poly_type', 'remesh_option', 'resolution_768_sampler_params',
]);

const SKIP_WIDGETS = new Set(['skip']);
function friendlyLabel(part: string): string {
  return part.replace(/^enable_|^use_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export type ParamKind =
  | { kind: 'pills'; options: (string | number)[] }
  | { kind: 'toggle' }
  | { kind: 'slider'; min: number; max: number; step: number }
  | { kind: 'select'; options: string[] }
  | { kind: 'number'; min?: number }
  | { kind: 'text' };

export function resolveKind(key: string, value: unknown, caps: Record<string, any>): ParamKind | null {
  const leaf = key.split('.').pop() ?? key;
  const ui = (caps.parameter_ui ?? {})[key] ?? (caps.parameter_ui ?? {})[leaf];
  if (ui?.widget && SKIP_WIDGETS.has(ui.widget)) return null;

  if (ui?.widget === 'toggle') return { kind: 'toggle' };
  if (ui?.widget === 'pills' && Array.isArray(ui.options)) return { kind: 'pills', options: ui.options };
  if (ui?.widget === 'slider' && typeof ui.min === 'number' && typeof ui.max === 'number') {
    return { kind: 'slider', min: ui.min, max: ui.max, step: Number(ui.step) || 1 };
  }
  if (ui?.widget === 'select' && Array.isArray(ui.options)) return { kind: 'select', options: ui.options.map(String) };
  if (ui?.widget === 'text') return { kind: 'text' };
  if (ui?.widget === 'number') return { kind: 'number', min: typeof ui.min === 'number' ? ui.min : undefined };

  // Safe fallback from the value shape when no yaml metadata exists.
  if (typeof value === 'boolean') return { kind: 'toggle' };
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

export interface FlatParam { path: string; label: string; value: string | number | boolean }

export function flattenParams(
  defaults: Record<string, unknown>,
  extraSkipKeys?: string[],
  useDefaultSkipKeys = true,
): FlatParam[] {
  const out: FlatParam[] = [];
  const skip = useDefaultSkipKeys ? new Set(SKIP_KEYS) : new Set(['resolution_768_sampler_params']);
  if (extraSkipKeys) extraSkipKeys.forEach((k) => skip.add(k));
  for (const [key, value] of Object.entries(defaults)) {
    if (skip.has(key) || value === null || value === undefined) continue;
    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
        if (typeof childValue === 'string' || typeof childValue === 'number' || typeof childValue === 'boolean') {
          out.push({ path: `${key}.${childKey}`, label: `${friendlyLabel(key)} ${friendlyLabel(childKey)}`, value: childValue });
        }
      }
      continue;
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out.push({ path: key, label: friendlyLabel(key), value });
    }
  }
  return out;
}

export function getPathValue(values: Record<string, unknown>, path: string): unknown {
  const [head, child] = path.split('.');
  const value = values[head];
  if (child && typeof value === 'object' && value !== null) return (value as Record<string, unknown>)[child];
  return value;
}

export function setPathValue(values: Record<string, unknown>, path: string, value: string | number | boolean): Record<string, unknown> {
  const [head, child] = path.split('.');
  if (!child) return { ...values, [head]: value };
  const parent = (values[head] && typeof values[head] === 'object') ? values[head] as Record<string, unknown> : {};
  return { ...values, [head]: { ...parent, [child]: value } };
}

export function buildLowDefaults(modelDetails?: ModelRuntimeDetails): Record<string, unknown> {
  const defaults = (modelDetails?.default_parameters ?? {}) as Record<string, unknown>;
  const caps = (modelDetails?.capabilities ?? {}) as Record<string, any>;
  const out: Record<string, unknown> = {};
  for (const item of flattenParams(defaults)) out[item.path] = lowestValue(item.path, item.value, caps);
  return out;
}

export const ModelAdvancedParams: React.FC<ModelAdvancedParamsProps> = ({
  modelDetails,
  values,
  onChange,
  skipKeys,
  useDefaultSkipKeys = true,
}) => {
  const defaults = (modelDetails?.default_parameters ?? {}) as Record<string, unknown>;
  const caps = (modelDetails?.capabilities ?? {}) as Record<string, any>;
  const entries = useMemo(
    () => flattenParams(defaults, skipKeys, useDefaultSkipKeys),
    [defaults, skipKeys, useDefaultSkipKeys],
  );
  const highKeys = useMemo(
    () =>
      entries
        .filter(({ path, value }) => {
          const low = lowestValue(path, value, caps);
          const current = getPathValue(values, path) ?? value;
          if (typeof low === 'number' && typeof current === 'number') return current > low;
          if (typeof low === 'boolean') return current === true && low === false;
          return current !== low;
        })
        .map(({ path }) => path),
    [entries, values, caps],
  );
  // Debounce onChange so rapid slider/text input changes don't trigger a full
  // page re-render on every keystroke or pixel movement (PC freeze protection).
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const doChange = useCallback(
    (path: string, value: string | number | boolean) => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => onChange(path, value), 150);
    },
    [onChange],
  );

  useEffect(() => () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
  }, []);

  if (entries.length === 0) return null;

  return (
    <div className="space-y-2.5">
      <p className="text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
        {modelDetails?.name || 'Model'} parameters
      </p>
      {entries.map(({ path, label, value: defaultValue }) => {
        const current = getPathValue(values, path) ?? defaultValue;
        const kind = resolveKind(path, current, caps);
        if (!kind) return null;

        if (kind.kind === 'toggle') {
          return (
            <label key={path} className="flex items-center justify-between gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer">
              <span>{label}</span>
              <input type="checkbox" role="switch" aria-checked={Boolean(current)} checked={Boolean(current)}
                onChange={(e) => doChange(path, e.target.checked)}
                className="w-4 h-4 accent-[hsl(var(--primary))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
            </label>
          );
        }

        if (kind.kind === 'pills') {
          const labelId = `param-label-${path.replace(/\./g, '-')}`;
          return (
            <div key={path} className="space-y-1">
              <span id={labelId} className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <div role="group" aria-labelledby={labelId} className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))]">
                {Array.from(new Set(kind.options)).map((opt) => (
                  <button key={String(opt)} type="button" aria-pressed={current === opt}
                    onClick={() => doChange(path, opt as string | number)}
                    className={`h-6.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] ${
                      current === opt ? 'bg-primary text-primary-foreground' : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))]'
                    }`}>{opt}</button>
                ))}
              </div>
            </div>
          );
        }

        if (kind.kind === 'slider') {
          return (
            <label key={path} className="block space-y-1">
              <span className="flex items-center justify-between text-[11px] text-[hsl(var(--foreground))] font-medium">
                <span>{label}</span>
                <span className="font-mono tabular-nums text-[hsl(var(--muted-foreground))]">{String(current)}</span>
              </span>
              <input type="range" min={kind.min} max={kind.max} step={kind.step} value={Number(current)}
                aria-valuetext={String(current)} onChange={(e) => doChange(path, Number(e.target.value))}
                className="w-full h-6 accent-[hsl(var(--primary))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
            </label>
          );
        }

        if (kind.kind === 'select' && kind.options.length > 0) {
          return (
            <label key={path} className="block space-y-1">
              <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <select value={String(current)} onChange={(e) => doChange(path, e.target.value)}
                className="w-full h-7 rounded-lg px-2 text-xs bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]">
                {kind.options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
              </select>
            </label>
          );
        }

        if (kind.kind === 'text') {
          return (
            <label key={path} className="block space-y-1">
              <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <input type="text" value={String(current)} onChange={(e) => doChange(path, e.target.value)}
                className="w-full h-7 rounded-lg px-2 text-xs font-mono bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
            </label>
          );
        }

        return (
          <label key={path} className="block space-y-1">
            <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
            <input type="number" value={Number(current)} step={Number.isInteger(defaultValue) ? 1 : 'any'}
              min={kind.kind === 'number' && kind.min !== undefined ? kind.min : (typeof lowestValue(path, defaultValue, caps) === 'number' ? Math.max(0, Number(lowestValue(path, defaultValue, caps))) : undefined)}
              onChange={(e) => { if (e.target.value !== '') doChange(path, Number(e.target.value)); }}
              className="w-full h-7 rounded-lg px-2 text-xs font-mono bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] border border-[hsl(var(--border))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
          </label>
        );
      })}
      <p role="status" aria-live="polite" className={highKeys.length > 0
        ? 'text-[11px] leading-snug rounded-lg px-2 py-1.5 border border-[hsl(var(--destructive))]/50 bg-[hsl(var(--destructive))]/15 text-[hsl(var(--foreground))]'
        : 'sr-only'}>
        {highKeys.length > 0 ? 'Higher settings can use more VRAM and may run out of memory on smaller GPUs.' : ''}
      </p>
    </div>
  );
};
