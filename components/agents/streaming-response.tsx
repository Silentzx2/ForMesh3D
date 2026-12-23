"use client";
// beui.dev/components/agents/streaming-response

import {
  Check,
  Copy,
  RotateCcw,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useCallback, useId, useState } from "react";
import { IconSwap as ActionIcon } from "@/components/agents/icon-swap";
import { SimpleTooltip } from "@/components/ui/simple-tooltip";
const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const SPRING_PRESS = { type: "spring", stiffness: 500, damping: 30, mass: 0.6 } as const;
const SPRING_SWAP = { type: "spring", stiffness: 460, damping: 30, mass: 0.55 } as const;
import { useCopy } from "@/lib/hooks/use-copy";
import { cn } from "@/lib/utils";

export type StreamingResponseStatus = "streaming" | "complete" | "error";
export type StreamingResponseFeedback = "up" | "down" | null;

/** English defaults. Override per instance with `labels`, or app-wide with `LocaleProvider`. */
export const streamingResponseMessages = {
  copy: "Copy response",
  copied: "Copied",
  retry: "Retry response",
  helpful: "Helpful",
  notHelpful: "Not helpful",
  source: "{count} source",
  sources: "{count} sources",
};

export type StreamingResponseMessages = typeof streamingResponseMessages;

export interface StreamingResponseProps {
  /** Rendered response content. Pass plain text or the output of a Markdown renderer. */
  children: ReactNode;
  /** Stream state; actions appear once it leaves "streaming". Default: "streaming" */
  status?: StreamingResponseStatus;
  /** Plain-text value copied by the built-in copy action. */
  copyText?: string;
  /** Overrides the built-in clipboard action. */
  onCopy?: () => void | Promise<void>;
  /** Called when the retry action is pressed. The action shows only when set. */
  onRetry?: () => void;
  /** Optional sources shown as a compact footer disclosure after streaming. */
  /** Whether the sources list is expanded, for controlled use. */
  sourcesOpen?: boolean;
  /** Whether the sources list starts expanded when uncontrolled. Default: false */
  defaultSourcesOpen?: boolean;
  /** Called with the next state when the sources list expands or collapses. */
  onSourcesOpenChange?: (open: boolean) => void;
  /** Prefix for source row ids that `Citation` markers link to. Generated when omitted. */
  sourceIdPrefix?: string;
  /** The thumbs up or down rating, for controlled use. */
  feedback?: StreamingResponseFeedback;
  /** The initial rating when uncontrolled. Default: null */
  defaultFeedback?: StreamingResponseFeedback;
  /** Called with the new rating, or `null` when it is toggled off. */
  onFeedbackChange?: (feedback: StreamingResponseFeedback) => void;
  /** Set false when a surrounding conversation log announces streamed text. */
  announce?: boolean;
  /** Hides the built-in completion actions without changing response status. */
  showActions?: boolean;
  /** Override any built-in string. `{count}` fills `source` (one) and `sources` (many). */
  labels?: Partial<StreamingResponseMessages>;
  /** Classes merged onto the root element. */
  className?: string;
  /** Classes merged onto the wrapper around the response content. */
  contentClassName?: string;
  /** Classes merged onto the row of completion actions. */
  actionsClassName?: string;
}

function ResponseAction({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  /** Set for toggle actions; exposed as `aria-pressed`. */
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;

  return (
    <SimpleTooltip label={label} side="top">
      <motion.button
        type="button"
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
        whileTap={reduce ? undefined : { scale: 0.95 }}
        transition={SPRING_PRESS}
        className={cn(
          // A foreground tint, not bg-muted: muted is the bubble colour, so a
          // muted hover would vanish inside a soft bubble.
          "grid size-7 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          active && "bg-foreground/[0.06] text-foreground",
        )}
      >
        {children}
      </motion.button>
    </SimpleTooltip>
  );
}

export function StreamingResponse({
  children,
  status = "streaming",
  copyText,
  onCopy,
  onRetry,
  sourcesOpen,
  defaultSourcesOpen = false,
  onSourcesOpenChange,
  sourceIdPrefix,
  feedback,
  defaultFeedback = null,
  onFeedbackChange,
  announce = true,
  showActions = true,
  labels,
  className,
  contentClassName,
  actionsClassName,
}: StreamingResponseProps) {
  const t = (key: keyof StreamingResponseMessages, values?: Record<string, string | number>) => {
    const template = labels?.[key] ?? streamingResponseMessages[key];
    if (!values) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
      const v = values[name];
      return v === undefined ? match : String(v);
    });
  };
  const reduce = useReducedMotion() ?? false;
  const baseId = useId();
  const { copied, copy: handleCopy } = useCopy({ text: copyText, onCopy });
  const [internalFeedback, setInternalFeedback] =
    useState<StreamingResponseFeedback>(defaultFeedback);
  const [internalSourcesOpen, setInternalSourcesOpen] =
    useState(defaultSourcesOpen);
  const currentFeedback = feedback ?? internalFeedback;
  const currentSourcesOpen = sourcesOpen ?? internalSourcesOpen;
  const streaming = status === "streaming";
  const complete = status === "complete";
  const canCopy = Boolean(copyText || onCopy);
  const hasSources = false;
  const shouldShowActions =
    showActions && !streaming && (canCopy || onRetry || complete || hasSources);
  const sourcesContentId = `${baseId}-sources`;
  const resolvedSourcePrefix =
    sourceIdPrefix ?? `response-source-${baseId.replace(/:/g, "")}`;

  const setFeedback = (next: Exclude<StreamingResponseFeedback, null>) => {
    const value = currentFeedback === next ? null : next;
    if (feedback === undefined) setInternalFeedback(value);
    onFeedbackChange?.(value);
  };

  const setSourcesOpen = useCallback(
    (next: boolean) => {
      if (sourcesOpen === undefined) setInternalSourcesOpen(next);
      onSourcesOpenChange?.(next);
    },
    [onSourcesOpenChange, sourcesOpen],
  );

  return (
    <div
      data-state={status}
      aria-busy={streaming}
      className={cn("w-full", className)}
    >
      <div
        aria-live={announce ? "polite" : "off"}
        className={cn(
          "text-sm leading-6 text-foreground/90 [&_a]:font-medium [&_a]:underline [&_a]:underline-offset-4 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em] [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-5 [&_p+p]:mt-3 [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/45 [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5",
          contentClassName,
        )}
      >
        {children}
      </div>

      <AnimatePresence initial={false}>
        {shouldShowActions ? (
          <motion.div
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0.12 : 0.22, ease: EASE_OUT }}
            className="mt-1.5 opacity-60 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100"
          >
            <div className={cn("flex items-center gap-0.5", actionsClassName)}>
              {canCopy ? (
                <ResponseAction
                  label={copied ? t("copied") : t("copy")}
                  onClick={handleCopy}
                >
                  <ActionIcon id={copied ? "copied" : "copy"}>
                    {copied ? (
                      <Check className="size-3.5" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                  </ActionIcon>
                </ResponseAction>
              ) : null}
              {onRetry ? (
                <ResponseAction label={t("retry")} onClick={onRetry}>
                  <RotateCcw className="size-3.5" />
                </ResponseAction>
              ) : null}
            </div>

            
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
