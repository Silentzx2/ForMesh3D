#!/usr/bin/env bash
# scripts/build.sh — Manual full-source CUDA/native extension builder.
# Run this ONLY when prebuilt release wheels do not match your CUDA/PyTorch/GPU
# environment. Never invoked automatically by setup.sh or install.sh.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
THIRDPARTY_DIR="$PROJECT_ROOT/backend/thirdparty"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
info() { printf "${CYAN}[BUILD]${NC} %s\n" "$*"; }
ok()   { printf "${GREEN}[OK]${NC}    %s\n" "$*"; }
warn() { printf "${YELLOW}[WARN]${NC}  %s\n" "$*" >&2; }
fail() { printf "${RED}[ERROR]${NC} %s\n" "$*" >&2; exit 1; }

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  cat <<'HELP'
Usage: bash scripts/build.sh

Manual source-build fallback for CUDA/C++ extensions when prebuilt release
wheels fail or do not match your CUDA/PyTorch setup. Prompts for CUDA and
Python environment paths if auto-detection fails, installs build tools,
exports parallel build variables, and compiles extensions from source.
HELP
  exit 0
fi

# ── 1. Detect or prompt for CUDA toolkit path ────────────────────────────────
detect_cuda_home() {
  if [[ -n "${CUDA_HOME:-}" && -x "${CUDA_HOME}/bin/nvcc" ]]; then
    printf '%s\n' "$CUDA_HOME"
    return 0
  fi
  for candidate in /usr/local/cuda-12.4 /usr/local/cuda; do
    if [[ -x "$candidate/bin/nvcc" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  if command -v nvcc >/dev/null 2>&1; then
    local nvcc_bin
    nvcc_bin="$(command -v nvcc)"
    printf '%s\n' "$(cd "$(dirname "$nvcc_bin")/.." && pwd)"
    return 0
  fi
  return 1
}

CUDA_PATH="$(detect_cuda_home || true)"
if [[ -z "$CUDA_PATH" ]]; then
  warn "CUDA toolkit (nvcc) could not be auto-detected. (To install CUDA 12.4 on Ubuntu, run: bash scripts/cuda_installer.sh)"
  read -r -p "Enter CUDA toolkit root path (e.g. /usr/local/cuda-12.4): " CUDA_PATH || true
fi
[[ -n "$CUDA_PATH" && -x "$CUDA_PATH/bin/nvcc" ]] || fail "Invalid CUDA path (nvcc not found at '$CUDA_PATH/bin/nvcc')."

export CUDA_HOME="$CUDA_PATH"
export CUDA_PATH="$CUDA_PATH"
export PATH="$CUDA_HOME/bin:$PATH"
export LD_LIBRARY_PATH="$CUDA_HOME/lib64:${LD_LIBRARY_PATH:-}"
export CPATH="$CUDA_HOME/include:${CPATH:-}"
ok "CUDA toolkit: $CUDA_HOME ($("$CUDA_HOME/bin/nvcc" --version | grep -oE 'release [0-9]+\.[0-9]+' || echo 'nvcc'))"

# ── 2. Detect or prompt for Python environment ───────────────────────────────
resolve_python_from_input() {
  local target="$1"
  if [[ -x "$target" && ! -d "$target" ]]; then
    printf '%s\n' "$target"
    return 0
  fi
  if [[ -x "$target/bin/python" ]]; then
    printf '%s\n' "$target/bin/python"
    return 0
  fi
  if command -v conda >/dev/null 2>&1; then
    local conda_base
    conda_base="$(conda info --base 2>/dev/null || true)"
    if [[ -n "$conda_base" && -x "$conda_base/envs/$target/bin/python" ]]; then
      printf '%s\n' "$conda_base/envs/$target/bin/python"
      return 0
    fi
  fi
  return 1
}

detect_python_env() {
  local env_name="${FORMASH3D_CONDA_ENV_NAME:-${CONDA_ENV_NAME:-3daigc-api}}"
  if [[ -n "${CONDA_PREFIX:-}" && -x "$CONDA_PREFIX/bin/python" ]]; then
    printf '%s\n' "$CONDA_PREFIX/bin/python"; return 0
  fi
  if [[ -n "${VIRTUAL_ENV:-}" && -x "$VIRTUAL_ENV/bin/python" ]]; then
    printf '%s\n' "$VIRTUAL_ENV/bin/python"; return 0
  fi
  for root in "$HOME/miniconda3" "/opt/conda" "$HOME/anaconda3" "/root/miniconda3"; do
    if [[ -x "$root/envs/$env_name/bin/python" ]]; then
      printf '%s\n' "$root/envs/$env_name/bin/python"; return 0
    fi
  done
  for venv_dir in "$PROJECT_ROOT/.venv" "$PROJECT_ROOT/3daigc-api" "$PROJECT_ROOT/backend/.venv" "$PROJECT_ROOT/backend/venv"; do
    if [[ -x "$venv_dir/bin/python" ]]; then
      printf '%s\n' "$venv_dir/bin/python"; return 0
    fi
  done
  return 1
}

PYTHON_BIN="$(detect_python_env || true)"
if [[ -z "$PYTHON_BIN" ]]; then
  warn "Python environment not found in Conda ($HOME/miniconda3, /opt/conda) or project root (.venv, 3daigc-api)."
  read -r -p "Enter Python env path, python binary, or Conda env name: " user_env || true
  PYTHON_BIN="$(resolve_python_from_input "$user_env" || true)"
fi
[[ -n "$PYTHON_BIN" && -x "$PYTHON_BIN" ]] || fail "Could not find a valid Python executable."

export PATH="$(dirname "$PYTHON_BIN"):$PATH"
"$PYTHON_BIN" -c 'import torch; print(f"[OK]    PyTorch {torch.__version__} (CUDA {torch.version.cuda})")' \
  || fail "PyTorch is not installed in '$PYTHON_BIN'. Install PyTorch first, then rerun scripts/build.sh."

SAVE_WHEELS=0
WHEELS_OUT_DIR="$PROJECT_ROOT/wheels"
read -r -p "Save portable built wheels to '$WHEELS_OUT_DIR'? [y/N]: " save_wheels_ans || save_wheels_ans=""
case "$save_wheels_ans" in
  y|Y|yes|YES)
    SAVE_WHEELS=1
    mkdir -p "$WHEELS_OUT_DIR"
    ok "Portable wheels will be saved to: $WHEELS_OUT_DIR"
    ;;
  *)
    info "Direct install mode: wheels will not be saved."
    ;;
