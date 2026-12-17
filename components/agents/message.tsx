"use client";
// Adapted from beui.dev/components/agents/message & message-bubble (CSS-composited + content-visibility).

import {
  type ComponentPropsWithRef,
  createContext,
  type ReactNode,
  useContext,
} from "react";
import { cn } from "@/lib/utils";

const MESSAGE_IN_KEYFRAMES =
  "@keyframes beui-msg-in{from{opacity:0;transform:translateY(6px) scale(0.97)}to{opacity:1;transform:translateY(0) scale(1)}}" +
  "@media (prefers-reduced-motion: reduce){.beui-msg-in{animation:none !important}}";

export type MessageFrom = "user" | "assistant";
export type MessageBubbleVariant = "solid" | "soft" | "outline" | "ghost" | "danger";

const MessageSideContext = createContext<"start" | "end">("start");
const MessageContext = createContext<{ from: MessageFrom }>({ from: "assistant" });
const MessageBubbleContext = createContext<{
  align: "start" | "end";
  variant: MessageBubbleVariant;
}>({
  align: "start",
  variant: "soft",
});

export interface MessageProps extends ComponentPropsWithRef<"article"> {
  from: MessageFrom;
  animateIn?: boolean;
  children: ReactNode;
}

export function Message({
  from,
  animateIn = false,
  children,
  className,
  style,
  ...props
}: MessageProps) {
  const side = from === "user" ? "end" : "start";

  return (
    <MessageSideContext.Provider value={side}>
      <MessageContext.Provider value={{ from }}>
        <article
          data-slot="message"
          data-from={from}
          aria-label={props["aria-label"] ?? `${from} message`}
          style={{
            transformOrigin: from === "user" ? "100% 100%" : "0% 100%",
            ...style,
          }}
          className={cn(
            "group/message cv-row flex w-full items-start gap-2",
            from === "user" ? "flex-row-reverse" : "flex-row",
            animateIn && "beui-msg-in animate-[beui-msg-in_200ms_cubic-bezier(0.16,1,0.3,1)_both]",
            className,
          )}
          {...props}
        >
          {children}
        </article>
      </MessageContext.Provider>
    </MessageSideContext.Provider>
  );
}

export function MessageGroup({
  spacing = "default",
  className,
  children,
  ...props
}: ComponentPropsWithRef<"div"> & { spacing?: "compact" | "default" }) {
  return (
    <>
      <style>{MESSAGE_IN_KEYFRAMES}</style>
      <div
        data-slot="message-group"
        className={cn(
          "flex w-full flex-col",
          spacing === "compact" ? "gap-1.5" : "gap-4",
          "[&>[data-from=user]+[data-from=user]_[data-slot=message-bubble-content]]:rounded-se-md",
          "[&>[data-from=assistant]+[data-from=assistant]_[data-slot=message-bubble-content]]:rounded-ss-md",
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </>
  );
}

export function MessageAvatar({
  placeholder = false,
  children,
  className,
  ...props
}: ComponentPropsWithRef<"div"> & { placeholder?: boolean }) {
  return (
    <div
      data-slot="message-avatar"
      aria-hidden={placeholder || undefined}
      className={cn(
        "grid size-6 shrink-0 place-items-center overflow-hidden rounded-full border border-border bg-[hsl(var(--surface-3))] text-[11px] font-medium text-[hsl(var(--foreground))] [&_svg]:size-3",
        placeholder && "invisible",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function MessageContent({
  className,
  ...props
}: ComponentPropsWithRef<"div">) {
  const { from } = useContext(MessageContext);
  return (
    <div
      data-slot="message-content"
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-1",
        from === "user" ? "items-end" : "items-start",
        className,
      )}
      {...props}
    />
  );
}

export function MessageHeader({
  className,
  ...props
}: ComponentPropsWithRef<"div">) {
  const { from } = useContext(MessageContext);
  return (
    <div
      data-slot="message-header"
      className={cn(
        "flex items-center gap-1.5 text-[11px] leading-none text-[hsl(var(--muted-foreground))]",
        from === "user" ? "justify-end" : "justify-start",
        className,
      )}
      {...props}
    />
  );
}

export function MessageFooter({
  className,
  ...props
}: ComponentPropsWithRef<"div">) {
  const { from } = useContext(MessageContext);
  return (
    <div
      data-slot="message-footer"
      className={cn(
        "flex min-h-5 items-center gap-1 text-[11px] text-[hsl(var(--muted-foreground))]",
        from === "user" ? "justify-end" : "justify-start",
        className,
      )}
      {...props}
    />
  );
}

export function MessageBubble({
  variant = "soft",
  align,
  animateIn: _animateIn,
  className,
  children,
  ...props
}: ComponentPropsWithRef<"div"> & {
  variant?: MessageBubbleVariant;
  align?: "start" | "end";
  animateIn?: boolean;
}) {
  const messageSide = useContext(MessageSideContext);
  const resolvedAlign = align ?? messageSide ?? "start";

  return (
    <MessageBubbleContext.Provider value={{ align: resolvedAlign, variant }}>
      <div
        data-slot="message-bubble"
        data-align={resolvedAlign}
        data-variant={variant}
        className={cn(
          "group/bubble flex w-full flex-col",
          resolvedAlign === "end" ? "items-end" : "items-start",
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </MessageBubbleContext.Provider>
  );
}

export function MessageBubbleContent({
  className,
  children,
  ...props
}: ComponentPropsWithRef<"div">) {
  const { align, variant } = useContext(MessageBubbleContext);

  return (
    <div
      data-slot="message-bubble-content"
      className={cn(
        "relative z-0 min-w-9 max-w-[85%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed text-[hsl(var(--foreground))]",
        align === "end" ? "rounded-ee-md" : "rounded-es-md",
        "[&_code]:rounded [&_code]:bg-[hsl(var(--surface-0))]/60 [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em] [&_p+p]:mt-2",
        variant === "solid" &&
          "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] [&_code]:bg-[hsl(var(--primary-foreground))]/15",
        variant === "soft" && "border border-border bg-[hsl(var(--surface-2))]",
        variant === "outline" && "border border-border bg-[hsl(var(--surface-1))]",
        variant === "ghost" && "w-full max-w-none rounded-none px-0 py-0",
        variant === "danger" &&
          "border border-[hsl(var(--status-danger))]/30 bg-[hsl(var(--status-danger))]/10 text-[hsl(var(--status-danger))]",
        className,
      )}
      {...props}
    >
      <div className="relative whitespace-pre-wrap break-words">{children}</div>
    </div>
  );
}
