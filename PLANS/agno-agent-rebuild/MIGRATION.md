# Migration & Cleanup Checklist

## Old-to-New Mapping

| Existing Symbol / File | Action | Replacement / Destination |
|---|---|---|
| `backend/services/agent/orchestrator.py` (`AgentOrchestrator` manual loop, `strip_and_extract_xml_tool_calls`, `_call_model`, `_extract_tool_calls`, `_extract_text`) | **Replace & Remove** | `backend/services/agent/runtime.py` (`AgnoAgentRuntime`) + `backend/services/agent/team_factory.py` |
| `backend/services/agent/inference_client.py` (`chat_completion`, `chat_completion_stream`) | **Replace & Simplify** | Agno `OpenAIChat` inside `runtime.py`; keep clean metadata lookup (`ModelMetadataClient`) in `model_metadata.py` (or simplified `inference_client.py` alias if needed internally) |
| `backend/api/routers/agent.py` manual `for round_num in range(max_rounds)` SSE loop (lines 388–666) | **Replace** | Thin SSE adapter delegating to `AgnoAgentRuntime.stream_chat(...)` |
| `backend/services/agent/prompt_manager.py` manual `SYSTEM_PROMPT` with XML instructions & manual tool listing | **Replace** | Agno `Team` & Specialist `Agent` instructions + `build_workspace_context` in `team_factory.py` / `prompt_manager.py` |
| `backend/services/agent/tool_registry.py` (10 tools) | **Extend & Adapt** | Full typed catalog (25 tools covering planning, knowledge, workspace/jobs, workflows, LOD, collision, bake, export inventory, motion) + Agno `Function` adapter in `agno_tools.py` |
| `backend/services/agent/tool_executor.py` | **Preserve & Extend** | Keep auth, SQLite approval verification, idempotency, `_normalize_definition`, and add handlers for LOD, collision, bake, motion, export inventory, jobs, operations, and FTS5 knowledge search |
| `backend/services/agent/conversation_manager.py` | **Preserve & Simplify** | Keep `ConversationManager` / `ConversationState` for SQLite hydration, `turn_lock`, `turn_status`, workspace context isolation, and bounded Agno `Message` export |
| `backend/services/agent/schemas.py`, `hosted_config.py`, `config_loader.py`, `exceptions.py` | **Preserve** | Keep all public API schemas, SSRF checks, config loading, and exceptions |
| `backend/api/main_singleworker.py`, `backend/api/main_multiworker.py` | **Extend** | Close `app.state.agent_orchestrator` on FastAPI lifespan exit |

## Safe Removal Verification Checklist

Before deleting any obsolete function or file:
1. Grep the entire repository (`backend/`, `mcp/`, `features/`) for imports and callers.
2. Confirm `AgnoAgentRuntime` handles both `/chat` and `/chat/stream` and `/tool-approvals/{id}/execute`.
3. Confirm all unit, integration, security, and regression tests pass against the new Agno runtime.
4. Confirm `python3 -m compileall` and `bun run tsc --noEmit` succeed with zero broken imports.
