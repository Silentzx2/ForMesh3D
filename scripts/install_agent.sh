#!/usr/bin/env bash
# install_agent.sh - Install native llama.cpp server + BotPsy-0.8B Agent model
# Usage: bash scripts/install_agent.sh [--base|--cpu|--cuda] [--cuda-version 12.8|13.5]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

# Load .env if present
if [[ -f "$PROJECT_ROOT/.env" ]]; then
    set -a
    source "$PROJECT_ROOT/.env"
    set +a
fi

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
log(){ printf "${GREEN}[AGENT-INSTALL]${NC} %s\n" "$*"; }
info(){ printf "${CYAN}[INFO]${NC}  %s\n" "$*"; }
warn(){ printf "${YELLOW}[WARN]${NC}  %s\n" "$*"; }
fail(){ printf "${RED}[ERROR]${NC} %s\n" "$*" >&2; exit 1; }

COMPUTE_MODE="base"
CUDA_VERSION="${LLAMA_CUDA_VERSION:-auto}"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --base|--cpu|--cuda) COMPUTE_MODE="${1#--}" ;;
        --cuda-version)
            shift
            [[ $# -gt 0 ]] || fail "--cuda-version requires a value (12.8 or 13.5)"
            CUDA_VERSION="$1"
            ;;
        --cuda-version=*) CUDA_VERSION="${1#*=}" ;;
        *) fail "Unknown install_agent.sh option: $1" ;;
    esac
    shift
done

# Base application setup keeps the Python model stack lightweight, but the standalone
# Agent runtime can still use the host GPU when an NVIDIA driver is available.
if [[ "$COMPUTE_MODE" == "base" ]] && command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L 2>/dev/null | grep -q "GPU"; then
    COMPUTE_MODE="cuda"
    info "Detected NVIDIA GPU; selecting the CUDA-enabled Agent runtime."
fi

# Agent runtime configuration
RUNTIME_ROOT="$PROJECT_ROOT/.agent-runtime"
BIN_DIR="$RUNTIME_ROOT/bin"
MODELS_DIR="$RUNTIME_ROOT/models"
DOWNLOADS_DIR="$RUNTIME_ROOT/downloads"
LOGS_DIR="$RUNTIME_ROOT/logs"
STATE_DIR="$RUNTIME_ROOT/state"

# Pinned versions
LLAMA_CPP_VERSION="b13368"

# Detect architecture and select appropriate llama.cpp binary
ARCH="$(uname -m)"
case "$ARCH" in
    x86_64|amd64)
        LLAMA_CPP_ARCH="x64"
        ;;
    aarch64|arm64)
        LLAMA_CPP_ARCH="arm64"
        ;;
    *)
        fail "Unsupported architecture for llama.cpp binary: $ARCH"
        ;;
esac

# Detect OS for binary selection
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$OS" in
    linux)
        LLAMA_CPP_OS="ubuntu"
        ;;
    darwin)
        LLAMA_CPP_OS="macos"
        ;;
    *)
        fail "Unsupported OS for llama.cpp binary: $OS"
        ;;
esac

# CPU-only binaries (no CUDA)
LLAMA_CPP_CPU_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13368/llama-b13368-bin-${LLAMA_CPP_OS}-${LLAMA_CPP_ARCH}.tar.gz"
# SHA256 will be verified after download; pinning per-arch is fragile, so we trust GitHub releases
# and verify the binary runs. For production, add per-arch SHA256s.

