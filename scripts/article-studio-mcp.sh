#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

is_node_v20_plus() {
  local bin="$1"
  [[ -n "${bin}" && -x "${bin}" ]] || return 1
  local major
  major="$("${bin}" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  [[ "${major}" =~ ^[0-9]+$ && "${major}" -ge 20 ]]
}

CANDIDATES=(
  "/opt/homebrew/opt/node@22/bin/node"
  "/opt/homebrew/opt/node@20/bin/node"
  "/opt/homebrew/bin/node"
  "/usr/local/opt/node@22/bin/node"
  "/usr/local/opt/node@20/bin/node"
  "/usr/local/bin/node"
  "${HOME}/.volta/bin/node"
  "${HOME}/.asdf/shims/node"
  "${HOME}/.local/share/mise/shims/node"
  "${HOME}/.mise/shims/node"
  "${HOME}/.fnm/current/bin/node"
  "${HOME}/Library/Application Support/fnm/aliases/default/bin/node"
  "${HOME}/.nvm/current/bin/node"
)

# 兼容 nvm 多版本目录（倒序优先选最高版本）
if [[ -d "${HOME}/.nvm/versions/node" ]]; then
  while IFS= read -r nvm_node; do
    CANDIDATES+=("${nvm_node}")
  done < <(ls -1d "${HOME}"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -Vr || true)
fi

if command -v node >/dev/null 2>&1; then
  CANDIDATES+=("$(command -v node)")
fi

NODE_BIN=""
for candidate in "${CANDIDATES[@]}"; do
  if is_node_v20_plus "${candidate}"; then
    NODE_BIN="${candidate}"
    break
  fi
done

if [[ -z "${NODE_BIN}" ]]; then
  echo "Article Studio MCP requires Node.js 20+." >&2
  exit 1
fi

exec "${NODE_BIN}" --no-warnings=ExperimentalWarning "${PLUGIN_ROOT}/src/server.mjs" "$@"
