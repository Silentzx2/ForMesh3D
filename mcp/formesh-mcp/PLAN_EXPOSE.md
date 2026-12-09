# PLAN_EXPOSE: Composite MCP Tools & Skills (Exposing Repo)

**Repo**: `ForMesh3D/mcp/formesh-mcp/`  
**Purpose**: Expose composite MCP tools at `/mcp` endpoint for agent consumption

---

## 1. New Tool Files to Create

```
src/tools/
├── __init__.py          # (existing)
├── generate.py          # generate_mesh composite tool
├── texture.py           # texture_mesh composite tool
├── rig.py               # auto_rig_mesh composite tool
├── retopo.py            # retopologize_mesh composite tool
├── refine.py            # refine_mesh composite tool
├── unwrap.py            # unwrap_uv composite tool
├── segment.py           # segment_mesh composite tool
├── motion.py            # generate_motion composite tool
├── common.py            # (existing) shared helpers
├── register.py          # (existing) register new tools
└── ...                  # (existing) discovery, jobs, workflows, workspaces, assets
```

---

## 2. Composite Tool Implementation Template

Each tool file follows this structure:

```python
# src/tools/generate.py
"""Composite tool: generate_mesh - Image-to-3D with optional post-processing chain."""

from __future__ import annotations

from typing import Any
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError

from backend.client import BackendClient
from .common import backend_call, validate_id


async def _get_model_info(backend: BackendClient, model_id: str) -> dict[str, Any]:
    """Fetch model metadata including VRAM, weights status, parameters."""
    result = await backend_call(
        backend.request_json("GET", f"/api/v1/models/{model_id}/parameters")
    )
    return result if isinstance(result, dict) else {}


async def _build_generation_workflow(
    backend: BackendClient,
    workspace_id: str,
    image_file_id: str,
    model_id: str,
    retopo: bool = False,
    texture: bool = False,
    rig: bool = False,
    refine: bool = False,
    polycount: int | None = None,
    **kwargs,
) -> dict[str, Any]:
    """Build workflow DAG based on requested operations."""
    # 1. Validate model exists and check weights/VRAM
    model_info = await _get_model_info(backend, model_id)
    
    # 2. Determine polycount
    target_polycount = polycount or model_info.get("default_parameters", {}).get("target_polycount", 50000)
    
    # 3. Build nodes
    nodes = [
        {"id": "img_in", "type": "image_input"},
        {"id": "gen", "type": "image_to_3d", "parameters": {"model_id": model_id, "target_polycount": target_polycount}},
    ]
    edges = [
        {"id": "e1", "source": {"node_id": "img_in", "port_id": "image"}, "target": {"node_id": "gen", "port_id": "image"}}
    ]
    
    last_node = "gen"
    last_output = "mesh"
    
    if retopo:
        nodes.append({"id": "retopo", "type": "retopology", "parameters": {"target_polycount": target_polycount}})
        edges.append({"id": f"e_retopo", "source": {"node_id": last_node, "port_id": last_output}, "target": {"node_id": "retopo", "port_id": "mesh"}})
        last_node, last_output = "retopo", "mesh"
    
    if texture:
        nodes.append({"id": "tex", "type": "texture_pbr", "parameters": kwargs.get("texture_params", {})})
        edges.append({"id": f"e_tex", "source": {"node_id": last_node, "port_id": last_output}, "target": {"node_id": "tex", "port_id": "mesh"}})
        last_node, last_output = "tex", "mesh"
    
    if rig:
        nodes.append({"id": "rig", "type": "auto_rig", "parameters": {"target_polycount": target_polycount}})
        edges.append({"id": f"e_rig", "source": {"node_id": last_node, "port_id": last_output}, "target": {"node_id": "rig", "port_id": "mesh"}})
        last_node, last_output = "rig", "mesh"
    
    if refine:
        nodes.append({"id": "refine", "type": "mesh_refinement", "parameters": kwargs.get("refine_params", {})})
        edges.append({"id": f"e_refine", "source": {"node_id": last_node, "port_id": last_output}, "target": {"node_id": "refine", "port_id": "mesh"}})
        last_node, last_output = "refine", "mesh"
    
    nodes.append({"id": "out", "type": "output_mesh"})
    edges.append({"id": "e_out", "source": {"node_id": last_node, "port_id": last_output}, "target": {"node_id": "out", "port_id": "mesh"}})
    
    return {"nodes": nodes, "edges": edges}


async def generate_mesh(
    backend: BackendClient,
    workspace_id: str,
    image_file_id: str,
    model_id: str = "hunyuan3d_shape_v21_image_to_3d",
    retopo: bool = False,
    texture: bool = False,
    rig: bool = False,
    refine: bool = False,
    polycount: int | None = None,
    **kwargs,
) -> dict[str, Any]:
    """Generate 3D mesh from image with optional post-processing chain."""
    # 1. Validate workspace
    safe_ws = validate_id(workspace_id, "workspace_id")
    
    # 2. Check model readiness
    model_info = await _get_model_info(backend, model_id)
    if not model_info.get("weights_available", False):
        raise ToolError(f"Model '{model_id}' weights not installed. Install weights first.")
    
    # 3. VRAM check (backend reports available VRAM in model_details)
    # Agent should have checked this, but we validate
    vram_req = model_info.get("vram_requirement", 0)
    # TODO: Get actual backend VRAM capacity
    
    # 4. Build workflow
    workflow_def = await _build_generation_workflow(
        backend, safe_ws, image_file_id, model_id,
        retopo=retopo, texture=texture, rig=rig, refine=refine,
        polycount=polycount, **kwargs
    )
    
    # 5. Validate workflow
    validation = await backend_call(
        backend.request_json("POST", "/api/v1/workflows/validate", payload={
            "definition": workflow_def,
            "workspace_id": safe_ws,
            "require_model_weights": True,
        })
    )
    if not validation.get("valid", False):
        diags = validation.get("diagnostics", [])
        raise ToolError(f"Workflow validation failed: {diags}")
    
    # 6. Run workflow
    import uuid
    idempotency_key = f"gen_{uuid.uuid4().hex[:16]}"
    run_result = await backend_call(
        backend.request_json("POST", "/api/v1/workflows/runs", payload={
            "workspace_id": safe_ws,
            "idempotency_key": idempotency_key,
            "definition": workflow_def,
            "runtime_inputs": {"image_file_id": image_file_id},
            "require_model_weights": True,
        })
    )
    run_id = run_result["run"]["run_id"]
    
    # 7. Poll for completion
    import asyncio
    for attempt in range(60):  # 10 minutes max
        await asyncio.sleep(10)
        status = await backend_call(
            backend.request_json("GET", f"/api/v1/system/jobs/{run_id}")
        )
        state = status.get("state", "unknown")
        if state == "completed":
            output_file = status.get("output_file_id")
            if output_file:
                # 8. Get download URL and thumbnail
                asset = await backend_call(
                    backend.request_json("GET", f"/api/v1/file-upload/metadata/{output_file}")
                )
                return {
                    "file_id": output_file,
                    "download_url": f"/api/v1/file-upload/download/{output_file}",
                    "thumbnail_url": f"/api/v1/file-upload/thumbnail/{output_file}",
                    "mime_type": asset.get("mime_type", "model/gltf-binary"),
                    "metadata": asset,
                    "job_id": run_id,
                }
            break
        elif state == "failed":
            raise ToolError(f"Generation failed: {status.get('error', 'unknown error')}")
    
    raise ToolError("Generation timed out")
```