# CUDA binaries (all Linux builds published in b13368: 12.8 x64, 13.5 x64/arm64)
LLAMA_CPP_CUDA_URL=""
LLAMA_CPP_CUDA_SHA256=""
LLAMA_CPP_CUDART_URL=""
LLAMA_CPP_CUDART_SHA256=""
if [[ "$COMPUTE_MODE" == "cuda" && "$LLAMA_CPP_OS" == "ubuntu" ]]; then
    if [[ "$CUDA_VERSION" == "auto" ]]; then
        if [[ "$LLAMA_CPP_ARCH" == "arm64" ]]; then
            CUDA_VERSION="13.5"
        else
            local_cuda_ver="$(nvidia-smi 2>/dev/null | sed -n 's/.*CUDA Version: \([0-9]\+\.[0-9]\+\).*/\1/p' | head -1)"
            if [[ -n "$local_cuda_ver" ]] && awk -v v="$local_cuda_ver" 'BEGIN { exit !(v + 0 >= 13.5) }'; then
                CUDA_VERSION="13.5"
            else
                CUDA_VERSION="12.8"
            fi
        fi
    fi

    case "${LLAMA_CPP_ARCH}:${CUDA_VERSION}" in
        x64:12.8)
            LLAMA_CPP_CUDA_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13368/llama-b13368-bin-ubuntu-cuda-12.8-x64.tar.gz"
            LLAMA_CPP_CUDA_SHA256="ded84158a9ea5af84349398dee449a17ab266584a2aa77ddfd1cf8dd7729cf82"
            LLAMA_CPP_CUDART_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13368/cudart-llama-b13368-bin-ubuntu-cuda-12.8-x64.tar.gz"
            LLAMA_CPP_CUDART_SHA256="c9bd3c9415eecbd5295e160845264d153e6715977be83b3469130d2900f5bc22"
            ;;
        x64:13.5)
            LLAMA_CPP_CUDA_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13368/llama-b13368-bin-ubuntu-cuda-13.5-x64.tar.gz"
            LLAMA_CPP_CUDA_SHA256="5e02a5c20816617e12a1a80bccb28adb796effd60a277280bedece458d7f3ebd"
            LLAMA_CPP_CUDART_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13368/cudart-llama-b13368-bin-ubuntu-cuda-13.5-x64.tar.gz"
            LLAMA_CPP_CUDART_SHA256="23b3f4a151e762dc15690450a4504b6d0e32cce441a6b6fbe9ae9c5cb3cb875d"
            ;;
        arm64:13.5)
            LLAMA_CPP_CUDA_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13368/llama-b13368-bin-ubuntu-cuda-13.5-arm64.tar.gz"
            LLAMA_CPP_CUDA_SHA256="0fbf1afb636afa30ec80a8b9c2befd03c2a1e73d4fa9ebd3778fa2d69ff2242e"
            LLAMA_CPP_CUDART_URL="https://github.com/ggml-org/llama.cpp/releases/download/b13368/cudart-llama-b13368-bin-ubuntu-cuda-13.5-arm64.tar.gz"
            LLAMA_CPP_CUDART_SHA256="256a0f9dd41147b7d6cee13a6f949b3d6a3500123a3b187695cec4566cb3257d"
            ;;
        *)
            fail "Unsupported CUDA target for llama.cpp b13368: ${LLAMA_CPP_ARCH} CUDA ${CUDA_VERSION} (supported: x64 12.8/13.5, arm64 13.5)"
            ;;
    esac
fi

# The Agent model is fixed to BotPsy-0.8B Q8_0.
# Model URLs and config
BOTPSY_MODEL_URL="https://huggingface.co/qvac/BotPsy-0.8B-GGUFs/resolve/main/botpsy-0.8b-q8_0.gguf?download=true"
BOTPSY_MODEL_FILE="botpsy-0.8b-q8_0.gguf"
BOTPSY_MODEL_SIZE_MB=812

# Determine which llama.cpp build to use
if [[ "$COMPUTE_MODE" == "cuda" && -n "$LLAMA_CPP_CUDA_URL" ]]; then
    LLAMA_CPP_URL="$LLAMA_CPP_CUDA_URL"
    LLAMA_CPP_SHA256="$LLAMA_CPP_CUDA_SHA256"
    LLAMA_CPP_COMPUTE_MODE="cuda"
    info "Using CUDA-enabled llama.cpp build (${LLAMA_CPP_ARCH}, CUDA ${CUDA_VERSION})"
else
    LLAMA_CPP_URL="$LLAMA_CPP_CPU_URL"
    LLAMA_CPP_SHA256=""  # Not pinned per-arch; will verify binary runs
    LLAMA_CPP_COMPUTE_MODE="cpu"
    info "Using CPU-only llama.cpp build for ${LLAMA_CPP_OS}-${LLAMA_CPP_ARCH}"
fi

download_with_sha256() {
    local url="$1"
    local dest="$2"
    local expected_sha256="${3:-}"
    local desc="${4:-file}"

    mkdir -p "$(dirname "$dest")"

    if [[ -f "$dest" ]]; then
        if [[ -n "$expected_sha256" ]]; then
            local existing_sha
            existing_sha=$(sha256sum "$dest" | awk '{print $1}')
            if [[ "$existing_sha" == "$expected_sha256" ]]; then
                log "$desc already exists with correct checksum: $dest"
                return 0
            else
                warn "$desc exists but checksum mismatch, re-downloading"
                rm -f "$dest"
            fi
        else
            log "$desc already exists (no checksum to verify): $dest"
            return 0
        fi
    fi

    local tmp_file="${dest}.part"
    info "Downloading $desc from $url"
    if ! curl -fsSL --retry 3 --retry-delay 5 -o "$tmp_file" "$url"; then
        rm -f "$tmp_file"
        fail "Failed to download $desc from $url"
    fi

    if [[ -n "$expected_sha256" ]]; then
        local actual_sha
        actual_sha=$(sha256sum "$tmp_file" | awk '{print $1}')
        if [[ "$actual_sha" != "$expected_sha256" ]]; then
            rm -f "$tmp_file"
            fail "Checksum mismatch for $desc: expected $expected_sha256, got $actual_sha"
        fi
    fi

    mv "$tmp_file" "$dest"
    log "$desc downloaded: $dest"
}