esac

# ── 3. Install build tools & export full-force build env ─────────────────────
info "Installing system and Python build tools..."
if command -v apt-get >/dev/null 2>&1; then
  SUDO=""
  [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1 && SUDO="sudo"
  $SUDO apt-get update -qq 2>/dev/null || true
  $SUDO apt-get install -y --no-install-recommends build-essential cmake ninja-build git pkg-config 2>/dev/null || \
    warn "apt build tools install skipped or partially failed; continuing with existing toolchain."
fi
"$PYTHON_BIN" -m pip install --upgrade pip ninja packaging scikit-build-core pybind11 setuptools wheel cython
command -v ninja >/dev/null 2>&1 || fail "ninja binary not found on PATH after installing build tools."

NPROC="$(nproc 2>/dev/null || echo 4)"
export MAX_JOBS="$NPROC"
export CMAKE_BUILD_PARALLEL_LEVEL="$NPROC"
export CMAKE_GENERATOR="Ninja"
export CMAKE_ARGS="-G Ninja -DCMAKE_BUILD_PARALLEL_LEVEL=$NPROC"
export PIP_NO_BUILD_ISOLATION=1
export UV_NO_BUILD_ISOLATION=1
export FORCE_CUDA=1
export USE_CUDA=1
export TORCH_CUDA_ARCH_LIST="${TORCH_CUDA_ARCH_LIST:-7.5;8.0;8.6;8.9;9.0+PTX}"

info "Build env: ninja=$(ninja --version 2>/dev/null)  MAX_JOBS=$MAX_JOBS  CMAKE_GENERATOR=$CMAKE_GENERATOR  TORCH_CUDA_ARCH_LIST=$TORCH_CUDA_ARCH_LIST"

# ── 4. Ensure thirdparty submodule ───────────────────────────────────────────
if [[ -z "$(ls -A "$THIRDPARTY_DIR" 2>/dev/null)" ]]; then
  if git -C "$PROJECT_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    info "Initializing backend/thirdparty submodule..."
    git -C "$PROJECT_ROOT" submodule update --init --recursive --progress
  else
    warn "backend/thirdparty is empty and .git is missing; local thirdparty builds will be skipped."
  fi
fi

# ── 5. Source builds ─────────────────────────────────────────────────────────
FAILED_TARGETS=()
run_build() {
  local label="$1"
  shift
  info "Building $label from source..."
  if "$@"; then
    ok "$label built."
  else
    warn "$label source build failed."
    FAILED_TARGETS+=("$label")
  fi
}

run_pkg_build() {
  local label="$1"
  local target="$2"
  shift 2
  local extra_flags=("$@")
  info "Building $label from source..."
  if [[ "$SAVE_WHEELS" -eq 1 ]]; then
    local tmp_dir
    tmp_dir="$(mktemp -d)"
    if "$PYTHON_BIN" -m pip wheel --no-build-isolation --no-deps ${extra_flags[@]+"${extra_flags[@]}"} --wheel-dir "$tmp_dir" "$target" && \
       cp -f "$tmp_dir"/*.whl "$WHEELS_OUT_DIR"/ && \
       "$PYTHON_BIN" -m pip install --no-deps --force-reinstall "$tmp_dir"/*.whl; then
      ok "$label built and saved to $WHEELS_OUT_DIR."
    else
      warn "$label source build failed."
      FAILED_TARGETS+=("$label")
    fi
    rm -rf "$tmp_dir"
  else
    if "$PYTHON_BIN" -m pip install --no-build-isolation --no-deps --force-reinstall ${extra_flags[@]+"${extra_flags[@]}"} "$target"; then
      ok "$label built."
    else
      warn "$label source build failed."
      FAILED_TARGETS+=("$label")
    fi
  fi
}

# Local thirdparty C++/CUDA extensions
[[ -d "$THIRDPARTY_DIR/StableFast3D/texture_baker" ]] && \
  run_pkg_build "texture_baker (SF3D)" "$THIRDPARTY_DIR/StableFast3D/texture_baker"
[[ -d "$THIRDPARTY_DIR/StableFast3D/uv_unwrapper" ]] && \
  run_pkg_build "uv_unwrapper (SF3D)" "$THIRDPARTY_DIR/StableFast3D/uv_unwrapper"
[[ -d "$THIRDPARTY_DIR/Direct3D-S2/third_party/voxelize" ]] && \
  run_pkg_build "udf_ext (Direct3D-S2)" "$THIRDPARTY_DIR/Direct3D-S2/third_party/voxelize"
[[ -d "$THIRDPARTY_DIR/triflow/third_party/pyfqmr-triflow" ]] && \
  run_pkg_build "pyfqmr-triflow (TriFlow)" "$THIRDPARTY_DIR/triflow/third_party/pyfqmr-triflow"
[[ -d "$THIRDPARTY_DIR/ardy" ]] && \
  run_pkg_build "ardy (motion_correction)" "$THIRDPARTY_DIR/ardy" --no-deps
if [[ -f "$THIRDPARTY_DIR/Hunyuan3D-2.1/hy3dpaint/DifferentiableRenderer/compile_mesh_painter.sh" ]]; then
  run_build "mesh_inpaint_processor (Hunyuan3D-2.1)" bash -c "cd '$THIRDPARTY_DIR/Hunyuan3D-2.1/hy3dpaint/DifferentiableRenderer' && bash compile_mesh_painter.sh"
fi

# Additional thirdparty CUDA extensions (custom_rasterizer, diff-gaussian-rasterization, o-voxel, cumesh, nvdiffrec)
if [[ -d "$THIRDPARTY_DIR" ]]; then
  while IFS= read -r -d '' ext_setup; do
    ext_dir="$(dirname "$ext_setup")"
    run_pkg_build "${ext_dir#"$THIRDPARTY_DIR/"}" "$ext_dir"
  done < <(find "$THIRDPARTY_DIR" -maxdepth 4 -type f -name setup.py \
    \( -path '*/custom_rasterizer/setup.py' -o -path '*/diff-gaussian-rasterization/setup.py' -o -path '*/diff_gaussian_rasterization/setup.py' \
       -o -path '*/o-voxel/setup.py' -o -path '*/o_voxel/setup.py' -o -path '*/cumesh/setup.py' -o -path '*/CuMesh/setup.py' \
       -o -path '*/nvdiffrec_render/setup.py' -o -path '*/nvdiffrec/setup.py' \) -print0 | sort -z)
fi

# Upstream / PyPI CUDA extensions compiled from source
run_pkg_build "torchsparse" "git+https://github.com/mit-han-lab/torchsparse.git@385f5ce8718fcae93540511b7f5832f4e71fd835"
run_pkg_build "flash-attn" "flash-attn==2.7.4.post1" --no-binary flash-attn
run_pkg_build "diso" "diso" --no-binary diso
run_pkg_build "nvdiffrast" "git+https://github.com/NVlabs/nvdiffrast.git"
run_pkg_build "torch-scatter" "torch-scatter" --no-binary torch-scatter
run_pkg_build "torchmcubes" "torchmcubes" --no-binary torchmcubes
run_pkg_build "pytorch3d" "git+https://github.com/facebookresearch/pytorch3d.git@v0.7.8"

echo ""
if [[ "${#FAILED_TARGETS[@]}" -gt 0 ]]; then
  warn "Finished with failures in: ${FAILED_TARGETS[*]}"
  exit 1
fi
ok "All source builds completed successfully."
