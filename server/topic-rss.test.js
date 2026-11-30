import test from 'node:test';
import assert from 'node:assert/strict';

test('RSS 订阅功能已下线，选题功能不再注册 topic-rss', async () => {
  const { createTopicPlugins } = await import('./topic-plugins/index.js');
  const ids = createTopicPlugins().map(item => item.manifest.id);
  assert.equal(ids.includes('topic-rss'), false);
});
