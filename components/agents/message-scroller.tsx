"use client";
// Adapted from beui.dev/components/agents/message-scroller using project tokens (optimized, auto-hiding compact rail).

import { ArrowDown } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type ComponentPropsWithRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { SimpleTooltip } from "@/components/ui/simple-tooltip";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;

interface RailItem {
  id: string;
  label: string;
  description?: string;
  ariaLabel: string;
}

const PREVIEW_TITLE_LENGTH = 44;
const PREVIEW_DESCRIPTION_LENGTH = 76;
const RAIL_IDLE_HIDE_MS = 1200;

function truncateText(text: string, limit: number) {
  if (text.length <= limit) return text;
  const excerpt = text.slice(0, limit);
  const boundary = excerpt.lastIndexOf(" ");
  return `${excerpt.slice(0, boundary > limit * 0.65 ? boundary : limit).trim()}…`;
}

function getMessageText(message: HTMLElement) {
  const surface =
    message.querySelector<HTMLElement>('[data-slot="message-bubble-content"]') ??
    message.querySelector<HTMLElement>('[data-slot="message-content"]') ??
    message;
  return (surface.textContent ?? "").replace(/\s+/g, " ").trim();
}

function getMessagePreview(message: HTMLElement, assistantResponse?: HTMLElement) {
  const text = getMessageText(message);
  if (!text) return { label: "Message", description: undefined };

  if (text.length <= PREVIEW_TITLE_LENGTH) {
    const responseText = assistantResponse ? getMessageText(assistantResponse) : "";
    return {
      label: text,
      description: responseText
        ? truncateText(responseText, PREVIEW_DESCRIPTION_LENGTH)
        : undefined,
    };
  }

  const titleExcerpt = text.slice(0, PREVIEW_TITLE_LENGTH);
  const titleBoundary = titleExcerpt.lastIndexOf(" ");
  const titleEnd =
    titleBoundary > PREVIEW_TITLE_LENGTH * 0.65 ? titleBoundary : PREVIEW_TITLE_LENGTH;
  const label = `${text.slice(0, titleEnd).trim()}…`;
  const responseText = assistantResponse
    ? getMessageText(assistantResponse)
    : text.slice(titleEnd).trim();

  return {
    label,
    description: responseText
      ? truncateText(responseText, PREVIEW_DESCRIPTION_LENGTH)
      : undefined,
  };
}

export interface MessageScrollerProps extends ComponentPropsWithRef<"div"> {
  followOutput?: boolean;
  followThreshold?: number;
  navigation?: "rail";
  jumpButton?: boolean;
  busy?: boolean;
  viewportClassName?: string;
  contentClassName?: string;
}

