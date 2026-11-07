import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginRegistry, createBuiltInPlugins } from './plugin-registry.js';

const manifest = (overrides = {}) => ({ id: 'plugin-x', apiVersion: '1', type: 'source', actions: ['go'], ...overrides });

test('register rejects plugins that do not declare id, apiVersion or execute', () => {
  const registry = new PluginRegistry();
  assert.throws(() => registry.register(null), /requires manifest\.id/);
  assert.throws(() => registry.register({}), /requires manifest\.id/);
  assert.throws(() => registry.register({ manifest: {}, execute() {} }), /requires manifest\.id/);
  assert.throws(() => registry.register({ manifest: { id: 'x' }, execute() {} }), /requires manifest\.id/);
  assert.throws(() => registry.register({ manifest: { id: 'x', apiVersion: '1' } }), /requires manifest\.id/);
});

test('register rejects malformed topic-generator contracts with one message', () => {
  const registry = new PluginRegistry();
  const build = config => ({ manifest: manifest({ id: 'topic-x', type: 'topic-generator', actions: ['generate'], topicGeneration: config }), execute() {} });
  const cases = [
    { label: '缺少 steps', config: { requiresHotspots: false, requiresArticles: false } },
    { label: '重复 step id', config: { steps: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }], requiresHotspots: false, requiresArticles: false } },
    { label: '使用保留的 host-validate', config: { steps: [{ id: 'host-validate', label: 'A' }], requiresHotspots: false, requiresArticles: false } },
    { label: '缺少 requiresHotspots', config: { steps: [{ id: 'a', label: 'A' }], requiresArticles: false } },
    { label: '缺少 requiresArticles', config: { steps: [{ id: 'a', label: 'A' }], requiresHotspots: false } },
    { label: 'step 缺少 label', config: { steps: [{ id: 'a' }], requiresHotspots: false, requiresArticles: false } },
    { label: 'steps 超过 10 个', config: { steps: Array.from({ length: 11 }, (_item, index) => ({ id: `s${index}`, label: `S${index}` })), requiresHotspots: false, requiresArticles: false } },
  ];
  for (const item of cases) {
    assert.throws(() => registry.register(build(item.config)), /Invalid topic generator contract/, item.label);
  }
  // 合法契约必须能注册成功
  const ok = registry.register(build({ steps: [{ id: 'a', label: 'A' }], requiresHotspots: false, requiresArticles: true }));
  assert.equal(ok, undefined);
  assert.equal(registry.list().length, 1);
});

test('register rejects article plugins whose actions do not match their type', () => {
  const registry = new PluginRegistry();
  assert.throws(() => registry.register({ manifest: manifest({ type: 'article-generator', actions: ['transform'] }), execute() {} }), /Invalid article plugin contract/);
  assert.throws(() => registry.register({ manifest: manifest({ type: 'article-enhancer', actions: ['generate'] }), execute() {} }), /Invalid article plugin contract/);
  assert.throws(() => registry.register({ manifest: manifest({ type: 'article-generator', apiVersion: '2', actions: ['generate'] }), execute() {} }), /Invalid article plugin contract/);
  // 正确配对必须能注册
  registry.register({ manifest: manifest({ id: 'gen', type: 'article-generator', actions: ['generate'] }), execute() {} });
  registry.register({ manifest: manifest({ id: 'enh', type: 'article-enhancer', actions: ['transform'] }), execute() {} });
  assert.equal(registry.list().length, 2);
});

test('register refuses duplicate ids and honours enabled:false', () => {
  const registry = new PluginRegistry();
  registry.register({ manifest: manifest({ id: 'a' }), execute() {} });
  assert.throws(() => registry.register({ manifest: manifest({ id: 'a' }), execute() {} }), /Plugin already registered: a/);
  registry.register({ manifest: manifest({ id: 'b' }), execute() {}, enabled: false });
  assert.deepEqual(registry.list().map(item => [item.manifest.id, item.enabled]), [['a', true], ['b', false]]);
  // 显式 enabled:false 的插件不可用
  assert.throws(() => registry.get('b'), /Plugin unavailable: b/);
});

