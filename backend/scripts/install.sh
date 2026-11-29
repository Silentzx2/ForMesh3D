#!/bin/bash
#
# ForMesh3D Backend API Installer
# Installs Python environment, PyTorch, model dependencies, and system libraries.
#
# Usage: bash scripts/install.sh [--cpu|--gpu] [--conda|--venv] [--auto]
#

set -euo pipefail

UV_PIP="uv pip"

# ── Project paths ────────────────────────────────────────────────────────────
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WHEEL_DIR="$PROJECT_ROOT/backend/thirdparty/wheels"
THIRDPARTY_DIR="$PROJECT_ROOT/backend/thirdparty"

# ── Load .env if present ─────────────────────────────────────────────────────
if [[ -f "$PROJECT_ROOT/.env" ]]; then
    set -a
    source "$PROJECT_ROOT/.env"
    set +a
fi

# ── Parse command line flags ─────────────────────────────────────────────────
AUTO_MODE=0
ENV_MANAGER="${FORMASH3D_ENV_MANAGER:-${AI_STUDIO_ENV_MANAGER:-conda}}"
FORCE_CPU=0
FORCE_CUDA=0
WITH_THIRDPARTY=0
CPU_EXTRAS=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --auto|-auto|-y|--yes|--non-interactive)
            AUTO_MODE=1
            export NONINTERACTIVE=1
            shift
            ;;
        --cpu)
            FORCE_CPU=1
            export FORMASH3D_COMPUTE=cpu
            shift
            ;;
        --gpu)
            FORCE_CUDA=1
            export FORMASH3D_COMPUTE=cuda
            shift
            ;;
        --cpu-extras)
            CPU_EXTRAS=1
            shift
            ;;
        --with-thirdparty)
            WITH_THIRDPARTY=1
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
            ENV_MANAGER="$2"
            export FORMASH3D_ENV_MANAGER="$2"
            shift 2
            ;;
        *)
            shift
            ;;
    esac
done

# ── Compute mode resolver ────────────────────────────────────────────────────
source "$PROJECT_ROOT/scripts/lib/compute_mode.sh"
COMPUTE_MODE=$(resolve_compute_mode) || exit $?
echo "[INFO] Compute mode: ${COMPUTE_MODE}"

# ── Helper functions ─────────────────────────────────────────────────────────

# Test whether a wheel file exists and is valid
_wheel_is_valid() {
    local whl="$1"
    [ -f "$whl" ] || return 1
    if command -v unzip >/dev/null 2>&1; then
        unzip -tqq "$whl" >/dev/null 2>&1
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import zipfile, sys; zipfile.ZipFile(sys.argv[1]).testzip()" "$whl" >/dev/null 2>&1
    else
        [ -s "$whl" ]
    fi
}

# Retry a command up to N times
_retry() {
    local max="${1:-3}"
    local delay="${2:-5}"
    shift 2
    local n=1
    while true; do
        if "$@"; then return 0; fi
        if [ "$n" -ge "$max" ]; then return 1; fi
        echo "[WARN] Command failed (attempt $n/$max). Retrying in ${delay}s..."
        sleep "${delay}"
        n=$((n + 1))
    done
}

# Install one matching local wheel; fall back to pip if not found
install_local_wheel() {
    local pattern="$1"
    local label="$2"
    local wheel=""

    if [ -d "$WHEEL_DIR" ]; then
        wheel="$(find "$WHEEL_DIR" -maxdepth 1 -type f -name "$pattern" -print -quit)"
    fi

    if [ -n "$wheel" ]; then
        if ! _wheel_is_valid "$wheel"; then
            echo "[WARN] Local wheel for $label appears corrupted: $(basename "$wheel"); skipping."
            return 1
        fi
        echo "[INFO] Using local wheel for $label: $(basename "$wheel")"
        $UV_PIP install "$wheel" && return 0
        echo "[WARN] Local wheel for $label failed; falling back to source build."
    fi
    return 1
}

