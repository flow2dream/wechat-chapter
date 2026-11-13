import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAgentService } from './agent.js';
import { PluginRegistry } from './plugin-registry.js';
import { createCustomPlugin } from './custom-plugins.js';

function memoryStore({ topics = [], articles = [], workflows = [] } = {}) {
  const db = {
    topics: new Map(topics.map(item => [item.id, item])),
    articles: new Map(articles.map(item => [item.id, item])),
    workflows: new Map(workflows.map(item => [item.id, item])),
    audits: [],
    settings: new Map(),
    idempotent: new Map(),
  };
  return {
    topics: () => [...db.topics.values()],
    getTopic: id => db.topics.get(id) ?? null,
    saveTopic: topic => { db.topics.set(topic.id, topic); return topic; },
    getArticle: id => db.articles.get(id) ?? null,
    saveArticle: article => { db.articles.set(article.id, article); return article; },
    getWorkflow: id => db.workflows.get(id) ?? null,
    saveWorkflow: workflow => { db.workflows.set(workflow.id, workflow); return workflow; },
    workflows: () => [...db.workflows.values()],
    addAudit: entry => { db.audits.push(entry); return entry; },
    audit: () => db.audits,
    getSetting: (key, fallback) => db.settings.has(key) ? db.settings.get(key) : fallback,
    saveSetting: (key, value) => { db.settings.set(key, value); return value; },
    getIdempotent: key => db.idempotent.get(key) ?? null,
    saveIdempotent: (key, action, result) => { db.idempotent.set(key, { action, result }); },
  };
}

function waitFor(store, id, predicate, timeoutMs = 2000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const workflow = store.getWorkflow(id);
      if (workflow && predicate(workflow)) return resolve(workflow);
      if (Date.now() - started > timeoutMs) return reject(new Error(`timeout waiting for ${id}`));
      setTimeout(tick, 20);
    };
    tick();
  });
}

test('findByCapability 按 order 排序并过滤未启用插件', () => {
  const registry = new PluginRegistry();
  registry.register({ manifest: { id: 'a-late', name: '晚', version: '1', apiVersion: '1', type: 'analyzer', actions: ['validate'], order: 20 }, execute: async () => ({ checks: [] }) });
  registry.register({ manifest: { id: 'a-early', name: '早', version: '1', apiVersion: '1', type: 'analyzer', actions: ['validate'], order: 5 }, execute: async () => ({ checks: [] }) });
  registry.register({ manifest: { id: 'a-off', name: '关', version: '1', apiVersion: '1', type: 'analyzer', actions: ['validate'], order: 1 }, enabled: false, execute: async () => ({ checks: [] }) });
  assert.deepEqual(registry.findByCapability('content.validate').map(item => item.manifest.id), ['a-early', 'a-late']);
});

test('validating 合并多个 analyzer 的 checks，publishing 复用 publication.pluginId', async () => {
  const registry = new PluginRegistry();
  registry.register({
    manifest: { id: 'src-1', name: '来源插件', version: '1', apiVersion: '1', type: 'source', actions: ['discover'], order: 1 },
    execute: async (_action, input) => ({ query: input.query, topicId: input.topic.id, sourceReferences: [], sourceCount: 0 }),
  });
  registry.register({
    manifest: { id: 'quality-1', name: '质检甲', version: '1', apiVersion: '1', type: 'analyzer', actions: ['validate'], order: 1 },
    execute: async () => ({ checks: [{ name: '甲', status: 'passed', detail: 'ok' }] }),
  });
  registry.register({
    manifest: { id: 'quality-2', name: '质检乙', version: '1', apiVersion: '1', type: 'analyzer', actions: ['validate'], order: 2 },
    execute: async () => ({ checks: [{ name: '乙', status: 'warning', detail: '建议' }] }),
  });
  const calls = [];
  registry.register({
    manifest: {
      id: 'pub-demo', name: '演示发布器', version: '1', apiVersion: '1', type: 'publisher',
      actions: ['createDraft', 'submitPublish', 'queryPublishStatus'], order: 1,
      permissions: ['content.read', 'wechat.draft.write', 'wechat.publish'],
    },
    execute: async (action, input) => {
      calls.push([action, input]);
      if (action === 'createDraft') return { draftId: 'draft-demo' };
      if (action === 'submitPublish') return { publicationId: 'pub-demo-1', status: 'accepted' };
      return { status: 'succeeded' };
    },
  });
  registry.register({
    manifest: { id: 'article-structured', name: '结构化图文生成', version: '1', apiVersion: '1', type: 'article-generator', actions: ['generate'], permissions: ['model.generate'] },
    execute: async () => ({ title: '槽位测试文章', digest: '摘要', content: '## 章节\n\n正文', model: 'demo', provider: 'demo', generator: 'article-structured', enhancers: [] }),
  });

  const store = memoryStore({
    topics: [{ id: 'topic-1', title: '槽位选题', category: '产品', angle: '实测', score: 90, status: '待写', sources: [] }],
  });
  const agent = createAgentService({
    registry,
    store,
    modelGateway: {
      generateTopics: async () => [],
      generateArticle: async () => ({ title: '模型文章', digest: '摘要', content: '## 章节\n\n正文', model: 'demo', provider: 'demo' }),
      planArticle: async () => ({ outline: ['大纲'], imageBriefs: [], reasoningSummary: '计划' }),
      refineArticle: async article => article,
    },
  });

  const created = await agent.createTask({ prompt: '写一篇槽位选题', topicId: 'topic-1', articleOptions: { generatorId: 'article-structured', enhancerIds: [], illustration: false } });
  const workflowId = created.workflow.id;
  const workflow = await waitFor(store, workflowId, item => item.status === 'awaiting_approval');
  assert.equal(workflow.publication.pluginId, 'pub-demo');
  assert.deepEqual(workflow.result.quality.checks.map(item => item.name), ['甲', '乙']);
  assert.ok(workflow.steps.some(step => step.name === '内容质检 · 质检乙'));
  assert.ok(workflow.steps.find(step => step.name === '规划执行步骤').plan.some(item => item.includes('质检甲')));

  await agent.approveTask(workflowId, 'approve');
  const published = store.getWorkflow(workflowId);
  assert.equal(published.publication.pluginId, 'pub-demo');
  assert.deepEqual(calls.map(item => item[0]), ['createDraft', 'submitPublish', 'queryPublishStatus']);
});

