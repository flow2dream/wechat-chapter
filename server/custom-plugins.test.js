import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginRegistry } from './plugin-registry.js';
import { builtInPluginSource } from './plugin-sources.js';
import {
  createCustomPlugin, customPluginManifest, listCustomPlugins, normalizeCustomPlugin,
  registerCustomPlugins, runCustomPlugin, saveCustomPlugins, testCustomPlugin,
} from './custom-plugins.js';

const sample = {
  title: '插件示例', digest: '用于验证插件执行。', content: '## 小节\n\n原始正文。', styleId: 'clean',
};
const code = String.raw`async function transform(input, context) {
  context.log('开始处理：' + input.options.styleId);
  return {
    ...input.article,
    content: input.article.content + '\n\n> 自定义段落'
  };
}`;

function memoryStore(records = []) {
  const settings = new Map([['plugins.custom', records]]);
  return {
    getSetting(key, fallback) { return settings.has(key) ? settings.get(key) : fallback; },
    saveSetting(key, value) { settings.set(key, value); return value; },
  };
}

test('自定义插件在受限上下文中修改文章并记录日志', async () => {
  const result = await testCustomPlugin(code);
  assert.match(result.article.content, /自定义段落/);
  assert.equal(result.article.title, '示例文章');
  assert.deepEqual(result.logs, ['开始处理：clean']);
});

test('沙箱阻断 Node 全局对象、代码生成与无限等待', async () => {
  assert.throws(() => normalizeCustomPlugin({ name: '危险插件', code: 'async function transform(){ return process; }' }), /禁止访问/);
  await assert.rejects(() => runCustomPlugin({ code: `async function transform(){ return this.constructor.constructor('return 1')(); }` }), /undefined|代码生成|失败/);
  await assert.rejects(() => runCustomPlugin({ code: 'async function transform(){ return new Promise(() => {}); }' }), /超过 2 秒/);
});

test('自定义插件必须返回含标题、摘要、正文的文章对象', async () => {
  await assert.rejects(() => runCustomPlugin({ code: 'async function transform(){ return { content: "只有正文" }; }' }), /缺少 title/);
  await assert.rejects(() => runCustomPlugin({ code: 'async function transform(input){ return {...input.article, content: "x".repeat(100001)}; }' }), /超长/);
});

test('自定义插件记录可持久化到设置并在注册表中执行', async () => {
  const record = normalizeCustomPlugin({ name: '段落增强', description: '添加自定义段落', code }, { existingId: 'custom-demo' });
  const store = memoryStore();
  saveCustomPlugins(store, [record]);
  assert.equal(listCustomPlugins(store).length, 1);
  const registry = new PluginRegistry({ store });
  assert.deepEqual(registerCustomPlugins(registry, { store }), []);
  assert.equal(registry.has('custom-demo'), true);
  const steps = [];
  const result = await registry.invoke('custom-demo', 'transform', { article: sample, options: { styleId: 'clean' } }, {
    step: async (name, fn) => { steps.push(name); return fn(); },
  });
  assert.match(result.content, /自定义段落/);
  assert.deepEqual(steps, []);
  const direct = createCustomPlugin(record);
  assert.equal(customPluginManifest(record).custom, true);
  assert.equal(direct.manifest.type, 'article-enhancer');
});

test('内置插件源码读取专属片段、入口函数和共享实现文件', () => {
  const plugin = {
    manifest: { id: 'article-structured', name: '结构化图文生成', version: '1.0.0', type: 'article-generator' },
    execute: async (_action, input) => ({ ...input.article, title: '内置实现' }),
  };
  const source = builtInPluginSource(plugin);
  assert.equal(source.sourceFile, 'server/article-plugins/index.js');
  assert.match(source.snippetCode, /article-structured/);
  assert.equal(source.snippetStartLine > 1, true);
  assert.equal(source.sharedModule, true);
  assert.match(source.entryCode, /内置实现/);
  assert.match(source.fileCode, /createArticlePlugins/);
  assert.equal(source.readOnly, true);
});
