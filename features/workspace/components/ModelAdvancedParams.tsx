'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';
import { ChevronDown } from 'lucide-react';
import type { ModelParameterSpec, ModelRuntimeDetails } from '@/types/api';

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

const SKIP_WIDGETS = new Set(['skip', 'hidden']);
function friendlyLabel(part: string): string {
  return part.replace(/^enable_|^use_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function friendlyPathLabel(path: string): string {
  return path.split('.').map(friendlyLabel).join(' ');
}

export type ParamKind =
  | { kind: 'pills'; options: (string | number)[] }
  | { kind: 'toggle' }
  | { kind: 'slider'; min: number; max: number; step: number }
  | { kind: 'select'; options: (string | number | boolean)[] }
  | { kind: 'number'; min?: number; max?: number; step?: number }
  | { kind: 'text' };

export function resolveKind(
  key: string,
  value: unknown,
  caps: Record<string, any>,
  spec?: Partial<ModelParameterSpec>,
): ParamKind | null {
  const leaf = key.split('.').pop() ?? key;
  const ui = spec ?? (caps.parameter_ui ?? {})[key] ?? (caps.parameter_ui ?? {})[leaf];
  if (ui?.visibility === 'hidden' || (ui?.widget && SKIP_WIDGETS.has(ui.widget))) return null;

  if (ui?.widget === 'toggle') return { kind: 'toggle' };
  if (ui?.widget === 'pills' && Array.isArray(ui.options)) return { kind: 'pills', options: ui.options };
  if (ui?.widget === 'slider' && typeof ui.min === 'number' && typeof ui.max === 'number') {
    return { kind: 'slider', min: ui.min, max: ui.max, step: Number(ui.step) || 1 };
  }
  if (ui?.widget === 'select' && Array.isArray(ui.options)) return { kind: 'select', options: ui.options };
  if (ui?.widget === 'text') return { kind: 'text' };
  if (ui?.widget === 'number') {
    const out: ParamKind = { kind: 'number' };
    if (typeof ui.min === 'number') out.min = ui.min;
    if (typeof ui.max === 'number') out.max = ui.max;
    if (typeof ui.step === 'number') out.step = ui.step;
    return out;
  }

  // Safe fallback from the value shape when no yaml metadata exists.
  if (typeof value === 'boolean') return { kind: 'toggle' };
  if (typeof value === 'number') return { kind: 'number' };
  if (typeof value === 'string') return { kind: 'text' };
  return null;
}

export function lowestValue(
  key: string,
  defaultValue: unknown,
  caps: Record<string, any>,
  spec?: Partial<ModelParameterSpec>,
): unknown {
  const kind = resolveKind(key, defaultValue, caps, spec);
  if (!kind) return defaultValue;
  if (kind.kind === 'pills') return kind.options[0];
  if (kind.kind === 'slider') return kind.min;
  if (kind.kind === 'toggle') return false;
  if (kind.kind === 'select' && kind.options.length > 0) return kind.options[0];
  return defaultValue;
}

export interface FlatParam {
  path: string;
  label: string;
  value: string | number | boolean;
  spec?: ModelParameterSpec;
}

export function flattenParams(
  defaults: Record<string, unknown>,
  extraSkipKeys?: string[],
  useDefaultSkipKeys = true,
): FlatParam[] {
  const out: FlatParam[] = [];
  const skip = useDefaultSkipKeys ? new Set(SKIP_KEYS) : new Set(['resolution_768_sampler_params']);
  if (extraSkipKeys) extraSkipKeys.forEach((k) => skip.add(k));
  const walk = (obj: Record<string, unknown>, prefix: string) => {
    for (const [key, value] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${key}` : key;
      const head = path.split('.')[0];
      if (skip.has(key) || skip.has(path) || skip.has(head) || value === null || value === undefined) continue;
      if (typeof value === 'object' && !Array.isArray(value)) {
        walk(value as Record<string, unknown>, path);
        continue;
      }
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        out.push({ path, label: friendlyPathLabel(path), value });
      }
    }
  };
  walk(defaults, '');
  return out;
}

export function buildSchemaEntries(
  modelDetails?: ModelRuntimeDetails,
  extraSkipKeys?: string[],
  useDefaultSkipKeys = true,
): FlatParam[] {
  const skip = useDefaultSkipKeys ? new Set(SKIP_KEYS) : new Set(['resolution_768_sampler_params']);
  if (extraSkipKeys) extraSkipKeys.forEach((k) => skip.add(k));
  const out: FlatParam[] = [];
  const seen = new Set<string>();
  const schemaParams = modelDetails?.parameters;
  if (schemaParams && typeof schemaParams === 'object') {
    for (const [path, spec] of Object.entries(schemaParams)) {
      const head = path.split('.')[0];
      if (skip.has(path) || skip.has(head)) continue;
      if (!spec || spec.visibility === 'hidden' || spec.widget === 'hidden') continue;
      seen.add(path);
      out.push({ path, label: friendlyPathLabel(path), value: spec.default, spec });
    }
  }
  const defaults = (modelDetails?.default_parameters ?? {}) as Record<string, unknown>;
  for (const item of flattenParams(defaults, extraSkipKeys, useDefaultSkipKeys)) {
    const schemaSpec = schemaParams?.[item.path];
    if (seen.has(item.path) || schemaSpec?.visibility === 'hidden' || schemaSpec?.widget === 'hidden') continue;
    out.push(item);
  }
  return out;
}

export function getPathValue(values: Record<string, unknown>, path: string): unknown {
  if (Object.prototype.hasOwnProperty.call(values, path)) return values[path];
  let current: unknown = values;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function setPathValue(values: Record<string, unknown>, path: string, value: string | number | boolean): Record<string, unknown> {
  const parts = path.split('.');
  const write = (obj: Record<string, unknown>, idx: number): Record<string, unknown> => {
    const key = parts[idx];
    if (idx === parts.length - 1) return { ...obj, [key]: value };
    const child = obj[key];
    const next = (child && typeof child === 'object' && !Array.isArray(child)) ? (child as Record<string, unknown>) : {};
    return { ...obj, [key]: write(next, idx + 1) };
  };
  return write(values, 0);
}

export function mergeSchemaDefaults(
  defaults: Record<string, unknown>,
  existing: Record<string, unknown> = {},
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  for (const [key, defVal] of Object.entries(defaults)) {
    const curVal = merged[key];
    if (defVal && typeof defVal === 'object' && !Array.isArray(defVal)) {
      const curObj = (curVal && typeof curVal === 'object' && !Array.isArray(curVal))
        ? (curVal as Record<string, unknown>)
        : {};
      merged[key] = mergeSchemaDefaults(defVal as Record<string, unknown>, curObj);
    } else if (curVal === undefined || curVal === null) {
      merged[key] = defVal;
    }
  }
  return merged;
}

export function buildLowDefaults(modelDetails?: ModelRuntimeDetails): Record<string, unknown> {
  const caps = (modelDetails?.capabilities ?? {}) as Record<string, any>;
  const out: Record<string, unknown> = {};
  for (const item of buildSchemaEntries(modelDetails)) {
    out[item.path] = lowestValue(item.path, item.value, caps, item.spec);
  }
  return out;
}

export interface ParamCommitQueue {
  schedule: (path: string, value: string | number | boolean, immediate?: boolean) => void;
  flushPath: (path: string) => void;
  cancelPath: (path: string) => void;
  flushAll: () => void;
  cancelAll: () => void;
  pendingCount: () => number;
}

export function createParamCommitQueue(
  onCommit: (path: string, value: string | number | boolean) => void,
  delayMs = 150,
): ParamCommitQueue {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; flush: () => void }>();

  const clearEntry = (path: string) => {
    const entry = pending.get(path);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(path);
  };

  return {
    schedule(path, value, immediate = false) {
      clearEntry(path);
      if (immediate) {
        onCommit(path, value);
        return;
      }
      const flush = () => {
        pending.delete(path);
        onCommit(path, value);
      };
      const timer = setTimeout(flush, delayMs);
      pending.set(path, { timer, flush });
    },
    flushPath(path) {
      const entry = pending.get(path);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(path);
      entry.flush();
    },
    cancelPath(path) {
      clearEntry(path);
    },
    flushAll() {
      const flushes = Array.from(pending.values()).map((entry) => {
        clearTimeout(entry.timer);
        return entry.flush;
      });
      pending.clear();
      flushes.forEach((fn) => fn());
    },
    cancelAll() {
      pending.forEach((entry) => clearTimeout(entry.timer));
      pending.clear();
    },
    pendingCount() {
      return pending.size;
    },
  };
}

export const ModelAdvancedParams: React.FC<ModelAdvancedParamsProps> = ({
  modelDetails,
  values,
  onChange,
  skipKeys,
  useDefaultSkipKeys = true,
}) => {
  const caps = (modelDetails?.capabilities ?? {}) as Record<string, any>;
  const entries = useMemo(
    () => buildSchemaEntries(modelDetails, skipKeys, useDefaultSkipKeys),
    [modelDetails, skipKeys, useDefaultSkipKeys],
  );
  const highKeys = useMemo(
    () =>
      entries
        .filter(({ path, value, spec }) => {
          const low = lowestValue(path, value, caps, spec);
          const current = getPathValue(values, path) ?? value;
          if (typeof low === 'number' && typeof current === 'number') return current > low;
          if (typeof low === 'boolean') return current === true && low === false;
          return current !== low;
        })
        .map(({ path }) => path),
    [entries, values, caps],
  );
  // Discrete controls commit immediately; continuous inputs track local draft state
  // during 150ms debouncing, flush on blur/unmount, and cancel on model change.
  const [drafts, setDrafts] = useState<Record<string, string | number>>({});
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const unmountedRef = useRef(false);
  const clearDraft = useCallback((path: string) => {
    if (unmountedRef.current) return;
    setDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, path)) return prev;
      const next = { ...prev };
      delete next[path];
      return next;
    });
  }, []);

  const queueRef = useRef<ParamCommitQueue | null>(null);
  const getQueue = useCallback((): ParamCommitQueue => {
    if (!queueRef.current) {
      queueRef.current = createParamCommitQueue((path, value) => {
        clearDraft(path);
        onChangeRef.current(path, value);
      }, 150);
    }
    return queueRef.current;
  }, [clearDraft]);

  const doChange = useCallback(
    (path: string, value: string | number | boolean, immediate = false) => {
      if (!immediate && (typeof value === 'string' || typeof value === 'number')) {
        setDrafts((prev) => ({ ...prev, [path]: value }));
      }
      getQueue().schedule(path, value, immediate);
    },
    [getQueue],
  );

  const prevModelIdRef = useRef<string | undefined>(modelDetails?.id);
  useEffect(() => {
    const currentId = modelDetails?.id;
    if (prevModelIdRef.current !== currentId) {
      prevModelIdRef.current = currentId;
      queueRef.current?.cancelAll();
      setDrafts((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [modelDetails?.id]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      queueRef.current?.flushAll();
    };
  }, []);

  if (entries.length === 0) {
    return (
      <p className="pr-6 text-[11px] text-[hsl(var(--muted-foreground))]">
        No additional parameters for the current model.
      </p>
    );
  }

  return (
    <div className="space-y-2.5">
      <p className="text-[10px] font-bold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
        {modelDetails?.name || 'Model'} parameters
      </p>
      {entries.map(({ path, label, value: defaultValue, spec }) => {
        const current = getPathValue(values, path) ?? defaultValue;
        const kind = resolveKind(path, current, caps, spec);
        if (!kind) return null;
        const description = spec?.description;

        if (kind.kind === 'toggle') {
          return (
            <label key={path} title={description} className="flex items-center justify-between gap-2 text-xs text-[hsl(var(--foreground))] cursor-pointer">
              <span>{label}</span>
              <input type="checkbox" role="switch" aria-checked={Boolean(current)} checked={Boolean(current)}
                onChange={(e) => doChange(path, e.target.checked, true)}
                className="w-4 h-4 accent-[hsl(var(--primary))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
            </label>
          );
        }

        if (kind.kind === 'pills') {
          const labelId = `param-label-${path.replace(/\./g, '-')}`;
          return (
            <div key={path} title={description} className="space-y-1">
              <span id={labelId} className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <div role="group" aria-labelledby={labelId} className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[hsl(var(--surface-2))] border border-[hsl(var(--border))]">
                {Array.from(new Set(kind.options)).map((opt) => (
                  <button key={String(opt)} type="button" aria-pressed={current === opt}
                    onClick={() => doChange(path, opt as string | number, true)}
                    className={`h-6.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))] ${
                      current === opt ? 'bg-primary text-primary-foreground' : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--surface-3))]'
                    }`}>{opt}</button>
                ))}
              </div>
            </div>
          );
        }

        if (kind.kind === 'slider') {
          const displayVal = Object.prototype.hasOwnProperty.call(drafts, path) ? drafts[path] : current;
          return (
            <label key={path} title={description} className="block space-y-1">
              <span className="flex items-center justify-between text-[11px] text-[hsl(var(--foreground))] font-medium">
                <span>{label}</span>
                <span className="font-mono tabular-nums text-[hsl(var(--muted-foreground))]">{String(displayVal)}</span>
              </span>
              <input type="range" min={kind.min} max={kind.max} step={kind.step} value={Number(displayVal)}
                aria-valuetext={String(displayVal)}
                onChange={(e) => doChange(path, Number(e.target.value))}
                onBlur={() => getQueue().flushPath(path)}
                className="w-full h-6 accent-[hsl(var(--primary))] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
            </label>
          );
        }

        if (kind.kind === 'select' && kind.options.length > 0) {
          const selectedIndex = kind.options.findIndex((option) => Object.is(option, current));
          return (
            <label key={path} title={description} className="block space-y-1">
              <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <Select.Root
                value={selectedIndex >= 0 ? String(selectedIndex) : ''}
                onValueChange={(rawIndex) => {
                  const index = Number(rawIndex);
                  if (Number.isInteger(index) && index >= 0 && index < kind.options.length) {
                    doChange(path, kind.options[index], true);
                  }
                }}
              >
                <Select.Trigger
                  aria-label={label}
                  className="w-full h-7 rounded-lg px-2 text-xs inline-flex items-center justify-between gap-2 bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] border border-[var(--overlay-white-14)] hover:bg-[hsl(var(--surface-2))] hover:border-[hsl(var(--primary))]/45 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                >
                  <Select.Value placeholder="Select an option" />
                  <Select.Icon><ChevronDown className="h-3.5 w-3.5" /></Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Content
                    position="popper"
                    side="bottom"
                    align="start"
                    sideOffset={4}
                    className="z-[100] w-[200px] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))] shadow-xl"
                  >
                    <Select.Viewport className="max-h-60 overflow-y-auto p-1">
                      {kind.options.map((option, index) => (
                        <Select.Item
                          key={index}
                          value={String(index)}
                          className="relative flex min-h-8 select-none items-center rounded-md px-2 py-1.5 text-xs outline-none data-[highlighted]:bg-[hsl(var(--surface-3))]"
                        >
                          <Select.ItemText>{String(option)}</Select.ItemText>
                        </Select.Item>
                      ))}
                    </Select.Viewport>
                  </Select.Content>
                </Select.Portal>
              </Select.Root>
            </label>
          );
        }

        if (kind.kind === 'text') {
          const displayVal = Object.prototype.hasOwnProperty.call(drafts, path) ? drafts[path] : current;
          return (
            <label key={path} title={description} className="block space-y-1">
              <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
              <input type="text" value={String(displayVal)}
                onChange={(e) => doChange(path, e.target.value)}
                onBlur={() => getQueue().flushPath(path)}
                className="w-full h-7 rounded-lg px-2 text-xs font-mono bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] border border-[var(--overlay-white-14)] hover:border-[hsl(var(--primary))]/45 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
            </label>
          );
        }

        if (kind.kind !== 'number') return null;
        const isInteger = spec ? spec.type === 'integer' : Number.isInteger(defaultValue);
        const rawDisplay = Object.prototype.hasOwnProperty.call(drafts, path) ? drafts[path] : current;
        const numberInputValue = typeof rawDisplay === 'string'
          ? rawDisplay
          : (Number.isFinite(Number(rawDisplay)) ? Number(rawDisplay) : '');
        return (
          <label key={path} title={description} className="block space-y-1">
            <span className="text-[11px] text-[hsl(var(--foreground))] font-medium">{label}</span>
            <input type="number" value={numberInputValue} step={kind.step ?? (isInteger ? 1 : 'any')}
              min={kind.min}
              max={kind.max}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === '') {
                  getQueue().cancelPath(path);
                  setDrafts((prev) => ({ ...prev, [path]: '' }));
                  return;
                }
                const parsed = Number(raw);
                if (!Number.isFinite(parsed)) return;
                const committed = isInteger ? Math.trunc(parsed) : parsed;
                setDrafts((prev) => ({ ...prev, [path]: raw }));
                getQueue().schedule(path, committed, false);
              }}
              onBlur={() => {
                getQueue().flushPath(path);
                clearDraft(path);
              }}
              className="w-full h-7 rounded-lg px-2 text-xs font-mono bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))] border border-[var(--overlay-white-14)] hover:border-[hsl(var(--primary))]/45 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]" />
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
