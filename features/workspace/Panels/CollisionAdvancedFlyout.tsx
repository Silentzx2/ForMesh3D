'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';
import { AlertTriangle, Check, ChevronDown, HelpCircle, Lock, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import type {
  CollisionMethodId,
  CollisionParameterSchemaField,
} from '@/services/apiClient';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';

const SECTION_LABELS: Record<string, string> = {
  quality: 'Quality & Concavity',
  preprocess: 'Preprocess & Resolution',
  complexity: 'Hull Complexity & Merge',
  adjustments: 'Geometry Adjustments',
  shape: 'Primitive Shape & Fit',
};

const SECTION_ORDER = ['quality', 'preprocess', 'complexity', 'adjustments', 'shape'];

const SHORT_UNIT_LABELS: Record<string, string> = {
  normalized: 'norm',
  samples: 'pts',
  iterations: 'iter',
  triangles: 'tris',
  vertices: 'verts',
  voxels: 'vox',
  world: 'units',
};

const OPTION_LABELS: Record<string, string> = {
  auto: 'Auto (Manifold Check)',
  on: 'Force Manifold Voxelization',
  off: 'Off (Raw Geometry Only)',
  oriented: 'Oriented (OBB / PCA)',
  axis_aligned: 'Axis-Aligned (AABB)',
  per_node: 'Per Node (Separate Parts)',
  whole_asset: 'Whole Asset (Merged Outer)',
  pca: 'PCA Optimal Orientation',
  aabb: 'Axis-Aligned (AABB)',
  box: 'Box Proxy',
  sphere: 'Sphere Proxy',
  capsule: 'Capsule Proxy',
};

export function evaluateCollisionDependency(
  field: CollisionParameterSchemaField,
  values: Record<string, unknown>
): boolean {
  const dep = field.depends_on;
  if (!dep) return true;
  const current = values[dep.key];
  if (dep.equals !== undefined) return current === dep.equals;
  if (dep.not_equals !== undefined) return current !== dep.not_equals;
  if (Array.isArray(dep.in)) return dep.in.includes(current);
  return true;
}

function getDependencyHint(field: CollisionParameterSchemaField): string | null {
  const dep = field.depends_on;
  if (!dep) return null;
  if (dep.equals === true) return `Enable "${dep.key.replace(/_/g, ' ')}" to adjust`;
  if (dep.not_equals !== undefined) {
    return `Unavailable while ${dep.key.replace(/_/g, ' ')} is "${String(dep.not_equals)}"`;
  }
  return `Requires ${dep.key.replace(/_/g, ' ')}`;
}

function formatNumericValue(value: number, step?: number): string {
  if (!Number.isFinite(value)) return '';
  if (step && Number.isInteger(step) && step >= 1) {
    return String(Math.round(value));
  }
  return String(Number(value.toFixed(4)));
}

export interface CollisionAdvancedFlyoutProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  method: CollisionMethodId;
  methodLabel: string;
  supportsQualityProfiles: boolean;
  selectedQuality: string | null;
  isCustom: boolean;
  schemaFields: CollisionParameterSchemaField[];
  parameters: Record<string, unknown>;
  fieldErrors: Record<string, string>;
  onParameterChange: (key: string, value: unknown) => void;
  onFieldErrorChange: (key: string, error: string | null) => void;
  onReset: () => void;
  resetLabel: string;
  resetRevision: number;
  sourceKey: string;
  disabled?: boolean;
  preprocessOffBlocked?: boolean;
}

