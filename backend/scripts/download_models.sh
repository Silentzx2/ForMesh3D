#!/bin/bash

# 3DAIGC Model Download Script
# Usage: ./download_models.sh [OPTIONS]
# 
# Available models:
#   hunyuan21, hunyuan2mini, trellis, trellis-text, trellis2,
#   skintokens, unirig, partuv, triposg, triposr, ardy, pixal3d, taoflowforge, misc, all
#
# Options:
#   -h, --help              Show this help message
#   -m, --models MODEL      Comma-separated list of models to download (default: all)
#   -v, --verify            Verify existing models without downloading
#   -f, --force             Force re-download even if files exist
#   --list                  List all available models

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PROJECT_ROOT="$(cd "$BACKEND_DIR/.." && pwd)"
THIRDPARTY_DIR="$PROJECT_ROOT/backend/thirdparty"

# Load .env before resolving MODEL_STORAGE_ROOT so downloads and backend/loader.py
# use the same configured weights directory.
# Load .env if present
if [[ -f "$PROJECT_ROOT/.env" ]]; then
    set -a
    # shellcheck disable=SC1091
    source "$PROJECT_ROOT/.env"
    set +a
elif [[ -f "$BACKEND_DIR/.env" ]]; then
    set -a
    # shellcheck disable=SC1091
    source "$BACKEND_DIR/.env"
    set +a
fi

