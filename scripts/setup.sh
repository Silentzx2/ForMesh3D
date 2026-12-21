#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; MAGENTA='\033[0;35m'; WHITE='\033[1;37m'; DIM='\033[2m'; BOLD='\033[1m'; NC='\033[0m'

log(){ printf "${GREEN}[SETUP]${NC} %s\n" "$*"; }
info(){ printf "${CYAN}[INFO]${NC}  %s\n" "$*"; }
warn(){ printf "${YELLOW}[WARN]${NC}  %s\n" "$*"; }
fail(){ printf "${RED}[ERROR]${NC} %s\n" "$*" >&2; exit 1; }

ensure_thirdparty_submodule() {
  log "Ensuring thirdparty submodule is present and up-to-date..."

  # A checked-out Git submodule may contain a .git *file* (not a directory),
  # and Docker build contexts intentionally exclude the parent .git metadata.
  # Reuse the already-copied thirdparty source when it is present.
  if [[ -d "backend/thirdparty" ]] && \
     [[ -n "$(find backend/thirdparty -mindepth 1 -maxdepth 1 ! -name ".git" -print -quit)" ]]; then
    if [[ "${UPDATE_THIRDPARTY:-0}" == "1" ]]; then
      log "Updating thirdparty submodule to latest (--update-thirdparty)..."
      git submodule update --remote --merge
    elif [[ "${WITH_THIRDPARTY:-0}" == "1" ]]; then
      log "Thirdparty source already present; initializing nested submodules when Git metadata is available."
      if [[ -e ".git" && -f ".gitmodules" ]]; then
        git submodule update --init --recursive --progress
      else
        warn "Git metadata is unavailable; reusing thirdparty source copied into the build context."
      fi
    else
      log "Thirdparty source already present; skipping Git initialization/update."
    fi
  else
    if ! git -C "$PROJECT_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
      fail "backend/thirdparty is missing from this source ZIP. Clone with --recurse-submodules before CUDA setup."
    fi
    log "Thirdparty source is missing or empty. Initializing the pinned submodule..."
    git submodule update --init --recursive --progress
  fi
}
# Load .env if present
if [[ -f "$PROJECT_ROOT/.env" ]]; then
    set -a
    # shellcheck disable=SC1091
    source "$PROJECT_ROOT/.env"
    set +a
fi

# Auto-generate API key if missing (secure-by-default for tunnel exposure)
if [[ -z "${P3D_API_KEY:-}" ]]; then
    GENERATED_API_KEY="$(python3 -c "import secrets; print(secrets.token_urlsafe(32))" 2>/dev/null || openssl rand -base64 24 | tr -d '\n=+/')"
    if [[ -f "$PROJECT_ROOT/.env" ]]; then
        # Remove existing P3D_API_KEY line if present, then append
        grep -v '^P3D_API_KEY=' "$PROJECT_ROOT/.env" > "$PROJECT_ROOT/.env.tmp" 2>/dev/null || true
        echo "P3D_API_KEY=${GENERATED_API_KEY}" >> "$PROJECT_ROOT/.env.tmp"
        mv "$PROJECT_ROOT/.env.tmp" "$PROJECT_ROOT/.env"
    else
        echo "P3D_API_KEY=${GENERATED_API_KEY}" > "$PROJECT_ROOT/.env"
    fi
    export P3D_API_KEY="${GENERATED_API_KEY}"
    info "Auto-generated P3D_API_KEY and saved to .env"
fi

