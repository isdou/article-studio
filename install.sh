#!/usr/bin/env bash
set -euo pipefail

REPO="isdou/article-studio"
TARGET_DIR="${HOME}/.gemini/config/plugins/article-studio"
FORCE=0

for arg in "$@"; do
  if [[ "${arg}" == "--force" ]]; then
    FORCE=1
  fi
done

if command -v npx >/dev/null 2>&1; then
  echo ">>> 通过 npm 极速安装 Article Studio ..."
  npx -y article-studio install "$@"
  exit 0
fi

if [[ -L "${TARGET_DIR}" ]]; then
  if [[ "${FORCE}" -eq 0 ]]; then
    echo "⚠️ 检测到 ${TARGET_DIR} 为本地开发软链，已跳过覆盖（如需强制覆盖请加 --force）。"
    exit 0
  fi
  rm -f "${TARGET_DIR}"
fi

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "${TMP_DIR}"; }
trap cleanup EXIT

echo ">>> 正在从 GitHub 下载 Article Studio ..."
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "https://github.com/${REPO}/archive/refs/heads/main.tar.gz" -o "${TMP_DIR}/src.tar.gz"
  tar -xzf "${TMP_DIR}/src.tar.gz" -C "${TMP_DIR}"
  SRC_DIR="${TMP_DIR}/article-studio-main"
else
  git clone --depth 1 "https://github.com/${REPO}.git" "${TMP_DIR}/repo"
  SRC_DIR="${TMP_DIR}/repo"
fi

mkdir -p "${TARGET_DIR}"
rm -f "${TARGET_DIR}/.isdou-theme-managed.json"
for item in plugin.json mcp_config.json README.md LICENSE assets skills scripts src dist; do
  if [[ -e "${SRC_DIR}/${item}" ]]; then
    rm -rf "${TARGET_DIR:?}/${item}"
    cp -R "${SRC_DIR}/${item}" "${TARGET_DIR}/${item}"
  fi
done
chmod +x "${TARGET_DIR}/scripts/article-studio-mcp.sh"

if command -v agy >/dev/null 2>&1; then
  agy plugin enable article-studio >/dev/null 2>&1 || true
fi

echo "✅ Article Studio 已安装到 ${TARGET_DIR}"
echo "   在 Antigravity 右侧边栏点「+」选择 Article Studio 即可使用。"
