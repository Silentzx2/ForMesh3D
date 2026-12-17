"use client";
// Adapted from beui.dev/components/agents/prompt-input using project Radix & token primitives.

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowUp, Check, ChevronDown, Plus, Square } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { SimpleTooltip } from "@/components/ui/simple-tooltip";
import { cn } from "@/lib/utils";

const EASE_OUT = [0.16, 1, 0.3, 1] as const;
const SPRING_SWAP = {
  type: "spring",
  stiffness: 460,
  damping: 30,
  mass: 0.55,
} as const;
const SPRING_LAYOUT = {
  type: "spring",
  stiffness: 360,
  damping: 32,
  mass: 0.6,
} as const;

const LIST_IN = { duration: 0.18, ease: EASE_OUT } as const;
const LIST_OUT = { duration: 0.12, ease: EASE_OUT } as const;
const ROW_OUT = { duration: 0.1, ease: EASE_OUT } as const;
const ROW_MOVE = {
  layout: SPRING_LAYOUT,
  opacity: { duration: 0.16, ease: EASE_OUT },
} as const;

const NO_COMMANDS: PromptCommand[] = [];

export interface PromptModel {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface PromptAction {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface PromptCommand {
  value: string;
  label: string;
  description?: ReactNode;
  icon?: ReactNode;
}

export interface PromptInputProps
  extends Omit<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "value" | "defaultValue" | "onChange" | "onSubmit" | "children"
  > {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  models?: PromptModel[];
  model?: string;
  defaultModel?: string;
  onModelChange?: (model: string) => void;
  actions?: PromptAction[];
  onAction?: (action: string) => void;
  commands?: PromptCommand[];
  onCommand?: (command: string) => void;
  onSubmit?: (value: string, model?: string) => void | Promise<void>;
  loading?: boolean;
  onStop?: () => void;
  minRows?: number;
  maxRows?: number;
  leadingAction?: ReactNode;
  className?: string;
}

export function PromptInput({
  value,
  defaultValue = "",
  onValueChange,
  models = [],
  model,
  defaultModel,
  onModelChange,
  actions = [],
  onAction,
  commands = NO_COMMANDS,
  onCommand,
  onSubmit,
  loading = false,
  onStop,
  minRows = 2,
  maxRows = 8,
  leadingAction,
  className,
  disabled,
  placeholder = "Ask the agent to do something…",
  "aria-label": ariaLabel = "Prompt",
  onKeyDown,
  ...textareaProps
}: PromptInputProps) {
  const reduce = useReducedMotion() ?? false;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const measurementRef = useRef<HTMLDivElement>(null);
  const [internalValue, setInternalValue] = useState(defaultValue);
  const [internalModel, setInternalModel] = useState(
    defaultModel ?? models[0]?.value,
  );
  const [actionsOpen, setActionsOpen] = useState(false);
  const [modelsOpen, setModelsOpen] = useState(false);

  const currentValue = value ?? internalValue;
  const currentModelValue = model ?? internalModel;
  const currentModel = models.find(
    (option) => option.value === currentModelValue,
  );
  const canSubmit = Boolean(currentValue.trim()) && !disabled && !loading;

  // Slash commands
  const [caret, setCaret] = useState(currentValue.length);
  const [dismissedAt, setDismissedAt] = useState(-1);
  const [activeIndex, setActiveIndex] = useState(0);
  const baseId = useId();
  const slash = commands.length
    ? /(?:^|\s)\/([\w-]*)$/.exec(currentValue.slice(0, caret))
    : null;
  const query = slash ? slash[1].toLowerCase() : "";
  const slashAt = slash ? caret - slash[1].length - 1 : -1;
  const matches = slash
    ? commands.filter(
        (command) =>
          command.value.toLowerCase().includes(query) ||
          command.label.toLowerCase().includes(query),
      )
    : NO_COMMANDS;
  const slashOpen = matches.length > 0 && slashAt !== dismissedAt && !disabled;
  const clampedIndex = matches.length > 0 ? activeIndex % matches.length : 0;
  const activeCommand = slashOpen ? matches[clampedIndex] : undefined;
  const listId = `${baseId}-commands`;
  const optionId = (val: string) => `${baseId}-command-${val}`;

  const setValue = (next: string) => {
    if (value === undefined) setInternalValue(next);
    onValueChange?.(next);
  };

  const setModel = (next: string) => {
    if (model === undefined) setInternalModel(next);
    onModelChange?.(next);
  };

  const pickCommand = (command: PromptCommand) => {
    const inserted = `/${command.value} `;
    const next =
      currentValue.slice(0, slashAt) + inserted + currentValue.slice(caret);
    const nextCaret = slashAt + inserted.length;
    setValue(next);
    setCaret(nextCaret);
    setActiveIndex(0);
    onCommand?.(command.value);
    requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
      textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const resizeTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    const measurement = measurementRef.current;
    if (!textarea || !measurement || textarea.value !== currentValue) return;

    const lineHeight = 24;
    const nextHeight = Math.min(
      Math.max(measurement.scrollHeight, minRows * lineHeight),
      maxRows * lineHeight,
    );
    const height = `${nextHeight}px`;
    if (textarea.style.height !== height) textarea.style.height = height;
  }, [currentValue, maxRows, minRows]);

