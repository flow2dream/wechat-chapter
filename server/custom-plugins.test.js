import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginRegistry } from './plugin-registry.js';
import { builtInPluginSource } from './plugin-sources.js';
import {
  createCustomPlugin, customPluginManifest, listCustomPlugins, normalizeCustomCapabilities,
  normalizeCustomPlugin, registerCustomPlugins, runCustomPlugin, saveCustomPlugins, testCustomPlugin,
} from './custom-plugins.js';

const sample = { title: '插件示例', digest: '用于验证插件执行。', content: '## 小节\n\n原始正文。', styleId: 'clean' };
const transformCode = String.raw`async function transform(input, context) {
  context.log('开始处理：' + input.options.styleId);
  return { ...input.article, content: input.article.content + '\n\n> 自定义段落' };
}`;
const validateCode = String.raw`async function validate(input, context) {
  context.log('开始质检');
  return { checks: [
    { name: '标题', status: 'passed', detail: input.article.title },
    { name: '非法状态', status: 'danger', detail: '忽略' }
  ] };
}`;
const bothCode = `${transformCode}\n\n${validateCode}`;

function memoryStore(records = []) {
  const settings = new Map([['plugins.custom', records]]);
  return {
    getSetting(key, fallback) { return settings.has(key) ? settings.get(key) : fallback; },
    saveSetting(key, value) { settings.set(key, value); return value; },
  };
}

test('自定义插件 transform 在受限上下文中修改文章并记录日志', async () => {
  const result = await testCustomPlugin(transformCode, ['article.transform']);
  assert.match(result.article.content, /自定义段落/);
  assert.equal(result.article.title, '示例文章');
  assert.deepEqual(result.logs, ['开始处理：clean']);
  assert.deepEqual(result.capabilities, ['article.transform']);
  assert.deepEqual(result.checks, []);
});

test('capabilities 校验默认、去重、非法值与 model.use 组合', () => {
  assert.deepEqual(normalizeCustomCapabilities(undefined), ['article.transform']);
  assert.deepEqual(normalizeCustomCapabilities(['content.validate', 'content.validate']), ['content.validate']);
  assert.deepEqual(normalizeCustomCapabilities(['model.use', 'content.validate']), ['model.use', 'content.validate']);
  assert.throws(() => normalizeCustomCapabilities(['network.use']), /不受支持/);
  const record = normalizeCustomPlugin({ name: '质检插件', capabilities: ['content.validate'], code: validateCode });
  assert.deepEqual(record.capabilities, ['content.validate']);
  const manifest = customPluginManifest(record);
  assert.equal(manifest.type, 'analyzer');
  assert.deepEqual(manifest.actions, ['validate']);
  assert.deepEqual(manifest.permissions, ['content.read']);
  assert.deepEqual(manifest.capabilities, ['content.validate']);
  assert.equal(manifest.custom, true);
});

test('沙箱阻断 Node 全局对象、代码生成与无限等待', async () => {
  assert.throws(() => normalizeCustomPlugin({ name: '危险插件', code: 'async function transform(){ return process; }' }), /禁止访问/);
  await assert.rejects(() => runCustomPlugin({ code: `async function transform(){ return this.constructor.constructor('return 1')(); }` }), /禁止访问|undefined|代码生成|失败/);
  await assert.rejects(() => runCustomPlugin({ code: 'async function transform(){ return new Promise(() => {}); }' }), /超过 2 秒/);
});

test('transform 和 validate 输出分别校验，checks 非法项被过滤', async () => {
  await assert.rejects(() => runCustomPlugin({ code: 'async function transform(){ return { content: "只有正文" }; }' }), /缺少 title/);
  await assert.rejects(() => runCustomPlugin({ code: 'async function transform(input){ return {...input.article, content: "x".repeat(100001)}; }' }), /超长/);
  const result = await runCustomPlugin({ code: validateCode, action: 'validate', capabilities: ['content.validate'], article: sample });
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0].status, 'passed');
  await assert.rejects(() => runCustomPlugin({ code: 'async function validate(){ return { title: "x" }; }', action: 'validate', capabilities: ['content.validate'] }), /checks/);
});