---

## 3. Registration in `register.py`

```python
# src/tools/register.py
from .generate import generate_mesh
from .texture import texture_mesh
from .rig import auto_rig_mesh
from .retopo import retopologize_mesh
from .refine import refine_mesh
from .unwrap import unwrap_uv
from .segment import segment_mesh
from .motion import generate_motion

def register_tools(server: FastMCP, backend: BackendClient) -> None:
    # ... existing registrations ...
    
    @server.tool()
    async def generate_mesh_tool(
        workspace_id: str,
        image_file_id: str,
        model_id: str = "hunyuan3d_shape_v21_image_to_3d",
        retopo: bool = False,
        texture: bool = False,
        rig: bool = False,
        refine: bool = False,
        polycount: int | None = None,
    ) -> dict[str, Any]:
        """Generate 3D mesh from image with optional post-processing (retopo, texture, rig, refine)."""
        return await generate_mesh(backend, workspace_id, image_file_id, model_id, retopo, texture, rig, refine, polycount)

    @server.tool()
    async def texture_mesh_tool(
        workspace_id: str,
        mesh_file_id: str,
        image_file_id: str | None = None,
        model_id: str = "hunyuan3d_paint_v21_image_mesh_painting",
        material_style: str = "realistic",
        resolution: int = 2048,
    ) -> dict[str, Any]:
        """Apply PBR texture to existing mesh."""
        return await texture_mesh(backend, workspace_id, mesh_file_id, image_file_id, model_id, material_style, resolution)

    # ... similar for rig, retopo, refine, unwrap, segment, motion
```

---

## 4. CAPABILITY_MATRIX.md Update

Add new section:

