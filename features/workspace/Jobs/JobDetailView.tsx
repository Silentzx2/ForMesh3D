'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  useWorkspaceAssets,
  useWorkspaceExecution,
  useWorkspaceTool,
  useWorkspaceGenerationSettings,
} from '../store/WorkspaceContext';
import { useUIStore } from '@/stores/useUIStore';
import { getApiClient } from '@/services/apiClient';
import { toast } from "@/components/motion/animated-toast-stack";
import dynamic from 'next/dynamic';
import { getJobPresentation } from '../lib/jobPresentation';
import { Skeleton } from '@/components/ui/skeleton';
import { ActionSwapBlurIcon } from '@/components/motion/action-swap-blur';


import { HugeiconsIcon } from '@hugeicons/react';
import { ActivityIcon, AlertCircle, Box, CameraIcon, CheckIcon, CheckmarkCircle02Icon, Copy, LayersIcon, RefreshCw, SparklesIcon, StopCircleIcon, Trash2 } from '@hugeicons/core-free-icons';
const MeshViewer = dynamic(() => import('../Viewport/MeshViewer').then(mod => mod.MeshViewer), {
  ssr: false,
  loading: () => <div className="w-full h-full bg-[hsl(var(--surface-0))] animate-pulse flex items-center justify-center text-xs text-[hsl(var(--muted-foreground))]">Loading 3D Output...</div>
});

interface JobDetailViewProps {
  jobId?: string;
  onBack?: () => void;
}

interface RealJobItem {
  id: string;
  job_id?: string;
  status: string;
  feature?: string;
  model_preference?: string;
  progress?: number;
  stage?: string;
  created_at?: string;
  completed_at?: string;
  error?: string;
  error_message?: string;
  result?: any;
  inputs?: any;
  parameters?: any;
  engine?: string;
  operation_id?: string;
  operation_type?: string;
  logs?: { stage?: string; progress?: number | null; message: string; level: string; timestamp: string; kind?: string; elapsed_ms?: number | null }[];
  productionStatus?: string;
}

