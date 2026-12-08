#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

NODE_BIN=""
for candidate in \
  "/opt/homebrew/opt/node@22/bin/node" \
  "/opt/homebrew/bin/node" \
  "/usr/local/opt/node@22/bin/node" \
  "/usr/local/bin/node" \
  "$(command -v node 2>/dev/null || true)"; do
  if [[ -n "${candidate}" && -x "${candidate}" ]]; then
    NODE_BIN="${candidate}"
    break
  fi
done

if [[ -z "${NODE_BIN}" ]]; then
  echo "Article Studio MCP requires Node.js 22+." >&2
  exit 1
fi

exec "${NODE_BIN}" --no-warnings=ExperimentalWarning "${PLUGIN_ROOT}/src/server.mjs" "$@"
