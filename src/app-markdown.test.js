import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = ['main', 'ui', 'Reading', 'Review', 'Collect']
  .map(name => readFileSync(new URL(`./app/${name}.jsx`, import.meta.url), 'utf8')).join('\n');
const web = readFileSync(new URL('./main.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./app/app.css', import.meta.url), 'utf8');
const markdown = readFileSync(new URL('./app/markdown.js', import.meta.url), 'utf8');

test('app article body is rendered as markdown and stays inside the screen', () => {
  assert.match(app, /renderMarkdownHtml/);
  assert.match(app, /className="app-markdown"/);
  assert.match(app, /<Markdown text=\{selected\.article\?\.content\}/);
  assert.match(app, /<details className="app-fold">/);
  assert.match(app, /写稿理由/);
  assert.match(app, /pushState\(\{ appLayer: true/);
  assert.match(app, /backButton/);
  assert.match(app, /exitApp/);
  assert.match(app, /trendPoints/);
  assert.match(app, /HOME_CACHE_KEY/);
  assert.match(app, /localStorage\.setItem\(HOME_CACHE_KEY/);
  assert.match(app, /if \(statusRequest\.current\) return statusRequest\.current/);
  assert.match(app, /timer = setTimeout\(poll, 2000\)/);
  assert.doesNotMatch(app, /setInterval\(load, 2000\)/);
  assert.match(app, /近 \$\{range\} 天新增阅读折线/);
  assert.match(css, /text-align:\s*start/);
  assert.match(app, /<Markdown text=\{article\.summary\}/);
  assert.doesNotMatch(app, /plainText/);
  assert.doesNotMatch(app, /slice\(0,\s*700\)/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /overflow-wrap:\s*break-word/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /table-layout:\s*fixed/);
  assert.match(css, /\.app-markdown img/);
  assert.match(css, /\.app-markdown pre \{/);
  assert.match(css, /ul:has\(\.md-task-box\)/);
  assert.match(markdown, /marked\.parse/);
  assert.match(markdown, /DOMPurify/);
  assert.doesNotMatch(app, /styles\.css/);
});

test('web refresh separates data from metadata and pauses global polling during manual collection', () => {
  const dataStart = web.indexOf('const refreshData =');
  const metaStart = web.indexOf('const refreshMeta =');
  const dataBlock = web.slice(dataStart, metaStart);
  assert.ok(dataStart >= 0 && metaStart > dataStart);
  assert.match(dataBlock, /if \(dataRefreshRef\.current\) return dataRefreshRef\.current/);
  assert.match(dataBlock, /overview\?days=30/);
  assert.doesNotMatch(dataBlock, /browser\/status|api\('\/mcp'\)|api\('\/health'\)/);
  assert.match(web, /Promise\.all\(\[refreshData\(\), refreshMeta\(\)\]\)/);
  assert.match(web, /includes\(page\) \|\| wechatBusy/);
  assert.match(web, /finally \{ if \(!cancelled\) timer = window\.setTimeout\(poll, 2500\); \}/);
  assert.doesNotMatch(web, /api\('\/settings\/account'\)/);
});
