/**
 * plugins/article-studio/src/engine.mjs — Article Studio 核心引擎（路线 A：左聊右画布）
 *
 * 零外部依赖，专注为右侧画布提供：
 * - 自动扫描本机 Skills（配图类 / 全部）与 Antigravity 项目列表
 * - 文章版本历史管理（v1 / v2 / v3 随时切换回退）与本地持久化
 * - 本地图片路径自动转 Data URL 回显画布（支持左边 Agent 生图后直接推送到右边画布）
 * - macOS 原生文件/文件夹选择器（打开本地 .md / 指定本地文件夹 / 另存 .md）
 * - 四平台即时结构化转换（微信公众号 / 小红书 / Twitter / 抖音）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

export const SERVER_VERSION = '2.0.0';

const HOME = os.homedir();
const SKILLS_CACHE_TTL_MS = 60_000;
const IGNORED_PROJECT_IDS = new Set(['scratch', 'default', '__global__']);

export function resolveDefaultDataDir() {
  const fromEnv = String(process.env.ARTICLE_STUDIO_DATA_DIR || '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(HOME, '.gemini', 'antigravity', 'isdou-theme', 'user', 'article-studio');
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
        if (fs.existsSync(pSkills)) {
          roots.push({ dir: pSkills, source: `plugin:${ent.name}` });
        }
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

function fileUriToLocalPath(uri) {
  const s = String(uri || '').trim();
  if (!s) return '';
  if (!s.startsWith('file://')) return s;
  try {
    return decodeURIComponent(new URL(s).pathname);
  } catch {
    return s.replace(/^file:\/\//, '');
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

function imageFileToDataUrl(filePath) {
  const p = String(filePath || '').trim();
  if (!p) return '';
  if (p.startsWith('data:image/')) return p;
  if (!fs.existsSync(p)) return '';
  const ext = path.extname(p).toLowerCase();
  const mime =
    ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
        ? 'image/webp'
        : ext === '.gif'
          ? 'image/gif'
          : ext === '.svg'
            ? 'image/svg+xml'
            : 'image/png';
  try {
    return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
  } catch {
    return '';
  }
}

function normalizeIncomingImages(rawImages) {
  if (!Array.isArray(rawImages)) return [];
  const out = [];
  for (let i = 0; i < rawImages.length; i++) {
    const item = rawImages[i];
    if (typeof item === 'string') {
      const dataUrl = imageFileToDataUrl(item);
      if (dataUrl) {
        out.push({
          id: `img_${Date.now()}_${i}`,
          label: path.basename(item) || `配图 ${i + 1}`,
          filePath: item.startsWith('data:') ? '' : item,
          dataUrl
        });
      }
    } else if (item && typeof item === 'object') {
      const dataUrl = item.dataUrl || imageFileToDataUrl(item.filePath || item.path || '');
      if (dataUrl) {
        out.push({
          id: String(item.id || `img_${Date.now()}_${i}`),
          label: String(item.label || (item.filePath ? path.basename(item.filePath) : `配图 ${i + 1}`)),
          filePath: String(item.filePath || item.path || ''),
          dataUrl
        });
      }
    }
  }
  return out.slice(0, 12);
}

export function buildInstantPlatformPreview({ title = '', markdown = '', images = [] } = {}) {
  const cleanTitle = String(title || '').trim() || '未命名文章';
  const body = String(markdown || '').trim();
  const paras = body
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
  const plainLines = paras
    .map((p) =>
      p
        .replace(/^#{1,6}\s+/, '')
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim()
    )
    .filter(Boolean);

  const summary = (plainLines[0] || cleanTitle).slice(0, 96);
  const xhsCards = [
    {
      type: 'cover',
      badge: 'COVER',
      heading: cleanTitle,
      body: (plainLines[0] || '').slice(0, 66),
      imageDataUrl: images[0]?.dataUrl || ''
    }
  ];
  const chunks = [];
  let acc = '';
  for (const p of paras) {
    const c = p.replace(/\*\*(.*?)\*\*/g, '$1');
    if (acc && (acc.length + c.length > 155 || /^#{1,3}\s+/.test(p))) {
      chunks.push(acc.trim());
      acc = c;
    } else {
      acc = acc ? `${acc}\n\n${c}` : c;
    }
  }
  if (acc.trim()) chunks.push(acc.trim());
  chunks.slice(0, 6).forEach((chunk, idx) => {
    const lines = chunk.split('\n').filter(Boolean);
    let heading = `0${idx + 1}`;
    let cardBody = chunk;
    if (/^#{1,3}\s+/.test(lines[0] || '')) {
      heading = lines[0].replace(/^#{1,3}\s+/, '').trim();
      cardBody = lines.slice(1).join('\n').trim() || heading;
    }
    xhsCards.push({
      type: 'page',
      badge: `0${idx + 1}`,
      heading,
      body: cardBody.slice(0, 220),
      imageDataUrl: images[idx + 1]?.dataUrl || ''
    });
  });

  const xhsCaption = [cleanTitle, '', ...plainLines.slice(0, 3).map((l) => l.slice(0, 120)), '', '#内容创作 #效率工具'].join('\n').trim();
  const thread = [{ index: 1, text: `${cleanTitle}\n\n${plainLines[0] ? plainLines[0].slice(0, 140) : ''}`.trim() }];
  let buf = '';
  for (const l of plainLines.slice(1)) {
    if (buf && buf.length + l.length + 2 > 240) {
      thread.push({ index: thread.length + 1, text: buf.trim() });
      buf = l;
    } else {
      buf = buf ? `${buf}\n\n${l}` : l;
    }
  }
  if (buf.trim()) thread.push({ index: thread.length + 1, text: buf.trim() });
  const spoken = [
    { tag: '黄金 3 秒', text: `${(plainLines[0] || cleanTitle).slice(0, 48)}——这条讲透，建议先收藏。` },
    ...plainLines.slice(1, 6).map((l, idx) => ({ tag: `第 ${idx + 1} 段`, text: l })),
    { tag: '互动收尾', text: '你怎么看？评论区聊聊。' }
  ];

  return {
    wechat: { title: cleanTitle, summary, markdown: body },
    xiaohongshu: { title: cleanTitle, cards: xhsCards, caption: xhsCaption },
    twitter: { articleTitle: cleanTitle, articleMarkdown: body, thread },
    douyin: { title: cleanTitle, cards: xhsCards, spoken }
  };
}

