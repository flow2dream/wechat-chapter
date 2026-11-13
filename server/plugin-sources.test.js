import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBuiltInPlugins } from './plugin-registry.js';
import { builtInPluginSource } from './plugin-sources.js';

const serverDir = dirname(fileURLToPath(import.meta.url));
const registry = createBuiltInPlugins({});

function sourceFor(id) {
  const plugin = registry.peek(id);
  assert.ok(plugin, `应能找到插件 ${id}`);
  return builtInPluginSource(plugin);
}

function fileLines(relative) {
  return readFileSync(join(serverDir, relative), 'utf8').replace(/\r\n/g, '\n').split('\n');
}

function assertExactSourceLines(source, relative) {
  const lines = fileLines(relative);
  assert.ok(source.snippetStartLine >= 1);
  assert.ok(source.snippetEndLine >= source.snippetStartLine);
  assert.equal(source.snippetCode, lines.slice(source.snippetStartLine - 1, source.snippetEndLine).join('\n'));
}

test('同一工厂中的文章插件返回不同专属实现片段与真实行号', () => {
  const structured = sourceFor('article-structured');
  const humanize = sourceFor('article-humanize');
  assert.match(structured.sourceFile, /article-plugins\/index\.js/);
  assert.match(structured.snippetCode, /article-structured/);
  assert.match(humanize.snippetCode, /article-humanize/);
  assert.notEqual(structured.snippetCode, humanize.snippetCode);
  assert.equal(structured.fileCode, humanize.fileCode, '共享模块仍可供对照');
  assert.equal(structured.sharedModule, true);
  assertExactSourceLines(structured, 'article-plugins/index.js');
  assertExactSourceLines(humanize, 'article-plugins/index.js');
  assert.ok(structured.relatedFiles.length > 0, '应列出源码依赖模块');
});

test('大型插件的专属片段持续到 execute 结束，不受内部数组或正则干扰', () => {
  const illustration = sourceFor('article-illustration');
  assert.match(illustration.snippetCode, /article-illustration/);
  assert.match(illustration.snippetCode, /illustrationReport:report/);
  assert.match(illustration.snippetCode, /items\.map/);
  assertExactSourceLines(illustration, 'article-plugins/index.js');
  assert.ok(illustration.snippetEndLine - illustration.snippetStartLine > 60, '智能配图插件应包含完整实现');
});

test('同一工厂中的选题插件返回不同专属实现片段与真实行号', () => {
  const hot = sourceFor('topic-hot-reading');
  const rss = sourceFor('topic-rss');
  assert.match(hot.snippetCode, /topic-hot-reading/);
  assert.match(rss.snippetCode, /topic-rss/);
  assert.notEqual(hot.snippetCode, rss.snippetCode);
  assertExactSourceLines(hot, 'topic-plugins/index.js');
  assertExactSourceLines(rss, 'topic-plugins/index.js');
});

test('注册表中的源插件和内容分析插件返回各自的 registry.register 代码块', () => {
  const radar = sourceFor('topic-radar');
  const quality = sourceFor('content-quality');
  assert.match(radar.snippetCode, /topic-radar/);
  assert.match(quality.snippetCode, /content-quality/);
  assert.notEqual(radar.snippetCode, quality.snippetCode);
  assertExactSourceLines(radar, 'plugin-registry.js');
  assertExactSourceLines(quality, 'plugin-registry.js');
});

test('发布器插件的专属定义与实现模块分开返回', () => {
  const publisher = sourceFor('wechat-publisher');
  assert.match(publisher.sourceFile, /plugin-registry\.js/);
  assert.match(publisher.moduleFile, /wechat-publisher\.js/);
  assert.match(publisher.snippetCode, /wechat-publisher/);
  assert.match(publisher.fileCode, /class WechatPublisher/);
  assertExactSourceLines(publisher, 'plugin-registry.js');
});
