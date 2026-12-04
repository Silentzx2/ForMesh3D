#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib/compute_mode.sh
source "$ROOT/scripts/lib/compute_mode.sh"

check() {
  local expected="$1" actual="$2" label="$3"
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL: $label (expected $expected, got $actual)" >&2
    exit 1
  fi
  echo "PASS: $label"
}

# No NVIDIA tooling is consulted; mode selection is deterministic.
PATH=""
check base "$(resolve_compute_mode)" "default selects base without GPU tools"
check cpu "$(resolve_compute_mode cpu)" "explicit CPU mode"
check cuda "$(resolve_compute_mode cuda)" "explicit CUDA mode without GPU tools"
if resolve_compute_mode auto >/dev/null 2>&1; then
  echo "FAIL: legacy auto mode must be rejected" >&2
  exit 1
fi
echo "PASS: invalid/legacy mode rejected"
