'use client';

import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle, Lock, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import type { LODProfileDefinition } from '@/services/apiClient';
import { AdvancedSettingsFlyout } from '../components/AdvancedSettingsFlyout';

export interface LODAdvancedFlyoutProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedProfile: string;
  profilesLoaded: boolean;
  bounds: {
    ratio: { min: number; max: number };
    max_error: { min: number; max: number };
  } | null;
  lodCount: 1 | 2 | 3;
  levelRatios: number[];
  onLevelRatiosChange: (ratios: number[]) => void;
  maxError: number;
  onMaxErrorChange: (value: number) => void;
  preserveBoundary: boolean;
  onPreserveBoundaryChange: (value: boolean) => void;
  protectSharpFeatures: boolean;
  onProtectSharpFeaturesChange: (value: boolean) => void;
  preserveUvSeams: boolean;
  onPreserveUvSeamsChange: (value: boolean) => void;
  onResetToPreset: () => void;
  resetRevision: number;
  sourceKey: string;
  disabled?: boolean;
  ratioErrors: Record<number, string>;
  maxErrorValidation?: string | null;
  activeProfile?: LODProfileDefinition | null;
}

export const LODAdvancedFlyout: React.FC<LODAdvancedFlyoutProps> = ({
  open,
  onOpenChange,
  selectedProfile,
  profilesLoaded,
  bounds,
  lodCount,
  levelRatios,
  onLevelRatiosChange,
  maxError,
  onMaxErrorChange,
  preserveBoundary,
  onPreserveBoundaryChange,
  protectSharpFeatures,
  onProtectSharpFeaturesChange,
  preserveUvSeams,
  onPreserveUvSeamsChange,
  onResetToPreset,
  resetRevision,
  sourceKey,
  disabled = false,
  ratioErrors,
  maxErrorValidation,
}) => {
  const ratioMin = bounds?.ratio.min ?? 2;
  const ratioMax = bounds?.ratio.max ?? 95;
  const errMin = bounds?.max_error.min ?? 0.1;
  const errMax = bounds?.max_error.max ?? 25;

  const [ratioDrafts, setRatioDrafts] = useState<string[]>(() =>
    levelRatios.slice(0, lodCount).map((v) => String(v))
  );
  const [maxErrorDraft, setMaxErrorDraft] = useState<string>(() => String(maxError));

  const ratioTimersRef = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  const errTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRatiosRef = useRef<number[]>(levelRatios);
  latestRatiosRef.current = levelRatios;

  const clearAllTimers = () => {
    Object.values(ratioTimersRef.current).forEach((timer) => clearTimeout(timer));
    ratioTimersRef.current = {};
    if (errTimerRef.current) {
      clearTimeout(errTimerRef.current);
      errTimerRef.current = null;
    }
  };

  useEffect(() => {
    clearAllTimers();
    setRatioDrafts(levelRatios.slice(0, lodCount).map((v) => (Number.isFinite(v) ? String(v) : '')));
    setMaxErrorDraft(Number.isFinite(maxError) ? String(maxError) : '');
    // Only resync drafts cleanly on source/profile/preset-reset/count structural transitions
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, selectedProfile, resetRevision, lodCount]);

  useEffect(() => clearAllTimers, []);

  const commitRatioDraft = (idx: number, raw: string) => {
    const parsed = Number(raw);
    const next = [...latestRatiosRef.current];
    next[idx] = raw.trim() === '' || !Number.isFinite(parsed) ? Number.NaN : Math.round(parsed * 10) / 10;
    onLevelRatiosChange(next);
  };

  const handleRatioInputChange = (idx: number, raw: string) => {
    setRatioDrafts((prev) => {
      const next = [...prev];
      next[idx] = raw;
      return next;
    });
    if (ratioTimersRef.current[idx]) {
      clearTimeout(ratioTimersRef.current[idx]);
    }
    ratioTimersRef.current[idx] = setTimeout(() => {
      delete ratioTimersRef.current[idx];
      commitRatioDraft(idx, raw);
    }, 220);
  };

  const handleRatioInputBlur = (idx: number) => {
    if (ratioTimersRef.current[idx]) {
      clearTimeout(ratioTimersRef.current[idx]);
      delete ratioTimersRef.current[idx];
    }
    commitRatioDraft(idx, ratioDrafts[idx] ?? '');
  };

  const handleRatioSliderChange = (idx: number, val: number) => {
    if (ratioTimersRef.current[idx]) {
      clearTimeout(ratioTimersRef.current[idx]);
      delete ratioTimersRef.current[idx];
    }
    const rounded = Math.round(val);
    setRatioDrafts((prev) => {
      const next = [...prev];
      next[idx] = String(rounded);
      return next;
    });
    const next = [...latestRatiosRef.current];
    next[idx] = rounded;
    onLevelRatiosChange(next);
  };

  const commitMaxErrorDraft = (raw: string) => {
    const parsed = Number(raw);
    onMaxErrorChange(raw.trim() === '' || !Number.isFinite(parsed) ? Number.NaN : Math.round(parsed * 100) / 100);
  };

  const handleMaxErrorInputChange = (raw: string) => {
    setMaxErrorDraft(raw);
    if (errTimerRef.current) clearTimeout(errTimerRef.current);
    errTimerRef.current = setTimeout(() => {
      errTimerRef.current = null;
      commitMaxErrorDraft(raw);
    }, 220);
  };

  const handleMaxErrorBlur = () => {
    if (errTimerRef.current) {
      clearTimeout(errTimerRef.current);
      errTimerRef.current = null;
    }
    commitMaxErrorDraft(maxErrorDraft);
  };

  const handleMaxErrorSlider = (val: number) => {
    if (errTimerRef.current) {
      clearTimeout(errTimerRef.current);
      errTimerRef.current = null;
    }
    const rounded = Math.round(val * 10) / 10;
    setMaxErrorDraft(String(rounded));
    onMaxErrorChange(rounded);
  };

  const controlsDisabled = disabled || !profilesLoaded;

  return (
    <AdvancedSettingsFlyout label="Advanced Settings" open={open} onOpenChange={onOpenChange} id="lod-advanced-flyout">
      <div className="space-y-3.5">
        {/* Per-Level Target Reduction Ratios */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[hsl(var(--muted-foreground))]">
              Target Triangles (% of LOD0)
            </span>
            <SimpleTooltip
              side="top"
              label="Target % relative to LOD0 source triangles. Must decrease across LOD1–LOD3. Actual count can stay higher if the geometric error cap stops decimation early."
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Target triangle ratio help"
                className="h-5 w-5 rounded-full text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
              >
                <HelpCircle className="w-3.5 h-3.5" />
              </Button>
            </SimpleTooltip>
          </div>

          <div className="space-y-2">
            {Array.from({ length: lodCount }, (_, idx) => {
              const numericVal = Number.isFinite(levelRatios[idx]) ? levelRatios[idx] : ratioMin;
              const clampedForSlider = Math.max(ratioMin, Math.min(ratioMax, numericVal));
              const fieldError = ratioErrors[idx];
              const inputId = `lod-ratio-input-${idx + 1}`;
              const errId = `lod-ratio-error-${idx + 1}`;
              return (
                <div key={idx} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor={inputId}
                      className="w-11 text-[11px] font-mono font-semibold text-[hsl(var(--foreground))] tabular-nums"
                    >
                      LOD{idx + 1}
                    </label>
                    <Slider
                      value={[clampedForSlider]}
                      min={ratioMin}
                      max={ratioMax}
                      step={1}
                      disabled={controlsDisabled}
                      aria-label={`LOD${idx + 1} target triangle percentage`}
                      onValueChange={(vals) => handleRatioSliderChange(idx, vals[0])}
                      className="flex-1"
                    />
                    <div className="relative w-16 flex-shrink-0">
                      <Input
                        id={inputId}
                        type="number"
                        min={ratioMin}
                        max={ratioMax}
                        step={1}
                        disabled={controlsDisabled}
                        value={ratioDrafts[idx] ?? ''}
                        aria-invalid={Boolean(fieldError)}
                        aria-describedby={fieldError ? errId : undefined}
                        onChange={(e) => handleRatioInputChange(idx, e.target.value)}
                        onBlur={() => handleRatioInputBlur(idx)}
                        className={`h-7 pr-5 pl-2 text-right font-mono text-[11px] tabular-nums bg-[hsl(var(--surface-1))] border-[var(--overlay-white-14)] ${
                          fieldError ? 'border-destructive focus-visible:ring-destructive' : ''
                        }`}
                      />
                      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono text-[hsl(var(--muted-foreground))]">
                        %
                      </span>
                    </div>
                  </div>
                  {fieldError && (
                    <p id={errId} role="alert" className="pl-12 text-[10px] leading-snug text-[hsl(var(--status-danger))]">
                      {fieldError}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Max Geometric Error */}
        <div className="space-y-1.5 pt-2.5 border-t border-border">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <label htmlFor="lod-max-error-input" className="text-xs font-medium text-[hsl(var(--foreground))]">
                Max geometric error
              </label>
              <SimpleTooltip
                side="top"
                label="Maximum allowed quadric deviation as a % of bounding radius. Decimation stops before exceeding this tolerance."
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Max geometric error help"
                  className="h-5 w-5 rounded-full text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                </Button>
              </SimpleTooltip>
            </div>
            <span className="text-[10px] font-mono text-[hsl(var(--muted-foreground))]">
              {errMin}–{errMax}% rad
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Slider
              value={[Math.max(errMin, Math.min(errMax, Number.isFinite(maxError) ? maxError : errMin))]}
              min={errMin}
              max={errMax}
              step={0.1}
              disabled={controlsDisabled}
              aria-label="Maximum geometric error percentage"
              onValueChange={(vals) => handleMaxErrorSlider(vals[0])}
              className="flex-1"
            />
            <div className="relative w-16 flex-shrink-0">
              <Input
                id="lod-max-error-input"
                type="number"
                min={errMin}
                max={errMax}
                step={0.1}
                disabled={controlsDisabled}
                value={maxErrorDraft}
                aria-invalid={Boolean(maxErrorValidation)}
                aria-describedby={maxErrorValidation ? 'lod-max-error-msg' : undefined}
                onChange={(e) => handleMaxErrorInputChange(e.target.value)}
                onBlur={handleMaxErrorBlur}
                className={`h-7 pr-5 pl-2 text-right font-mono text-[11px] tabular-nums bg-[hsl(var(--surface-1))] border-[var(--overlay-white-14)] ${
                  maxErrorValidation ? 'border-destructive focus-visible:ring-destructive' : ''
                }`}
              />
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono text-[hsl(var(--muted-foreground))]">
                %
              </span>
            </div>
          </div>
          {maxErrorValidation && (
            <p id="lod-max-error-msg" role="alert" className="text-[10px] leading-snug text-[hsl(var(--status-danger))]">
              {maxErrorValidation}
            </p>
          )}
        </div>

        {/* Optional Simplification Guards */}
        <div className="space-y-2.5 pt-2.5 border-t border-border">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <label htmlFor="lod-lock-boundary" className="text-xs font-medium text-[hsl(var(--foreground))]">
                  Lock open boundaries
                </label>
                <SimpleTooltip
                  side="top"
                  label="Prevents open silhouette edges and holes from tearing during decimation."
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Lock open boundaries help"
                    className="h-5 w-5 rounded-full text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  >
                    <HelpCircle className="w-3 h-3" />
                  </Button>
                </SimpleTooltip>
              </div>
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">Keeps border edges fixed</p>
            </div>
            <Switch
              id="lod-lock-boundary"
              checked={preserveBoundary}
              disabled={controlsDisabled}
              aria-label="Lock open boundaries"
              onCheckedChange={onPreserveBoundaryChange}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <label htmlFor="lod-protect-normals" className="text-xs font-medium text-[hsl(var(--foreground))]">
                  Protect sharp normals
                </label>
                <SimpleTooltip
                  side="top"
                  label="Weights vertex normal discontinuities higher so creases hold at lower poly counts."
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Protect sharp normals help"
                    className="h-5 w-5 rounded-full text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  >
                    <HelpCircle className="w-3 h-3" />
                  </Button>
                </SimpleTooltip>
              </div>
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">Preserves hard-surface edges</p>
            </div>
            <Switch
              id="lod-protect-normals"
              checked={protectSharpFeatures}
              disabled={controlsDisabled}
              aria-label="Protect sharp normals"
              onCheckedChange={onProtectSharpFeaturesChange}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <label htmlFor="lod-weight-uv-seams" className="text-xs font-medium text-[hsl(var(--foreground))]">
                  Weight UV seams
                </label>
                <SimpleTooltip
                  side="top"
                  label="Penalizes collapses across UV seams. UV coordinates remain preserved on all lower LODs."
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Weight UV seams help"
                    className="h-5 w-5 rounded-full text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                  >
                    <HelpCircle className="w-3 h-3" />
                  </Button>
                </SimpleTooltip>
              </div>
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">Reduces texture distortion</p>
            </div>
            <Switch
              id="lod-weight-uv-seams"
              checked={preserveUvSeams}
              disabled={controlsDisabled}
              aria-label="Weight UV seams"
              onCheckedChange={onPreserveUvSeamsChange}
            />
          </div>
        </div>

        {/* Locked Mandatory Preservation Notice */}
        <div className="rounded-lg border border-border bg-[hsl(var(--surface-2))] px-2.5 py-2 flex items-start gap-2">
          <Lock className="w-3.5 h-3.5 text-[hsl(var(--status-success))] flex-shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-[hsl(var(--foreground))]">
              Mandatory asset preservation
            </div>
            <p className="text-[10px] leading-snug text-[hsl(var(--muted-foreground))]">
              UV sets, materials, submesh boundaries, and node transforms stay locked on.
            </p>
          </div>
        </div>

        {/* Reset to Preset (settings only — never cancels/restarts jobs) */}
        <div className="pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={controlsDisabled}
            onClick={onResetToPreset}
            className="w-full h-8 text-xs font-medium gap-1.5 border-[var(--overlay-white-14)] bg-[hsl(var(--surface-1))] hover:bg-[hsl(var(--surface-2))]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset to preset</span>
          </Button>
        </div>
      </div>
    </AdvancedSettingsFlyout>
  );
};

LODAdvancedFlyout.displayName = 'LODAdvancedFlyout';
