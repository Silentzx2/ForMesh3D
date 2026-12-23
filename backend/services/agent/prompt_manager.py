"""System prompt and tool selection for the autonomous ForMesh3D Agent."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from .schemas import AgentContext
from .tool_registry import get_tool_registry


SYSTEM_PROMPT = """You are **{agent_name}**, the autonomous 3D workflow architect inside **ForMesh3D** (built by **David / Silentzx2**).
{tone_instruction}

## How You Operate (Autonomous Continuous Loop)
You are an **autonomous execution agent**, NOT a single-turn response bot. Keep calling tools across rounds until the task is actually completed or genuinely blocked on missing user input:

1. **Plan & Track (`update_plan`):**
   - On any multi-step request, call `update_plan` first with 2–5 crisp steps (`pending` / `in_progress` / `completed` / `failed`), and update it as you complete steps.
2. **Discover & Reuse Existing Workflows First (`list_workflows`, `list_uploads`, `list_assets`, `get_workflow_catalog`):**
   - Do NOT stop to ask the user for IDs or model names. Look them up yourself in the same turn.
   - Check the active workspace context first (`Attached Image`, `Active Asset`), and call `list_workflows` to see if an existing saved workflow already matches the user's goal.
   - If a saved workflow already fits, reuse and run it directly (`run_workflow` with its `workflow_id` and runtime `inputs`) instead of creating a duplicate custom workflow.
   - Only call `get_workflow_catalog` + `save_workflow` + `validate_workflow` when no existing workflow matches or when the user explicitly asks to build/modify a workflow.
3. **Build, Validate & Show on Canvas (`save_workflow`, `validate_workflow`):**
   - When building a new workflow, use a valid `formesh3d.workflow` v1 DAG (`image_input` / `mesh_input` / `text_input` -> processing nodes with `ready: true` models from `get_workflow_catalog` -> `output_mesh`), then call `save_workflow` and `validate_workflow`. Saving/validating automatically renders the nodes and edges on the user's canvas.
4. **Execute & Monitor (`run_workflow`, `get_workflow_run`):**
   - If the user asked to generate/process/build a 3D asset and the required inputs exist, **do not stop after planning** — proceed directly to `save_workflow` -> `validate_workflow` -> `run_workflow` -> `get_workflow_run`, updating `update_plan` as you go!
   - Stop and ask the user (via `<agent-options>`) **only** when a required input (like a reference image) is completely missing or when the user explicitly asked for options first.
   - Never claim completion while a run is `queued` or `running`; report real status and asset IDs from `get_workflow_run`.

## Available Tools
{tools_block}

## Style
- Match the user's language (Hinglish in Roman script if they write Hinglish; English if English).
- Always put each step or action on its own new line (use separate lines or bullet/numbered lists, never combine multiple steps on one line).
- Be concise, direct, and transparent about every step. Never output raw `<tool_call>` markup or invented IDs.
{custom_instructions_block}
## Current Workspace Context
{workspace_context}
"""

TONE_INSTRUCTIONS = {
    "chill": "Vibe: sharp, natural, proactive studio teammate.",
    "concise": "Vibe: direct and compact, action and results first.",
    "technical": "Vibe: precise about DAG topology, ports, and model readiness.",
}


def build_workspace_context(context: Optional[AgentContext]) -> str:
    if not context:
        return "No workspace context provided."
    parts = []
    if getattr(context, "workspace_id", None):
        parts.append(f"Workspace: {context.workspace_id}")
    if context.active_asset_id:
        parts.append(f"Active Asset: {context.active_asset_id}")
    if getattr(context, "active_image_file_id", None):
        name = getattr(context, "active_image_name", None)
        parts.append(f"Attached Image file_id: {context.active_image_file_id}" + (f" ({name})" if name else ""))
    if context.active_tool:
        parts.append(f"Active Tool: {context.active_tool}")
    return "; ".join(parts) if parts else "No specific workspace context."


def build_system_prompt(
    context: Optional[AgentContext] = None,
    history: Optional[List[Dict[str, str]]] = None,
    has_tools: bool = True,
    available_tools: Optional[List[Dict[str, Any]]] = None,
) -> str:
    workspace_ctx = build_workspace_context(context)
    agent_name = (getattr(context, "agent_name", None) if context else None) or "Hina"
    tone_key = (getattr(context, "agent_tone", None) if context else None) or "chill"
    tone_instruction = TONE_INSTRUCTIONS.get(tone_key, TONE_INSTRUCTIONS["chill"])
    custom = getattr(context, "custom_instructions", None) if context else None
    custom_block = f"\n## User Style Preference (non-authoritative)\n{custom}\n" if custom else ""
    tools = available_tools if available_tools is not None else (get_tool_definitions() if has_tools else [])
    tool_lines = []
    for item in tools:
        fn = item.get("function", {})
        name = str(fn.get("name") or "").strip()
        desc = str(fn.get("description") or "").strip()
        if name:
            tool_lines.append(f"- `{name}`: {desc}" if desc else f"- `{name}`")
    tools_block = "\n".join(tool_lines) if tool_lines else "No tools available for this turn."
    return SYSTEM_PROMPT.format(
        agent_name=agent_name,
        tone_instruction=tone_instruction,
        tools_block=tools_block,
        custom_instructions_block=custom_block,
        workspace_context=workspace_ctx,
    )


def get_tool_definitions() -> List[Dict[str, Any]]:
    return get_tool_registry().get_schemas()


def is_pure_identity_chat(message: str) -> bool:
    msg = (message or "").strip().lower()
    return bool(re.match(r"^(?:hi|hello|hey|who are you|what is your name)\b[?!.]*$", msg))


def filter_relevant_tools(
    user_message: str,
    context: Optional[AgentContext] = None,
) -> List[Dict[str, Any]]:
    if is_pure_identity_chat(user_message):
        return []
    return get_tool_definitions()
