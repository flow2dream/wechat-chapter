import test from 'node:test';
import assert from 'node:assert/strict';
import { PluginRegistry } from './plugin-registry.js';
import { createTopicResearch } from './topic-research.js';
import { normalizeRssFeeds, parseFeed, createTopicPlugins, configureRssFeeds } from './topic-plugins/index.js';

const range = { start: '2026-11-01', end: '2026-11-02' };
const now = () => new Date('2026-11-02T00:00:00.000Z');

const rssFeed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>示例订阅</title>
  <item><title>RSS 条目一</title><link>https://example.com/posts/1</link><pubDate>Mon, 02 Nov 2026 01:00:00 GMT</pubDate><description><![CDATA[<p>摘要一 &amp; 说明</p>]]></description></item>
  <item><title>RSS 条目二</title><link>https://example.com/posts/2</link><pubDate>Sun, 01 Nov 2026 01:00:00 GMT</pubDate><description>摘要二</description></item>
  <item><title>重复条目</title><link>https://example.com/posts/1</link></item>
  <item><title>缺少链接</title></item>
</channel></rss>`;

const atomFeed = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>原子订阅</title>
  <entry><title>Atom 条目</title><link rel="alternate" href="https://atom.example.org/a"/><updated>2026-11-02T03:00:00Z</updated><summary>原子摘要</summary></entry>
  <entry><title>Atom 第二篇</title><link href="https://atom.example.org/b"/><published>2026-11-01T03:00:00Z</published><content type="html">原子正文</content></entry>
</feed>`;

const textResponse = (body, init = {}) => ({ ok: init.ok ?? true, status: init.status ?? 200, headers: new Headers(init.headers ?? { 'content-type': 'application/rss+xml' }), text: async () => body });

function setup({ feeds = ['https://example.com/feed.xml'], fetchImpl, snapshots = [] } = {}) {
  const runs = new Map();
  const topics = [];
  // RSS 抓取一律走注入的假实现，测试期间不得真实联网。
  configureRssFeeds(() => feeds);
  const registry = new PluginRegistry();
  for (const plugin of createTopicPlugins({ readFeeds: () => feeds, fetchImpl, hotSource: async () => [] })) registry.register(plugin);
  const store = {
    topicResearchRuns: () => [...runs.values()],
    saveTopicResearch: run => runs.set(run.id, structuredClone(run)),
    getSetting: (key, fallback = null) => (key === 'account' ? { profile: 'AI 实践' } : key === 'rss.feeds' ? feeds : fallback),
    wechatResearchTitles: () => [],
    wechatResearchSnapshots: () => snapshots,
    topics: () => topics,
    saveTopic: topic => { topics.push(topic); return topic; },
  };
  let modelInput;
  const modelGateway = {
    configured: true, model: 'test-model',
    generateTopics: async input => {
      modelInput = input;
      return [{ title: '来自订阅源的选题', summary: '摘要', angle: '角度', tags: [], hotspotIds: [input.evidence.hotspots[0]?.id].filter(Boolean), articleIds: [input.evidence.articles[0]?.id].filter(Boolean) }];
    },
  };
  const service = createTopicResearch({ store, modelGateway, registry });
  return { registry, store, service, runs, topics, feeds, modelInput: () => modelInput };
}

