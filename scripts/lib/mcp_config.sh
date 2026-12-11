#!/usr/bin/env bash
# Shared shell parsing for MCP startup flags (enabled by default).
# Return codes: 0=enabled, 1=disabled, 2=invalid.

formesh_mcp_enabled_state() {
  local value="${1:-true}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  [[ -z "$value" ]] && value=true
  value="${value,,}"

  case "$value" in
    true|1|yes|on) return 0 ;;
    false|0|no|off|"") return 1 ;;
    *) return 2 ;;
  esac
}