# Build SF3D's two native extensions against the exact PyTorch installed above.
# The upstream requirements file is intentionally not installed wholesale:
# it pins older transformers/huggingface-hub/numpy versions that conflict with
# ForMesh3D's shared model environment.
install_sf3d_native_extensions() {
    local sf3d_root="$THIRDPARTY_DIR/StableFast3D"
    local texture_baker_dir="$sf3d_root/texture_baker"
    local uv_unwrapper_dir="$sf3d_root/uv_unwrapper"

    if [[ ! -f "$texture_baker_dir/setup.py" || ! -f "$uv_unwrapper_dir/setup.py" ]]; then
        if command -v git >/dev/null 2>&1 && git -C "$PROJECT_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
            echo "[INFO] Initializing backend/thirdparty submodule..."
            git -C "$PROJECT_ROOT" submodule update --init --recursive --progress backend/thirdparty || return 1
        fi
    fi

    if [[ ! -f "$texture_baker_dir/setup.py" || ! -f "$uv_unwrapper_dir/setup.py" ]]; then
        echo "[ERROR] StableFast3D native sources are missing. Initialize backend/thirdparty before installing SF3D."
        return 1
    fi

    if ! python -c 'from torch.utils.cpp_extension import CUDA_HOME; raise SystemExit(0 if CUDA_HOME else 1)'; then
        echo "[ERROR] CUDA toolkit/nvcc was not found. SF3D texture_baker requires a CUDA extension for GPU inference."
        echo "[ERROR] Install a CUDA toolkit matching the installed PyTorch CUDA build, then rerun this installer."
        return 1
    fi

    echo "[INFO] Building SF3D texture_baker CUDA extension..."
    USE_CUDA=1 $UV_PIP install --reinstall --no-build-isolation "$texture_baker_dir" || {
        echo "[ERROR] SF3D texture_baker CUDA extension build failed."
        return 1
    }

    echo "[INFO] Building SF3D uv_unwrapper native extension..."
    $UV_PIP install --reinstall --no-build-isolation "$uv_unwrapper_dir" || {
        echo "[ERROR] SF3D uv_unwrapper native extension build failed."
        return 1
    }

    python - <<'PY'
import torch
import texture_baker
import texture_baker._C
import uv_unwrapper
import uv_unwrapper._C

if not callable(getattr(texture_baker, "TextureBaker", None)):
    raise SystemExit("texture_baker.TextureBaker is not available")
if not callable(getattr(uv_unwrapper, "Unwrapper", None)):
    raise SystemExit("uv_unwrapper.Unwrapper is not available")
for operation in ("rasterize", "interpolate"):
    dispatch_name = f"texture_baker_cpp::{operation}"
    if not torch._C._dispatch_has_kernel_for_dispatch_key(dispatch_name, "CUDA"):
        raise SystemExit(f"{dispatch_name} has no CUDA kernel; rebuild texture_baker with CUDA enabled")
print("SF3D native extensions verified: texture_baker CUDA kernels and uv_unwrapper")
PY
}

# Ensure release wheels are available in WHEEL_DIR
ensure_release_wheels() {
    mkdir -p "$WHEEL_DIR"
    echo "[INFO] Downloading release wheels to $WHEEL_DIR..."
    python3 -c '
import urllib.request, json, os, sys
req = urllib.request.Request("https://api.github.com/repos/Silentzx2/ForMesh3D/releases/tags/Wheels", headers={"User-Agent": "ForMash3D-Installer"})
try:
    for a in json.loads(urllib.request.urlopen(req, timeout=30).read()).get("assets", []):
        if a["name"].endswith(".whl"):
            p = os.path.join(sys.argv[1], a["name"])
            if not os.path.exists(p):
                urllib.request.urlretrieve(a["browser_download_url"], p)
except Exception as e:
    print(f"[WARN] Wheel download warning: {e}")
' "$WHEEL_DIR" 2>/dev/null || true
}

