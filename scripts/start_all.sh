#!/usr/bin/env bash
# Start ForMesh3D full stack with optional cloudflare tunnels
# Usage: ./start_all.sh [--tunnel] [--tunnel-mcp] [--public-domain example.com]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Colors
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
log() { printf "${GREEN}[START_ALL]${NC} %s\n" "$*"; }
info() { printf "${CYAN}[INFO]${NC}  %s\n" "$*"; }
warn() { printf "${YELLOW}[WARN]${NC}  %s\n" "$*" >&2; }
err() { printf "${RED}[ERR]${NC}  %s\n" "$*" >&2; }

# Defaults
DO_TUNNEL_API=false
DO_TUNNEL_MCP=false
PUBLIC_DOMAIN=""

# Parse args
while [[ $# -gt 0 ]]; do
    case $1 in
        --tunnel) DO_TUNNEL_API=true; shift ;;
        --tunnel-mcp) DO_TUNNEL_MCP=true; shift ;;
        --public-domain) PUBLIC_DOMAIN="$2"; shift 2 ;;
        --tunnel-all) DO_TUNNEL_API=true; DO_TUNNEL_MCP=true; shift ;;
        *) err "Unknown option: $1"; exit 1 ;;
    esac
done

# Load .env if exists
if [[ -f "$PROJECT_ROOT/.env" ]]; then
    set -a
    # shellcheck source=/dev/null
    source "$PROJECT_ROOT/.env"
    set +a
fi

# Resolve Python
PYTHON_EXEC="${PYTHON_EXEC:-$(command -v python3)}"
if [[ ! -x "$PYTHON_EXEC" ]]; then
    err "Python not found. Set PYTHON_EXEC or install python3."
    exit 1
fi

# Start core stack (FastAPI + Frontend + Redis)
log "Starting core ForMesh3D stack..."
bash "$SCRIPT_DIR/start.sh"

# Wait for backend health
for i in {1..30}; do
    if curl -fsS "http://127.0.0.1:7842/api/v1/system/health" >/dev/null 2>&1; then
        info "Backend healthy"
        break
    fi
    sleep 1
    [[ $i -eq 30 ]] && { err "Backend failed to start"; exit 1; }
done

# Start MCP server (always local)
log "Starting MCP server on :8765..."
cd "$PROJECT_ROOT/mcp/formesh-mcp"
FORMESH_MCP_ENABLED="${FORMESH_MCP_ENABLED:-true}" \
FORMESH_MCP_TOKEN="${FORMESH_MCP_TOKEN:-}" \
FORMESH_MCP_BACKEND_URL="${FORMESH_MCP_BACKEND_URL:-http://127.0.0.1:7842}" \
FORMESH_MCP_HOST="${FORMESH_MCP_HOST:-}" \
FORMESH_MCP_PORT="${FORMESH_MCP_PORT:-8765}" \
FORMESH_MCP_ALLOWED_HOSTS="${FORMESH_MCP_ALLOWED_HOSTS:-*}" \
FORMESH_MCP_ALLOWED_ORIGINS="${FORMESH_MCP_ALLOWED_ORIGINS:-*}" \
PYTHONPATH="$PROJECT_ROOT/mcp/formesh-mcp/src" \
nohup "$PYTHON_EXEC" -m server > "$PROJECT_ROOT/logs/mcp.log" 2>&1 &
MCP_PID=$!
echo "$MCP_PID" > "$PROJECT_ROOT/.pids/mcp.pid"
cd "$PROJECT_ROOT"

# Wait for MCP health
for i in {1..20}; do
    if curl -fsS "http://127.0.0.1:8765/health" >/dev/null 2>&1; then
        info "MCP server healthy"
        break
    fi
    sleep 1
    [[ $i -eq 20 ]] && { err "MCP failed to start"; exit 1; }
done

API_URL="http://127.0.0.1:7842"
MCP_URL="http://127.0.0.1:8765/mcp"

# Optional: Cloudflare tunnels
if [[ "$DO_TUNNEL_API" == "true" ]]; then
    log "Starting cloudflare tunnel for API (port 7842)..."
    if ! command -v cloudflared >/dev/null; then
        err "cloudflared not installed. Install: https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation/"
    else
        nohup cloudflared tunnel --url http://localhost:7842 > "$PROJECT_ROOT/logs/tunnel_api.log" 2>&1 &
        TUNNEL_API_PID=$!
        echo "$TUNNEL_API_PID" > "$PROJECT_ROOT/.pids/tunnel_api.pid"
        # Wait for URL
        for i in {1..30}; do
            if grep -q "trycloudflare.com" "$PROJECT_ROOT/logs/tunnel_api.log" 2>/dev/null; then
                TUNNEL_API_URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$PROJECT_ROOT/logs/tunnel_api.log" | head -1)
                info "API tunnel: $TUNNEL_API_URL"
                API_URL="$TUNNEL_API_URL"
                break
            fi
            sleep 1
        done
    fi
fi

if [[ "$DO_TUNNEL_MCP" == "true" ]]; then
    log "Starting cloudflare tunnel for MCP (port 8765)..."
    if ! command -v cloudflared >/dev/null; then
        err "cloudflared not installed"
    else
        nohup cloudflared tunnel --url http://localhost:8765 > "$PROJECT_ROOT/logs/tunnel_mcp.log" 2>&1 &
        TUNNEL_MCP_PID=$!
        echo "$TUNNEL_MCP_PID" > "$PROJECT_ROOT/.pids/tunnel_mcp.pid"
        for i in {1..30}; do
            if grep -q "trycloudflare.com" "$PROJECT_ROOT/logs/tunnel_mcp.log" 2>/dev/null; then
                TUNNEL_MCP_URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$PROJECT_ROOT/logs/tunnel_mcp.log" | head -1)
                info "MCP tunnel: ${TUNNEL_MCP_URL}/mcp"
                MCP_URL="${TUNNEL_MCP_URL}/mcp"
                break
            fi
            sleep 1
        done
    fi
fi

# If public domain provided, update .env for production
if [[ -n "$PUBLIC_DOMAIN" ]]; then
    log "Configuring for public domain: $PUBLIC_DOMAIN"
    sed -i "s|^FORMESH_MCP_ALLOWED_HOSTS=.*|FORMESH_MCP_ALLOWED_HOSTS=$PUBLIC_DOMAIN|" "$PROJECT_ROOT/.env"
    sed -i "s|^FORMESH_MCP_ALLOWED_ORIGINS=.*|FORMESH_MCP_ALLOWED_ORIGINS=https://$PUBLIC_DOMAIN|" "$PROJECT_ROOT/.env"
    sed -i "s|^FORMESH_MCP_BACKEND_URL=.*|FORMESH_MCP_BACKEND_URL=https://$PUBLIC_DOMAIN|" "$PROJECT_ROOT/.env"
fi

# Summary
echo ""
echo "╔══════════════════════════════════════════════════════════════╗"
echo "║  ForMesh3D Running                                           ║"
echo "╠══════════════════════════════════════════════════════════════╣"
echo "║  Frontend:      http://127.0.0.1:3000                         ║"
echo "║  Backend API:   $API_URL                                      ║"
echo "║  MCP Server:    $MCP_URL                                      ║"
echo "║  Token:         ${FORMESH_MCP_TOKEN:-(not set)}               ║"
echo "╚══════════════════════════════════════════════════════════════╝"
echo ""
echo "Stop all: bash $SCRIPT_DIR/stop_all.sh"
echo "Logs: tail -f $PROJECT_ROOT/logs/master.log"
echo "      tail -f $PROJECT_ROOT/logs/mcp.log"