#!/usr/bin/env bash
# Standalone CUDA 12.4 toolkit installer for Ubuntu.
# Based on ForMesh3D/scripts/setup.sh CUDA 12.4 logic, with safer checks.
# Does NOT require an NVIDIA GPU and does NOT install/replace the NVIDIA driver.
# Fully automatic by default (no prompts). Options: --ask (prompt), --skip-if-no-gpu, --allow-unsigned, -h.
# Env: CUDA_ASSUME_YES=0|1, CUDA_SKIP_IF_NO_GPU=1, CUDA_ALLOW_UNSIGNED=1, CUDA_MIN_FREE_GB=8

set -Eeuo pipefail

CUDA_VERSION="12.4"
CUDA_DIR="/usr/local/cuda-${CUDA_VERSION}"
CUDA_LINK="/usr/local/cuda"
REPO_LIST="/etc/apt/sources.list.d/cuda-12-4-installer-$$.list"
BACKUP_PATH=""
REPO_ADDED=0
APT_BACKUP_DIR=""
APT_BACKUP_FILES=()
APT_CLEANUP_ACTIVE=0
ASSUME_YES="${CUDA_ASSUME_YES:-1}"
SKIP_IF_NO_GPU="${CUDA_SKIP_IF_NO_GPU:-0}"
ALLOW_UNSIGNED="${CUDA_ALLOW_UNSIGNED:-0}"
MIN_FREE_GB="${CUDA_MIN_FREE_GB:-8}"
PROFILE_FILE="/etc/profile.d/cuda-12-4.sh"
KEYRING_PATH=""

log()  { printf '\033[1;32m[CUDA]\033[0m %s\n' "$*"; }
info() { printf '\033[1;34m[INFO]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[WARN]\033[0m %s\n' "$*" >&2; }
fail() { printf '\033[1;31m[ERROR]\033[0m %s\n' "$*" >&2; }

run_root() {
  if [[ "${EUID}" -eq 0 ]]; then
    "$@"
  else
    sudo "$@"
  fi
}

restore_apt_sources() {
  local rel target backup failed=0
  [[ "$APT_CLEANUP_ACTIVE" -eq 1 ]] || return 0

  info "Restoring original NVIDIA/CUDA APT source files..."
  for rel in "${APT_BACKUP_FILES[@]}"; do
    target="/$rel"
    backup="$APT_BACKUP_DIR/$rel"
    if ! run_root mkdir -p "$(dirname "$target")" ||
       ! run_root rm -f -- "$target" ||
       ! run_root cp -a -- "$backup" "$target"; then
      warn "Could not fully restore APT source file: $target (backup: $backup)"
      failed=1
    fi
  done

  if [[ -n "$APT_BACKUP_DIR" ]]; then
    run_root rm -rf -- "$APT_BACKUP_DIR" >/dev/null 2>&1 || {
      warn "Could not remove temporary APT backup: $APT_BACKUP_DIR"
      failed=1
    }
  fi
  APT_CLEANUP_ACTIVE=0
  return "$failed"
}

cleanup() {
  local status=$?
  if [[ "$REPO_ADDED" -eq 1 ]]; then
    run_root rm -f "$REPO_LIST" >/dev/null 2>&1 || true
  fi
  if [[ -n "$KEYRING_PATH" ]]; then
    run_root rm -f -- "$KEYRING_PATH" >/dev/null 2>&1 || true
  fi
  restore_apt_sources || warn "APT source restoration needs attention; check the backup warnings above."
  if [[ "$status" -ne 0 ]]; then
    fail "CUDA 12.4 setup did not complete. The /usr/local/cuda default was not switched unless the final verification succeeded."
  fi
  return "$status"
}
trap cleanup EXIT

on_error() {
  local code=$?
  fail "Command failed at line ${BASH_LINENO[0]} (exit code ${code}): ${BASH_COMMAND}"
  exit "$code"
}
trap on_error ERR

confirm() {
  local prompt="$1" answer
  if [[ "$ASSUME_YES" -eq 1 ]]; then
    info "Auto-confirm: $prompt -> yes"
    return 0
  fi
  if [[ ! -t 0 ]]; then
    fail "--ask needs a terminal. Remove --ask for fully automatic mode."
    exit 1
  fi
  printf '%s [y/N] ' "$prompt"
  read -r answer
  [[ "$answer" =~ ^([yY]|[yY][eE][sS])$ ]]
}

