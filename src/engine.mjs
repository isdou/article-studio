/**
 * plugins/article-studio/src/engine.mjs — Article Studio v2.1.0 核心引擎（左聊右画布 · 零外部依赖）
 *
 * v2.1.0 架构加固：
 * - 存储三层分离：轻量 index.json（O(1) 秒读列表）+ articles/<id>.json + assets/<sha256>.<ext>（内容寻址去重）
 * - patch_article 局部精准改稿引擎：输出 Token 直降 70%+，并生成 lastDiffs 供前端原地微 Diff 验收
 * - 安全边界加固：图片路径严格校验白名单扩展名 + 文件头魔数 + 5MB 上限 + 禁用敏感路径；saveToDisk 限制文本扩展名
 * - 完整双语管理：持久化 EN 手工编辑、独立版本记录、基于 sourceHash 的双语漂移检测（enStale）
 * - 跨平台路径：使用 fileURLToPath 替代 URL.pathname，自动拦截未展开的 ${PLUGIN_DATA}，自动兼容旧目录迁移
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  UPDATE_CHECK_INTERVAL_MS,
  compareSemver,
  fetchLatestReleaseMeta,
  downloadAndInstallRelease,
  readInstalledPluginVersion
} from './updater.mjs';

const ENGINE_PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SERVER_VERSION = '3.7.0';

/**
 * 零依赖行级三方合并（基于 LCS 抽取相对 base 的变更块 Hunks）
 * - AI 修改第 2 段、用户同时手改第 8 段 -> 变更区间不重叠，100% 自动无冲突合并
 * - 双方同时修改了重叠行且内容不一致 -> 返回 { ok: false, conflict: true }，交给前端冲突弹窗决策
 */
