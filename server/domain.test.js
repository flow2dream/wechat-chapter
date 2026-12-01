import test from 'node:test';
import assert from 'node:assert/strict';
import { canTransition, transitionWorkflow } from './domain.js';
import { PluginRegistry } from './plugin-registry.js';
import { ModelGateway, parseArticleJson } from './model-gateway.js';
import { WechatPublisher, markdownToWechatHtml } from './wechat-publisher.js';
import { validateWechatSyncPayload } from './wechat-sync.js';

test('workflow only permits declared state transitions', () => {
  assert.equal(canTransition('awaiting_approval', 'publishing'), true);
  assert.equal(canTransition('validating', 'draft_ready'), true);
  assert.equal(canTransition('draft_ready', 'publishing'), false);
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

test('model gateway requires a configured provider and never falls back to sample content', async () => {
  const gateway = new ModelGateway({ baseUrl: 'https://provider.test/v1', apiKey: '', model: 'test-model' });
  assert.equal(gateway.configured, false);
  await assert.rejects(gateway.generateArticle({ title: 'Topic' }), /尚未配置模型服务/);
  assert.deepEqual(parseArticleJson('```json\n{"title":"标题","digest":"摘要","content":"正文"}\n```'), {
    title: '标题', digest: '摘要', content: '正文', reasoningSummary: '',
  });
  assert.throws(() => parseArticleJson('{"title":"标题"}'), /缺少 digest/);
});

test('WeChat desktop sync accepts only bounded visible-page records and derives stable identity keys', () => {
  const payload = {
    sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
    pageType: 'published',
    accountId: 'wx-account-1',
    capturedAt: '2026-11-01T08:00:00.000Z',
    items: [{
      externalId: 'article-1',
      title: '文章标题',
      author: '作者',
      summary: '文章摘要',
      url: 'https://mp.weixin.qq.com/s/abc123',
      publishedAt: '2026-10-31T08:00:00.000Z',
      metrics: [{ name: 'read_count', value: 128, unit: 'views', period: 'lifetime', measuredAt: '2026-11-01T07:55:00.000Z' }],
      ignoredExtraField: 'field is not persisted',
    }],
  };
  const first = validateWechatSyncPayload(payload);
  const second = validateWechatSyncPayload(payload);
  assert.equal(first.items[0].identityKey, second.items[0].identityKey);
  assert.equal(first.items[0].metrics[0].value, 128);
  assert.equal('ignoredExtraField' in first.items[0], false);
  const deduplicatedMetrics = validateWechatSyncPayload({
    ...payload,
    items: [{ ...payload.items[0], metrics: [
      { name: 'read_count', value: 128, period: 'lifetime' },
      { name: 'read_count', value: 128, period: 'lifetime' },
      { name: 'read_count', value: 140, period: 'day:2026-11-01' },
    ] }],
  });
  assert.equal(deduplicatedMetrics.items[0].metrics.length, 2);
  const visibleCardWithoutArticleLink = validateWechatSyncPayload({
    ...payload,
    items: [{ ...payload.items[0], url: '' }],
  });
  assert.equal(visibleCardWithoutArticleLink.items[0].url, '');
  assert.throws(() => validateWechatSyncPayload({ ...payload, cookie: 'session=value' }), /cookie is not accepted/);
  assert.throws(() => validateWechatSyncPayload({ ...payload, sourceUrl: 'https://attacker.example/page' }), /WeChat article URL/);
  assert.throws(() => validateWechatSyncPayload({ ...payload, pageType: 'settings' }), /pageType must be published, drafts, or analytics/);
  assert.throws(() => validateWechatSyncPayload({ ...payload, items: [{ ...payload.items[0], title: '<script>alert(1)</script>' }] }), /visible text, not HTML/);
  assert.throws(() => validateWechatSyncPayload({ ...payload, items: [{ ...payload.items[0], metrics: [{ name: 'read_count', value: -1 }] }] }), /non-negative number/);
});

test('WeChat publisher refuses to simulate writes without credentials or a cover media ID', async () => {
  const noCredentials = new WechatPublisher({ appId: '', appSecret: '', thumbMediaId: '' });
  await assert.rejects(noCredentials.execute('createDraft', { article: {} }), /设置页保存 AppID/);
  const noCover = new WechatPublisher({ appId: 'app', appSecret: 'secret', thumbMediaId: '' });
  await assert.rejects(noCover.execute('createDraft', { article: {} }), /缺少草稿封面|设置页|待审核页/);
});

test('WeChat publisher creates a real draft through the official API', async () => {
  const requests = [];
  const publisher = new WechatPublisher({
    appId: 'app-id', appSecret: 'app-secret', thumbMediaId: 'cover-media',
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: new URL(url), options });
      if (String(url).includes('/cgi-bin/token')) return new Response(JSON.stringify({ access_token: 'token', expires_in: 7200 }), { status: 200 });
      return new Response(JSON.stringify({ media_id: 'draft-media' }), { status: 200 });
    },
  });
  const result = await publisher.execute('createDraft', { article: {
    title: '文章标题', author: '作者', digest: '摘要', content: '# 文章标题\n\n## 正文\n\n**重点** [来源](https://example.test/source) `code` <script>alert(1)</script>',
  } });
  assert.deepEqual(result, { draftId: 'draft-media', thumbMediaId: 'cover-media', mode: 'live' });
  assert.equal(requests[1].url.pathname, '/cgi-bin/draft/add');
  const body = JSON.parse(requests[1].options.body);
  assert.equal(body.articles[0].thumb_media_id, 'cover-media');
  assert.doesNotMatch(body.articles[0].content, /<script|alert\(1\)/);
  assert.match(body.articles[0].content, /<strong[^>]*>重点<\/strong>/);
  assert.match(body.articles[0].content, /<a href="https:\/\/example.test\/source"[^>]*>来源<\/a>/);
  assert.match(body.articles[0].content, /<code[^>]*>code<\/code>/);
  const html = markdownToWechatHtml([
    '# Article title',
    '',
    '### Heading',
    '',
    '1. First item',
    '2. Second item',
    '',
    '```js',
    'const value = 1;',
    '```',
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| alpha | 1 |',
    '',
    '<script>alert(1)</script>',
  ].join('\n'), 'Article title');
  assert.doesNotMatch(html, /Article title/);
  assert.match(html, /<h3>Heading<\/h3>/);
  assert.match(html, /<ol>[\s\S]*<li>First item<\/li>[\s\S]*<li>Second item<\/li>[\s\S]*<\/ol>/);
  assert.match(html, /<pre><code>const value = 1;\n<\/code><\/pre>/);
  assert.match(html, /<table>[\s\S]*<td>alpha<\/td>[\s\S]*<\/table>/);
  assert.doesNotMatch(html, /<script|alert\(1\)/);
  assert.match(markdownToWechatHtml('# Keep this heading\n\nText', 'Different title'), /<h1>Keep this heading<\/h1>/);
});

