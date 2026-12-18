"use client";
// Adapted from beui.dev/components/motion/alert (solid surface tokens, no translucent backgrounds)

import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from "lucide-react";
import { AnimatePresence, type HTMLMotionProps, motion, useIsPresent, useReducedMotion } from "motion/react";
import {
  type ComponentProps,
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const EASE_OUT_CSS = "cubic-bezier(0.16, 1, 0.3, 1)";
const SPRING_PRESS = { type: "spring", stiffness: 500, damping: 30, mass: 0.6 } as const;
const SPRING_LAYOUT = { type: "spring", stiffness: 360, damping: 32, mass: 0.6 } as const;

export type AlertVariant = "default" | "info" | "success" | "warning" | "destructive";

export type AlertState = {
  open: boolean;
  variant: AlertVariant;
  setOpen: (open: boolean) => void;
  dismiss: () => void;
};

const AlertContext = createContext<(AlertState & { reduce: boolean; dismissLabel: string }) | null>(null);

function useAlertContext(component: string) {
  const context = useContext(AlertContext);
  if (!context) throw new Error(`${component} must be used within <Alert>`);
  return context;
}

export function useAlert(): AlertState {
  return useAlertContext("useAlert");
}

// Solid opaque surfaces only (no translucent /5 backgrounds per workspace rules)
const VARIANT_CLASS: Record<AlertVariant, string> = {
  default: "border border-border bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))]",
  info: "border border-[hsl(var(--primary))]/40 bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))]",
  success: "border border-emerald-500/45 bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))]",
  warning: "border border-amber-500/45 bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))]",
  destructive: "border border-[hsl(var(--destructive))]/50 bg-[hsl(var(--surface-2))] text-[hsl(var(--foreground))]",
};

const VARIANT_ICON_CLASS: Record<AlertVariant, string> = {
  default: "text-[hsl(var(--muted-foreground))]",
  info: "text-[hsl(var(--primary))]",
  success: "text-emerald-400",
  warning: "text-amber-400",
  destructive: "text-[hsl(var(--destructive))]",
};

const VARIANT_ICON = {
  default: Info,
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  destructive: AlertCircle,
};

export interface AlertProps extends Omit<HTMLMotionProps<"div">, "initial" | "animate" | "exit" | "layout" | "transition" | "role"> {
  variant?: AlertVariant;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
  contentClassName?: string;
  role?: "alert" | "status";
  dismissLabel?: string;
}

function AlertPresenceBody({
  variant,
  role,
  reduce,
  contentClassName,
  className,
  style,
  setRef,
  children,
  ...props
}: Omit<AlertProps, "open" | "defaultOpen" | "onOpenChange" | "returnFocusRef" | "dismissLabel"> & {
  variant: AlertVariant;
  role: "alert" | "status";
  reduce: boolean;
  setRef: (node: HTMLDivElement | null) => void;
}) {
  const isPresent = useIsPresent();

  return (
    <motion.div
      {...props}
      inert={!isPresent}
      ref={setRef}
      role={role}
      aria-hidden={!isPresent || props["aria-hidden"]}
      data-slot="alert"
      data-variant={variant}
      data-state={isPresent ? "open" : "closed"}
      initial={{ opacity: 0, transform: reduce ? "none" : "translateY(-6px)" }}
      animate={{ opacity: 1, transform: "none" }}
      exit={{ opacity: 0, transform: reduce ? "none" : "translateY(-6px)", transition: { duration: 0.12, ease: EASE_OUT } }}
      layout={!reduce}
      transition={{ opacity: { duration: 0.18, ease: EASE_OUT }, transform: { duration: 0.2, ease: EASE_OUT }, layout: SPRING_LAYOUT }}
      style={{
        ...style,
        pointerEvents: isPresent ? "auto" : "none",
        originY: 0,
        transitionTimingFunction: EASE_OUT_CSS,
      }}
      className={cn(
        "relative w-full rounded-xl p-3 text-xs shadow-[0_6px_18px_var(--overlay-black-40)] transition-colors duration-200",
        VARIANT_CLASS[variant],
        className,
      )}
    >
      <motion.div
        layout={reduce ? false : "position"}
        transition={{ layout: SPRING_LAYOUT }}
        style={{ originY: 0 }}
        className={cn("flex min-w-0 items-start gap-2.5", contentClassName)}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}

export function Alert({
  variant = "default",
  open: controlledOpen,
  defaultOpen = true,
  onOpenChange,
  returnFocusRef,
  contentClassName,
  className,
  children,
  role = variant === "warning" || variant === "destructive" ? "alert" : "status",
  style,
  ref,
  dismissLabel = "Dismiss alert",
  ...props
}: AlertProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const reduce = useReducedMotion() ?? false;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef({ open, controlled: controlledOpen !== undefined, onOpenChange });

  useLayoutEffect(() => {
    stateRef.current = { open, controlled: controlledOpen !== undefined, onOpenChange };
  }, [controlledOpen, onOpenChange, open]);

  const setOpen = useCallback((next: boolean) => {
    const state = stateRef.current;
    if (next === state.open) return;
    if (!state.controlled) {
      stateRef.current = { ...state, open: next };
      setInternalOpen(next);
    }
    state.onOpenChange?.(next);
  }, []);

  const dismiss = useCallback(() => setOpen(false), [setOpen]);
  const context = useMemo(
    () => ({ open, variant, reduce, setOpen, dismiss, dismissLabel }),
    [open, variant, reduce, setOpen, dismiss, dismissLabel],
  );

  const setRef = useCallback((node: HTMLDivElement | null) => {
    surfaceRef.current = node;
    const cleanup = typeof ref === "function" ? ref(node) : undefined;
    if (ref && typeof ref !== "function") ref.current = node;
    if (!node) return;
    return () => {
      surfaceRef.current = null;
      if (typeof cleanup === "function") cleanup();
      else if (typeof ref === "function") ref(null);
      else if (ref) ref.current = null;
    };
  }, [ref]);

  useLayoutEffect(() => {
    if (!open && surfaceRef.current?.contains(document.activeElement)) {
      returnFocusRef?.current?.focus({ preventScroll: true });
    }
  }, [open, returnFocusRef]);

  return (
    <AlertContext.Provider value={context}>
      <AnimatePresence initial={false}>
        {open && (
          <AlertPresenceBody
            key="alert"
            {...props}
            variant={variant}
            role={role}
            reduce={reduce}
            contentClassName={contentClassName}
            className={className}
            style={style}
            setRef={setRef}
          >
            {children}
          </AlertPresenceBody>
        )}
      </AnimatePresence>
    </AlertContext.Provider>
  );
}

export interface AlertIconProps extends ComponentProps<"span"> {}

export function AlertIcon({ className, children, ...props }: AlertIconProps) {
  const { variant, reduce } = useAlertContext("AlertIcon");
  const Icon = VARIANT_ICON[variant];
  return (
    <span
      {...props}
      aria-hidden="true"
      data-slot="alert-icon"
      className={cn("mt-0.5 inline-flex size-4 shrink-0 items-center justify-center", VARIANT_ICON_CLASS[variant], className)}
    >
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={variant}
          initial={{ opacity: 0, transform: reduce ? "translateY(0px) scale(1)" : "translateY(4px) scale(0.9)" }}
          animate={{ opacity: 1, transform: "translateY(0px) scale(1)" }}
          exit={{ opacity: 0, transform: reduce ? "translateY(0px) scale(1)" : "translateY(-4px) scale(0.9)", transition: { duration: 0.1, ease: EASE_OUT } }}
          transition={{ duration: 0.18, ease: EASE_OUT }}
          className="inline-flex [&>svg]:size-4"
        >
          {children ?? <Icon />}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export interface AlertContentProps extends ComponentProps<"div"> {}

export function AlertContent({ className, ...props }: AlertContentProps) {
  return <div {...props} data-slot="alert-content" className={cn("min-w-0 flex-1 space-y-0.5", className)} />;
}

export interface AlertTitleProps extends ComponentProps<"div"> {}

export function AlertTitle({ className, ...props }: AlertTitleProps) {
  return <div {...props} data-slot="alert-title" className={cn("font-semibold leading-4 text-pretty", className)} />;
}

export interface AlertDescriptionProps extends ComponentProps<"div"> {}

export function AlertDescription({ className, ...props }: AlertDescriptionProps) {
  return <div {...props} data-slot="alert-description" className={cn("text-pretty leading-relaxed text-[hsl(var(--muted-foreground))]", className)} />;
}

export interface AlertActionProps extends ComponentProps<"div"> {}

export function AlertAction({ className, ...props }: AlertActionProps) {
  return <div {...props} data-slot="alert-action" className={cn("flex flex-wrap items-center gap-2 pt-1.5", className)} />;
}

export interface AlertCloseProps extends Omit<HTMLMotionProps<"button">, "layout"> {}

export function AlertClose({ className, children, onClick, ...props }: AlertCloseProps) {
  const { dismiss, reduce, dismissLabel } = useAlertContext("AlertClose");
  return (
    <motion.button
      type="button"
      aria-label={dismissLabel}
      {...props}
      tabIndex={props.tabIndex ?? 0}
      data-slot="alert-close"
      layout={reduce ? false : "position"}
      transition={SPRING_PRESS}
      whileTap={reduce ? undefined : { scale: 0.94 }}
      className={cn(
        "-m-1 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[hsl(var(--muted-foreground))] outline-none transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) dismiss();
      }}
    >
      {children ?? <X aria-hidden="true" className="size-3.5" />}
    </motion.button>
  );
}