# Install mode is explicit and independent of host GPU visibility.
INSTALL_MODE="base"
MODE_SELECTED=0
NONINTERACTIVE_MODE=0
ENV_MANAGER="${FORMASH3D_ENV_MANAGER:-conda}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base|--cpu|--cuda)
      [[ "$MODE_SELECTED" == "0" ]] || fail "Choose exactly one install mode: --base, --cpu, or --cuda."
      INSTALL_MODE="${1#--}"
      MODE_SELECTED=1
      shift
      ;;
    --non-interactive)
      NONINTERACTIVE_MODE=1
      export NONINTERACTIVE=1
      shift
      ;;
    --with-thirdparty)
      WITH_THIRDPARTY=1
      shift
      ;;
    --update-thirdparty)
      UPDATE_THIRDPARTY=1
      shift
      ;;
    --conda)
      ENV_MANAGER="conda"
      export FORMASH3D_ENV_MANAGER="conda"
      shift
      ;;
    --venv)
      ENV_MANAGER="venv"
      export FORMASH3D_ENV_MANAGER="venv"
      shift
      ;;
    --env-manager=*)
      ENV_MANAGER="${1#*=}"
      export FORMASH3D_ENV_MANAGER="$ENV_MANAGER"
      shift
      ;;
    --env-manager)
      [[ $# -ge 2 ]] || fail "--env-manager requires conda or venv."
      ENV_MANAGER="$2"
      export FORMASH3D_ENV_MANAGER="$ENV_MANAGER"
      shift 2
      ;;
    --auto|--gpu|--skip-cuda|-auto|-y|--yes)
      fail "$1 is obsolete. Use --cuda, --cpu, or the default base mode; use --non-interactive for unattended setup."
      ;;
    --agent)
      INSTALL_AGENT=1
      shift
      ;;
    -h|--help)
      cat <<'HELP'
Usage: bash scripts/setup.sh [--base | --cpu | --cuda] [--non-interactive] [--conda | --venv] [--agent]

Default: base setup (core application dependencies; no PyTorch or CUDA model stack)
  --cpu    Install CPU PyTorch for lightweight CPU development
  --cuda   Install the CUDA 12.4 / PyTorch 2.6.0 model stack and compatible wheels
  --agent  Install native llama.cpp runtime + BotPsy-0.8B Q8_0 GGUF for Agent feature
HELP
      exit 0
      ;;
    *) fail "Unknown setup option: $1" ;;
  esac
done

[[ "$ENV_MANAGER" == "conda" || "$ENV_MANAGER" == "venv" ]] || fail "Unsupported environment manager: $ENV_MANAGER"
COMPUTE_MODE="$(source "$SCRIPT_DIR/lib/compute_mode.sh"; resolve_compute_mode "$INSTALL_MODE")"
log "Install mode: ${COMPUTE_MODE}"

section(){ printf "\n${MAGENTA}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}\n${WHITE}${BOLD}  %s${NC}\n${MAGENTA}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}\n" "$*"; }

banner(){
  clear 2>/dev/null || true
  printf "${CYAN}"
  cat <<'ART'

  ███████╗ ██████╗ ██████╗ ███╗   ███╗ █████╗ ███████╗██╗  ██╗   ██████╗ ██████╗ 
  ██╔════╝██╔═══██╗██╔══██╗████╗ ████║██╔══██╗██╔════╝██║  ██║   ╚════██╗██╔══██╗
  █████╗  ██║   ██║██████╔╝██╔████╔██║███████║███████╗███████║    █████╔╝██║  ██║
  ██╔══╝  ██║   ██║██╔══██╗██║╚██╔╝██║██╔══██║╚════██║██╔══██║    ╚═══██╗██║  ██║
  ██║     ╚██████╔╝██║  ██║██║ ╚═╝ ██║██║  ██║███████║██║  ██║   ██████╔╝██████╔╝
  ╚═╝      ╚═════╝ ╚═╝  ╚═╝╚═╝     ╚═╝╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝   ╚═════╝ ╚═════╝ 

                         3D GENERATIVE STUDIO
ART
  printf "${NC}\n"
}