# Ensure Blender executable is available
ensure_blender() {
    local blender_bin=""
    if [[ -n "${BLENDER_EXECUTABLE:-}" && -x "${BLENDER_EXECUTABLE}" ]]; then
        blender_bin="${BLENDER_EXECUTABLE}"
    elif command -v blender >/dev/null 2>&1; then
        blender_bin="$(command -v blender)"
    elif [[ "${BLENDER_ENABLED:-true}" == "true" ]] && command -v apt-get >/dev/null 2>&1; then
        local sudo_cmd=""
        command -v sudo >/dev/null 2>&1 && sudo_cmd="sudo"
        echo "[INFO] Installing Blender via apt..."
        $sudo_cmd apt-get update -qq 2>/dev/null || true
        $sudo_cmd apt-get install -y --no-install-recommends blender 2>/dev/null || true
        blender_bin="$(command -v blender || true)"
    fi

    if [[ -z "$blender_bin" ]]; then
        echo "[WARN] Blender not available. Set BLENDER_EXECUTABLE=/path/to/blender."
        return 0
    fi

    if "$blender_bin" -b --python-expr "import bpy; assert hasattr(bpy.ops.object, 'quadriflow_remesh')" >/dev/null 2>&1; then
        echo "[SUCCESS] Blender QuadriFlow operator is available: $blender_bin"
    else
        echo "[WARN] Blender is installed but QuadriFlow is unavailable. Script quad retopology will report a dependency error; triangle retopology remains available."
    fi
}
# Persist the selected manager and exact environment so runtime startup
# never guesses between a Conda base, another env, or a default venv path.
persist_env_config() {
    local env_file="$PROJECT_ROOT/.env"
    local pair key value
    local pairs=(
        "FORMASH3D_ENV_MANAGER=$ENV_MANAGER"
        "AI_STUDIO_ENV_MANAGER=$ENV_MANAGER"
        "PYTHON_EXEC=$ACTIVE_PYTHON"
        "UV_PYTHON=$ACTIVE_PYTHON"
    )
    if [[ "$ENV_MANAGER" == "venv" ]]; then
        pairs+=("FORMASH3D_VENV_PATH=$ENV_DIR" "FORMASH3D_CONDA_ENV_PATH=")
    else
        pairs+=("FORMASH3D_VENV_PATH=" "FORMASH3D_CONDA_ENV_NAME=$ENV_NAME" "FORMASH3D_CONDA_ENV_PATH=$CONDA_ENV_PATH")
    fi

    if [[ ! -f "$env_file" && -f "$PROJECT_ROOT/.env.example" ]]; then
        cp "$PROJECT_ROOT/.env.example" "$env_file"
    fi
    [[ -f "$env_file" ]] || return 0

    for pair in "${pairs[@]}"; do
        key="${pair%%=*}"
        value="${pair#*=}"
        ENV_CONFIG_KEY="$key" ENV_CONFIG_VALUE="$value" python - "$env_file" <<'PY'
import os
import shlex
import sys
import tempfile

path = sys.argv[1]
key = os.environ["ENV_CONFIG_KEY"]
value = os.environ["ENV_CONFIG_VALUE"]
replacement = f"{key}={shlex.quote(value)}"
with open(path, "r", encoding="utf-8") as stream:
    lines = stream.readlines()
output = []
written = False
for line in lines:
    if line.startswith(f"{key}="):
        if not written:
            output.append(replacement + "\n")
            written = True
    else:
        output.append(line)
if not written:
    output.append(replacement + "\n")
directory = os.path.dirname(path) or "."
fd, temporary = tempfile.mkstemp(prefix=".env.", dir=directory, text=True)
try:
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        stream.writelines(output)
    os.replace(temporary, path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PY
    done
    echo "[INFO] Persisted selected Python environment to $env_file"
}

# ── Header ───────────────────────────────────────────────────────────────────
echo "========================================"
echo "Starting Backend-API Installation"
echo "========================================"
echo "The installation may take a while, please wait..."
echo ""

# ── Choose environment manager ───────────────────────────────────────────────
choose_env_manager() {
    local default="${ENV_MANAGER:-conda}"
    local choice=""
    if [[ "${AUTO_MODE:-0}" == "1" || "${NONINTERACTIVE:-0}" == "1" || "${CI:-}" == "true" || -n "${FORMASH3D_ENV_MANAGER:-}" || ! -t 0 ]]; then
        choice="${default}"
        echo "[INFO] Non-interactive / Auto mode: selected '${choice}'"
    elif [ -e /dev/tty ]; then
        read -r -p "Select environment manager [conda|venv] (default: ${default}): " choice < /dev/tty || choice=""
    else
        read -r -p "Select environment manager [conda|venv] (default: ${default}): " choice || choice=""
    fi
    choice="${choice:-${default}}"
    case "${choice}" in
        conda|Conda|CONDA) ENV_MANAGER="conda" ;;
        venv|Venv|VENV) ENV_MANAGER="venv" ;;
        *)
            echo "[WARN] Invalid choice '${choice}'. Falling back to ${default}."
            ENV_MANAGER="${default}"
            ;;
    esac
    export FORMASH3D_ENV_MANAGER="${ENV_MANAGER}"
    export AI_STUDIO_ENV_MANAGER="${ENV_MANAGER}"
    echo "[INFO] Using environment manager: ${ENV_MANAGER}"
    echo "[INFO] Target environment: ${FORMASH3D_CONDA_ENV_NAME:-3daigc-api} (Python 3.10)"
}
choose_env_manager

# ── Activate Python environment (conda or venv) ──────────────────────────────
ENV_NAME="${FORMASH3D_CONDA_ENV_NAME:-${CONDA_ENV_NAME:-3daigc-api}}"
CONDA_ENV_PATH="${FORMASH3D_CONDA_ENV_PATH:-${CONDA_ENV_PATH:-}}"
ENV_DIR=""

