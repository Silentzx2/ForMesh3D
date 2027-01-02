# Changelog

## Agent Settings API sync, model picker, security & FSM hardening - 2027-01-02

- Added write-only masked API key entry in `AgentSettingsModal.tsx` syncing atomically to `0o600` server `.env` (`AGENT_API_KEY`) across multi-worker processes (`hosted_config.py`), with automatic key clearing if `apiBaseUrl` changes without a replacement key and cross-endpoint key isolation on `POST /api/v1/agent/models`.
- Added provider `/models` discovery (`POST /api/v1/agent/models`), `StudioSelect` model pickers in both Agent Settings and the chat composer, and model-driven reasoning effort levels (including `minimal`, `xhigh`, `max`, and non-reasoning `off`).
- Fixed narrow-sidebar / mobile (`390px`) composer toolbar wrapping (`prompt-input.tsx`), settings header/tabs wrapping, `AgentPanel.tsx` / `AgentSettingsModal.tsx` / `useAgent.ts` implicit state machines (`ApiKeyDraftAction`, `SettingsSaveState`, `ModelDiscoveryState`, `UploadPickerState`, `handleCompact` failure/lock guards, `checkHealth` sequence guard, `Reset defaults` preservation of `apiKeyConfigured`), and refreshed `assets/agent-panel-screenshot.png`.

## Multi-agent live execution visibility - 2026-12-30

- Added normalized `agent_activity` SSE events from Agno coordinator/member lifecycle and member-tool events without exposing member reasoning.
- Added a workspace activity overlay showing observed agents, live status, task summaries, and active tools alongside workflow-node execution visuals.
- Scoped activity to the active turn and reset it when switching conversations.

## Workflow execution visualization & Agent UX - 2026-12-29

- Animated the incoming workflow edge for each backend-reported running node, added completed/failed states and latest-attempt status normalization, and honored reduced-motion preferences.
- Added a status-driven execution timeline, live workflow execution summary derived from persisted node attempt states, and removed the Workspace Assets drawer from Agent chat.