export const JobDetailView: React.FC<JobDetailViewProps> = ({ jobId: propJobId, onBack }) => {
  const { currentAsset, setCurrentAsset, assets } = useWorkspaceAssets();
  const { activeTask } = useWorkspaceExecution();
  const { navigateToTool } = useWorkspaceTool();
  const { setGenerationSettings, setRemeshSettings, setTextureSettings } = useWorkspaceGenerationSettings();

  const [jobsList, setJobsList] = useState<RealJobItem[]>([]);
  const [isJobsListLoading, setIsJobsListLoading] = useState(true);
  const [selectedJobId, setSelectedJobId] = useState<string>(propJobId || activeTask?.id || '');
  const [selectedJob, setSelectedJob] = useState<RealJobItem | null>(null);
  const [loading, setLoading] = useState(false);
  const [listFilter, setListFilter] = useState<'all' | 'running' | 'completed' | 'failed'>('all');
  const [copiedId, setCopiedId] = useState(false);
  const [isRawJsonOpen, setIsRawJsonOpen] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [retryingPostprocess, setRetryingPostprocess] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clean up copy timeout on unmount
  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  // 1. Fetch real jobs list from backend
  const fetchJobs = useCallback(async () => {
    try {
      const client = getApiClient();
      const res = await client.getJobsHistory({ limit: 50 });
      const jobs = (res?.jobs || []).map((j: any) => ({
        id: j.job_id || j.id,
        feature: j.feature || j.operation_type,
        engine: j.engine,
        ...j,
      }));
      setJobsList(jobs);
      if (!selectedJobId && jobs.length > 0) {
        setSelectedJobId(jobs[0].id);
      }
    } catch (err) {
      console.warn('Could not fetch jobs history:', err);
    } finally {
      setIsJobsListLoading(false);
    }
  }, [selectedJobId]);

  const hasRunningJobs = jobsList.some((job) => ['processing', 'running', 'queued'].includes(job.status));
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchJobs();
    };
    void fetchJobs();
    const interval = setInterval(refresh, hasRunningJobs ? 15000 : 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [fetchJobs, hasRunningJobs]);

  // 2. Fetch specific selected job details
  const fetchSelectedJobDetails = useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    try {
      const client = getApiClient();
      const res = await client.getJobStatus(id);
      if (res) {
        setSelectedJob({
          id,
          status: res.status,
          progress: Math.max(0, Math.min(100, Number((res as any).progress ?? 0) <= 1 ? Number((res as any).progress ?? 0) * 100 : Number((res as any).progress ?? 0))),
          stage: (res as any).stage || (res as any).message || res.status,
          feature: (res as any).feature || (res as any).operation_type || (res as any).type,
          engine: (res as any).engine,
          operation_id: (res as any).operation_id,
          operation_type: (res as any).operation_type,
          model_preference: (res as any).model_preference || (res as any).model,
          created_at: (res as any).created_at,
          completed_at: (res as any).completed_at,
          error: (res as any).error || (res as any).error_message,
          result: res.result,
          inputs: (res as any).inputs,
          parameters: (res as any).parameters || (res as any).inputs?.model_parameters,
          logs: (res as any).logs || (res as any).metadata?.logs || [],
          productionStatus: (res as any).production_status || (res as any).productionStatus ||
            (res.result as any)?.production_status || (res.result as any)?.productionStatus,
        });
      }
    } catch (err) {
      console.warn(`Could not fetch details for job ${id}:`, err);
    } finally {
      setLoading(false);
    }
  }, []);

  const resolvedProductionStatus: string | undefined = selectedJob?.productionStatus;
  const jobStatus: 'idle' | 'running' | 'completed' | 'failed' = selectedJob?.status === 'failed' || (resolvedProductionStatus === 'failed')
    ? 'failed'
    : selectedJob?.status === 'processing' || selectedJob?.status === 'running' || selectedJob?.status === 'queued' || resolvedProductionStatus === 'processing' || resolvedProductionStatus === 'running'
      ? 'running'
      : selectedJob?.status === 'completed' || resolvedProductionStatus === 'completed'
        ? 'completed'
        : 'idle';
  useEffect(() => {
    if (!selectedJobId) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchSelectedJobDetails(selectedJobId);
    };
    void fetchSelectedJobDetails(selectedJobId);
    const interval = setInterval(refresh, jobStatus === 'running' ? 1200 : 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [selectedJobId, jobStatus, fetchSelectedJobDetails]);

  const handleCopyId = () => {
    if (!selectedJobId) return;
    navigator.clipboard.writeText(selectedJobId);
    setCopiedId(true);
    toast.success('Job ID copied to clipboard');
    if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    copyTimeoutRef.current = setTimeout(() => setCopiedId(false), 2000);
  };

  const handleCancelOrDeleteJob = async () => {
    if (!selectedJobId) return;
    try {
      if (jobStatus === 'running') {
        const res = await getApiClient().cancelGenerationJob(selectedJobId);
        if (res.cancelled) {
          toast.success('Generation cancelled');
          await fetchSelectedJobDetails(selectedJobId);
        } else {
          toast.info('Job is already running', { description: res.message });
        }
      } else {
        await getApiClient().deleteJob(selectedJobId);
        toast.success('Job deleted from history');
        await fetchJobs();
      }
    } catch (e: any) {
      toast.error(jobStatus === 'running' ? 'Failed to cancel job' : 'Failed to delete job', { description: e?.message });
    }
  };

  const handleRetryPostprocess = async () => {
    if (!selectedJobId || retryingPostprocess) return;
    setRetryingPostprocess(true);
    try {
      await getApiClient().retryPostprocess(selectedJobId);
      toast.success('Production processing restarted from the immutable master');
      await fetchSelectedJobDetails(selectedJobId);
      await fetchJobs();
    } catch (e: any) {
      toast.error('Failed to retry production processing', { description: e?.message });
    } finally {
      setRetryingPostprocess(false);
    }
  };

  const handleCloneAndEdit = () => {
    if (!selectedJob) return;
    const feat = String(selectedJob.feature || (selectedJob as any).type || '').toLowerCase();
    const params = (selectedJob.parameters || selectedJob.inputs || {}) as Record<string, any>;

    let targetTool: 'model' | 'remesh' | 'texture' | 'uv' | 'segment' | 'edit' | 'rigging' | 'animation' = 'model';
    if (feat.includes('remesh')) targetTool = 'remesh';
    else if (feat.includes('texture') || feat.includes('paint')) targetTool = 'texture';
    else if (feat.includes('uv')) targetTool = 'uv';
    else if (feat.includes('segment')) targetTool = 'segment';
    else if (feat.includes('edit')) targetTool = 'edit';
    else if (feat.includes('rig')) targetTool = 'rigging';
    else if (feat.includes('anim') || feat.includes('motion')) targetTool = 'animation';
    else targetTool = 'model';

    if (targetTool === 'model') {
      setGenerationSettings((prev) => ({
        ...prev,
        aiModel: selectedJob.model_preference || params.aiModel || prev.aiModel,
        seed: typeof params.seed === 'number' ? params.seed : (Number(params.seed) || prev.seed),
      }));
    } else if (targetTool === 'remesh') {
      setRemeshSettings((prev) => ({
        ...prev,
        targetPolycount: params.targetPolyCount || params.target_poly_count || prev.targetPolycount,
      }));
    } else if (targetTool === 'texture') {
      setTextureSettings((prev) => ({
        ...prev,
        prompt: params.prompt || prev.prompt,
        resolution: params.resolution || prev.resolution,
      }));
    }

    const sourceAssetId = params.source_asset_id || params.asset_id || (selectedJob as any).asset_id;
    if (sourceAssetId) {
      const match = assets.find((a) => a.id === sourceAssetId || a.fileId === sourceAssetId);
      if (match) setCurrentAsset(match);
    }

    useUIStore.getState().setClonedJobId(selectedJob.id);
    navigateToTool(targetTool);
    toast.success(`Cloned parameters into ${targetTool.toUpperCase()} tool`, {
      description: 'Original job and lineage preserved. Submit from tool panel to run a new job.',
    });
    if (onBack) onBack();
  };

  const handleLoadResultToViewport = () => {
    if (!selectedJob) return;
    const presentation = getJobPresentation(selectedJob);
    if (!presentation.outputUrl) return;
    const downloadUrl = presentation.outputUrl;
    setCurrentAsset({
      id: selectedJob.id,
      name: `${selectedJob.feature || 'Generated_Mesh'}_${selectedJob.id.slice(0, 6)}.glb`,
      category: 'mesh',
      thumbnail: '',
      meshType: 'custom',
      source: {
        viewUrl: downloadUrl,
        localUrl: downloadUrl,
        filename: `${selectedJob.feature || 'Generated_Mesh'}_${selectedJob.id.slice(0, 6)}.glb`,
        subfolder: '',
        type: 'model',
        fileId: `job-${selectedJob.id}`,
      },
    } as any);
    toast.success('Loaded job output into active viewport');
    if (onBack) onBack();
  };

  const filteredJobs = jobsList.filter((j) => {
    const matchesFilter =
      listFilter === 'all'
        ? true
        : listFilter === 'running'
        ? j.status === 'processing' || j.status === 'running' || j.status === 'queued'
        : j.status === listFilter;
    return matchesFilter;
  });

  const jobPresentation = selectedJob ? getJobPresentation(selectedJob) : null;

  return (
    <div id="job-detail-view" className="flex flex-col h-full w-full bg-[hsl(var(--surface-0))] text-white overflow-hidden select-none">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5 md:px-5 md:py-3 border-b border-border bg-[hsl(var(--surface-1))] flex-shrink-0">
        <div className="flex items-center gap-2 md:gap-3 min-w-0 flex-1">
          <div className="w-8 h-8 shrink-0 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
            <HugeiconsIcon icon={Box} size={16} className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h1 className="text-xs sm:text-sm font-bold text-white tracking-wide whitespace-nowrap">Jobs & Execution Pipeline</h1>
              {onBack && (
                <button
                  onClick={onBack}
                  className="text-[11px] sm:text-xs text-[hsl(var(--muted-foreground))] hover:text-white px-2 py-0.5 rounded bg-[hsl(var(--surface-2))] border border-border cursor-pointer whitespace-nowrap"
                >
                  ← Back to Workspace
                </button>
              )}
            </div>
            <p className="text-[10px] sm:text-[11px] text-[hsl(var(--muted-foreground))]">Real-time GPU queue, model execution telemetry & outputs</p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={fetchJobs}
            aria-label="Refresh jobs"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[hsl(var(--surface-2))] border border-border hover:border-border text-xs text-[hsl(var(--muted-foreground))] hover:text-white transition-colors cursor-pointer"
          >
            <HugeiconsIcon icon={RefreshCw} size={16} className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Main Content Layout: Left Queue Sidebar + Right Job Details */}
      <div className="flex-1 flex flex-col md:flex-row overflow-hidden min-h-0">
        {/* Left Jobs List Sidebar */}
        <div className="w-full md:w-80 max-h-[42%] md:max-h-none border-b md:border-b-0 md:border-r border-border bg-[hsl(var(--surface-1))]/50 flex flex-col flex-shrink-0">
          <div className="p-3 border-b border-border space-y-2">
            {/* Filter pills */}
            <div className="flex items-center gap-1">
              {(['all', 'running', 'completed', 'failed'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setListFilter(f)}
                  className={`flex-1 py-1 rounded text-[10px] font-bold capitalize transition-colors cursor-pointer ${
                    listFilter === f
                      ? 'bg-primary text-black font-extrabold'
                      : 'text-[hsl(var(--muted-foreground))] hover:text-white bg-[hsl(var(--surface-0))]'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          {/* List items */}
          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
            {isJobsListLoading ? (
              <div role="status" aria-label="Loading jobs" className="p-3 space-y-3">
                {Array.from({ length: 5 }, (_, index) => (
                  <div key={`job-skeleton-${index}`} className="space-y-2 border-b border-border pb-3">
                    <div className="flex items-center justify-between gap-3">
                      <Skeleton className="h-3 w-28 bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
                      <Skeleton className="h-3 w-14 rounded bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
                    </div>
                    <Skeleton className="h-2.5 w-2/3 bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
                    <Skeleton className="h-2 w-1/2 bg-[hsl(var(--surface-2))] motion-reduce:animate-none" />
                  </div>
                ))}
              </div>
            ) : filteredJobs.length === 0 ? (
              <div className="p-6 text-center text-xs text-[hsl(var(--muted-foreground))] space-y-1">
                <HugeiconsIcon icon={Box} size={16} className="w-6 h-6 text-[hsl(var(--muted-foreground))] mx-auto mb-2 opacity-50" />
                <p>No jobs found</p>
                <p className="text-[10px]">Generate a 3D model to see jobs here</p>
              </div>
            ) : (
              filteredJobs.map((j) => {
                const isSel = j.id === selectedJobId;
                const isRun = j.status === 'processing' || j.status === 'running' || j.status === 'queued';
                const isDone = j.status === 'completed';
                const isErr = j.status === 'failed';
                return (
                  <button
                    key={j.id}
                    onClick={() => setSelectedJobId(j.id)}
                    className={`cv-row w-full text-left p-3 transition-colors cursor-pointer flex flex-col gap-1 ${
                      isSel ? 'bg-primary/10 border-l-2 border-primary' : 'hover:bg-[hsl(var(--surface-1))]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-white truncate max-w-[170px]">
                        {j.id.slice(0, 12)}...
                      </span>
                      <span
                        className={`text-[9px] px-1.5 py-0.5 rounded font-bold uppercase tracking-wider ${
                          isDone
                            ? 'bg-[hsl(var(--status-success))]/20 text-[hsl(var(--status-success))]'
                            : isRun
                            ? 'bg-primary/20 text-primary animate-pulse'
                            : isErr
                            ? 'bg-[hsl(var(--status-danger))]/20 text-[hsl(var(--status-danger))]'
                            : 'bg-zinc-800 text-[hsl(var(--muted-foreground))]'
                        }`}
                      >
                        {j.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-[hsl(var(--muted-foreground))] truncate">
                      {j.feature || '3D Model Generation'}
                    </div>
                    <div className="text-[10px] text-[hsl(var(--muted-foreground))] flex items-center justify-between">
                      <span className="truncate">{j.model_preference || 'Standard'}</span>
                      {j.created_at && (
                        <span>{new Date(j.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Job Details View */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5">
          {!selectedJob ? (
            <div className="flex flex-col items-center justify-center h-full text-[hsl(var(--muted-foreground))] space-y-2">
              {loading ? (
                <>
                  <div className="skeleton-shimmer w-16 h-16 rounded-full mx-auto mb-2" />
                  <div className="skeleton-shimmer w-48 h-4 mx-4" />
                  <div className="skeleton-shimmer w-32 h-4 mx-4" />
                </>
              ) : (
                <>
                  <HugeiconsIcon icon={Box} size={16} className="w-10 h-10 stroke-[1.5] text-[hsl(var(--muted-foreground))]" />
                  <p className="text-xs">Select a job from the list to view its real parameters and output</p>
                </>
              )}
            </div>
          ) : (
            <div className="max-w-5xl mx-auto space-y-5">
              {/* Header Card */}
              <div className="rounded-xl bg-[hsl(var(--surface-1))] border border-border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs sm:text-sm font-bold font-mono text-white break-all">Job ID: {selectedJob.id}</span>
                        <button
                          type="button"
                          onClick={handleCopyId}
                          aria-label="Copy job ID to clipboard"
                          className="p-1 rounded text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] cursor-pointer"
                        >
                          <ActionSwapBlurIcon value={copiedId ? 'copied' : 'copy'}>
                            {copiedId ? <HugeiconsIcon icon={CheckIcon} size={16} className="w-3.5 h-3.5 text-[hsl(var(--status-success))]" /> : <HugeiconsIcon icon={Copy} size={16} className="w-3.5 h-3.5" />}
                          </ActionSwapBlurIcon>
                        </button>
                        <button
                          type="button"
                          onClick={() => window.dispatchEvent(new CustomEvent('takeViewportSnapshot'))}
                          aria-label="Take viewport snapshot of job"
                          className="p-1 rounded text-[hsl(var(--muted-foreground))] hover:text-white hover:bg-[hsl(var(--surface-2))] cursor-pointer"
                        >
                          <HugeiconsIcon icon={CameraIcon} size={16} className="w-3.5 h-3.5" />
                        </button>
                      </div>
                  <div className="text-xs text-[hsl(var(--muted-foreground))]">
                    Operation: <span className="text-white font-medium">{selectedJob.feature || '3D Mesh Synthesis'}</span> • Engine: <span className="text-primary font-medium">{selectedJob.model_preference || 'Auto'}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${
                      jobStatus === 'completed'
                        ? 'bg-[hsl(var(--status-success))]/20 text-[hsl(var(--status-success))] border border-[hsl(var(--status-success))]/30'
                        : jobStatus === 'running'
                        ? 'bg-primary/20 text-primary border border-primary/30 animate-pulse'
                        : 'bg-[hsl(var(--status-danger))]/20 text-[hsl(var(--status-danger))] border border-[hsl(var(--status-danger))]/30'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${jobStatus === 'completed' ? 'bg-[hsl(var(--status-success))]' : jobStatus === 'running' ? 'bg-primary' : 'bg-rose-400'}`} />
                    {selectedJob.status}
                  </span>
                  {selectedJob.productionStatus && selectedJob.productionStatus !== 'processing' && (
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${
                        selectedJob.productionStatus === 'ready'
                          ? 'bg-[hsl(var(--status-success))]/20 text-[hsl(var(--status-success))] border border-[hsl(var(--status-success))]/30'
                          : selectedJob.productionStatus === 'degraded'
                          ? 'bg-[hsl(var(--status-warning))]/20 text-[hsl(var(--status-warning))] border border-[hsl(var(--status-warning))]/30'
                          : 'bg-[hsl(var(--status-danger))]/20 text-[hsl(var(--status-danger))] border border-[hsl(var(--status-danger))]/30'
                      }`}
                    >
                      <HugeiconsIcon
                        icon={selectedJob.productionStatus === 'ready' ? CheckmarkCircle02Icon : AlertCircle}
                        size={16}
                        className="w-3.5 h-3.5"
                      />
                      {selectedJob.productionStatus === 'ready'
                        ? 'Production Ready'
                        : selectedJob.productionStatus === 'degraded'
                        ? 'Production Degraded'
                        : 'Production Failed'}
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={handleCloneAndEdit}
                    aria-label="Clone & edit parameters"
                    className="p-1.5 rounded-lg bg-[hsl(var(--surface-0))] hover:bg-primary/20 text-[hsl(var(--muted-foreground))] hover:text-primary border border-border transition-colors cursor-pointer"
                  >
                    <HugeiconsIcon icon={Copy} size={16} className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={handleCancelOrDeleteJob}
                    aria-label={jobStatus === 'running' ? 'Cancel Job' : 'Delete Job'}
                    className="p-1.5 rounded-lg bg-[hsl(var(--surface-0))] hover:bg-[hsl(var(--status-danger))]/20 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--status-danger))] border border-border transition-colors cursor-pointer"
                  >
                    {jobStatus === 'running' ? <HugeiconsIcon icon={StopCircleIcon} size={16} className="w-4 h-4" /> : <HugeiconsIcon icon={Trash2} size={16} className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Progress & Error Diagnostics */}
              {jobStatus === 'running' && (
                <div className="rounded-xl bg-[hsl(var(--surface-1))] border border-border p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[hsl(var(--muted-foreground))] font-medium flex items-center gap-1.5">
                      <HugeiconsIcon icon={SparklesIcon} size={16} className="w-4 h-4 text-primary animate-pulse" />
                      <span>{selectedJob.stage || 'GPU Synthesis active...'}</span>
                    </span>
                    <span className="font-mono font-bold text-primary">{Math.round(selectedJob.progress || 0)}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-black/50 overflow-hidden border border-border">
                    <div
                      className="h-full bg-gradient-to-r from-amber-400 via-primary to-emerald-400 transition-[color,background-color,border-color,opacity,transform,box-shadow,width] duration-300 rounded-full"
                      style={{ width: `${Math.max(0, Math.min(100, selectedJob.progress || 0))}%` }}
                    />
                  </div>
                </div>
              )}

              {jobStatus === 'failed' && selectedJob.productionStatus !== 'failed' && (
                <div className="rounded-xl bg-[hsl(var(--status-danger))]/10 border border-[hsl(var(--status-danger))]/30 p-4 space-y-2">
                  <div className="flex items-center gap-2 text-[hsl(var(--status-danger))] font-bold text-xs">
                    <HugeiconsIcon icon={AlertCircle} size={16} className="w-4 h-4" />
                    <span>Generation Error Diagnostics</span>
                  </div>
                  <p className="text-xs text-[hsl(var(--status-danger))] font-mono bg-black/40 p-2.5 rounded-lg border border-[hsl(var(--status-danger))]/20 whitespace-pre-wrap">
                    {selectedJob.error || 'The worker encountered an unhandled exception during synthesis.'}
                  </p>
                </div>
              )}


              {/* Output Actions & Details Card */}
              {jobStatus === 'completed' && jobPresentation && (
                <div className={`rounded-xl p-4 flex flex-col sm:flex-row items-center justify-between gap-4 ${
                  jobPresentation.productionStatus === 'ready'
                    ? 'bg-[hsl(var(--status-success))]/10 border border-[hsl(var(--status-success))]/30'
                    : jobPresentation.productionStatus === 'failed'
                      ? 'bg-[hsl(var(--status-danger))]/10 border border-[hsl(var(--status-danger))]/30'
                      : 'bg-[hsl(var(--status-warning))]/10 border border-[hsl(var(--status-warning))]/30'
                }`}>
                  <div className="space-y-1 text-left w-full sm:w-auto">
                    <div className={`text-xs font-bold flex items-center gap-1.5 ${
                      jobPresentation.productionStatus === 'ready'
                        ? 'text-[hsl(var(--status-success))]'
                        : jobPresentation.productionStatus === 'failed'
                          ? 'text-[hsl(var(--status-danger))]'
                          : 'text-[hsl(var(--status-warning))]'
                    }`}>
                      <HugeiconsIcon
                        icon={jobPresentation.productionStatus === 'ready' ? CheckmarkCircle02Icon : AlertCircle}
                        size={16}
                        className="w-4 h-4"
                      />
                      <span>{jobPresentation.title}</span>
                    </div>
                    <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                      {jobPresentation.productionStatus === 'failed'
                        ? 'Inference completed, but production processing failed. Retry processing or inspect the job diagnostics.'
                        : jobPresentation.productionStatus === 'ready'
                          ? jobPresentation.outputUrl
                            ? 'The generated mesh is ready to load into the viewport.'
                            : 'Production completed, but no mesh output is currently available.'
                          : jobPresentation.productionStatus === 'degraded'
                            ? 'Inference completed; production artifacts may be incomplete.'
                            : 'Inference completed. Production readiness has not been reported.'}
                    </p>
                  </div>
                  {jobPresentation.outputUrl && (
                    <div className="w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={handleLoadResultToViewport}
                        className="w-full sm:w-auto px-4 py-2 rounded-xl bg-primary hover:brightness-105 text-black font-extrabold text-xs flex items-center justify-center gap-1.5 transition-[color,background-color,border-color,opacity,transform,box-shadow,width] cursor-pointer shadow-md"
                      >
                        <HugeiconsIcon icon={SparklesIcon} size={16} className="w-3.5 h-3.5" />
                        <span>Load into Viewport</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {jobPresentation?.canRetryPostprocess && (
                <div className="rounded-xl border border-[hsl(var(--status-warning))]/30 bg-[hsl(var(--status-warning))]/10 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="min-w-0 w-full sm:w-auto">
                    <div className="text-xs font-bold text-[hsl(var(--status-warning))]">
                      {jobPresentation.productionStatus === 'failed' ? 'Production processing failed' : 'Production retry available'}
                    </div>
                    <div className="text-[10px] text-[hsl(var(--status-warning))]/70 mt-0.5">The original inference output is preserved, so production processing can be retried without rerunning AI inference.</div>
                  </div>
                  <div className="w-full sm:w-auto flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <button type="button" onClick={() => void handleRetryPostprocess()} disabled={retryingPostprocess} className="w-full sm:w-auto inline-flex justify-center items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-[10px] font-bold text-black disabled:opacity-50 cursor-pointer">
                      <HugeiconsIcon icon={RefreshCw} size={16} className={retryingPostprocess ? 'animate-spin' : ''} />
                      {retryingPostprocess ? 'Retrying…' : 'Retry Production Processing'}
                    </button>
                    <button type="button" onClick={handleCloneAndEdit} className="w-full sm:w-auto inline-flex justify-center items-center gap-1.5 rounded-lg bg-[hsl(var(--surface-2))] hover:bg-[hsl(var(--surface-2))] border border-border px-3 py-2 text-[10px] font-bold text-white transition-colors cursor-pointer">
                      <HugeiconsIcon icon={Copy} size={14} className="w-3.5 h-3.5 text-primary" />
                      <span>Clone &amp; Edit</span>
                    </button>
                  </div>
                </div>
              )}


              {/* Two Column GridIcon: Parameters & Telemetry */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Parameters Card */}
                <div className="rounded-xl bg-[hsl(var(--surface-1))] border border-border p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs font-bold text-white">
                    <div className="flex items-center gap-2">
                      <HugeiconsIcon icon={LayersIcon} size={16} className="w-4 h-4 text-primary" />
                      <span>Job Parameters</span>
                    </div>
                    <button
                      onClick={() => setIsRawJsonOpen(!isRawJsonOpen)}
                      className="text-[10px] text-primary hover:underline font-mono cursor-pointer"
                    >
                      {isRawJsonOpen ? 'Table View' : 'Raw JSON'}
                    </button>
                  </div>

                  {isRawJsonOpen ? (
                    <pre className="p-3 rounded-lg bg-[hsl(var(--surface-0))] text-[10px] font-mono text-[hsl(var(--status-success))] overflow-x-auto border border-border max-h-56">
                      {JSON.stringify(selectedJob.parameters || selectedJob.inputs || {}, null, 2)}
                    </pre>
                  ) : (
                    <div className="space-y-1.5 text-[11px] divide-y divide-white/[0.04]">
                      <div className="flex justify-between py-1"><span className="text-[hsl(var(--muted-foreground))]">Created At</span><span className="font-mono text-white">{selectedJob.created_at ? new Date(selectedJob.created_at).toLocaleString() : 'N/A'}</span></div>
                      <div className="flex justify-between py-1"><span className="text-[hsl(var(--muted-foreground))]">Completed At</span><span className="font-mono text-white">{selectedJob.completed_at ? new Date(selectedJob.completed_at).toLocaleString() : 'In Progress'}</span></div>
                      
                      {selectedJob.parameters && typeof selectedJob.parameters === 'object' && Object.entries(selectedJob.parameters).slice(0, 6).map(([k, v]) => (
                        <div key={k} className="flex justify-between py-1">
                          <span className="text-[hsl(var(--muted-foreground))] truncate max-w-[140px]">{k}</span>
                          <span className="font-mono text-white truncate max-w-[180px]">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Input Asset & Telemetry */}
                <div className="rounded-xl bg-[hsl(var(--surface-1))] border border-border p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-white">
                    <HugeiconsIcon icon={ActivityIcon} size={16} className="w-4 h-4 text-primary" />
                    <span>Input Asset & Pipeline Details</span>
                  </div>

                  <div className="flex items-center gap-3 p-2.5 rounded-lg bg-[hsl(var(--surface-0))] border border-border">
                    <div className="relative w-12 h-12 rounded-lg bg-[hsl(var(--surface-2))] border border-border flex items-center justify-center overflow-hidden flex-shrink-0">
                      <HugeiconsIcon icon={Box} size={16} className="w-5 h-5 text-[hsl(var(--muted-foreground))]" />
                      <img
                        src={`/api/v1/system/jobs/${selectedJob.id}/input`}
                        alt="Input"
                        className="absolute inset-0 w-full h-full object-cover"
                        onError={(e) => {
                          (e.target as HTMLElement).style.display = 'none';
                        }}
                      />
                    </div>
                    <div className="min-w-0 flex-1 text-xs">
                      <div className="font-bold text-white truncate">Input Reference</div>
                      <div className="text-[10px] text-[hsl(var(--muted-foreground))] font-mono mt-0.5">
                        Status: <span className="text-[hsl(var(--status-success))]">{selectedJob.status}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-border space-y-1.5 text-[11px]">
                    <div className="flex justify-between"><span className="text-[hsl(var(--muted-foreground))]">Queue Mode</span><span className="font-mono text-white">Multi-Worker Async</span></div>
                    <div className="flex justify-between"><span className="text-[hsl(var(--muted-foreground))]">Engine Protocol</span><span className="font-mono text-white">{selectedJob.feature || 'Mesh Generation'}</span></div>
                    <div className="flex justify-between"><span className="text-[hsl(var(--muted-foreground))]">Target Pipeline</span><span className="font-mono text-white">{selectedJob.model_preference || 'Standard'}</span></div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