test('setEnabled toggles availability and reports unknown ids', () => {
  const registry = new PluginRegistry();
  registry.register({ manifest: manifest({ id: 'a' }), execute() {} });
  const disabled = registry.setEnabled('a', false);
  assert.equal(disabled.enabled, false);
  assert.throws(() => registry.get('a'), /Plugin unavailable: a/);
  const enabled = registry.setEnabled('a', true);
  assert.equal(enabled.enabled, true);
  assert.equal(registry.get('a').manifest.id, 'a');
  assert.throws(() => registry.setEnabled('nope', true), /Plugin not found: nope/);
  // 非布尔值按真值转换
  assert.equal(registry.setEnabled('a', 0).enabled, false);
  assert.equal(registry.setEnabled('a', 'yes').enabled, true);
});

test('invoke rejects undeclared actions and forwards the context', async () => {
  const registry = new PluginRegistry();
  const seen = [];
  registry.register({ manifest: manifest({ id: 'a', actions: ['go'] }), execute: async (action, input, context) => { seen.push([action, input, context]); return { ok: 1 }; } });
  await assert.rejects(registry.invoke('a', 'stop', {}, {}), /Action not declared: stop/);
  const context = { workflowId: 'w1' };
  assert.deepEqual(await registry.invoke('a', 'go', { x: 1 }, context), { ok: 1 });
  assert.deepEqual(seen, [['go', { x: 1 }, context]]);
});

test('invoke only caches createDraft/submitPublish when idempotent is explicitly true', async () => {
  const saved = new Map();
  const store = {
    getIdempotent: key => saved.get(key) ?? null,
    saveIdempotent: (key, scope, result) => { if (!saved.has(key)) saved.set(key, { key, scope, result }); },
  };
  const registry = new PluginRegistry({ store });
  const calls = [];
  registry.register({
    manifest: manifest({ id: 'wechat-publisher', type: 'publisher', actions: ['createDraft', 'submitPublish', 'queryPublishStatus', 'validate'] }),
    execute: async action => { calls.push(action); return { action, seq: calls.length }; },
  });

  // 未声明 idempotent:true → 不缓存，重复执行
  const first = await registry.invoke('wechat-publisher', 'createDraft', {}, { idempotencyKey: 'k1' });
  const second = await registry.invoke('wechat-publisher', 'createDraft', {}, { idempotencyKey: 'k1' });
  assert.deepEqual([first.seq, second.seq], [1, 2]);
  assert.equal(saved.size, 0);

  // 声明了 idempotent:true → 首次落库，后续命中缓存
  const cachedFirst = await registry.invoke('wechat-publisher', 'createDraft', {}, { idempotencyKey: 'k2', idempotent: true });
  const cachedSecond = await registry.invoke('wechat-publisher', 'createDraft', {}, { idempotencyKey: 'k2', idempotent: true });
  assert.deepEqual(cachedFirst, cachedSecond);
  assert.equal(saved.get('k2').scope, 'wechat-publisher:createDraft');

  // 不在白名单的动作即使声明 idempotent 也不缓存
  await registry.invoke('wechat-publisher', 'queryPublishStatus', {}, { idempotencyKey: 'k3', idempotent: true });
  await registry.invoke('wechat-publisher', 'validate', {}, { idempotencyKey: 'k4', idempotent: true });
  assert.equal(saved.has('k3'), false);
  assert.equal(saved.has('k4'), false);

  // submitPublish 同样在白名单里
  await registry.invoke('wechat-publisher', 'submitPublish', {}, { idempotencyKey: 'k5', idempotent: true });
  assert.equal(saved.get('k5').scope, 'wechat-publisher:submitPublish');

  // 空字符串键、非字符串键、缺 store 都退化为不缓存
  const noStore = new PluginRegistry();
  noStore.register({ manifest: manifest({ id: 'p', type: 'publisher', actions: ['createDraft'] }), execute: async () => ({ ok: true }) });
  await noStore.invoke('p', 'createDraft', {}, { idempotencyKey: 'k6', idempotent: true });
  await registry.invoke('wechat-publisher', 'createDraft', {}, { idempotencyKey: '', idempotent: true });
  await registry.invoke('wechat-publisher', 'createDraft', {}, { idempotencyKey: 42, idempotent: true });
  assert.equal(saved.size, 2, '只有 k2 与 k5 被缓存');
});

