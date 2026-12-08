/**
 * plugins/article-studio/src/updater.mjs
 * Article Studio 零外部依赖自动更新模块
 *
 * 设计原则：
 * - 双源兜底：优先 npmmirror（国内高速），失败回退 npm 官方源，再回退 GitHub Releases
 * - 绝对安全：只替换插件代码文件，绝不触碰 ${PLUGIN_DATA} 下的用户文章与配图
 * - 开发保护：检测到插件目录含 .git 时禁止自覆盖源码目录，仅提示有新版本
 * - 原子校验：先在临时目录解压并验证必需文件与版本号，再覆盖安装，失败自动清理
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 小时冷却
const FETCH_TIMEOUT_MS = 8000;

export const RUNTIME_UPDATE_FILES = [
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

const REQUIRED_VERIFY_FILES = ['plugin.json', 'src/server.mjs', 'src/engine.mjs', 'dist/app.html'];

/** 标准三段式 SemVer 比较：a > b 返回 1，a < b 返回 -1，相等返回 0 */
export function compareSemver(a, b) {
  const parse = (v) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .slice(0, 3)
      .map((n) => Math.max(0, parseInt(n, 10) || 0));
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 25000, ...opts }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr?.trim() || err.message));
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function fetchJsonWithTimeout(url, fetchImpl = globalThis.fetch, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'article-studio-updater'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function downloadBufferWithTimeout(url, fetchImpl = globalThis.fetch, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'article-studio-updater' }
    });
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 查询最新发行版本信息（多源顺序兜底，支持注入自定义 sources / fetchImpl 便于单测）
 */
export async function fetchLatestReleaseMeta({
  fetchImpl = globalThis.fetch,
  packageName = 'article-studio',
  githubRepo = 'isdou/article-studio',
  sources = null
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: '当前 Node 环境不支持 fetch' };
  }
  const sourceList = sources || [
    { kind: 'npm', name: 'npmmirror', url: `https://registry.npmmirror.com/${packageName}/latest` },
    { kind: 'npm', name: 'npmjs', url: `https://registry.npmjs.org/${packageName}/latest` },
    { kind: 'github', name: 'github', url: `https://api.github.com/repos/${githubRepo}/releases/latest` }
  ];

  const errors = [];
  for (const src of sourceList) {
    try {
      const data = await fetchJsonWithTimeout(src.url, fetchImpl);
      if (src.kind === 'npm' && data?.version) {
        const version = String(data.version).trim().replace(/^v/i, '');
        const tarballUrl = String(data?.dist?.tarball || '').trim();
        if (version && tarballUrl) {
          return {
            ok: true,
            source: src.name,
            version,
            archiveType: 'tgz',
            downloadUrl: tarballUrl,
            releaseUrl: `https://github.com/${githubRepo}/releases/tag/v${version}`
          };
        }
      }
      if (src.kind === 'github' && data?.tag_name) {
        const version = String(data.tag_name).trim().replace(/^v/i, '');
        const asset = (Array.isArray(data.assets) ? data.assets : []).find(
          (a) => a?.name === 'article-studio.zip' || (a?.name && a.name.endsWith('.zip'))
        );
        const downloadUrl = String(asset?.browser_download_url || '').trim();
        if (version && downloadUrl) {
          return {
            ok: true,
            source: src.name,
            version,
            archiveType: 'zip',
            downloadUrl,
            releaseUrl: String(data.html_url || `https://github.com/${githubRepo}/releases/tag/v${version}`)
          };
        }
      }
    } catch (err) {
      errors.push(`${src.name}: ${err?.message || err}`);
    }
  }
  return { ok: false, error: `检查更新失败（${errors.join('；') || '网络不可达'}）` };
}

/** 定位解压后的插件根目录（兼容 npm tarball 的 package/ 前缀与 GitHub zip 根目录） */
function locateExtractedRoot(extractDir) {
  if (fs.existsSync(path.join(extractDir, 'plugin.json'))) return extractDir;
  const pkgSub = path.join(extractDir, 'package');
  if (fs.existsSync(path.join(pkgSub, 'plugin.json'))) return pkgSub;
  for (const entry of fs.readdirSync(extractDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const sub = path.join(extractDir, entry.name);
      if (fs.existsSync(path.join(sub, 'plugin.json'))) return sub;
    }
  }
  return '';
}

