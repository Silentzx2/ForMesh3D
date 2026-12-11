#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib/mcp_config.sh
source "$ROOT/scripts/lib/mcp_config.sh"

assert_state() {
  local expected="$1" value="$2" actual=0
  formesh_mcp_enabled_state "$value" || actual=$?
  if [[ "$actual" != "$expected" ]]; then
    printf 'FAIL: value <%s> expected status %s, got %s\n' "$value" "$expected" "$actual" >&2
    exit 1
  fi
}

for value in true TRUE True TrUe 1 yes YeS on " On "; do
  assert_state 0 "$value"
done
for value in false FALSE False 0 no No off " Off "; do
  assert_state 1 "$value"
done
for value in "" "   "; do
  assert_state 0 "$value"
done

# Omitting the argument uses the public-enabled default.
default_status=0
formesh_mcp_enabled_state || default_status=$?
[[ "$default_status" == 0 ]] || { echo "FAIL: missing MCP flag should default to enabled" >&2; exit 1; }
for value in enabled ture "true false"; do
  assert_state 2 "$value"
done

echo "PASS: MCP enable flag parsing"
