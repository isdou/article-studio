import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  SERVER_VERSION,
  applyPanguSpacing,
  resolveDefaultDataDir,
  extractH1AndBody,
  fileUriToLocalPath,
  detectImageMimeFromBuffer,
  applyMarkdownPatches,
  threeWayMergeLines,
  createArticleStudioEngine
} from '../src/engine.mjs';
import { compareSemver } from '../src/updater.mjs';
import { processHookPayload } from '../src/hook.mjs';
import { createMcpRequestHandler } from '../src/server.mjs';

// 1x1 透明合法 PNG（用于测试图片魔数校验与资产落盘）
const VALID_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const VALID_PNG_BUFFER = Buffer.from(VALID_PNG_BASE64, 'base64');
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BASE64}`;

test('resolveDefaultDataDir blocks unexpanded ${PLUGIN_DATA} placeholder', () => {
  const prev = process.env.ARTICLE_STUDIO_DATA_DIR;
  try {
    process.env.ARTICLE_STUDIO_DATA_DIR = '${PLUGIN_DATA}';
    const resolved = resolveDefaultDataDir('${PLUGIN_DATA}');
    assert.ok(!resolved.includes('${PLUGIN_DATA}'));
    assert.ok(resolved.endsWith(path.join('plugin-data', 'article-studio')));
  } finally {
    if (prev === undefined) delete process.env.ARTICLE_STUDIO_DATA_DIR;
    else process.env.ARTICLE_STUDIO_DATA_DIR = prev;
  }
});

test('extractH1AndBody strips frontmatter and preserves # comments inside fenced code blocks', () => {
  const md = [
    '---',
    'title: Frontmatter Title',
    'date: 2026-12-08',
    '---',
    '',
    '```bash',
    '# this is a bash comment, NOT an H1',
    'echo "hello"',
    '```',
    '',
    '# 真正的文章标题',
    '',
    '正文第一段。'
  ].join('\n');

  const out = extractH1AndBody(md);
  assert.equal(out.title, '真正的文章标题');
  assert.ok(out.body.includes('# this is a bash comment, NOT an H1'));
  assert.ok(!out.body.includes('date: 2026-12-08'));
  assert.ok(!out.body.includes('# 真正的文章标题'));
});

test('fileUriToLocalPath decodes file:// URI cleanly', () => {
  const localPath = fileUriToLocalPath('file:///Users/test/my%20project');
  assert.equal(localPath, '/Users/test/my project');
  assert.equal(fileUriToLocalPath('/plain/path'), '/plain/path');
});

test('detectImageMimeFromBuffer identifies PNG and rejects fake text disguised as PNG', () => {
  assert.equal(detectImageMimeFromBuffer(VALID_PNG_BUFFER), 'image/png');
  assert.equal(detectImageMimeFromBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), '');
  assert.equal(detectImageMimeFromBuffer(Buffer.from('SECRET_API_KEY=123456')), '');
});

test('applyMarkdownPatches supports exact match, whitespace-tolerant match, and reports failed edits', () => {
  const source = '第一段原文内容。\n\n第二段包含   多余空格  和细节。\n\n第三段保持不动。';
  const { markdown, appliedDiffs, failedEdits } = applyMarkdownPatches(source, [
    { find: '第一段原文内容。', replace: '第一段重构后的锋利表达。' },
    { find: '第二段包含 多余空格 和细节。', replace: '第二段精炼后的细节。' },
    { find: '根本不存在的段落', replace: '不应生效' }
  ]);

  assert.equal(appliedDiffs.length, 2);
  assert.equal(failedEdits.length, 1);
  assert.ok(markdown.includes('第一段重构后的锋利表达。'));
  assert.ok(markdown.includes('第二段精炼后的细节。'));
  assert.ok(markdown.includes('第三段保持不动。'));
});