# Shared model-weights root: honors MODEL_STORAGE_ROOT (default backend/pretrained),
# resolved against the stable project root—not the incidental CWD—so the download
# manager and backend/loader.py agree on the weights directory for every model.
if [ -n "${MODEL_STORAGE_ROOT:-}" ]; then
    case "$MODEL_STORAGE_ROOT" in
        /*)  PRETRAINED_DIR="$MODEL_STORAGE_ROOT" ;;
        *)   PRETRAINED_DIR="$PROJECT_ROOT/$MODEL_STORAGE_ROOT" ;;
    esac
else
    PRETRAINED_DIR="$PROJECT_ROOT/backend/pretrained"
fi

# Add 3daigc-api virtual environment to PATH if present
if [[ -d "$PROJECT_ROOT/3daigc-api/bin" ]]; then
    export PATH="$PROJECT_ROOT/3daigc-api/bin:$PATH"
fi

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Print colored output
print_info() { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
print_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# Check for Hugging Face Token in environment
HF_TOKEN="${HUGGINGFACE_TOKEN:-${HF_TOKEN:-}}"
# Strip quotes and whitespace to avoid 401 on empty/quoted tokens
HF_TOKEN="$(echo "$HF_TOKEN" | tr -d '\"'\'' ')"
HF_EXTRA_ARGS=()

if [ -n "$HF_TOKEN" ]; then
    print_info "🔑 Hugging Face token detected in environment. Using authenticated downloads."
    HF_EXTRA_ARGS=(--token "$HF_TOKEN")
    export HF_TOKEN="$HF_TOKEN"
    export HUGGINGFACE_TOKEN="$HF_TOKEN"
else
    unset HF_TOKEN HUGGINGFACE_TOKEN
    print_info "ℹ️ No Hugging Face token found in .env. Proceeding with anonymous/public downloads."
fi

# Helper for running hf download with token if available
hf_download() {
    # Prevent hf-transfer Rust extension segfaults on I/O interruptions
    export HF_HUB_ENABLE_HF_TRANSFER=0

    # 1. Primary: Use modern 'hf' CLI
    if command -v hf >/dev/null 2>&1; then
        if hf download "${HF_EXTRA_ARGS[@]}" "$@"; then
            return 0
        fi
        print_warning "'hf download' encountered an issue, trying fallback..."
    fi

    # 2. Secondary: Fallback to Python module CLI
    local py_bin="${PYTHON_EXEC:-$(command -v python3 || command -v python)}"
    if [ -n "$py_bin" ]; then
        if "$py_bin" -m huggingface_hub.cli.download "${HF_EXTRA_ARGS[@]}" "$@" 2>/dev/null; then
            return 0
        fi
    fi

    # 3. Tertiary: Fallback to legacy huggingface-cli only if hf CLI is absent
    if ! command -v hf >/dev/null 2>&1 && command -v huggingface-cli >/dev/null 2>&1; then
        if huggingface-cli download "${HF_EXTRA_ARGS[@]}" "$@"; then
            return 0
        fi
    fi

    return 1
}

# Default values
MODELS_TO_DOWNLOAD="all"
VERIFY_ONLY=false
FORCE_DOWNLOAD=false

# Available models
AVAILABLE_MODELS=("hunyuan21" "hunyuan2mini" "hunyuan3d_v20_paint" "stable_fast_3d" "trellis" "trellis-text" "trellis2" "skintokens" "unirig" "partuv" "triflow" "partfield" "triposg" "triposr" "ardy" "direct3d_s2" "pixal3d" "taoflowforge" "hi3d" "misc" "all")

show_help() {
    cat << EOF
3DAIGC Model Download Script

Usage: $0 [OPTIONS]

Options:
    -h, --help              Show this help message
    -m, --models MODELS     Comma-separated list of models to download (default: all)
    -v, --verify            Verify existing models without downloading
    -f, --force             Force re-download even if files exist
    --list                  List all available models

Available models:
    hunyuan21          - Hunyuan3D 2.1 Shape + Paint bundle (shared weights, DINOv2, RealESRGAN)
    hunyuan2mini       - Hunyuan3D 2.0 Mini Turbo (0.6B shape model)
    trellis            - TRELLIS image-large model
    trellis-text       - TRELLIS text-xlarge model (optional)
    trellis2           - TRELLIS.2-4B model (image-based only)
    skintokens         - SkinTokens model for unified auto-rigging
    unirig             - UniRig model for skeleton & skinning auto-rigging
    partuv             - PartUV model
    triflow            - TriFlow neural quad-dominant retopology model
    hi3d               - Hi3D v1.0 sparse geometry refinement + DINOv2-Large + CLIP-L/14
    triposg            - TripoSG and RMBG models
    triposr            - TripoSR geometry + optional base-color atlas
    ardy               - ARDY motion generation models
    direct3d_s2        - Direct3D-S2 sparse SDF image-to-3D (NeurIPS 2025, MIT)
    hunyuan3d_v20_paint       - Hunyuan3D-2 (v2.0) Paint model (texture weights only)
    stable_fast_3d            - Stable Fast 3D — single image to textured mesh (~0.5s, ~6GB VRAM, HF-gated weights)
    pixal3d            - Pixal3D pixel-aligned image to 3D generation model
    taoflowforge       - TaoFlowForge progressive native mesh generation model (Alibaba)
    misc               - Miscellaneous utility models (RealESRGAN, DINOv2)
    all                - All core models (excluding optional normal ControlNet)

Examples:
    $0                                    # Download all models
    $0 -m trellis                         # Download only TRELLIS
    $0 -v                                # Verify all existing models
    $0 --list                           # List available models

EOF
}

list_models() {
    echo "Available models:"
    for model in "${AVAILABLE_MODELS[@]}"; do
        if [ "$model" != "all" ]; then
            echo "  - $model"
        fi
    done
}

# Parse command line arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        -h|--help)
            show_help
            exit 0
            ;;
        -m|--models)
            MODELS_TO_DOWNLOAD="$2"
            shift 2
            ;;
        -v|--verify)
            VERIFY_ONLY=true
            shift
            ;;
        -f|--force)
            FORCE_DOWNLOAD=true
            shift
            ;;
        --list)
            list_models
            exit 0
            ;;
        *)
            print_error "Unknown option: $1"
            show_help
            exit 1
            ;;
    esac
done

# Function to check if file exists and get its size
verify_file() {
    local file_path="$1"
    local min_size="${2:-1000}"  # Minimum size in bytes (default 1KB)
    
    if [ -f "$file_path" ]; then
        local file_size=$(stat -c%s "$file_path" 2>/dev/null || stat -f%z "$file_path" 2>/dev/null || echo "0")
        if [ "$file_size" -gt "$min_size" ]; then
            print_success "✓ $file_path ($(numfmt --to=iec-i --suffix=B $file_size))"
            return 0
        else
            print_warning "✗ $file_path exists but is too small ($(numfmt --to=iec-i --suffix=B $file_size))"
            return 1
        fi
    else
        print_warning "✗ $file_path not found"
        return 1
    fi
}

# Function to verify directory exists and has content
verify_directory() {
    local dir_path="$1"
    local min_files="${2:-1}"
    
    if [ -d "$dir_path" ]; then
        local file_count=$(find "$dir_path" -type f | wc -l)
        if [ "$file_count" -ge "$min_files" ]; then
            print_success "✓ $dir_path ($file_count files)"
            return 0
        else
            print_warning "✗ $dir_path exists but has insufficient files ($file_count files, need $min_files)"
            return 1
        fi
    else
        print_warning "✗ $dir_path not found"
        return 1
    fi
}

# Function to ensure a model target directory is writable, converting read-only symlinks if needed
ensure_writable_model_dir() {
    local target_dir="$1"

    # Try chmod first in case it's a simple permission issue
    chmod -R u+w "$target_dir" 2>/dev/null || true

    mkdir -p "$target_dir" 2>/dev/null || true
    local test_file="$target_dir/.writable_test_$$"
    if touch "$test_file" 2>/dev/null; then
        rm -f "$test_file" 2>/dev/null
        return 0
    fi

    print_warning "Directory '$target_dir' is read-only (e.g. Kaggle /kaggle/input or read-only mount)."

    # Case 1: target_dir is a symlink pointing to a read-only directory
    if [ -L "$target_dir" ]; then
        local ro_target
        ro_target="$(readlink -f "$target_dir" 2>/dev/null || echo "")"
        local parent_dir
        parent_dir="$(dirname "$target_dir")"
        if [ -w "$parent_dir" ]; then
            print_info "Replacing read-only symlink with writable local directory: $target_dir"
            rm -f "$target_dir"
            mkdir -p "$target_dir"
            if [ -n "$ro_target" ] && [ -d "$ro_target" ]; then
                print_info "Copying existing files from read-only target into writable directory..."
                cp -rn "$ro_target"/* "$target_dir/" 2>/dev/null || true
            fi
            return 0
        fi
    fi

    # Case 2: Parent directory (e.g. PRETRAINED_DIR) is a symlink to a read-only directory
    local parent_dir
    parent_dir="$(dirname "$target_dir")"
    if [ -L "$parent_dir" ]; then
        local ro_parent
        ro_parent="$(readlink -f "$parent_dir" 2>/dev/null || echo "")"
        local grand_parent
        grand_parent="$(dirname "$parent_dir")"
        if [ -w "$grand_parent" ]; then
            print_info "Parent directory '$parent_dir' is a symlink to read-only '$ro_parent'."
            print_info "Converting parent into a writable directory with per-model symlinks..."
            rm -f "$parent_dir"
            mkdir -p "$parent_dir"
            if [ -n "$ro_parent" ] && [ -d "$ro_parent" ]; then
                for item in "$ro_parent"/*; do
                    [ -e "$item" ] || continue
                    local base
                    base="$(basename "$item")"
                    if [ "$parent_dir/$base" != "$target_dir" ]; then
                        ln -s "$item" "$parent_dir/$base" 2>/dev/null || true
                    fi
                done
            fi
            mkdir -p "$target_dir"
            if [ -d "$ro_parent/$(basename "$target_dir")" ]; then
                print_info "Copying existing files for $(basename "$target_dir") into writable directory..."
                cp -rn "$ro_parent/$(basename "$target_dir")"/* "$target_dir/" 2>/dev/null || true
            fi
            return 0
        fi
    fi

    print_error "Cannot make '$target_dir' writable. Please check filesystem permissions."
    return 1
}

# Function to download with verification
download_with_verify() {
    local url="$1"
    local output_path="$2"
    local description="$3"
    
    print_info "Downloading $description..."
    print_info "URL: $url"
    print_info "Output: $output_path"
    
    # Create directory if it doesn't exist
    mkdir -p "$(dirname "$output_path")"
    
    # Download the file (with HF auth header if token exists and URL is huggingface)
    local wget_args=("-O" "$output_path")
    if [ -n "$HF_TOKEN" ] && [[ "$url" =~ huggingface.co ]]; then
        wget_args+=("--header=Authorization: Bearer $HF_TOKEN")
    fi

    if wget "${wget_args[@]}" "$url"; then
        # Verify the download
        if verify_file "$output_path"; then
            print_success "Successfully downloaded $description"
        else
            print_error "Downloaded file verification failed for $description"
            return 1
        fi
    else
        print_error "Failed to download $description"
        return 1
    fi
}

# Verify the exact Turbo Mini checkpoint files (not Standard/Fast).
verify_hunyuan2mini_checkpoint() {
    local model_dir="$PRETRAINED_DIR/tencent/Hunyuan3D-2mini/hunyuan3d-dit-v2-mini-turbo"
    verify_file "$model_dir/config.yaml" 500 || return 1
    verify_any_weight_file 1000000000 \
        "$model_dir/model.fp16.safetensors" \
        "$model_dir/model.fp16.ckpt"
}

# Function to download Hunyuan3D 2.0 Mini Turbo
download_hunyuan2mini() {
    print_info "========================================"
    print_info "Downloading Hunyuan3D 2.0 Mini Turbo"
    print_info "========================================"

    local model_dir="$PRETRAINED_DIR/tencent/Hunyuan3D-2mini"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_hunyuan2mini_checkpoint; then
        print_info "Hunyuan3D 2.0 Mini Turbo checkpoint is complete"
        return 0
    fi

    mkdir -p "$model_dir"
    ensure_writable_model_dir "$model_dir" || return 1
    print_info "Downloading Turbo Mini checkpoint (hunyuan3d-dit-v2-mini-turbo)..."
    if ! hf_download tencent/Hunyuan3D-2mini \
        --include "hunyuan3d-dit-v2-mini-turbo/*" \
        --local-dir "$model_dir"; then
        print_error "Failed to download Hunyuan3D 2.0 Mini Turbo"
        return 1
    fi

    if ! verify_hunyuan2mini_checkpoint; then
        print_error "Mini Turbo download is incomplete: config.yaml and model.fp16.safetensors/model.fp16.ckpt are required"
        return 1
    fi
    print_success "Hunyuan3D 2.0 Mini Turbo is ready"
}

# Verify concrete checkpoint/config files instead of relying on directory file counts.
verify_any_weight_file() {
    local min_size="$1"
    shift
    local candidate
    for candidate in "$@"; do
        if [ -s "$candidate" ] && verify_file "$candidate" "$min_size"; then
            return 0
        fi
    done
    print_warning "No valid model weight found in: $*"
    return 1
}

verify_hunyuan21_checkpoint() {
    local model_dir="$PRETRAINED_DIR/tencent/Hunyuan3D-2.1"
    local shape_dir="$model_dir/hunyuan3d-dit-v2-1"
    local vae_dir="$model_dir/hunyuan3d-vae-v2-1"
    local paint_dir="$model_dir/hunyuan3d-paintpbr-v2-1"

    print_info "Verifying Hunyuan3D-2.1 Shape checkpoint..."
    verify_file "$shape_dir/config.yaml" 1000 || return 1
    verify_file "$shape_dir/model.fp16.ckpt" 1000000000 || return 1

    print_info "Verifying Hunyuan3D-2.1 Shape VAE checkpoint..."
    verify_file "$vae_dir/config.yaml" 200 || return 1
    verify_file "$vae_dir/model.fp16.ckpt" 100000000 || return 1

    print_info "Verifying Hunyuan3D-2.1 Paint checkpoint..."
    verify_file "$paint_dir/model_index.json" 200 || return 1
    verify_file "$paint_dir/unet/config.json" 200 || return 1
    verify_any_weight_file 50000000 \
        "$paint_dir/unet/diffusion_pytorch_model.safetensors" \
        "$paint_dir/unet/diffusion_pytorch_model.bin" || return 1
    verify_file "$paint_dir/vae/config.json" 200 || return 1
    verify_any_weight_file 100000000 \
        "$paint_dir/vae/diffusion_pytorch_model.safetensors" \
        "$paint_dir/vae/diffusion_pytorch_model.bin" || return 1
}

download_realesrgan_dependency() {
    local realesrgan_path="$PRETRAINED_DIR/misc/RealESRGAN_x4plus.pth"
    local thirdparty_paint_dir="$THIRDPARTY_DIR/Hunyuan3D-2.1/hy3dpaint"
    local thirdparty_realesrgan_path="$thirdparty_paint_dir/ckpt/RealESRGAN_x4plus.pth"

    if [ "$FORCE_DOWNLOAD" = false ] && verify_file "$realesrgan_path" 50000000; then
        print_info "RealESRGAN_x4plus is already downloaded"
    else
        mkdir -p "$PRETRAINED_DIR/misc"
        download_with_verify \
            "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth" \
            "$realesrgan_path" \
            "RealESRGAN_x4plus model" || return 1
    fi

    if [ ! -d "$thirdparty_paint_dir" ]; then
        print_error "Hunyuan3D-2.1 third-party source is missing: $thirdparty_paint_dir"
        print_error "Initialize backend/thirdparty before downloading Paint dependencies."
        return 1
    fi
    mkdir -p "$(dirname "$thirdparty_realesrgan_path")"
    if [ ! -s "$thirdparty_realesrgan_path" ] || [ "$FORCE_DOWNLOAD" = true ]; then
        cp "$realesrgan_path" "$thirdparty_realesrgan_path"
    fi
    verify_file "$thirdparty_realesrgan_path" 50000000
}

download_dinov2_dependency() {
    local dinov2_dir="$PRETRAINED_DIR/dinov2-giant"
    if [ "$FORCE_DOWNLOAD" = false ] && \
       verify_file "$dinov2_dir/config.json" 500 && \
       verify_file "$dinov2_dir/preprocessor_config.json" 300 && \
       verify_file "$dinov2_dir/model.safetensors" 1000000000; then
        print_info "DINOv2-Giant checkpoint is already downloaded"
        return 0
    fi

    mkdir -p "$dinov2_dir"
    ensure_writable_model_dir "$dinov2_dir" || return 1
    print_info "Downloading DINOv2-Giant runtime dependency..."
    if ! hf_download facebook/dinov2-giant --local-dir "$dinov2_dir" --exclude "*.bin"; then
        print_error "Failed to download DINOv2-Giant"
        return 1
    fi

    verify_file "$dinov2_dir/config.json" 500 &&
    verify_file "$dinov2_dir/preprocessor_config.json" 300 &&
    verify_file "$dinov2_dir/model.safetensors" 1000000000
}

download_hunyuan21_dependencies() {
    print_info "Preparing Hunyuan3D-2.1 Paint runtime dependencies..."
    download_dinov2_dependency || return 1
    download_realesrgan_dependency || return 1
}

# One shared Hugging Face snapshot contains Shape, Shape VAE and Paint.
download_hunyuan21() {
    print_info "========================================"
    print_info "Downloading Hunyuan3D 2.1 Shape + Paint"
    print_info "========================================"

    local model_dir="$PRETRAINED_DIR/tencent/Hunyuan3D-2.1"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_hunyuan21_checkpoint; then
        print_info "Shared Hunyuan3D-2.1 Shape + Paint checkpoint is complete"
    else
        mkdir -p "$model_dir"
        ensure_writable_model_dir "$model_dir" || return 1
        print_info "Downloading the shared tencent/Hunyuan3D-2.1 repository once..."
        if ! hf_download tencent/Hunyuan3D-2.1 --local-dir "$model_dir"; then
            print_error "Failed to download Hunyuan3D-2.1 shared checkpoint"
            return 1
        fi
        if ! verify_hunyuan21_checkpoint; then
            print_error "Hunyuan3D-2.1 download is incomplete; required Shape, VAE and Paint files are missing"
            return 1
        fi
    fi

    download_hunyuan21_dependencies || return 1

    # Also download Hunyuan3D-2 (v2.0) Paint as fallback. When bpy/embree is
    # broken on the host, the HY 2.1 native paint pipeline cannot load and the
    # adapter falls back to HY 2.0 paint — which needs its own weights under
    # backend/pretrained/tencent/Hunyuan3D-2. Without them, texture generation
    # silently produces raw mesh only.
    print_info "Downloading Hunyuan3D-2 (v2.0) Paint fallback weights..."
    download_hunyuan3d_v20_paint || return 1

    print_success "Hunyuan3D-2.1 Shape + Paint and runtime dependencies are ready"
}

# Backward-compatible CLI aliases; both now resolve to the same combined bundle.
download_hunyuan3d_shape_v21() { download_hunyuan21; }
download_hunyuan3d_paint_v21() { download_hunyuan21; }

# Function to download Hunyuan3D 2.0 Paint models (texture-only, no mesh weights)
download_hunyuan3d_v20_paint() {
    print_info "=========================================="
    print_info "Downloading Hunyuan3D-2 (v2.0) Paint Models"
    print_info "=========================================="

    # Paint uses the same Hunyuan3D-2 root checkpoint as shape.
    local model_dir="$PRETRAINED_DIR/tencent/Hunyuan3D-2"

    if [ "$FORCE_DOWNLOAD" = false ] && \
       verify_directory "$model_dir/hunyuan3d-paint-v2-0" 3 && \
       verify_directory "$model_dir/hunyuan3d-delight-v2-0" 3; then
        print_info "Hunyuan3D-2 (v2.0) Paint models already exist and verified"
    else
        mkdir -p "$model_dir" 2>/dev/null || true
        ensure_writable_model_dir "$model_dir" || return 1
        print_info "Downloading Hunyuan3D-2 (v2.0) paint models (texture + delight weights)..."
        if hf_download tencent/Hunyuan3D-2 \
            --include "hunyuan3d-paint-v2-0/*" \
            --include "hunyuan3d-delight-v2-0/*" \
            --local-dir "$model_dir"; then
            print_success "Hunyuan3D-2 (v2.0) Paint models downloaded successfully"
        else
            print_error "Failed to download Hunyuan3D-2 (v2.0) Paint models"
            return 1
        fi
    fi

    # Verify the paint texture and delight files actually landed.
    if ! verify_directory "$model_dir/hunyuan3d-paint-v2-0" 3 || ! verify_directory "$model_dir/hunyuan3d-delight-v2-0" 3; then
        print_error "Hunyuan3D-2 (v2.0) Paint download did not produce expected texture/delight files"
        return 1
    fi

    # RealESRGAN dependency for paint pipeline
    local realesrgan_path="$PRETRAINED_DIR/misc/RealESRGAN_x4plus.pth"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_file "$realesrgan_path" 50000000; then
        print_info "RealESRGAN_x4plus already exists and verified"
    else
        print_info "Downloading RealESRGAN_x4plus.pth..."
        mkdir -p "$PRETRAINED_DIR/misc"
        download_with_verify \
            "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth" \
            "$realesrgan_path" \
            "RealESRGAN_x4plus model"
    fi

    print_success "Hunyuan3D-2 (v2.0) Paint models and RealESRGAN dependency are ready"
}

# Function to download Stable Fast 3D (single image → textured mesh, HF-gated)
download_stable_fast_3d() {
    print_info "=========================================="
    print_info "Downloading Stable Fast 3D (SF3D)"
    print_info "=========================================="

    local model_dir="$PRETRAINED_DIR/stable-fast-3d"

    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$model_dir" 2; then
        print_info "Stable Fast 3D already exists and verified"
        return 0
    fi

    mkdir -p "$model_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1

    print_info "Downloading Stable Fast 3D weights from stabilityai/stable-fast-3d (HF)..."
    if hf_download stabilityai/stable-fast-3d --local-dir "$model_dir"; then
        print_success "Stable Fast 3D downloaded successfully"
    else
        print_error "Failed to download Stable Fast 3D"
        print_warning "stabilityai/stable-fast-3d is gated on Hugging Face — run 'hf auth login' with an accepted license first."
        return 1
    fi

    print_success "Stable Fast 3D is ready"
}

# Function to download TRELLIS models
download_trellis() {
    print_info "========================================"
    print_info "Downloading TRELLIS Image-Large Model"
    print_info "========================================"
    
    local model_dir="$PRETRAINED_DIR/TRELLIS/TRELLIS-image-large"
    
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$model_dir" 5; then
        print_info "TRELLIS image-large model already exists and verified"
        return 0
    fi
    
    mkdir -p "$model_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1
    print_info "Downloading TRELLIS image-large model..."
    if hf_download  microsoft/TRELLIS-image-large --local-dir "$model_dir"; then
        print_success "TRELLIS image-large model downloaded successfully"
    else
        print_error "Failed to download TRELLIS image-large model"
        return 1
    fi
}

# Function to download TRELLIS text model (optional)
download_trellis_text() {
    print_info "========================================"
    print_info "Downloading TRELLIS Text-XLarge Model"
    print_info "========================================"
    
    local model_dir="$PRETRAINED_DIR/TRELLIS/TRELLIS-text-xlarge"
    
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$model_dir" 5; then
        print_info "TRELLIS text-xlarge model already exists and verified"
        return 0
    fi
    
    mkdir -p "$model_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1
    print_info "Downloading TRELLIS text-xlarge model (optional, for text-conditioned part re-texturing)..."
    if hf_download  microsoft/TRELLIS-text-xlarge --local-dir "$model_dir"; then
        print_success "TRELLIS text-xlarge model downloaded successfully"
    else
        print_error "Failed to download TRELLIS text-xlarge model"
        return 1
    fi
}

# Function to download TRELLIS.2 model
download_trellis2() {
    print_info "========================================"
    print_info "Downloading TRELLIS.2-4B Model"
    print_info "========================================"
    
    local model_dir="$PRETRAINED_DIR/TRELLIS.2/TRELLIS.2-4B"
    
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$model_dir" 5; then
        print_info "TRELLIS.2-4B model already exists and verified"
        return 0
    fi
    
    mkdir -p "$model_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1
    print_info "Downloading TRELLIS.2-4B model (image-based generation only)..."
    if hf_download  microsoft/TRELLIS.2-4B --local-dir "$model_dir"; then
        print_success "TRELLIS.2-4B model downloaded successfully"
        print_info "Ensuring TRELLIS.2 image conditioning (DinoV3) model is cached..."
        hf_download camenduru/dinov3-vitl16-pretrain-lvd1689m || true
        print_info "Ensuring TRELLIS.2 background removal (BiRefNet) model is cached..."
        hf_download ZhengPeng7/BiRefNet || true
    else
        print_error "Failed to download TRELLIS.2-4B model"
        return 1
    fi
}

# Function to download SkinTokens model
download_skintokens() {
    print_info "========================================"
    print_info "Downloading SkinTokens Model"
    print_info "========================================"
    
    local model_dir="$PRETRAINED_DIR/SkinTokens"
    
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$model_dir" 2; then
        print_info "SkinTokens model already exists and verified"
        return 0
    fi
    
    mkdir -p "$model_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1
    print_info "Downloading SkinTokens checkpoints from VAST-AI/SkinTokens..."
    if hf_download VAST-AI/SkinTokens --local-dir "$model_dir"; then
        print_info "Downloading Qwen3-0.6B LLM weights for TokenRig..."
        local qwen_dir="$model_dir/models/Qwen3-0.6B"
        mkdir -p "$qwen_dir" 2>/dev/null || true
        hf_download Qwen/Qwen3-0.6B --local-dir "$qwen_dir"
        if [ -d "$THIRDPARTY_DIR/SkinTokens" ]; then
            mkdir -p "$THIRDPARTY_DIR/SkinTokens/models" 2>/dev/null || true
            if [ ! -e "$THIRDPARTY_DIR/SkinTokens/models/Qwen3-0.6B" ]; then
                ln -sf "$qwen_dir" "$THIRDPARTY_DIR/SkinTokens/models/Qwen3-0.6B" 2>/dev/null || true
            fi
        fi
        print_success "SkinTokens model downloaded successfully"
    else
        print_error "Failed to download SkinTokens model"
        return 1
    fi
}

# Function to download UniRig model checkpoints
download_unirig() {
    print_info "========================================"
    print_info "Downloading UniRig Model"
    print_info "========================================"

    local model_dir="$PRETRAINED_DIR/UniRig"
    local exp_dir="$model_dir/experiments"

    if [ "$FORCE_DOWNLOAD" = false ] && [ -s "$exp_dir/skeleton/articulation-xl_quantization_256/model.ckpt" ] && [ -s "$exp_dir/skin/articulation-xl/model.ckpt" ]; then
        print_info "UniRig model already exists and verified"
        return 0
    fi

    mkdir -p "$exp_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1
    print_info "Downloading UniRig checkpoints from VAST-AI/UniRig..."
    if hf_download VAST-AI/UniRig --local-dir "$exp_dir" --include "skeleton/articulation-xl_quantization_256/model.ckpt" "skin/articulation-xl/model.ckpt" "skin/skeleton/model.ckpt"; then
        if [ -d "$THIRDPARTY_DIR/UniRig" ] && [ ! -e "$THIRDPARTY_DIR/UniRig/experiments" ]; then
            ln -sf "$exp_dir" "$THIRDPARTY_DIR/UniRig/experiments" 2>/dev/null || true
        fi
        print_success "UniRig model downloaded successfully"
    else
        print_error "Failed to download UniRig model"
        return 1
    fi
}

# Function to download PartUV models 
download_partuv() {
    print_info "========================================"
    print_info "Downloading PartUV Model"
    print_info "========================================"

    local partuv_checkpoint_path="$PRETRAINED_DIR/PartUV/model_objaverse.ckpt"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_file "$partuv_checkpoint_path" 50000000; then
        print_info "PartUV checkpoint already exists and verified"
        return 0
    else
        mkdir -p $PRETRAINED_DIR/PartUV
        download_with_verify \
            "https://huggingface.co/mikaelaangel/partfield-ckpt/resolve/main/model_objaverse.ckpt" \
            "$partuv_checkpoint_path" \
            "PartUV checkpoint"
        print_success "PartUV checkpoint downloaded successfully"
    fi
}

# Function to download TriFlow models
download_triflow() {
    print_info "========================================"
    print_info "Downloading TriFlow Model (Neural Retopology)"
    print_info "========================================"

    local triflow_dir="$PRETRAINED_DIR/TriFlow"
    mkdir -p "$triflow_dir"

    local f1="$triflow_dir/flow_model.safetensors"
    local f2="$triflow_dir/sdf_vae.safetensors"
    local f3="$triflow_dir/nvv_vae.safetensors"

    if [ "$FORCE_DOWNLOAD" = false ] && verify_file "$f1" 500000000 && verify_file "$f2" 50000000 && verify_file "$f3" 50000000; then
        print_info "TriFlow checkpoints already exist and verified"
        return 0
    else
        print_info "Downloading TriFlow checkpoints from HuggingFace (lihcxr/TriFlow)..."
        if ! hf_download lihcxr/TriFlow flow_model.safetensors sdf_vae.safetensors nvv_vae.safetensors --local-dir "$triflow_dir" || ! verify_file "$f1" 500000000; then
            print_error "Failed to download TriFlow checkpoints"
            return 1
        fi
        print_success "TriFlow checkpoints downloaded successfully"
    fi
}

# Function to download Hi3D v1.0 (Sparc3D) refinement bundle + local conditioners
download_hi3d() {
    print_info "========================================"
    print_info "Downloading Hi3D v1.0 (Geometry Refinement + DINOv2 + CLIP)"
    print_info "========================================"

    local hi3d_dir="$PRETRAINED_DIR/Hi3D"
    local dino_dir="$PRETRAINED_DIR/dinov2-large"
    local clip_dir="$PRETRAINED_DIR/clip-vit-large-patch14"
    mkdir -p "$hi3d_dir" "$dino_dir" "$clip_dir"

    if [ "$FORCE_DOWNLOAD" = false ] && \
       [ -s "$hi3d_dir/model_index.json" ] && \
       [ -s "$hi3d_dir/scheduler/scheduler_config.json" ] && \
       [ -s "$hi3d_dir/vae/config.json" ] && [ -s "$hi3d_dir/vae/model.safetensors" ] && \
       [ -s "$hi3d_dir/transformer_512/config.json" ] && [ -s "$hi3d_dir/transformer_512/model.safetensors" ] && \
       [ -s "$hi3d_dir/transformer_1024/config.json" ] && [ -s "$hi3d_dir/transformer_1024/model.safetensors" ] && \
       [ -s "$dino_dir/config.json" ] && ([ -s "$dino_dir/model.safetensors" ] || [ -s "$dino_dir/pytorch_model.bin" ]) && \
       [ -s "$clip_dir/config.json" ] && ([ -s "$clip_dir/model.safetensors" ] || [ -s "$clip_dir/pytorch_model.bin" ]); then
        print_info "Hi3D v1.0 bundle already exists and verified"
        return 0
    fi

    print_info "Downloading hi3d-official/Hi3Dv1.0 to $hi3d_dir..."
    if ! hf_download hi3d-official/Hi3Dv1.0 \
        model_index.json \
        scheduler/scheduler_config.json \
        vae/config.json vae/model.safetensors \
        transformer_512/config.json transformer_512/model.safetensors \
        transformer_1024/config.json transformer_1024/model.safetensors \
        --local-dir "$hi3d_dir"; then
        print_error "Failed to download Hi3D v1.0 checkpoints"
        return 1
    fi

    print_info "Downloading facebook/dinov2-large to $dino_dir..."
    if ! hf_download facebook/dinov2-large --local-dir "$dino_dir" --exclude "*.h5" --exclude "*.msgpack"; then
        print_error "Failed to download facebook/dinov2-large"
        return 1
    fi

    print_info "Downloading openai/clip-vit-large-patch14 to $clip_dir..."
    if ! hf_download openai/clip-vit-large-patch14 --local-dir "$clip_dir" --exclude "*.h5" --exclude "*.msgpack"; then
        print_error "Failed to download openai/clip-vit-large-patch14"
        return 1
    fi

    print_success "Hi3D v1.0 bundle downloaded successfully"
}

# Function to download PartField models (NVIDIA 3D Part Segmentation)
download_partfield() {
    print_info "========================================"
    print_info "Downloading PartField Model (NVIDIA Mesh Part Segmentation)"
    print_info "========================================"

    local partfield_checkpoint_path="$PRETRAINED_DIR/PartField/model_objaverse.ckpt"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_file "$partfield_checkpoint_path" 50000000; then
        print_info "PartField checkpoint already exists and verified"
        return 0
    else
        mkdir -p "$PRETRAINED_DIR/PartField"
        download_with_verify \
            "https://huggingface.co/mikaelaangel/partfield-ckpt/resolve/main/model_objaverse.ckpt" \
            "$partfield_checkpoint_path" \
            "PartField checkpoint"
        print_success "PartField checkpoint downloaded successfully"
    fi
}

# Function to download TripoSG and RMBG models
download_triposg() {
    print_info "========================================"
    print_info "Downloading TripoSG and RMBG Models"
    print_info "========================================"

    local triposg_dir="$PRETRAINED_DIR/TripoSG"
    local rmbg_dir="$PRETRAINED_DIR/RMBG-1.4"
    local scribble_dir="$PRETRAINED_DIR/TripoSG-scribble"

    mkdir -p "$rmbg_dir"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$rmbg_dir" 2; then
        print_info "RMBG-1.4 already exists and verified"
    else
        print_info "Downloading RMBG-1.4..."
        if ! hf_download briaai/RMBG-1.4 --local-dir "$rmbg_dir" || ! verify_directory "$rmbg_dir" 2; then
            print_error "Failed to download RMBG-1.4"
            return 1
        fi
    fi

    mkdir -p "$triposg_dir"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$triposg_dir" 3; then
        print_info "TripoSG already exists and verified"
    else
        print_info "Downloading TripoSG..."
        if ! hf_download VAST-AI/TripoSG --local-dir "$triposg_dir" || ! verify_directory "$triposg_dir" 3; then
            print_error "Failed to download TripoSG"
            return 1
        fi
    fi

    mkdir -p "$scribble_dir"
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$scribble_dir" 3; then
        print_info "TripoSG-scribble already exists and verified"
    else
        print_info "Downloading TripoSG-scribble..."
        hf_download VAST-AI/TripoSG-scribble --local-dir "$scribble_dir" 2>/dev/null || true
    fi

    print_success "TripoSG models ready"
}

# Function to download TripoSR weights (source code is vendored separately).
download_triposr() {
    print_info "========================================"
    print_info "Downloading TripoSR Checkpoint"
    print_info "========================================"

    local model_dir="$PRETRAINED_DIR/TripoSR"
    mkdir -p "$model_dir"
    ensure_writable_model_dir "$model_dir" || return 1

    if [ "$FORCE_DOWNLOAD" = false ] && \
       [ -s "$model_dir/config.yaml" ] && [ -s "$model_dir/model.ckpt" ]; then
        print_info "TripoSR checkpoint already exists and verified"
        return 0
    fi

    print_info "Downloading stabilityai/TripoSR config.yaml and model.ckpt..."
    if ! hf_download stabilityai/TripoSR \
        config.yaml model.ckpt \
        --local-dir "$model_dir"; then
        print_error "Failed to download TripoSR checkpoint"
        return 1
    fi

    if [ ! -s "$model_dir/config.yaml" ] || [ ! -s "$model_dir/model.ckpt" ]; then
        print_error "TripoSR download is incomplete; expected config.yaml and model.ckpt"
        return 1
    fi

    print_success "TripoSR checkpoint is ready"
}

# Function to download Direct3D-S2 checkpoints (sparse SDF, NeurIPS 2025)
download_direct3d_s2() {
    print_info "========================================"
    print_info "Downloading Direct3D-S2 Checkpoints"
    print_info "========================================"

    local model_dir="$PRETRAINED_DIR/Direct3D-S2"
    local sub_dir="$model_dir/direct3d-s2-v-1-1"
    local required="config.yaml model_dense.ckpt model_sparse_512.ckpt model_sparse_1024.ckpt model_refiner.ckpt model_refiner_1024.ckpt"
    local ok=true
    for f in $required; do
        if [ "$FORCE_DOWNLOAD" = false ] && [ -s "$sub_dir/$f" ]; then
            continue
        elif [ "$FORCE_DOWNLOAD" = false ] && [ -s "$model_dir/$f" ]; then
            continue
        fi
        ok=false
        break
    done

    if [ "$ok" = true ]; then
        print_info "Direct3D-S2 checkpoints already exist and verified"
        return 0
    fi

    mkdir -p "$model_dir"
    ensure_writable_model_dir "$model_dir" || return 1
    print_info "Downloading Direct3D-S2 (wushuang98/Direct3D-S2, subfolder direct3d-s2-v-1-1)..."
    if ! hf_download wushuang98/Direct3D-S2 --local-dir "$model_dir"; then
        print_error "Failed to download Direct3D-S2 checkpoints"
        return 1
    fi

    # Verify in either flat or subfolder layout (adapter handles both)
    for f in $required; do
        if [ ! -s "$sub_dir/$f" ] && [ ! -s "$model_dir/$f" ]; then
            print_error "Direct3D-S2 download incomplete: missing $f"
            return 1
        fi
    done
    print_success "Direct3D-S2 checkpoints downloaded and verified"
}

# Function to download ARDY checkpoints
download_ardy() {
    print_info "========================================"
    print_info "Downloading ARDY Motion Checkpoints"
    print_info "========================================"

    local ardy_dir="$PRETRAINED_DIR/ardy"
    local kimodo_dir="$ardy_dir/ARDY-SOMA-RP-30FPS-KimodoRep-Horizon60"
    mkdir -p "$ardy_dir" "$kimodo_dir"

    local core_ok=false
    local kimodo_ok=false
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$ardy_dir" 1; then
        core_ok=true
    fi
    if [ "$FORCE_DOWNLOAD" = false ] && verify_directory "$kimodo_dir" 1; then
        kimodo_ok=true
    fi
    if [ "$core_ok" = true ] && [ "$kimodo_ok" = true ]; then
        print_info "ARDY models (Core40 + KimodoRep 30FPS) already exist and verified"
        return 0
    fi

    if [ "$core_ok" = false ]; then
        print_info "Downloading ARDY Core checkpoints from nvidia/ARDY-Core-RP-20FPS-Horizon40..."
        if ! (hf_download nvidia/ARDY-Core-RP-20FPS-Horizon40 --local-dir "$ardy_dir" && verify_directory "$ardy_dir" 1); then
            print_error "Failed to download ARDY Core checkpoints"
            print_warning "The nvidia/ARDY-* repositories may require acceptance of the NVIDIA Open Model Agreement."
            print_warning "Visit https://huggingface.co/collections/nvidia/ardy and agree to the terms, then run: export HF_TOKEN=<token> and re-run this script."
            return 1
        fi
    fi

    if [ "$kimodo_ok" = false ]; then
        print_info "Downloading ARDY KimodoRep 30FPS checkpoints from nvidia/ARDY-SOMA-RP-30FPS-KimodoRep-Horizon60..."
        if ! (hf_download nvidia/ARDY-SOMA-RP-30FPS-KimodoRep-Horizon60 --local-dir "$kimodo_dir" && verify_directory "$kimodo_dir" 1); then
            print_error "Failed to download ARDY KimodoRep checkpoints"
            print_warning "Visit https://huggingface.co/collections/nvidia/ardy and agree to the terms, then run: export HF_TOKEN=<token> and re-run this script."
            return 1
        fi
    fi

    # Optional: LLM2Vec Llama-3-8B text encoder for prompt-conditioned motion (requires HF Llama-3 access)
    local te_base="$ardy_dir/text_encoders/McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp"
    local te_sup="$ardy_dir/text_encoders/McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp-supervised"
    if [ "$FORCE_DOWNLOAD" = true ] || [ ! -d "$te_base" ] || [ -z "$(ls -A "$te_base" 2>/dev/null)" ]; then
        print_info "Downloading ARDY LLM2Vec text encoder (McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp)..."
        mkdir -p "$te_base" "$te_sup"
        hf_download McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp --local-dir "$te_base" || \
            print_warning "LLM2Vec base download skipped (requires HF_TOKEN + meta-llama/Meta-Llama-3-8B-Instruct access)"
        hf_download McGill-NLP/LLM2Vec-Meta-Llama-3-8B-Instruct-mntp-supervised --local-dir "$te_sup" || \
            print_warning "LLM2Vec supervised adapter download skipped"
    fi

    print_success "ARDY checkpoints (Core40 + KimodoRep 30FPS) downloaded successfully"
}

# Function to download Pixal3D models
pixal3d_checkpoint_complete() {
    local model_dir="$1"
    python3 - "$model_dir" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
required = (
    "sparse_structure_flow_model",
    "sparse_structure_decoder",
    "shape_slat_flow_model_512",
    "shape_slat_flow_model_1024",
    "shape_slat_decoder",
    "tex_slat_flow_model_1024",
    "tex_slat_decoder",
)
try:
    config = json.loads((root / "pipeline.json").read_text(encoding="utf-8"))
    models = config["args"]["models"]
    if not isinstance(models, dict):
        raise ValueError("pipeline args.models is not an object")
    for name in required:
        relative_prefix = models.get(name)
        if not isinstance(relative_prefix, str) or not relative_prefix:
            raise ValueError(f"pipeline.json is missing model {name}")
        prefix = Path(relative_prefix)
        if not prefix.is_absolute():
            prefix = root / prefix
        config_path = Path(str(prefix) + ".json")
        weights_path = Path(str(prefix) + ".safetensors")
        if not config_path.is_file() or config_path.stat().st_size < 100:
            raise ValueError(f"missing or truncated config for {name}: {config_path}")
        if not weights_path.is_file() or weights_path.stat().st_size < 1000000:
            raise ValueError(f"missing or truncated weights for {name}: {weights_path}")
except Exception as exc:
    print(f"Pixal3D checkpoint incomplete: {exc}", file=sys.stderr)
    sys.exit(1)
sys.exit(0)
PY
}

hf_encoder_weights_present() {
    local model_dir="$1"
    [ -f "$model_dir/config.json" ] || return 1
    find "$model_dir" -maxdepth 1 -type f \
        \( -name "*.safetensors" -o -name "pytorch_model*.bin" \) \
        -size +1000000c -print -quit 2>/dev/null | grep -q .
}

download_pixal3d() {
    print_info "========================================"
    print_info "Downloading Pixal3D Model"
    print_info "========================================"

    # Pixal3D model weights live in the TencentARC/Pixal3D HF repo.
    # The pipeline uses from_pretrained() which expects {path}.json and {path}.safetensors.
    local model_dir="$PRETRAINED_DIR/Pixal3D"

    if [ "$FORCE_DOWNLOAD" = false ] && \
       verify_directory "$model_dir" 1 && \
       verify_file "$model_dir/pipeline.json" 1000 && \
       pixal3d_checkpoint_complete "$model_dir"; then
        print_info "Pixal3D model already exists and all seven pipeline checkpoints are verified"
        return 0
    fi

    mkdir -p "$model_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1

    # Download the full Pixal3D model repo (pipeline.json plus every model config and weight).
    print_info "Downloading Pixal3D model from Hugging Face (TencentARC/Pixal3D)..."
    if ! hf_download TencentARC/Pixal3D --local-dir "$model_dir"; then
        print_error "Failed to download Pixal3D model"
        print_warning "The model requires ~18GB of weights. Check your disk space and network connection."
        return 1
    fi

    print_info "Ensuring Pixal3D image conditioning (DinoV3) model is cached..."
    hf_download camenduru/dinov3-vitl16-pretrain-lvd1689m || true

    if ! pixal3d_checkpoint_complete "$model_dir"; then
        print_error "Pixal3D download did not produce all required pipeline checkpoints"
        return 1
    fi

    print_success "Pixal3D model downloaded and verified successfully"
}

# Function to download Pixal3D models
download_taoflowforge() {
    print_info "========================================"
    print_info "Downloading TaoFlowForge Models"
    print_info "========================================"

    local model_dir="$PRETRAINED_DIR/Taobao3D/TaoFlowForge"

    if [ "$FORCE_DOWNLOAD" = false ] && \
       [ -d "$model_dir" ] && \
       verify_directory "$model_dir" 3 && \
       verify_file "$model_dir/stage0.pt" 1000000000 && \
       verify_file "$model_dir/stage1.pt" 1000000000 && \
       verify_file "$model_dir/stage2.pt" 1000000000; then
        print_info "TaoFlowForge models already exist and verified"
        return 0
    fi

    mkdir -p "$model_dir" 2>/dev/null || true
    ensure_writable_model_dir "$model_dir" || return 1

    print_info "Downloading TaoFlowForge checkpoints from ModelScope (Taobao3D/TaoFlowForge)..."
    local download_success=false
    local base_url="https://modelscope.cn/models/Taobao3D/TaoFlowForge/resolve/master"
    local files=("stage0.pt" "stage1.pt" "stage2.pt")
    # 1. Primary: Accelerated multi-threaded download via aria2c (16 connections per file)
    local aria_cmd=""
    if command -v aria2c >/dev/null 2>&1; then
        aria_cmd="aria2c"
    else
        print_info "aria2c not found; attempting to install for multi-threaded download acceleration..."
        if command -v sudo >/dev/null 2>&1; then
            sudo apt-get update -qq && sudo apt-get install -y -qq aria2 2>/dev/null || true
        elif command -v apt-get >/dev/null 2>&1; then
            apt-get update -qq && apt-get install -y -qq aria2 2>/dev/null || true
        fi
        if command -v aria2c >/dev/null 2>&1; then
            aria_cmd="aria2c"
            print_success "aria2c installed successfully for accelerated downloads"
        else
            print_warning "Could not install aria2c; will use standard download fallback"
        fi
    fi

    if [ -n "$aria_cmd" ]; then
        print_info "Using accelerated multi-threaded download via aria2c (16 parallel connections)..."
        local aria_failed=false

        for file in "${files[@]}"; do
            local file_path="$model_dir/$file"
            if [ -f "$file_path" ] && [ "$FORCE_DOWNLOAD" = false ]; then
                print_info "$file already exists, skipping."
                continue
            fi
            print_info "Downloading $file via aria2c (16 threads)..."
            if ! "$aria_cmd" -c -x 16 -s 16 -k 1M --file-allocation=none -d "$model_dir" -o "$file" "$base_url/$file"; then
                aria_failed=true
                print_warning "aria2c download failed for $file; falling back to standard download methods..."
                break
            fi
        done

        if [ "$aria_failed" = false ] && [ -f "$model_dir/stage0.pt" ] && [ -f "$model_dir/stage1.pt" ] && [ -f "$model_dir/stage2.pt" ]; then
            download_success=true
        fi
    fi

    # 2. Secondary: ModelScope CLI if available (fallback)
    if [ "$download_success" = false ] && command -v modelscope >/dev/null 2>&1; then
        print_info "Using modelscope CLI fallback..."
        if modelscope download --model Taobao3D/TaoFlowForge --local_dir "$model_dir"; then
            download_success=true
        fi
    fi

    # 3. Tertiary: Python snapshot_download from modelscope (fallback)
    if [ "$download_success" = false ]; then
        local py_bin="${PYTHON_EXEC:-$(command -v python3 || command -v python)}"
        if [ -n "$py_bin" ]; then
            print_info "Attempting download via python modelscope snapshot_download..."
            if "$py_bin" -c "from modelscope import snapshot_download; snapshot_download('Taobao3D/TaoFlowForge', local_dir='$model_dir')" 2>/dev/null || \
               "$py_bin" -c "from modelscope import snapshot_download; snapshot_download('Taobao3D/TaoFlowForge', cache_dir='$model_dir')" 2>/dev/null; then
                download_success=true
            fi
        fi
    fi

    # 4. Quaternary: Direct download via wget/curl from ModelScope resolve URLs (fallback)
    if [ "$download_success" = false ]; then
        print_info "Attempting direct download of stage checkpoints via wget/curl..."
        local direct_failed=false

        for file in "${files[@]}"; do
            local file_path="$model_dir/$file"
            if [ -f "$file_path" ] && [ "$FORCE_DOWNLOAD" = false ]; then
                print_info "$file already exists, skipping."
                continue
            fi
            print_info "Downloading $file from ModelScope..."
            if command -v wget >/dev/null 2>&1; then
                if ! wget -c --show-progress -O "$file_path" "$base_url/$file"; then
                    direct_failed=true
                    break
                fi
            elif command -v curl >/dev/null 2>&1; then
                if ! curl -L -C - --progress-bar -o "$file_path" "$base_url/$file"; then
                    direct_failed=true
                    break
                fi
            else
                direct_failed=true
                break
            fi
        done

        if [ "$direct_failed" = false ]; then
            download_success=true
        fi
    fi

    # Flatten nested directory if created by cache_dir snapshot_download
    if [ -f "$model_dir/Taobao3D/TaoFlowForge/stage0.pt" ]; then
        mv "$model_dir/Taobao3D/TaoFlowForge"/* "$model_dir/" 2>/dev/null || true
        rm -rf "$model_dir/Taobao3D" 2>/dev/null || true
    fi

    if [ -f "$model_dir/stage0.pt" ] && [ -f "$model_dir/stage1.pt" ] && [ -f "$model_dir/stage2.pt" ]; then
        print_success "TaoFlowForge models downloaded successfully"
        # Download DINOv3 image-conditioner weights required by stage0/stage2
        # (the stage checkpoints do not embed them).
        local dino_dir="$PRETRAINED_DIR/dinov3-vitl16-pretrain-lvd1689m"
        if [ -d "$dino_dir" ] && [ -n "$(ls -A "$dino_dir" 2>/dev/null)" ]; then
            print_info "DINOv3 weights already present locally."
        else
            print_info "Downloading DINOv3 image-conditioner weights (camenduru/dinov3-vitl16-pretrain-lvd1689m)..."
            if hf_download camenduru/dinov3-vitl16-pretrain-lvd1689m --local-dir "$dino_dir"; then
                print_success "DINOv3 weights downloaded successfully."
            else
                print_warning "DINOv3 download failed; TaoFlowForge will attempt on-demand download at inference time."
            fi
        fi
        return 0
    else
        print_error "Failed to download TaoFlowForge models (Taobao3D/TaoFlowForge)"
        print_warning "Note: TaoFlowForge checkpoints (~26GB total: stage0.pt, stage1.pt, stage2.pt) require sufficient disk space."
        return 1
    fi
}

# Function to download miscellaneous utility dependencies.
download_misc() {
    print_info "========================================"
    print_info "Downloading Miscellaneous Models"
    print_info "========================================"
    download_hunyuan21_dependencies
}

# Function to verify all models
verify_all_models() {
    print_info "========================================"
    print_info "Verifying All Models"
    print_info "========================================"
    
    local all_verified=true
    
    print_info "Checking Hunyuan3D-2.1 Shape + Paint bundle..."
    verify_hunyuan21_checkpoint || all_verified=false
    verify_file "$PRETRAINED_DIR/misc/RealESRGAN_x4plus.pth" 50000000 || all_verified=false
    verify_file "$THIRDPARTY_DIR/Hunyuan3D-2.1/hy3dpaint/ckpt/RealESRGAN_x4plus.pth" 50000000 || all_verified=false
    verify_file "$PRETRAINED_DIR/dinov2-giant/config.json" 500 || all_verified=false
    verify_file "$PRETRAINED_DIR/dinov2-giant/preprocessor_config.json" 300 || all_verified=false
    verify_file "$PRETRAINED_DIR/dinov2-giant/model.safetensors" 1000000000 || all_verified=false

    print_info "Checking Hunyuan3D 2.0 Mini Turbo..."
    verify_hunyuan2mini_checkpoint || all_verified=false

    print_info "Checking Hunyuan3D-Paint-v2-0..."
    verify_directory "$PRETRAINED_DIR/tencent/Hunyuan3D-2/hunyuan3d-paint-v2-0" 3 || all_verified=false
    verify_directory "$PRETRAINED_DIR/tencent/Hunyuan3D-2/hunyuan3d-delight-v2-0" 3 || all_verified=false

    print_info "Checking TRELLIS image-large..."
    verify_directory "$PRETRAINED_DIR/TRELLIS/TRELLIS-image-large" 5 || all_verified=false

    print_info "Checking TRELLIS text-xlarge (optional)..."
    verify_directory "$PRETRAINED_DIR/TRELLIS/TRELLIS-text-xlarge" 5 || print_warning "TRELLIS text-xlarge not found (optional)"

    print_info "Checking SkinTokens..."
    verify_directory "$PRETRAINED_DIR/SkinTokens" 2 || all_verified=false

    print_info "Checking UniRig..."
    [ -s "$PRETRAINED_DIR/UniRig/experiments/skeleton/articulation-xl_quantization_256/model.ckpt" ] && [ -s "$PRETRAINED_DIR/UniRig/experiments/skin/articulation-xl/model.ckpt" ] || all_verified=false

    print_info "Checking PartUV..."
    verify_directory "$PRETRAINED_DIR/PartUV" 1 || all_verified=false
    print_info "Checking TriFlow..."
    verify_file "$PRETRAINED_DIR/TriFlow/flow_model.safetensors" 500000000 || print_warning "TriFlow checkpoints not found"

    print_info "Checking TRELLIS.2-4B..."
    verify_directory "$PRETRAINED_DIR/TRELLIS.2/TRELLIS.2-4B" 5 || all_verified=false

    print_info "Checking TripoSG..."
    verify_directory "$PRETRAINED_DIR/TripoSG" 2 || all_verified=false

    print_info "Checking TripoSR..."
    [ -s "$PRETRAINED_DIR/TripoSR/config.yaml" ] || all_verified=false
    [ -s "$PRETRAINED_DIR/TripoSR/model.ckpt" ] || all_verified=false

    print_info "Checking ARDY..."
    verify_directory "$PRETRAINED_DIR/ardy" 1 || all_verified=false

    print_info "Checking Direct3D-S2..."
    if [ -d "$PRETRAINED_DIR/Direct3D-S2" ]; then
        if [ -s "$PRETRAINED_DIR/Direct3D-S2/direct3d-s2-v-1-1/config.yaml" ] || [ -s "$PRETRAINED_DIR/Direct3D-S2/config.yaml" ]; then
            print_success "✓ Direct3D-S2 checkpoints present"
        else
            print_warning "Direct3D-S2 config.yaml missing"
            all_verified=false
        fi
    else
        print_warning "Direct3D-S2 not found (can be downloaded via -m direct3d_s2)"
        all_verified=false
    fi

    print_info "Checking Pixal3D..."
    if [ -d "$PRETRAINED_DIR/Pixal3D" ]; then
        pixal3d_checkpoint_complete "$PRETRAINED_DIR/Pixal3D" || all_verified=false
    else
        print_warning "Pixal3D not found (can be downloaded via -m pixal3d)"
    fi

    print_info "Checking TaoFlowForge..."
    if [ -d "$PRETRAINED_DIR/Taobao3D/TaoFlowForge" ]; then
        verify_directory "$PRETRAINED_DIR/Taobao3D/TaoFlowForge" 3 || all_verified=false
    fi

    print_info "Checking TaoFlowForge DINOv3 weights..."
    if [ -d "$PRETRAINED_DIR/dinov3-vitl16-pretrain-lvd1689m" ] && [ -n "$(ls -A "$PRETRAINED_DIR/dinov3-vitl16-pretrain-lvd1689m" 2>/dev/null)" ]; then
        print_success "✓ DINOv3 weights present ($PRETRAINED_DIR/dinov3-vitl16-pretrain-lvd1689m)"
    else
        print_warning "DINOv3 weights missing — will be auto-downloaded at first TaoFlowForge inference."
    fi

    print_info "Checking Hi3D v1.0 (Geometry Refinement + DINOv2 + CLIP)..."
    if [ -s "$PRETRAINED_DIR/Hi3D/model_index.json" ] && \
       [ -s "$PRETRAINED_DIR/Hi3D/scheduler/scheduler_config.json" ] && \
       [ -s "$PRETRAINED_DIR/Hi3D/vae/config.json" ] && [ -s "$PRETRAINED_DIR/Hi3D/vae/model.safetensors" ] && \
       [ -s "$PRETRAINED_DIR/Hi3D/transformer_512/config.json" ] && [ -s "$PRETRAINED_DIR/Hi3D/transformer_512/model.safetensors" ] && \
       [ -s "$PRETRAINED_DIR/Hi3D/transformer_1024/config.json" ] && [ -s "$PRETRAINED_DIR/Hi3D/transformer_1024/model.safetensors" ] && \
       [ -s "$PRETRAINED_DIR/dinov2-large/config.json" ] && \
       [ -s "$PRETRAINED_DIR/clip-vit-large-patch14/config.json" ]; then
        print_success "✓ Hi3D v1.0 bundle verified ($PRETRAINED_DIR/Hi3D + dinov2-large + clip-vit-large-patch14)"
    else
        print_warning "Hi3D v1.0 bundle missing/incomplete (can be downloaded via -m hi3d)"
    fi

    if [ "$all_verified" = true ]; then
        print_success "All required models are present and verified!"
    else
        print_warning "Some models are missing or corrupted. Run without -v flag to download them."
    fi
}

# ── Logging: tee all download activity to a log file ────────────────
LOG_DIR="$PROJECT_ROOT/logs"
mkdir -p "$LOG_DIR" 2>/dev/null || true
LOG_FILE="$LOG_DIR/model_download.log"
exec > >(tee -a "$LOG_FILE") 2>&1

# Main execution
print_info "========================================"
print_info "3DAIGC Model Download Script"
print_info "========================================"

# Check if hf or huggingface-cli is available
if ! command -v hf &> /dev/null && ! command -v huggingface-cli &> /dev/null; then
    print_error "hf CLI is not installed. Please install it first:"
    print_error "uv pip --python ${UV_PYTHON:-python3.10} install huggingface_hub"
    exit 1
fi

# Check if wget is available
if ! command -v wget &> /dev/null; then
    print_error "wget is not installed. Please install it first."
    exit 1
fi

# If verify only mode
if [ "$VERIFY_ONLY" = true ]; then
    verify_all_models
    exit 0
fi

# Parse models to download
IFS=',' read -ra MODELS_ARRAY <<< "$MODELS_TO_DOWNLOAD"

# Download requested models
failed=false
for model in "${MODELS_ARRAY[@]}"; do
    case "$model" in
        "hunyuan2mini"|"hunyuan3d_dit_v2_mini_turbo")
            download_hunyuan2mini
            ;;
        "hunyuan21"|"hunyuan3d_shape_v21"|"hunyuan3d_paint_v21")
            download_hunyuan21
            ;;
        "hunyuan3d_v20_paint")
            download_hunyuan3d_v20_paint
            ;;
        "stable_fast_3d")
            download_stable_fast_3d
            ;;
        "hunyuan21")
            download_hunyuan21
            ;;
        "trellis")
            download_trellis
            ;;
        "trellis-text")
            download_trellis_text
            ;;
        "trellis2")
            download_trellis2
            ;;
        "skintokens")
            download_skintokens
            ;;
        "unirig")
            download_unirig
            ;;
        "partuv")
            download_partuv
            ;;
        "triflow")
            download_triflow
            ;;
        "partfield")
            download_partfield
            ;;
        "triposg")
            download_triposg
            ;;
        "triposr")
            download_triposr
            ;;
        "ardy")
            download_ardy
            ;;
        "direct3d_s2")
            download_direct3d_s2
            ;;
        "pixal3d")
            download_pixal3d
            ;;
        "taoflowforge")
            download_taoflowforge
            ;;
        "hi3d")
            download_hi3d
            ;;
        "misc")
            download_misc
            ;;
        "all")
            download_hunyuan21
            download_hunyuan2mini
            download_hunyuan3d_v20_paint
            download_stable_fast_3d
            download_trellis
            download_trellis_text
            download_trellis2
            download_skintokens
            download_unirig
            download_partuv
            download_partfield
            download_triflow
            download_triposg
            download_triposr
            download_ardy
            download_direct3d_s2
            download_pixal3d
            download_hi3d
            ;;
        *)
            print_error "Unknown model: $model"
            print_error "Available models: $(IFS=', '; echo "${AVAILABLE_MODELS[*]}")"
            exit 1
            ;;
    esac
    [ $? -ne 0 ] && failed=true
done

if [ "$failed" = true ]; then
    print_error "========================================"
    print_error "Some model downloads FAILED — see the errors above."
    print_error "========================================"
    print_info "Fix the access/token issue and re-run this script for the failed models only."
    print_info "You can verify existing downloads by running: $0 -v"
    exit 1
fi

print_success "========================================"
print_success "Model Download Complete!"
print_success "========================================"
print_info "All requested models have been downloaded successfully."
print_info "You can verify the downloads by running: $0 -v"