export function threeWayMergeLines(baseText, localText, remoteText) {
  const baseStr = String(baseText ?? '');
  const localStr = String(localText ?? '');
  const remoteStr = String(remoteText ?? '');

  if (localStr === remoteStr) return { ok: true, merged: localStr, autoMerged: false, conflict: false, conflictCount: 0 };
  if (baseStr === localStr) return { ok: true, merged: remoteStr, autoMerged: false, conflict: false, conflictCount: 0 };
  if (baseStr === remoteStr) return { ok: true, merged: localStr, autoMerged: false, conflict: false, conflictCount: 0 };

  const baseLines = baseStr.split('\n');
  const localLines = localStr.split('\n');
  const remoteLines = remoteStr.split('\n');

  if (baseLines.length * Math.max(localLines.length, remoteLines.length) > 600000) {
    return { ok: false, merged: '', autoMerged: false, conflict: true, conflictCount: 1 };
  }

  function extractHunks(src, dst) {
    const m = src.length;
    const n = dst.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = src[i] === dst[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const matches = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (src[i] === dst[j]) {
        matches.push([i, j]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }
    matches.push([m, n]);

    const hunks = [];
    let prevSrc = 0;
    let prevDst = 0;
    for (const [si, di] of matches) {
      if (si > prevSrc || di > prevDst) {
        hunks.push({ baseStart: prevSrc, baseEnd: si, lines: dst.slice(prevDst, di) });
      }
      prevSrc = si + 1;
      prevDst = di + 1;
    }
    return hunks;
  }

  const hLocal = extractHunks(baseLines, localLines);
  const hRemote = extractHunks(baseLines, remoteLines);

  const out = [];
  let cursor = 0;
  let li = 0;
  let ri = 0;
  let conflicts = 0;

  while (li < hLocal.length || ri < hRemote.length) {
    const a = hLocal[li];
    const b = hRemote[ri];

    if (a && (!b || a.baseEnd < b.baseStart || (a.baseEnd === b.baseStart && (a.baseStart < a.baseEnd || b.baseStart < b.baseEnd)))) {
      if (a.baseStart > cursor) out.push(...baseLines.slice(cursor, a.baseStart));
      out.push(...a.lines);
      cursor = a.baseEnd;
      li++;
      continue;
    }
    if (b && (!a || b.baseEnd < a.baseStart || (b.baseEnd === a.baseStart && (b.baseStart < b.baseEnd || a.baseStart < a.baseEnd)))) {
      if (b.baseStart > cursor) out.push(...baseLines.slice(cursor, b.baseStart));
      out.push(...b.lines);
      cursor = b.baseEnd;
      ri++;
      continue;
    }

    if (a.baseStart === b.baseStart && a.baseEnd === b.baseEnd && a.lines.join('\n') === b.lines.join('\n')) {
      if (a.baseStart > cursor) out.push(...baseLines.slice(cursor, a.baseStart));
      out.push(...a.lines);
      cursor = a.baseEnd;
      li++;
      ri++;
      continue;
    }
    conflicts++;
    break;
  }

  if (conflicts > 0) {
    return { ok: false, merged: '', autoMerged: false, conflict: true, conflictCount: conflicts };
  }
  if (cursor < baseLines.length) out.push(...baseLines.slice(cursor));
  return { ok: true, merged: out.join('\n'), autoMerged: true, conflict: false, conflictCount: 0 };
}

/**
 * 盘古之白：在中日韩汉字与英文/数字之间自动插入 1 个半角空格
 * 严格跳过代码围栏、行内代码与 URL/asset 链接，避免破坏代码与链接。
 */
export function applyPanguSpacing(markdown) {
  const CJK = '\\u4e00-\\u9fff\\u3400-\\u4dbf';
  const ANS = 'A-Za-z0-9';
  const reLeft = new RegExp(`([${CJK}])([${ANS}])`, 'g');
  const reRight = new RegExp(`([${ANS}])([${CJK}])`, 'g');

  function formatLineSegment(seg) {
    // 保护行内代码与 Markdown 链接目标 (...://...)
    const parts = seg.split(/(`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/\S+|asset:\/\/\S+)/g);
    return parts
      .map((part, idx) => {
        if (idx % 2 === 1) return part;
        return part.replace(reLeft, '$1 $2').replace(reRight, '$1 $2');
      })
      .join('');
  }

  const lines = String(markdown || '').split(/\r?\n/);
  let inFence = false;
  return lines
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return formatLineSegment(line);
    })
    .join('\n');
}

const HOME = os.homedir();
const SKILLS_CACHE_TTL_MS = 60_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 单图 5MB 上限
const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const ALLOWED_TEXT_EXTS = new Set(['.md', '.markdown', '.txt']);
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/;
const IGNORED_PROJECT_IDS = new Set(['scratch', 'default', '__global__']);
const SENSITIVE_PATH_RE = /(?:^|[\\/])(?:\.ssh|\.gnupg|\.aws|\.kube|\.npmrc|\.netrc|\.env(?:\.[^\\/]*)?|id_rsa|id_ed25519|credentials|secrets)(?:$|[\\/])/i;

export function resolveDefaultDataDir(cliDataDir = '') {
  const candidates = [cliDataDir, process.env.ARTICLE_STUDIO_DATA_DIR];
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    // 拦截宿主未展开的 ${PLUGIN_DATA} 占位符，防止写进插件安装目录被升级清空
    if (s && !/\$\{[^}]+\}/.test(s)) {
      return path.resolve(s);
    }
  }
  return path.join(HOME, '.gemini', 'config', 'plugin-data', 'article-studio');
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

function shortHash(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 12);
}

function stripQuotes(s) {
  let out = String(s || '').trim();
  if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'"))) {
    if (out.length >= 2) out = out.slice(1, -1);
  }
  return out;
}

function parseFrontmatter(md) {
  if (!md || !md.startsWith('---')) return { fm: {}, body: md || '' };
  const lines = md.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return { fm: {}, body: md };
  const fm = {};
  let curKey = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (kv && !/^\s/.test(line)) {
      curKey = kv[1];
      let val = kv[2].trim();
      if (val === '>' || val === '>-' || val === '|' || val === '|-') val = '';
      fm[curKey] = stripQuotes(val);
    } else if (curKey && /^\s+/.test(line)) {
      const piece = line.trim();
      if (piece) fm[curKey] = fm[curKey] ? `${fm[curKey]} ${piece}` : piece;
    }
  }
  return { fm, body: lines.slice(end + 1).join('\n') };
}

/**
 * 提取正文首个真实 H1（跳过 YAML frontmatter 与围栏代码块中的 # 注释）
 */
export function extractH1AndBody(rawMarkdown) {
  const raw = String(rawMarkdown || '');
  const { fm, body: afterFm } = parseFrontmatter(raw);
  const lines = afterFm.split(/\r?\n/);
  let inFence = false;
  let h1Index = -1;
  let h1Text = '';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!trimmed) continue;
    const m = trimmed.match(/^#\s+(.+)$/);
    if (m) {
      h1Index = i;
      h1Text = m[1].trim();
    }
    break;
  }

  const title = h1Text || String(fm.title || '').trim();
  if (h1Index >= 0) {
    lines.splice(h1Index, 1);
    while (lines.length > 0 && !lines[0].trim()) lines.shift();
  }
  return { title, body: lines.join('\n').trim() };
}

function classifySkillRole(name, desc) {
  const hay = `${String(name || '').toLowerCase()} ${String(desc || '').toLowerCase()}`;
  const isImage =
    /image|img|photo|poster|card|cover|visual|illustrat|draw|banana|flux|midjourney|dalle|gpt-image|kling|stitch|figma|canvas|diagram|mermaid|infographic|slide|配图|生图|画图|封面|卡片|海报|视觉/.test(
      hay
    );
  const isWriting =
    /write|writing|article|blog|wechat|xiaohongshu|x-|twitter|deai|humaniz|plain-writing|copy|editor|polish|稿|文章|公众号|小红书|写作|去ai|润色|文案/.test(
      hay
    );
  if (isImage && isWriting) return 'both';
  if (isImage) return 'image';
  if (isWriting) return 'writing';
  return 'other';
}

function scanLocalSkills() {
  const roots = [
    { dir: path.join(HOME, '.agents', 'skills'), source: 'agents' },
    { dir: path.join(HOME, '.gemini', 'config', 'skills'), source: 'gemini' },
    { dir: path.join(HOME, '.claude', 'skills'), source: 'claude' },
    { dir: path.join(HOME, '.codex', 'skills'), source: 'codex' }
  ];

  const pluginsDir = path.join(HOME, '.gemini', 'config', 'plugins');
  try {
    if (fs.existsSync(pluginsDir)) {
      for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const pSkills = path.join(pluginsDir, ent.name, 'skills');
        if (fs.existsSync(pSkills)) roots.push({ dir: pSkills, source: `plugin:${ent.name}` });
      }
    }
  } catch {}

  const seen = new Map();
  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.')) continue;
      const skillFile = path.join(root.dir, ent.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      try {
        const raw = fs.readFileSync(skillFile, 'utf8');
        const { fm } = parseFrontmatter(raw);
        const name = String(fm.name || ent.name).trim();
        const desc = String(fm.description || '').trim();
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.set(key, {
          id: name,
          name,
          description: desc.slice(0, 160),
          path: skillFile,
          source: root.source,
          role: classifySkillRole(name, desc)
        });
      } catch {}
    }
  }

  return Array.from(seen.values()).sort((a, b) => {
    const rank = { image: 0, both: 1, writing: 2, other: 3 };
    const diff = (rank[a.role] ?? 9) - (rank[b.role] ?? 9);
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

export function fileUriToLocalPath(uri) {
  const s = String(uri || '').trim();
  if (!s) return '';
  if (!s.startsWith('file://')) return s;
  try {
    return fileURLToPath(s);
  } catch {
    return '';
  }
}

export function scanAntigravityProjects(projectsDir = path.join(HOME, '.gemini', 'config', 'projects')) {
  if (!projectsDir || !fs.existsSync(projectsDir)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  const seenPath = new Set();
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const data = readJsonSafe(path.join(projectsDir, ent.name), null);
    if (!data || !data.id || data.archived) continue;
    const id = String(data.id).trim();
    if (!id || IGNORED_PROJECT_IDS.has(id)) continue;
    let folderPath = '';
    const resources = data?.projectResources?.resources;
    if (Array.isArray(resources)) {
      for (const res of resources) {
        const uri = res?.gitFolder?.folderUri || res?.folder?.folderUri || res?.folderUri || '';
        const local = fileUriToLocalPath(uri);
        if (local && fs.existsSync(local)) {
          folderPath = local;
          break;
        }
      }
    }
    if (!folderPath || seenPath.has(folderPath)) continue;
    seenPath.add(folderPath);
    items.push({
      id,
      name: String(data.name || path.basename(folderPath)).trim(),
      folderPath,
      updatedAt: String(data.updatedAt || '')
    });
  }
  return items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function runOsascript(script, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn('osascript', ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {}
      reject(new Error('选择超时'));
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `exit ${code}`));
    });
  });
}

/**
 * 校验图片二进制头魔数（防止将任意敏感文本伪装为图片读取外泄）
 */
export function detectImageMimeFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return '';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF87a / GIF89a
  if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return 'image/gif';
  }
  // WEBP: RIFF....WEBP
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return '';
}

function mimeToExt(mime) {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/gif') return '.gif';
  return '.png';
}

/**
 * 单次精准/空白容错片段替换（供 applyMarkdownPatches 与 revertDiff 共享）
 */
function replaceSnippetOnce(source, find, replace) {
  const next = String(source || '');
  const target = String(find || '');
  const replacement = String(replace ?? '');
  if (!target) return null;

  if (next.includes(target)) {
    return {
      markdown: next.replace(target, () => replacement),
      before: target,
      after: replacement
    };
  }

  const trimmed = target.trim();
  if (trimmed && next.includes(trimmed)) {
    return {
      markdown: next.replace(trimmed, () => replacement.trim()),
      before: trimmed,
      after: replacement.trim()
    };
  }

  if (trimmed) {
    const tokens = trimmed.split(/\s+/).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (tokens.length > 1) {
      const wsRe = new RegExp(tokens.join('\\s+'));
      const m = next.match(wsRe);
      if (m) {
        return {
          markdown: next.replace(wsRe, () => replacement.trim()),
          before: m[0],
          after: replacement.trim()
        };
      }
    }
  }
  return null;
}

/**
 * 精准局部 Patch 替换（支持精确匹配 + 行尾/连续空白归一化宽松匹配，每条带唯一 diffId 供单条撤回）
 */
export function applyMarkdownPatches(markdown, edits = []) {
  let next = String(markdown || '');
  const appliedDiffs = [];
  const failedEdits = [];

  for (const edit of Array.isArray(edits) ? edits : []) {
    const find = String(edit?.find || '');
    const replace = String(edit?.replace ?? '');
    if (!find) continue;

    const hit = replaceSnippetOnce(next, find, replace);
    if (hit) {
      next = hit.markdown;
      appliedDiffs.push({
        id: `diff_${crypto.randomUUID().slice(0, 8)}`,
        before: hit.before,
        after: hit.after
      });
    } else {
      failedEdits.push({ find: find.slice(0, 180), reason: '未在当前正文中找到精确匹配片段' });
    }
  }

  return { markdown: next, appliedDiffs, failedEdits };
}

export function createArticleStudioEngine({
  dataDir = resolveDefaultDataDir(),
  migrateLegacy,
  pluginRoot = ENGINE_PLUGIN_ROOT,
  fetchImpl = globalThis.fetch,
  updateSources = null,
  enableBackgroundUpdate = !process.env.NODE_TEST_CONTEXT && process.env.ARTICLE_STUDIO_DISABLE_AUTO_UPDATE !== '1'
} = {}) {
  const studioDir = path.resolve(dataDir);
  const resolvedPluginRoot = path.resolve(pluginRoot);
  const defaultPluginDataDir = path.resolve(HOME, '.gemini', 'config', 'plugin-data', 'article-studio');
  const shouldMigrateLegacy = migrateLegacy ?? studioDir === defaultPluginDataDir;
  const configPath = path.join(studioDir, 'config.json');
  const indexPath = path.join(studioDir, 'index.json');
  const liveContextPath = path.join(studioDir, 'live-context.json');
  const articlesDir = path.join(studioDir, 'articles');
  const assetsDir = path.join(studioDir, 'assets');

  let cachedSkills = null;
  let cachedSkillsAt = 0;
  let updateInFlight = null;
  let lastReleaseMeta = null;
  const initialInstalledVer = readInstalledPluginVersion(resolvedPluginRoot, SERVER_VERSION);
  const updateState = {
    currentVersion: SERVER_VERSION,
    installedVersion: initialInstalledVer,
    latestVersion: compareSemver(initialInstalledVer, SERVER_VERSION) > 0 ? initialInstalledVer : '',
    status: compareSemver(initialInstalledVer, SERVER_VERSION) > 0 ? 'updated' : 'idle',
    releaseUrl: '',
    source: '',
    checkedAt: 0,
    error: '',
    isDevRepo: fs.existsSync(path.join(resolvedPluginRoot, '.git'))
  };

  // 一次性温和兼容旧版目录（仅在使用默认插件数据目录且目录为空时，从旧主题路径复制历史文章）
  function migrateLegacyDirIfNeeded() {
    if (!shouldMigrateLegacy) return;
    const legacyDir = path.join(HOME, '.gemini', 'antigravity', 'isdou-theme', 'user', 'article-studio');
    if (path.resolve(legacyDir) === studioDir) return;
    if (fs.existsSync(articlesDir) || !fs.existsSync(path.join(legacyDir, 'articles'))) return;
    try {
      fs.mkdirSync(articlesDir, { recursive: true });
      for (const f of fs.readdirSync(path.join(legacyDir, 'articles'))) {
        if (f.endsWith('.json')) {
          fs.copyFileSync(path.join(legacyDir, 'articles', f), path.join(articlesDir, f));
        }
      }
    } catch {}
  }
  migrateLegacyDirIfNeeded();

  function normalizeSessionId(raw) {
    return String(raw || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 96);
  }

  function resolveSessionId(req = {}) {
    return normalizeSessionId(
      req?.sessionId || req?._meta?.conversationId || req?._meta?.sessionId || ''
    );
  }

  function loadConfig() {
    const raw = readJsonSafe(configPath, {});
    const activeArticleBySession = {};
    if (raw?.activeArticleBySession && typeof raw.activeArticleBySession === 'object') {
      for (const [k, v] of Object.entries(raw.activeArticleBySession)) {
        const sk = normalizeSessionId(k);
        const sv = String(v || '').trim();
        if (sk && sv) activeArticleBySession[sk] = sv;
      }
    }
    const sessions = {};
    if (raw?.sessions && typeof raw.sessions === 'object') {
      for (const [k, v] of Object.entries(raw.sessions)) {
        const sk = normalizeSessionId(k);
        if (sk && v && typeof v === 'object') {
          sessions[sk] = {
            id: sk,
            title: String(v.title || '').trim().slice(0, 80),
            updatedAt: Number(v.updatedAt) || 0
          };
        }
      }
    }
    return {
      onboardingCompleted: Boolean(raw?.onboardingCompleted),
      defaultImageSkillId: String(raw?.defaultImageSkillId || '').trim(),
      activeArticleId: String(raw?.activeArticleId || '').trim(),
      autoUpdate: raw?.autoUpdate !== false,
      lastUpdateCheckAt: Number(raw?.lastUpdateCheckAt) || 0,
      activeArticleBySession,
      sessions
    };
  }

  function saveConfig(next) {
    writeJsonAtomic(configPath, next);
  }

  function getUpdateSnapshot(cfg = loadConfig()) {
    const installedVer = readInstalledPluginVersion(resolvedPluginRoot, SERVER_VERSION);
    updateState.installedVersion = installedVer;
    if (compareSemver(installedVer, SERVER_VERSION) > 0 && updateState.status !== 'updating') {
      updateState.status = 'updated';
      if (!updateState.latestVersion || compareSemver(installedVer, updateState.latestVersion) > 0) {
        updateState.latestVersion = installedVer;
      }
    }
    return {
      ...updateState,
      autoUpdate: cfg.autoUpdate !== false,
      checkedAt: updateState.checkedAt || cfg.lastUpdateCheckAt || 0
    };
  }

  async function runUpdateCheck({ force = false, autoInstall = null } = {}) {
    if (updateInFlight) return updateInFlight;
    updateInFlight = (async () => {
      const cfg = loadConfig();
      const now = Date.now();
      const effectiveAuto = autoInstall === null ? cfg.autoUpdate !== false : Boolean(autoInstall);
      const baseVer = readInstalledPluginVersion(resolvedPluginRoot, SERVER_VERSION);

      if (!force && cfg.lastUpdateCheckAt && now - cfg.lastUpdateCheckAt < UPDATE_CHECK_INTERVAL_MS) {
        return { ok: true, skippedThrottle: true, updateInfo: getUpdateSnapshot(cfg) };
      }

      updateState.status = 'checking';
      updateState.error = '';

      const meta = await fetchLatestReleaseMeta({ fetchImpl, sources: updateSources });
      cfg.lastUpdateCheckAt = Date.now();
      saveConfig(cfg);
      updateState.checkedAt = cfg.lastUpdateCheckAt;

      if (!meta.ok) {
        updateState.status = compareSemver(baseVer, SERVER_VERSION) > 0 ? 'updated' : 'error';
        updateState.error = meta.error || '检查更新失败';
        return { ok: false, error: updateState.error, updateInfo: getUpdateSnapshot(cfg) };
      }

      lastReleaseMeta = meta;
      updateState.latestVersion = meta.version;
      updateState.releaseUrl = meta.releaseUrl || '';
      updateState.source = meta.source || '';

      if (compareSemver(meta.version, baseVer) <= 0) {
        updateState.status = compareSemver(baseVer, SERVER_VERSION) > 0 ? 'updated' : 'up-to-date';
        updateState.error = '';
        return { ok: true, hasUpdate: false, updateInfo: getUpdateSnapshot(cfg) };
      }

      // 发现更高版本：若开启自动更新且非 .git 开发仓库，后台直接静默下载校验安装
      if (effectiveAuto && !updateState.isDevRepo) {
        updateState.status = 'updating';
        const res = await downloadAndInstallRelease({
          pluginRoot: resolvedPluginRoot,
          currentVersion: baseVer,
          releaseMeta: meta,
          fetchImpl
        });
        if (res.ok && res.updated) {
          updateState.installedVersion = res.version;
          updateState.status = 'updated';
          updateState.error = '';
          return { ok: true, hasUpdate: true, updated: true, updateInfo: getUpdateSnapshot(cfg) };
        }
        updateState.status = 'available';
        updateState.error = res.error || '自动安装失败，请点击手动重试';
        return { ok: false, hasUpdate: true, error: updateState.error, updateInfo: getUpdateSnapshot(cfg) };
      }

      updateState.status = 'available';
      updateState.error = '';
      return { ok: true, hasUpdate: true, updated: false, updateInfo: getUpdateSnapshot(cfg) };
    })().finally(() => {
      updateInFlight = null;
    });
    return updateInFlight;
  }

  async function runApplyUpdate() {
    const cfg = loadConfig();
    const baseVer = readInstalledPluginVersion(resolvedPluginRoot, SERVER_VERSION);
    let meta = lastReleaseMeta;
    if (!meta || !meta.downloadUrl) {
      const checked = await fetchLatestReleaseMeta({ fetchImpl, sources: updateSources });
      if (!checked.ok) {
        updateState.status = 'error';
        updateState.error = checked.error || '获取更新包失败';
        return { ok: false, error: updateState.error, updateInfo: getUpdateSnapshot(cfg) };
      }
      meta = checked;
      lastReleaseMeta = meta;
      updateState.latestVersion = meta.version;
      updateState.releaseUrl = meta.releaseUrl || '';
      updateState.source = meta.source || '';
    }
    if (compareSemver(meta.version, baseVer) <= 0) {
      updateState.status = compareSemver(baseVer, SERVER_VERSION) > 0 ? 'updated' : 'up-to-date';
      return { ok: true, alreadyLatest: true, updateInfo: getUpdateSnapshot(cfg) };
    }
    updateState.status = 'updating';
    const res = await downloadAndInstallRelease({
      pluginRoot: resolvedPluginRoot,
      currentVersion: baseVer,
      releaseMeta: meta,
      fetchImpl
    });
    if (res.ok && res.updated) {
      updateState.installedVersion = res.version;
      updateState.status = 'updated';
      updateState.error = '';
      return { ok: true, updated: true, version: res.version, updateInfo: getUpdateSnapshot(cfg) };
    }
    updateState.status = res.skippedDevRepo ? 'available' : 'error';
    updateState.error = res.error || '安装更新失败';
    return { ok: false, error: updateState.error, skippedDevRepo: Boolean(res.skippedDevRepo), updateInfo: getUpdateSnapshot(cfg) };
  }

  function scheduleBackgroundUpdateCheck() {
    if (!enableBackgroundUpdate) return;
    const cfg = loadConfig();
    if (cfg.autoUpdate === false) return;
    const now = Date.now();
    if (cfg.lastUpdateCheckAt && now - cfg.lastUpdateCheckAt < UPDATE_CHECK_INTERVAL_MS) return;
    void runUpdateCheck({ force: false, autoInstall: true }).catch(() => {});
  }

  function resolveTargetArticleId(req, cfg) {
    const explicit = String(req?.articleId || '').trim();
    if (explicit) return explicit;
    const sid = resolveSessionId(req);
    if (sid) return String(cfg.activeArticleBySession?.[sid] || '').trim();
    return String(cfg.activeArticleId || '').trim();
  }

  function bindSessionActive(cfg, sessionId, articleId, sessionTitle = '') {
    const sid = normalizeSessionId(sessionId);
    if (articleId) cfg.activeArticleId = articleId;
    if (sid) {
      if (articleId) cfg.activeArticleBySession[sid] = articleId;
      const prev = cfg.sessions[sid] || { id: sid, title: '', updatedAt: 0 };
      const cleanTitle = String(sessionTitle || '').trim().slice(0, 80);
      cfg.sessions[sid] = {
        id: sid,
        title: cleanTitle || prev.title || '对话文件夹',
        updatedAt: Date.now()
      };
    }
  }

  function listSessions(cfg = loadConfig(), articles = listArticles()) {
    const map = new Map();
    for (const s of Object.values(cfg.sessions || {})) {
      if (s?.id) map.set(s.id, { id: s.id, title: s.title || '对话文件夹', updatedAt: s.updatedAt || 0, count: 0 });
    }
    for (const a of articles) {
      if (a.sessionId) {
        const cur = map.get(a.sessionId) || {
          id: a.sessionId,
          title: a.sessionTitle || a.title || '对话文件夹',
          updatedAt: a.updatedAt || 0,
          count: 0
        };
        cur.count += 1;
        cur.updatedAt = Math.max(cur.updatedAt, a.updatedAt || 0);
        if ((!cur.title || cur.title === '对话文件夹') && (a.sessionTitle || a.title)) {
          cur.title = String(a.sessionTitle || a.title).slice(0, 80);
        }
        map.set(a.sessionId, cur);
      }
    }
    return [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function sanitizeAnnotationList(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((a) => a && typeof a === 'object' && typeof a.quote === 'string' && a.quote.trim())
      .slice(0, 80)
      .map((a) => ({
        id: String(a.id || `ann_${Date.now()}_${crypto.randomUUID().slice(0, 4)}`),
        quote: String(a.quote || '').slice(0, 600),
        prefix: String(a.prefix || '').slice(0, 80),
        suffix: String(a.suffix || '').slice(0, 80),
        comment: String(a.comment || '').slice(0, 1200),
        failed: Boolean(a.failed),
        failReason: String(a.failReason || '').slice(0, 240)
      }));
  }

  function sanitizeAnnotationsByLang(raw, fallback = null) {
    const base = fallback && typeof fallback === 'object' ? fallback : { default: [], en: [] };
    if (!raw || typeof raw !== 'object') {
      return {
        default: sanitizeAnnotationList(base.default),
        en: sanitizeAnnotationList(base.en)
      };
    }
    return {
      default: sanitizeAnnotationList(raw.default ?? base.default),
      en: sanitizeAnnotationList(raw.en ?? base.en)
    };
  }

  function sanitizeReadPositions(raw, fallback = null) {
    const out = Object.assign({}, fallback && typeof fallback === 'object' ? fallback : {});
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if ((k === 'default' || k === 'en' || k === 'zh') && Number.isFinite(Number(v)) && Number(v) >= 0) {
          out[k] = Math.round(Number(v));
        }
      }
    }
    return out;
  }

  function trimVersionsWithProtection(versions, finalizedVersion = null, maxKeep = 20) {
    if (!Array.isArray(versions) || versions.length <= maxKeep) return versions;
    const kept = [...versions];
    while (kept.length > maxKeep) {
      // 优先移除最早的非定稿普通版本，保护定稿里程碑不被滚动挤出
      const dropIdx = kept.findIndex((v) => !finalizedVersion || Number(v?.v) !== Number(finalizedVersion));
      if (dropIdx === -1) break;
      kept.splice(dropIdx, 1);
    }
    return kept;
  }

  /** 将图片落盘为内容寻址文件 assets/<sha256>.<ext>，避免文章 JSON 膨胀 */
  function storeImageBuffer(buf, label = '') {
    if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_IMAGE_BYTES) return null;
    const mime = detectImageMimeFromBuffer(buf);
    if (!mime) return null;
    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
    const ext = mimeToExt(mime);
    const assetFile = `${hash}${ext}`;
    fs.mkdirSync(assetsDir, { recursive: true });
    const full = path.join(assetsDir, assetFile);
    if (!fs.existsSync(full)) fs.writeFileSync(full, buf);
    return {
      id: `img_${hash.slice(0, 12)}`,
      label: String(label || assetFile).slice(0, 80),
      assetFile,
      mime
    };
  }

  function ingestSafeImageInput(item, idx = 0) {
    if (typeof item === 'string') {
      const s = item.trim();
      const dm = s.match(DATA_IMAGE_RE);
      if (dm) {
        const buf = Buffer.from(dm[2], 'base64');
        return storeImageBuffer(buf, `配图 ${idx + 1}`);
      }
      // 本地文件路径：严格校验敏感路径 + 白名单扩展名 + 魔数 + 大小
      if (!s || SENSITIVE_PATH_RE.test(s)) return null;
      const ext = path.extname(s).toLowerCase();
      if (!ALLOWED_IMAGE_EXTS.has(ext) || !fs.existsSync(s)) return null;
      try {
        const st = fs.statSync(s);
        if (!st.isFile() || st.size <= 0 || st.size > MAX_IMAGE_BYTES) return null;
        return storeImageBuffer(fs.readFileSync(s), path.basename(s));
      } catch {
        return null;
      }
    }
    if (item && typeof item === 'object') {
      if (item.assetFile && /^[a-f0-9]+\.(png|jpg|webp|gif)$/i.test(String(item.assetFile))) {
        const full = path.join(assetsDir, String(item.assetFile));
        if (fs.existsSync(full)) {
          return {
            id: String(item.id || `img_${idx}`),
            label: String(item.label || item.assetFile).slice(0, 80),
            assetFile: String(item.assetFile),
            mime: String(item.mime || 'image/png')
          };
        }
      }
      if (typeof item.dataUrl === 'string') {
        const dm = item.dataUrl.trim().match(DATA_IMAGE_RE);
        if (dm) return storeImageBuffer(Buffer.from(dm[2], 'base64'), item.label || `配图 ${idx + 1}`);
      }
      if (typeof item.filePath === 'string' || typeof item.path === 'string') {
        return ingestSafeImageInput(item.filePath || item.path, idx);
      }
    }
    return null;
  }

  function normalizeAndStoreImages(rawImages) {
    if (!Array.isArray(rawImages)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < rawImages.length; i++) {
      const stored = ingestSafeImageInput(rawImages[i], i);
      if (stored && !seen.has(stored.assetFile)) {
        seen.add(stored.assetFile);
        out.push(stored);
      }
      if (out.length >= 12) break;
    }
    return out;
  }

  /** 按需为单篇文章的资产引用注入安全 dataUrl，供前端展示 */
  function hydrateArticleForClient(doc) {
    if (!doc) return null;
    const images = (Array.isArray(doc.images) ? doc.images : [])
      .map((im) => {
        if (im?.assetFile && /^[a-f0-9]+\.(png|jpg|webp|gif)$/i.test(String(im.assetFile))) {
          const full = path.join(assetsDir, String(im.assetFile));
          if (!fs.existsSync(full)) return null;
          try {
            const buf = fs.readFileSync(full);
            const mime = detectImageMimeFromBuffer(buf);
            if (!mime) return null;
            return { id: im.id, label: im.label, assetFile: im.assetFile, mime, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
          } catch {
            return null;
          }
        }
        // 兼容旧版内联 dataUrl（仅放行合法安全格式）
        if (typeof im?.dataUrl === 'string' && DATA_IMAGE_RE.test(im.dataUrl.trim())) {
          return { id: im.id || 'img', label: im.label || '配图', dataUrl: im.dataUrl.trim() };
        }
        return null;
      })
      .filter(Boolean);

    const curHash = shortHash(doc.markdown || '');
    const translations = {};
    for (const [k, v] of Object.entries(doc.translations || {})) {
      if (v && typeof v === 'object' && typeof v.markdown === 'string') {
        translations[k] = {
          title: String(v.title || ''),
          markdown: String(v.markdown || ''),
          sourceHash: String(v.sourceHash || ''),
          stale: Boolean(v.sourceHash && v.sourceHash !== curHash),
          updatedAt: v.updatedAt || 0
        };
      }
    }

    const activeMd = doc.activeLang === 'en' && translations.en?.markdown ? translations.en.markdown : doc.markdown || '';
    const activeHash = shortHash(activeMd);
    const channels = {};
    for (const [ch, val] of Object.entries(doc.channels || {})) {
      if (val && typeof val === 'object') {
        channels[ch] = {
          ...val,
          stale: Boolean(val.sourceHash && val.sourceHash !== activeHash)
        };
      }
    }

    const lastDiffs = (Array.isArray(doc.lastDiffs) ? doc.lastDiffs : []).map((d, idx) => ({
      id: String(d?.id || `diff_legacy_${idx}`),
      before: String(d?.before || ''),
      after: String(d?.after || '')
    }));

    const annotationsByLang = sanitizeAnnotationsByLang(doc.annotationsByLang);
    const readPositions = sanitizeReadPositions(doc.readPositions);

      return {
        ...doc,
        revision: Number(doc.revision || 1),
        sessionId: normalizeSessionId(doc.sessionId || ''),
        sessionTitle: String(doc.sessionTitle || '').trim(),
        finalizedVersion: doc.finalizedVersion ? Number(doc.finalizedVersion) : null,
        docTheme: String(doc.docTheme || '').trim(),
        annotationsByLang,
        annSummaryPrompt: String(doc.annSummaryPrompt || ''),
        readPositions,
        lastPatchMeta: doc.lastPatchMeta && typeof doc.lastPatchMeta === 'object' ? doc.lastPatchMeta : null,
        images,
        translations,
        channels,
        lastDiffs
      };
  }

  function makeIndexEntry(doc) {
    const anns = sanitizeAnnotationsByLang(doc.annotationsByLang);
    const pendingAnnCount = anns.default.length + anns.en.length;
    return {
      id: doc.id,
      title: doc.title || '未命名文章',
      sessionId: normalizeSessionId(doc.sessionId || ''),
      sessionTitle: String(doc.sessionTitle || '').trim(),
      updatedAt: doc.updatedAt || 0,
      wordCount: String(doc.markdown || '').replace(/\s+/g, '').length,
      imageCount: Array.isArray(doc.images) ? doc.images.length : 0,
      versionCount: Array.isArray(doc.versions) ? doc.versions.length : 1,
      latestVersion: Array.isArray(doc.versions) && doc.versions.length ? Number(doc.versions[doc.versions.length - 1]?.v || 1) : 1,
      finalizedVersion: doc.finalizedVersion ? Number(doc.finalizedVersion) : null,
      pendingAnnCount,
      hasEn: Boolean(doc.translations?.en?.markdown)
    };
  }

  function rebuildIndex() {
    if (!fs.existsSync(articlesDir)) {
      writeJsonAtomic(indexPath, { items: [] });
      return [];
    }
    const items = [];
    for (const f of fs.readdirSync(articlesDir)) {
      if (!f.endsWith('.json')) continue;
      const doc = readJsonSafe(path.join(articlesDir, f), null);
      if (doc && doc.id) items.push(makeIndexEntry(doc));
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    writeJsonAtomic(indexPath, { items });
    return items;
  }

  function listArticles() {
    const cached = readJsonSafe(indexPath, null);
    if (cached && Array.isArray(cached.items)) {
      return cached.items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    return rebuildIndex();
  }

  function updateIndexWithDoc(doc) {
    const items = listArticles().filter((x) => x.id !== doc.id);
    items.unshift(makeIndexEntry(doc));
    writeJsonAtomic(indexPath, { items });
    return items;
  }

  function removeFromIndex(id) {
    const items = listArticles().filter((x) => x.id !== id);
    writeJsonAtomic(indexPath, { items });
    return items;
  }

  function readArticleRawById(id) {
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) return null;
    return readJsonSafe(path.join(articlesDir, `${safeId}.json`), null);
  }

  function listSkills(force = false) {
    if (!force && cachedSkills && Date.now() - cachedSkillsAt < SKILLS_CACHE_TTL_MS) return cachedSkills;
    cachedSkills = scanLocalSkills();
    cachedSkillsAt = Date.now();
    return cachedSkills;
  }

  function nextVersionNumber(versions) {
    if (!Array.isArray(versions) || versions.length === 0) return 1;
    return Math.max(...versions.map((v) => Number(v?.v) || 0)) + 1;
  }

  function upsertArticle(
    input = {},
    { pushVersion = false, versionNote = '', lang = '', lastDiffs = null, sessionId = '', sessionTitle = '' } = {}
  ) {
    const existing = input.id ? readArticleRawById(input.id) : null;
    const id = existing?.id || String(input.id || '').trim() || `art_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
    const targetLang = lang === 'en' || lang === 'zh' ? lang : '';
    const nextSessionId = normalizeSessionId(
      sessionId !== '' ? sessionId : input.sessionId !== undefined ? input.sessionId : existing?.sessionId || ''
    );
    const nextSessionTitle = String(
      sessionTitle || input.sessionTitle || existing?.sessionTitle || ''
    ).trim().slice(0, 80);

    // 合并 translations（保留并持久化前端对 EN 的手动修改）
    const translations = Object.assign({}, existing?.translations || {});
    if (input.translations && typeof input.translations === 'object') {
      for (const [k, v] of Object.entries(input.translations)) {
        if ((k === 'en' || k === 'zh') && v && typeof v === 'object' && typeof v.markdown === 'string') {
          translations[k] = {
            title: String(v.title || '').trim(),
            markdown: String(v.markdown || ''),
            sourceHash: String(v.sourceHash || translations[k]?.sourceHash || shortHash(existing?.markdown || '')),
            updatedAt: Date.now()
          };
        }
      }
    }

    // 合并平台派生层 channels
    const channels = Object.assign({}, existing?.channels || {});
    if (input.channels && typeof input.channels === 'object') {
      for (const [k, v] of Object.entries(input.channels)) {
        if (['wechat', 'xiaohongshu', 'twitter', 'douyin'].includes(k)) {
          if (v === null) delete channels[k];
          else if (v && typeof v === 'object') channels[k] = { ...v, updatedAt: v.updatedAt || Date.now() };
        }
      }
    }

    const nextAnnotationsByLang = sanitizeAnnotationsByLang(input.annotationsByLang, existing?.annotationsByLang);
    const nextAnnSummaryPrompt = String(
      input.annSummaryPrompt !== undefined ? input.annSummaryPrompt : existing?.annSummaryPrompt || ''
    ).slice(0, 1200);
    const nextReadPositions = sanitizeReadPositions(input.readPositions, existing?.readPositions);
    const nextFinalizedVersion =
      input.finalizedVersion !== undefined
        ? input.finalizedVersion ? Number(input.finalizedVersion) : null
        : existing?.finalizedVersion ? Number(existing.finalizedVersion) : null;
    const nextDocTheme = String(input.docTheme !== undefined ? input.docTheme : existing?.docTheme || '').trim();

    // 专门写入某个翻译语种版本（不覆盖主稿）
    if (targetLang && existing && String(input.markdown || '').trim()) {
      let nextVersions = Array.isArray(existing.versions) ? [...existing.versions] : [];
      translations[targetLang] = {
        title: String(input.title || existing.title || 'Untitled').trim(),
        markdown: String(input.markdown || ''),
        sourceHash: shortHash(existing.markdown || ''),
        updatedAt: Date.now()
      };
      if (pushVersion) {
        nextVersions.push({
          v: nextVersionNumber(nextVersions),
          lang: targetLang,
          title: translations[targetLang].title,
          markdown: translations[targetLang].markdown,
          note: String(versionNote || `${targetLang.toUpperCase()} 版本`),
          at: Date.now()
        });
        nextVersions = trimVersionsWithProtection(nextVersions, nextFinalizedVersion, 20);
      }
      const record = {
        ...existing,
        revision: Number(existing.revision || 1) + 1,
        sessionId: nextSessionId,
        sessionTitle: nextSessionTitle || existing.sessionTitle || existing.title || '',
        translations,
        channels,
        annotationsByLang: nextAnnotationsByLang,
        annSummaryPrompt: nextAnnSummaryPrompt,
        readPositions: nextReadPositions,
        finalizedVersion: nextFinalizedVersion,
        docTheme: nextDocTheme,
        versions: nextVersions,
        activeLang: targetLang,
        lastDiffs: Array.isArray(lastDiffs) ? lastDiffs : existing?.lastDiffs || [],
        updatedAt: Date.now()
      };
      writeJsonAtomic(path.join(articlesDir, `${id}.json`), record);
      const cfg = loadConfig();
      bindSessionActive(cfg, nextSessionId, id, record.sessionTitle || record.title);
      saveConfig(cfg);
      updateIndexWithDoc(record);
      return record;
    }

    const nextTitle = String(input.title ?? existing?.title ?? '未命名文章').trim() || '未命名文章';
    const nextMarkdown = String(input.markdown ?? existing?.markdown ?? '');
    const nextImages = input.images !== undefined ? normalizeAndStoreImages(input.images) : existing?.images || [];
    const nextProjectPath = String(input.projectPath ?? existing?.projectPath ?? '');
    const nextActiveLang =
      input.activeLang === 'en' || input.activeLang === 'zh'
        ? input.activeLang
        : existing?.activeLang && input.activeLang === undefined
          ? existing.activeLang
          : 'default';

    let versions = Array.isArray(existing?.versions) ? [...existing.versions] : [];
    if (pushVersion && nextMarkdown.trim()) {
      const last = versions[versions.length - 1];
      if (!last || last.markdown !== nextMarkdown || last.title !== nextTitle || last.lang !== 'default') {
        versions.push({
          v: nextVersionNumber(versions),
          lang: 'default',
          title: nextTitle,
          markdown: nextMarkdown,
          note: String(versionNote || (versions.length === 0 ? '初稿' : '修改版')),
          at: Date.now()
        });
      }
    }
    versions = trimVersionsWithProtection(versions, nextFinalizedVersion, 20);

    const record = {
      id,
      revision: Number(existing?.revision || 0) + 1,
      sessionId: nextSessionId,
      sessionTitle: nextSessionTitle || (nextSessionId ? nextTitle : ''),
      title: nextTitle,
      projectPath: nextProjectPath,
      markdown: nextMarkdown,
      images: nextImages,
      versions,
      translations,
      channels,
      annotationsByLang: nextAnnotationsByLang,
      annSummaryPrompt: nextAnnSummaryPrompt,
      readPositions: nextReadPositions,
      finalizedVersion: nextFinalizedVersion,
      docTheme: nextDocTheme,
      activeLang: nextActiveLang,
      lastDiffs: Array.isArray(lastDiffs) ? lastDiffs : existing?.lastDiffs || [],
      updatedAt: Date.now()
    };
    writeJsonAtomic(path.join(articlesDir, `${id}.json`), record);
    const cfg = loadConfig();
    bindSessionActive(cfg, nextSessionId, id, record.sessionTitle || nextTitle);
    saveConfig(cfg);
    updateIndexWithDoc(record);
    return record;
  }

  async function handleRequest(req = {}) {
    try {
      return await handleRequestInner(req);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function handleRequestInner(req = {}) {
    const action = String(req?.action || 'bootstrap').trim();

    if (action === 'bootstrap') {
      const cfg = loadConfig();
      const skills = listSkills(Boolean(req?.force));
      const projects = scanAntigravityProjects();
      const sid = resolveSessionId(req);
      const sTitle = String(req?.sessionTitle || '').trim();

      let pushedArticle = null;
      const hasIncomingMd = typeof req?.markdown === 'string' && req.markdown.trim().length > 0;
      const hasIncomingImgs = Array.isArray(req?.images) && req.images.length > 0;

      if (hasIncomingMd || hasIncomingImgs) {
        const isForceNew = req?.mode === 'new';
        const targetId = isForceNew ? '' : resolveTargetArticleId(req, cfg);
        const existing = targetId ? readArticleRawById(targetId) : null;
        const parsed = hasIncomingMd ? extractH1AndBody(req.markdown) : { title: '', body: existing?.markdown || '' };
        const title = String(req?.title || parsed.title || existing?.title || '未命名文章').trim();
        const body = hasIncomingMd ? parsed.body : existing?.markdown || '';
        const mergedImages = hasIncomingImgs
          ? normalizeAndStoreImages([...(existing?.images || []), ...req.images])
          : existing?.images || [];
        pushedArticle = upsertArticle(
          {
            id: existing?.id || '',
            title,
            markdown: body,
            images: mergedImages,
            projectPath: req?.projectPath || existing?.projectPath || ''
          },
          {
            pushVersion: hasIncomingMd,
            versionNote: String(req?.note || ''),
            lang: String(req?.lang || ''),
            sessionId: sid || existing?.sessionId || '',
            sessionTitle: sTitle || existing?.sessionTitle || title
          }
        );
      }

      const freshCfg = loadConfig();
      const activeIdForView = sid ? freshCfg.activeArticleBySession?.[sid] || '' : freshCfg.activeArticleId || '';
      const activeRaw = !pushedArticle && activeIdForView ? readArticleRawById(activeIdForView) : null;
      const allArticles = listArticles();
      // 非阻塞后台静默检查更新（6 小时冷却，绝不拖慢画布首屏）
      scheduleBackgroundUpdateCheck();
      return {
        ok: true,
        sessionId: sid || pushedArticle?.sessionId || activeRaw?.sessionId || '',
        sessions: listSessions(freshCfg, allArticles),
        skills,
        projects,
        config: freshCfg,
        updateInfo: getUpdateSnapshot(freshCfg),
        articles: allArticles,
        pushedArticle: hydrateArticleForClient(pushedArticle),
        activeArticle: hydrateArticleForClient(activeRaw),
        note: String(req?.note || '')
      };
    }

    if (action === 'checkUpdate') {
      return await runUpdateCheck({
        force: req?.force !== false,
        autoInstall: req?.autoInstall !== undefined ? Boolean(req.autoInstall) : null
      });
    }

    if (action === 'applyUpdate') {
      return await runApplyUpdate();
    }

    if (action === 'setAutoUpdate') {
      const cfg = loadConfig();
      cfg.autoUpdate = Boolean(req?.enabled);
      saveConfig(cfg);
      return { ok: true, updateInfo: getUpdateSnapshot(cfg) };
    }

    if (action === 'patchArticle') {
      const cfg = loadConfig();
      const sid = resolveSessionId(req);
      const targetId = resolveTargetArticleId(req, cfg);
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '当前对话画布没有可局部修改的文章，请先用 open_article_studio 创建文章' };

      const reqLang =
        req?.lang === 'en' || req?.lang === 'zh' || req?.lang === 'default'
          ? req.lang
          : existing.activeLang || 'default';
      const isTranslation = reqLang !== 'default' && reqLang !== 'zh' && Boolean(existing.translations?.[reqLang]);
      const baseTitle = isTranslation ? existing.translations[reqLang].title : existing.title;
      const baseMarkdown = isTranslation ? existing.translations[reqLang].markdown : existing.markdown;

      const { markdown: patchedMd, appliedDiffs, failedEdits } = applyMarkdownPatches(baseMarkdown, req?.edits || []);
      const nextTitle = String(req?.title || baseTitle).trim() || baseTitle;
      if (appliedDiffs.length === 0 && nextTitle === baseTitle) {
        return {
          ok: false,
          error: '未找到任何匹配的原文片段，请先调用 get_current_article 核对最新正文，或改用 open_article_studio 全量更新',
          failedEdits
        };
      }

      const record = upsertArticle(
        { id: existing.id, title: nextTitle, markdown: patchedMd },
        {
          pushVersion: true,
          versionNote: String(req?.note || `局部修改 ${appliedDiffs.length} 处`),
          lang: isTranslation ? reqLang : '',
          lastDiffs: appliedDiffs,
          sessionId: sid || existing.sessionId || ''
        }
      );

      // 将本次局部修改元数据落盘，确保右侧轮询同步时也能 100% 精准按条核销批注与提示未匹配项
      const patchMeta = {
        at: record.updatedAt || Date.now(),
        isPatch: true,
        appliedCount: appliedDiffs.length,
        appliedDiffs,
        failedEdits,
        note: String(req?.note || `已精准修改 ${appliedDiffs.length} 处`)
      };
      record.lastPatchMeta = patchMeta;
      writeJsonAtomic(path.join(articlesDir, `${existing.id}.json`), record);

      const allArticles = listArticles();
      return {
        ok: true,
        isPatch: true,
        sessionId: record.sessionId || sid || '',
        sessions: listSessions(loadConfig(), allArticles),
        appliedCount: appliedDiffs.length,
        appliedDiffs,
        failedEdits,
        pushedArticle: hydrateArticleForClient(record),
        articles: allArticles,
        note: patchMeta.note
      };
    }

    if (action === 'pollSync') {
      const cfg = loadConfig();
      const sid = resolveSessionId(req);
      const curId = String(req?.articleId || '').trim();
      const knownUpdatedAt = Number(req?.knownUpdatedAt || 0);
      const sessionActiveId = sid ? String(cfg.activeArticleBySession?.[sid] || '').trim() : String(cfg.activeArticleId || '').trim();
      const targetId = sessionActiveId || curId;
      if (!targetId) {
        return { ok: true, changed: false, updateInfo: getUpdateSnapshot(cfg) };
      }
      const doc = readArticleRawById(targetId);
      if (!doc) {
        return { ok: true, changed: false, updateInfo: getUpdateSnapshot(cfg) };
      }
      const isSwitchedNewDoc = Boolean(curId && doc.id !== curId && (doc.updatedAt || 0) > knownUpdatedAt);
      const isUpdatedSameDoc = (!curId || doc.id === curId) && (doc.updatedAt || 0) > knownUpdatedAt;
      if (!isSwitchedNewDoc && !isUpdatedSameDoc) {
        return { ok: true, changed: false, updateInfo: getUpdateSnapshot(cfg) };
      }
      const hydrated = hydrateArticleForClient(doc);
      const patchMeta = doc.lastPatchMeta && doc.lastPatchMeta.at >= knownUpdatedAt ? doc.lastPatchMeta : null;
      const allArticles = listArticles();
      return {
        ok: true,
        changed: true,
        sessionId: doc.sessionId || sid || '',
        sessions: listSessions(cfg, allArticles),
        articles: allArticles,
        pushedArticle: hydrated,
        isPatch: Boolean(patchMeta?.isPatch),
        appliedCount: patchMeta?.appliedCount ?? (hydrated.lastDiffs || []).length,
        appliedDiffs: patchMeta?.appliedDiffs || hydrated.lastDiffs || [],
        failedEdits: patchMeta?.failedEdits || [],
        note: patchMeta?.note || (doc.versions?.[doc.versions.length - 1]?.note || '画布已更新'),
        updateInfo: getUpdateSnapshot(cfg)
      };
    }

    if (action === 'restoreVersion') {
      const cfg = loadConfig();
      const sid = resolveSessionId(req);
      const targetId = resolveTargetArticleId(req, cfg);
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '未找到要恢复的作品' };

      let versions = Array.isArray(existing.versions) ? [...existing.versions] : [];
      const versionIdx = Number(req?.versionIndex);
      const targetVer = versions[versionIdx];
      if (!targetVer) return { ok: false, error: '目标历史版本不存在' };

      // 1. 先检查当前稿件（含前端可能尚未落盘的最新手改），若与最近快照不同则自动备份一个新版本，绝不丢稿
      const curLang = req?.currentLang === 'en' ? 'en' : existing.activeLang === 'en' ? 'en' : 'default';
      const curTitle = String(
        req?.currentTitle ?? (curLang === 'en' ? existing.translations?.en?.title : existing.title) ?? ''
      ).trim();
      const curMarkdown = String(
        req?.currentMarkdown ?? (curLang === 'en' ? existing.translations?.en?.markdown : existing.markdown) ?? ''
      );
      let backupVersion = null;
      const lastVer = versions[versions.length - 1];
      if (
        curMarkdown.trim() &&
        (!lastVer || lastVer.markdown !== curMarkdown || lastVer.title !== curTitle || (lastVer.lang || 'default') !== curLang)
      ) {
        const nextV = nextVersionNumber(versions);
        versions.push({
          v: nextV,
          lang: curLang,
          title: curTitle || '未命名文章',
          markdown: curMarkdown,
          note: `恢复 v${targetVer.v} 前自动备份`,
          at: Date.now()
        });
        versions = trimVersionsWithProtection(versions, existing.finalizedVersion, 20);
        backupVersion = nextV;
      }

      // 2. 应用目标版本，同步清空旧 Diff 并自动刷新双语/渠道 stale 标记
      const nextTranslations = Object.assign({}, existing.translations || {});
      let nextTitle = existing.title;
      let nextMarkdown = existing.markdown;
      let nextActiveLang = 'default';

      if (targetVer.lang === 'en') {
        nextTranslations.en = {
          title: targetVer.title || existing.title || 'Untitled',
          markdown: targetVer.markdown || '',
          sourceHash: nextTranslations.en?.sourceHash || shortHash(existing.markdown || ''),
          updatedAt: Date.now()
        };
        nextActiveLang = 'en';
      } else {
        nextTitle = targetVer.title || existing.title || '未命名文章';
        nextMarkdown = targetVer.markdown || '';
        nextActiveLang = 'default';
      }

      const record = {
        ...existing,
        revision: Number(existing.revision || 1) + 1,
        title: nextTitle,
        markdown: nextMarkdown,
        translations: nextTranslations,
        versions,
        activeLang: nextActiveLang,
        lastDiffs: [],
        updatedAt: Date.now()
      };
      writeJsonAtomic(path.join(articlesDir, `${existing.id}.json`), record);
      bindSessionActive(cfg, sid || existing.sessionId || '', existing.id, existing.sessionTitle || nextTitle);
      saveConfig(cfg);
      updateIndexWithDoc(record);
      const allArticles = listArticles();
      return {
        ok: true,
        backupVersion,
        restoredVersion: targetVer.v,
        article: hydrateArticleForClient(record),
        articles: allArticles,
        sessions: listSessions(cfg, allArticles)
      };
    }

    if (action === 'saveAnnotations') {
      const cfg = loadConfig();
      const targetId = resolveTargetArticleId(req, cfg);
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '未找到要保存批注的作品' };
      const record = {
        ...existing,
        annotationsByLang: sanitizeAnnotationsByLang(req?.annotationsByLang, existing.annotationsByLang),
        annSummaryPrompt: String(req?.annSummaryPrompt ?? existing.annSummaryPrompt ?? '').slice(0, 1200)
      };
      writeJsonAtomic(path.join(articlesDir, `${existing.id}.json`), record);
      updateIndexWithDoc(record);
      return { ok: true, articleId: existing.id };
    }

    if (action === 'saveReadPosition') {
      const cfg = loadConfig();
      const targetId = resolveTargetArticleId(req, cfg);
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '未找到作品' };
      const langKey = req?.lang === 'en' ? 'en' : 'default';
      const scrollTop = Math.max(0, Math.round(Number(req?.scrollTop) || 0));
      const nextPos = Object.assign({}, existing.readPositions || {}, { [langKey]: scrollTop });
      const record = { ...existing, readPositions: nextPos };
      writeJsonAtomic(path.join(articlesDir, `${existing.id}.json`), record);
      return { ok: true };
    }

    if (action === 'finalizeArticle') {
      const cfg = loadConfig();
      const targetId = resolveTargetArticleId(req, cfg);
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '未找到要定稿的作品' };

      let versions = Array.isArray(existing.versions) ? [...existing.versions] : [];
      let nextFinalized = existing.finalizedVersion ? Number(existing.finalizedVersion) : null;
      if (req?.unfinalize) {
        nextFinalized = null;
      } else if (req?.versionNumber) {
        nextFinalized = Number(req.versionNumber);
      } else {
        // 自动确保当前正文已打快照，并把该快照标记为定稿里程碑
        const curLang = req?.currentLang === 'en' ? 'en' : existing.activeLang === 'en' ? 'en' : 'default';
        const curTitle = String(
          req?.currentTitle ?? (curLang === 'en' ? existing.translations?.en?.title : existing.title) ?? '未命名文章'
        ).trim();
        const curMarkdown = String(
          req?.currentMarkdown ?? (curLang === 'en' ? existing.translations?.en?.markdown : existing.markdown) ?? ''
        );
        const lastVer = versions[versions.length - 1];
        if (!lastVer || lastVer.markdown !== curMarkdown || lastVer.title !== curTitle) {
          const nextV = nextVersionNumber(versions);
          versions.push({
            v: nextV,
            lang: curLang,
            title: curTitle,
            markdown: curMarkdown,
            note: String(req?.note || '定稿里程碑'),
            at: Date.now()
          });
          nextFinalized = nextV;
        } else {
          nextFinalized = Number(lastVer.v || 1);
        }
        versions = trimVersionsWithProtection(versions, nextFinalized, 20);
      }

      const nextDocTheme = req?.docTheme !== undefined ? String(req.docTheme || '').trim() : existing.docTheme || '';
      const record = {
        ...existing,
        versions,
        finalizedVersion: nextFinalized,
        docTheme: nextDocTheme,
        updatedAt: Date.now()
      };
      writeJsonAtomic(path.join(articlesDir, `${existing.id}.json`), record);
      updateIndexWithDoc(record);
      const allArticles = listArticles();
      return {
        ok: true,
        finalizedVersion: nextFinalized,
        article: hydrateArticleForClient(record),
        articles: allArticles,
        sessions: listSessions(cfg, allArticles)
      };
    }

    if (action === 'attachToSession') {
      const sid = resolveSessionId(req);
      const doc = readArticleRawById(req?.articleId || req?.id);
      if (!doc) return { ok: false, error: '未找到该作品' };
      const sTitle = String(req?.sessionTitle || '').trim();
      const record = {
        ...doc,
        sessionId: sid,
        sessionTitle: sTitle || (sid ? doc.title : ''),
        updatedAt: Date.now()
      };
      writeJsonAtomic(path.join(articlesDir, `${doc.id}.json`), record);
      const cfg = loadConfig();
      bindSessionActive(cfg, sid, doc.id, record.sessionTitle || doc.title);
      saveConfig(cfg);
      updateIndexWithDoc(record);
      const allArticles = listArticles();
      return {
        ok: true,
        sessionId: sid,
        article: hydrateArticleForClient(record),
        articles: allArticles,
        sessions: listSessions(cfg, allArticles)
      };
    }

    if (action === 'revertDiff') {
      const cfg = loadConfig();
      const targetId = String(req?.articleId || cfg.activeArticleId || '').trim();
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '未找到当前文章' };

      const diffId = String(req?.diffId || '').trim();
      const diffs = Array.isArray(existing.lastDiffs) ? existing.lastDiffs : [];
      const diffIdx = diffs.findIndex((d) => String(d?.id || '') === diffId);
      if (diffIdx === -1) return { ok: false, error: '该改动记录已不存在' };
      const targetDiff = diffs[diffIdx];

      const reqLang = req?.lang === 'en' || req?.lang === 'zh' ? req.lang : existing.activeLang || 'default';
      const isTr = reqLang !== 'default' && existing.translations?.[reqLang];
      const baseMarkdown = isTr ? existing.translations[reqLang].markdown : existing.markdown;
      const baseTitle = isTr ? existing.translations[reqLang].title : existing.title;

      const hit = replaceSnippetOnce(baseMarkdown, targetDiff.after, targetDiff.before);
      if (!hit) {
        return {
          ok: false,
          error: '该句已被手动改写，无法精准单条撤回，可通过「··· → 版本历史」切回上一版'
        };
      }

      const remainingDiffs = diffs.filter((_, i) => i !== diffIdx);
      const record = upsertArticle(
        { id: existing.id, title: baseTitle, markdown: hit.markdown },
        {
          pushVersion: false,
          lang: isTr ? reqLang : '',
          lastDiffs: remainingDiffs
        }
      );
      return { ok: true, article: hydrateArticleForClient(record), articles: listArticles() };
    }

    if (action === 'acceptDiff') {
      const cfg = loadConfig();
      const targetId = String(req?.articleId || cfg.activeArticleId || '').trim();
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '未找到当前文章' };

      const diffId = String(req?.diffId || '*').trim();
      const remainingDiffs =
        diffId === '*'
          ? []
          : (Array.isArray(existing.lastDiffs) ? existing.lastDiffs : []).filter((d) => String(d?.id || '') !== diffId);
      const record = { ...existing, lastDiffs: remainingDiffs, updatedAt: Date.now() };
      writeJsonAtomic(path.join(articlesDir, `${existing.id}.json`), record);
      return { ok: true, article: hydrateArticleForClient(record) };
    }

    if (action === 'saveChannel') {
      const cfg = loadConfig();
      const targetId = String(req?.articleId || cfg.activeArticleId || '').trim();
      const existing = targetId ? readArticleRawById(targetId) : null;
      if (!existing) return { ok: false, error: '未找到当前文章' };

      const ch = String(req?.channel || '').trim();
      if (!['wechat', 'xiaohongshu', 'twitter', 'douyin'].includes(ch)) {
        return { ok: false, error: `不支持的发布渠道: ${ch}` };
      }

      const activeMd =
        existing.activeLang === 'en' && existing.translations?.en?.markdown
          ? existing.translations.en.markdown
          : existing.markdown || '';
      const nextChannels = Object.assign({}, existing.channels || {});
      if (req?.reset) {
        delete nextChannels[ch];
      } else {
        nextChannels[ch] = {
          ...(req?.payload && typeof req.payload === 'object' ? req.payload : {}),
          sourceHash: shortHash(activeMd),
          updatedAt: Date.now()
        };
      }
      const record = { ...existing, channels: nextChannels, updatedAt: Date.now() };
      writeJsonAtomic(path.join(articlesDir, `${existing.id}.json`), record);
      return { ok: true, article: hydrateArticleForClient(record) };
    }

    if (action === 'getCurrentArticle') {
      const cfg = loadConfig();
      const targetId = resolveTargetArticleId(req, cfg);
      const doc = targetId ? readArticleRawById(targetId) : null;
      if (!doc) return { ok: true, article: null };
      const reqLang = req?.lang === 'en' || req?.lang === 'zh' ? req.lang : doc.activeLang || 'default';
      const isTr = reqLang !== 'default' && doc.translations?.[reqLang];
      return {
        ok: true,
        article: {
          id: doc.id,
          sessionId: doc.sessionId || '',
          lang: isTr ? reqLang : 'default',
          title: isTr ? doc.translations[reqLang].title : doc.title,
          markdown: isTr ? doc.translations[reqLang].markdown : doc.markdown,
          projectPath: doc.projectPath || '',
          versionCount: doc.versions?.length || 1,
          finalizedVersion: doc.finalizedVersion || null,
          availableLangs: ['default', ...Object.keys(doc.translations || {})]
        }
      };
    }

    if (action === 'clearActiveArticle') {
      const cfg = loadConfig();
      const sid = resolveSessionId(req);
      if (sid) delete cfg.activeArticleBySession[sid];
      else cfg.activeArticleId = '';
      saveConfig(cfg);
      return { ok: true };
    }

    if (action === 'setDefaults') {
      const cfg = loadConfig();
      if (typeof req?.onboardingCompleted === 'boolean') cfg.onboardingCompleted = req.onboardingCompleted;
      if (typeof req?.defaultImageSkillId === 'string') cfg.defaultImageSkillId = req.defaultImageSkillId.trim();
      saveConfig(cfg);
      return { ok: true, config: cfg };
    }

    if (action === 'syncSelection') {
      const sid = resolveSessionId(req);
      const live = readJsonSafe(liveContextPath, { bySession: {}, lastConversationId: '', lastHookAt: 0 });
      if (!live.bySession || typeof live.bySession !== 'object') live.bySession = {};
      const key = sid || live.lastConversationId || '__unbound__';
      const quote = String(req?.quote || '').trim().slice(0, 600);
      const prev = live.bySession[key] || {};
      live.bySession[key] = {
        ...prev,
        articleId: String(req?.articleId || prev.articleId || '').trim(),
        title: String(req?.title || prev.title || '').trim().slice(0, 120),
        lang: req?.lang === 'en' ? 'en' : 'default',
        selection: quote
          ? {
              quote,
              prefix: String(req?.prefix || '').slice(-80),
              suffix: String(req?.suffix || '').slice(0, 80),
              at: Date.now()
            }
          : null,
        updatedAt: Date.now()
      };
      // 未绑定会话时同步写一份 __unbound__ 兜底，方便新对话首轮划词即命中
      if (!sid) {
        live.bySession.__unbound__ = { ...live.bySession[key] };
      }
      writeJsonAtomic(liveContextPath, live);
      return { ok: true, boundSessionId: sid || live.lastConversationId || '' };
    }

    if (action === 'saveArticle') {
      const sid = resolveSessionId(req);
      const incomingArt = Object.assign({}, req?.article || {});
      let autoMerged = false;

      // 并发 revision 保护：若客户端基于旧 revision 提交且提供了 baseMarkdown，尝试行级三方合并，避免覆盖 AI 刚写的段落
      if (incomingArt.id && Number(req?.baseRevision) > 0 && typeof req?.baseMarkdown === 'string') {
        const existing = readArticleRawById(incomingArt.id);
        const existingRev = Number(existing?.revision || 1);
        if (existing && existingRev > Number(req.baseRevision)) {
          const isEn = incomingArt.activeLang === 'en' && existing.translations?.en;
          const serverMd = isEn ? existing.translations.en.markdown : existing.markdown || '';
          const localMd = isEn ? (incomingArt.translations?.en?.markdown ?? '') : (incomingArt.markdown ?? '');
          if (localMd !== serverMd) {
            const mergedRes = threeWayMergeLines(req.baseMarkdown, localMd, serverMd);
            if (!mergedRes.ok) {
              return {
                ok: false,
                conflict: true,
                error: '检测到并发修改冲突（AI 与你的手改命中了相同段落）',
                serverArticle: hydrateArticleForClient(existing)
              };
            }
            if (mergedRes.autoMerged) {
              if (isEn) {
                incomingArt.translations = Object.assign({}, incomingArt.translations || {}, {
                  en: Object.assign({}, incomingArt.translations?.en || existing.translations.en, { markdown: mergedRes.merged })
                });
              } else {
                incomingArt.markdown = mergedRes.merged;
              }
              autoMerged = true;
            }
          }
        }
      }

      const record = upsertArticle(incomingArt, {
        pushVersion: Boolean(req?.pushVersion),
        versionNote: String(req?.versionNote || ''),
        sessionId: sid !== '' ? sid : undefined,
        sessionTitle: String(req?.sessionTitle || '')
      });
      const allArticles = listArticles();
      return {
        ok: true,
        autoMerged,
        article: hydrateArticleForClient(record),
        articles: allArticles,
        sessions: listSessions(loadConfig(), allArticles)
      };
    }

    if (action === 'loadArticle') {
      const doc = readArticleRawById(req?.id);
      if (!doc) return { ok: false, error: '未找到该作品' };
      const cfg = loadConfig();
      const sid = resolveSessionId(req);
      bindSessionActive(cfg, sid || doc.sessionId || '', doc.id, doc.sessionTitle || doc.title);
      saveConfig(cfg);
      const allArticles = listArticles();
      return {
        ok: true,
        article: hydrateArticleForClient(doc),
        articles: allArticles,
        sessions: listSessions(cfg, allArticles)
      };
    }

    if (action === 'deleteArticle') {
      const safeId = String(req?.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!safeId) return { ok: false, error: '无效的作品 ID' };
      const p = path.join(articlesDir, `${safeId}.json`);
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch (err) {
        return { ok: false, error: `删除文件失败: ${err?.message || err}` };
      }
      const cfg = loadConfig();
      let changed = false;
      if (cfg.activeArticleId === safeId) {
        cfg.activeArticleId = '';
        changed = true;
      }
      for (const [sk, aid] of Object.entries(cfg.activeArticleBySession || {})) {
        if (aid === safeId) {
          delete cfg.activeArticleBySession[sk];
          changed = true;
        }
      }
      if (changed) saveConfig(cfg);
      const remaining = removeFromIndex(safeId);
      return {
        ok: true,
        clearedActive: cfg.activeArticleId === '',
        articles: remaining,
        sessions: listSessions(cfg, remaining)
      };
    }

    if (action === 'importMarkdownText') {
      const raw = String(req?.content || '');
      const fileName = String(req?.fileName || 'imported.md');
      if (!raw.trim()) return { ok: false, error: '文件内容为空' };
      const parsed = extractH1AndBody(raw);
      const title = parsed.title || path.basename(fileName, path.extname(fileName));
      const sid = resolveSessionId(req);
      const record = upsertArticle(
        { title, markdown: parsed.body },
        { pushVersion: true, versionNote: `导入 ${path.basename(fileName)}`, sessionId: sid }
      );
      const allArticles = listArticles();
      return {
        ok: true,
        article: hydrateArticleForClient(record),
        articles: allArticles,
        sessions: listSessions(loadConfig(), allArticles)
      };
    }

    if (action === 'pickLocalFolder') {
      if (process.platform !== 'darwin') return { ok: false, error: '请在左侧对话框中直接发送文件夹路径' };
      try {
        const picked = (await runOsascript('POSIX path of (choose folder with prompt "选择要读取的项目或本地文件夹")')).replace(/\/+$/, '');
        if (!picked) return { ok: false, cancelled: true };
        return { ok: true, folderPath: picked, name: path.basename(picked) };
      } catch (err) {
        if (/User canceled|-128/i.test(String(err?.message || ''))) return { ok: false, cancelled: true };
        return { ok: false, error: '无法打开文件夹选择器' };
      }
    }

    if (action === 'pickLocalMarkdown') {
      if (process.platform !== 'darwin') return { ok: false, error: '当前系统请使用界面上的「选择本地 .md 文件」按钮或直接拖拽导入' };
      try {
        // 不使用易误灰 .md 的严格 UTI 列表，允许选择任意 Markdown/文本文件
        const picked = await runOsascript('POSIX path of (choose file with prompt "选择本地 Markdown 文章 (.md / .txt)")');
        if (!picked || !fs.existsSync(picked)) return { ok: false, cancelled: true };
        const ext = path.extname(picked).toLowerCase();
        if (ext && !ALLOWED_TEXT_EXTS.has(ext)) {
          return { ok: false, error: '仅支持导入 .md / .markdown / .txt 文件' };
        }
        const raw = fs.readFileSync(picked, 'utf8');
        const parsed = extractH1AndBody(raw);
        const title = parsed.title || path.basename(picked, ext);
        const record = upsertArticle(
          { title, markdown: parsed.body, projectPath: path.dirname(picked) },
          { pushVersion: true, versionNote: `导入 ${path.basename(picked)}` }
        );
        return { ok: true, article: hydrateArticleForClient(record), articles: listArticles(), filePath: picked };
      } catch (err) {
        if (/User canceled|-128/i.test(String(err?.message || ''))) return { ok: false, cancelled: true };
        return { ok: false, error: '无法读取本地文件' };
      }
    }

    if (action === 'saveToDisk') {
      const cfg = loadConfig();
      const targetId = resolveTargetArticleId(req, cfg);
      const activeDoc = targetId ? readArticleRawById(targetId) : null;
      const title = String(req?.title || 'article').trim();
      const rawMarkdown = String(req?.markdown || '');
      const targetPath = String(req?.targetPath || '').trim();

      // 若正文引用了 asset://img_xxx 锚点，落盘时自动把对应图片导出到同级 <basename>-assets/ 目录并重写为相对路径
      function materializeMarkdownAndAssets(destFilePath) {
        const imgMap = new Map();
        for (const im of activeDoc?.images || []) {
          if (im?.id && im?.assetFile) imgMap.set(im.id, im.assetFile);
        }
        let exportedAssetCount = 0;
        const baseSlug = path.basename(destFilePath, path.extname(destFilePath));
        const relDirName = `${baseSlug}-assets`;
        const rewrittenBody = rawMarkdown.replace(/!\[([^\]]*)\]\(asset:\/\/([a-zA-Z0-9_-]+)\)/g, (full, alt, imgId) => {
          const assetFile = imgMap.get(imgId);
          if (!assetFile) return full;
          const srcAsset = path.join(assetsDir, assetFile);
          if (!fs.existsSync(srcAsset)) return full;
          const outAssetDir = path.join(path.dirname(destFilePath), relDirName);
          fs.mkdirSync(outAssetDir, { recursive: true });
          fs.copyFileSync(srcAsset, path.join(outAssetDir, assetFile));
          exportedAssetCount++;
          return `![${alt}](./${relDirName}/${assetFile})`;
        });
        const content = `# ${title}\n\n${rewrittenBody}`.trim() + '\n';
        fs.mkdirSync(path.dirname(destFilePath), { recursive: true });
        fs.writeFileSync(destFilePath, content, 'utf8');
        return { exportedAssetCount };
      }

      if (targetPath) {
        if (SENSITIVE_PATH_RE.test(targetPath)) return { ok: false, error: '禁止写入敏感路径' };
        const resolved = path.resolve(targetPath);
        const ext = path.extname(resolved).toLowerCase();
        if (!ALLOWED_TEXT_EXTS.has(ext)) return { ok: false, error: '仅允许保存为 .md / .markdown / .txt 文件' };
        const { exportedAssetCount } = materializeMarkdownAndAssets(resolved);
        return { ok: true, filePath: resolved, exportedAssetCount };
      }

      if (process.platform === 'darwin') {
        try {
          const safeName = `${title.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'article'}.md`;
          const chosen = await runOsascript(
            `POSIX path of (choose file name with prompt "保存 Markdown 文章到项目或本地" default name "${safeName}")`
          );
          if (!chosen) return { ok: false, cancelled: true };
          const finalPath = ALLOWED_TEXT_EXTS.has(path.extname(chosen).toLowerCase()) ? chosen : `${chosen}.md`;
          const { exportedAssetCount } = materializeMarkdownAndAssets(finalPath);
          return { ok: true, filePath: finalPath, exportedAssetCount };
        } catch (err) {
          if (/User canceled|-128/i.test(String(err?.message || ''))) return { ok: false, cancelled: true };
          return { ok: false, error: '保存取消或失败' };
        }
      }
      return { ok: false, error: '非 macOS 请使用浏览器下载或点击「写入当前项目」' };
    }

    if (action === 'saveExportBundle') {
      const title = String(req?.title || 'article').trim();
      const prefix = String(req?.prefix || 'cards').replace(/[^a-zA-Z0-9_-]/g, '') || 'cards';
      const safeSlug = title.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'article';
      const exportDir = path.join(studioDir, 'exports', `${safeSlug}-${prefix}-${Date.now()}`);
      fs.mkdirSync(exportDir, { recursive: true });
      let count = 0;
      for (const [idx, dataUrl] of (Array.isArray(req?.pngDataUrls) ? req.pngDataUrls : []).entries()) {
        const dm = String(dataUrl || '').match(DATA_IMAGE_RE);
        if (!dm) continue;
        const buf = Buffer.from(dm[2], 'base64');
        if (buf.length > 0 && buf.length <= MAX_IMAGE_BYTES) {
          fs.writeFileSync(path.join(exportDir, `${prefix}-${String(idx + 1).padStart(2, '0')}.png`), buf);
          count++;
        }
      }
      if (req?.caption) {
        fs.writeFileSync(path.join(exportDir, 'caption.txt'), String(req.caption), 'utf8');
      }
      return { ok: true, exportDir, count };
    }

    return { ok: false, error: `未知操作: ${action}` };
  }

  return { handleRequest, studioDir, runUpdateCheck, getUpdateSnapshot };
}
