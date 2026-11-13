import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PLUGIN_GUIDE_CODE, PLUGIN_GUIDE_NAV, PLUGIN_GUIDE_SECTIONS, PLUGIN_GUIDE_TABLES,
} from '../src/plugin-guide-data.js';

test('插件开发指南覆盖完整章节与目录', () => {
  assert.ok(PLUGIN_GUIDE_SECTIONS.length >= 7);
  assert.equal(PLUGIN_GUIDE_NAV.length, PLUGIN_GUIDE_SECTIONS.length);
  const ids = new Set(PLUGIN_GUIDE_SECTIONS.map(section => section.id));
  assert.equal(ids.size, PLUGIN_GUIDE_SECTIONS.length);
  for (const section of PLUGIN_GUIDE_SECTIONS) {
    assert.ok(section.eyebrow && section.title && section.lead);
    assert.ok(Array.isArray(section.blocks) && section.blocks.length > 0);
    assert.ok(PLUGIN_GUIDE_NAV.some(item => item.id === section.id));
  }
  assert.ok(PLUGIN_GUIDE_SECTIONS.some(section => section.blocks.some(block => block.type === 'code')));
});

test('能力与权限表与 0.3.x 契约一致', () => {
  assert.equal(PLUGIN_GUIDE_TABLES.capabilities.rows.length, 7);
  assert.equal(PLUGIN_GUIDE_TABLES.types.rows.length, 6);
  assert.equal(PLUGIN_GUIDE_TABLES.actions.rows.length, 10);
  const capabilities = PLUGIN_GUIDE_TABLES.capabilities.rows.map(row => row[0]);
  for (const name of ['article.generate', 'article.transform', 'topic.generate', 'source.discover', 'content.validate', 'publish.wechat', 'model.use']) {
    assert.ok(capabilities.includes(name), `缺少能力 ${name}`);
  }
  const actions = PLUGIN_GUIDE_TABLES.actions.rows.map(row => row[0]);
  for (const name of ['generate', 'transform', 'validate', 'discover', 'createDraft', 'submitPublish', 'queryPublishStatus', 'listDrafts', 'deleteDraft', 'uploadCover']) {
    assert.ok(actions.includes(name), `缺少 action ${name}`);
  }
});

test('代码示例覆盖双入口、受控模型与试运行 API', () => {
  const code = Object.values(PLUGIN_GUIDE_CODE).join('\n');
  assert.match(code, /async function transform/);
  assert.match(code, /async function validate/);
  assert.match(code, /model\.use/);
  assert.match(code, /context\.model\.refineArticle/);
  assert.match(code, /checks/);
  assert.match(code, /\/\/ /);
  assert.ok(PLUGIN_GUIDE_TABLES.api.rows.some(row => row.includes('/api/plugins/custom/validate')));
});

test('开发目录使用页内滚动，避免改写全局 hash 路由', () => {
  const source = readFileSync(new URL('../src/plugin-guide.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /href=\{`#guide-/);
  assert.match(source, /scrollIntoView/);
  assert.match(source, /data-guide-nav/);
  assert.doesNotMatch(source, /window\.location\.hash/);
});

test('排错表覆盖权限、超时与 checks 校验', () => {
  const errors = JSON.stringify(PLUGIN_GUIDE_TABLES.errors.rows);
  assert.match(errors, /权限/);
  assert.match(errors, /超时/);
  assert.match(errors, /checks/);
});
