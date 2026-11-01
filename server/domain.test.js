import test from 'node:test';
import assert from 'node:assert/strict';
import { canTransition, transitionWorkflow } from './domain.js';
import { PluginRegistry } from './plugin-registry.js';
import { ModelGateway, parseArticleJson } from './model-gateway.js';

test('workflow only permits declared state transitions', () => {
  assert.equal(canTransition('awaiting_approval', 'publishing'), true);
  assert.equal(canTransition('succeeded', 'publishing'), false);
  const next = transitionWorkflow({ status: 'created', id: 'flow' }, 'planning', '2026-11-01T00:00:00Z');
  assert.equal(next.status, 'planning');
  assert.throws(() => transitionWorkflow(next, 'succeeded'), /Invalid workflow transition/);
});

test('plugin registry enforces manifest actions and enabled state', async () => {
  const registry = new PluginRegistry();
  registry.register({ manifest: { id: 'test-plugin', apiVersion: '1', actions: ['run'] }, execute: async () => 'ok' });
  assert.equal(await registry.invoke('test-plugin', 'run', {}, {}), 'ok');
  await assert.rejects(registry.invoke('test-plugin', 'other', {}, {}), /Action not declared/);
  registry.setEnabled('test-plugin', false);
  await assert.rejects(registry.invoke('test-plugin', 'run', {}, {}), /Plugin unavailable/);
});

test('model gateway uses local generation mode unless all server settings exist', async () => {
  const gateway = new ModelGateway({ baseUrl: 'https://provider.example/v1', apiKey: '', model: 'sample' });
  assert.equal(gateway.configured, false);
  assert.equal(await gateway.generateArticle({ title: 'Topic' }), null);
  assert.deepEqual(parseArticleJson('```json\n{"title":"标题","digest":"摘要","content":"正文"}\n```'), {
    title: '标题', digest: '摘要', content: '正文',
  });
  assert.throws(() => parseArticleJson('{"title":"标题"}'), /缺少 digest/);
});