require_commands(){
  section "Environment Check"
  local missing=()
  for cmd in git curl python3; do
    command -v "$cmd" >/dev/null 2>&1 || missing+=("$cmd")
  done
  if ((${#missing[@]})); then
    fail "Missing required commands: ${missing[*]}"
  fi
  log "Git: $(git --version)"
  log "Python: $(python3 --version 2>&1)"
  log "Curl: available"

  if command -v nvidia-smi >/dev/null 2>&1; then
    log "GPU: $(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1)"
  else
    warn "nvidia-smi not found. 3D AI generation requires a compatible NVIDIA runtime."
  fi
}
setup_cuda_env() {
  local nproc_count
  nproc_count=$(nproc 2>/dev/null || echo 4)
  export MAX_JOBS="$nproc_count"
  export CMAKE_BUILD_PARALLEL_LEVEL="$nproc_count"
  export CMAKE_GENERATOR="Ninja"
  export TORCH_CUDA_ARCH_LIST="${TORCH_CUDA_ARCH_LIST:-7.5;8.0;8.6;8.9;9.0+PTX}"

  if [[ -d "/usr/local/cuda-12.4" ]]; then
    export CUDA_HOME="/usr/local/cuda-12.4"
    export PATH="/usr/local/cuda-12.4/bin:${PATH}"
    export LD_LIBRARY_PATH="/usr/local/cuda-12.4/lib64:${LD_LIBRARY_PATH:-}"
  elif [[ -d "/usr/local/cuda" ]]; then
    export CUDA_HOME="/usr/local/cuda"
    export PATH="/usr/local/cuda/bin:${PATH}"
    export LD_LIBRARY_PATH="/usr/local/cuda/lib64:${LD_LIBRARY_PATH:-}"
  elif [[ -n "${CUDA_HOME:-}" && -x "${CUDA_HOME}/bin/nvcc" ]]; then
    export PATH="${CUDA_HOME}/bin:${PATH}"
    export LD_LIBRARY_PATH="${CUDA_HOME}/lib64:${LD_LIBRARY_PATH:-}"
  fi

  if [[ -n "${CUDA_HOME:-}" && -d "${CUDA_HOME}/include" ]]; then
    export CPATH="${CUDA_HOME}/include:${CPATH:-}"
  fi
}

ensure_redis(){
  section "Redis Installation"
  if ! command -v redis-server >/dev/null 2>&1 || ! command -v redis-cli >/dev/null 2>&1; then
    info "Installing Redis server and tools..."
    local sudo_cmd=""
    command -v sudo >/dev/null 2>&1 && sudo_cmd="sudo"
    if command -v apt-get >/dev/null 2>&1; then
      $sudo_cmd apt-get update -qq 2>/dev/null || true
      $sudo_cmd apt-get install -y --no-install-recommends redis-server redis-tools 2>/dev/null || true
    fi
  fi

  # Start Redis service (supports Colab/Docker containers and standard VPS)
  if command -v service >/dev/null 2>&1; then
    service redis-server start >/dev/null 2>&1 || true
  elif command -v systemctl >/dev/null 2>&1; then
    sudo systemctl start redis-server >/dev/null 2>&1 || true
  elif command -v redis-server >/dev/null 2>&1; then
    redis-server --daemonize yes --bind 127.0.0.1 --port 6379 >/dev/null 2>&1 || true
  fi

  if command -v redis-cli >/dev/null 2>&1 && redis-cli ping >/dev/null 2>&1; then
    log "Redis installed & running (port 6379)."
  elif command -v redis-server >/dev/null 2>&1; then
    log "Redis package installed: $(redis-server --version | head -1)"
  else
    warn "Redis installation could not be completed automatically."
  fi
}

# ── Frontend runtime version lock ─────────────────────────────────
# Locked runtime versions. Must stay in sync with package.json
# "engines" and the "_runtime" metadata field.
REQUIRED_NODE_VERSION="24.21.0"
REQUIRED_NPM_VERSION="11.19.0"
NODE_RUNTIME_DIR="${FORMASH3D_NODE_RUNTIME_DIR:-$HOME/.formash3d/node}"

_ensure_node_version() {
  local current=""
  if command -v node >/dev/null 2>&1; then
    current=$(node --version 2>/dev/null | sed 's/^v//' || true)
  fi
  if [[ "$current" == "$REQUIRED_NODE_VERSION" ]]; then
    log "Node: v${current} (locked version active)"
    return 0
  fi
  # Reuse an existing pinned runtime install before hitting the network: a
  # transient download failure must not abort setup when the locked version is
  # already present on disk.
  local pinned="${NODE_RUNTIME_DIR}/current/bin/node"
  if [[ -x "$pinned" ]]; then
    local pinned_version
    pinned_version="$("$pinned" --version 2>/dev/null | sed 's/^v//' || true)"
    if [[ "$pinned_version" == "$REQUIRED_NODE_VERSION" ]]; then
      export PATH="${NODE_RUNTIME_DIR}/current/bin:${PATH}"
      hash -r
      log "Node: v${REQUIRED_NODE_VERSION} (pinned runtime reused at ${NODE_RUNTIME_DIR}/current)"
      return 0
    fi
  fi
  if [[ -n "$current" ]]; then
    warn "Node v${current} found — locked version is v${REQUIRED_NODE_VERSION}. Installing locked version..."
  else
    info "Node not found — installing locked version v${REQUIRED_NODE_VERSION}..."
  fi
  local arch os tarball url staging
  os="linux"
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) arch="x64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) fail "Unsupported architecture for locked Node install: $arch" ;;
  esac
  tarball="node-v${REQUIRED_NODE_VERSION}-${os}-${arch}.tar.xz"
  url="https://nodejs.org/dist/v${REQUIRED_NODE_VERSION}/${tarball}"
  mkdir -p "$NODE_RUNTIME_DIR"
  staging="$(mktemp -d)"
  if ! curl -fsSL --retry 3 -o "$staging/$tarball" "$url"; then
    tarball="node-v${REQUIRED_NODE_VERSION}-${os}-${arch}.tar.gz"
    url="https://nodejs.org/dist/v${REQUIRED_NODE_VERSION}/${tarball}"
    curl -fsSL --retry 3 -o "$staging/$tarball" "$url" || {
      rm -rf "$staging"
      fail "Failed to download Node v${REQUIRED_NODE_VERSION} from ${url}"
    }
  fi
  if [[ "$tarball" == *.xz ]]; then
    tar -xJf "$staging/$tarball" -C "$staging"
  else
    tar -xzf "$staging/$tarball" -C "$staging"
   fi
   rm -rf "${NODE_RUNTIME_DIR}/current"
   mv "$staging/node-v${REQUIRED_NODE_VERSION}-${os}-${arch}" "${NODE_RUNTIME_DIR}/current"
   rm -rf "$staging"
   # Verify that the Node runtime includes npm (lib/node_modules)
   if [[ ! -d "${NODE_RUNTIME_DIR}/current/lib/node_modules" ]]; then
       warn "Node v${REQUIRED_NODE_VERSION} appears to be missing lib/node_modules. Reinstalling..."
       rm -rf "${NODE_RUNTIME_DIR}/current"
       # Retry once with fresh download
       if ! curl -fsSL --retry 3 -o "$staging/$tarball" "$url"; then
           rm -rf "$staging"
           fail "Failed to download Node v${REQUIRED_NODE_VERSION} from ${url}"
       fi
       if [[ "$tarball" == *.xz ]]; then
           tar -xJf "$staging/$tarball" -C "$staging"
       else
           tar -xzf "$staging/$tarball" -C "$staging"
       fi
       mv "$staging/node-v${REQUIRED_NODE_VERSION}-${os}-${arch}" "${NODE_RUNTIME_DIR}/current"
       rm -rf "$staging"
       # Verify again
       if [[ ! -d "${NODE_RUNTIME_DIR}/current/lib/node_modules" ]]; then
           fail "Node v${REQUIRED_NODE_VERSION} installation incomplete (missing lib/node_modules) after retry. Aborting."
       fi
   fi
   export PATH="${NODE_RUNTIME_DIR}/current/bin:${PATH}"
   hash -r
  local verify
  verify=$(node --version 2>/dev/null | sed 's/^v//' || true)
  if [[ "$verify" == "$REQUIRED_NODE_VERSION" ]]; then
    log "Node v${REQUIRED_NODE_VERSION} installed at ${NODE_RUNTIME_DIR}/current and forced on PATH."
    return 0
  fi
  fail "Node v${REQUIRED_NODE_VERSION} installation failed verification (found: ${verify:-none}). Aborting."
}

_ensure_npm_version() {
  local current=""
  if command -v npm >/dev/null 2>&1; then
    current=$(npm --version 2>/dev/null || true)
  fi
  if [[ "$current" == "$REQUIRED_NPM_VERSION" ]]; then
    log "npm: v${current} (locked version active)"
    return 0
  fi
   # Reuse the npm bundled with the pinned Node runtime before any install:
   # PATH lookups can still resolve a stale npm (e.g. nvm's) ahead of the pinned
   # bin, and a global self-install then targets a read-only system prefix.
   local pinned_npm="${NODE_RUNTIME_DIR}/current/bin/npm"
   # Check if pinned npm exists and is a valid executable (not a broken symlink)
   if [[ -L "$pinned_npm" ]]; then
     # It's a symlink - check if target exists
     local npm_target
     npm_target="$(readlink "$pinned_npm" 2>/dev/null || true)"
     if [[ -n "$npm_target" && -x "${NODE_RUNTIME_DIR}/current/bin/${npm_target}" ]]; then
       # Symlink points to existing executable
       local pinned_npm_version
       pinned_npm_version="$("$pinned_npm" --version 2>/dev/null || true)"
       if [[ "$pinned_npm_version" == "$REQUIRED_NPM_VERSION" ]]; then
         export PATH="${NODE_RUNTIME_DIR}/current/bin:${PATH}"
         hash -r
         log "npm: v${REQUIRED_NPM_VERSION} (bundled with pinned runtime at ${NODE_RUNTIME_DIR}/current)"
         return 0
       fi
     fi
   elif [[ -x "$pinned_npm" ]]; then
     # Not a symlink, regular executable
     local pinned_npm_version
     pinned_npm_version="$("$pinned_npm" --version 2>/dev/null || true)"
     if [[ "$pinned_npm_version" == "$REQUIRED_NPM_VERSION" ]]; then
       export PATH="${NODE_RUNTIME_DIR}/current/bin:${PATH}"
       hash -r
       log "npm: v${REQUIRED_NPM_VERSION} (bundled with pinned runtime at ${NODE_RUNTIME_DIR}/current)"
       return 0
     fi
   fi
  warn "npm ${current:-none} found — locked version is v${REQUIRED_NPM_VERSION}. Installing locked version..."
  # Install into the user-owned pinned runtime prefix, never the ambient
  # (read-only, conda/nvm-managed) global prefix.
  "$pinned_npm" install -g --prefix "${NODE_RUNTIME_DIR}/current" "npm@${REQUIRED_NPM_VERSION}" >/dev/null 2>&1 \
    || warn "npm install into pinned runtime failed (network or permission issue). Continuing..."
  hash -r
  local verify
  verify="$("$pinned_npm" --version 2>/dev/null || echo 'unknown')"
  if [[ "$verify" == "$REQUIRED_NPM_VERSION" ]]; then
    log "npm: v${verify} (locked version active)"
    return 0
  fi
  fail "npm v${REQUIRED_NPM_VERSION} could not be enforced (found: ${verify:-none}). Aborting."
}

_ensure_bun_version() {
  if command -v bun >/dev/null 2>&1; then
    log "Bun: v$(bun --version 2>/dev/null || echo unknown)"
    return 0
  fi
  info "Bun not found — installing latest Bun..."
  if curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1; then
    BUN_INSTALL_DIR="${BUN_INSTALL:-$HOME/.bun}"
    [[ -d "$BUN_INSTALL_DIR/bin" ]] && export PATH="$BUN_INSTALL_DIR/bin:$PATH"
    hash -r
  fi
  if command -v bun >/dev/null 2>&1; then
    command -v sudo >/dev/null 2>&1 && sudo ln -sf "$(command -v bun)" /usr/local/bin/bun 2>/dev/null || ln -sf "$(command -v bun)" /usr/local/bin/bun 2>/dev/null || true
    log "Bun v$(bun --version 2>/dev/null || echo latest) installed."
    return 0
  fi
  fail "Latest Bun could not be installed. Aborting."
}

ensure_bun_or_npm(){
  section "Frontend Toolchain (Node v${REQUIRED_NODE_VERSION} / npm v${REQUIRED_NPM_VERSION} / Bun latest)"
  _ensure_node_version
  _ensure_npm_version
  _ensure_bun_version
  if ! command -v bun >/dev/null 2>&1 && ! command -v npm >/dev/null 2>&1; then
    fail "Neither Bun nor npm is available. Install Node v${REQUIRED_NODE_VERSION} or Bun and rerun setup."
  fi
}

ensure_uv(){
  section "Python Toolchain"
  export PATH="$HOME/.local/bin:$PATH"
  if command -v uv >/dev/null 2>&1; then
    log "uv: $(uv --version)"
    return 0
  fi
  info "uv not found. Installing uv..."
  curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null
  export PATH="$HOME/.local/bin:$PATH"
  command -v uv >/dev/null 2>&1 || fail "uv installation completed but uv is not on PATH."
  log "uv: $(uv --version)"
}

create_directories(){
  section "Preparing Project Directories"
  mkdir -p \
    "$PROJECT_ROOT/logs" \
    "$PROJECT_ROOT/.pids" \
    "$PROJECT_ROOT/backend/.hf_cache/hub" \
    "$PROJECT_ROOT/backend/.runtime_cache" 

  if [[ ! -f "$PROJECT_ROOT/.env" && -f "$PROJECT_ROOT/.env.example" ]]; then
    cp "$PROJECT_ROOT/.env.example" "$PROJECT_ROOT/.env"
    log "Created .env from .env.example"
  fi

  log "Project runtime directories are ready."
}

build_deps () {
  # ── Fast build toolchain ────────────────────────────────────────────────────
  # System-level ninja (apt) as a fallback: the pip `ninja` package only lands a
  # binary in the active env's bin/, so if a downstream subprocess runs with a
  # different PATH (e.g. TRELLIS.2's bare `pip`), `ninja` may not resolve. The
  # apt package puts a native binary in /usr/bin/ninja — always on PATH.
  if ! command -v ninja >/dev/null 2>&1; then
      echo "[INFO] ninja not on PATH — installing ninja-build via apt..."
      sudo apt-get update -qq 2>/dev/null || true
      sudo apt-get install -y --no-install-recommends ninja-build 2>/dev/null || \
          echo "[WARN] apt ninja-build install failed; relying on pip ninja."
  fi
  command -v ninja >/dev/null 2>&1 && echo "[SUCCESS] ninja: $(ninja --version 2>/dev/null || echo 'available')" || \
      echo "[WARN] ninja still not resolvable on PATH"

  # Export build parallelism for every downstream subprocess (TRELLIS.2 setup.sh,
  # nvdiffrec, cubvh, bpy-renderer, etc.). These are read by cmake/setuptools.
  export MAX_JOBS="${MAX_JOBS:-$(nproc 2>/dev/null || echo 4)}"
  export CMAKE_BUILD_PARALLEL_LEVEL="$MAX_JOBS"
  export CMAKE_GENERATOR="${CMAKE_GENERATOR:-Ninja}"
  export CMAKE_ARGS="-G Ninja -DCMAKE_BUILD_PARALLEL_LEVEL=$MAX_JOBS"
  export TORCH_CUDA_ARCH_LIST="${TORCH_CUDA_ARCH_LIST:-7.5;8.0;8.6;8.9;9.0+PTX}"
  echo "[INFO] Build parallelism: MAX_JOBS=$MAX_JOBS  CMAKE_GENERATOR=$CMAKE_GENERATOR"
}

install_frontend_deps(){
  section "Installing Frontend Dependencies"
  BUN_INSTALL_DIR="${BUN_INSTALL:-$HOME/.bun}"
  [[ -d "$BUN_INSTALL_DIR/bin" ]] && export PATH="$BUN_INSTALL_DIR/bin:$PATH"

  if command -v bun >/dev/null 2>&1; then
    bun install --frozen-lockfile || bun install
    log "Frontend dependencies installed with Bun."
    info "Building Next.js frontend with Bun..."
    bun run build || warn "Frontend build will be performed on start."
  else
    npm ci || npm install
    log "Frontend dependencies installed with npm."
    info "Building Next.js frontend with npm..."
    npm run build || warn "Frontend build will be performed on start."
  fi
}

install_backend(){
  section "Backend Installation"
  log "Delegating Python env creation + backend install to backend/scripts/install.sh..."
  cd "$PROJECT_ROOT/backend"
  local install_flags=("--${COMPUTE_MODE}")
  if [[ "${NONINTERACTIVE_MODE:-0}" == "1" ]]; then install_flags+=("--non-interactive"); fi
  install_flags+=("--env-manager" "$ENV_MANAGER")
  bash scripts/install.sh "${install_flags[@]}"
  log "Backend dependency installation completed."
}

summary() {
  section "Setup Complete"
  printf "${WHITE}${BOLD}  ForMesh 3D is prepared.${NC}\n\n"
  printf "  ${DIM}Install mode:${NC} ${COMPUTE_MODE}\n"
  case "$COMPUTE_MODE" in
    base) printf "  ${DIM}Skipped:${NC} PyTorch and model-specific stacks\n" ;;
    cpu) printf "  ${DIM}Skipped:${NC} CUDA and GPU-only model dependencies\n" ;;
  esac
  printf "  ${DIM}Frontend:${NC}  http://localhost:3000\n"
  printf "  ${DIM}Backend:${NC}   http://localhost:7842\n"
  printf "  ${DIM}Docs:${NC}      http://localhost:7842/docs\n"
  printf "  ${DIM}Health:${NC}    http://localhost:7842/health\n\n"
  printf "  ${GREEN}Next:${NC} bash scripts/start.sh\n"
  printf "  ${GREEN}Stop:${NC} bash scripts/stop.sh\n"
  printf "  ${GREEN}Manage:${NC} bash manager.sh\n\n"
}

