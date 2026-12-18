#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

# shellcheck source=scripts/lib/mcp_config.sh
source "$PROJECT_ROOT/scripts/lib/mcp_config.sh"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; MAGENTA='\033[0;35m'; WHITE='\033[1;37m'; DIM='\033[2m'; BOLD='\033[1m'; NC='\033[0m'
log(){ printf "${GREEN}[START]${NC} %s\n" "$*"; }
info(){ printf "${CYAN}[INFO]${NC}  %s\n" "$*"; }
warn(){ printf "${YELLOW}[WARN]${NC}  %s\n" "$*"; }
fail(){ printf "${RED}[ERROR]${NC} %s\n" "$*" >&2; exit 1; }
section(){ printf "\n${MAGENTA}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}\n${WHITE}${BOLD}  %s${NC}\n${MAGENTA}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}\n" "$*"; }

banner(){
  printf "${CYAN}\n"
  cat <<'ART'
  ╔══════════════════════════════════════════════════════════════╗
  ║                     FORMESH 3D                             ║
  ║                 starting services...                       ║
  ╚══════════════════════════════════════════════════════════════╝
ART
  printf "${NC}\n"
}

# Load environment variables (auto-copy from .env.example if missing)
if [[ ! -f "$PROJECT_ROOT/.env" && -f "$PROJECT_ROOT/.env.example" ]]; then
  cp "$PROJECT_ROOT/.env.example" "$PROJECT_ROOT/.env"
  log "Created .env from .env.example"
