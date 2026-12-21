"""Build the local project-knowledge SQLite + FTS5 database.

Indexes the canonical maintained ForMesh3D documentation sources.
The complete source text is retained in knowledge_documents; FTS5 searches
heading-aware chunks so retrieval stays relevant and bounded.
"""
from __future__ import annotations

import hashlib
import os
import re
import sqlite3
from pathlib import Path

SOURCES = (
    ("README.md", "ForMesh3D README"),
    ("Docs/ARCHITECTURE.md", "ForMesh3D Architecture"),
    ("Docs/api-documentation.md", "ForMesh3D API Route Guide"),
    ("Docs/PRD.md", "ForMesh3D Product Requirements"),
    ("Docs/DESIGN.md", "ForMesh3D UI Design System"),
    ("Docs/DECISIONS.md", "ForMesh3D Active Architecture Decisions"),
    ("Docs/MEMORY.md", "ForMesh3D Project Memory"),
)
CHUNK_CHARS = 2200
HEADING_RE = re.compile(r"^#{1,6}\s+(.+?)\s*#*\s*$")


def iter_markdown_chunks(document: str):
    """Yield (section, text) chunks without dropping source characters."""
    section = "Introduction"
    lines: list[str] = []
    size = 0

    def emit():
        return "".join(lines)

    for line in document.splitlines(keepends=True):
        heading = HEADING_RE.match(line.strip())
        if heading and lines:
            yield section, emit()
            lines = []
            size = 0
        if heading:
            section = heading.group(1).strip()

        if len(line) > CHUNK_CHARS:
            if lines:
                yield section, emit()
                lines = []
                size = 0
            for offset in range(0, len(line), CHUNK_CHARS):
                yield section, line[offset:offset + CHUNK_CHARS]
            continue

        if lines and size + len(line) > CHUNK_CHARS:
            yield section, emit()
            lines = []
            size = 0
        lines.append(line)
        size += len(line)

    if lines:
        yield section, emit()


def build_db(db_path: Path, project_root: Path | None = None) -> dict[str, int]:
    """Build atomically from the canonical maintained Markdown documents."""
    db_path = Path(db_path)
    root = Path(project_root) if project_root else Path(__file__).resolve().parents[2]
    db_path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = db_path.with_name(f".{db_path.name}.building")
    temporary_path.unlink(missing_ok=True)

    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(str(temporary_path))
        conn.execute("PRAGMA journal_mode=DELETE")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(
            """
            CREATE TABLE knowledge_documents (
                source_path TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                sha256 TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE knowledge_chunks (
                id INTEGER PRIMARY KEY,
                source_path TEXT NOT NULL REFERENCES knowledge_documents(source_path),
                title TEXT NOT NULL,
                section TEXT NOT NULL,
                chunk_index INTEGER NOT NULL,
                content TEXT NOT NULL,
                UNIQUE(source_path, chunk_index)
            )
            """
        )
        conn.execute(
            """
            CREATE VIRTUAL TABLE knowledge_fts USING fts5(
                title,
                source_path,
                section,
                content,
                tokenize='porter unicode61',
                prefix='2 3 4'
            )
            """
        )

        document_count = 0
        chunk_count = 0
        for source_path, title in SOURCES:
            absolute_path = root / source_path
            if not absolute_path.is_file():
                raise FileNotFoundError(f"Required knowledge source is missing: {absolute_path}")
            content = absolute_path.read_text(encoding="utf-8")
            digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
            conn.execute(
                "INSERT INTO knowledge_documents(source_path, title, content, sha256) VALUES (?, ?, ?, ?)",
                (source_path, title, content, digest),
            )
            document_count += 1

            for chunk_index, (section, chunk) in enumerate(iter_markdown_chunks(content)):
                cursor = conn.execute(
                    """
                    INSERT INTO knowledge_chunks(source_path, title, section, chunk_index, content)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (source_path, title, section, chunk_index, chunk),
                )
                chunk_id = cursor.lastrowid
                conn.execute(
                    """
                    INSERT INTO knowledge_fts(rowid, title, source_path, section, content)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (chunk_id, title, source_path, section, chunk),
                )
                chunk_count += 1

        conn.execute("PRAGMA user_version=2")
        conn.commit()
        conn.close()
        conn = None
        os.replace(temporary_path, db_path)
        return {"documents": document_count, "chunks": chunk_count}
    except Exception:
        if conn is not None:
            conn.close()
        temporary_path.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    output = Path(__file__).resolve().parent / "agent_knowledge.db"
    counts = build_db(output)
    print(f"Built {output}: {counts['documents']} documents, {counts['chunks']} searchable chunks")