export function MessageScroller({
  followOutput = true,
  followThreshold = 56,
  navigation = "rail",
  jumpButton = true,
  busy,
  viewportClassName,
  contentClassName,
  className,
  children,
  ...props
}: MessageScrollerProps) {
  const reduce = useReducedMotion() ?? false;
  const viewportRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(followOutput);
  const programmaticScrollRef = useRef(false);
  const scrollTimerRef = useRef<number | undefined>(undefined);
  const railHideTimerRef = useRef<number | undefined>(undefined);
  const frameRef = useRef<number | undefined>(undefined);
  const scrollRafRef = useRef<number | undefined>(undefined);
  const railFrameRef = useRef<number | undefined>(undefined);
  const railIdRef = useRef(new WeakMap<HTMLElement, string>());
  const railIdCounterRef = useRef(0);
  const railTargetsRef = useRef(new Map<string, HTMLElement>());
  const railPinnedRef = useRef(false);

  const [railItems, setRailItems] = useState<RailItem[]>([]);
  const [activeRailId, setActiveRailId] = useState("");
  const [hoveredRailId, setHoveredRailId] = useState<string | null>(null);
  const [railOverflowing, setRailOverflowing] = useState(false);
  const [isRailVisible, setIsRailVisible] = useState(false);
  const [atLiveEdge, setAtLiveEdge] = useState(true);

  const clearRailHideTimer = useCallback(() => {
    if (railHideTimerRef.current !== undefined) {
      window.clearTimeout(railHideTimerRef.current);
      railHideTimerRef.current = undefined;
    }
  }, []);

  const revealRailTemporarily = useCallback(() => {
    clearRailHideTimer();
    setIsRailVisible(true);
    if (!railPinnedRef.current) {
      railHideTimerRef.current = window.setTimeout(() => {
        if (!railPinnedRef.current) {
          setIsRailVisible(false);
          setHoveredRailId(null);
        }
      }, RAIL_IDLE_HIDE_MS);
    }
  }, [clearRailHideTimer]);

  const setFollowing = useCallback((next: boolean) => {
    if (followingRef.current === next) return;
    followingRef.current = next;
    setAtLiveEdge(next);
  }, []);

  const updateActiveRailItem = useCallback(() => {
    if (navigation !== "rail") return;
    const viewport = viewportRef.current;
    const targets = [...railTargetsRef.current.entries()];
    if (!viewport || targets.length === 0) return;

    if (viewport.scrollTop <= followThreshold) {
      const firstId = targets[0]?.[0] ?? "";
      setActiveRailId((curr) => (curr === firstId ? curr : firstId));
      return;
    }

    const distanceFromEnd =
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    if (distanceFromEnd <= followThreshold) {
      const lastId = targets.at(-1)?.[0] ?? "";
      setActiveRailId((curr) => (curr === lastId ? curr : lastId));
      return;
    }

    const viewportRect = viewport.getBoundingClientRect();
    const viewportCenter = viewportRect.top + viewportRect.height / 2;
    let nearestId = targets[0]?.[0] ?? "";
    let nearestDistance = Number.POSITIVE_INFINITY;

    for (const [id, element] of targets) {
      const rect = element.getBoundingClientRect();
      const distance = Math.abs(rect.top + rect.height / 2 - viewportCenter);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestId = id;
      }
    }

    setActiveRailId((curr) => (curr === nearestId ? curr : nearestId));
  }, [followThreshold, navigation]);

  const syncRailItems = useCallback(() => {
    if (navigation !== "rail") return;
    const content = contentRef.current;
    const viewport = viewportRef.current;
    if (!content || !viewport) return;

    const messages = Array.from(
      content.querySelectorAll<HTMLElement>('[data-slot="message"]'),
    );
    const targets = new Map<string, HTMLElement>();
    const nextItems = messages.map((message, index) => {
      let id = railIdRef.current.get(message);
      if (!id) {
        railIdCounterRef.current += 1;
        id = `msg-rail-${railIdCounterRef.current}`;
        railIdRef.current.set(message, id);
      }
      targets.set(id, message);
      const sender = message.dataset.from ?? "conversation";
      const assistantResponse =
        sender === "user"
          ? messages.slice(index + 1).find((c) => c.dataset.from === "assistant")
          : undefined;
      const preview = getMessagePreview(message, assistantResponse);

      return {
        id,
        label: preview.label,
        description: preview.description,
        ariaLabel: `Go to ${sender} message ${index + 1} of ${messages.length}`,
      };
    });

    railTargetsRef.current = targets;
    setRailItems((curr) => {
      const unchanged =
        curr.length === nextItems.length &&
        curr.every(
          (item, i) =>
            item.id === nextItems[i]?.id &&
            item.label === nextItems[i]?.label &&
            item.description === nextItems[i]?.description,
        );
      return unchanged ? curr : nextItems;
    });
    setRailOverflowing(
      viewport.scrollHeight > viewport.clientHeight + 2 && messages.length > 1,
    );
  }, [navigation]);

  const scheduleRailSync = useCallback(() => {
    if (navigation !== "rail") return;
    if (railFrameRef.current) cancelAnimationFrame(railFrameRef.current);
    railFrameRef.current = requestAnimationFrame(() => {
      syncRailItems();
      updateActiveRailItem();
    });
  }, [navigation, syncRailItems, updateActiveRailItem]);

  const releaseAfterScroll = useCallback((viewport: HTMLElement, behavior: ScrollBehavior) => {
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    const release = () => {
      programmaticScrollRef.current = false;
      viewport.removeEventListener("scrollend", release);
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    };
    if (behavior !== "smooth") {
      scrollTimerRef.current = window.setTimeout(release, 0);
      return;
    }
    const hasScrollEnd = "onscrollend" in window;
    if (hasScrollEnd) viewport.addEventListener("scrollend", release);
    scrollTimerRef.current = window.setTimeout(release, hasScrollEnd ? 1200 : 320);
  }, []);

  const scrollToEnd = useCallback(
    (behavior: ScrollBehavior) => {
      const viewport = viewportRef.current;
      if (!viewport) return;
      programmaticScrollRef.current = true;
      viewport.scrollTo({ top: viewport.scrollHeight, behavior });
      releaseAfterScroll(viewport, behavior);
    },
    [releaseAfterScroll],
  );

  const handleScroll = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    if (!programmaticScrollRef.current) {
      revealRailTemporarily();
    }
    if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      const distance = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      if (!programmaticScrollRef.current) {
        setFollowing(distance <= followThreshold);
      }
      updateActiveRailItem();
    });
  }, [followThreshold, revealRailTemporarily, setFollowing, updateActiveRailItem]);

  useLayoutEffect(() => {
    followingRef.current = followOutput;
    if (!followOutput) return;
    frameRef.current = requestAnimationFrame(() => scrollToEnd("auto"));
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, [followOutput, scrollToEnd]);

  // Sync rail only when message children change or container resizes (not on every text tick)
  useEffect(() => {
    const content = contentRef.current;
    const viewport = viewportRef.current;
    if (!content || !viewport) return;

    scheduleRailSync();

    const mutObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            scheduleRailSync();
            if (followOutput && followingRef.current) {
              scrollToEnd(reduce ? "auto" : "smooth");
            }
          })
        : null;
    mutObserver?.observe(content, { childList: true, subtree: true });

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleRailSync)
        : null;
    resizeObserver?.observe(viewport);

    return () => {
      mutObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [followOutput, reduce, scheduleRailSync, scrollToEnd]);

  useEffect(
    () => () => {
      clearRailHideTimer();
      if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
      if (railFrameRef.current) cancelAnimationFrame(railFrameRef.current);
    },
    [clearRailHideTimer],
  );

  const scrollToRailItem = useCallback(
    (item: RailItem) => {
      const viewport = viewportRef.current;
      const target = railTargetsRef.current.get(item.id);
      if (!viewport || !target) return;

      const isLast = railItems.at(-1)?.id === item.id;
      setActiveRailId(item.id);
      if (isLast) {
        setFollowing(true);
        scrollToEnd(reduce ? "auto" : "smooth");
        return;
      }

      setFollowing(false);
      programmaticScrollRef.current = true;
      const viewportRect = viewport.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const top =
        viewport.scrollTop +
        targetRect.top -
        viewportRect.top -
        (viewport.clientHeight - targetRect.height) / 2;
      const behavior = reduce ? "auto" : "smooth";
      viewport.scrollTo({ top, behavior });
      releaseAfterScroll(viewport, behavior);
    },
    [railItems, reduce, releaseAfterScroll, scrollToEnd, setFollowing],
  );

  const highlightedId = hoveredRailId ?? activeRailId;
  const highlightedIndex = railItems.findIndex((i) => i.id === highlightedId);
  const hoveredItem = hoveredRailId
    ? railItems.find((i) => i.id === hoveredRailId)
    : undefined;
  const showJump = jumpButton && followOutput && !atLiveEdge;

  return (
    <div
      data-slot="message-scroller"
      className={cn("relative min-h-0 flex-1 overflow-hidden", className)}
      {...props}
    >
      <section
        ref={viewportRef}
        aria-label="Conversation"
        onScroll={handleScroll}
        onWheel={() => {
          programmaticScrollRef.current = false;
          revealRailTemporarily();
        }}
        onTouchStart={() => {
          programmaticScrollRef.current = false;
          revealRailTemporarily();
        }}
        className={cn(
          "no-scrollbar h-full overflow-y-auto overscroll-contain outline-none [overflow-anchor:none]",
          viewportClassName,
        )}
      >
        <div
          ref={contentRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          aria-busy={busy}
          className={contentClassName}
        >
          {children}
        </div>
      </section>

      {/* Compact auto-hiding tick-mark rail on the right edge */}
      {navigation === "rail" && railOverflowing && (
        <nav
          aria-label="Message navigation"
          onPointerEnter={() => {
            railPinnedRef.current = true;
            clearRailHideTimer();
            setIsRailVisible(true);
          }}
          onPointerLeave={() => {
            railPinnedRef.current = false;
            setHoveredRailId(null);
            revealRailTemporarily();
          }}
          onFocus={() => {
            railPinnedRef.current = true;
            clearRailHideTimer();
            setIsRailVisible(true);
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              railPinnedRef.current = false;
              setHoveredRailId(null);
              revealRailTemporarily();
            }
          }}
          className={cn(
            "absolute inset-y-4 right-1 z-20 flex w-4 flex-col items-end justify-center gap-0.5 transition-opacity duration-200 motion-reduce:transition-none",
            isRailVisible ? "opacity-100" : "opacity-0 pointer-events-none",
          )}
        >
          {railItems.map((item, idx) => {
            const isHighlighted = item.id === highlightedId;
            const dist =
              highlightedIndex < 0
                ? Number.POSITIVE_INFINITY
                : Math.abs(idx - highlightedIndex);
            const scaleX = isHighlighted ? 1 : dist === 1 ? 0.65 : dist === 2 ? 0.42 : 0.25;

            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.ariaLabel}
                aria-current={item.id === activeRailId ? "location" : undefined}
                onPointerEnter={() => setHoveredRailId(item.id)}
                onFocus={() => setHoveredRailId(item.id)}
                onClick={() => scrollToRailItem(item)}
                className="flex h-2 w-4 items-center justify-end outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  style={{ transform: `scaleX(${scaleX})` }}
                  className={cn(
                    "block h-[1.5px] w-2.5 origin-right rounded-full transition-[transform,background-color] duration-150 ease-out motion-reduce:transition-none",
                    isHighlighted
                      ? "bg-[hsl(var(--brand-yellow))]"
                      : "bg-[hsl(var(--muted-foreground))]/55",
                  )}
                />
              </button>
            );
          })}
        </nav>
      )}

      {/* Compact preview card beside hovered tick */}
      <AnimatePresence>
        {hoveredItem && railOverflowing && isRailVisible && (
          <motion.div
            key="rail-preview"
            aria-hidden="true"
            initial={reduce ? { opacity: 0 } : { opacity: 0, x: 4 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, x: 4 }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            className="pointer-events-none absolute right-6 top-1/2 z-30 w-48 -translate-y-1/2 rounded-xl border border-border bg-[hsl(var(--surface-1))] p-2 shadow-xl"
          >
            <p className="line-clamp-1 text-[11px] font-medium text-[hsl(var(--foreground))]">
              {hoveredItem.label}
            </p>
            {hoveredItem.description && (
              <p className="mt-0.5 line-clamp-2 text-[10px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                {hoveredItem.description}
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Jump to latest button */}
      <AnimatePresence>
        {showJump && (
          <motion.div
            key="jump"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.16, ease: EASE_OUT }}
            className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center"
          >
            <SimpleTooltip label="Jump to latest" side="top">
              <button
                type="button"
                onClick={() => {
                  setFollowing(true);
                  scrollToEnd(reduce ? "auto" : "smooth");
                }}
                aria-label="Jump to latest"
                className="pointer-events-auto inline-flex size-8 items-center justify-center rounded-full border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--muted-foreground))] shadow-lg transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              >
                <ArrowDown aria-hidden="true" className="size-4" />
              </button>
            </SimpleTooltip>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