banner
printf "${WHITE}${BOLD}Setup overview${NC}\n"
printf "  01. Environment check\n"
printf "  02. Prepare runtime/storage directories\n"
printf "  03. Install frontend dependencies\n"
printf "  04. Install backend dependencies for %s mode\n\n" "$COMPUTE_MODE"

require_commands
if [[ "$COMPUTE_MODE" == "cuda" ]]; then
  setup_cuda_env
  command -v nvcc >/dev/null 2>&1 || fail "CUDA mode requires the CUDA 12.4 development toolkit (nvcc). Run 'bash scripts/cuda_installer.sh' (Ubuntu) or install the official CUDA 12.4 Toolkit (https://developer.nvidia.com/cuda-12-4-0-download-archive), or use the CUDA devel Docker base image."
  nvcc --version | grep -q 'release 12\.4' || fail "CUDA mode requires nvcc 12.4 to match the pinned PyTorch cu124 wheels. Run 'bash scripts/cuda_installer.sh' (Ubuntu) or install the official CUDA 12.4 Toolkit."
  build_deps
fi

ensure_bun_or_npm
ensure_uv
ensure_redis
create_directories

if [[ "$COMPUTE_MODE" == "cuda" || "${WITH_THIRDPARTY:-0}" == "1" ]]; then
  ensure_thirdparty_submodule
fi

install_frontend_deps
install_backend

build_agent_knowledge() {
  section "Building Agent Project Knowledge"
  # The backend installer persists the exact selected interpreter to .env.
  if [[ -f "$PROJECT_ROOT/.env" ]]; then
    set -a
    # shellcheck disable=SC1091
    source "$PROJECT_ROOT/.env"
    set +a
  fi
  local knowledge_python="${PYTHON_EXEC:-python3}"
  [[ -x "$knowledge_python" ]] || fail "Knowledge builder Python is not executable: $knowledge_python"
  "$knowledge_python" "$PROJECT_ROOT/backend/data/build_knowledge.py"
  log "Indexed README.md, Docs/ARCHITECTURE.md, and Docs/api-documentation.md."
}

build_agent_knowledge

if [[ "${INSTALL_AGENT:-0}" == "1" ]]; then
  section "Agent Runtime (llama.cpp + BotPsy-0.8B Q8_0)"
  bash "$SCRIPT_DIR/install_agent.sh" "--${INSTALL_MODE}"
fi

summary