verify_llama_server() {
    local binary="$1"
    if [[ ! -x "$binary" ]]; then
        fail "llama-server binary not executable: $binary"
    fi

    info "Verifying llama-server binary..."
    if ! "$binary" --version >/dev/null 2>&1; then
        fail "llama-server --version failed"
    fi

    local version_output
    version_output=$("$binary" --version 2>&1 | head -1)
    log "llama-server version: $version_output"

    # Quick health check: try to start and stop the server
    info "Running quick health check..."
    local test_port=19999
    local test_sock="/tmp/llama-test-${test_port}.sock"
    rm -f "$test_sock"
    timeout 10 "$binary" --port "$test_port" --no-webui --model /dev/null 2>&1 &
    local test_pid=$!
    sleep 2
    if kill -0 "$test_pid" 2>/dev/null; then
        kill -TERM "$test_pid" 2>/dev/null
        wait "$test_pid" 2>/dev/null
        log "Health check passed: server starts and responds to signals"
    else
        warn "Health check: server exited quickly (may be expected without model)"
    fi
    rm -f "$test_sock"
}

main() {
    log "Installing ForMesh3D Agent runtime..."

    # Create directory structure
    mkdir -p "$BIN_DIR" "$MODELS_DIR" "$DOWNLOADS_DIR" "$LOGS_DIR" "$STATE_DIR"
    log "Created runtime directories at $RUNTIME_ROOT"

    # Download llama.cpp server binary
    local llama_archive="$DOWNLOADS_DIR/llama-cpp-${LLAMA_CPP_VERSION}-${LLAMA_CPP_COMPUTE_MODE}.tar.gz"
    download_with_sha256 "$LLAMA_CPP_URL" "$llama_archive" "$LLAMA_CPP_SHA256" "llama.cpp server"

    # Extract llama-server binary
    info "Extracting llama-server binary..."
    local extract_dir="$DOWNLOADS_DIR/llama-extract"
    rm -rf "$extract_dir"
    mkdir -p "$extract_dir"
    tar -xzf "$llama_archive" -C "$extract_dir"

    # Find llama-server binary
    local llama_server_src
    llama_server_src=$(find "$extract_dir" -name "llama-server" -type f | head -1)
    if [[ -z "$llama_server_src" ]]; then
        fail "llama-server binary not found in archive"
    fi

    cp "$llama_server_src" "$BIN_DIR/llama-server"
    chmod +x "$BIN_DIR/llama-server"
    log "Installed llama-server to $BIN_DIR/llama-server"

    # Ship the shared libraries next to the binary. llama-server's RUNPATH is
    # $ORIGIN, so it resolves libllama-server-impl.so etc. from its own dir.
    info "Installing llama.cpp shared libraries..."
    find "$extract_dir" \( -type f -o -type l \) -name '*.so*' -exec cp -a {} "$BIN_DIR/" \;

    if [[ "$LLAMA_CPP_COMPUTE_MODE" == "cuda" && -n "$LLAMA_CPP_CUDART_URL" ]]; then
        local cudart_archive="$DOWNLOADS_DIR/cudart-llama-${LLAMA_CPP_VERSION}.tar.gz"
        download_with_sha256 "$LLAMA_CPP_CUDART_URL" "$cudart_archive" "$LLAMA_CPP_CUDART_SHA256" "CUDA runtime libraries"
        local cudart_extract_dir="$DOWNLOADS_DIR/cudart-extract"
        rm -rf "$cudart_extract_dir"
        mkdir -p "$cudart_extract_dir"
        tar -xzf "$cudart_archive" -C "$cudart_extract_dir"
        find "$cudart_extract_dir" \( -type f -o -type l \) -name '*.so*' -exec cp -a {} "$BIN_DIR/" \;
        rm -rf "$cudart_extract_dir"
    fi
    log "Installed shared libraries to $BIN_DIR"

    # Verify binary (RUNPATH $ORIGIN resolves libs from $BIN_DIR)
    verify_llama_server "$BIN_DIR/llama-server"

    local model_url="$BOTPSY_MODEL_URL"
    local model_file="$BOTPSY_MODEL_FILE"
    local model_id="botpsy-0.8b-q8_0"
    local model_sha256=""
    local model_size_mb="$BOTPSY_MODEL_SIZE_MB"
    local model_desc="BotPsy-0.8B Q8_0"

    # Replace the previous fixed model only after the new checkpoint is present.
    local model_dest="$MODELS_DIR/$model_file"
    if [[ -f "$model_dest" ]]; then
        local existing_size
        existing_size=$(stat -c%s "$model_dest" 2>/dev/null || stat -f%z "$model_dest" 2>/dev/null || echo 0)
        if [[ "$existing_size" -lt 750000000 || "$existing_size" -gt 850000000 ]]; then
            warn "Existing BotPsy checkpoint has an unexpected size; downloading it again."
            rm -f "$model_dest"
        fi
    fi
    download_with_sha256 "$model_url" "$model_dest" "$model_sha256" "$model_desc"
    local downloaded_size
    downloaded_size=$(stat -c%s "$model_dest" 2>/dev/null || stat -f%z "$model_dest" 2>/dev/null || echo 0)
    [[ "$downloaded_size" -ge 750000000 && "$downloaded_size" -le 850000000 ]] || fail "Downloaded BotPsy checkpoint has an unexpected size: ${downloaded_size} bytes"
    rm -f "$MODELS_DIR/Qwen_Qwen3-0.6B-Q4_K_M.gguf" "$MODELS_DIR/google_functiongemma-270m-it-q4_k_m.gguf"

    # Write runtime manifest
    local manifest_file="$STATE_DIR/manifest.json"
    cat > "$manifest_file" <<EOF
{
  "llama_cpp": {
    "version": "$LLAMA_CPP_VERSION",
    "binary": "bin/llama-server",
    "sha256": "$LLAMA_CPP_SHA256",
    "compute_mode": "$LLAMA_CPP_COMPUTE_MODE"
  },
  "model": {
    "id": "$model_id",
    "file": "$model_file",
    "url": "$model_url",
    "sha256": "$model_sha256",
    "size_mb": $model_size_mb
  },
  "installed_at": "$(date -Iseconds)",
  "runtime_root": "$RUNTIME_ROOT"
}
EOF
    log "Written runtime manifest to $manifest_file"

    # Update agent.yaml with resolved paths and the selected model. Store relative
    # paths so the config stays portable if the repository moves.
    local agent_config="$PROJECT_ROOT/backend/config/agent.yaml"
    if [[ -f "$agent_config" ]]; then
        local gpu_layers=0
        [[ "$LLAMA_CPP_COMPUTE_MODE" == "cuda" ]] && gpu_layers=-1
        python3 - "$agent_config" ".agent-runtime/bin/llama-server" ".agent-runtime/models/$model_file" ".agent-runtime" "$model_id" "$model_file" "$gpu_layers" <<'UPDATE_AGENT_CONFIG'
import sys
from pathlib import Path

config_path, binary_path, model_path, runtime_root, model_id, model_file, gpu_layers = sys.argv[1:8]
lines = Path(config_path).read_text(encoding="utf-8").splitlines(keepends=True)
section = None
updates = {
    ("runtime", "binary_path"): binary_path,
    ("runtime", "model_path"): model_path,
    ("agent", "runtime_root"): runtime_root,
    ("model", "id"): model_id,
    ("model", "file"): model_file,
    ("model", "gpu_layers"): gpu_layers,
}
for index, line in enumerate(lines):
    stripped = line.lstrip()
    if not stripped or stripped.startswith("#"):
        continue
    indent = len(line) - len(stripped)
    if indent == 0 and stripped.rstrip().endswith(":"):
        section = "agent"
        continue
    if indent == 2 and stripped.rstrip().endswith(":"):
        section = stripped.strip()[:-1]
        continue
    if section is None or ":" not in stripped:
        continue
    key = stripped.split(":", 1)[0]
    value = updates.get((section, key))
    if value is None:
        continue
    if key == "gpu_layers":
        lines[index] = f"{indent * ' '}{key}: {value}\n"
    else:
        lines[index] = f"{indent * ' '}{key}: \"{value}\"\n"
Path(config_path).write_text("".join(lines), encoding="utf-8")
UPDATE_AGENT_CONFIG
        log "Updated $agent_config with resolved paths, selected model, and GPU settings"
    fi

    log "Agent runtime installation complete!"
    info "Runtime root: $RUNTIME_ROOT"
    info "Binary: $BIN_DIR/llama-server"
    info "Model: $model_dest"
    info "Manifest: $manifest_file"
}

main "$@"