test('collecting 无 source 插件时使用宿主兜底，仍可进入 draft_ready', async () => {
  const registry = new PluginRegistry();
  registry.register({
    manifest: { id: 'article-structured', name: '结构化图文生成', version: '1', apiVersion: '1', type: 'article-generator', actions: ['generate'], permissions: ['model.generate'] },
    execute: async () => ({ title: '兜底文章', digest: '摘要', content: '## 章节\n\n正文', model: 'demo', provider: 'demo', generator: 'article-structured', enhancers: [] }),
  });
  registry.register({
    manifest: {
      id: 'pub-fail', name: '失败发布器', version: '1', apiVersion: '1', type: 'publisher',
      actions: ['createDraft', 'submitPublish', 'queryPublishStatus'],
      permissions: ['content.read', 'wechat.draft.write', 'wechat.publish'],
    },
    execute: async () => { throw new Error('未配置公众号凭证'); },
  });
  const store = memoryStore({
    topics: [{ id: 'topic-2', title: '兜底选题', category: '运营', angle: '复盘', score: 80, status: '待写', sources: [{ title: '来源A' }] }],
  });
  const agent = createAgentService({
    registry,
    store,
    modelGateway: {
      generateTopics: async () => [],
      generateArticle: async () => ({ title: '模型文章', digest: '摘要', content: '## 章节\n\n正文' }),
      planArticle: async () => ({ outline: ['大纲'], imageBriefs: [], reasoningSummary: '计划' }),
      refineArticle: async article => article,
    },
  });
  const created = await agent.createTask({ prompt: '写一篇兜底选题', topicId: 'topic-2', articleOptions: { generatorId: 'article-structured', enhancerIds: [], illustration: false } });
  const workflow = await waitFor(store, created.workflow.id, item => item.status === 'draft_ready');
  const discovery = workflow.steps.find(step => step.name === '匹配选题');
  assert.equal(discovery.output.sourceResult.sourceCount, 1);
  assert.equal(discovery.output.sourceResult.topicId, 'topic-2');
});


test('声明 content.validate 的自定义插件进入 Agent 质检段', async () => {
  const registry = new PluginRegistry();
  const code = String.raw`async function validate(input, context) { return { checks: [{ name: '自定义质检', status: 'passed', detail: input.article.title }] }; }`;
  registry.register(createCustomPlugin({
    id: 'custom-validate', name: '自定义质检插件', description: 'Agent 质检槽位测试',
    code, capabilities: ['content.validate'],
  }));
  registry.register({
    manifest: { id: 'article-structured', name: '结构化图文生成', version: '1', apiVersion: '1', type: 'article-generator', actions: ['generate'], permissions: ['model.generate'] },
    execute: async () => ({ title: '自定义质检文章', digest: '摘要', content: '## 章节\n\n正文', model: 'demo', provider: 'demo', generator: 'article-structured', enhancers: [] }),
  });
  registry.register({
    manifest: { id: 'pub-demo', name: '演示发布器', version: '1', apiVersion: '1', type: 'publisher', actions: ['createDraft', 'submitPublish', 'queryPublishStatus'], permissions: ['content.read', 'wechat.draft.write', 'wechat.publish'] },
    execute: async action => action === 'createDraft' ? { draftId: 'draft-custom' } : { status: 'succeeded' },
  });
  const store = memoryStore({
    topics: [{ id: 'topic-custom', title: '质检选题', category: '产品', angle: '实测', score: 90, status: '待写', sources: [] }],
  });
  const agent = createAgentService({
    registry, store,
    modelGateway: {
      generateTopics: async () => [], generateArticle: async () => ({ title: '模型文章', digest: '摘要', content: '## 章节\n\n正文' }),
      planArticle: async () => ({ outline: ['大纲'], imageBriefs: [], reasoningSummary: '计划' }), refineArticle: async article => article,
    },
  });
  const created = await agent.createTask({ prompt: '写一篇质检选题', topicId: 'topic-custom', articleOptions: { generatorId: 'article-structured', enhancerIds: [], illustration: false } });
  const workflow = await waitFor(store, created.workflow.id, item => item.status === 'awaiting_approval');
  assert.deepEqual(workflow.result.quality.checks.map(item => item.name), ['自定义质检']);
  assert.ok(workflow.steps.some(step => step.input?.pluginId === 'custom-validate'));
});