test('MCP server v2.1.0 exposes open_article_studio, patch_article, get_current_article and handles full lifecycle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v21-lifecycle-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });
    const handle = createMcpRequestHandler({ engine });

    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
    assert.equal(init.result.serverInfo.name, 'article-studio');
    assert.equal(init.result.serverInfo.version, SERVER_VERSION);
    assert.equal(SERVER_VERSION, '3.7.0');

    const listed = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = listed.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('open_article_studio'));
    assert.ok(toolNames.includes('patch_article'));
    assert.ok(toolNames.includes('get_current_article'));

    const openTool = listed.result.tools.find((t) => t.name === 'open_article_studio');
    const patchTool = listed.result.tools.find((t) => t.name === 'patch_article');
    assert.equal(openTool._meta.ui.resourceUri, 'ui://article-studio/app.html');
    assert.equal(patchTool._meta, undefined);

    // 1. 创建第一篇文章
    const a1 = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'open_article_studio',
        arguments: {
          mode: 'new',
          title: '第一篇原稿',
          markdown: '# 第一篇原稿\n\n这里是第一句。\n\n这里是第二句。',
          note: '初稿'
        }
      }
    });
    const firstId = a1.result.structuredContent.pushedArticle.id;
    assert.equal(a1.result.structuredContent.pushedArticle.versions.length, 1);

    // 2. patch_article 局部精准修改并产出 lastDiffs
    const patched = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'patch_article',
        arguments: {
          edits: [{ find: '这里是第一句。', replace: '这里是改得更狠的第一句。' }],
          note: '局部润色 1 处'
        }
      }
    });
    assert.equal(patched.result.structuredContent.ok, true);
    assert.equal(patched.result.structuredContent.appliedCount, 1);
    assert.equal(patched.result.structuredContent.pushedArticle.lastDiffs.length, 1);
    assert.equal(patched.result.structuredContent.pushedArticle.versions.length, 2);
    assert.ok(patched.result.structuredContent.pushedArticle.markdown.includes('这里是改得更狠的第一句。'));
    assert.ok(patched.result.structuredContent.pushedArticle.markdown.includes('这里是第二句。'));

    // 3. 推送英文版 -> 校验双语无损存储 & get_current_article 自动返回当前激活英文版
    const en = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'open_article_studio',
        arguments: {
          title: 'First Draft EN',
          markdown: '# First Draft EN\n\nHere is sentence one.\n\nHere is sentence two.',
          lang: 'en',
          note: '英文版'
        }
      }
    });
    assert.equal(en.result.structuredContent.pushedArticle.activeLang, 'en');
    assert.equal(en.result.structuredContent.pushedArticle.translations.en.title, 'First Draft EN');
    assert.equal(en.result.structuredContent.pushedArticle.title, '第一篇原稿');

    const curEn = await handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'get_current_article', arguments: {} }
    });
    assert.equal(curEn.result.structuredContent.article.lang, 'en');
    assert.equal(curEn.result.structuredContent.article.title, 'First Draft EN');

    // 4. 在前端手工保存英文修改，验证 translations.en 被持久化不丢失
    const saveEn = await handle({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'article_studio_rpc',
        arguments: {
          action: 'saveArticle',
          payload: {
            article: {
              id: firstId,
              title: '第一篇原稿',
              markdown: '这里是改得更狠的第一句。\n\n这里是第二句。',
              activeLang: 'en',
              translations: {
                en: {
                  title: 'First Draft EN Edited',
                  markdown: 'Here is edited sentence one.\n\nHere is sentence two.'
                }
              }
            }
          }
        }
      }
    });
    assert.equal(saveEn.result.structuredContent.article.translations.en.title, 'First Draft EN Edited');

    // 5. 修改中文后，验证 translations.en.stale 自动变为 true
    const editZh = await handle({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'article_studio_rpc',
        arguments: {
          action: 'saveArticle',
          payload: {
            article: {
              id: firstId,
              title: '第一篇原稿',
              markdown: '中文正文发生了实质变化。\n\n这里是第二句。',
              activeLang: 'default'
            },
            pushVersion: true,
            versionNote: '中文大改'
          }
        }
      }
    });
    assert.equal(editZh.result.structuredContent.article.translations.en.stale, true);

    // 6. mode: "new" 和 clearActiveArticle 绝不覆盖第一篇文章
    const a2 = await handle({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'open_article_studio',
        arguments: {
          mode: 'new',
          title: '第二篇全新文章',
          markdown: '全新内容。'
        }
      }
    });
    const secondId = a2.result.structuredContent.pushedArticle.id;
    assert.notEqual(secondId, firstId);
    assert.equal(a2.result.structuredContent.articles.length, 2);

    // 7. 删除当前激活文章后 activeArticleId 必须清空
    const del = await handle({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'article_studio_rpc',
        arguments: { action: 'deleteArticle', payload: { id: secondId } }
      }
    });
    assert.equal(del.result.structuredContent.clearedActive, true);
    const afterDelCur = await handle({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'get_current_article', arguments: {} }
    });
    assert.equal(afterDelCur.result.structuredContent.article, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Version numbers remain strictly monotonic beyond 20-version retention window', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v21-versions-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });
    let id = '';
    for (let i = 1; i <= 23; i++) {
      const res = await engine.handleRequest({
        action: 'saveArticle',
        article: { id, title: '长文', markdown: `第 ${i} 版内容` },
        pushVersion: true,
        versionNote: `迭代 ${i}`
      });
      id = res.article.id;
    }
    const loaded = await engine.handleRequest({ action: 'loadArticle', id });
    assert.equal(loaded.article.versions.length, 20);
    assert.equal(loaded.article.versions[0].v, 4);
    assert.equal(loaded.article.versions[loaded.article.versions.length - 1].v, 23);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Security hardening blocks sensitive paths, fake images, SVG XSS, unsafe saveToDisk, and stores valid assets deduplicated', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v21-sec-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });

    // 写入合法 PNG、伪装成 PNG 的文本、以及 SVG
    const goodPng = path.join(tmpDir, 'good.png');
    const fakePng = path.join(tmpDir, 'fake.png');
    const badSvg = path.join(tmpDir, 'xss.svg');
    const fakeEnvDir = path.join(tmpDir, '.ssh');
    fs.mkdirSync(fakeEnvDir, { recursive: true });
    const secretPng = path.join(fakeEnvDir, 'id_rsa.png');

    fs.writeFileSync(goodPng, VALID_PNG_BUFFER);
    fs.writeFileSync(fakePng, 'NOT A REAL PNG');
    fs.writeFileSync(badSvg, '<svg onload=alert(1)></svg>');
    fs.writeFileSync(secretPng, VALID_PNG_BUFFER);

    const pushed = await engine.handleRequest({
      action: 'bootstrap',
      mode: 'new',
      title: '配图安全测试',
      markdown: '正文内容。',
      images: [
        goodPng,
        goodPng, // 重复传入应自动按 SHA-256 去重
        fakePng,
        badSvg,
        secretPng,
        'data:image/svg+xml;base64,PHN2Zy8+',
        'javascript:alert(1)'
      ]
    });

    // 仅允许 1 张合法 PNG 通过，且已落盘到 assets/<hash>.png 并去重
    assert.equal(pushed.pushedArticle.images.length, 1);
    assert.ok(pushed.pushedArticle.images[0].dataUrl.startsWith('data:image/png;base64,'));
    const assetFiles = fs.readdirSync(path.join(tmpDir, 'assets'));
    assert.equal(assetFiles.length, 1);
    assert.ok(assetFiles[0].endsWith('.png'));

    // saveToDisk 禁止写入非白名单后缀与敏感路径
    const badExt = await engine.handleRequest({
      action: 'saveToDisk',
      title: 't',
      markdown: 'body',
      targetPath: path.join(tmpDir, 'evil.sh')
    });
    assert.equal(badExt.ok, false);

    const badSensitive = await engine.handleRequest({
      action: 'saveToDisk',
      title: 't',
      markdown: 'body',
      targetPath: path.join(tmpDir, '.ssh', 'notes.md')
    });
    assert.equal(badSensitive.ok, false);

    const goodMd = await engine.handleRequest({
      action: 'saveToDisk',
      title: '合法导出',
      markdown: '正文',
      targetPath: path.join(tmpDir, 'ok.md')
    });
    assert.equal(goodMd.ok, true);
    assert.ok(fs.existsSync(path.join(tmpDir, 'ok.md')));

    // saveExportBundle 批量导出 PNG 与配文
    const bundle = await engine.handleRequest({
      action: 'saveExportBundle',
      title: '小红书卡片',
      prefix: 'xhs',
      pngDataUrls: [VALID_PNG_DATA_URL, 'data:image/svg+xml;base64,PHN2Zy8+'],
      caption: '小红书配文 #AI写作'
    });
    assert.equal(bundle.ok, true);
    assert.equal(bundle.count, 1);
    assert.ok(fs.existsSync(path.join(bundle.exportDir, 'xhs-01.png')));
    assert.ok(fs.existsSync(path.join(bundle.exportDir, 'caption.txt')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v3.0.0 hunk-level revertDiff, acceptDiff, channels drift tracking, and asset:// export materialization', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v30-hunk-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });
    const pngPath = path.join(tmpDir, 'cover.png');
    fs.writeFileSync(pngPath, VALID_PNG_BUFFER);

    // 1. 创建含图片与两段正文的文章
    const created = await engine.handleRequest({
      action: 'bootstrap',
      mode: 'new',
      title: '共享活页纸测试',
      markdown: '第一句原话。\n\n第二句原话。',
      images: [pngPath]
    });
    const artId = created.pushedArticle.id;
    const imgId = created.pushedArticle.images[0].id;
    assert.ok(imgId.startsWith('img_'));

    // 2. 同时局部修改两处，校验每个 diff 都有唯一 id
    const patched = await engine.handleRequest({
      action: 'patchArticle',
      articleId: artId,
      edits: [
        { find: '第一句原话。', replace: '第一句改好。' },
        { find: '第二句原话。', replace: '第二句改坏。' }
      ],
      note: '改 2 处'
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.pushedArticle.lastDiffs.length, 2);
    const [d1, d2] = patched.pushedArticle.lastDiffs;
    assert.ok(d1.id && d2.id && d1.id !== d2.id);

    // 3. 仅撤回第二条，第一条好改动必须完好保留
    const reverted = await engine.handleRequest({
      action: 'revertDiff',
      articleId: artId,
      diffId: d2.id
    });
    assert.equal(reverted.ok, true);
    assert.ok(reverted.article.markdown.includes('第一句改好。'));
    assert.ok(reverted.article.markdown.includes('第二句原话。'));
    assert.equal(reverted.article.lastDiffs.length, 1);

    // 4. 保留第一条，lastDiffs 清零
    const accepted = await engine.handleRequest({
      action: 'acceptDiff',
      articleId: artId,
      diffId: d1.id
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.article.lastDiffs.length, 0);

    // 5. 保存 Twitter 渠道微调，随后修改主稿触发 stale 漂移检测，再重置
    const savedCh = await engine.handleRequest({
      action: 'saveChannel',
      articleId: artId,
      channel: 'twitter',
      payload: { thread: [{ text: '手工精修的推文 1' }] }
    });
    assert.equal(savedCh.ok, true);
    assert.equal(savedCh.article.channels.twitter.stale, false);

    const editedMain = await engine.handleRequest({
      action: 'saveArticle',
      article: {
        id: artId,
        title: '共享活页纸测试',
        markdown: `第一句改好。\n\n![封面](asset://${imgId})\n\n第二句原话（已补充）。`
      }
    });
    assert.equal(editedMain.article.channels.twitter.stale, true);

    const resetCh = await engine.handleRequest({
      action: 'saveChannel',
      articleId: artId,
      channel: 'twitter',
      reset: true
    });
    assert.equal(resetCh.article.channels.twitter, undefined);

    // 6. saveToDisk 自动导出 asset:// 图片到同级 <slug>-assets/ 并重写相对路径
    const outMd = path.join(tmpDir, 'export-post.md');
    const savedDisk = await engine.handleRequest({
      action: 'saveToDisk',
      title: '共享活页纸测试',
      markdown: editedMain.article.markdown,
      targetPath: outMd
    });
    assert.equal(savedDisk.ok, true);
    assert.equal(savedDisk.exportedAssetCount, 1);
    const diskText = fs.readFileSync(outMd, 'utf8');
    assert.ok(diskText.includes('./export-post-assets/'));
    assert.ok(!diskText.includes('asset://'));
    const exportedImgs = fs.readdirSync(path.join(tmpDir, 'export-post-assets'));
    assert.equal(exportedImgs.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyPanguSpacing inserts natural CJK-Latin spacing while preserving fenced code, inline code and URLs', () => {
  const input = [
    '在Antigravity里用MCP写2篇文章，支持`inlineCode中文`和[官网](https://joka.qiaomu.ai/test中文)。',
    '',
    '```js',
    'const label = "代码里的Antigravity不改动";',
    '```'
  ].join('\n');
  const out = applyPanguSpacing(input);
  assert.ok(out.includes('在 Antigravity 里用 MCP 写 2 篇文章，支持`inlineCode中文`和[官网](https://joka.qiaomu.ai/test中文)。'));
  assert.ok(out.includes('const label = "代码里的Antigravity不改动";'));
});

test('v3.4.0 partial patch reporting, atomic restoreVersion auto-backup, and honest deleteArticle errors', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v34-trust-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });

    // 1. 创建初始稿件 v1
    const created = await engine.handleRequest({
      action: 'bootstrap',
      mode: 'new',
      title: '信任架构测试',
      markdown: '第一段原文。\n\n第二段原文。\n\n第三段原文。',
      note: 'v1 初稿'
    });
    const artId = created.pushedArticle.id;
    assert.equal(created.pushedArticle.versions.length, 1);

    // 2. 推送英文版（基准为 v1）
    await engine.handleRequest({
      action: 'bootstrap',
      articleId: artId,
      title: 'Trust Architecture EN',
      markdown: 'Paragraph 1.\n\nParagraph 2.',
      lang: 'en',
      note: 'EN v2'
    });

    // 3. 切回中文并局部修改：2 处成功、1 处未匹配，必须同时返回 isPatch、appliedDiffs、failedEdits
    const partial = await engine.handleRequest({
      action: 'patchArticle',
      articleId: artId,
      lang: 'default',
      edits: [
        { find: '第一段原文。', replace: '第一段精修。' },
        { find: '不存在的旧句子。', replace: '不应匹配。' }
      ],
      note: '部分命中测试'
    });
    assert.equal(partial.ok, true);
    assert.equal(partial.isPatch, true);
    assert.equal(partial.appliedCount, 1);
    assert.equal(partial.appliedDiffs.length, 1);
    assert.equal(partial.failedEdits.length, 1);
    assert.ok(partial.failedEdits[0].find.includes('不存在的旧句子'));
    assert.equal(partial.pushedArticle.lastDiffs.length, 1);

    // 4. 带着前端尚未保存的最新手改去恢复 v1，服务端必须先自动备份当前未保存稿件再恢复 v1，且清空旧 Diff 并标记英文版 stale
    const restored = await engine.handleRequest({
      action: 'restoreVersion',
      articleId: artId,
      versionIndex: 0,
      currentLang: 'default',
      currentTitle: '信任架构测试（手改未存）',
      currentMarkdown: '第一段精修。\n\n刚手打的灵感段落。\n\n第三段原文。'
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.restoredVersion, 1);
    assert.ok(typeof restored.backupVersion === 'number' && restored.backupVersion > 1);
    assert.equal(restored.article.markdown, '第一段原文。\n\n第二段原文。\n\n第三段原文。');
    assert.equal(restored.article.lastDiffs.length, 0);
    const backupSnap = restored.article.versions.find((v) => v.v === restored.backupVersion);
    assert.ok(backupSnap);
    assert.ok(backupSnap.note.includes('自动备份'));
    assert.ok(backupSnap.markdown.includes('刚手打的灵感段落'));

    // 5. 空 ID 删除必须诚实返回 ok: false
    const badDel = await engine.handleRequest({ action: 'deleteArticle', id: '' });
    assert.equal(badDel.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v3.5.0 concurrent Session folder isolation, annotation/scroll persistence, finalized version protection, and cross-session handoff', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v35-session-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });
    const handle = createMcpRequestHandler({ engine });

    // 1. 两个并行 Session 同时起稿，绝不互抢指针
    const aRes = await handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'open_article_studio',
        arguments: {
          sessionId: 'sess-alpha',
          sessionTitle: '项目 A 复盘',
          mode: 'new',
          title: '文章 A',
          markdown: 'A 的第一段。\n\nA 的第二段。',
          note: 'A 初稿'
        }
      }
    });
    const artA = aRes.result.structuredContent.pushedArticle.id;

    const bRes = await handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'open_article_studio',
        arguments: {
          sessionId: 'sess-beta',
          sessionTitle: '项目 B SEO',
          mode: 'new',
          title: '文章 B',
          markdown: 'B 的第一段。\n\nB 的第二段。',
          note: 'B 初稿'
        }
      }
    });
    const artB = bRes.result.structuredContent.pushedArticle.id;
    assert.notEqual(artA, artB);

    // 2. 在 Session B 刚推完稿后，Session A 不传 articleId 仅凭 sessionId 调用 get_current_article 和 patch_article，必须精确命中文章 A！
    const curA = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_current_article', arguments: { sessionId: 'sess-alpha' } }
    });
    assert.equal(curA.result.structuredContent.article.id, artA);
    assert.equal(curA.result.structuredContent.article.title, '文章 A');

    const patchA = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'patch_article',
        arguments: {
          sessionId: 'sess-alpha',
          edits: [{ find: 'A 的第一段。', replace: 'A 的精修第一段。' }],
          note: 'A 局部修改'
        }
      }
    });
    assert.equal(patchA.result.structuredContent.ok, true);
    assert.equal(patchA.result.structuredContent.pushedArticle.id, artA);
    assert.ok(patchA.result.structuredContent.pushedArticle.markdown.includes('A 的精修第一段。'));

    // 确认文章 B 纹丝不动
    const curB = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'get_current_article', arguments: { sessionId: 'sess-beta' } }
    });
    assert.equal(curB.result.structuredContent.article.id, artB);
    assert.equal(curB.result.structuredContent.article.markdown, 'B 的第一段。\n\nB 的第二段。');

    // 3. 持久化未发送批注与阅读滚动位置
    const annSave = await engine.handleRequest({
      action: 'saveAnnotations',
      articleId: artA,
      sessionId: 'sess-alpha',
      annotationsByLang: { default: [{ id: 'ann_1', quote: 'A 的第二段。', comment: '说具体点' }], en: [] },
      annSummaryPrompt: '保持克制口吻'
    });
    assert.equal(annSave.ok, true);

    const posSave = await engine.handleRequest({
      action: 'saveReadPosition',
      articleId: artA,
      lang: 'default',
      scrollTop: 420
    });
    assert.equal(posSave.ok, true);

    const reloadedA = await engine.handleRequest({ action: 'loadArticle', id: artA, sessionId: 'sess-alpha' });
    assert.equal(reloadedA.article.annotationsByLang.default.length, 1);
    assert.equal(reloadedA.article.annSummaryPrompt, '保持克制口吻');
    assert.equal(reloadedA.article.readPositions.default, 420);

    // 4. 标记 v2 为定稿里程碑，随后再连续新增 22 版，定稿里程碑 v2 必须被永久保护不被挤出
    const fin = await engine.handleRequest({ action: 'finalizeArticle', articleId: artA, docTheme: 'reading' });
    assert.equal(fin.ok, true);
    const finV = fin.finalizedVersion;
    assert.ok(finV >= 2);
    for (let i = 1; i <= 22; i++) {
      await engine.handleRequest({
        action: 'saveArticle',
        sessionId: 'sess-alpha',
        article: { id: artA, title: '文章 A', markdown: `后续迭代内容 ${i}` },
        pushVersion: true,
        versionNote: `迭代 ${i}`
      });
    }
    const afterMany = await engine.handleRequest({ action: 'loadArticle', id: artA, sessionId: 'sess-alpha' });
    assert.ok(afterMany.article.versions.some((v) => v.v === finV));

    // 5. 跨对话接力：把文章 A 移入新会话 sess-gamma，sess-gamma 立即可读
    const handoff = await engine.handleRequest({ action: 'attachToSession', articleId: artA, sessionId: 'sess-gamma' });
    assert.equal(handoff.ok, true);
    const curGamma = await engine.handleRequest({ action: 'getCurrentArticle', sessionId: 'sess-gamma' });
    assert.equal(curGamma.article.id, artA);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v3.6.0 auto-updater compares semver, falls back across mirrors, safely installs tgz without touching user data, and guards .git dev repos', async () => {
  assert.equal(compareSemver('3.6.0', '3.5.0'), 1);
  assert.equal(compareSemver('v3.6.0', '3.6.0'), 0);
  assert.equal(compareSemver('3.5.9', '3.6.0'), -1);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v36-update-'));
  try {
    const dataDir = path.join(tmpDir, 'user-data');
    const pluginDir = path.join(tmpDir, 'installed-plugin');
    const devDir = path.join(tmpDir, 'dev-repo');
    const pkgSrc = path.join(tmpDir, 'pkg-stage', 'package');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(devDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(pkgSrc, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pkgSrc, 'dist'), { recursive: true });

    // 1. 模拟旧版已安装插件目录
    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'article-studio', version: '3.6.0' }));
    fs.writeFileSync(path.join(pluginDir, 'src', 'server.mjs'), '// old server');
    fs.writeFileSync(path.join(pluginDir, 'src', 'engine.mjs'), '// old engine');
    fs.writeFileSync(path.join(pluginDir, 'dist', 'app.html'), '<html>old</html>');
    fs.writeFileSync(path.join(devDir, 'plugin.json'), JSON.stringify({ name: 'article-studio', version: '3.6.0' }));

    // 2. 构造真实 .tgz 新版包（v9.9.9）
    fs.writeFileSync(path.join(pkgSrc, 'plugin.json'), JSON.stringify({ name: 'article-studio', version: '9.9.9' }));
    fs.writeFileSync(path.join(pkgSrc, 'src', 'server.mjs'), '// v9.9.9 server');
    fs.writeFileSync(path.join(pkgSrc, 'src', 'engine.mjs'), '// v9.9.9 engine');
    fs.writeFileSync(path.join(pkgSrc, 'dist', 'app.html'), '<html>v9.9.9 updated canvas</html>'.repeat(20));
    const tgzPath = path.join(tmpDir, 'article-studio-9.9.9.tgz');
    execFileSync('tar', ['-czf', tgzPath, '-C', path.join(tmpDir, 'pkg-stage'), 'package']);
    const tgzBuf = fs.readFileSync(tgzPath);

    // Mock fetch：主源报错，自动回退到次源并下载真实 .tgz
    const mockFetch = async (url) => {
      if (url.includes('mirror-down.local')) return { ok: false, status: 503 };
      if (url.includes('registry-ok.local')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ version: '9.9.9', dist: { tarball: 'https://cdn.local/article-studio-9.9.9.tgz' } })
        };
      }
      if (url.includes('article-studio-9.9.9.tgz')) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => tgzBuf.buffer.slice(tgzBuf.byteOffset, tgzBuf.byteOffset + tgzBuf.byteLength)
        };
      }
      return { ok: false, status: 404 };
    };

    const sources = [
      { kind: 'npm', name: 'down', url: 'https://mirror-down.local/latest' },
      { kind: 'npm', name: 'ok-mirror', url: 'https://registry-ok.local/latest' }
    ];

    const engine = createArticleStudioEngine({
      dataDir,
      pluginRoot: pluginDir,
      fetchImpl: mockFetch,
      updateSources: sources,
      enableBackgroundUpdate: false
    });

    // 先保存一篇用户文章，验证更新绝不碰用户数据
    const saved = await engine.handleRequest({
      action: 'saveArticle',
      article: { title: '我的珍贵草稿', markdown: '绝不能在自动更新时被清空。' },
      pushVersion: true
    });
    assert.equal(saved.ok, true);

    // 关闭自动更新 -> 检查只报告 available，不自动覆盖文件
    const offRes = await engine.handleRequest({ action: 'setAutoUpdate', enabled: false });
    assert.equal(offRes.updateInfo.autoUpdate, false);

    const checkOnly = await engine.handleRequest({ action: 'checkUpdate', force: true });
    assert.equal(checkOnly.ok, true);
    assert.equal(checkOnly.hasUpdate, true);
    assert.equal(checkOnly.updated, false);
    assert.equal(checkOnly.updateInfo.status, 'available');
    assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).version, '3.6.0');

    // 重新开启自动更新并检查 -> 自动下载校验并覆盖安装 v9.9.9
    await engine.handleRequest({ action: 'setAutoUpdate', enabled: true });
    const autoRes = await engine.handleRequest({ action: 'checkUpdate', force: true });
    assert.equal(autoRes.ok, true);
    assert.equal(autoRes.updated, true);
    assert.equal(autoRes.updateInfo.status, 'updated');
    assert.equal(JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).version, '9.9.9');
    assert.ok(fs.readFileSync(path.join(pluginDir, 'dist', 'app.html'), 'utf8').includes('v9.9.9 updated canvas'));

    // 确认用户文章安然无恙
    const checkDoc = await engine.handleRequest({ action: 'loadArticle', id: saved.article.id });
    assert.equal(checkDoc.ok, true);
    assert.equal(checkDoc.article.markdown, '绝不能在自动更新时被清空。');

    // 验证含 .git 的本地开发目录被严密保护，不会被自覆盖
    const devEngine = createArticleStudioEngine({
      dataDir: path.join(tmpDir, 'dev-data'),
      pluginRoot: devDir,
      fetchImpl: mockFetch,
      updateSources: sources,
      enableBackgroundUpdate: false
    });
    const devRes = await devEngine.handleRequest({ action: 'applyUpdate' });
    assert.equal(devRes.ok, false);
    assert.equal(devRes.skippedDevRepo, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(devDir, 'plugin.json'), 'utf8')).version, '3.6.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dist/app.html sends ui/message with SEP-1865 content array (regression guard)', () => {
  const html = fs.readFileSync(new URL('../dist/app.html', import.meta.url), 'utf8');
  const calls = [...html.matchAll(/postRpc\('ui\/message',\s*([^\n]+)\)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 2);
  for (const callArg of calls) {
    assert.match(callArg, /content:\s*\[/, `ui/message content must be an array, got: ${callArg}`);
  }
});

test('v3.6.3 pollSync detects patch_article changes with full lastPatchMeta and returns changed:false when idle', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v363-poll-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });
    const created = await engine.handleRequest({
      action: 'bootstrap',
      sessionId: 'sess-live',
      mode: 'new',
      title: '实时同步测试',
      markdown: '旧句子一。\n\n旧句子二。'
    });
    const art = created.pushedArticle;

    const noChange = await engine.handleRequest({
      action: 'pollSync',
      sessionId: 'sess-live',
      articleId: art.id,
      knownUpdatedAt: art.updatedAt
    });
    assert.equal(noChange.ok, true);
    assert.equal(noChange.changed, false);

    // 模拟 5ms 后左侧调用 patchArticle
    await new Promise((r) => setTimeout(r, 10));
    const patched = await engine.handleRequest({
      action: 'patchArticle',
      sessionId: 'sess-live',
      articleId: art.id,
      edits: [
        { find: '旧句子一。', replace: '新句子一。' },
        { find: '不存在的句子', replace: '不应命中' }
      ],
      note: '同步测 1 处'
    });
    assert.equal(patched.ok, true);

    const synced = await engine.handleRequest({
      action: 'pollSync',
      sessionId: 'sess-live',
      articleId: art.id,
      knownUpdatedAt: art.updatedAt
    });
    assert.equal(synced.ok, true);
    assert.equal(synced.changed, true);
    assert.equal(synced.isPatch, true);
    assert.equal(synced.appliedCount, 1);
    assert.equal(synced.failedEdits.length, 1);
    assert.ok(synced.pushedArticle.markdown.includes('新句子一。'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v3.7.0 threeWayMergeLines, revision concurrent save merge/conflict, and PreInvocation Hook selection injection', async () => {
  // 1. 行级三方合并：修改不同段落自动合并，修改重叠行准确判冲突
  const base = '第一段原文。\n\n第二段原文。\n\n第三段原文。\n\n第四段原文。';
  const localEdit = '第一段原文。\n\n第二段原文。\n\n第三段原文。\n\n第四段被用户手改。';
  const aiEdit = '第一段被 AI 润色。\n\n第二段原文。\n\n第三段原文。\n\n第四段原文。';
  const okMerge = threeWayMergeLines(base, localEdit, aiEdit);
  assert.equal(okMerge.ok, true);
  assert.equal(okMerge.autoMerged, true);
  assert.ok(okMerge.merged.includes('第一段被 AI 润色。'));
  assert.ok(okMerge.merged.includes('第四段被用户手改。'));

  const conflictLocal = '第一段原文。\n\n第二段用户改法。\n\n第三段原文。\n\n第四段原文。';
  const conflictAi = '第一段原文。\n\n第二段 AI 改法。\n\n第三段原文。\n\n第四段原文。';
  const badMerge = threeWayMergeLines(base, conflictLocal, conflictAi);
  assert.equal(badMerge.ok, false);
  assert.equal(badMerge.conflict, true);

  // 2. 服务端 revision 并发写入自动三方合并 + Hook 划词注入隔离
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-v37-hook-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });
    const created = await engine.handleRequest({
      action: 'bootstrap',
      sessionId: 'sess-hook-A',
      mode: 'new',
      title: 'Hook 协同测试',
      markdown: base
    });
    const art = created.pushedArticle;
    assert.equal(art.revision, 1);

    // 模拟 AI 改了第一段（revision 升为 2）
    const patched = await engine.handleRequest({
      action: 'patchArticle',
      sessionId: 'sess-hook-A',
      articleId: art.id,
      edits: [{ find: '第一段原文。', replace: '第一段被 AI 润色。' }]
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.pushedArticle.revision, 2);

    // 模拟前端基于旧 revision=1 手改第四段并保存 -> 服务端应自动三方合并而不丢 AI 改动！
    const savedMerged = await engine.handleRequest({
      action: 'saveArticle',
      sessionId: 'sess-hook-A',
      baseRevision: 1,
      baseMarkdown: base,
      article: { id: art.id, title: art.title, markdown: localEdit }
    });
    assert.equal(savedMerged.ok, true);
    assert.equal(savedMerged.autoMerged, true);
    assert.equal(savedMerged.article.revision, 3);
    assert.ok(savedMerged.article.markdown.includes('第一段被 AI 润色。'));
    assert.ok(savedMerged.article.markdown.includes('第四段被用户手改。'));

    // 3. 右侧划词同步 -> PreInvocation Hook (invocationNum=0) 精准注入，invocationNum=1 静默跳过，sess-hook-B 严格隔离
    await engine.handleRequest({
      action: 'syncSelection',
      sessionId: 'sess-hook-A',
      articleId: art.id,
      title: art.title,
      lang: 'default',
      quote: '第二段原文。',
      prefix: '润色。\n\n',
      suffix: '\n\n第三段'
    });

    const hookOutA0 = processHookPayload(
      { hookEventName: 'PreInvocation', conversationId: 'sess-hook-A', invocationNum: 0, lastUserInput: '润色这段' },
      { dataDir: tmpDir }
    );
    assert.ok(Array.isArray(hookOutA0.injectSteps));
    assert.equal(hookOutA0.injectSteps.length, 1);
    const sysMsg = hookOutA0.injectSteps[0].systemMessage.systemMessage;
    assert.ok(sysMsg.includes('第二段原文。'));
    assert.ok(sysMsg.includes(art.id));
    assert.ok(sysMsg.includes('sess-hook-A'));

    // 工具循环二次调用（invocationNum=1）必须不重复注入
    const hookOutA1 = processHookPayload(
      { hookEventName: 'PreInvocation', conversationId: 'sess-hook-A', invocationNum: 1, lastUserInput: '润色这段' },
      { dataDir: tmpDir }
    );
    assert.deepEqual(hookOutA1, {});

    // 另一个无关会话 sess-hook-B 绝不会拿到 sess-hook-A 的划词选区
    const hookOutB = processHookPayload(
      { hookEventName: 'PreInvocation', conversationId: 'sess-hook-B', invocationNum: 0, lastUserInput: '帮我看个代码' },
      { dataDir: tmpDir }
    );
    assert.deepEqual(hookOutB, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
