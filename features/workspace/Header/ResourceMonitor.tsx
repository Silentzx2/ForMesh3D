'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { motion } from 'motion/react';
import { HugeiconsIcon } from '@hugeicons/react';
import { GaugeIcon, RamMemoryIcon, CpuIcon, GpuIcon, SparklesIcon, ChevronDown, ChevronUp } from '@hugeicons/core-free-icons';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';

interface SystemResourceStats {
  cpu_percent: number;
  ram_used_gb: number;
  ram_total_gb: number;
  ram_percent: number;
  gpu_percent: number; // kept for backward compatibility (primary GPU load %)
  vram_used_gb: number; // kept for backward compatibility (primary GPU used GB)
  vram_total_gb: number; // kept for backward compatibility (primary GPU total GB)
  vram_percent: number; // kept for backward compatibility (primary GPU utilization %)
  gpu_name?: string; // kept for backward compatibility (primary GPU name)
  gpu_temp_c?: number; // kept for backward compatibility (primary GPU temp)
  timestamp: string;
  // New fields for multiple GPUs
  gpus?: Array<{
    id: number;
    name: string;
    memory_total_mb: number;
    memory_used_mb: number;
    memory_util: number; // 0-1
    load: number; // 0-1
    temperature?: number;
  }>;
  total_vram_used_gb?: number;
  total_vram_total_gb?: number;
  avg_vram_percent?: number;
}