sanitize_apt_cuda_sources() {
  local file rel backup
  local -a candidates=()
  local -A seen=()

  info "Backing up conflicting NVIDIA/CUDA APT source entries before cleanup..."
  APT_BACKUP_DIR="$(run_root mktemp -d /var/tmp/for-mesh3d-cuda-apt.XXXXXX)"
  APT_CLEANUP_ACTIVE=1

  # Preserve every file the original setup.sh cleanup can remove or edit.
  shopt -s nullglob
  candidates+=(/etc/apt/sources.list.d/*cuda*.list)
  candidates+=(/etc/apt/sources.list.d/*nvidia*.list)
  candidates+=(/etc/apt/sources.list.d/*cuda*.sources)
  candidates+=(/etc/apt/sources.list.d/*nvidia*.sources)

  if [[ -f /etc/apt/sources.list ]] && grep -q "developer\.download\.nvidia\.com" /etc/apt/sources.list 2>/dev/null; then
    candidates+=(/etc/apt/sources.list)
  fi
  for file in /etc/apt/sources.list.d/*.sources /etc/apt/sources.list.d/*.list; do
    if [[ -f "$file" ]] && grep -q "developer\.download\.nvidia\.com" "$file" 2>/dev/null; then
      candidates+=("$file")
    fi
  done

  for file in "${candidates[@]}"; do
    [[ -e "$file" || -L "$file" ]] || continue
    rel="${file#/}"
    [[ -n "${seen[$rel]:-}" ]] && continue
    seen[$rel]=1
    backup="$APT_BACKUP_DIR/$rel"
    run_root mkdir -p "$(dirname "$backup")"
    run_root cp -a -- "$file" "$backup"
    APT_BACKUP_FILES+=("$rel")
  done

  info "Temporarily removing duplicate/conflicting CUDA/NVIDIA APT entries (originals will be restored afterward)..."
  # Same filename-based cleanup as setup.sh, but backed up first.
  for file in /etc/apt/sources.list.d/*cuda*.list \
              /etc/apt/sources.list.d/*nvidia*.list \
              /etc/apt/sources.list.d/*cuda*.sources \
              /etc/apt/sources.list.d/*nvidia*.sources; do
    [[ -e "$file" || -L "$file" ]] && run_root rm -f -- "$file"
  done

  # Same line cleanup as setup.sh for remaining source-list files.
  if [[ -f /etc/apt/sources.list ]] && grep -q "developer\.download\.nvidia\.com" /etc/apt/sources.list 2>/dev/null; then
    run_root sed -i '/developer\.download\.nvidia\.com/d' /etc/apt/sources.list
  fi
  for file in /etc/apt/sources.list.d/*.sources /etc/apt/sources.list.d/*.list; do
    if [[ -f "$file" ]] && grep -q "developer\.download\.nvidia\.com" "$file" 2>/dev/null; then
      run_root sed -i '/developer\.download\.nvidia\.com/d' "$file"
    fi
  done
  shopt -u nullglob
}

get_ubuntu_version() {
  local version=""
  if command -v lsb_release >/dev/null 2>&1; then
    version="$(lsb_release -rs 2>/dev/null || true)"
  fi
  if [[ -z "$version" && -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    version="${VERSION_ID:-}"
  fi
  printf '%s' "$version"
}

make_cuda_default() {
  local stamp backup
  stamp="$(date +%Y%m%d-%H%M%S)"

  if [[ -L "$CUDA_LINK" ]] && [[ "$(readlink -f "$CUDA_LINK" 2>/dev/null || true)" == "$(readlink -f "$CUDA_DIR")" ]]; then
    log "$CUDA_LINK already points to $CUDA_DIR. No symlink change needed."
    return 0
  fi

  if [[ -e "$CUDA_LINK" || -L "$CUDA_LINK" ]]; then
    backup="/usr/local/cuda-backup-${stamp}"
    if [[ -e "$backup" || -L "$backup" ]]; then
      fail "Backup path already exists: $backup"
      return 1
    fi
    info "Preserving existing $CUDA_LINK as $backup"
    run_root mv -- "$CUDA_LINK" "$backup"
    BACKUP_PATH="$backup"
  fi

  if ! run_root ln -s "$CUDA_DIR" "$CUDA_LINK"; then
    fail "Could not create $CUDA_LINK symlink. Attempting to restore the previous CUDA path."
    if [[ -n "$BACKUP_PATH" && ( -e "$BACKUP_PATH" || -L "$BACKUP_PATH" ) ]]; then
      run_root mv -- "$BACKUP_PATH" "$CUDA_LINK" || warn "Automatic restore failed; previous CUDA path remains at $BACKUP_PATH"
    fi
    return 1
  fi

  if [[ "$(readlink -f "$CUDA_LINK" 2>/dev/null || true)" != "$(readlink -f "$CUDA_DIR")" ]]; then
    fail "Default CUDA symlink verification failed."
    run_root rm -f "$CUDA_LINK" || true
    if [[ -n "$BACKUP_PATH" && ( -e "$BACKUP_PATH" || -L "$BACKUP_PATH" ) ]]; then
      run_root mv -- "$BACKUP_PATH" "$CUDA_LINK" || warn "Automatic restore failed; previous CUDA path remains at $BACKUP_PATH"
    fi
    return 1
  fi

  log "Default CUDA path set: $CUDA_LINK -> $CUDA_DIR"
  if [[ -n "$BACKUP_PATH" ]]; then
    info "Previous CUDA path preserved at: $BACKUP_PATH"
  fi
  return 0
}

setup_cuda_env() {
  local jobs
  jobs="$(nproc 2>/dev/null || printf '4')"
  export MAX_JOBS="$jobs"
  export CMAKE_BUILD_PARALLEL_LEVEL="$jobs"
  if command -v ninja >/dev/null 2>&1; then
    export CMAKE_GENERATOR="Ninja"
  fi
  export TORCH_CUDA_ARCH_LIST="${TORCH_CUDA_ARCH_LIST:-7.5;8.0;8.6;8.9;9.0+PTX}"
  export CUDA_HOME="$CUDA_DIR"
  export PATH="$CUDA_DIR/bin:$PATH"
  export LD_LIBRARY_PATH="$CUDA_DIR/lib64:${LD_LIBRARY_PATH:-}"
  if [[ -d "$CUDA_DIR/include" ]]; then
    export CPATH="$CUDA_DIR/include:${CPATH:-}"
  fi
}

usage() {
  printf 'Usage: %s [-y|--yes] [--ask] [--skip-if-no-gpu] [--allow-unsigned] [-h|--help]\n' "${0##*/}"
}