export function createArticleStudioEngine({ dataDir = resolveDefaultDataDir() } = {}) {
  const studioDir = path.resolve(dataDir);
  const configPath = path.join(studioDir, 'config.json');
  const articlesDir = path.join(studioDir, 'articles');

  let cachedSkills = null;
  let cachedSkillsAt = 0;

  function loadConfig() {
    const raw = readJsonSafe(configPath, {});
    return {
      onboardingCompleted: Boolean(raw?.onboardingCompleted),
      defaultImageSkillId: String(raw?.defaultImageSkillId || '').trim(),
      activeArticleId: String(raw?.activeArticleId || '').trim()
    };
  }

  function saveConfig(next) {
    writeJsonAtomic(configPath, next);
  }

  function listSkills(force = false) {
    if (!force && cachedSkills && Date.now() - cachedSkillsAt < SKILLS_CACHE_TTL_MS) return cachedSkills;
    cachedSkills = scanLocalSkills();
    cachedSkillsAt = Date.now();
    return cachedSkills;
  }

  function listArticles() {
    if (!fs.existsSync(articlesDir)) return [];
    let files = [];
    try {
      files = fs.readdirSync(articlesDir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
    const items = [];
    for (const f of files) {
      const doc = readJsonSafe(path.join(articlesDir, f), null);
      if (!doc || !doc.id) continue;
      items.push({
        id: doc.id,
        title: doc.title || '未命名文章',
        updatedAt: doc.updatedAt || 0,
        wordCount: String(doc.markdown || '').replace(/\s+/g, '').length,
        imageCount: Array.isArray(doc.images) ? doc.images.length : 0,
        versionCount: Array.isArray(doc.versions) ? doc.versions.length : 1
      });
    }
    return items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function readArticleById(id) {
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) return null;
    return readJsonSafe(path.join(articlesDir, `${safeId}.json`), null);
  }

  function upsertArticle(input = {}, { pushVersion = false, versionNote = '', lang = '' } = {}) {
    const existing = input.id ? readArticleById(input.id) : null;
    const id = existing?.id || String(input.id || '').trim() || `art_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
    const translations = Object.assign({}, existing?.translations || {});
    const targetLang = lang === 'en' || lang === 'zh' ? lang : '';

    if (targetLang && existing && String(input.markdown || '').trim()) {
      translations[targetLang] = {
        title: String(input.title || existing.title || 'Untitled').trim(),
        markdown: String(input.markdown || ''),
        updatedAt: Date.now()
      };
      const record = {
        ...existing,
        translations,
        activeLang: targetLang,
        updatedAt: Date.now()
      };
      writeJsonAtomic(path.join(articlesDir, `${id}.json`), record);
      const cfg = loadConfig();
      cfg.activeArticleId = id;
      saveConfig(cfg);
      return record;
    }

    const nextTitle = String(input.title ?? existing?.title ?? '未命名文章').trim() || '未命名文章';
    const nextMarkdown = String(input.markdown ?? existing?.markdown ?? '');
    const nextImages = input.images !== undefined ? normalizeIncomingImages(input.images) : existing?.images || [];
    const nextProjectPath = String(input.projectPath ?? existing?.projectPath ?? '');

    const versions = Array.isArray(existing?.versions) ? [...existing.versions] : [];
    if (pushVersion && nextMarkdown.trim()) {
      const last = versions[versions.length - 1];
      if (!last || last.markdown !== nextMarkdown || last.title !== nextTitle) {
        versions.push({
          v: versions.length + 1,
          title: nextTitle,
          markdown: nextMarkdown,
          note: String(versionNote || (versions.length === 0 ? '初稿' : '修改版')),
          at: Date.now()
        });
      }
    }
    if (versions.length > 20) versions.splice(0, versions.length - 20);

    const record = {
      id,
      title: nextTitle,
      projectPath: nextProjectPath,
      markdown: nextMarkdown,
      images: nextImages,
      versions,
      translations,
      activeLang: 'default',
      updatedAt: Date.now()
    };
    writeJsonAtomic(path.join(articlesDir, `${id}.json`), record);
    const cfg = loadConfig();
    cfg.activeArticleId = id;
    saveConfig(cfg);
    return record;
  }

  async function handleRequest(req = {}) {
    const action = String(req?.action || 'bootstrap').trim();

    if (action === 'bootstrap') {
      const cfg = loadConfig();
      const skills = listSkills(Boolean(req?.force));
      const projects = scanAntigravityProjects();

      let pushedArticle = null;
      const hasIncomingMd = typeof req?.markdown === 'string' && req.markdown.trim().length > 0;
      const hasIncomingImgs = Array.isArray(req?.images) && req.images.length > 0;

      if (hasIncomingMd || hasIncomingImgs) {
        const targetId = String(req?.articleId || cfg.activeArticleId || '').trim();
        const existing = targetId ? readArticleById(targetId) : null;
        const incomingMd = hasIncomingMd ? req.markdown : existing?.markdown || '';
        const h1 = (incomingMd.match(/^#\s+(.+)$/m)?.[1] || '').trim();
        const title = String(req?.title || h1 || existing?.title || '未命名文章').trim();
        const body = hasIncomingMd ? incomingMd.replace(/^\s*#\s+[^\r\n]+\r?\n+/, '') : existing?.markdown || '';
        const mergedImages = hasIncomingImgs
          ? [...(existing?.images || []), ...normalizeIncomingImages(req.images)]
          : existing?.images || [];
        pushedArticle = upsertArticle(
          {
            id: existing?.id || '',
            title,
            markdown: body,
            images: mergedImages,
            projectPath: req?.projectPath || existing?.projectPath || ''
          },
          { pushVersion: hasIncomingMd, versionNote: String(req?.note || ''), lang: String(req?.lang || '') }
        );
      }

      const activeDoc = !pushedArticle && cfg.activeArticleId ? readArticleById(cfg.activeArticleId) : null;
      return {
        ok: true,
        skills,
        projects,
        config: cfg,
        articles: listArticles(),
        pushedArticle,
        activeArticle: activeDoc,
        note: String(req?.note || '')
      };
    }

    if (action === 'setDefaults') {
      const cfg = loadConfig();
      if (typeof req?.onboardingCompleted === 'boolean') cfg.onboardingCompleted = req.onboardingCompleted;
      if (typeof req?.defaultImageSkillId === 'string') cfg.defaultImageSkillId = req.defaultImageSkillId.trim();
      saveConfig(cfg);
      return { ok: true, config: cfg };
    }

    if (action === 'saveArticle') {
      const record = upsertArticle(req?.article || {}, {
        pushVersion: Boolean(req?.pushVersion),
        versionNote: String(req?.versionNote || '')
      });
      return { ok: true, article: record, articles: listArticles() };
    }

    if (action === 'loadArticle') {
      const doc = readArticleById(req?.id);
      if (!doc) return { ok: false, error: '未找到该作品' };
      const cfg = loadConfig();
      cfg.activeArticleId = doc.id;
      saveConfig(cfg);
      return { ok: true, article: doc };
    }

    if (action === 'deleteArticle') {
      const safeId = String(req?.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const p = path.join(articlesDir, `${safeId}.json`);
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {}
      return { ok: true, articles: listArticles() };
    }

    if (action === 'pickLocalFolder') {
      if (process.platform !== 'darwin') return { ok: false, error: '请直接在左侧对话框中告知文件夹路径' };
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
      if (process.platform !== 'darwin') return { ok: false, error: '请将本地 Markdown 拖入或粘贴进画布' };
      try {
        const picked = await runOsascript(
          'POSIX path of (choose file of type {"md", "markdown", "txt", "public.plain-text"} with prompt "选择本地 Markdown 文章")'
        );
        if (!picked || !fs.existsSync(picked)) return { ok: false, cancelled: true };
        const raw = fs.readFileSync(picked, 'utf8');
        const h1 = (raw.match(/^#\s+(.+)$/m)?.[1] || path.basename(picked, path.extname(picked))).trim();
        const body = raw.replace(/^\s*#\s+[^\r\n]+\r?\n+/, '');
        const record = upsertArticle(
          { title: h1, markdown: body, projectPath: path.dirname(picked) },
          { pushVersion: true, versionNote: `导入 ${path.basename(picked)}` }
        );
        return { ok: true, article: record, articles: listArticles(), filePath: picked };
      } catch (err) {
        if (/User canceled|-128/i.test(String(err?.message || ''))) return { ok: false, cancelled: true };
        return { ok: false, error: '无法读取本地文件' };
      }
    }

    if (action === 'saveToDisk') {
      const title = String(req?.title || 'article').trim();
      const markdown = String(req?.markdown || '');
      const fullContent = `# ${title}\n\n${markdown}`.trim() + '\n';
      const targetPath = String(req?.targetPath || '').trim();

      if (targetPath) {
        const resolved = path.resolve(targetPath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, fullContent, 'utf8');
        return { ok: true, filePath: resolved };
      }

      if (process.platform === 'darwin') {
        try {
          const safeName = `${title.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'article'}.md`;
          const chosen = await runOsascript(
            `POSIX path of (choose file name with prompt "保存 Markdown 文章到项目或本地" default name "${safeName}")`
          );
          if (!chosen) return { ok: false, cancelled: true };
          fs.mkdirSync(path.dirname(chosen), { recursive: true });
          fs.writeFileSync(chosen, fullContent, 'utf8');
          return { ok: true, filePath: chosen };
        } catch (err) {
          if (/User canceled|-128/i.test(String(err?.message || ''))) return { ok: false, cancelled: true };
          return { ok: false, error: '保存取消或失败' };
        }
      }
      return { ok: false, error: '请指定保存文件路径' };
    }

    return { ok: false, error: `未知操作: ${action}` };
  }

  return { handleRequest, studioDir };
}