test('WeChat publish status maps documented states without claiming unfinished work succeeded', async () => {
  for (const [publish_status, expected] of [[0, 'succeeded'], [1, 'publishing'], [2, 'failed'], [3, 'failed'], [4, 'failed'], [6, 'failed']]) {
    const publisher = new WechatPublisher({
      appId: 'app-id', appSecret: 'app-secret', thumbMediaId: 'cover-media',
      fetchImpl: async url => String(url).includes('/cgi-bin/token')
        ? new Response(JSON.stringify({ access_token: 'token', expires_in: 7200 }), { status: 200 })
        : new Response(JSON.stringify({ publish_status }), { status: 200 }),
    });
    const result = await publisher.execute('queryPublishStatus', { publicationId: 'publish-id' });
    assert.equal(result.status, expected);
  }
});

test('model gateway calls the configured model and retains a user-facing rationale summary', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      title: '文章标题', digest: '文章摘要', content: '# 文章标题\n\n## 观点\n\n正文', reasoningSummary: '采用实践角度并分三部分展开。',
    }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const gateway = new ModelGateway({ baseUrl: 'https://relay.example/v1/', apiKey: 'test-secret', model: 'deepseek-v4.1-flash-1017' });
    const result = await gateway.generateArticle({ title: '主题', category: '人工智能', summary: '摘要', angle: '实践', sources: [] }, '账号定位');
    assert.equal(request.url, 'https://relay.example/v1/chat/completions');
    assert.equal(request.options.headers.Authorization, 'Bearer test-secret');
    assert.equal(request.body.model, 'deepseek-v4.1-flash-1017');
    assert.equal(request.body.messages[1].content.includes('账号定位'), true);
    assert.equal(result.reasoningSummary, '采用实践角度并分三部分展开。');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('topic generation returns explicit AI suggestions without claiming live news', async () => {
  const originalFetch = globalThis.fetch;
  let userPayload;
  globalThis.fetch = async (_url, options) => {
    userPayload = JSON.parse(options.body).messages[1].content;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ topics: [{
      title: '团队如何评估 AI 节省的时间', category: '人工智能', summary: '拆解效率收益。', angle: '用一周任务记录做对比。', score: 87, tags: ['效率'], reasoningSummary: '适合小团队实操。',
    }] }) } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const gateway = new ModelGateway({ baseUrl: 'https://relay.example/v1', apiKey: 'test-secret', model: 'topic-model' });
    const [topic] = await gateway.generateTopics({ prompt: '重视可落地案例', profile: '服务小团队', existingTitles: ['已写文章'] });
    assert.equal(topic.status, 'AI推荐');
    assert.equal(topic.sources[0].url, '');
    assert.equal(topic.score, 87);
    assert.equal(JSON.parse(userPayload).avoidRepeatingTitles[0], '已写文章');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('evidence-aware topic generation passes references to model and preserves citation IDs',async()=>{
 const originalFetch=globalThis.fetch;let input;
 globalThis.fetch=async(_url,options)=>{input=JSON.parse(options.body);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({topics:[{title:'有依据的选题',category:'科技',summary:'测试',angle:'实际案例',hotspotIds:['hot-1'],articleIds:['article-a'],reasoningSummary:'参考提供的阅读记录。',verificationNotes:'核实原始新闻'}]})}}]}));};
 try {
  const gateway=new ModelGateway({baseUrl:'https://model.example/v1',apiKey:'test',model:'test'});
  const [topic]=await gateway.generateTopics({evidence:{hotspots:[{id:'hot-1'}],articles:[{id:'article-a'}]}});
  assert.deepEqual(topic.hotspotIds,['hot-1']);assert.deepEqual(topic.articleIds,['article-a']);
  assert.equal(JSON.parse(input.messages.at(-1).content).evidence.hotspots[0].id,'hot-1');
 }finally{globalThis.fetch=originalFetch;}
});
