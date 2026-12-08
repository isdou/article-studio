#!/usr/bin/env node
/**
 * plugins/article-studio/src/hook.mjs
 * Antigravity Lifecycle Hook（SessionStart + PreInvocation）
 *
 * 作用：
 * 1. 读取用户在右侧 Article Studio 刚刚划选的原文与未发送批注（按 conversationId 隔离）
 * 2. 在每轮首次调用模型（invocationNum === 0）时，静默通过 systemMessage 注入精炼上下文
 *    让用户划词后直接在左侧说「润色这段」「改短一点」即可精准命中，聊天气泡零技术咒语！
 * 3. 记录最新活跃 conversationId，辅助右侧画布无感感知当前会话
 *
 * 严格遵循 Antigravity protojson 契约：仅输出合法字段，异常 fail-open 返回 {}
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SELECTION_TTL_MS = 5 * 60 * 1000; // 选区 5 分钟内有效，避免陈旧划词污染无关对话
const UNBOUND_TTL_MS = 2 * 60 * 1000; // 未绑定会话的兜底选区 2 分钟内有效

function resolveDataDir() {
  const candidates = [process.env.PLUGIN_DATA, process.env.ARTICLE_STUDIO_DATA_DIR];
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    if (s && !/\$\{[^}]+\}/.test(s)) return path.resolve(s);
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'article-studio');
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {}
}

function normalizeId(raw) {
  return String(raw || '').trim().replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 96);
}

function shortHash(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 10);
}

/** 纯函数处理逻辑（同时导出供单元测试直接调用） */
export function processHookPayload(payload, { dataDir = resolveDataDir(), now = Date.now() } = {}) {
  if (!payload || typeof payload !== 'object') return {};
  const eventName = String(payload.hookEventName || '');
  const convId = normalizeId(payload.conversationId || '');
  const livePath = path.join(dataDir, 'live-context.json');
  const configPath = path.join(dataDir, 'config.json');
  const articlesDir = path.join(dataDir, 'articles');

  const live = readJsonSafe(livePath, { bySession: {}, lastConversationId: '', lastHookAt: 0 });
  if (!live.bySession || typeof live.bySession !== 'object') live.bySession = {};

  // 记录最新活跃对话 ID（供右侧画布启动时参考）
  if (convId && (live.lastConversationId !== convId || now - (live.lastHookAt || 0) > 5000)) {
    live.lastConversationId = convId;
    live.lastHookAt = now;
    writeJsonSafe(livePath, live);
  }

  // SessionStart 仅记录会话，不注入冗余消息
  if (eventName === 'SessionStart') return {};

  // PreInvocation 仅在每轮首次调用模型（invocationNum === 0）注入，防止工具循环重复注入
  if (eventName !== 'PreInvocation') return {};
  const invNum = Number(payload.invocationNum ?? 0);
  if (invNum !== 0) return {};

  const cfg = readJsonSafe(configPath, {});
  const sessionEntry = (convId && live.bySession[convId]) || null;
  const unboundEntry = live.bySession.__unbound__ || null;

  // 选择最相关的实时选区条目：优先本会话精确匹配，其次 2 分钟内未绑定会话的新鲜划词
  let activeSelEntry = null;
  if (sessionEntry?.selection?.quote && now - (sessionEntry.selection.at || 0) <= SELECTION_TTL_MS) {
    activeSelEntry = sessionEntry;
  } else if (unboundEntry?.selection?.quote && now - (unboundEntry.selection.at || 0) <= UNBOUND_TTL_MS) {
    activeSelEntry = unboundEntry;
  }

  // 解析本会话当前绑定的活跃文章
  const targetArticleId =
    activeSelEntry?.articleId ||
    (convId && cfg.activeArticleBySession?.[convId]) ||
    '';

  const doc = targetArticleId
    ? readJsonSafe(path.join(articlesDir, `${String(targetArticleId).replace(/[^a-zA-Z0-9_-]/g, '')}.json`), null)
    : null;

  const langKey = activeSelEntry?.lang === 'en' ? 'en' : doc?.activeLang === 'en' ? 'en' : 'default';
  const pendingAnns = Array.isArray(doc?.annotationsByLang?.[langKey]) ? doc.annotationsByLang[langKey] : [];
  const hasFreshSel = Boolean(activeSelEntry?.selection?.quote);
  const hasPendingAnns = pendingAnns.length > 0;

  // 若既没有新鲜划词，也没有未发送批注，且本会话没有关联文章 -> 零注入，完全不干扰日常编码对话
  if (!hasFreshSel && !hasPendingAnns && !doc) return {};

  // 若没有新鲜划词也没有未发送批注，只有关联文章：仅当用户本轮话语看起来像在操作文章时才轻注入锚点
  const userText = String(payload.lastUserInput || '');
  const looksLikeArticleEdit = /文章|改|润色|精简|重写|翻译|英文|配图|这段|这句|标题|开头|结尾|画布|批注|定稿|扩写|删掉|换个说法/.test(userText);
  if (!hasFreshSel && !hasPendingAnns && !looksLikeArticleEdit) return {};

  const title =
    (langKey === 'en' && doc?.translations?.en?.title) ||
    doc?.title ||
    activeSelEntry?.title ||
    '当前画布文章';

  // 去重：如果完全相同的一条划词刚刚已经注入过，且本轮既无新划词又像无关话题则跳过
  const sig = shortHash(
    JSON.stringify({
      artId: doc?.id || targetArticleId,
      langKey,
      quote: hasFreshSel ? activeSelEntry.selection.quote : '',
      selAt: hasFreshSel ? activeSelEntry.selection.at : 0,
      annCount: pendingAnns.length
    })
  );
  if (!hasPendingAnns && hasFreshSel && live.bySession[convId]?.lastInjectedSig === sig && !looksLikeArticleEdit) {
    return {};
  }

  const lines = [
    '[Article Studio 实时画布上下文]',
    `当前对话（sessionId=${convId || 'current'}）右侧画布正在打开：《${title}》（articleId=${doc?.id || targetArticleId || 'current'}，lang=${langKey}，revision=${doc?.revision || 1}）。`
  ];

  if (hasFreshSel) {
    const q = String(activeSelEntry.selection.quote).slice(0, 600);
    lines.push(`用户刚刚在右侧画布划选了以下片段：\n「${q}」`);
    if (activeSelEntry.selection.prefix || activeSelEntry.selection.suffix) {
      lines.push(
        `前后文锚点：…${String(activeSelEntry.selection.prefix || '').slice(-40)}[选区]${String(activeSelEntry.selection.suffix || '').slice(0, 40)}…`
      );
    }
  }

  if (hasPendingAnns) {
    const annLines = pendingAnns
      .slice(0, 12)
      .map((a, i) => `${i + 1}. 「${String(a.quote || '').slice(0, 120)}」 → ${String(a.comment || '').slice(0, 200)}`);
    lines.push(`右侧画布当前暂存的 ${pendingAnns.length} 条划线批注：\n${annLines.join('\n')}`);
    if (doc?.annSummaryPrompt) lines.push(`整体补充要求：${String(doc.annSummaryPrompt).slice(0, 300)}`);
  }

  lines.push(
    '若用户本轮是在要求修改、润色、删改、翻译或配图这篇稿件，请直接操作该文章（局部改句优先调用 `patch_article` 并传入上述 `sessionId`、`articleId`、`lang`；整篇重写/译文/配图调用 `open_article_studio`），完成后仅回复 1 行简短确认，勿在聊天流里输出全文。若用户本轮在聊其他无关任务，忽略此上下文即可。'
  );

  // 记录本轮注入指纹
  if (convId) {
    live.bySession[convId] = Object.assign({}, live.bySession[convId] || {}, { lastInjectedSig: sig });
    writeJsonSafe(livePath, live);
  }

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: lines.join('\n\n')
        }
      }
    ]
  };
}

async function runCli() {
  let raw = '';
  for await (const chunk of process.stdin) {
    raw += chunk;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    process.stdout.write('{}\n');
    return;
  }
  let payload;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    process.stdout.write('{}\n');
    return;
  }
  const result = processHookPayload(payload);
  process.stdout.write(`${JSON.stringify(result || {})}\n`);
}

function isDirectMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectMain()) {
  runCli().catch(() => {
    process.stdout.write('{}\n');
  });
}
