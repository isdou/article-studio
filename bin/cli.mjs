#!/usr/bin/env node
/**
 * article-studio CLI — 通过 `npx -y article-studio` 独立安装 / 更新 / 卸载 Antigravity 插件
 * 无需安装任何主题，零外部依赖，跨平台独立运行。
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(__dirname, '..');
const TARGET_DIR = join(homedir(), '.gemini', 'config', 'plugins', 'article-studio');

const RUNTIME_FILES = [
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'assets/logo.svg',
  'skills/article-studio/SKILL.md',
  'rules/AGENTS.md',
  'scripts/article-studio-mcp.sh',
  'src/server.mjs',
  'src/engine.mjs',
  'src/updater.mjs',
  'src/hook.mjs',
  'dist/app.html',
  'README.md',
  'LICENSE'
];

// 升级时同步清理历史上可能残留的旧托管标记
const OBSOLETE_PATHS = ['.isdou-theme-managed.json'];

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const cmd = args.find((a) => !a.startsWith('-')) || 'install';

function readVersion() {
  try {
    const meta = JSON.parse(readFileSync(join(PKG_ROOT, 'plugin.json'), 'utf8'));
    return meta.version || '3.7.0';
  } catch {
    return '3.7.0';
  }
}

function safeLstat(targetPath) {
  try {
    return lstatSync(targetPath);
  } catch {
    return null;
  }
}

if (hasFlag('-h') || hasFlag('--help') || cmd === 'help') {
  console.log(`Article Studio v${readVersion()} — Standalone Antigravity Plugin Installer

Usage:
  npx -y article-studio             安装或更新 Article Studio 到 Antigravity
  npx -y article-studio install     同上（传 --force 可覆盖本地开发软链）
  npx -y article-studio uninstall   从 Antigravity 移除 Article Studio
  npx -y article-studio --version   查看版本号`);
  process.exit(0);
}

if (hasFlag('-v') || hasFlag('--version') || cmd === 'version') {
  console.log(readVersion());
  process.exit(0);
}

const targetStat = safeLstat(TARGET_DIR);

if (cmd === 'uninstall') {
  if (targetStat) {
    rmSync(TARGET_DIR, { recursive: true, force: true });
    console.log(`✅ 已移除 ${TARGET_DIR}`);
  } else {
    console.log('未检测到已安装的 Article Studio。');
  }
  process.exit(0);
}

// 兼容正常软链与悬空软链（existsSync 对悬空软链会返回 false，必须先用 lstatSync 检测）
if (targetStat?.isSymbolicLink()) {
  if (!hasFlag('--force')) {
    console.log(`⚠️ 检测到 ${TARGET_DIR} 为本地开发软链，已跳过覆盖（如需强制覆盖请加 --force）。`);
    process.exit(0);
  }
  rmSync(TARGET_DIR, { recursive: true, force: true });
} else if (targetStat && !targetStat.isDirectory()) {
  rmSync(TARGET_DIR, { force: true });
}

const version = readVersion();
console.log(`>>> 正在安装 Article Studio v${version} 到 ${TARGET_DIR} ...`);
mkdirSync(TARGET_DIR, { recursive: true });

for (const stale of OBSOLETE_PATHS) {
  const p = join(TARGET_DIR, stale);
  if (safeLstat(p)) {
    try {
      rmSync(p, { recursive: true, force: true });
    } catch {}
  }
}

for (const rel of RUNTIME_FILES) {
  const src = join(PKG_ROOT, rel);
  if (!existsSync(src)) continue;
  const dst = join(TARGET_DIR, rel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { force: true });
}

if (process.platform !== 'win32') {
  try {
    chmodSync(join(TARGET_DIR, 'scripts', 'article-studio-mcp.sh'), 0o755);
  } catch {}
}

// 如本机已安装 agy CLI，尝试自动触发启用激活（跨平台使用 path.delimiter 与 shell）
const isWin = process.platform === 'win32';
const extraBins = isWin
  ? [join(homedir(), '.local', 'bin')]
  : ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin')];
const env = {
  ...process.env,
  PATH: [...extraBins, process.env.PATH || ''].filter(Boolean).join(delimiter)
};
const agyCheck = spawnSync(isWin ? 'where' : 'which', ['agy'], { env, stdio: 'ignore', shell: isWin });
if (agyCheck.status === 0) {
  spawnSync('agy', ['plugin', 'enable', 'article-studio'], { env, stdio: 'ignore', shell: isWin });
}

console.log(`
✅ Article Studio v${version} 安装完成！

打开方式：
  1. 在 Google Antigravity 右侧边栏点「+」→ 选择「Article Studio」（推荐，自动联动左侧主对话）
  2. 或在任意对话中直接说：「打开 Article Studio」
  3. 如菜单未立即刷出，在 Plugins 列表刷新/重连一次 article-studio 即可
`);