fi
if [[ -f "$PROJECT_ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$PROJECT_ROOT/.env"
  set +a
  [[ -z "${GITHUB_TOKEN:-}" || -z "${GITHUB_TOKEN// /}" ]] && unset GITHUB_TOKEN
  [[ -z "${GH_TOKEN:-}" || -z "${GH_TOKEN// /}" ]] && unset GH_TOKEN
  [[ -z "${HF_TOKEN:-}" || -z "${HF_TOKEN// /}" ]] && unset HF_TOKEN
  [[ -z "${HUGGINGFACE_TOKEN:-}" || -z "${HUGGINGFACE_TOKEN// /}" ]] && unset HUGGINGFACE_TOKEN
  if [[ -n "${HF_TOKEN:-}" && -z "${HUGGINGFACE_TOKEN:-}" ]]; then
    export HUGGINGFACE_TOKEN="$HF_TOKEN"
  elif [[ -n "${HUGGINGFACE_TOKEN:-}" && -z "${HF_TOKEN:-}" ]]; then
    export HF_TOKEN="$HUGGINGFACE_TOKEN"
  fi
fi

# Auto-generate API key if missing (secure-by-default for tunnel exposure)
if [[ -z "${P3D_API_KEY:-}" ]]; then
    GENERATED_API_KEY="$(python3 -c "import secrets; print(secrets.token_urlsafe(32))" 2>/dev/null || openssl rand -base64 24 | tr -d '\n=+/')"
    if [[ -f "$PROJECT_ROOT/.env" ]]; then
        grep -v '^P3D_API_KEY=' "$PROJECT_ROOT/.env" > "$PROJECT_ROOT/.env.tmp" 2>/dev/null || true
        echo "P3D_API_KEY=${GENERATED_API_KEY}" >> "$PROJECT_ROOT/.env.tmp"
        mv "$PROJECT_ROOT/.env.tmp" "$PROJECT_ROOT/.env"
    else
        echo "P3D_API_KEY=${GENERATED_API_KEY}" > "$PROJECT_ROOT/.env"
    fi
    export P3D_API_KEY="${GENERATED_API_KEY}"
    info "Auto-generated P3D_API_KEY and saved to .env"
fi

# Export runtime environment defaults for workers and scheduler
export OMP_NUM_THREADS="${OMP_NUM_THREADS:-8}"

# Compute mode: export CUDA_VISIBLE_DEVICES="" and FORMASH3D_COMPUTE=cpu when no GPU
if [[ -z "${CUDA_VISIBLE_DEVICES:-}" ]]; then
  if command -v nvidia-smi >/dev/null 2>&1; then
    NUM_GPUS=$(nvidia-smi -L 2>/dev/null | wc -l)
    if [[ "$NUM_GPUS" -gt 1 ]]; then
      export CUDA_VISIBLE_DEVICES=$(seq -s, 0 $((NUM_GPUS - 1)))
    elif [[ "$NUM_GPUS" -eq 1 ]]; then
      export CUDA_VISIBLE_DEVICES="0"
    fi
  fi
fi

# In CPU mode, explicitly export CUDA_VISIBLE_DEVICES="" and FORMASH3D_COMPUTE=cpu
if [[ "${FORMASH3D_COMPUTE:-}" == "cpu" ]]; then
  export CUDA_VISIBLE_DEVICES=""
  export FORMASH3D_COMPUTE=cpu
  log "Compute mode: cpu — CUDA_VISIBLE_DEVICES cleared."
fi

# Ensure bun is on PATH if installed
BUN_INSTALL_DIR="${BUN_INSTALL:-$HOME/.bun}"
[[ -d "$BUN_INSTALL_DIR/bin" ]] && export PATH="$BUN_INSTALL_DIR/bin:$PATH"

PID_DIR="$PROJECT_ROOT/.pids"
LOG_DIR="$PROJECT_ROOT/logs"
mkdir -p "$PID_DIR" "$LOG_DIR"
# Keep startup/build status visible and persisted in the master log.
exec > >(tee -a "$LOG_DIR/master.log") 2>&1

BACKEND_URL="${BACKEND_URL:-http://127.0.0.1:7842}"
FRONTEND_URL="${FRONTEND_URL:-http://127.0.0.1:3000}"

write_pid(){ printf '%s\n' "$2" > "$1"; }

is_alive(){ [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null; }


start_redis(){
  section "1/2 Redis"
  local redis_url="${REDIS_URL:-redis://localhost:6379/0}"

  if command -v redis-cli >/dev/null 2>&1 && redis-cli -u "$redis_url" ping >/dev/null 2>&1; then
    log "Redis is already running."
    # Only redirect a local Redis process; a remote server has its own filesystem/log sink.
    case "$redis_url" in
      redis://localhost*|redis://127.0.0.1*|redis://\[::1\]*)
        if redis-cli -u "$redis_url" CONFIG SET logfile "$LOG_DIR/master.log" >/dev/null 2>&1; then
          redis-cli -u "$redis_url" CONFIG SET syslog-enabled no >/dev/null 2>&1 || true
          log "Local Redis logs routed to $LOG_DIR/master.log"
        else
          warn "Redis rejected runtime log redirection; its external logging configuration is unchanged."
        fi
        ;;
    esac
    return 0
  fi

  if ! command -v redis-server >/dev/null 2>&1 || ! command -v redis-cli >/dev/null 2>&1; then
    info "Redis not found. Installing Redis tools..."
    local sudo_cmd=""
    command -v sudo >/dev/null 2>&1 && sudo_cmd="sudo"
    if command -v apt-get >/dev/null 2>&1; then
      $sudo_cmd apt-get update -qq 2>/dev/null || true
      $sudo_cmd apt-get install -y --no-install-recommends redis-server redis-tools 2>>"$LOG_DIR/master.log" || true
    fi
  fi

  if ! command -v redis-server >/dev/null 2>&1 || ! command -v redis-cli >/dev/null 2>&1; then
    fail "Redis is unavailable. Install Redis and rerun setup."
  fi

  info "Starting project-managed Redis with logs in $LOG_DIR/master.log..."
  redis-server --daemonize yes --bind 127.0.0.1 --port 6379 --save '' --appendonly no \
    --logfile "$LOG_DIR/master.log" >> "$LOG_DIR/master.log" 2>&1 || true
  sleep 1

  if redis-cli -u "$redis_url" ping >/dev/null 2>&1; then
    log "Redis is ready."
  else
    fail "Redis is unavailable. Inspect $LOG_DIR/master.log."
  fi
}

start_backend() {
  section "2/2 Backend API"

  local script="$PROJECT_ROOT/backend/scripts/run_server.sh"
  [[ -f "$script" ]] || fail "run_server.sh not found at $script"
  chmod +x "$script" 2>/dev/null || true

  for attempt in 1 2; do
    if [[ -f "$PID_DIR/backend.pid" ]] && is_alive "$(cat "$PID_DIR/backend.pid" 2>/dev/null || true)" && curl -fsS --max-time 2 "$BACKEND_URL/health" >/dev/null 2>&1; then
      log "Backend already running and healthy: $BACKEND_URL"
      return 0
    fi

    rm -f "$PID_DIR/backend.pid"
    info "Launching backend services (Multi-Worker)..."

    # Run backend detached with setsid + nohup so terminal interrupts / manager exit do not kill it
    if command -v setsid >/dev/null 2>&1; then
      setsid nohup bash "$script" >> "$PROJECT_ROOT/logs/master.log" 2>&1 &
    else
      nohup bash "$script" >> "$PROJECT_ROOT/logs/master.log" 2>&1 &
    fi
    local b_pid=$!
    disown "$b_pid" 2>/dev/null || true
    echo $b_pid > "$PID_DIR/backend.pid"

    # Poll health endpoint up to 35 seconds
    local healthy=false
    for _ in $(seq 1 35); do
      if curl -fsS --max-time 2 "$BACKEND_URL/health" >/dev/null 2>&1 || curl -fsS --max-time 2 "http://127.0.0.1:7842/health" >/dev/null 2>&1; then
        healthy=true
        break
      fi
      sleep 1
    done

    if [[ "$healthy" == "true" ]]; then
      log "Backend healthy: $BACKEND_URL"
      return 0
    fi

    [[ "$attempt" -eq 1 ]] && {
      warn "Backend did not respond yet. Checking logs..."
      tail -n 15 "$PROJECT_ROOT/logs/master.log" 2>/dev/null || true
      warn "Retrying backend start..."
      kill "$(cat "$PID_DIR/backend.pid" 2>/dev/null || true)" 2>/dev/null || true
      fuser -k 7842/tcp 2>/dev/null || true
      pkill -f "scheduler_service.py" 2>/dev/null || true
      pkill -f ".agent-runtime/bin/llama-server" 2>/dev/null || true
      rm -f "$PID_DIR/backend.pid"
      sleep 3
    }
  done


  warn "━━━━━━━━━━━━━━━━ Backend Startup Failure Log ━━━━━━━━━━━━━━━━"
  tail -n 35 "$PROJECT_ROOT/logs/master.log" 2>/dev/null || true
  if [[ -f "$PROJECT_ROOT/backend/logs/scheduler.log" ]]; then
    warn "━━━━━━━━━━━━━━━━ Scheduler Log ━━━━━━━━━━━━━━━━"
    tail -n 25 "$PROJECT_ROOT/backend/logs/scheduler.log" 2>/dev/null || true
  fi
  if [[ -f "$PROJECT_ROOT/backend/logs/api.log" ]]; then
    warn "━━━━━━━━━━━━━━━━ API Log ━━━━━━━━━━━━━━━━"
    tail -n 25 "$PROJECT_ROOT/backend/logs/api.log" 2>/dev/null || true
  fi
  fail "Backend failed after 2 attempts. See error log above."
}



start_frontend(){
  section "2/2 Frontend"
  BUN_INSTALL_DIR="${BUN_INSTALL:-$HOME/.bun}"
  [[ -d "$BUN_INSTALL_DIR/bin" ]] && export PATH="$BUN_INSTALL_DIR/bin:$PATH"
  [[ -d "$PROJECT_ROOT/node_modules" ]] || fail "Frontend dependencies are missing. Run bash scripts/setup.sh first."

  if [[ -f "$PID_DIR/frontend.pid" ]] && is_alive "$(cat "$PID_DIR/frontend.pid" 2>/dev/null || true)"; then
    log "Frontend process is already running."
    return 0
  fi

  # Temporary dev mode: comment out prod build/start for fast hot-reload
  # if [[ ! -f "$PROJECT_ROOT/.next/BUILD_ID" ]]; then
  #   info "Production build not found. Building Next.js..."
  #   if command -v bun >/dev/null 2>&1; then
  #     bun run build >> "$LOG_DIR/master.log" 2>&1
  #   else
  #     npm run build >> "$LOG_DIR/master.log" 2>&1
  #   fi
  #   log "Frontend build completed."
  # fi

  local cmd
  if command -v bun >/dev/null 2>&1; then
    # cmd=(bun run start)
    cmd=(bun run dev)
  else
    # cmd=(npm run start)
    cmd=(npm run dev)
  fi

  local next_host="${NEXT_HOST:-127.0.0.1}"
  info "Launching frontend on http://localhost:3000 (bind: $next_host)"
  setsid env BACKEND_URL="$BACKEND_URL" NEXT_HOST="$next_host" AI_PROVIDER=3d_aigc_api RUNTIME_MODE=3d_aigc_api \
    "${cmd[@]}" >> "$LOG_DIR/master.log" 2>&1 &
  write_pid "$PID_DIR/frontend.pid" "$!"
  sleep 2

  if ! is_alive "$(cat "$PID_DIR/frontend.pid" 2>/dev/null || true)"; then
    fail "Frontend failed to start. Inspect logs/master.log."
  fi
  log "Frontend started: $FRONTEND_URL"
}


MCP_STARTED=false

mcp_is_healthy() {
  local response
  response=$(curl -fsS --max-time 2 "$1" 2>/dev/null) || return 1
  grep -Eq '"service"[[:space:]]*:[[:space:]]*"formesh-mcp"' <<<"$response"
}

start_mcp() {
  section "MCP Server"
  local mcp_enabled_status=0
  formesh_mcp_enabled_state "${FORMESH_MCP_ENABLED:-true}" || mcp_enabled_status=$?
  if (( mcp_enabled_status == 1 )); then
    info "MCP is disabled by configuration; /mcp will return 404."
  elif (( mcp_enabled_status != 0 )); then
    warn "Invalid FORMESH_MCP_ENABLED value. MCP remains stopped; API and UI continue."
    return 0
  fi
  local mcp_port="${FORMESH_MCP_PORT:-8765}"
  if [[ ! "$mcp_port" =~ ^[0-9]+$ ]]; then
    warn "FORMESH_MCP_PORT is invalid. MCP remains stopped."
    return 0
  fi
  local mcp_port_num=$((10#$mcp_port))
  if (( mcp_port_num < 1 || mcp_port_num > 65535 )); then
    warn "FORMESH_MCP_PORT is outside the valid range. MCP remains stopped."
    return 0
  fi

  # Resolve the exact backend-selected Python environment; do not create another venv.
  # shellcheck disable=SC1091
  source "$PROJECT_ROOT/backend/scripts/python_env.sh"
  if ! formesh_resolve_python "${FORMASH3D_ENV_MANAGER:-conda}"; then
    warn "Could not resolve the selected backend Python environment. MCP remains stopped."
    return 0
  fi
  local python_version
  python_version=$("$FORMESH_PYTHON_BIN" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || true)
  if [[ "$python_version" != "3.10" ]]; then
    warn "Selected backend Python is ${python_version:-unknown}, not 3.10. MCP remains stopped."
    return 0
  fi
  if ! "$FORMESH_PYTHON_BIN" -c 'import fastmcp' >/dev/null 2>&1; then
    warn "FastMCP is not installed in the selected backend environment. Run setup before enabling MCP."
    return 0
  fi

  local mcp_pid_file="$PID_DIR/mcp.pid"
  local mcp_health_url="http://127.0.0.1:$mcp_port_num/health"
  if [[ -f "$mcp_pid_file" ]]; then
    local existing_pid existing_args
    existing_pid=$(cat "$mcp_pid_file" 2>/dev/null || true)
    if [[ "$existing_pid" =~ ^[0-9]+$ ]] && is_alive "$existing_pid"; then
      existing_args=$(ps -p "$existing_pid" -o args= 2>/dev/null || true)
      if [[ "$existing_args" == *"-m server"* ]]; then
        if mcp_is_healthy "$mcp_health_url"; then
          MCP_STARTED=true
          log "MCP is already running and healthy at $mcp_health_url"
        else
          warn "MCP process is already present but not healthy; not spawning a duplicate."
        fi
        return 0
      fi
    fi
    # PID is stale or now belongs to another process. Never signal a process by stale PID.
    rm -f "$mcp_pid_file"
  fi

  local mcp_pythonpath="$PROJECT_ROOT/mcp/formesh-mcp/src:$PROJECT_ROOT/backend:$PROJECT_ROOT"
  info "Launching MCP on loopback-only internal port ${mcp_port_num}; Studio exposes it through /mcp."
  if command -v setsid >/dev/null 2>&1; then
    setsid nohup env PYTHONPATH="$mcp_pythonpath" PYTHONUNBUFFERED=1 \
      "$FORMESH_PYTHON_BIN" -m server >> "$LOG_DIR/mcp.log" 2>&1 &
  else
    nohup env PYTHONPATH="$mcp_pythonpath" PYTHONUNBUFFERED=1 \
      "$FORMESH_PYTHON_BIN" -m server >> "$LOG_DIR/mcp.log" 2>&1 &
  fi
  local launched_pid=$!
  disown "$launched_pid" 2>/dev/null || true
  write_pid "$mcp_pid_file" "$launched_pid"

  local healthy=false launched_args
  for _ in $(seq 1 15); do
    if ! is_alive "$launched_pid"; then break; fi
    launched_args=$(ps -p "$launched_pid" -o args= 2>/dev/null || true)
    if [[ "$launched_args" == *"-m server"* ]] && mcp_is_healthy "$mcp_health_url"; then
      healthy=true
      break
    fi
    sleep 1
  done
  if [[ "$healthy" == "true" ]]; then
    MCP_STARTED=true
    log "MCP is healthy on its internal listener; public client endpoint is ${FRONTEND_URL}/mcp"
    return 0
  fi

  launched_args=$(ps -p "$launched_pid" -o args= 2>/dev/null || true)
  if [[ "$launched_args" == *"-m server"* ]]; then
    kill -TERM "$launched_pid" 2>/dev/null || true
    for _ in {1..5}; do is_alive "$launched_pid" || break; sleep 1; done
    if is_alive "$launched_pid"; then
      launched_args=$(ps -p "$launched_pid" -o args= 2>/dev/null || true)
      [[ "$launched_args" == *"-m server"* ]] && kill -KILL "$launched_pid" 2>/dev/null || true
    fi
  fi
  rm -f "$mcp_pid_file"
  warn "MCP failed its startup health check. FastAPI and the frontend remain running; inspect logs/mcp.log."
  return 0
}

banner
start_redis
start_backend
# start_frontend  # Temporarily disabled: run 'bun run dev' manually
start_mcp

section "ForMesh 3D is Running"
# printf "  ${WHITE}${BOLD}Frontend${NC}  ${CYAN}%s${NC}\n" "$FRONTEND_URL"
printf "  ${WHITE}${BOLD}Backend${NC}   ${CYAN}%s${NC}\n" "$BACKEND_URL"
printf "  ${WHITE}${BOLD}API Docs${NC}  ${CYAN}%s/docs${NC}\n" "$BACKEND_URL"
printf "  ${WHITE}${BOLD}Health${NC}    ${CYAN}%s/health${NC}\n\n" "$BACKEND_URL"
if [[ "$MCP_STARTED" == "true" ]]; then
  printf "  ${WHITE}${BOLD}MCP${NC}       ${CYAN}%s/mcp${NC} (Studio proxy; internal listener is not published)\n" "$FRONTEND_URL"
fi
if [[ -x "$PROJECT_ROOT/.agent-runtime/bin/llama-server" ]]; then
  printf "  ${WHITE}${BOLD}Agent${NC}     ${CYAN}llama.cpp runtime installed${NC} (lazy-loads on chat; stopped via stop.sh)\n"
fi
printf "  ${DIM}Stop:${NC}    bash scripts/stop.sh\n"
printf "  ${DIM}Restart:${NC} bash scripts/restart.sh\n"
printf "  ${DIM}Manager:${NC} bash manager.sh\n"
