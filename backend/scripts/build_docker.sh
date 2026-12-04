#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
command -v docker >/dev/null 2>&1 || { echo "[ERROR] Docker is required." >&2; exit 1; }
exec docker compose -f "$ROOT/docker-compose.yml" build "$@"