  useLayoutEffect(() => {
    resizeTextarea();
  }, [resizeTextarea]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = currentValue.trim();
    if (!prompt || disabled || loading) return;

    onSubmit?.(prompt, currentModelValue);
    if (value === undefined) setInternalValue("");
    setCaret(0);
    textareaRef.current?.focus({ preventScroll: true });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (slashOpen && !event.defaultPrevented && !event.nativeEvent.isComposing) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((prev) =>
          event.key === "ArrowDown"
            ? (prev + 1) % matches.length
            : (prev - 1 + matches.length) % matches.length,
        );
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        if (activeCommand) pickCommand(activeCommand);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedAt(slashAt);
        return;
      }
    }
    if (
      event.defaultPrevented ||
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return;
    }
    event.preventDefault();
    submit();
  };

  return (
    <form
      onSubmit={submit}
      className={cn(
        "relative w-full rounded-3xl border border-border bg-[hsl(var(--surface-2))] p-2 transition-colors focus-within:border-[hsl(var(--primary))]/50",
        disabled && "opacity-60",
        className,
      )}
    >
      <div
        ref={measurementRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute inset-x-2 top-2 whitespace-pre-wrap px-2 pt-1.5 text-sm leading-6 [overflow-wrap:break-word]"
      >
        {`${currentValue}\u200b`}
      </div>

      {/* Slash Command Menu */}
      <AnimatePresence>
        {slashOpen ? (
          <motion.div
            key="commands"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={
              reduce
                ? { opacity: 0, pointerEvents: "none", transition: LIST_OUT }
                : { opacity: 0, y: 4, pointerEvents: "none", transition: LIST_OUT }
            }
            transition={LIST_IN}
            style={{ transformOrigin: "bottom left" }}
            className="absolute inset-x-0 bottom-full z-30 mb-2 rounded-2xl border border-border bg-[hsl(var(--surface-1))] p-1.5 shadow-2xl"
          >
            <div
              id={listId}
              role="listbox"
              aria-label="Commands"
              className="relative max-h-56 overflow-y-auto overscroll-contain"
            >
              <AnimatePresence initial={false} mode="popLayout">
                {matches.map((command, index) => {
                  const active = index === clampedIndex;
                  return (
                    <motion.button
                      layout={reduce ? false : "position"}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, transition: ROW_OUT }}
                      transition={ROW_MOVE}
                      key={command.value}
                      id={optionId(command.value)}
                      type="button"
                      role="option"
                      aria-selected={active}
                      tabIndex={-1}
                      onPointerMove={() => {
                        if (!active) setActiveIndex(index);
                      }}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => pickCommand(command)}
                      className="relative isolate flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs text-[hsl(var(--foreground))]"
                    >
                      {active && (
                        <motion.span
                          layoutId={`${baseId}-command-highlight`}
                          transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
                          className="absolute inset-0 -z-10 rounded-xl bg-[hsl(var(--surface-3))]"
                        />
                      )}
                      {command.icon ? (
                        <span
                          aria-hidden="true"
                          className="flex shrink-0 text-[hsl(var(--muted-foreground))] [&_svg]:size-3.5"
                        >
                          {command.icon}
                        </span>
                      ) : null}
                      <span className="shrink-0 font-medium">{command.label}</span>
                      {command.description ? (
                        <span className="min-w-0 truncate text-[11px] text-[hsl(var(--muted-foreground))]">
                          {command.description}
                        </span>
                      ) : null}
                      <span className="ml-auto shrink-0 font-mono text-[10px] text-[hsl(var(--muted-foreground))]/70">
                        /{command.value}
                      </span>
                    </motion.button>
                  );
                })}
              </AnimatePresence>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <textarea
        ref={textareaRef}
        value={currentValue}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel}
        rows={minRows}
        {...textareaProps}
        aria-autocomplete={commands.length ? "list" : undefined}
        aria-controls={slashOpen ? listId : undefined}
        aria-activedescendant={activeCommand ? optionId(activeCommand.value) : undefined}
        onChange={(event) => {
          setValue(event.target.value);
          setCaret(event.target.selectionStart);
          setActiveIndex(0);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={handleKeyDown}
        className="no-scrollbar block w-full resize-none overflow-y-auto bg-transparent px-2 pt-1.5 text-sm leading-6 text-[hsl(var(--foreground))] outline-none placeholder:text-[hsl(var(--muted-foreground))]/55"
      />

      <div className="mt-1 flex min-h-8 items-center gap-1">
        {actions.length > 0 && (
          <DropdownMenu.Root open={actionsOpen} onOpenChange={setActionsOpen}>
            <SimpleTooltip label="Add to prompt" side="top">
              <DropdownMenu.Trigger asChild disabled={disabled || loading}>
                <button
                  type="button"
                  disabled={disabled || loading}
                  aria-label="Add to prompt"
                  className="inline-flex size-8 items-center justify-center rounded-full text-[hsl(var(--muted-foreground))] outline-none transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-[hsl(var(--surface-3))] data-[state=open]:text-[hsl(var(--foreground))] cursor-pointer disabled:pointer-events-none disabled:opacity-40"
                >
                  <motion.span
                    aria-hidden="true"
                    animate={{ rotate: actionsOpen ? 45 : 0 }}
                    transition={reduce ? { duration: 0 } : SPRING_SWAP}
                    className="flex"
                  >
                    <Plus className="size-4" />
                  </motion.span>
                </button>
              </DropdownMenu.Trigger>
            </SimpleTooltip>

            <DropdownMenu.Portal>
              <DropdownMenu.Content
                side="top"
                align="start"
                sideOffset={8}
                className="z-50 w-64 rounded-2xl border border-border bg-[hsl(var(--surface-1))] p-1.5 text-[hsl(var(--foreground))] shadow-2xl outline-none"
              >
                {actions.map((action) => (
                  <DropdownMenu.Item
                    key={action.value}
                    disabled={action.disabled}
                    onSelect={() => onAction?.(action.value)}
                    className="flex cursor-pointer items-start gap-2.5 rounded-xl px-2.5 py-2 text-xs outline-none transition-colors hover:bg-[hsl(var(--surface-3))] focus:bg-[hsl(var(--surface-3))] data-[disabled]:pointer-events-none data-[disabled]:opacity-40"
                  >
                    {action.icon ? (
                      <span aria-hidden="true" className="mt-0.5 flex shrink-0 text-[hsl(var(--muted-foreground))] [&_svg]:size-3.5">
                        {action.icon}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{action.label}</span>
                      {action.description ? (
                        <span className="block truncate text-[11px] leading-4 text-[hsl(var(--muted-foreground))]">
                          {action.description}
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}

        {leadingAction}

        {models.length > 0 && (
          <DropdownMenu.Root open={modelsOpen} onOpenChange={setModelsOpen}>
            <DropdownMenu.Trigger asChild disabled={disabled || loading}>
              <button
                type="button"
                disabled={disabled || loading}
                className="inline-flex h-8 min-w-0 max-w-44 items-center gap-1.5 rounded-full px-2.5 text-xs text-[hsl(var(--muted-foreground))] outline-none transition-colors hover:bg-[hsl(var(--surface-3))] hover:text-[hsl(var(--foreground))] focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-[hsl(var(--surface-3))] data-[state=open]:text-[hsl(var(--foreground))] cursor-pointer disabled:pointer-events-none disabled:opacity-40"
              >
                {currentModel?.icon ? (
                  <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5">
                    {currentModel.icon}
                  </span>
                ) : null}
                <span className="truncate">{currentModel?.label ?? "Choose model"}</span>
                <motion.span
                  aria-hidden="true"
                  animate={{ rotate: modelsOpen ? 180 : 0 }}
                  transition={reduce ? { duration: 0 } : SPRING_SWAP}
                  className="flex shrink-0"
                >
                  <ChevronDown className="size-3.5" />
                </motion.span>
              </button>
            </DropdownMenu.Trigger>

            <DropdownMenu.Portal>
              <DropdownMenu.Content
                side="top"
                align="start"
                sideOffset={8}
                className="z-50 w-52 rounded-2xl border border-border bg-[hsl(var(--surface-1))] p-1.5 text-[hsl(var(--foreground))] shadow-2xl outline-none"
              >
                <DropdownMenu.RadioGroup
                  value={currentModelValue ?? ""}
                  onValueChange={setModel}
                >
                  {models.map((option) => (
                    <DropdownMenu.RadioItem
                      key={option.value}
                      value={option.value}
                      disabled={option.disabled}
                      className="flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-2 text-xs outline-none transition-colors hover:bg-[hsl(var(--surface-3))] focus:bg-[hsl(var(--surface-3))] data-[disabled]:pointer-events-none data-[disabled]:opacity-40"
                    >
                      {option.icon ? (
                        <span aria-hidden="true" className="flex shrink-0 text-[hsl(var(--muted-foreground))] [&_svg]:size-3.5">
                          {option.icon}
                        </span>
                      ) : null}
                      <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                      <DropdownMenu.ItemIndicator className="ml-auto flex size-4 shrink-0 items-center justify-center text-[hsl(var(--primary))]">
                        <Check className="size-3.5" strokeWidth={2.4} />
                      </DropdownMenu.ItemIndicator>
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}

        <span className="relative ml-auto flex">
          <SimpleTooltip label={loading ? "Stop generating" : "Send prompt"} side="top">
            <button
              type={loading ? "button" : "submit"}
              disabled={loading ? !onStop : !canSubmit}
              aria-label={loading ? "Stop generating" : "Send prompt"}
              onClick={loading ? onStop : undefined}
              className={cn(
                "inline-flex size-8 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                loading || canSubmit
                  ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] hover:opacity-90 cursor-pointer"
                  : "bg-[hsl(var(--surface-3))] text-[hsl(var(--muted-foreground))] disabled:cursor-default",
              )}
            >
              <AnimatePresence initial={false} mode="popLayout">
                <motion.span
                  key={loading ? "stop" : "send"}
                  initial={reduce ? { opacity: 1 } : { opacity: 0, y: 3, scale: 0.85 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={reduce ? { opacity: 0 } : { opacity: 0, y: -3, scale: 0.85 }}
                  transition={reduce ? { duration: 0 } : SPRING_SWAP}
                  className="grid place-items-center"
                >
                  {loading ? (
                    <Square className="size-3 fill-current" />
                  ) : (
                    <ArrowUp className="size-4" />
                  )}
                </motion.span>
              </AnimatePresence>
            </button>
          </SimpleTooltip>

          <AnimatePresence>
            {loading ? (
              <motion.svg
                key="working"
                aria-hidden="true"
                viewBox="0 0 40 40"
                initial={{ opacity: 0, scale: reduce ? 1 : 0.9 }}
                animate={{ opacity: 1, scale: 1, rotate: reduce ? 0 : 360 }}
                exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE_OUT } }}
                transition={{
                  opacity: { duration: 0.2, ease: EASE_OUT },
                  scale: { duration: 0.2, ease: EASE_OUT },
                  rotate: { duration: 1, ease: "linear", repeat: Number.POSITIVE_INFINITY },
                }}
                className="pointer-events-none absolute -inset-1 size-10 text-[hsl(var(--primary))]"
              >
                <circle
                  cx="20"
                  cy="20"
                  r="19"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity={0.15}
                  strokeWidth="1.5"
                />
                <circle
                  cx="20"
                  cy="20"
                  r="19"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeDasharray="30 90"
                />
              </motion.svg>
            ) : null}
          </AnimatePresence>
        </span>
      </div>
    </form>
  );
}