export const ResourceMonitor: React.FC = () => {
  const [stats, setStats] = useState<SystemResourceStats | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const fetchStats = useCallback(async () => {
    if (inFlightRef.current) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    inFlightRef.current = true;
    try {
      setIsLoading(true);
      const response = await fetch('/api/v1/system/stats', {
        headers: { 'Accept': 'application/json' },
        cache: 'no-store',
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      setStats(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch');
    } finally {
      inFlightRef.current = false;
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStats();
    const interval = setInterval(fetchStats, 5000);
    return () => clearInterval(interval);
  }, [fetchStats]);

  const getStatusColor = (percent: number) => {
    if (percent >= 85) return {
      text: 'text-rose-400',
      bg: 'bg-rose-500',
      border: 'border-rose-500/30',
      fill: 'var(--metric-critical)'
    };
    if (percent >= 70) return {
      text: 'text-orange-400',
      bg: 'bg-orange-400',
      border: 'border-orange-400/30',
      fill: 'var(--metric-high)'
    };
    if (percent >= 45) return {
      text: 'text-amber-400',
      bg: 'bg-amber-400',
      border: 'border-amber-400/30',
      fill: 'var(--metric-medium)'
    };
    return {
      text: 'text-emerald-400',
      bg: 'bg-emerald-500',
      border: 'border-emerald-500/30',
      fill: 'var(--status-success)'
    };
  };

  const getColor = (percent: number) => getStatusColor(percent).text;

  const formatPercent = (val: number) => `${Math.round(val)}%`;
  const formatGB = (used: number | null | undefined, total: number | null | undefined) =>
    typeof used === 'number' && Number.isFinite(used) && typeof total === 'number' && Number.isFinite(total) && total > 0
      ? `${used.toFixed(1)}/${total.toFixed(1)} GB`
      : '—';

  useEffect(() => {
    const closeOther = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== 'resources') setIsExpanded(false);
    };
    window.addEventListener('workspace-header-popover-open', closeOther);
    return () => window.removeEventListener('workspace-header-popover-open', closeOther);
  }, []);
  // Outside click listener
  const containerRef = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isExpanded) return;
    const handleOutsideClick = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsExpanded(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [isExpanded]);

  if (!stats) {
    return (
      <SimpleTooltip label="System Resources" side="bottom">
        <div className="flex items-center gap-1 h-6 px-2 rounded-full bg-[hsl(var(--surface-0))] border border-border text-[hsl(var(--muted-foreground))]">
          <HugeiconsIcon icon={GaugeIcon} size={12} className="w-2.5 h-2.5" />
          <span className="font-mono text-[9px]">Loading...</span>
        </div>
      </SimpleTooltip>
    );
  }

  // Derive aggregate VRAM from per-GPU readings when aggregate fields are absent.
  const aggregateVram = stats.gpus && stats.gpus.length > 1 ? (() => {
    const derivedUsed = stats.gpus!.reduce((sum, gpu) => sum + (Number.isFinite(gpu.memory_used_mb) ? gpu.memory_used_mb : 0), 0) / 1024;
    const derivedTotal = stats.gpus!.reduce((sum, gpu) => sum + (Number.isFinite(gpu.memory_total_mb) ? gpu.memory_total_mb : 0), 0) / 1024;
    const used = typeof stats.total_vram_used_gb === 'number' && Number.isFinite(stats.total_vram_used_gb) ? stats.total_vram_used_gb : derivedUsed;
    const total = typeof stats.total_vram_total_gb === 'number' && Number.isFinite(stats.total_vram_total_gb) ? stats.total_vram_total_gb : derivedTotal;
    const percent = typeof stats.avg_vram_percent === 'number' && Number.isFinite(stats.avg_vram_percent)
      ? stats.avg_vram_percent : total > 0 ? (used / total) * 100 : null;
    return { used, total, percent };
  })() : null;
  const vramPercentToShow = typeof stats.avg_vram_percent === 'number' && Number.isFinite(stats.avg_vram_percent)
    ? stats.avg_vram_percent : stats.vram_percent;

  const metrics = [
    { id: 'gpu', label: 'GPU', value: vramPercentToShow, icon: GpuIcon },
    { id: 'ram', label: 'RAM', value: stats.ram_percent, icon: RamMemoryIcon },
    { id: 'cpu', label: 'CPU', value: stats.cpu_percent, icon: CpuIcon },
  ];

  const metricsSummaryText = metrics.map((m) => `${m.label} ${Math.round(m.value)}%`).join(' ');

  return (
    <div ref={containerRef} className="relative">
      {/* Collapsed View - vertical pipes with live load colors and percentages */}
      <SimpleTooltip label="System Telemetry (GPU / RAM / CPU) • Click to open details" side="bottom">
        <button
          type="button"
          onClick={() => { const nextOpen = !isExpanded; if (nextOpen) window.dispatchEvent(new CustomEvent('workspace-header-popover-open', { detail: 'resources' })); setIsExpanded(nextOpen); }}
          className={`group flex items-center gap-1.5 h-6 px-2 md:h-7 md:px-2.5 rounded-full bg-[hsl(var(--surface-2))] border transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            isExpanded ? 'border-primary/50 bg-[hsl(var(--surface-3))]' : 'border-[hsl(var(--border))] hover:border-border hover:bg-[hsl(var(--surface-3))]'
          }`}
          aria-label={`${metricsSummaryText} - ${isExpanded ? 'Collapse resource monitor' : 'Expand resource monitor'}`}
          aria-expanded={isExpanded}
        >
          {metrics.map((m) => {
            const status = getStatusColor(m.value);
            const clampedVal = Math.min(Math.max(m.value, 6), 100);
            return (
              <div key={m.id} className="flex items-center gap-0.5">
                {/* Vertical Pipe Bar */}
                <div className="relative w-1.5 h-3.5 bg-black/60 rounded-full overflow-hidden flex flex-col justify-end p-[1px] border border-border shadow-inner">
                  <div
                    className={`w-full rounded-full transition-[height,background-color] duration-500 ${status.bg}`}
                    style={{ height: `${clampedVal}%` }}
                  />
                </div>
                {/* Metric percentage & label */}
                <div className="flex flex-col leading-none text-left">
                  <span className="text-[7px] font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-tighter">
                    {m.label}
                  </span>
                  <span className={`font-mono text-[8px] font-bold ${status.text}`}>
                    {Math.round(m.value)}%
                  </span>
                </div>
              </div>
            );
          })}

          <HugeiconsIcon
            icon={isExpanded ? ChevronUp : ChevronDown}
            size={12}
            className={`w-2.5 h-2.5 md:w-3 md:h-3 text-[hsl(var(--muted-foreground))] transition-transform ml-0.5 ${isExpanded ? 'rotate-180 text-primary' : 'group-hover:text-[hsl(var(--foreground))]'}`}
          />
        </button>
      </SimpleTooltip>

      {/* Expanded Panel */}
      {isExpanded && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setIsExpanded(false)}
            aria-hidden="true"
          />

          {/* Panel */}
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="fixed right-2 md:right-4 top-[48px] z-50 w-[280px] bg-[hsl(var(--surface-1))] border border-border rounded-xl shadow-2xl overflow-hidden"
            role="region"
            aria-label="System resource details"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2.5 bg-[hsl(var(--surface-0))] border-b border-border">
              <div className="flex items-center gap-2">
                <HugeiconsIcon icon={SparklesIcon} size={16} className="w-3.5 h-3.5 text-primary" />
                <span className="font-bold text-xs text-white">System Resources</span>
                {isLoading && (
                  <span className="text-[9px] text-[hsl(var(--muted-foreground))] animate-pulse">Updating...</span>
                )}
              </div>
              <button
                onClick={() => setIsExpanded(false)}
                className="p-1 rounded-lg text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] transition-colors"
                aria-label="Close"
              >
                <HugeiconsIcon icon={ChevronDown} size={14} className="w-3.5 h-3.5 rotate-180" />
              </button>
            </div>

            {/* Content */}
            <div className="p-3 space-y-3">
              {/* VRAM - GPU Memory (show each GPU if multiple available) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <HugeiconsIcon icon={GpuIcon} size={16} className="w-3.5 h-3.5 text-[hsl(var(--primary))]" />
                    <span className="font-semibold text-[hsl(var(--foreground))] text-xs">VRAM (GPU Memory)</span>
                  </div>
                  <span className={`font-mono text-[11px] font-bold ${getColor(vramPercentToShow)}`}>
                    {formatPercent(vramPercentToShow)}
                  </span>
                </div>

                {stats.gpus && stats.gpus.length > 0 ? (
                  <>
                    {stats.gpus.map((gpu) => {
                      const utilPercent = gpu.memory_util * 100;
                      const status = getStatusColor(utilPercent);
                      return (
                        <div key={gpu.id} className="space-y-1.5 pt-2 border-t border-border first:pt-0 first:border-t-0">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1.5">
                              <HugeiconsIcon icon={GpuIcon} size={13} className="w-3 h-3 text-[hsl(var(--primary))]" />
                              <span className="font-medium text-[hsl(var(--foreground))] text-xs">GPU {gpu.id}: {gpu.name}</span>
                            </div>
                            <span className={`font-mono text-[10px] font-bold ${status.text}`}>
                              {formatPercent(utilPercent)}
                            </span>
                          </div>
                          <div className="w-full h-2 bg-black/40 border border-border rounded-full overflow-hidden p-[1px]">
                            <motion.div
                              initial={{ width: 0 }}
                              animate={{ width: `${Math.min(utilPercent, 100)}%` }}
                              transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                              className={`h-full rounded-full transition-colors duration-300 ${status.bg}`}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[9px] text-[hsl(var(--muted-foreground))]">
                            <span>{formatGB(gpu.memory_used_mb / 1024, gpu.memory_total_mb / 1024)}</span>
                            {gpu.temperature !== undefined && (
                              <span>Temp: {gpu.temperature}°C</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {stats.gpus.length > 1 && (
                      <div className="pt-2 border-t border-border space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[hsl(var(--foreground))] text-xs">Total VRAM</span>
                          <span className={`font-mono text-[10px] font-bold ${aggregateVram?.percent === null ? 'text-[hsl(var(--muted-foreground))]' : getColor(aggregateVram?.percent ?? 0)}`}>
                            {aggregateVram?.percent === null ? '—' : formatPercent(aggregateVram?.percent ?? 0)}
                          </span>
                        </div>
                        <div className="w-full h-2 bg-black/40 border border-border rounded-full overflow-hidden p-[1px]">
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${Math.min(aggregateVram?.percent ?? 0, 100)}%` }}
                            transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                            className={`h-full rounded-full transition-colors duration-300 ${aggregateVram?.percent === null ? 'bg-[hsl(var(--surface-4))]' : getStatusColor(aggregateVram?.percent ?? 0).bg}`}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[9px] text-[hsl(var(--muted-foreground))]">
                          <span>{formatGB(aggregateVram?.used, aggregateVram?.total)}</span>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    {/* Fallback to single GPU display */}
                    <div className="w-full h-2 bg-black/40 border border-border rounded-full overflow-hidden p-[1px]">
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${Math.min(stats.vram_percent, 100)}%` }}
                        transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                        className={`h-full rounded-full transition-colors duration-300 ${getStatusColor(stats.vram_percent).bg}`}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[9px] text-[hsl(var(--muted-foreground))]">
                      <span>{formatGB(stats.vram_used_gb, stats.vram_total_gb)}</span>
                      {stats.gpu_name && <span className="truncate max-w-[140px]">{stats.gpu_name}</span>}
                    </div>
                    {stats.gpu_temp_c && (
                      <div className="text-[9px] text-[hsl(var(--muted-foreground))]">
                        GPU Temp: {stats.gpu_temp_c}°C
                      </div>
                    )}
                  </>
                )}

                {stats.gpus && stats.gpus.length > 0 && stats.gpus[0].temperature !== undefined && (
                  <div className="pt-2 border-t border-border">
                    <div className="flex items-center justify-between text-[9px] text-[hsl(var(--muted-foreground))] mb-1">
                      <span>GPU Temperatures</span>
                    </div>
                    <div className="space-y-1">
                      {stats.gpus.map((gpu) => (
                        <div key={gpu.id} className="flex items-center justify-between">
                          <span className="text-xs text-[hsl(var(--muted-foreground))]">GPU {gpu.id}: {gpu.name}</span>
                          <span className="font-mono text-[9px] text-[hsl(var(--muted-foreground))]">{gpu.temperature}°C</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* RAM - System Memory */}
              <div className="space-y-1.5 pt-2 border-t border-border">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <HugeiconsIcon icon={RamMemoryIcon} size={16} className="w-3.5 h-3.5 text-[hsl(var(--status-success))]" />
                    <span className="font-semibold text-[hsl(var(--foreground))] text-xs">RAM (System Memory)</span>
                  </div>
                  <span className={`font-mono text-[11px] font-bold ${getColor(stats.ram_percent)}`}>
                    {formatPercent(stats.ram_percent)}
                  </span>
                </div>
                <div className="w-full h-2 bg-black/40 border border-border rounded-full overflow-hidden p-[1px]">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${Math.min(stats.ram_percent, 100)}%` }}
                    transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                    className={`h-full rounded-full transition-colors duration-300 ${getStatusColor(stats.ram_percent).bg}`}
                  />
                </div>
                <div className="flex items-center justify-between text-[9px] text-[hsl(var(--muted-foreground))]">
                  <span>{formatGB(stats.ram_used_gb, stats.ram_total_gb)}</span>
                </div>
              </div>

              {/* CPU */}
              <div className="space-y-1.5 pt-2 border-t border-border">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <HugeiconsIcon icon={CpuIcon} size={16} className="w-3.5 h-3.5 text-[hsl(var(--status-warning))]" />
                    <span className="font-semibold text-[hsl(var(--foreground))] text-xs">CPU Usage</span>
                  </div>
                  <span className={`font-mono text-[11px] font-bold ${getColor(stats.cpu_percent)}`}>
                    {formatPercent(stats.cpu_percent)}
                  </span>
                </div>
                <div className="w-full h-2 bg-black/40 border border-border rounded-full overflow-hidden p-[1px]">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${Math.min(stats.cpu_percent, 100)}%` }}
                    transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                    className={`h-full rounded-full transition-colors duration-300 ${getStatusColor(stats.cpu_percent).bg}`}
                  />
                </div>
              </div>

              {/* Refresh / Last Updated */}
              <div className="pt-2 border-t border-border flex items-center justify-between text-[9px] text-[hsl(var(--muted-foreground))]">
                <span>Updated: {new Date(stats.timestamp).toLocaleTimeString()}</span>
                <button
                  onClick={fetchStats}
                  disabled={isLoading}
                  className="flex items-center gap-1 text-primary hover:text-primary/70 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <HugeiconsIcon icon={SparklesIcon} size={12} className={`w-2.5 h-2.5 ${isLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {error && (
                <div className="p-2 rounded-lg bg-[hsl(var(--status-danger))]/15 border border-[hsl(var(--status-danger))]/30 text-[hsl(var(--status-danger))] text-[9px]">
                  Error: {error}
                </div>
              )}
            </div>
          </motion.div>
        </>
      )}
    </div>
  );
}
export default ResourceMonitor;