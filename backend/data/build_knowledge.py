"""Build the structured SQLite + FTS5 knowledge database for the ForMesh3D Agent."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

ENTRIES = [
    {
        "id": "overview",
        "category": "overview",
        "title": "What is ForMesh3D (Unified AI 3D Studio)",
        "tags": "formesh3d overview what is studio features links github preview colab kaggle",
        "summary": (
            "ForMesh3D is a personal, self-hosted AI 3D asset studio that acts as one unified engine "
            "to generate, retopologize, UV-unwrap, optimize (LOD/collision/bake), rig, animate, inspect, and export 3D assets."
        ),
        "details": (
            "Instead of juggling separate tools, ForMesh3D unifies browser 3D inspection (Three.js), AI generation models, "
            "CPU game-ready tools, Node Workflows, and persistent SQLite workspace storage. "
            "Explore full source code and docs on GitHub: https://github.com/Silentzx2/ForMesh3D"
        ),
        "diagram": "",
        "links": [
            {"label": "GitHub", "url": "https://github.com/Silentzx2/ForMesh3D"},
            {"label": "Live Preview", "url": "https://formesh3d-preview.netlify.app/workspace/generate"},
            {"label": "Colab Notebook", "url": "https://colab.research.google.com/github/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb"},
        ],
    },
    {
        "id": "owner",
        "category": "owner",
        "title": "ForMesh3D Owner and Creator",
        "tags": "owner creator author made built developer silentzx2 github repo",
        "summary": "ForMesh3D is created and owned by Silentzx2 as a self-hosted personal 3D asset studio.",
        "details": (
            "Owner / Creator: Silentzx2. Official repository: https://github.com/Silentzx2/ForMesh3D. "
            "If you want to inspect commits, issues, or the full source implementation, check the GitHub repository directly."
        ),
        "diagram": "",
        "image_path": "",
        "links": [
            {"label": "GitHub Repo", "url": "https://github.com/Silentzx2/ForMesh3D"},
        ],
    },
    {
        "id": "architecture",
        "category": "architecture",
        "title": "How ForMesh3D Works (Unified Engine Flow & Diagram)",
        "tags": "how it works architecture flow diagram flowchart engine internal pipeline",
        "summary": (
            "ForMesh3D runs as one unified engine: the browser Studio submits your asset task to the API, "
            "the GPU-aware scheduler routes it to the right AI model or CPU tool, saves results in SQLite storage, "
            "and streams them back to the 3D viewport."
        ),
        "details": (
            "Normal flow: Upload an image or mesh -> pick a tool/model -> scheduler allocates GPU/CPU resources -> "
            "retained result opens in the Three.js viewport ready for export. "
            "For deep code-level details, inspect the repository on GitHub: https://github.com/Silentzx2/ForMesh3D"
        ),
        "diagram": (
            "```text\n"
            "[Browser Studio (Next.js + Three.js Viewport)]\n"
            "                     |\n"
            "                     v\n"
            "[FastAPI Gateway (/api/v1)] <---> [SQLite State & Workspace Storage]\n"
            "                     |\n"
            "                     v\n"
            "[GPU-Aware Scheduler & VRAM Planner]\n"
            "                     |\n"
            "                     v\n"
            "[Unified 3D Engine (AI Adapters + CPU Tools)]\n"
            "  Generate | Retopo | UV | LOD | Collision | Bake | Rig | Motion\n"
            "                     |\n"
            "                     v\n"
            "[Retained Asset] ---> [Live 3D Viewport & Game Engine Export]\n"
            "```"
        ),
        "links": [
            {"label": "GitHub Source", "url": "https://github.com/Silentzx2/ForMesh3D"},
        ],
    },
    {
        "id": "structure",
        "category": "structure",
        "title": "Project Folder & File Structure Map",
        "tags": "files folders directory structure where is located code map",
        "summary": (
            "High-level project layout: UI lives in app/, components/, features/workspace/; "
            "API, scheduler, models, and services live in backend/; static guide assets live in public/agent/; "
            "setup/start scripts live in scripts/."
        ),
        "details": (
            "- `app/`, `components/`, `features/workspace/`, `services/`: Next.js + React UI, Three.js viewport, panels, and Workflow Editor.\n"
            "- `backend/`: FastAPI routers, GPU scheduler, model adapters, LOD/Collision/Bake/Export services, and SQLite DB.\n"
            "- `public/agent/`: Agent avatar and guide images served at `/agent/*`.\n"
            "- `scripts/`, `Docs/`, `mcp/formesh-mcp/`: Install/start scripts, documentation, and MCP server.\n"
            "Full tree on GitHub: https://github.com/Silentzx2/ForMesh3D"
        ),
        "diagram": "",
        "image_path": "",
        "links": [
            {"label": "GitHub Repo", "url": "https://github.com/Silentzx2/ForMesh3D"},
        ],
    },
    {
        "id": "workflows-tools",
        "category": "workflows",
        "title": "3D Tools, Game-Ready Pipeline, and Node Workflows",
        "tags": "tools pipeline workflows lod collision bake retopology uv rigging animation export ue5 unity godot",
        "summary": (
            "ForMesh3D supports Image-to-3D generation, PBR texturing, quad retopology, Smart UV, segmentation, "
            "LOD1-LOD3, collision proxies, Blender Cycles baking (Normal/AO/Curvature/ORM), rigging/motion, "
            "visual Node Workflows, and Game Engine Pack export (UE5, Unity, Godot 4, Generic glTF)."
        ),
        "details": (
            "Each tool preserves your source mesh non-destructively and retains derived outputs under the workspace. "
            "The Node Workflow Editor chains typed IMAGE, MESH, and TEXT stages sequentially through the scheduler, "
            "and Mesh Viewer Export packages visual meshes, LODs, colliders, and baked maps together."
        ),
        "diagram": "",
        "links": [
            {"label": "GitHub", "url": "https://github.com/Silentzx2/ForMesh3D"},
        ],
    },
    {
        "id": "setup-runtime",
        "category": "setup",
        "title": "Installation, Setup, Runtime Modes, and Colab",
        "tags": "setup install start restart docker colab kaggle cuda cpu singleworker multiworker mcp",
        "summary": (
            "Install dependencies explicitly with `bash scripts/setup.sh` (`--cpu` or `--cuda`, plus `--agent` for Agent runtime), "
            "and start or restart all services cleanly with `bash scripts/start.sh` / `bash scripts/restart.sh`."
        ),
        "details": (
            "Runtime supports Single-worker (one process) and Multi-worker (API + Redis + separate scheduler service), "
            "plus Docker Compose (publishes Studio on port 3000) and a Colab/Kaggle testing notebook (`Notebook/ForMesh3D.ipynb`). "
            "MCP connects via the Studio `/mcp` route protected by a personal Bearer token from the header Connect button."
        ),
        "diagram": "",
        "image_path": "",
        "links": [
            {"label": "Colab Notebook", "url": "https://colab.research.google.com/github/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb"},
            {"label": "Kaggle Notebook", "url": "https://www.kaggle.com/kernels/welcome?src=https://github.com/Silentzx2/ForMesh3D/blob/dev/Notebook/ForMesh3D.ipynb"},
        ],
    },
    {
        "id": "agent-hina",
        "category": "agent",
        "title": "Agent Mode and Hina Assistant",
        "tags": "agent hina chat settings avatar llama.cpp qwen3 thinking",
        "summary": (
            "Agent mode (`/workspace/agent`) is powered by a local llama.cpp runtime "
            "with GPU-first admission and automatic CPU fallback, SQLite-persisted chat threads (`/c/<id>`), and customizable persona settings."
        ),
        "details": (
            "Hina can run workspace 3D tools, search this structured knowledge DB on demand without filling context, "
            "and customize her name, avatar, tone, and sampling parameters in Agent Settings."
        ),
        "diagram": "",
        "links": [],
    },
    {
        "id": "rules-safety",
        "category": "rules",
        "title": "ForMesh3D Rules, Persistence Authority, and Limitations",
        "tags": "rules persistence sqlite delete permanent model readiness limitations verify mistakes",
        "summary": (
            "Key rules: SQLite is the single source of truth for workspaces/assets/jobs/chats; "
            "deletions are permanent (no trash/restore); registered models still require local checkpoints/GPU readiness."
        ),
        "details": (
            "- **Persistence:** SQLite owns all state; filesystem files are projections.\n"
            "- **Permanent delete:** Deleting a workspace or asset removes it permanently.\n"
            "- **Model readiness:** Registry enablement alone does not guarantee checkpoints are installed locally.\n"
            "- **Verification:** AI can make mistakes — verify critical outputs, readiness, and source details on GitHub."
        ),
        "diagram": "",
        "image_path": "",
        "links": [
            {"label": "GitHub", "url": "https://github.com/Silentzx2/ForMesh3D"},
        ],
    },
]


IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}


def discover_agent_media(project_root: Path) -> list[dict]:
    """Scan public/agent/{guides,examples} dynamically (no hardcoded image list)."""
    agent_dir = project_root / "public" / "agent"
    items: list[dict] = []
    for folder in ("guides", "examples"):
        sub = agent_dir / folder
        if not sub.is_dir():
            continue
        for file_path in sorted(sub.iterdir()):
            if not file_path.is_file() or file_path.suffix.lower() not in IMAGE_EXTS:
                continue
            stem = file_path.stem
            words = stem.replace("-", " ").replace("_", " ").strip()
            rel_url = f"/agent/{folder}/{file_path.name}"
            items.append(
                {
                    "id": f"media:{folder}:{stem}",
                    "category": folder,
                    "title": f"{words.title()} ({folder[:-1].title()} Visual)",
                    "tags": f"{folder} {words} image screenshot visual guide example formesh3d",
                    "summary": f"Visual {folder[:-1]} reference for {words}.",
                    "details": "",
                    "diagram": "",
                    "image_path": rel_url,
                    "links": [],
                }
            )
    return items


def sync_dynamic_media(conn: sqlite3.Connection, project_root: Path) -> None:
    """Sync public/agent/{guides,examples} + backend/data/notes/*.md into knowledge DB."""
    conn.execute(
        "CREATE TABLE IF NOT EXISTS knowledge_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
    )
    media_items = discover_agent_media(project_root)
    notes_dir = project_root / "backend" / "data" / "notes"
    note_files = sorted(notes_dir.glob("*.md")) if notes_dir.is_dir() else []

    fp_parts = [f"m:{item['image_path']}" for item in media_items]
    fp_parts.extend(f"n:{p.name}:{p.stat().st_mtime_ns}" for p in note_files if p.is_file())
    fingerprint = "|".join(fp_parts)

    row = conn.execute("SELECT value FROM knowledge_meta WHERE key = 'dynamic_fp'").fetchone()
    if row and row[0] == fingerprint:
        return

    conn.execute("DELETE FROM knowledge_entries WHERE id LIKE 'media:%' OR id LIKE 'note:%'")
    conn.execute("DELETE FROM knowledge_fts WHERE entry_id LIKE 'media:%' OR entry_id LIKE 'note:%'")

    dynamic_entries = list(media_items)
    for note_path in note_files:
        text = note_path.read_text(encoding="utf-8", errors="ignore")
        heading = note_path.stem.replace("-", " ").replace("_", " ").title()
        body_lines: list[str] = []
        idx = 0
        for line in text.splitlines():
            if line.startswith("#"):
                body = "\n".join(body_lines).strip()
                if body:
                    idx += 1
                    dynamic_entries.append(
                        {
                            "id": f"note:{note_path.stem}:{idx}",
                            "category": "notes",
                            "title": heading,
                            "tags": f"note {note_path.stem} {heading.lower()}",
                            "summary": body[:280],
                            "details": body[280:900],
                            "diagram": "",
                            "image_path": "",
                            "links": [],
                        }
                    )
                body_lines = []
                heading = line.lstrip("# ").strip() or heading
            else:
                body_lines.append(line)
        body = "\n".join(body_lines).strip()
        if body:
            idx += 1
            dynamic_entries.append(
                {
                    "id": f"note:{note_path.stem}:{idx}",
                    "category": "notes",
                    "title": heading,
                    "tags": f"note {note_path.stem} {heading.lower()}",
                    "summary": body[:280],
                    "details": body[280:900],
                    "diagram": "",
                    "image_path": "",
                    "links": [],
                }
            )

    for entry in dynamic_entries:
        conn.execute(
            """
            INSERT INTO knowledge_entries
            (id, category, title, tags, summary, details, diagram, image_path, links_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry["id"],
                entry["category"],
                entry["title"],
                entry["tags"],
                entry["summary"],
                entry["details"],
                entry["diagram"],
                entry["image_path"],
                json.dumps(entry["links"]),
            ),
        )
        conn.execute(
            """
            INSERT INTO knowledge_fts (entry_id, title, tags, summary, details)
            VALUES (?, ?, ?, ?, ?)
            """,
            (entry["id"], entry["title"], entry["tags"], entry["summary"], entry["details"]),
        )

    conn.execute(
        "INSERT OR REPLACE INTO knowledge_meta (key, value) VALUES ('dynamic_fp', ?)",
        (fingerprint,),
    )
    conn.commit()


def build_db(db_path: Path) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    if db_path.exists():
        db_path.unlink()

    project_root = db_path.resolve().parents[2]
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            """
            CREATE TABLE knowledge_entries (
                id TEXT PRIMARY KEY,
                category TEXT NOT NULL,
                title TEXT NOT NULL,
                tags TEXT NOT NULL,
                summary TEXT NOT NULL,
                details TEXT NOT NULL,
                diagram TEXT NOT NULL DEFAULT '',
                image_path TEXT NOT NULL DEFAULT '',
                links_json TEXT NOT NULL DEFAULT '[]'
            )
            """
        )
        conn.execute(
            """
            CREATE VIRTUAL TABLE knowledge_fts USING fts5(
                entry_id UNINDEXED,
                title,
                tags,
                summary,
                details,
                tokenize='porter unicode61'
            )
            """
        )

        for entry in ENTRIES:
            conn.execute(
                """
                INSERT INTO knowledge_entries
                (id, category, title, tags, summary, details, diagram, image_path, links_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry["id"],
                    entry["category"],
                    entry["title"],
                    entry["tags"],
                    entry["summary"],
                    entry["details"],
                    entry["diagram"],
                    entry.get("image_path", ""),
                    json.dumps(entry["links"]),
                ),
            )
            conn.execute(
                """
                INSERT INTO knowledge_fts (entry_id, title, tags, summary, details)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    entry["id"],
                    entry["title"],
                    entry["tags"],
                    entry["summary"],
                    entry["details"],
                ),
            )

        sync_dynamic_media(conn, project_root)
        conn.commit()
    finally:
        conn.close()


if __name__ == "__main__":
    out_path = Path(__file__).resolve().parent / "agent_knowledge.db"
    build_db(out_path)
    print(f"Built {out_path} ({len(ENTRIES)} entries)")
