#!/usr/bin/env bash
# Stop ForMesh3D full stack including tunnels

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

GREEN='\033[0;32m'; CYAN='\033[0;36m'; NC='\033[0m'
log() { printf "${GREEN}[STOP_ALL]${NC} %s\n" "$*"; }
info() { printf "${CYAN}[INFO]${NC}  %s\n" "$*"; }

# Stop tunnels
for pid_file in "$PROJECT_ROOT/.pids/tunnel_api.pid" "$PROJECT_ROOT/.pids/tunnel_mcp.pid"; do
    if [[ -f "$pid_file" ]]; then
        pid=$(cat "$pid_file" 2>/dev/null || true)
        if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
            info "Stopping tunnel (PID $pid)..."
            kill -TERM "$pid" 2>/dev/null || true
        fi
        rm -f "$pid_file"
    fi
done

# Stop main stack
bash "$SCRIPT_DIR/stop.sh"

# Stop MCP if running separately
if [[ -f "$PROJECT_ROOT/.pids/mcp.pid" ]]; then
    bash "$SCRIPT_DIR/stop_mcp.sh"
fi

log "All services stopped."