parse_args() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      -y|--yes) ASSUME_YES=1 ;;
      --ask) ASSUME_YES=0 ;;
      --skip-if-no-gpu) SKIP_IF_NO_GPU=1 ;;
      --allow-unsigned) ALLOW_UNSIGNED=1 ;;
      -h|--help) usage; exit 0 ;;
      *) fail "Unknown option: $arg"; usage >&2; exit 2 ;;
    esac
  done
}

check_disk_space() {
  local avail_kb need_kb
  need_kb=$(( MIN_FREE_GB * 1024 * 1024 ))
  avail_kb="$(df -Pk /usr/local 2>/dev/null | awk 'NR==2 {print $4}')"
  if [[ "$avail_kb" =~ ^[0-9]+$ ]] && (( avail_kb < need_kb )); then
    fail "Not enough free disk space on /usr/local: $(( avail_kb / 1024 / 1024 ))GB free, ${MIN_FREE_GB}GB needed (override: CUDA_MIN_FREE_GB)."
    exit 1
  fi
}

ensure_download_tool() {
  if command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1; then
    return 0
  fi
  info "Installing curl + ca-certificates (needed to fetch the NVIDIA signing key)..."
  run_root env DEBIAN_FRONTEND=noninteractive apt-get update
  run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends curl ca-certificates
}

download_file() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --connect-timeout 20 -o "$2" "$1"
  else
    wget -q --tries=3 --timeout=20 -O "$2" "$1"
  fi
}