export const CollisionAdvancedFlyout: React.FC<CollisionAdvancedFlyoutProps> = ({
  open,
  onOpenChange,
  method,
  methodLabel,
  supportsQualityProfiles,
  selectedQuality,
  isCustom,
  schemaFields,
  parameters,
  fieldErrors,
  onParameterChange,
  onFieldErrorChange,
  onReset,
  resetLabel,
  resetRevision,
  sourceKey,
  disabled = false,
  preprocessOffBlocked = false,
}) => {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const latestParamsRef = useRef<Record<string, unknown>>(parameters);
  latestParamsRef.current = parameters;

  const clearTimers = () => {
    Object.values(timersRef.current).forEach((t) => clearTimeout(t));
    timersRef.current = {};
  };

  useEffect(() => {
    clearTimers();
    const nextDrafts: Record<string, string> = {};
    for (const field of schemaFields) {
      if (field.type === 'number' || field.type === 'integer') {
        const val = Number(parameters[field.key] ?? field.default ?? 0);
        nextDrafts[field.key] = formatNumericValue(val, field.step);
      }
    }
    setDrafts(nextDrafts);
    // Sync drafts on source/method/preset/reset transitions only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, method, selectedQuality, resetRevision, schemaFields]);

  useEffect(() => clearTimers, []);

  const groupedSections = useMemo(() => {
    const groups = new Map<string, CollisionParameterSchemaField[]>();
    for (const field of schemaFields) {
      const sec = field.section || 'quality';
      const list = groups.get(sec) || [];
      list.push(field);
      groups.set(sec, list);
    }
    return Array.from(groups.entries()).sort((a, b) => {
      const ia = SECTION_ORDER.indexOf(a[0]);
      const ib = SECTION_ORDER.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  }, [schemaFields]);

  const validateAndCommitNumber = (
    field: CollisionParameterSchemaField,
    raw: string,
    isBlur: boolean
  ) => {
    const min = typeof field.min === 'number' ? field.min : 0;
    const max = typeof field.max === 'number' ? field.max : 1000000;
    const trimmed = raw.trim();

    if (!trimmed) {
      if (isBlur) {
        const fallback = Number(latestParamsRef.current[field.key] ?? field.default ?? min);
        setDrafts((prev) => ({ ...prev, [field.key]: formatNumericValue(fallback, field.step) }));
        onFieldErrorChange(field.key, null);
      } else {
        onFieldErrorChange(field.key, `Enter a value between ${min} and ${max}`);
      }
      return;
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      onFieldErrorChange(field.key, `Enter a valid number (${min}–${max})`);
      return;
    }

    const normalized = field.type === 'integer' ? Math.round(parsed) : parsed;
    if (field.type === 'integer' && !Number.isInteger(parsed)) {
      onFieldErrorChange(field.key, `${field.label} must be a whole integer`);
      return;
    }

    if (normalized < min || normalized > max) {
      onFieldErrorChange(
        field.key,
        `Must be between ${min} and ${max}${field.unit ? ` ${field.unit}` : ''}`
      );
      return;
    }

    onFieldErrorChange(field.key, null);
    onParameterChange(field.key, normalized);
    if (isBlur) {
      setDrafts((prev) => ({ ...prev, [field.key]: formatNumericValue(normalized, field.step) }));
    }
  };

  const handleNumberInputChange = (field: CollisionParameterSchemaField, raw: string) => {
    setDrafts((prev) => ({ ...prev, [field.key]: raw }));
    if (timersRef.current[field.key]) {
      clearTimeout(timersRef.current[field.key]);
    }
    const isPartialDecimal = raw.endsWith('.') || raw === '-';
    if (!isPartialDecimal && raw.trim() !== '') {
      timersRef.current[field.key] = setTimeout(() => {
        validateAndCommitNumber(field, raw, false);
      }, 150);
    } else {
      validateAndCommitNumber(field, raw, false);
    }
  };

  const handleNumberBlur = (field: CollisionParameterSchemaField) => {
    if (timersRef.current[field.key]) {
      clearTimeout(timersRef.current[field.key]);
      delete timersRef.current[field.key];
    }
    const raw = drafts[field.key] ?? '';
    validateAndCommitNumber(field, raw, true);
  };

  return (
    <AdvancedSettingsFlyout
      id="collision-advanced-settings"
      label="Advanced Settings"
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="pr-6 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-xs font-semibold text-[hsl(var(--foreground))]">
              {methodLabel} Parameters
            </span>
            {supportsQualityProfiles && (
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide flex-shrink-0 ${
                  isCustom
                    ? 'bg-[hsl(var(--status-warning))]/15 text-[hsl(var(--status-warning))] border border-[hsl(var(--status-warning))]/30'
                    : 'bg-[hsl(var(--surface-3))] text-[hsl(var(--muted-foreground))] border border-[hsl(var(--border))]'
                }`}
              >
                {isCustom ? 'Custom' : selectedQuality || 'Balanced'}
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={onReset}
            className="h-7 px-2 text-[11px] gap-1 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3 flex-shrink-0" />
            <span>{resetLabel}</span>
          </Button>
        </div>
        <p className="text-[11px] text-[hsl(var(--muted-foreground))] leading-snug">
          Backend-validated bounds. Changing presets updates active fields without discarding Reset.
        </p>
      </div>

      {schemaFields.length === 0 ? (
        <div className="text-xs text-[hsl(var(--muted-foreground))] py-2">
          No configurable parameters available for this method yet.
        </div>
      ) : (
        <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
          {groupedSections.map(([sectionKey, fields]) => (
            <div
              key={sectionKey}
              className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--surface-1))]/70 p-2.5 space-y-2.5"
            >
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                {SECTION_LABELS[sectionKey] || sectionKey}
              </div>

              {fields.map((field) => {
                const depSatisfied = evaluateCollisionDependency(field, parameters);
                const isFieldDisabled = disabled || !depSatisfied;
                const value = parameters[field.key] ?? field.default;
                const errorMsg = fieldErrors[field.key];
                const depHint = !depSatisfied ? getDependencyHint(field) : null;
                const tooltipText = [
                  field.description,
                  typeof field.min === 'number' && typeof field.max === 'number'
                    ? `Range: ${field.min} – ${field.max}${field.unit ? ` (${field.unit})` : ''}`
                    : field.unit
                      ? `Unit: ${field.unit}`
                      : null,
                ]
                  .filter(Boolean)
                  .join(' • ');

                if (field.type === 'boolean') {
                  return (
                    <div key={field.key} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <label
                            htmlFor={`col-param-${field.key}`}
                            className={`text-xs font-medium cursor-pointer ${
                              isFieldDisabled
                                ? 'text-[hsl(var(--muted-foreground))]'
                                : 'text-[hsl(var(--foreground))]'
                            }`}
                          >
                            {field.label}
                          </label>
                          <SimpleTooltip label={tooltipText} side="left">
                            <button
                              type="button"
                              aria-label={`${field.label} info`}
                              className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))] rounded"
                            >
                              <HelpCircle className="w-3 h-3" />
                            </button>
                          </SimpleTooltip>
                        </div>
                        <Switch
                          id={`col-param-${field.key}`}
                          checked={Boolean(value)}
                          disabled={isFieldDisabled}
                          onCheckedChange={(checked) => onParameterChange(field.key, checked)}
                        />
                      </div>
                      {depHint && (
                        <div className="flex items-center gap-1 text-[10px] text-[hsl(var(--muted-foreground))]">
                          <Lock className="w-2.5 h-2.5 flex-shrink-0" />
                          <span>{depHint}</span>
                        </div>
                      )}
                    </div>
                  );
                }

                if (field.type === 'enum') {
                  const options = field.options || [];
                  const strVal = String(value ?? field.default ?? options[0] ?? '');
                  const showWarning = Boolean(field.warning && strVal === 'off');
                  return (
                    <div key={field.key} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`text-xs font-medium ${
                              isFieldDisabled
                                ? 'text-[hsl(var(--muted-foreground))]'
                                : 'text-[hsl(var(--foreground))]'
                            }`}
                          >
                            {field.label}
                          </span>
                          <SimpleTooltip label={tooltipText} side="left">
                            <button
                              type="button"
                              aria-label={`${field.label} info`}
                              className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))] rounded"
                            >
                              <HelpCircle className="w-3 h-3" />
                            </button>
                          </SimpleTooltip>
                        </div>
                      </div>
                      <Select.Root
                        value={strVal}
                        disabled={isFieldDisabled}
                        onValueChange={(nextVal) => onParameterChange(field.key, nextVal)}
                      >
                        <Select.Trigger
                          aria-label={field.label}
                          className="w-full h-8 px-2.5 rounded-lg border border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] text-xs text-[hsl(var(--foreground))] flex items-center justify-between gap-2 hover:bg-[hsl(var(--surface-1))] hover:border-[hsl(var(--primary))]/45 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))] cursor-pointer"
                        >
                          <Select.Value />
                          <Select.Icon>
                            <ChevronDown className="w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" />
                          </Select.Icon>
                        </Select.Trigger>
                        <Select.Portal>
                          <Select.Content
                            position="popper"
                            sideOffset={4}
                            className="z-[120] min-w-[200px] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-xl"
                          >
                            <Select.Viewport>
                              {options.map((opt) => (
                                <Select.Item
                                  key={opt}
                                  value={opt}
                                  className="relative flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-[hsl(var(--foreground))] cursor-pointer select-none outline-none data-[highlighted]:bg-[hsl(var(--surface-3))]"
                                >
                                  <Select.ItemText>{OPTION_LABELS[opt] || opt}</Select.ItemText>
                                  <Select.ItemIndicator>
                                    <Check className="w-3 h-3 text-[hsl(var(--primary))]" />
                                  </Select.ItemIndicator>
                                </Select.Item>
                              ))}
                            </Select.Viewport>
                          </Select.Content>
                        </Select.Portal>
                      </Select.Root>
                      {showWarning && (
                        <div className="flex items-start gap-1.5 rounded-md border border-[hsl(var(--status-warning))]/30 bg-[hsl(var(--status-warning))]/10 px-2 py-1.5 text-[11px] text-[hsl(var(--status-warning))] leading-snug">
                          <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                          <span>{field.warning}</span>
                        </div>
                      )}
                      {field.key === 'preprocess_mode' && strVal === 'off' && preprocessOffBlocked && (
                        <p role="alert" className="text-[11px] text-[hsl(var(--status-danger))] leading-tight">
                          Preprocess mode &apos;off&apos; cannot be used on open or non-manifold source geometry. Switch to Auto or Force Manifold.
                        </p>
                      )}
                      {depHint && (
                        <div className="flex items-center gap-1 text-[10px] text-[hsl(var(--muted-foreground))]">
                          <Lock className="w-2.5 h-2.5 flex-shrink-0" />
                          <span>{depHint}</span>
                        </div>
                      )}
                    </div>
                  );
                }

                // Numeric (number | integer)
                const min = typeof field.min === 'number' ? field.min : 0;
                const max = typeof field.max === 'number' ? field.max : 100;
                const step = typeof field.step === 'number' ? field.step : field.type === 'integer' ? 1 : 0.01;
                const numericValue = Number.isFinite(Number(value)) ? Number(value) : Number(field.default ?? min);
                const clampedSlider = Math.min(max, Math.max(min, numericValue));
                const draftValue = drafts[field.key] ?? formatNumericValue(numericValue, step);

                return (
                  <div key={field.key} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <label
                          htmlFor={`col-num-${field.key}`}
                          className={`text-xs font-medium ${
                            isFieldDisabled
                              ? 'text-[hsl(var(--muted-foreground))]'
                              : 'text-[hsl(var(--foreground))]'
                          }`}
                        >
                          {field.label}
                        </label>
                        <SimpleTooltip label={tooltipText} side="left">
                          <button
                            type="button"
                            aria-label={`${field.label} info`}
                            className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[hsl(var(--ring))] rounded"
                          >
                            <HelpCircle className="w-3 h-3" />
                          </button>
                        </SimpleTooltip>
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <Input
                          id={`col-num-${field.key}`}
                          type="number"
                          value={draftValue}
                          min={min}
                          max={max}
                          step={step}
                          disabled={isFieldDisabled}
                          aria-invalid={Boolean(errorMsg)}
                          onChange={(e) => handleNumberInputChange(field, e.target.value)}
                          onBlur={() => handleNumberBlur(field)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              handleNumberBlur(field);
                            }
                          }}
                          className="w-20 h-7 px-2 text-right font-mono text-xs tabular-nums"
                        />
                        {field.unit && (
                          <span
                            title={field.unit}
                            className="text-[10px] font-mono text-[hsl(var(--muted-foreground))] min-w-[2.25rem] whitespace-nowrap"
                          >
                            {SHORT_UNIT_LABELS[field.unit] || field.unit}
                          </span>
                        )}
                      </div>
                    </div>

                    <Slider
                      aria-label={field.label}
                      min={min}
                      max={max}
                      step={step}
                      disabled={isFieldDisabled}
                      value={[clampedSlider]}
                      onValueChange={([nextVal]) => {
                        if (timersRef.current[field.key]) {
                          clearTimeout(timersRef.current[field.key]);
                          delete timersRef.current[field.key];
                        }
                        const normalized = field.type === 'integer' ? Math.round(nextVal) : nextVal;
                        onFieldErrorChange(field.key, null);
                        setDrafts((prev) => ({
                          ...prev,
                          [field.key]: formatNumericValue(normalized, step),
                        }));
                        onParameterChange(field.key, normalized);
                      }}
                    />

                    {errorMsg && (
                      <p role="alert" className="text-[11px] text-[hsl(var(--status-danger))] leading-tight">
                        {errorMsg}
                      </p>
                    )}
                    {depHint && (
                      <div className="flex items-center gap-1 text-[10px] text-[hsl(var(--muted-foreground))]">
                        <Lock className="w-2.5 h-2.5 flex-shrink-0" />
                        <span>{depHint}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </AdvancedSettingsFlyout>
  );
};
