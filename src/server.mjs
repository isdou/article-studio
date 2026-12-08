#!/usr/bin/env node
/**
 * plugins/article-studio/src/server.mjs
 * Article Studio 标准 MCP App stdio 服务器（路线 A：左聊右画布 · 零外部依赖）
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
      title: 'Article Studio',
      description:
        '打开或更新右侧 Article Studio 审稿与排版画布。左侧主对话写完文章、按划线批注改完文章、或用本机配图 Skill 生完图片后，调用此工具传入 title / markdown / images 即可实时刷新右侧画布并记录版本。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '文章标题' },
          markdown: { type: 'string', description: '完整 Markdown 正文（传入后自动更新画布并记录新版本）' },
          images: {
            type: 'array',
            description: '可选：本机生成的配图绝对路径列表，传入后自动展示在画布与多平台排版中',
            items: { type: 'string' }
          },
          projectPath: { type: 'string', description: '可选：当前关联项目目录路径' },
          lang: { type: 'string', enum: ['zh', 'en'], description: '可选：保存为该文章的英文/中文翻译版本（不覆盖原稿，画布自动开启 中/EN 一键切换）' },
          note: { type: 'string', description: '可选：本次更新的版本说明（如「初稿」「英文版」「已按 3 处批注修改」）' }
        },
        additionalProperties: false
      },
      _meta: PANE_META
    },
    {
      name: 'get_current_article',
      title: '读取当前画布文章',
      description: '读取右侧 Article Studio 画布当前正在编辑的完整标题与 Markdown 正文（当对话中仅收到划线批注而尚未包含全文时调用）。',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      }
    },
    {
      name: 'article_studio_rpc',
      title: 'Article Studio App RPC',
      description: 'Internal RPC endpoint called by the Article Studio MCP App UI.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          payload: { type: 'object' }
        },
        required: ['action']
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
              'Article Studio uses a left-chat + right-canvas workflow. When drafting, revising from highlight annotations, or generating images for an article, always call open_article_studio with the updated title, full markdown, and any generated image file paths so the right canvas updates live.'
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
                description: '左聊右画布：划线批注审稿、自由配图与多平台排版导出',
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
          if (name === 'open_article_studio') {
            data = await engine.handleRequest({
              action: 'bootstrap',
              title: args.title || '',
              markdown: args.markdown || '',
              images: args.images || [],
              projectPath: args.projectPath || '',
              lang: args.lang || '',
              note: args.note || ''
            });
          } else if (name === 'get_current_article') {
            const boot = await engine.handleRequest({ action: 'bootstrap' });
            data = { ok: true, article: boot.activeArticle || null };
          } else {
            const payload = args.payload && typeof args.payload === 'object' ? args.payload : {};
            data = await engine.handleRequest({ action: args.action, ...payload });
          }
          const summary =
            name === 'open_article_studio'
              ? data.pushedArticle
                ? `已同步到右侧 Article Studio 画布：《${data.pushedArticle.title}》（v${data.pushedArticle.versions?.length || 1}，${String(data.pushedArticle.markdown || '').replace(/\s+/g, '').length} 字）。`
                : `Article Studio 右侧画布已打开（已扫描 ${data.skills?.length || 0} 个本机 Skill，${data.articles?.length || 0} 篇本地作品）。`
              : name === 'get_current_article'
                ? data.article
                  ? `# ${data.article.title}\n\n${data.article.markdown}`
                  : '当前画布暂无文章。'
                : JSON.stringify(data);
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: summary }], structuredContent: data, isError: false }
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
  const dataDir = cli.dataDir ? path.resolve(cli.dataDir) : resolveDefaultDataDir();
  const engine = createArticleStudioEngine({ dataDir });
  const handleMessage = createMcpRequestHandler({ engine, appHtmlPath: cli.appHtmlPath });

  let buffer = Buffer.alloc(0);
  let useContentLengthFraming = false;

  function writeMessage(obj) {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (useContentLengthFraming) process.stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    else process.stdout.write(`${json}\n`);
  }

  async function processJsonLine(rawText) {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const response = await handleMessage(parsed);
    if (response) writeMessage(response);
  }

  function drainBuffer() {
    while (buffer.length > 0) {
      let start = 0;
      while (start < buffer.length && (buffer[start] === 0x20 || buffer[start] === 0x09 || buffer[start] === 0x0d || buffer[start] === 0x0a)) start++;
      if (start > 0) buffer = buffer.subarray(start);
      if (buffer.length === 0) return;

      const headPreview = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
      if (/^Content-Length:/i.test(headPreview)) {
        useContentLengthFraming = true;
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const altSepIdx = sepIdx === -1 ? buffer.indexOf('\n\n') : -1;
        const headerEnd = sepIdx !== -1 ? sepIdx : altSepIdx;
        const sepLen = sepIdx !== -1 ? 4 : 2;
        if (headerEnd === -1) return;
        const match = buffer.subarray(0, headerEnd).toString('ascii').match(/Content-Length:\s*(\d+)/i);
        if (!match) { buffer = buffer.subarray(headerEnd + sepLen); continue; }
        const bodyLen = parseInt(match[1], 10);
        const totalLen = headerEnd + sepLen + bodyLen;
        if (buffer.length < totalLen) return;
        const body = buffer.subarray(headerEnd + sepLen, totalLen).toString('utf8');
        buffer = buffer.subarray(totalLen);
        void processJsonLine(body);
        continue;
      }

      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = buffer.subarray(0, nlIdx).toString('utf8');
      buffer = buffer.subarray(nlIdx + 1);
      void processJsonLine(line);
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drainBuffer();
  });
  process.stdin.on('end', () => {
    const rest = buffer.toString('utf8').trim();
    buffer = Buffer.alloc(0);
    if (rest) void processJsonLine(rest);
  });
}

function isDirectMainEntry() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename); }
  catch { return path.resolve(process.argv[1]) === __filename; }
}

if (isDirectMainEntry()) startStdioServer();
