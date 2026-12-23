'use client';

import React, { useRef, useState, useCallback } from 'react';
import { SimpleTooltip } from '@/components/ui/simple-tooltip';

export interface UploadDropzoneProps {
  /** Icon component to display (e.g., ImageIcon, Box) */
  icon: React.ReactNode;
  /** Main title text */
  title: string;
  /** Title shown during drag-over */
  dragTitle: string;
  /** Hint text below title (optional) */
  hint?: string;
  /** Additional note text (optional, e.g., file size limit) */
  note?: string;
  /** Tip with tooltip (optional, e.g., lightbulb for image tips) */
  tip?: React.ReactNode;
  /** Accept attribute for the hidden file input */
  accept: string;
  /** Allow multiple files */
  multiple?: boolean;
  /** Disabled state */
  disabled?: boolean;
  /** Busy/uploading state */
  busy?: boolean;
  /** Upload progress (0-100) */
  progress?: number;
  /** Called with selected files */
  onFiles: (files: FileList) => void;
  /** Aria label for the dropzone */
  ariaLabel: string;
  /** Height of the dropzone (e.g., 'h-[185px]') */
  height?: string;
  /** Padding of the dropzone (e.g., 'p-2' or 'p-3') */
  padding?: string;
  /** Additional className */
  className?: string;
}

export const UploadDropzone: React.FC<UploadDropzoneProps> = ({
  icon,
  title,
  dragTitle,
  hint,
  note,
  tip,
  accept,
  multiple = false,
  disabled = false,
  busy = false,
  progress,
  onFiles,
  ariaLabel,
  height = 'h-[185px]',
  padding = 'p-3',
  className = '',
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isFocused, setIsFocused] = useState(false);

  const handleClick = useCallback(() => {
    if (!disabled && !busy) {
      fileInputRef.current?.click();
    }
  }, [disabled, busy]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if ((e.key === 'Enter' || e.key === ' ') && !disabled && !busy) {
      e.preventDefault();
      fileInputRef.current?.click();
    }
  }, [disabled, busy]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!disabled && !busy) setIsDragOver(true);
  }, [disabled, busy]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related)) {
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (!disabled && !busy && e.dataTransfer.files.length > 0) {
      onFiles(e.dataTransfer.files);
    }
  }, [disabled, busy, onFiles]);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      onFiles(files);
    }
    // Reset input value so the same file can be selected again
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [onFiles]);

  const handleFocus = useCallback(() => setIsFocused(true), []);
  const handleBlur = useCallback(() => setIsFocused(false), []);

  const isActive = isDragOver || isFocused;
  const isInteractive = !disabled && !busy;

  // Card background
  const cardBg = 'bg-[hsl(var(--surface-1))]';
  const cardBorder = 'border border-[hsl(var(--border))]';

  // Dropzone states - blue border + permanent soft blue glow, gray internal surface
  const dropzoneIdle = 'border border-dashed border-blue-500/50 bg-[hsl(var(--surface-1))] shadow-[0_0_14px_2px] shadow-blue-500/15';
  const dropzoneHover = 'border-blue-500 bg-[hsl(var(--surface-2))] shadow-[0_0_18px_3px] shadow-blue-500/25';
  const dropzoneActive = 'border-blue-400 bg-[hsl(var(--surface-2))] shadow-[0_0_22px_5px] shadow-blue-400/30';
  const dropzoneDisabled = 'opacity-50 cursor-not-allowed';

  // Icon chip
  const iconChip = 'w-9 h-9 rounded-lg bg-[hsl(var(--brand-yellow))] flex items-center justify-center transition-colors';
  const iconIdle = 'text-black';
  const iconHover = 'text-black';
  const iconActive = 'text-black';

  // Text states
  const titleIdle = 'text-[hsl(var(--foreground))]';
  const titleActive = 'text-[hsl(var(--foreground))]';
  const mutedText = 'text-[hsl(var(--muted-foreground))]';

  // Focus ring
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[hsl(var(--surface-1))]';

  return (
    <div className={`${cardBg} ${cardBorder} rounded-xl ${className}`}>
      <input
        ref={fileInputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        onChange={handleFileChange}
        disabled={disabled || busy}
        className="hidden"
        aria-hidden="true"
      />

      <div
        role="button"
        tabIndex={isInteractive ? 0 : -1}
        aria-label={ariaLabel}
        aria-disabled={disabled || busy}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onFocus={handleFocus}
        onBlur={handleBlur}
        className={`relative w-full ${height} ${padding} rounded-xl transition-colors flex flex-col items-center justify-between ${
          isDragOver ? dropzoneActive : isActive ? dropzoneHover : dropzoneIdle
        } ${disabled || busy ? dropzoneDisabled : 'cursor-pointer'} ${focusRing}`}
      >
        {/* Permanent blurred blue border outline */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-xl border border-blue-500/40 blur-[2px]"
        />

        {/* Top-right tip (e.g., lightbulb) */}
        {tip && (
          <div className="absolute top-2 right-2 z-10 pointer-events-none">
            <SimpleTooltip label="Tip">
              <span className="pointer-events-auto p-0.5 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--brand-yellow))] transition-colors">
                {tip}
              </span>
            </SimpleTooltip>
          </div>
        )}

        {/* Icon chip */}
        <div
          className={`${iconChip} mx-auto mb-3 ${
            isActive ? iconActive : isInteractive ? iconHover : iconIdle
          }`}
        >
          {icon}
        </div>

        {/* Title */}
        <p className={`text-center text-[13px] font-semibold tracking-tight mb-1 ${
          isActive ? titleActive : titleIdle
        }`}>
          {isDragOver ? dragTitle : title}
        </p>

        {/* Hint */}
        {hint && (
          <p className={`text-center text-[11px] font-medium ${mutedText} mb-1`}>
            {hint}
          </p>
        )}

        {/* Note */}
        {note && (
          <p className={`text-center text-[11px] font-medium ${mutedText}`}>
            {note}
          </p>
        )}

        {/* Progress indicator */}
        {busy && progress !== undefined && (
          <div className="mt-3 w-full h-1.5 rounded-full bg-[hsl(var(--surface-3))] overflow-hidden" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-[hsl(var(--brand-yellow))] transition-[width] duration-200 rounded-full" style={{ width: `${progress}%` }} />
          </div>
        )}
      </div>
    </div>
  );
}