"use client";
// Adapted from beui.dev/components/motion/pagination using project tokens.

import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useIsPresent,
  useReducedMotion,
} from "motion/react";
import {
  type ComponentPropsWithRef,
  type ReactNode,
  useId,
  useState,
} from "react";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const SPRING_LAYOUT = {
  type: "spring",
  stiffness: 360,
  damping: 32,
  mass: 0.6,
} as const;

type PaginationItem = number | "ellipsis-start" | "ellipsis-end";

export function paginationRange(
  page: number,
  totalPages: number,
  siblings = 1,
  boundaries = 1,
): PaginationItem[] {
  const range = (start: number, end: number) =>
    Array.from({ length: Math.max(0, end - start + 1) }, (_, idx) => start + idx);
  const slots = boundaries * 2 + siblings * 2 + 3;
  if (totalPages <= slots) return range(1, totalPages);

  const left = Math.max(page - siblings, boundaries);
  const right = Math.min(page + siblings, totalPages - boundaries);
  const showStart = left > boundaries + 2;
  const showEnd = right < totalPages - (boundaries + 1);

  if (!showStart && showEnd) {
    return [
      ...range(1, siblings * 2 + boundaries + 2),
      "ellipsis-end",
      ...range(totalPages - boundaries + 1, totalPages),
    ];
  }
  if (showStart && !showEnd) {
    return [
      ...range(1, boundaries),
      "ellipsis-start",
      ...range(totalPages - (boundaries + 1 + siblings * 2), totalPages),
    ];
  }
  return [
    ...range(1, boundaries),
    "ellipsis-start",
    ...range(left, right),
    "ellipsis-end",
    ...range(totalPages - boundaries + 1, totalPages),
  ];
}

function PresenceItem({
  children,
}: {
  children: (gate: {
    inert: boolean;
    style: { pointerEvents: "auto" | "none" };
  }) => ReactNode;
}) {
  const isPresent = useIsPresent();
  return (
    <>
      {children({
        inert: !isPresent,
        style: { pointerEvents: isPresent ? "auto" : "none" },
      })}
    </>
  );
}

export interface PaginationProps
  extends Omit<ComponentPropsWithRef<"nav">, "onChange" | "children"> {
  totalPages: number;
  page?: number;
  defaultPage?: number;
  onPageChange?: (page: number) => void;
  siblings?: number;
  boundaries?: number;
  jump?: number;
  compact?: boolean;
}

export function Pagination({
  totalPages,
  page,
  defaultPage = 1,
  onPageChange,
  siblings = 1,
  boundaries = 1,
  jump = 5,
  compact = false,
  className,
  "aria-label": ariaLabel = "Pagination",
  ...props
}: PaginationProps) {
  const id = useId();
  const reduce = useReducedMotion() ?? false;
  const total = Math.max(1, Math.floor(totalPages));
  const clamp = (value: number) => Math.min(total, Math.max(1, Math.round(value)));
  const [internal, setInternal] = useState(() => clamp(defaultPage));
  const current = clamp(page ?? internal);

  const go = (next: number) => {
    const target = clamp(next);
    if (target === current) return;
    if (page === undefined) setInternal(target);
    onPageChange?.(target);
  };

  const controlBase = cn(
    "relative inline-flex items-center justify-center rounded-full tabular-nums outline-none transition-[color,background-color,transform] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.94] motion-reduce:active:scale-100 cursor-pointer",
    compact ? "h-6 min-w-6 px-1.5 text-[11px]" : "h-8 min-w-8 px-2 text-sm",
  );

  const items = paginationRange(current, total, siblings, boundaries);
  const fade = { duration: reduce ? 0.12 : 0.16, ease: EASE_OUT };

  return (
    <nav {...props} aria-label={ariaLabel} className={cn("flex", className)}>
      <LayoutGroup id={id}>
        <ul className="relative flex items-center gap-0.5">
          <li>
            <button
              type="button"
              aria-label="Previous page"
              disabled={current === 1}
              onClick={() => go(current - 1)}
              className={cn(
                controlBase,
                "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] disabled:pointer-events-none disabled:opacity-35",
              )}
            >
              <ChevronLeft
                aria-hidden="true"
                className={compact ? "size-3.5" : "size-4"}
              />
            </button>
          </li>

          <AnimatePresence mode="popLayout" initial={false}>
            {items.map((item) => {
              if (typeof item !== "number") {
                const back = item === "ellipsis-start";
                const Chevrons = back ? ChevronsLeft : ChevronsRight;
                return (
                  <motion.li
                    key={item}
                    layout={reduce ? false : "position"}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0, transition: fade }}
                    transition={{ layout: SPRING_LAYOUT, opacity: fade }}
                  >
                    <PresenceItem>
                      {(gate) => (
                        <button
                          type="button"
                          {...gate}
                          aria-label={
                            back ? `Back ${jump} pages` : `Forward ${jump} pages`
                          }
                          onClick={() => go(current + (back ? -jump : jump))}
                          className={cn(
                            controlBase,
                            "group text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className="transition-[opacity,transform] duration-150 ease-out group-hover:scale-75 group-hover:opacity-0 group-focus-visible:scale-75 group-focus-visible:opacity-0 motion-reduce:transform-none"
                          >
                            …
                          </span>
                          <Chevrons
                            aria-hidden="true"
                            className={cn(
                              "absolute scale-75 opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover:scale-100 group-hover:opacity-100 group-focus-visible:scale-100 group-focus-visible:opacity-100 motion-reduce:transform-none",
                              compact ? "size-3.5" : "size-4",
                            )}
                          />
                        </button>
                      )}
                    </PresenceItem>
                  </motion.li>
                );
              }

              const isCurrent = item === current;
              return (
                <motion.li
                  key={item}
                  layout={reduce ? false : "position"}
                  initial={{ opacity: 0, scale: reduce ? 1 : 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: reduce ? 1 : 0.8, transition: fade }}
                  transition={{
                    layout: SPRING_LAYOUT,
                    opacity: fade,
                    scale: SPRING_LAYOUT,
                  }}
                >
                  <PresenceItem>
                    {(gate) => (
                      <button
                        type="button"
                        {...gate}
                        aria-label={`Page ${item}`}
                        aria-current={isCurrent ? "page" : undefined}
                        onClick={() => go(item)}
                        className={cn(
                          controlBase,
                          isCurrent
                            ? "font-bold text-[hsl(var(--primary-foreground))]"
                            : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--surface-2))] hover:text-[hsl(var(--foreground))]",
                        )}
                      >
                        {isCurrent ? (
                          <motion.span
                            aria-hidden="true"
                            layoutId={reduce ? undefined : `${id}-current`}
                            transition={SPRING_LAYOUT}
                            className="absolute inset-0 rounded-full bg-[hsl(var(--primary))]"
                          />
                        ) : null}
                        <span className="relative">{item}</span>
                      </button>
                    )}
                  </PresenceItem>
                </motion.li>
              );
            })}
          </AnimatePresence>

          <li>
            <button
              type="button"
              aria-label="Next page"
              disabled={current === total}
              onClick={() => go(current + 1)}
              className={cn(
                controlBase,
                "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] disabled:pointer-events-none disabled:opacity-35",
              )}
            >
              <ChevronRight
                aria-hidden="true"
                className={compact ? "size-3.5" : "size-4"}
              />
            </button>
          </li>
        </ul>
      </LayoutGroup>
    </nav>
  );
}
