# Changelog

## Agent tool execution and state integrity - 2026-12-21

- Preserved OpenAI-compatible assistant tool-call messages and correlated tool results by `tool_call_id` across normal and streaming chat.
- Restored persisted attachment context and completed/failed tool-call history when hydrating SQLite conversations; serialized turns per conversation in-process and handled cancellation cleanup.
- Added explicit mesh-generation intent detection so an attachment alone does not trigger generation, plus duplicate-call guards and backend tool argument type/range/enum validation.
- Added runtime lifecycle transition validation, startup/shutdown serialization within a worker, active-request protection, and non-blocking idle timer cancellation.
- Replaced the local Qwen3-0.6B Agent checkpoint with BotPsy-0.8B Q8_0; enabled thinking mode, applied the recommended sampling profile, and raised the response-token floor to support reasoning output. Agent remains Alpha; GPU inference and end-to-end tool behavior are not certified by static CI.

## Workspace status colors, viewer cleanup, bell pill & Agent docs - 2026-12-21

- Fixed 454 broken `hsl(var(--status-*))` references across 56 files (`--status-danger`, `--status-success`, `--status-success-bright`, `--status-warning` are hex tokens in `app/style.css`), restoring red Cancel/Delete actions and status colors in Generate, Asset Delete, and all tool panels.
- Removed the top-center `AgentProgress` timer pill from `MeshViewer` during active generation.
- Updated the header notification bell unread badge (and `N new` chip) from white (`primary`) to `--brand-yellow`.
- Expanded Agent `generate_mesh` Hinglish triggers and auto-included `generate_mesh` when an image is attached; shortened Agent descriptions in `README.md`.

## Workspace execution UX and Agent runtime selection - 2026-12-18

- Generate no longer shows a success toast when the request is only queued; completion remains owned by the job lifecycle. All running-tool and upload Cancel CTAs use solid `--status-danger`, and the MeshViewer generation HUD is now a top-center timing-only pill clear of the bottom-left controls.
- Agent installation now uses BotPsy-0.8B Q8_0, detects NVIDIA GPUs for the CUDA llama.cpp build, and `RuntimeManager` requests scheduler GPU admission before GPU offload with CPU fallback when admission or GPU startup fails.

This log records recent shipped changes. Older implementation detail belongs in Git history.