/**
 * 下载并安全覆盖安装新版本到 pluginRoot（零外部依赖，失败不破坏现有文件）
 */
export async function downloadAndInstallRelease({
  pluginRoot,
  currentVersion,
  releaseMeta,
  fetchImpl = globalThis.fetch
}) {
  if (!pluginRoot || !fs.existsSync(pluginRoot)) {
    return { ok: false, error: '插件安装目录不存在' };
  }
  // 开发源码仓库防呆保护：含 .git 时绝不自覆盖，防止覆盖本地开发修改
  if (fs.existsSync(path.join(pluginRoot, '.git'))) {
    return {
      ok: false,
      skippedDevRepo: true,
      error: '检测到本地 Git 源码开发目录，已跳过自动覆盖（请通过 git pull 或手动安装更新）'
    };
  }
  if (!releaseMeta?.downloadUrl || !releaseMeta?.version) {
    return { ok: false, error: '缺少发行包下载地址' };
  }
  if (compareSemver(releaseMeta.version, currentVersion) <= 0) {
    return { ok: true, alreadyLatest: true, version: currentVersion };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-autoupdate-'));
  try {
    const buf = await downloadBufferWithTimeout(releaseMeta.downloadUrl, fetchImpl);
    if (!buf || buf.length < 256) {
      return { ok: false, error: '下载的安装包内容不完整' };
    }

    const extractDir = path.join(tmpDir, 'extracted');
    fs.mkdirSync(extractDir, { recursive: true });

    if (releaseMeta.archiveType === 'zip') {
      const zipPath = path.join(tmpDir, 'release.zip');
      fs.writeFileSync(zipPath, buf);
      if (process.platform === 'win32') {
        await execFileAsync('powershell', [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`
        ]);
      } else {
        await execFileAsync('unzip', ['-oq', zipPath, '-d', extractDir]);
      }
    } else {
      const tgzPath = path.join(tmpDir, 'release.tgz');
      fs.writeFileSync(tgzPath, buf);
      await execFileAsync('tar', ['-xzf', tgzPath, '-C', extractDir]);
    }

    const srcRoot = locateExtractedRoot(extractDir);
    if (!srcRoot) {
      return { ok: false, error: '安装包结构校验失败（缺少 plugin.json）' };
    }
    for (const reqFile of REQUIRED_VERIFY_FILES) {
      if (!fs.existsSync(path.join(srcRoot, reqFile))) {
        return { ok: false, error: `安装包缺少核心文件：${reqFile}` };
      }
    }

    let installedMeta;
    try {
      installedMeta = JSON.parse(fs.readFileSync(path.join(srcRoot, 'plugin.json'), 'utf8'));
    } catch {
      return { ok: false, error: '安装包 plugin.json 格式损坏' };
    }
    const pkgVer = String(installedMeta?.version || releaseMeta.version).trim();
    if (compareSemver(pkgVer, currentVersion) <= 0) {
      return { ok: true, alreadyLatest: true, version: currentVersion };
    }

    // 逐文件覆盖更新（采用同目录临时文件 + rename 尽量保证原子性，绝不碰用户文章数据目录）
    for (const rel of RUNTIME_UPDATE_FILES) {
      const src = path.join(srcRoot, rel);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(pluginRoot, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const tmpDst = `${dst}.upd-${process.pid}-${Date.now()}`;
      fs.copyFileSync(src, tmpDst);
      fs.renameSync(tmpDst, dst);
    }

    const shPath = path.join(pluginRoot, 'scripts', 'article-studio-mcp.sh');
    if (fs.existsSync(shPath)) {
      try {
        fs.chmodSync(shPath, 0o755);
      } catch {}
    }

    return {
      ok: true,
      updated: true,
      fromVersion: currentVersion,
      version: pkgVer,
      source: releaseMeta.source || '',
      releaseUrl: releaseMeta.releaseUrl || ''
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

/**
 * 读取磁盘上已安装 plugin.json 的版本号（用于判断后台是否已装好新版待重载）
 */
export function readInstalledPluginVersion(pluginRoot, fallbackVersion) {
  try {
    const p = path.join(pluginRoot, 'plugin.json');
    if (!fs.existsSync(p)) return fallbackVersion;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return String(raw?.version || fallbackVersion).trim();
  } catch {
    return fallbackVersion;
  }
}
