#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PID_FILE="$PROJECT_ROOT/.pids/mcp.pid"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

log() { printf "${GREEN}[MCP STOP]${NC} %s\n" "$*"; }
info() { printf "${CYAN}[INFO]${NC} %s\n" "$*"; }
warn() { printf "${YELLOW}[WARN]${NC} %s\n" "$*" >&2; }

if [[ ! -f "$PID_FILE" ]]; then
  info "No MCP PID file; MCP is not recorded as running."
  exit 0
fi

pid=$(cat "$PID_FILE" 2>/dev/null || true)
if [[ ! "$pid" =~ ^[0-9]+$ ]] || ! kill -0 "$pid" 2>/dev/null; then
  rm -f "$PID_FILE"
  info "Removed stale MCP PID file."
  exit 0
fi

process_args=$(ps -p "$pid" -o args= 2>/dev/null || true)
if [[ "$process_args" != *"-m server"* ]]; then
  warn "PID file no longer identifies the MCP process; leaving PID $pid untouched."
  rm -f "$PID_FILE"
  exit 0
fi

info "Stopping verified MCP process (PID $pid)..."
kill -TERM "$pid" 2>/dev/null || true
for _ in {1..10}; do
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done

if kill -0 "$pid" 2>/dev/null; then
  process_args=$(ps -p "$pid" -o args= 2>/dev/null || true)
  if [[ "$process_args" == *"-m server"* ]]; then
    warn "MCP did not exit gracefully; terminating only its verified PID."
    kill -KILL "$pid" 2>/dev/null || true
  fi
fi

rm -f "$PID_FILE"
log "MCP stopped. Other ForMesh3D services were not touched."
