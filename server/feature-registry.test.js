import test from 'node:test';
import assert from 'node:assert/strict';
import { FeatureRegistry, adaptLegacyDefinitions } from './feature-registry.js';

function makeStore() {
  const idempotency = new Map();
  const audits = [];
  return {
    audits,
    getIdempotent: key => idempotency.get(key),
    saveIdempotent: (key, featureId, result) => idempotency.set(key, { featureId, result }),
    addAudit: event => audits.push(event),
  };
}

test('注册、获取、窥视、列表和能力查找返回固定 descriptor', () => {
  const registry = new FeatureRegistry();
  const feature = { id: 'topic-radar', name: '选题雷达', version: '1.0.0', kind: 'source', capabilities: ['source.discover'], actions: ['discover'], execute: async () => ({}) };
  const registered = registry.register(feature);
  assert.equal(registered.id, 'topic-radar');
  assert.equal(registry.get('topic-radar'), registered);
  assert.equal(registry.peek('missing'), null);
  assert.deepEqual(registry.findByCapability('source.discover').map(item => item.id), ['topic-radar']);
  assert.equal(registry.list().length, 1);
  assert.throws(() => registry.register(feature), /already registered/);
});

test('invoke 只传入显式允许的 context，并支持 action 与结果', async () => {
  const registry = new FeatureRegistry();
  let seen;
  registry.register({ id: 'writer', name: '写作', actions: ['generate'], execute: async (action, input, context) => {
    seen = { action, input, context };
    return context.step('阶段', () => input.value + 1);
  } });
  const result = await registry.invoke('writer', 'generate', { value: 4 }, {
    step: async (_name, run) => run(),
    model: { secret: true },
    readSnapshots: () => ['snapshot'],
    arbitrary: 'hidden',
  });
  assert.equal(result, 5);
  assert.equal(seen.action, 'generate');
  assert.equal(seen.context.arbitrary, undefined);
  assert.equal(seen.context.model.secret, true);
  assert.equal(Object.keys(seen.context).sort().join(','), 'model,readSnapshots,step');
});

test('idempotency 缓存结果并写入 feature 审计事件', async () => {
  const store = makeStore();
  let calls = 0;
  const registry = new FeatureRegistry({ store });
  registry.register({ id: 'cached', name: '缓存能力', actions: ['run'], execute: async () => ({ value: ++calls }) });
  const context = { idempotent: true, idempotencyKey: 'same-key' };
  assert.deepEqual(await registry.invoke('cached', 'run', {}, context), { value: 1 });
  assert.deepEqual(await registry.invoke('cached', 'run', {}, context), { value: 1 });
  assert.equal(calls, 1);
  assert.deepEqual(store.audits.map(event => event.action), ['feature.invoked', 'feature.invoked']);
});

test('失败时审计 feature.invoke_failed 并继续抛出错误', async () => {
  const store = makeStore();
  const registry = new FeatureRegistry({ store });
  registry.register({ id: 'broken', actions: ['run'], execute: async () => { throw new Error('boom'); } });
  await assert.rejects(() => registry.invoke('broken', 'run', {}), /boom/);
  assert.equal(store.audits[0].action, 'feature.invoke_failed');
});

test('adaptLegacyDefinitions 将 manifest + execute 转为 descriptor', async () => {
  const [feature] = adaptLegacyDefinitions([{ manifest: { id: 'legacy', name: '旧能力', type: 'analyzer', actions: ['validate'] }, execute: async (action, input, context) => ({ action, input, hasStep: typeof context.step === 'function' }) }]);
  assert.equal(feature.kind, 'analyzer');
  assert.deepEqual(feature.capabilities, ['content.validate']);
  const registry = new FeatureRegistry();
  registry.register(feature);
  assert.deepEqual(await registry.invoke('legacy', 'validate', { title: 'x' }, { step: async (_name, run) => run() }), { action: 'validate', input: { title: 'x' }, hasStep: true });
});
