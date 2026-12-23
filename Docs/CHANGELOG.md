# Changelog

## Agent mode beta & Docker knowledge-index build fix - 2026-12-22

- Marked the hosted Agent experience as **Beta** in product-facing documentation. The Agent currently uses a hosted OpenAI-compatible HTTPS provider; its API key remains server-side, while chat history and settings are persisted in SQLite.
- Documented the current Agent capabilities: streamed chat, bounded tool execution, attachment context, conversation history, provider-derived model metadata, and project-document retrieval. Beta status does not imply production-grade guarantees.
- Fixed the Docker build-context ordering for setup-time knowledge indexing. The Docker context now explicitly retains README/Docs and only the knowledge-builder source from `backend/data`, and the Dockerfile copies those inputs before `scripts/setup.sh` runs.


## Hosted-only Agent, dynamic model metadata & natural responses - 2026-12-22

- Removed the local llama.cpp runtime, installer, thinking-toggle endpoint/UI, and setup/Manager/Notebook hooks; the Agent now talks only to a hosted OpenAI-compatible HTTPS API with `AGENT_API_KEY` kept server-side.
- Added thumbnail-only Agent cards for generated meshes; hovering shows "Click to load" and clicking opens the generated mesh in its Generate workspace panel. Added a working `off` reasoning effort that suppresses reasoning output end to end, and broadened image+mesh generation intent detection for typos/vague phrasing.
- Removed hardcoded sampling/response-length controls (`temperature`, `maxTokens`, `top_p`, `seed`); only reasoning effort remains user-selectable. Context window, output limits, and reasoning support now come from cached provider `/models` metadata, and the context meter uses that dynamic limit.
- Rewrote the system prompt for natural, direct, honest answers grounded in tools/docs, and fixed reasoning-only/empty-content responses by nudging once for a final answer instead of emitting a canned greeting. Agent Settings retains an explicit Save button backed by SQLite `agent_settings`.

## Agent tool execution and state integrity - 2026-12-21

- Preserved OpenAI-compatible assistant tool-call messages and correlated tool results by `tool_call_id` across normal and streaming chat.
- Restored persisted attachment context and completed/failed tool-call history when hydrating SQLite conversations; serialized turns per conversation in-process and handled cancellation cleanup.
- Added explicit mesh-generation intent detection so an attachment alone does not trigger generation, plus duplicate-call guards and backend tool argument type/range/enum validation.
- Added runtime lifecycle transition validation, startup/shutdown serialization within a worker, active-request protection, and non-blocking idle timer cancellation.

This log records the latest 3 meaningful changes. Older implementation detail belongs in Git history.