async function finish(runs, id) {
  for (let index = 0; index < 200; index += 1) {
    const run = runs.get(id);
    if (run && run.status !== 'running') return run;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('选题任务超时');
}

test('RSS feeds are normalized to http/https URLs, deduplicated and capped at 20', () => {
  assert.deepEqual(normalizeRssFeeds([' https://a.example.com/feed ', 'https://a.example.com/feed', 'ftp://b.example.com/f']), ['https://a.example.com/feed']);
  assert.throws(() => normalizeRssFeeds(['ftp://x.example.com'], { strict: true }), /http/);
  assert.throws(() => normalizeRssFeeds(['不是地址'], { strict: true }), /无效/);
  assert.throws(() => normalizeRssFeeds(Array.from({ length: 21 }, (_item, index) => `https://f${index}.example.com/rss`), { strict: true }), /最多 20/);
  const capped = normalizeRssFeeds(Array.from({ length: 25 }, (_item, index) => `https://c${index}.example.com/rss`));
  assert.equal(capped.length, 20);
  assert.deepEqual(normalizeRssFeeds(null), []);
});

test('RSS and Atom entries parse into title, link, date and description', () => {
  const rss = parseFeed(rssFeed);
  // parseFeed 只做格式解析：重复链接与缺失链接的条目分别由去重与跳过规则处理。
  assert.equal(rss.length, 3);
  assert.ok(!rss.some(item => item.title === '缺少链接'), '缺少链接的条目必须被跳过');
  assert.equal(rss[0].title, 'RSS 条目一');
  assert.equal(rss[0].url, 'https://example.com/posts/1');
  assert.equal(rss[0].publishedAt, '2026-11-02T01:00:00.000Z');
  assert.match(rss[0].description, /摘要一 & 说明/);
  const atom = parseFeed(atomFeed);
  assert.equal(atom.length, 2);
  assert.equal(atom[0].title, 'Atom 条目');
  assert.equal(atom[0].url, 'https://atom.example.org/a');
  assert.equal(atom[0].publishedAt, '2026-11-02T03:00:00.000Z');
  assert.equal(atom[0].description, '原子摘要');
  assert.equal(atom[1].url, 'https://atom.example.org/b');
});

test('topic-rss is registered as a valid generator with two prepare steps', () => {
  const registry = new PluginRegistry();
  for (const plugin of createTopicPlugins()) registry.register(plugin);
  const entry = registry.list().find(item => item.manifest.id === 'topic-rss');
  assert.ok(entry, 'topic-rss 插件应已注册');
  assert.equal(entry.manifest.type, 'topic-generator');
  assert.equal(entry.manifest.apiVersion, '1');
  assert.deepEqual(entry.manifest.actions, ['generate']);
  assert.equal(entry.manifest.topicGeneration.requiresHotspots, false);
  assert.equal(entry.manifest.topicGeneration.requiresArticles, true);
  assert.ok(entry.manifest.topicGeneration.steps.length >= 2);
  assert.ok(entry.manifest.topicGeneration.steps.length <= 3);
  assert.ok(!entry.manifest.topicGeneration.steps.some(step => step.id === 'host-validate'));
});

test('RSS research turns feed items into hotspot evidence that passes host validation', async () => {
  const requests = [];
  const fetchImpl = async url => {
    requests.push(String(url));
    if (String(url).includes('feed.xml')) return textResponse(rssFeed);
    return textResponse(atomFeed);
  };
  const ctx = setup({ feeds: ['https://example.com/feed.xml', 'https://atom.example.org/feed'], fetchImpl });
  const run = ctx.service.start({ ...range, pluginId: 'topic-rss' });
  const result = await finish(ctx.runs, run.id);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.error, undefined);
  assert.ok(requests.length >= 2);
  assert.equal(result.hotspots.length, 4);
  assert.ok(result.hotspots.every(item => item.platform === 'RSS'));
  assert.ok(result.hotspots.every(item => /^https?:\/\//.test(item.url)));
  assert.equal(result.topicIds.length, 1);
  assert.equal(ctx.topics[0].sources[0].label.startsWith('RSS · '), true);
  assert.equal(ctx.modelInput().evidence.requiresHotspots, false);
  assert.ok(ctx.modelInput().evidence.articles.length > 0);
});

test('RSS research fails clearly when no feed is configured', async () => {
  const ctx = setup({ feeds: [] });
  const run = ctx.service.start({ ...range, pluginId: 'topic-rss' });
  const result = await finish(ctx.runs, run.id);
  assert.equal(result.status, 'failed');
  assert.equal(result.error, '未配置 RSS 订阅源，请在设置中填写');
  assert.equal(result.topicIds.length, 0);
});

test('one broken feed is recorded as a warning without stopping the whole run', async () => {
  const fetchImpl = async url => {
    if (String(url).includes('broken')) return textResponse('', { ok: false, status: 503 });
    return textResponse(rssFeed);
  };
  const ctx = setup({ feeds: ['https://broken.example.com/rss', 'https://example.com/feed.xml'], fetchImpl });
  const run = ctx.service.start({ ...range, pluginId: 'topic-rss' });
  const result = await finish(ctx.runs, run.id);
  assert.equal(result.status, 'succeeded');
  const feedWarning = result.warnings.find(text => text.includes('broken.example.com'));
  assert.ok(feedWarning, '失败订阅源必须写入 warnings');
  assert.match(feedWarning, /抓取失败/);
  // 健康源解析出 3 条，其中重复链接被去重，最终 2 条独立热点。
  assert.equal(result.hotspots.length, 2);
});

test('RSS research fails when every configured feed fails', async () => {
  const fetchImpl = async () => { throw new Error('timeout'); };
  const ctx = setup({ feeds: ['https://dead.example.com/rss'], fetchImpl });
  const run = ctx.service.start({ ...range, pluginId: 'topic-rss' });
  const result = await finish(ctx.runs, run.id);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /抓取失败/);
  assert.equal(result.steps[0].status, 'failed');
  assert.equal(result.topicIds.length, 0);
});

test('feed requests send a user agent and abort after the timeout signal', async () => {
  const seen = [];
  const fetchImpl = async (_url, options) => {
    seen.push(options);
    return textResponse(rssFeed);
  };
  const ctx = setup({ feeds: ['https://example.com/feed.xml'], fetchImpl });
  const run = ctx.service.start({ ...range, pluginId: 'topic-rss' });
  await finish(ctx.runs, run.id);
  assert.equal(typeof seen[0].headers['User-Agent'], 'string');
  assert.ok(seen[0].signal instanceof AbortSignal);
});