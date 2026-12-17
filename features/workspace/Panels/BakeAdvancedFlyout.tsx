'use client';

import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { StudioSelect } from '@/components/ui/studio-select';
import type { BakeProfilesResponse } from '@/services/apiClient';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';

export interface BakeAdvancedValues {
  normalConvention: 'opengl' | 'directx';
  bitDepthNormal: 8 | 16;
  cageExtrusion: number;
  maxRayDistance: number;
  aoSamples: number;
  normalSamples: number;
  aoDistance: number;
  curvatureContrast: number;
  marginPx: number;
}

export interface BakeAdvancedFlyoutProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quality: string;
  isCustom: boolean;
  values: BakeAdvancedValues;
  maps: {
    normal: boolean;
    ao: boolean;
    curvature: boolean;
    base_color: boolean;
    orm_pack: boolean;
  };
  schema?: BakeProfilesResponse['schema'];
  onChange: <K extends keyof BakeAdvancedValues>(key: K, value: BakeAdvancedValues[K]) => void;
  onReset: () => void;
  resetRevision: number;
  sourceKey: string;
  disabled?: boolean;
}

type NumericKey =
  | 'cageExtrusion'
  | 'maxRayDistance'
  | 'aoSamples'
  | 'normalSamples'
  | 'aoDistance'
  | 'curvatureContrast'
  | 'marginPx';

interface NumericFieldMeta {
  key: NumericKey;
  schemaKey: string;
  label: string;
  tip: string;
  min: number;
  max: number;
  step: number;
  isInt?: boolean;
  requires?: keyof BakeAdvancedFlyoutProps['maps'];
}

const COMPACT_FIELDS: NumericFieldMeta[] = [
  {
    key: 'cageExtrusion',
    schemaKey: 'cage_extrusion',
    label: 'Cage ratio',
    tip: 'Outward ray start offset as fraction of mesh diagonal.',
    min: 0.001,
    max: 0.25,
    step: 0.005,
  },
  {
    key: 'maxRayDistance',
    schemaKey: 'max_ray_distance',
    label: 'Max ray ratio',
    tip: 'Maximum ray cast distance fraction to stop thin-shell bleed.',
    min: 0.005,
    max: 0.5,
    step: 0.005,
  },
  {
    key: 'marginPx',
    schemaKey: 'margin_px',
    label: 'Bleed (px)',
    tip: 'UV seam dilation margin in pixels.',
    min: 2,
    max: 64,
    step: 2,
    isInt: true,
  },
  {
    key: 'normalSamples',
    schemaKey: 'normal_samples',
    label: 'Normal rays',
    tip: 'Anti-aliasing samples for normal baking.',
    min: 1,
    max: 16,
    step: 1,
    isInt: true,
    requires: 'normal',
  },
  {
    key: 'aoSamples',
    schemaKey: 'ao_samples',
    label: 'AO rays',
    tip: 'Hemisphere ray samples per texel for AO.',
    min: 8,
    max: 128,
    step: 8,
    isInt: true,
    requires: 'ao',
  },
  {
    key: 'aoDistance',
    schemaKey: 'ao_distance',
    label: 'AO radius',
    tip: 'AO ray falloff distance fraction.',
    min: 0.02,
    max: 2.0,
    step: 0.05,
    requires: 'ao',
  },
  {
    key: 'curvatureContrast',
    schemaKey: 'curvature_contrast',
    label: 'Curvature',
    tip: 'Pointiness contrast multiplier.',
    min: 0.5,
    max: 4.0,
    step: 0.1,
    requires: 'curvature',
  },
];

function fmt(v: number, isInt?: boolean): string {
  if (!Number.isFinite(v)) return '';
  return isInt ? String(Math.round(v)) : String(Number(v.toFixed(4)));
}

