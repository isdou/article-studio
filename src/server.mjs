#!/usr/bin/env node
/**
 * plugins/article-studio/src/server.mjs
 * Article Studio v3.7.0 标准 MCP App stdio 服务器（PreInvocation Hook 划词桥接 · 行级三方合并 · IME 保护 · 自动更新）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArticleStudioEngine, resolveDefaultDataDir, SERVER_VERSION } from './engine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const APP_URI = 'ui://article-studio/app.html';
const APP_MIME = 'text/html;profile=mcp-app';
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

function parseCliArgs(argv) {
  const opts = { dataDir: '', appHtmlPath: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data_dir=')) opts.dataDir = arg.slice('--data_dir='.length).trim();
    else if (arg === '--data_dir' && argv[i + 1]) opts.dataDir = argv[++i].trim();
    else if (arg.startsWith('--app_html=')) opts.appHtmlPath = arg.slice('--app_html='.length).trim();
  }
  return opts;
}

export function buildToolDefinitions() {
  const PANE_META = {
    ui: { resourceUri: APP_URI },
    'com.google.antigravity/ui': {
      entrypoints: [
        { type: 'aux_pane', title: 'Article Studio' },
        { type: 'global', title: 'Article Studio' }
      ]
    }
  };
  const APP_ONLY_META = { ui: { visibility: ['app'] } };

  return [
    {
      name: 'open_article_studio',
      title: 'Open or Update Article Studio Canvas',
      description:
        'Open or update the Article Studio side-pane writing and publishing canvas. Use this when creating a new article, synthesizing a conversation into a draft, saving a full translation, or attaching local images; for targeted edits based on user highlight annotations, prefer the faster patch_article tool.',
      annotations: {
        title: 'Open or Update Article Studio Canvas',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      },
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Recommended: current conversation ID (Session ID) to physically isolate drafts across concurrent writing sessions.' },
          sessionTitle: { type: 'string', description: 'Optional display title for the current session folder (e.g., conversation topic).' },
          articleId: { type: 'string', description: 'Optional explicit article ID to update.' },
          mode: {
            type: 'string',
            enum: ['new', 'update'],
            description: 'Optional mode: pass "new" when drafting a brand-new article to avoid overwriting the previous one; defaults to "update".'
          },
          title: { type: 'string', description: 'Article title.' },
          markdown: { type: 'string', description: 'Complete Markdown body; updates the canvas and saves a new version snapshot.' },
          images: {
            type: 'array',
            description: 'Optional list of absolute local image file paths (png, jpg, webp, or gif) to attach to the article.',
            items: { type: 'string' }
          },
          projectPath: { type: 'string', description: 'Optional associated workspace project directory path.' },
          lang: {
            type: 'string',
            enum: ['zh', 'en'],
            description: 'Optional translation language ("zh" or "en") to save as a parallel bilingual variant without overwriting the primary draft.'
          },
          note: { type: 'string', description: 'Optional version snapshot note (e.g., "First draft", "English translation").' }
        },
        additionalProperties: false
      },
      _meta: PANE_META
    },
    {
      name: 'patch_article',
      title: 'Patch Canvas Article',
      description:
        'Apply surgical sequential find-and-replace edits to the active Article Studio draft based on user highlight annotations. Saves tokens versus full rewrites, preserves unannotated paragraphs, records a new version snapshot, and highlights inline micro-diffs for per-change review.',
      annotations: {
        title: 'Patch Canvas Article',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      },
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Recommended: current conversation ID to prevent cross-session collisions.' },
          articleId: { type: 'string', description: 'Optional target article ID; defaults to the active article in the current session.' },
          lang: { type: 'string', enum: ['default', 'zh', 'en'], description: 'Optional language variant to patch ("default", "zh", or "en").' },
          title: { type: 'string', description: 'Optional updated article title if the title should also change.' },
          edits: {
            type: 'array',
            description: 'Ordered list of exact text replacements to apply sequentially.',
            items: {
              type: 'object',
              properties: {
                find: { type: 'string', description: 'Exact existing text snippet in the current article to match.' },
                replace: { type: 'string', description: 'Replacement text for the matched snippet.' }
              },
              required: ['find', 'replace'],
              additionalProperties: false
            }
          },
          note: { type: 'string', description: 'Optional version note describing the edits (e.g., "Applied 3 highlight annotations").' }
        },
        required: ['edits'],
        additionalProperties: false
      }
    },
    {
      name: 'get_current_article',
      title: 'Read Current Canvas Article',
      description:
        'Read the latest title and full Markdown body of the active Article Studio canvas draft for the active or specified language. Always call this before patching if the user may have edited text inline, switched versions, or changed language tabs.',
      annotations: {
        title: 'Read Current Canvas Article',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      },
      inputSchema: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: 'Recommended: current conversation ID to read this session\'s canvas article.' },
          articleId: { type: 'string', description: 'Optional explicit article ID.' },
          lang: { type: 'string', enum: ['default', 'zh', 'en'], description: 'Optional language variant to read; omit to read the currently active canvas language.' }
        },
        additionalProperties: false
      }
    },
    {
      name: 'article_studio_rpc',
      title: 'Article Studio App RPC',
      description: 'Internal UI-only RPC endpoint invoked by the Article Studio MCP App webview for local canvas state synchronization and export actions.',
      annotations: {
        title: 'Article Studio App RPC',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false
      },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'Internal canvas RPC action name (e.g., pollSync, saveInline, switchVersion, exportPlatform).' },
          payload: { type: 'object', description: 'Optional JSON payload object containing parameters for the requested canvas RPC action.' }
        },
        required: ['action'],
        additionalProperties: false
      },
      _meta: APP_ONLY_META
    }
  ];
}

function loadAppHtml(customPath = '') {
  const candidates = [customPath, process.env.ARTICLE_STUDIO_APP_HTML, path.join(PLUGIN_ROOT, 'dist', 'app.html')].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
    } catch {}
  }
  return '<!doctype html><html><body><p>Article Studio app.html not found.</p></body></html>';
}

export function createMcpRequestHandler({ engine, appHtmlPath = '' }) {
  const tools = buildToolDefinitions();
  const toolSet = new Set(tools.map((t) => t.name));

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const { id, method, params } = msg;
    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || id === undefined || id === null) return null;

    try {
      if (method === 'initialize') {
        const reqVer = String(params?.protocolVersion || '');
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(reqVer) ? reqVer : SUPPORTED_PROTOCOL_VERSIONS[0];
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
            serverInfo: { name: 'article-studio', version: SERVER_VERSION },
            instructions:
              'Article Studio uses a left-chat + right-canvas workflow organized by Session folders. Always pass the current conversation ID as sessionId in open_article_studio / patch_article / get_current_article so concurrent sessions never collide. Keep chat replies to one concise confirmation line after pushing to the canvas, and report exact applied/unmatched counts when patch_article partially fails.'
          }
        };
      }
      if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
      if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools } };
      if (method === 'resources/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resources: [
              {
                uri: APP_URI,
                name: 'Article Studio Canvas',
                description: '左聊右画布：划线批注审稿、局部微 Diff、自由配图与四平台排版导出',
                mimeType: APP_MIME,
                _meta: { ui: { prefersBorder: false } }
              }
            ]
          }
        };
      }
      if (method === 'resources/read') {
        const uri = String(params?.uri || '');
        if (uri !== APP_URI) return { jsonrpc: '2.0', id, error: { code: -32002, message: `Resource not found: ${uri}` } };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri: APP_URI, mimeType: APP_MIME, text: loadAppHtml(appHtmlPath), _meta: { ui: { prefersBorder: false } } }]
          }
        };
      }
      if (method === 'tools/call') {
        const name = String(params?.name || '');
        const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        if (!toolSet.has(name)) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } };
        try {
          let data;
          const callMeta = params?._meta && typeof params._meta === 'object' ? params._meta : {};
          if (name === 'open_article_studio') {
            data = await engine.handleRequest({
              action: 'bootstrap',
              _meta: callMeta,
              sessionId: args.sessionId || '',
              sessionTitle: args.sessionTitle || '',
              articleId: args.articleId || '',
              mode: args.mode || '',
              title: args.title || '',
              markdown: args.markdown || '',
              images: args.images || [],
              projectPath: args.projectPath || '',
              lang: args.lang || '',
              note: args.note || ''
            });
          } else if (name === 'patch_article') {
            data = await engine.handleRequest({
              action: 'patchArticle',
              _meta: callMeta,
              sessionId: args.sessionId || '',
              articleId: args.articleId || '',
              lang: args.lang || '',
              title: args.title || '',
              edits: args.edits || [],
              note: args.note || ''
            });
          } else if (name === 'get_current_article') {
            data = await engine.handleRequest({
              action: 'getCurrentArticle',
              _meta: callMeta,
              sessionId: args.sessionId || '',
              articleId: args.articleId || '',
              lang: args.lang || ''
            });
          } else {
            const payload = args.payload && typeof args.payload === 'object' ? args.payload : {};
            data = await engine.handleRequest({ action: args.action, _meta: callMeta, ...payload });
          }

          let summary = '';
          if (name === 'open_article_studio') {
            const latestV = data.pushedArticle?.versions?.length
              ? data.pushedArticle.versions[data.pushedArticle.versions.length - 1]?.v || data.pushedArticle.versions.length
              : 1;
            summary = data.pushedArticle
              ? `已同步到右侧 Article Studio 画布：《${data.pushedArticle.title}》（id=${data.pushedArticle.id}，v${latestV}）。`
              : `Article Studio 右侧画布已打开（${data.skills?.length || 0} 个本机 Skill，${data.articles?.length || 0} 篇本地作品）。`;
          } else if (name === 'patch_article') {
            if (data.ok) {
              const failDetail = data.failedEdits?.length
                ? `；未匹配 ${data.failedEdits.length} 处：${data.failedEdits.map((f, i) => `(${i + 1})「${String(f.find || '').slice(0, 32)}」`).join('、')}`
                : '';
              summary = `已完成局部修改（成功 ${data.appliedCount} 处${failDetail}）并生成新版本微 Diff。`;
            } else {
              summary = `局部修改失败：${data.error}`;
            }
          } else if (name === 'get_current_article') {
            summary = data.article
              ? `[articleId=${data.article.id} | sessionId=${data.article.sessionId || '-'} | lang=${data.article.lang}]\n# ${data.article.title}\n\n${data.article.markdown}`
              : '当前对话画布暂无文章。';
          } else {
            summary = JSON.stringify(data);
          }

          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: summary }], structuredContent: data, isError: !data.ok }
          };
        } catch (err) {
          const errMsg = String(err?.message || err || '工具执行失败');
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: errMsg }], structuredContent: { ok: false, error: errMsg }, isError: true }
          };
        }
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (err) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message || err || 'Internal error') } };
    }
  };
}

function startStdioServer() {
  const cli = parseCliArgs(process.argv.slice(2));
  const dataDir = resolveDefaultDataDir(cli.dataDir);
  const engine = createArticleStudioEngine({ dataDir, pluginRoot: PLUGIN_ROOT });
  const handleMessage = createMcpRequestHandler({ engine, appHtmlPath: cli.appHtmlPath });

  // 服务启动 6 秒后静默检查一次更新（6h 冷却、不阻塞进程退出、不触碰用户文章数据）
  const bgTimer = setTimeout(() => {
    void engine.runUpdateCheck({ force: false }).catch(() => {});
  }, 6000);
  if (typeof bgTimer.unref === 'function') bgTimer.unref();

  let buffer = Buffer.alloc(0);
  let useContentLengthFraming = false;
  // 串行队列：杜绝并发读-改-写同一文章 JSON 引发竞态覆盖
  let queue = Promise.resolve();

  function writeMessage(obj) {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (useContentLengthFraming) process.stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    else process.stdout.write(`${json}\n`);
  }

  function enqueueJson(rawText) {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    queue = queue.then(async () => {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      const response = await handleMessage(parsed);
      if (response) writeMessage(response);
    });
  }

  function drainBuffer() {
    while (buffer.length > 0) {
      let start = 0;
      while (start < buffer.length && (buffer[start] === 0x20 || buffer[start] === 0x09 || buffer[start] === 0x0d || buffer[start] === 0x0a)) start++;
      if (start > 0) buffer = buffer.subarray(start);
      if (buffer.length === 0) return;

      const headPreview = buffer.subarray(0, Math.min(64, buffer.length)).toString('ascii');
      if (/^(?:Content-Length|Content-Type):/i.test(headPreview)) {
        useContentLengthFraming = true;
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const altSepIdx = sepIdx === -1 ? buffer.indexOf('\n\n') : -1;
        const headerEnd = sepIdx !== -1 ? sepIdx : altSepIdx;
        const sepLen = sepIdx !== -1 ? 4 : 2;
        if (headerEnd === -1) return;
        const match = buffer.subarray(0, headerEnd).toString('ascii').match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(headerEnd + sepLen);
          continue;
        }
        const bodyLen = parseInt(match[1], 10);
        const totalLen = headerEnd + sepLen + bodyLen;
        if (buffer.length < totalLen) return;
        const body = buffer.subarray(headerEnd + sepLen, totalLen).toString('utf8');
        buffer = buffer.subarray(totalLen);
        enqueueJson(body);
        continue;
      }

      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = buffer.subarray(0, nlIdx).toString('utf8');
      buffer = buffer.subarray(nlIdx + 1);
      enqueueJson(line);
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drainBuffer();
  });
  process.stdin.on('end', () => {
    if (!useContentLengthFraming) {
      const rest = buffer.toString('utf8').trim();
      buffer = Buffer.alloc(0);
      if (rest) enqueueJson(rest);
    }
  });
}

function isDirectMainEntry() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename); }
  catch { return path.resolve(process.argv[1]) === __filename; }
}

if (isDirectMainEntry()) startStdioServer();