fetch_nvidia_keyring() {
  local repo="$1" tmp key_src="" key_dst
  ensure_download_tool
  tmp="$(mktemp -d /tmp/cuda-keyring.XXXXXX)"
  info "Fetching NVIDIA repository signing key (cuda-keyring)..."
  mkdir -p "$tmp/x"
  if download_file "https://developer.download.nvidia.com/compute/cuda/repos/ubuntu${repo}/x86_64/cuda-keyring_1.1-1_all.deb" "$tmp/k.deb" \
     && dpkg-deb -x "$tmp/k.deb" "$tmp/x"; then
    key_src="$(find "$tmp/x/usr/share/keyrings" -maxdepth 1 -name '*.gpg' 2>/dev/null | head -n1 || true)"
  fi
  if [[ -n "$key_src" && -s "$key_src" ]]; then
    key_dst="/usr/share/keyrings/cuda-installer-$$.gpg"
    run_root mkdir -p /usr/share/keyrings
    run_root install -m 0644 "$key_src" "$key_dst"
    KEYRING_PATH="$key_dst"
  elif [[ "$ALLOW_UNSIGNED" -eq 1 ]]; then
    warn "Could not fetch the NVIDIA signing key; continuing UNSIGNED because --allow-unsigned is set."
  else
    rm -rf "$tmp"
    fail "Could not fetch the NVIDIA signing key (network/URL problem). Refusing unsigned repo. Use --allow-unsigned to override."
    exit 1
  fi
  rm -rf "$tmp"
}

write_profile_env() {
  local tmp
  tmp="$(mktemp)"
  cat > "$tmp" <<EOF
# Managed by cuda_installer.sh
export CUDA_HOME="$CUDA_DIR"
case ":\${PATH}:" in *":\$CUDA_HOME/bin:"*) ;; *) export PATH="\$CUDA_HOME/bin:\$PATH" ;; esac
case ":\${LD_LIBRARY_PATH:-}:" in *":\$CUDA_HOME/lib64:"*) ;; *) export LD_LIBRARY_PATH="\$CUDA_HOME/lib64\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}" ;; esac
export TORCH_CUDA_ARCH_LIST="\${TORCH_CUDA_ARCH_LIST:-7.5;8.0;8.6;8.9;9.0+PTX}"
EOF
  run_root mkdir -p "$(dirname "$PROFILE_FILE")"
  run_root install -m 0644 "$tmp" "$PROFILE_FILE"
  rm -f "$tmp"
  info "Persistent env written to $PROFILE_FILE (run: source $PROFILE_FILE, or open a new login shell; in Docker use ENV)."
}