export const BakeAdvancedFlyout: React.FC<BakeAdvancedFlyoutProps> = ({
  open,
  onOpenChange,
  quality,
  isCustom,
  values,
  maps,
  schema,
  onChange,
  onReset,
  resetRevision,
  sourceKey,
  disabled = false,
}) => {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const latestRef = useRef(values);
  latestRef.current = values;

  useEffect(() => {
    const timers = timersRef.current;
    Object.values(timers).forEach(clearTimeout);
    timersRef.current = {};
    setErrors({});
    setDrafts({
      cageExtrusion: fmt(values.cageExtrusion),
      maxRayDistance: fmt(values.maxRayDistance),
      marginPx: fmt(values.marginPx, true),
      normalSamples: fmt(values.normalSamples, true),
      aoSamples: fmt(values.aoSamples, true),
      aoDistance: fmt(values.aoDistance),
      curvatureContrast: fmt(values.curvatureContrast),
    });
  }, [sourceKey, resetRevision]);

  useEffect(() => {
    setDrafts((prev) => ({
      cageExtrusion: prev.cageExtrusion ?? fmt(values.cageExtrusion),
      maxRayDistance: prev.maxRayDistance ?? fmt(values.maxRayDistance),
      marginPx: prev.marginPx ?? fmt(values.marginPx, true),
      normalSamples: prev.normalSamples ?? fmt(values.normalSamples, true),
      aoSamples: prev.aoSamples ?? fmt(values.aoSamples, true),
      aoDistance: prev.aoDistance ?? fmt(values.aoDistance),
      curvatureContrast: prev.curvatureContrast ?? fmt(values.curvatureContrast),
    }));
  }, [
    values.cageExtrusion,
    values.maxRayDistance,
    values.marginPx,
    values.normalSamples,
    values.aoSamples,
    values.aoDistance,
    values.curvatureContrast,
  ]);

  useEffect(() => {
    return () => {
      Object.values(timersRef.current).forEach(clearTimeout);
    };
  }, []);

  const commitField = (meta: NumericFieldMeta, raw: string, isBlur: boolean) => {
    const bounds = schema?.[meta.schemaKey];
    const min = bounds?.min ?? meta.min;
    const max = bounds?.max ?? meta.max;
    const trimmed = raw.trim();
    if (!trimmed) {
      if (isBlur) {
        setDrafts((p) => ({ ...p, [meta.key]: fmt(latestRef.current[meta.key], meta.isInt) }));
        setErrors((p) => {
          const next = { ...p };
          delete next[meta.key];
          return next;
        });
      } else {
        setErrors((p) => ({ ...p, [meta.key]: `Required (${min}–${max})` }));
      }
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setErrors((p) => ({ ...p, [meta.key]: 'Invalid number' }));
      return;
    }
    const normalized = meta.isInt ? Math.round(parsed) : parsed;
    if (meta.isInt && !Number.isInteger(parsed)) {
      setErrors((p) => ({ ...p, [meta.key]: 'Integer only' }));
      return;
    }
    if (normalized < min || normalized > max) {
      setErrors((p) => ({ ...p, [meta.key]: `${min}–${max}` }));
      return;
    }
    setErrors((p) => {
      const next = { ...p };
      delete next[meta.key];
      return next;
    });
    onChange(meta.key, normalized);
    if (isBlur) {
      setDrafts((p) => ({ ...p, [meta.key]: fmt(normalized, meta.isInt) }));
    }
  };

  return (
    <AdvancedSettingsFlyout
      id="bake-advanced-settings"
      label="Advanced Bake Settings"
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="pr-6 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-[hsl(var(--foreground))]">
              Cycles Fine-Tuning
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide ${
                isCustom
                  ? 'bg-[hsl(var(--status-warning))]/15 text-[hsl(var(--status-warning))] border border-[hsl(var(--status-warning))]/30'
                  : 'bg-[hsl(var(--surface-3))] text-[hsl(var(--muted-foreground))] border border-border'
              }`}
            >
              {isCustom ? 'Custom' : quality}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => {
              setErrors({});
              onReset();
            }}
            className="h-6 px-2 text-[10px] gap-1 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </Button>
        </div>

        {/* 2-col Normal Format Row */}
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-[hsl(var(--surface-2))] p-2">
          <div className="space-y-1">
            <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] block">
              Normal space
            </span>
            <StudioSelect
              ariaLabel="Normal space convention"
              value={values.normalConvention}
              disabled={disabled || !maps.normal}
              triggerClassName="h-7 text-[11px] bg-[hsl(var(--surface-3))]"
              onValueChange={(v) => onChange('normalConvention', v as 'opengl' | 'directx')}
              options={[
                { value: 'opengl', label: 'OpenGL (+Y)' },
                { value: 'directx', label: 'DirectX (-Y)' },
              ]}
            />
          </div>
          <div className="space-y-1">
            <span className="text-[10px] font-medium text-[hsl(var(--muted-foreground))] block">
              Bit depth
            </span>
            <StudioSelect
              ariaLabel="Normal bit depth"
              value={String(values.bitDepthNormal)}
              disabled={disabled || !maps.normal}
              triggerClassName="h-7 text-[11px] bg-[hsl(var(--surface-3))]"
              onValueChange={(v) => onChange('bitDepthNormal', v === '16' ? 16 : 8)}
              options={[
                { value: '8', label: '8-bit PNG' },
                { value: '16', label: '16-bit PNG' },
              ]}
            />
          </div>
        </div>

        {/* Compact 2-col Ray & Pass Parameters */}
        <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-[hsl(var(--surface-2))] p-2">
          {COMPACT_FIELDS.map((meta) => {
            const reqEnabled = meta.requires ? Boolean(maps[meta.requires]) : true;
            const isFieldDisabled = disabled || !reqEnabled;
            const val = values[meta.key];
            const err = errors[meta.key];

            return (
              <div key={meta.key} className="space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`text-[10px] font-medium truncate ${
                      isFieldDisabled ? 'text-[hsl(var(--muted-foreground))]/60' : 'text-[hsl(var(--muted-foreground))]'
                    }`}
                  >
                    {meta.label}
                  </span>
                  <SimpleTooltip label={meta.tip} side="top">
                    <button
                      type="button"
                      aria-label={`${meta.label} info`}
                      className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                    >
                      <HelpCircle className="w-2.5 h-2.5" />
                    </button>
                  </SimpleTooltip>
                </div>
                <Input
                  type="text"
                  inputMode="decimal"
                  disabled={isFieldDisabled}
                  aria-label={`${meta.label} value`}
                  value={drafts[meta.key] ?? fmt(val, meta.isInt)}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDrafts((p) => ({ ...p, [meta.key]: raw }));
                    if (timersRef.current[meta.key]) clearTimeout(timersRef.current[meta.key]);
                    if (!raw.endsWith('.') && raw.trim() !== '') {
                      timersRef.current[meta.key] = setTimeout(() => commitField(meta, raw, false), 150);
                    } else {
                      commitField(meta, raw, false);
                    }
                  }}
                  onBlur={() => {
                    if (timersRef.current[meta.key]) {
                      clearTimeout(timersRef.current[meta.key]);
                      delete timersRef.current[meta.key];
                    }
                    commitField(meta, drafts[meta.key] ?? '', true);
                  }}
                  className="h-7 px-2 text-[11px] font-mono text-right tabular-nums bg-[hsl(var(--surface-3))] border-border"
                />
                {err && <div className="text-[9px] text-[hsl(var(--status-danger))]">{err}</div>}
              </div>
            );
          })}
        </div>
      </div>
    </AdvancedSettingsFlyout>
  );
};