```markdown
## Composite Agent Tools (New)

| MCP Tool | Backend APIs | Behavior | Notes |
|---|---|---|---|
| `generate_mesh` | `/file-upload/image`, `/workflows/validate`, `/workflows/runs`, `/jobs/{id}`, `/file-upload/download` | Full image-to-3D pipeline with optional retopo/texture/rig/refine | One-call generation; agent selects model based on VRAM |
| `texture_mesh` | `/file-upload/image`, `/workflows/validate`, `/workflows/runs`, ... | PBR texture painting on existing mesh | Agent asks for material style, resolution |
| `auto_rig_mesh` | `/file-upload/mesh`, `/workflows/validate`, ... | Auto-rigging (skeleton + skinning) | Agent asks for target polycount |
| `retopologize_mesh` | `/file-upload/mesh`, `/workflows/validate`, ... | Quad-dominant retopology | Agent asks for target polycount, quad ratio |
| `refine_mesh` | `/file-upload/mesh`, `/file-upload/image`, ... | Hi-res geometry refinement | Agent asks for resolution, steps |
| `unwrap_uv` | `/file-upload/mesh`, ... | UV unwrapping | Agent asks for distortion threshold |
| `segment_mesh` | `/file/upload/mesh`, ... | Semantic segmentation | Agent asks for num_parts, method |
| `generate_motion` | `/motion/workspaces/...`, ... | Motion synthesis from text | Agent asks for duration, checkpoint |

All composite tools:
- Handle polling internally (10s interval, 10 min timeout)
- Return `{file_id, download_url, thumbnail_url, mime_type, metadata, job_id}`
- Validate model weights availability before run
- Check VRAM requirements against backend capacity
```

---

## 5. Skills Directory

```
skills/formesh3d/
├── SKILL.md                              # (update with composite tools)
├── commands/
│   ├── status.md                         # (existing)
│   ├── setup.md                          # (existing)
│   ├── rotate-token.md                   # (existing)
│   ├── generate.md                       # NEW: formesh3d-generate
│   ├── texture.md                        # NEW: formesh3d-texture
│   ├── rig.md                            # NEW: formesh3d-rig
│   ├── retopo.md                         # NEW: formesh3d-retopo
│   ├── refine.md                         # NEW: formesh3d-refine
│   ├── unwrap.md                         # NEW: formesh3d-unwrap
│   ├── segment.md                        # NEW: formesh3d-segment
│   └── motion.md                         # NEW: formesh3d-motion
```

### Example: `skills/formesh3d/commands/generate.md`

```markdown
---
name: formesh3d-generate
description: Generate 3D mesh from image with smart parameter selection
arguments:
  - name: image_file
    description: Path to input image file
    required: true
  - name: model
    description: Model ID (auto-selected by VRAM if omitted)
    required: false
  - name: retopo
    description: Add quad retopology? (default: false)
    required: false
  - name: texture
    description: Add PBR texturing? (default: true)
    required: false
  - name: rig
    description: Add auto-rigging? (default: false)
    required: false
  - name: refine
    description: Add hi-res refinement? (default: false)
    required: false
  - name: polycount
    description: Target triangle count (default: model default 50000)
    required: false
---

# Agent Instructions

1. **Ask for image**: "Please provide the input image file path or base64 data"
2. **Check VRAM**: Call `list_models` → check `vram_requirement` vs available VRAM
3. **Select model**: 
   - VRAM ≥ 10GB → `hunyuan3d_shape_v21_image_to_3d` (HY 2.1)
   - VRAM ≥ 6GB → `hunyuan3d_dit_v2_mini_turbo_image_to_3d` (HY 2.0 Mini)
   - VRAM < 6GB → WARN "Insufficient VRAM for available models"
4. **Ask post-processing**:
   - "Need clean quad topology for game engine? (retopo)"
   - "Need PBR textures? (texture)"
   - "Need auto-rigging for animation? (rig)"
   - "Need hi-res refinement? (refine)"
5. **Call composite tool**: `generate_mesh` with collected params
6. **Return**: file_id, download_url, thumbnail_url, metadata

# Strict Rules

- NEVER ask for token in chat
- ALWAYS check weights_available before suggesting model
- ALWAYS clamp polycount to [model.min_polycount, model.max_polycount]
- IF weights_missing → WARN "Model weights not installed; generation will fail"
```

---

## 6. Implementation Checklist

- [ ] Create 8 tool files in `src/tools/`
- [ ] Implement workflow builder + polling in each
- [ ] Register 8 new tools in `register.py`
- [ ] Update `CAPABILITY_MATRIX.md`
- [ ] Create 8 skill command files in `skills/formesh3d/commands/`
- [ ] Update `SKILL.md` with composite tool usage
- [ ] Write `PLAN_EXPOSE.md` (this file)
- [ ] Fix 404 spam logging
- [ ] Audit implicit state
- [ ] Run unit tests
- [ ] Deep test with multi-agent