import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createArticleStudioEngine, buildInstantPlatformPreview } from '../src/engine.mjs';
import { createMcpRequestHandler } from '../src/server.mjs';

test('buildInstantPlatformPreview builds all 4 platform views', () => {
  const out = buildInstantPlatformPreview({
    title: '左聊右画布写作工作台',
    markdown: '# 左聊右画布写作工作台\n\n第一段核心观点。\n\n## 第二节\n\n具体细节。'
  });
  assert.equal(out.wechat.title, '左聊右画布写作工作台');
  assert.ok(out.xiaohongshu.cards.length >= 2);
  assert.ok(out.twitter.thread.length >= 1);
  assert.ok(out.douyin.spoken.length >= 2);
});

test('Article Studio standalone MCP server handles versions, images, bilingual EN, and export', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-standalone-'));
  try {
    const engine = createArticleStudioEngine({ dataDir: tmpDir });
    const handle = createMcpRequestHandler({ engine });

    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
    assert.equal(init.result.serverInfo.name, 'article-studio');
    assert.equal(init.result.serverInfo.version, '2.0.0');

    const listed = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const openTool = listed.result.tools.find((t) => t.name === 'open_article_studio');
    assert.ok(openTool);
    assert.equal(openTool._meta.ui.resourceUri, 'ui://article-studio/app.html');
    const epTypes = openTool._meta['com.google.antigravity/ui'].entrypoints.map((e) => e.type);
    assert.ok(epTypes.includes('aux_pane'));
    assert.ok(epTypes.includes('global'));

    const v1 = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'open_article_studio', arguments: { title: '测试初稿', markdown: '# 测试初稿\n\n正文内容。', note: '初稿' } }
    });
    assert.equal(v1.result.structuredContent.pushedArticle.versions.length, 1);

    const en = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'open_article_studio', arguments: { title: 'Test Draft', markdown: '# Test Draft\n\nEnglish body.', lang: 'en', note: '英文版' } }
    });
    assert.equal(en.result.structuredContent.pushedArticle.translations.en.title, 'Test Draft');
    assert.equal(en.result.structuredContent.pushedArticle.title, '测试初稿');

    const outFile = path.join(tmpDir, 'out.md');
    const saved = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'article_studio_rpc', arguments: { action: 'saveToDisk', payload: { title: '测试初稿', markdown: '正文', targetPath: outFile } } }
    });
    assert.equal(saved.result.structuredContent.ok, true);
    assert.ok(fs.existsSync(outFile));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