main() {
  local ubuntu_ver repo_ver arch driver_ver="" current_cuda=""

  printf '\nCUDA Toolkit 12.4 installer (ForMesh3D setup logic)\n'
  printf '%s\n' '--------------------------------------------------'

  if [[ ! -r /etc/os-release ]]; then
    fail "Cannot identify the operating system (/etc/os-release missing)."
    exit 1
  fi
  # shellcheck disable=SC1091
  . /etc/os-release
  if [[ "${ID:-}" != "ubuntu" ]]; then
    fail "This installer targets Ubuntu. Detected: ${PRETTY_NAME:-unknown}."
    exit 1
  fi

  if ! command -v apt-get >/dev/null 2>&1; then
    fail "apt-get was not found; this Ubuntu installation cannot use the original APT install method."
    exit 1
  fi

  arch="$(dpkg --print-architecture 2>/dev/null || uname -m)"
  if [[ "$arch" != "amd64" && "$arch" != "x86_64" ]]; then
    fail "The original ForMesh3D CUDA repository logic targets x86_64/amd64. Detected architecture: $arch"
    exit 1
  fi

  ubuntu_ver="$(get_ubuntu_version)"
  if [[ -z "$ubuntu_ver" || ! "$ubuntu_ver" =~ ^[0-9]+\.[0-9]+$ ]]; then
    fail "Could not determine a valid Ubuntu version. Detected value: '${ubuntu_ver:-empty}'"
    exit 1
  fi

  # Keep the exact repository mapping from setup.sh:
  # Ubuntu >=24.04 -> 22.04 repo; Ubuntu <20.04 -> 20.04 repo; otherwise exact release.
  local ubuntu_num
  ubuntu_num="${ubuntu_ver/./}"
  repo_ver="$ubuntu_num"
  if (( ubuntu_num >= 2404 )); then
    repo_ver="2204"
  elif (( ubuntu_num < 2004 )); then
    repo_ver="2004"
  fi

  info "Detected OS: ${PRETTY_NAME:-Ubuntu $ubuntu_ver}"
  info "CUDA repository selected by setup.sh mapping: Ubuntu ${repo_ver:0:2}.${repo_ver:2}"
  info "Architecture: $arch"

  # A physical GPU/driver is not required to install the CUDA toolkit.
  if command -v nvidia-smi >/dev/null 2>&1; then
    driver_ver="$(nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null | head -n1 || true)"
    if [[ -n "$driver_ver" ]]; then
      info "NVIDIA driver detected: $driver_ver"
    else
      warn "nvidia-smi exists but no working GPU/driver was detected. Continuing with toolkit installation."
    fi
  else
    warn "nvidia-smi not found. No physical NVIDIA GPU/driver is required for toolkit installation; continuing."
  fi

  if [[ "$SKIP_IF_NO_GPU" -eq 1 && -z "$driver_ver" ]]; then
    info "No working NVIDIA GPU/driver detected and --skip-if-no-gpu is set. Skipping CUDA toolkit install."
    return 0
  fi

  if [[ -x "$CUDA_DIR/bin/nvcc" ]]; then
    info "CUDA 12.4 already exists at $CUDA_DIR"
    "$CUDA_DIR/bin/nvcc" --version | tail -n 4
    if confirm "Make this existing CUDA 12.4 the default at /usr/local/cuda?"; then
      make_cuda_default
      setup_cuda_env
      write_profile_env
      log "CUDA 12.4 is ready."
    else
      info "No changes made."
    fi
    return 0
  fi

  if command -v nvcc >/dev/null 2>&1; then
    current_cuda="$(nvcc --version 2>/dev/null | sed -n 's/.*release \([0-9.]*\).*/\1/p' | head -n1 || true)"
  elif [[ -x "$CUDA_LINK/bin/nvcc" ]]; then
    current_cuda="$("$CUDA_LINK/bin/nvcc" --version 2>/dev/null | sed -n 's/.*release \([0-9.]*\).*/\1/p' | head -n1 || true)"
  fi
  if [[ -n "$current_cuda" ]]; then
    info "Existing default CUDA toolkit detected: $current_cuda"
  else
    info "CUDA 12.4 toolkit was not found."
  fi

  warn "This installs the CUDA 12.4 toolkit only; it does not install or update the NVIDIA driver."
  warn "The repository mapping follows the original setup.sh logic. If NVIDIA does not publish the package for this Ubuntu release, APT will report the error and the default CUDA path will not be changed."
  if ! confirm "Attempt to install CUDA Toolkit 12.4 on Ubuntu $ubuntu_ver?"; then
    info "Installation cancelled. No system changes made."
    return 0
  fi

  if [[ "$EUID" -ne 0 ]] && ! command -v sudo >/dev/null 2>&1; then
    fail "sudo is required to install system packages."
    exit 1
  fi

  check_disk_space
  fetch_nvidia_keyring "$repo_ver"
  sanitize_apt_cuda_sources

  local src_opts="trusted=yes"
  if [[ -n "$KEYRING_PATH" ]]; then
    src_opts="signed-by=$KEYRING_PATH"
  fi
  info "Adding a temporary NVIDIA CUDA 12.4 APT source..."
  printf 'deb [%s] https://developer.download.nvidia.com/compute/cuda/repos/ubuntu%s/x86_64/ /\n' "$src_opts" "$repo_ver" \
    | run_root tee "$REPO_LIST" >/dev/null
  REPO_ADDED=1

  info "Refreshing APT package indexes..."
  run_root env DEBIAN_FRONTEND=noninteractive apt-get update

  local cuda_pkgs=(cuda-toolkit-12-4)
  if (( ubuntu_num >= 2404 )); then
    # Ubuntu 24.04 lacks libtinfo5 required by nsight-systems-2023.4.4 inside cuda-toolkit-12-4.
    cuda_pkgs=(cuda-compiler-12-4 cuda-libraries-dev-12-4)
  fi
  info "Installing ${cuda_pkgs[*]} (no driver package and no alternate-package fallback)..."
  run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${cuda_pkgs[@]}"

  # Restore the machine's original APT source configuration even on success.
  restore_apt_sources

  if [[ ! -x "$CUDA_DIR/bin/nvcc" ]]; then
    fail "APT completed, but $CUDA_DIR/bin/nvcc was not found. Refusing to change /usr/local/cuda."
    exit 1
  fi

  info "Verifying installed CUDA compiler..."
  "$CUDA_DIR/bin/nvcc" --version

  # Switch the default only after installation and nvcc verification succeeded.
  make_cuda_default
  setup_cuda_env
  write_profile_env

  log "CUDA Toolkit 12.4 installation successful (default: /usr/local/cuda -> $CUDA_DIR)."
  info "Next steps in this terminal:"
  printf '  source %s\n' "$PROFILE_FILE"
  printf '  bash scripts/setup.sh --cuda\n\n'
}

parse_args "$@"
main
