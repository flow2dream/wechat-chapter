import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTION_PERMISSIONS, assertActionPermission, auditPluginInvoke, createPluginContext,
  inferPermissions, normalizeCapabilities, requiredPermission,
} from './plugin-context.js';

const plugin = (overrides = {}) => ({
  manifest: {
    id: 'plugin-x', name: '测试插件', apiVersion: '1', type: 'article-enhancer',
    actions: ['transform'], permissions: ['article.read', 'article.transform'],
    capabilities: ['article.transform'], ...overrides,
  },
  execute: async () => ({}),
});

test('能力声明按类型推断并保留已声明值', () => {
  assert.deepEqual(normalizeCapabilities(undefined, 'source'), ['source.discover']);
  assert.deepEqual(normalizeCapabilities(undefined, 'analyzer'), ['content.validate']);
  assert.deepEqual(normalizeCapabilities(['content.validate', 'content.validate', 'bad'], 'article-enhancer'), ['content.validate']);
  assert.deepEqual(normalizeCapabilities(['model.use'], 'article-enhancer'), ['model.use', 'article.transform']);
});

test('权限缺省时按能力和 action 推断，显式权限不足时拒绝调用', () => {
  assert.deepEqual(inferPermissions({ actions: ['discover'] }, normalizeCapabilities(undefined, 'source')), ['topic.read']);
  assert.equal(requiredPermission('createDraft'), 'wechat.draft.write');
  assert.equal(ACTION_PERMISSIONS.uploadCover, 'wechat.asset.write');
  assert.doesNotThrow(() => assertActionPermission({ plugin: plugin(), action: 'transform' }));
  assert.throws(() => assertActionPermission({ plugin: plugin({ permissions: ['article.read'] }), action: 'transform' }), /article\.transform/);
  assert.throws(() => assertActionPermission({ plugin: plugin({ capabilities: ['model.use', 'article.transform'], permissions: ['article.read'] }), action: 'transform' }), /model\.generate|article\.transform/);
});

test('统一上下文保留宿主字段，仅向声明 model.use 的插件注入受限模型 facade', async () => {
  const model = {
    generateArticle: async () => ({ title: 'A' }),
    planArticle: async () => ({ outline: ['一'] }),
    refineArticle: async () => ({ title: 'B' }),
    articleJson: async () => ({ slots: [] }),
    generateTopics: async () => [{ title: 'Secret' }],
    secret: 'hidden',
  };
  const base = { workflowId: 'w1', model, readSnapshots: () => [], customValue: 7 };
  const plain = createPluginContext({ plugin: plugin(), base });
  assert.equal(plain.workflowId, 'w1');
  assert.equal(plain.customValue, 7);
  assert.equal(plain.model, undefined);
  assert.equal(typeof plain.step, 'function');
  assert.equal(typeof plain.log, 'function');
  assert.deepEqual(await plain.step('自定义', async () => 42), 42);

  const capable = createPluginContext({ plugin: plugin({ capabilities: ['article.transform', 'model.use'], permissions: ['article.read', 'article.transform', 'model.generate'] }), base });
  assert.equal(typeof capable.model.generateArticle, 'function');
  assert.equal(typeof capable.model.planArticle, 'function');
  assert.equal(typeof capable.model.refineArticle, 'function');
  assert.equal(typeof capable.model.articleJson, 'function');
  assert.equal(capable.model.generateTopics, undefined);
  assert.equal(capable.model.secret, undefined);
  assert.deepEqual(capable.readSnapshots(), []);
});

test('审计写入成功和失败事件，store/logger 缺失时安全跳过', () => {
  const events = [];
  const store = { addAudit: event => events.push(event), audit: () => events };
  auditPluginInvoke({ store, plugin: plugin(), action: 'transform' });
  auditPluginInvoke({ store, plugin: plugin(), action: 'transform', error: new Error('插件失败') });
  assert.deepEqual(events.map(item => item.action), ['plugin.invoked', 'plugin.invoke_failed']);
  assert.equal(events[0].targetId, 'plugin-x');
  assert.match(events[1].detail, /插件失败/);
  assert.doesNotThrow(() => auditPluginInvoke({ store: null, plugin: plugin(), action: 'transform' }));
});
