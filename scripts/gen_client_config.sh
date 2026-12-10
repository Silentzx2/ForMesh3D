#!/usr/bin/env bash
# Generate MCP client configuration for various agents
# Usage: ./gen_client_config.sh [--url URL] [--token TOKEN] [--agent AGENT] [--output FILE]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Load .env
if [[ -f "$PROJECT_ROOT/.env" ]]; then
    set -a
    # shellcheck source=/dev/null
    source "$PROJECT_ROOT/.env"
    set +a
fi

# Parse args (support both positional and flags)
MCP_URL="${FORMESH_MCP_URL:-}"
MCP_TOKEN="${FORMESH_MCP_TOKEN:-}"
AGENT=""
OUTPUT=""

while [[ $# -gt 0 ]]; do
    case $1 in
        --url) MCP_URL="$2"; shift 2 ;;
        --token) MCP_TOKEN="$2"; shift 2 ;;
        --agent) AGENT="$2"; shift 2 ;;
        --output) OUTPUT="$2"; shift 2 ;;
        *) # positional fallback
            if [[ -z "$MCP_URL" ]]; then MCP_URL="$1";
            elif [[ -z "$MCP_TOKEN" ]]; then MCP_TOKEN="$1";
            elif [[ -z "$AGENT" ]]; then AGENT="$1";
            elif [[ -z "$OUTPUT" ]]; then OUTPUT="$1";
            fi
            shift ;;
    esac
done

# Interactive prompts if not provided
if [[ -z "$MCP_URL" ]]; then
    read -rp "MCP URL (e.g. https://xxx.trycloudflare.com/mcp): " MCP_URL
fi
if [[ -z "$MCP_TOKEN" ]]; then
    read -rsp "MCP Token: " MCP_TOKEN
    echo
fi
if [[ -z "$AGENT" ]]; then
    echo "Select agent:"
    echo "  1) Cursor"
    echo "  2) Claude Code"
    echo "  3) VS Code / GitHub Copilot"
    echo "  4) OpenCode"
    echo "  5) Antigravity / Gemini CLI / Windsurf"
    echo "  6) STDIO bridge (fm3d)"
    read -rp "Choice [1-6]: " choice
    case $choice in
        1) AGENT="cursor" ;;
        2) AGENT="claude" ;;
        3) AGENT="vscode" ;;
        4) AGENT="opencode" ;;
        5) AGENT="antigravity" ;;
        6) AGENT="stdio" ;;
        *) AGENT="cursor" ;;
    esac
fi

# Generate config
case $AGENT in
    cursor)
        CONFIG='{
  "mcpServers": {
    "formesh3d": {
      "url": "'"$MCP_URL"'",
      "headers": {
        "Authorization": "Bearer '"$MCP_TOKEN"'"
      }
    }
  }
}'
        DEFAULT_OUTPUT="$HOME/.cursor/mcp.json"
        ;;
    claude)
        CONFIG='{
  "mcpServers": {
    "formesh3d": {
      "type": "http",
      "url": "'"$MCP_URL"'",
      "headers": {
        "Authorization": "Bearer '"$MCP_TOKEN"'"
      }
    }
  }
}'
        DEFAULT_OUTPUT="$HOME/.claude.json"
        ;;
    vscode)
        CONFIG='{
  "servers": {
    "formesh3d": {
      "type": "http",
      "url": "'"$MCP_URL"'",
      "headers": {
        "Authorization": "Bearer '"$MCP_TOKEN"'"
      }
    }
  }
}'
        DEFAULT_OUTPUT="$HOME/.vscode/mcp.json"
        ;;
    opencode)
        CONFIG='{
  "mcp": {
    "formesh3d": {
      "type": "http",
      "url": "'"$MCP_URL"'",
      "headers": {
        "Authorization": "Bearer '"$MCP_TOKEN"'"
      }
    }
  }
}'
        DEFAULT_OUTPUT="$HOME/.config/opencode/opencode.json"
        ;;
    antigravity)
        CONFIG='{
  "mcpServers": {
    "formesh3d": {
      "type": "http",
      "url": "'"$MCP_URL"'",
      "headers": {
        "Authorization": "Bearer '"$MCP_TOKEN"'"
      }
    }
  }
}'
        DEFAULT_OUTPUT="$HOME/.gemini/config/mcp_config.json"
        ;;
    stdio)
        # For stdio bridge, just show the env vars
        CONFIG="FORMESH_MCP_URL=$MCP_URL
FORMESH_MCP_TOKEN=$MCP_TOKEN"
        DEFAULT_OUTPUT="STDOUT"
        ;;
esac

OUTPUT="${OUTPUT:-$DEFAULT_OUTPUT}"

if [[ "$OUTPUT" == "STDOUT" ]]; then
    echo "$CONFIG"
else
    mkdir -p "$(dirname "$OUTPUT")"
    # Backup existing
    [[ -f "$OUTPUT" ]] && cp "$OUTPUT" "${OUTPUT}.bak.$(date +%s)"
    echo "$CONFIG" > "$OUTPUT"
    chmod 600 "$OUTPUT"
    echo "Written to $OUTPUT (backup at ${OUTPUT}.bak.*)"
fi

echo ""
echo "To use with fm3d bridge instead (recommended for security):"
echo "  1. Install: curl -fsSL https://raw.githubusercontent.com/Silentzx2/ForMesh3D-mcp/main/install.sh | bash"
echo "  2. Configure: fm3d --setup --endpoint $MCP_URL --agent $AGENT"
echo "  3. Token: add to ~/.config/formesh3d/.env or OS keyring"