test('model.use 声明后注入受控模型 facade，试运行使用无网络桩', async () => {
  const model = {
    generateArticle: async () => ({ title: '模型文章', digest: '模型摘要', content: '模型正文' }),
    planArticle: async () => ({ outline: ['大纲'] }),
    refineArticle: async article => article,
    secretMethod: async () => 'secret',
  };
  const calls = [];
  const code = String.raw`async function transform(input, context) {
    const result = await context.model.generateArticle({}, '', {});
    return { ...input.article, title: result.title, content: input.article.content + '\n\n' + result.content };
  }`;
  const result = await runCustomPlugin({ code, capabilities: ['article.transform', 'model.use'], article: sample, model });
  assert.equal(result.article.title, '模型文章');
  assert.match(result.article.content, /模型正文/);
  assert.deepEqual(calls, []);
  const plugin = createCustomPlugin({ id: 'custom-model', name: '模型增强', code, capabilities: ['article.transform', 'model.use'] });
  const viaRegistry = await plugin.execute('transform', { article: sample, options: { styleId: 'clean' } }, { model, log: () => {} });
  assert.equal(viaRegistry.title, '模型文章');
  const trial = await testCustomPlugin(code, ['article.transform', 'model.use']);
  assert.equal(trial.article.title, '示例文章');
});

test('自定义插件记录可持久化到设置，注册表按能力执行 transform / validate', async () => {
  const record = normalizeCustomPlugin({ name: '双能力插件', description: '修改并质检', code: bothCode, capabilities: ['article.transform', 'content.validate'] }, { existingId: 'custom-demo' });
  const store = memoryStore();
  saveCustomPlugins(store, [record]);
  assert.equal(listCustomPlugins(store).length, 1);
  const registry = new PluginRegistry({ store });
  assert.deepEqual(registerCustomPlugins(registry, { store }), []);
  assert.equal(registry.has('custom-demo'), true);
  const transformed = await registry.invoke('custom-demo', 'transform', { article: sample, options: { styleId: 'clean' } }, { step: async (_name, fn) => fn() });
  assert.match(transformed.content, /自定义段落/);
  const checks = await registry.invoke('custom-demo', 'validate', sample, {});
  assert.equal(checks.checks.length, 1);
  assert.equal(checks.checks[0].name, '标题');
  const manifest = registry.list().find(item => item.manifest.id === 'custom-demo').manifest;
  assert.deepEqual(manifest.actions, ['transform', 'validate']);
  assert.deepEqual(manifest.capabilities, ['article.transform', 'content.validate']);
});

test('旧自定义插件记录缺少 capabilities 时按 transform 兼容', () => {
  const record = { id: 'custom-legacy', name: '旧插件', code: transformCode, version: '1.0.0' };
  const manifest = customPluginManifest(record);
  assert.equal(manifest.type, 'article-enhancer');
  assert.deepEqual(manifest.actions, ['transform']);
  assert.deepEqual(manifest.capabilities, ['article.transform']);
});

test('内置插件源码只返回专属片段和入口函数', () => {
  const plugin = {
    manifest: { id: 'article-structured', name: '结构化图文生成', version: '1.0.0', type: 'article-generator' },
    execute: async (_action, input) => ({ ...input.article, title: '内置实现' }),
  };
  const source = builtInPluginSource(plugin);
  assert.equal(source.sourceFile, 'server/article-plugins/index.js');
  assert.match(source.snippetCode, /article-structured/);
  assert.equal(source.snippetStartLine > 1, true);
  assert.match(source.entryCode, /内置实现/);
  assert.equal(source.readOnly, true);
  assert.equal(source.sharedModule, undefined);
  assert.equal(source.fileCode, undefined);
});
