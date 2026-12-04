#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

bash "$ROOT/scripts/setup.sh" --help >/dev/null
bash "$ROOT/backend/scripts/install.sh" --help >/dev/null

for command in \
  "bash $ROOT/scripts/setup.sh --gpu" \
  "bash $ROOT/scripts/setup.sh --auto" \
  "bash $ROOT/scripts/setup.sh --cpu --cuda" \
  "bash $ROOT/backend/scripts/install.sh --gpu" \
  "bash $ROOT/backend/scripts/install.sh --auto" \
  "bash $ROOT/backend/scripts/install.sh --cpu --cuda"; do
  rc=0
  bash -c "$command" >/dev/null 2>&1 || rc=$?
  if [[ "$rc" -ne 1 && "$rc" -ne 2 ]]; then
    echo "FAIL: expected exit 1 or 2, got $rc for: $command" >&2
    exit 1
  fi
done

INSTALLER="$ROOT/backend/scripts/install.sh"
grep -q -- '--index-url https://download.pytorch.org/whl/cpu' "$INSTALLER"
grep -q -- '--index-url https://download.pytorch.org/whl/cu124' "$INSTALLER"
grep -q 'requirements-models.txt' "$INSTALLER"
! grep -q 'nvidia-smi' "$ROOT/scripts/lib/compute_mode.sh"

echo "PASS: setup and backend installer accept help, reject legacy flags, reject conflicting modes, and keep CPU/CUDA paths separate"