if [[ "${ENV_MANAGER}" == "conda" ]]; then
    if ! command -v conda >/dev/null 2>&1; then
        for candidate in "$HOME/miniconda3" "/opt/conda" "$HOME/anaconda3" "/root/miniconda3"; do
            if [[ -f "$candidate/etc/profile.d/conda.sh" ]]; then
                source "$candidate/etc/profile.d/conda.sh"
                export PATH="$candidate/bin:$PATH"
                break
            fi
        done
    fi

    if ! command -v conda >/dev/null 2>&1; then
        echo "[INFO] Conda not found. Installing Miniconda..."
        CONDA_HOME="${CONDA_HOME:-$HOME/miniconda3}"
        MINICONDA_URL="https://repo.anaconda.com/miniconda/Miniconda3-latest-Linux-x86_64.sh"
        INSTALLER="/tmp/miniconda-installer.sh"
        if curl -fsSL "$MINICONDA_URL" -o "$INSTALLER"; then
            bash "$INSTALLER" -b -u -p "$CONDA_HOME" || true
            rm -f "$INSTALLER"
        else
            echo "[WARN] Could not download Miniconda; falling back to venv."
            rm -f "$INSTALLER"
        fi
        export PATH="$CONDA_HOME/bin:$PATH"
        if [[ -f "$CONDA_HOME/etc/profile.d/conda.sh" ]]; then
            source "$CONDA_HOME/etc/profile.d/conda.sh"
        fi
    fi

    if command -v conda >/dev/null 2>&1; then
        echo "[INFO] Conda: $(conda --version 2>&1)"
        conda tos accept --override-channels --channel https://repo.anaconda.com/pkgs/main 2>/dev/null || true
        conda tos accept --override-channels --channel https://repo.anaconda.com/pkgs/r 2>/dev/null || true
        eval "$(conda shell.bash hook 2>/dev/null || true)"

        if [[ -n "$CONDA_ENV_PATH" ]]; then
            CONDA_ENV_PATH="${CONDA_ENV_PATH/#\~/$HOME}"
            [[ "$CONDA_ENV_PATH" == /* ]] || CONDA_ENV_PATH="$PROJECT_ROOT/$CONDA_ENV_PATH"
            if [[ ! -d "$CONDA_ENV_PATH/conda-meta" ]]; then
                echo "[INFO] Creating selected Conda prefix '$CONDA_ENV_PATH' (Python 3.10)..."
                conda create -p "$CONDA_ENV_PATH" python=3.10 -y || {
                    echo "[ERROR] Could not create selected Conda prefix: $CONDA_ENV_PATH"
                    exit 1
                }
            fi
            conda activate "$CONDA_ENV_PATH" 2>/dev/null || source activate "$CONDA_ENV_PATH" 2>/dev/null || {
                echo "[ERROR] Could not activate selected Conda prefix: $CONDA_ENV_PATH"
                exit 1
            }
            ENV_DIR="$CONDA_ENV_PATH"
        elif [[ "$ENV_NAME" == "base" ]]; then
            conda activate base 2>/dev/null || source activate base 2>/dev/null || {
                echo "[ERROR] Could not activate selected Conda environment 'base'."
                exit 1
            }
        elif [[ "${CONDA_DEFAULT_ENV:-}" == "$ENV_NAME" ]]; then
            echo "[INFO] Conda environment '$ENV_NAME' already active."
        elif conda info --envs 2>/dev/null | awk '{print $1}' | grep -qx "$ENV_NAME"; then
            echo "[INFO] Activating selected Conda environment '$ENV_NAME'..."
            conda activate "$ENV_NAME" 2>/dev/null || source activate "$ENV_NAME" 2>/dev/null || {
                echo "[ERROR] Could not activate selected Conda environment '$ENV_NAME'."
                exit 1
            }
        else
            echo "[INFO] Creating selected Conda environment '$ENV_NAME' (Python 3.10)..."
            conda create -n "$ENV_NAME" python=3.10 -y || {
                echo "[ERROR] Could not create selected Conda environment '$ENV_NAME'."
                exit 1
            }
            conda activate "$ENV_NAME" 2>/dev/null || source activate "$ENV_NAME" 2>/dev/null || {
                echo "[ERROR] Could not activate selected Conda environment '$ENV_NAME'."
                exit 1
            }
        fi

        ACTIVE_CONDA_PREFIX="$(python -c 'import os, sys; print(os.path.realpath(sys.prefix))' 2>/dev/null || echo "")"
        CONDA_PY_VER="$(python -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || echo "")"
        if [[ "$CONDA_PY_VER" != "3.10" || ! -d "$ACTIVE_CONDA_PREFIX/conda-meta" ]]; then
            echo "[ERROR] Selected Conda environment is not a valid Python 3.10 Conda prefix."
            echo "        Environment: ${CONDA_ENV_PATH:-$ENV_NAME}"
            echo "        Python version: ${CONDA_PY_VER:-unknown}"
            exit 1
        fi
        if [[ -n "$CONDA_ENV_PATH" ]]; then
            EXPECTED_CONDA_PREFIX="$(cd "$CONDA_ENV_PATH" && pwd -P)"
            if [[ "$ACTIVE_CONDA_PREFIX" != "$EXPECTED_CONDA_PREFIX" ]]; then
                echo "[ERROR] Conda activated '$ACTIVE_CONDA_PREFIX' instead of '$EXPECTED_CONDA_PREFIX'."
                exit 1
            fi
        elif [[ "$ENV_NAME" != "base" && "${CONDA_DEFAULT_ENV:-}" != "$ENV_NAME" ]]; then
            echo "[ERROR] Conda activated '${CONDA_DEFAULT_ENV:-unknown}' instead of '$ENV_NAME'."
            exit 1
        fi
        ENV_DIR="$ACTIVE_CONDA_PREFIX"
    else
        echo "[WARN] Conda is unavailable. Falling back to venv..."
        ENV_MANAGER="venv"
    fi
fi

if [[ "${ENV_MANAGER}" == "venv" ]]; then
    if [[ -n "${FORMASH3D_VENV_PATH:-}" ]]; then
        ENV_DIR="${FORMASH3D_VENV_PATH/#\~/$HOME}"
        [[ "$ENV_DIR" == /* ]] || ENV_DIR="$PROJECT_ROOT/$ENV_DIR"
    elif [[ -n "${VIRTUAL_ENV:-}" && -f "$VIRTUAL_ENV/pyvenv.cfg" ]]; then
        ENV_DIR="$VIRTUAL_ENV"
    else
        ENV_DIR="$PROJECT_ROOT/3daigc-api"
        if [[ ! -f "$ENV_DIR/pyvenv.cfg" && -f "$PROJECT_ROOT/.venv/pyvenv.cfg" ]]; then
            ENV_DIR="$PROJECT_ROOT/.venv"
        fi
    fi

    if [[ ! -f "$ENV_DIR/pyvenv.cfg" ]]; then
        if [[ -e "$ENV_DIR" ]]; then
            echo "[ERROR] Selected venv path exists but is not a virtual environment: $ENV_DIR"
            exit 1
        fi
        echo "[INFO] Creating Python 3.10 venv at $ENV_DIR..."
        mkdir -p "$(dirname "$ENV_DIR")"
        # Legacy python3.10 install/venv creation logic (commented out in favor of uv venv)
        # if command -v python3.10 >/dev/null 2>&1; then
        #     python3.10 -m venv "$ENV_DIR" || exit 1
        # elif command -v uv >/dev/null 2>&1; then
        #     uv venv "$ENV_DIR" --python 3.10 --seed 2>/dev/null || uv venv "$ENV_DIR" --python 3.10 || exit 1
        # else
        #     python3 -m venv "$ENV_DIR" || exit 1
        # fi

        export PATH="$HOME/.local/bin:$PATH"
        if ! command -v uv >/dev/null 2>&1; then
            echo "[INFO] uv not found. Installing uv..."
            curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null 2>&1 || true
            export PATH="$HOME/.local/bin:$PATH"
        fi

        echo "[INFO] Creating Python 3.10 venv with uv at $ENV_DIR..."
        uv venv "$ENV_DIR" --python 3.10 || exit 1
    fi
    source "$ENV_DIR/bin/activate" || exit 1
    ACTIVE_VENV_PREFIX="$(python -c 'import os, sys; print(os.path.realpath(sys.prefix))' 2>/dev/null || echo "")"
    EXPECTED_VENV_PREFIX="$(cd "$ENV_DIR" && pwd -P)"
    if [[ "$ACTIVE_VENV_PREFIX" != "$EXPECTED_VENV_PREFIX" ]]; then
        echo "[ERROR] Activated venv '$ACTIVE_VENV_PREFIX' does not match selected path '$EXPECTED_VENV_PREFIX'."
        exit 1
    fi
    ENV_DIR="$ACTIVE_VENV_PREFIX"
fi

# Keep manager aliases in sync if Conda was unavailable and the installer fell back.
export FORMASH3D_ENV_MANAGER="$ENV_MANAGER"
export AI_STUDIO_ENV_MANAGER="$ENV_MANAGER"

echo "[INFO] Environment manager: $ENV_MANAGER"
echo "[INFO] Active Python: $(python -c 'import sys; print(sys.executable)')"
ACTIVE_PYTHON="$(python -c 'import sys; print(sys.executable)')"
export UV_PYTHON="$ACTIVE_PYTHON"

persist_env_config

if ! command -v uv >/dev/null 2>&1; then
    echo "[INFO] uv CLI not found. Installing uv..."
    curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null 2>&1 || true
    export PATH="$HOME/.local/bin:$PATH"
fi

# ── Build toolchain ──────────────────────────────────────────────────────────
echo "[INFO] Installing build toolchain..."
$UV_PIP install scikit-build-core pybind11 ninja setuptools wheel cython packaging setuptools-scm
if [ $? -eq 0 ]; then
    echo "[SUCCESS] Build toolchain installed"
else
    echo "[WARN] Build toolchain had warnings; continuing..."
fi

# ── PyTorch ──────────────────────────────────────────────────────────────────
if [[ "${COMPUTE_MODE:-}" == "cpu" ]]; then
    echo "[INFO] Installing PyTorch (CPU)..."
    $UV_PIP install torch==2.6.0 torchvision==0.21.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cpu || { echo "[ERROR] PyTorch install failed"; exit 1; }
    echo "[SUCCESS] PyTorch (CPU) installed."
else
    echo "[INFO] Installing PyTorch (CUDA)..."
    $UV_PIP install torch==2.6.0 torchvision==0.21.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124 || { echo "[ERROR] PyTorch install failed"; exit 1; }
    echo "[SUCCESS] PyTorch installed."
fi

# Disable build isolation (needed by flash-attn, nvdiffrec_render, etc.)
echo "[INFO] Build isolation: disabled (PIP_NO_BUILD_ISOLATION=1)"
export PIP_NO_BUILD_ISOLATION=1
export UV_NO_BUILD_ISOLATION=1

if [[ "${COMPUTE_MODE:-}" == "cuda" ]]; then
    ensure_release_wheels
fi

# ── Project requirements ──────────────────────────────────────────────────────
echo ""
echo "========================================"
echo "Installing Project Requirements"
echo "========================================"
echo "The installation may take a while, please wait..."
echo ""
ensure_blender

echo "[INFO] Installing requirements.txt..."
$UV_PIP install -r "$PROJECT_ROOT/backend/requirements.txt" || { echo "[ERROR] Requirements install failed"; exit 1; }
echo "[SUCCESS] Project requirements installed."

# ── Model requirements & custom dependencies (GPU only) ──────────────────────
if [[ "${COMPUTE_MODE:-}" == "cuda" ]]; then
    echo ""
    echo "========================================"
    echo "Installing Model Dependencies"
    echo "========================================"
    echo "The installation may take a while, please wait..."
    echo ""

    if [[ -f "$PROJECT_ROOT/backend/requirements-models.txt" ]]; then
        echo "[INFO] Installing requirements-models.txt..."
        $UV_PIP install --find-links="$WHEEL_DIR" -r "$PROJECT_ROOT/backend/requirements-models.txt" --index-strategy unsafe-best-match || { echo "[ERROR] Model requirements install failed"; exit 1; }
        echo "[SUCCESS] Model requirements installed."
    fi

    install_sf3d_native_extensions || exit 1

    echo ""
    echo "========================================"
    echo "Installing Custom GitHub/Wheel Dependencies"
    echo "========================================"
    echo "The installation may take a while, please wait..."
    echo ""
    echo "[INFO] Installing model dependencies from GitHub/wheel sources..."

    # flash-attn — prebuilt wheel only, no source build
    echo "[INFO] Installing flash-attn..."
    install_local_wheel "flash_attn-*.whl" "flash-attn" || { echo "[ERROR] flash-attn wheel not found in $WHEEL_DIR"; exit 1; }

    # diso — prebuilt wheel only, no source build
    echo "[INFO] Installing diso..."
    install_local_wheel "diso-*.whl" "diso" || { echo "[ERROR] diso wheel not found in $WHEEL_DIR"; exit 1; }

    # nvdiffrast — prebuilt wheel only, no source build
    echo "[INFO] Installing nvdiffrast..."
    install_local_wheel "nvdiffrast-*.whl" "nvdiffrast" || { echo "[ERROR] nvdiffrast wheel not found in $WHEEL_DIR"; exit 1; }

    # nvdiffrec_render — prebuilt wheel only, no source build
    echo "[INFO] Installing nvdiffrec..."
    install_local_wheel "nvdiffrec_render-*.whl" "nvdiffrec" || { echo "[ERROR] nvdiffrec wheel not found in $WHEEL_DIR"; exit 1; }

    # CuMesh — prebuilt wheel only, no source build
    echo "[INFO] Installing CuMesh..."
    install_local_wheel "cumesh-*.whl" "CuMesh" || { echo "[ERROR] CuMesh wheel not found in $WHEEL_DIR"; exit 1; }

    # o-voxel — prebuilt wheel only, no source build
    echo "[INFO] Installing o-voxel..."
    install_local_wheel "o_voxel-*.whl" "o-voxel" || { echo "[ERROR] o-voxel wheel not found in $WHEEL_DIR"; exit 1; }

    # torchmcubes — use the prebuilt wheel when available; TripoSR has a local skimage fallback.
    echo "[INFO] Installing torchmcubes..."
    install_local_wheel "torchmcubes-*.whl" "torchmcubes" \
        || echo "[WARN] torchmcubes wheel unavailable; TripoSR will use skimage marching_cubes fallback."

    # custom_rasterizer — Hunyuan3D-2 differentiable rasterizer CUDA extension.
    # Prebuilt wheel only, no source build. Required by hunyuan3d_v20_paint_image_mesh_painting.
    echo "[INFO] Installing custom_rasterizer..."
    install_local_wheel "custom_rasterizer-*.whl" "custom_rasterizer" || { echo "[ERROR] custom_rasterizer wheel not found in $WHEEL_DIR"; exit 1; }

    # kaolin (NVIDIA S3 wheel — no wheel-house copy)
    echo "[INFO] Installing kaolin..."
    $UV_PIP install --find-links="$WHEEL_DIR" kaolin -f https://nvidia-kaolin.s3.us-east-2.amazonaws.com/torch-2.6.0_cu124.html \
        || { echo "[ERROR] kaolin install failed"; exit 1; }

    # diff_gaussian_rasterization — prebuilt wheel only, no source build
    echo "[INFO] Installing diff-gaussian-rasterization..."
    install_local_wheel "diff_gaussian_rasterization-*.whl" "diff-gaussian-rasterization" || { echo "[ERROR] diff-gaussian-rasterization wheel not found in $WHEEL_DIR"; exit 1; }

    # pytorch3d — prebuilt wheel only, no source build
    echo "[INFO] Installing pytorch3d..."
    install_local_wheel "pytorch3d-*.whl" "pytorch3d" || { echo "[ERROR] pytorch3d wheel not found in $WHEEL_DIR"; exit 1; }

    # torch_scatter — prebuilt wheel only, no source build
    echo "[INFO] Installing torch_scatter..."
    install_local_wheel "torch_scatter-*.whl" "torch_scatter" || { echo "[ERROR] torch_scatter wheel not found in $WHEEL_DIR"; exit 1; }

    # spconv-cu124 — prebuilt wheel only, no source build
    echo "[INFO] Installing spconv-cu124..."
    install_local_wheel "spconv_cu124-*.whl" "spconv-cu124" || { echo "[ERROR] spconv-cu124 wheel not found in $WHEEL_DIR"; exit 1; }

    # flex_gemm — prebuilt wheel only, no source build (Pixal3D sparse conv backend).
    # Try wheel-house fast path first; fall back to direct URL wheel if absent.
    echo "[INFO] Installing flex_gemm..."
    if ! install_local_wheel "flex_gemm-*.whl" "flex_gemm"; then
        echo "[WARN] flex_gemm not in $WHEEL_DIR; installing from direct URL..."
        $UV_PIP install "https://github.com/JeffreyXiang/Storages/releases/download/Space_Wheels_251210/flex_gemm-0.0.1-cp310-cp310-linux_x86_64.whl" || echo "[ERROR] flex_gemm install failed — Pixal3D sparse conv will fall back to 'none' via SPARSE_CONV_BACKEND env."
    fi

    # torchsparse — CUDA sparse convolution backend for Direct3D-S2 / TRELLIS (TriFlow).
    # Try wheel-house fast path first; fall back to pinned git source per backend/thirdparty/triflow/setup.sh:11.
    # Required by Direct3D-S2's default sparse backend (BACKEND='torchsparse').
    echo "[INFO] Installing torchsparse (TriFlow sparse conv backend)..."
    if ! install_local_wheel "torchsparse-2.1.0-cp310-cp310-linux_x86_64.whl" "torchsparse"; then
        echo "[WARN] torchsparse wheel not in $WHEEL_DIR; building from pinned git source..."
        $UV_PIP install --no-build-isolation "git+https://github.com/mit-han-lab/torchsparse.git@385f5ce8718fcae93540511b7f5832f4e71fd835" || echo "[ERROR] torchsparse install failed — TriFlow will fail to load its SparseSDFVAE."
    fi

    # udf_ext — Direct3D-S2 CUDA extension for mesh2index (imported by direct3d_s2.utils.mesh)
    # Bundled under third_party/voxelize; needs nvcc + torch ABI. Cap parallel jobs to avoid OOM.
    if [ -d "$THIRDPARTY_DIR/Direct3D-S2/third_party/voxelize" ]; then
        echo "[INFO] Building Direct3D-S2 udf_ext CUDA extension..."
        MAX_JOBS="${MAX_JOBS:-2}" $UV_PIP install --no-build-isolation "$THIRDPARTY_DIR/Direct3D-S2/third_party/voxelize" || echo "[WARN] udf_ext build failed — Direct3D-S2 pipeline import will fail (import udf_ext)."
    fi

    # natten — prebuilt wheel only, no source build (Pixal3D NAF upsample attention).
    # Try wheel-house fast path first; fall back to direct URL wheel if absent.
    echo "[INFO] Installing natten..."
    if ! install_local_wheel "natten-*.whl" "natten"; then
        echo "[WARN] natten not in $WHEEL_DIR; installing from direct URL..."
        $UV_PIP install "https://github.com/LDYang694/Storages/releases/download/20260430/natten-0.21.0+torch2.6cu124-cp310-cp310-linux_x86_64.whl" || echo "[WARN] natten direct URL install failed — Pixal3D NAF cascade may fail if used."
    fi

    # utils3d — pure-Python 3D vision/graphics library from Git source (TRELLIS texture / Pixal3D)
    # Pinned to the commit TRELLIS was built against: newer master removed
    # RastContext/rasterize_triangle_faces, which TRELLIS texture baking still uses.
    echo "[INFO] Installing utils3d..."
    if ! install_local_wheel "utils3d-*.whl" "utils3d"; then
        echo "[INFO] Installing utils3d from Git source..."
        $UV_PIP install "git+https://github.com/EasternJournalist/utils3d.git@9a4eb15e4021b67b12c460c7057d642626897ec8" || { echo "[ERROR] utils3d install failed"; exit 1; }
    fi

    # pyfqmr-triflow — custom constrained QEM simplification for TriFlow neural retopology
    if [ -d "$THIRDPARTY_DIR/triflow/third_party/pyfqmr-triflow" ]; then
        echo "[INFO] Installing pyfqmr-triflow..."
        $UV_PIP install -e "$THIRDPARTY_DIR/triflow/third_party/pyfqmr-triflow" || echo "[WARN] pyfqmr-triflow install failed"
    fi

    # PartUV — prebuilt PyPI wheel (no C++/CGAL source build; --no-deps keeps trimesh>=4.12)
    echo "[INFO] Installing partuv (prebuilt PyPI wheel)..."
    $UV_PIP install --no-deps "partuv==0.1.2" || echo "[WARN] partuv wheel install failed"

    # bpy — Blender Python 4.0 wheel for SkinTokens & PartUV packing (Python 3.10 compatible)
    # bpy's __init__.so links against Intel Embree and needs rtcIsSYCLDeviceSupported.
    # install.sh never installed embree, so bpy import fails with "undefined symbol".
    # Install the system embree library first so bpy can load on Debian/Ubuntu.
    if command -v apt-get >/dev/null 2>&1 || command -v apt >/dev/null 2>&1; then
        APT_BIN="$(command -v apt-get 2>/dev/null || command -v apt 2>/dev/null)"
        echo "[INFO] Installing embree system library required by bpy wheel..."
        $APT_BIN install -y --no-install-recommends libembree3 2>/dev/null || \
            echo "[WARN] libembree3 install failed — bpy may fail to import (undefined symbol: rtcIsSYCLDeviceSupported)"
    fi
    echo "[INFO] Installing bpy==4.0.0 from Blender PyPI..."
    $UV_PIP install "bpy==4.0.0" --extra-index-url https://download.blender.org/pypi/ || echo "[WARN] bpy install failed"

    # Hunyuan3D-2.1 hy3dpaint — the texture pipeline imports the compiled
    # mesh_inpaint_processor extension; upstream ships only the .cpp source.
    hy3dpaint_renderer_dir="$THIRDPARTY_DIR/Hunyuan3D-2.1/hy3dpaint/DifferentiableRenderer"
    if [ -d "$hy3dpaint_renderer_dir" ]; then
        echo "[INFO] Compiling Hunyuan3D-2.1 hy3dpaint mesh_inpaint_processor..."
        if (cd "$hy3dpaint_renderer_dir" && bash compile_mesh_painter.sh); then
            echo "[SUCCESS] mesh_inpaint_processor compiled."
        else
            echo "[WARN] mesh_inpaint_processor compile failed; Hunyuan3D-2.1 Paint will fall back to HY 2.0 paint."
        fi
    fi

    # PartField — NVIDIA 3D Feature Fields for Part Segmentation (backend/thirdparty/PartField)
    if [ -d "backend/thirdparty/PartField" ]; then
        echo "[INFO] PartField source present at backend/thirdparty/PartField."
    fi

    echo "[SUCCESS] Model dependencies installed."
else
    echo "[INFO] Skipping model dependencies (no GPU detected)."
fi

# ARDY — NVIDIA Text-to-Motion (build motion_correction C++ extension if toolchain available)
if [ -d "$THIRDPARTY_DIR/ardy" ]; then
    echo "[INFO] Installing ARDY (including motion_correction C++ extension if toolchain available)..."
    $UV_PIP install --no-build-isolation --no-deps -e "$THIRDPARTY_DIR/ardy" || echo "[WARN] ARDY motion_correction C++ build skipped (toolchain/cmake unavailable)"
fi

# ── System runtime libraries ─────────────────────────────────────────────────
echo ""
echo "========================================"
echo "Installing System Runtime Libraries"
echo "========================================"
if command -v apt-get >/dev/null 2>&1 || command -v apt >/dev/null 2>&1; then
    APT_BIN="$(command -v apt-get 2>/dev/null || command -v apt 2>/dev/null)"
    echo "[INFO] Debian/Ubuntu detected. Installing system runtime libraries..."
    SUDO_CMD=""
    if [ "$(id -u)" -ne 0 ]; then
        if command -v sudo >/dev/null 2>&1; then
            SUDO_CMD="sudo"
        else
            echo "[ERROR] Root/sudo required for apt installs."
            exit 1
        fi
    fi
    if ! $SUDO_CMD "$APT_BIN" update -qq; then
        echo "[ERROR] Failed to update apt repositories."
        exit 1
    fi
    if ! $SUDO_CMD "$APT_BIN" install -y --no-install-recommends libsm6 libegl-mesa0 libgl1-mesa-dev; then
        echo "[ERROR] Failed to install system runtime libraries."
        exit 1
    fi
    echo "[SUCCESS] System runtime libraries installed."
else
    echo "[WARN] apt not found. Skipping system libraries."
    echo "[WARN] Ensure libsm6, libegl-mesa0, libgl1-mesa-dev are installed."
fi

# ── Validate runtime environment ─────────────────────────────────────────────
echo ""
echo "========================================"
echo "Validating Runtime Environment"
echo "========================================"
python -c "
import sys
print(f'Python Executable: {sys.executable}')
print(f'Python Version: {sys.version.split()[0]}')
try:
    import torch
    print(f'PyTorch Version: {torch.__version__}')
    print(f'PyTorch CUDA Version: {torch.version.cuda}')
    print(f'CUDA Available: {torch.cuda.is_available()}')
    if torch.cuda.is_available():
        print(f'GPU Device: {torch.cuda.get_device_name(0)}')
    else:
        print('GPU Device: None (CPU mode)')
except Exception as e:
    print(f'PyTorch/CUDA check error: {e}')
for pkg in ['numpy', 'diffusers', 'transformers', 'pymeshlab', 'open3d', 'trimesh', 'rembg']:
    try:
        mod = __import__(pkg)
        print(f'{pkg}: {getattr(mod, \"__version__\", \"installed\")}')
    except Exception as e:
        print(f'{pkg}: NOT FOUND ({e})')
"

persist_env_config 2>/dev/null || true

echo ""
echo "========================================"
echo "Installation Complete!"
echo "========================================"
echo "All installation done successfully!"