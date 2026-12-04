#!/usr/bin/env bash
# Deterministic install-mode resolver. Runtime GPU detection belongs to runtime scripts.

resolve_compute_mode() {
  local mode="${1:-${FORMASH3D_COMPUTE:-base}}"
  case "$mode" in
    base|cpu|cuda) ;;
    *) printf '[ERROR] Invalid install mode: %s (expected base, cpu, or cuda).\n' "$mode" >&2; return 2 ;;
  esac
  printf '%s\n' "$mode"
}