test('createBuiltInPlugins wires the publisher actions and only passes the store to topic plugins', async () => {
  const registry = createBuiltInPlugins({ store: { getSetting: () => null } });
  const ids = registry.list().map(item => item.manifest.id);
  for (const id of ['topic-radar', 'wechat-publisher', 'content-quality', 'topic-hot-reading', 'topic-reading', 'topic-rss', 'article-structured', 'article-editorial', 'article-media', 'article-humanize', 'article-title']) {
    assert.ok(ids.includes(id), `缺少内置插件 ${id}`);
  }
  const publisher = registry.get('wechat-publisher').manifest;
  assert.deepEqual(publisher.actions, ['validate', 'createDraft', 'submitPublish', 'queryPublishStatus', 'listDrafts', 'deleteDraft', 'uploadCover']);

  // topic-radar 直接回显输入，是编排层校验来源信息的锚点。
  const discovered = await registry.invoke('topic-radar', 'discover', { query: '效率', topic: { id: 't1', sources: [{ label: 'a' }, { label: 'b' }] } }, {});
  assert.deepEqual(discovered, { query: '效率', topicId: 't1', sourceReferences: [{ label: 'a' }, { label: 'b' }], sourceCount: 2 });
  const bare = await registry.invoke('topic-radar', 'discover', { query: 'x' }, {});
  assert.deepEqual(bare, { query: 'x', topicId: null, sourceReferences: [], sourceCount: 0 });

  // content-quality：三项检查各自覆盖通过/警告分支
  const good = await registry.invoke('content-quality', 'validate', { title: '标题', digest: '摘要', content: '开头\n## 小节\n正文' }, {});
  assert.deepEqual(good.checks.map(item => item.status), ['passed', 'passed', 'passed']);
  const bad = await registry.invoke('content-quality', 'validate', { title: 'x'.repeat(65), digest: '  ', content: '没有小节' }, {});
  assert.deepEqual(bad.checks.map(item => item.status), ['warning', 'warning', 'warning']);
  assert.equal(bad.checks[0].detail, '65 字');
  const empty = await registry.invoke('content-quality', 'validate', {}, {});
  // 空标题：undefined <= 64 为 false，因此三项都是 warning，长度报「0 字」。
  assert.deepEqual(empty.checks.map(item => item.status), ['warning', 'warning', 'warning']);
  assert.equal(empty.checks[0].detail, '0 字');

  // wechat-publisher 的 configured 取决于凭证与封面素材
  assert.equal(registry.get('wechat-publisher').manifest.configured, false);
});

test('createBuiltInPlugins marks the publisher configured only with credentials and a thumb', async () => {
  const { WechatPublisher } = await import('./wechat-publisher.js');
  const bare = new WechatPublisher({ appId: '', appSecret: '', thumbMediaId: '' });
  const credsOnly = new WechatPublisher({ appId: 'id', appSecret: 'secret', thumbMediaId: '' });
  const full = new WechatPublisher({ appId: 'id', appSecret: 'secret', thumbMediaId: 'thumb' });
  assert.equal(createBuiltInPlugins({ publisher: bare }).get('wechat-publisher').manifest.configured, false);
  assert.equal(createBuiltInPlugins({ publisher: credsOnly }).get('wechat-publisher').manifest.configured, false, '只有凭证没有封面素材时不可用');
  assert.equal(createBuiltInPlugins({ publisher: full }).get('wechat-publisher').manifest.configured, true);
  // ready 还需要封面素材，configured 只看凭证
  assert.equal(credsOnly.configured, true);
  assert.equal(credsOnly.ready, false);
  assert.equal(full.ready, true);
});