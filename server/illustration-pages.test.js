import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverWebPages, extractPageImages, findSourcePageImage } from './illustration-pages.js';

function pageResponse(html) {
  return {
    ok: true, status: 200,
    headers: { get: () => null },
    arrayBuffer: async () => Buffer.from(html),
  };
}

test('热点页提取 og:image 和正文懒加载图片，跳过图标小图', () => {
  const images = extractPageImages({
    url: 'https://news.example.com/event',
    title: '家庭群聊机器人走红',
    html: `<meta property="og:image" content="https://cdn.example.com/hero.jpg">
      <img src="https://cdn.example.com/logo.png" width="80" alt="logo">
      <img src="/placeholder.gif" data-lazy-src="https://cdn.example.com/family.jpg" width="720" height="360" alt="家人分享采购清单">
      <img src="https://cdn.example.com/icon.svg" alt="icon">
      <img src="https://cdn.example.com/small.jpg" width="120" alt="小图">
      <img src="https://cdn.example.com/qrcode-card.png" width="398" height="470">`,
  });
  assert.deepEqual(images.map(image => new URL(image.url).pathname), ['/hero.jpg', '/family.jpg']);
  assert.equal(images[1].alt, '家人分享采购清单');
  assert.equal(images[0].page, 'https://news.example.com/event');
});

test('用热点原词解析相关报道页并跟随 HTTP 链接升级为 HTTPS', async () => {
  const html = `<html><h3 class="vr-title"><a href="http://news.example.com/a&amp;b=1">正午阳光这是什么意思 冲上热搜</a></h3>
    <h3><a href="https://www.sogou.com/link?url=abc">正午阳光是什么梗</a></h3></html>`;
  const pages = await discoverWebPages({
    query: '正午阳光这是什么意思 热搜 图片',
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from(html) }),
  });
  assert.equal(pages[0].url, 'https://news.example.com/a&b=1');
  assert.match(pages[0].label, /正午阳光/);
  assert.equal(pages[1].url, 'https://www.sogou.com/link?url=abc');
});

test('模型选中的热点页图片会被下载并记录完整来源', async () => {
  const pageHtml = `<html><title>OpenClaw 接入热点</title><body><img src="https://cdn.example.com/openclaw-ui.png" width="800" height="480" alt="OpenClaw 配置界面"></body></html>`;
  const traces = [];
  const model = { articleJson: async () => ({ selected: [0], reasons: { '0': '真实配置界面，和当前小节对应' } }) };
  const item = await findSourcePageImage({
    pages: [{ url: 'https://hot.example.com/openclaw', label: '热点页' }],
    query: 'OpenClaw 配置 界面',
    relevanceQuery: '家庭采购群助手 OpenClaw 配置 界面',
    context: { currentBrief: 'OpenClaw 配置界面截图' },
    kind: 'screenshot',
    model,
    fetchImpl: async url => {
      if (String(url).startsWith('https://hot.example.com/')) return pageResponse(pageHtml);
      throw new Error(`不应访问 ${url}`);
    },
    importImpl: async (url, options) => ({ id: 'source-1', url: '/api/media/source-1/file', source: options.source }),
    onTrace: entry => traces.push(entry),
  });
  assert.equal(item.id, 'source-1');
  assert.equal(item.illustrationOrigin, 'source-page');
  assert.equal(item.illustrationPage, 'https://hot.example.com/openclaw');
  assert.equal(item.illustrationImageUrl, 'https://cdn.example.com/openclaw-ui.png');
  assert.match(item.source, /热点\/证据页面 · hot\.example\.com/);
  assert.ok(traces.some(entry => entry.type === 'source-page'));
  assert.ok(traces.some(entry => entry.type === 'source-model-rank' && entry.selected[0] === 0));
  assert.ok(traces.some(entry => entry.type === 'source-selected'));
});

test('模型判断热点页没有合适图片时跳过下载', async () => {
  const traces = [];
  const model = { articleJson: async () => ({ selected: [], reasons: {} }) };
  const item = await findSourcePageImage({
    pages: ['https://hot.example.com/event'],
    query: '家庭采购 现场',
    relevanceQuery: '家庭采购群助手 家庭采购 现场',
    context: { currentBrief: '家庭采购真实场景' },
    kind: 'photo',
    model,
    fetchImpl: async () => pageResponse('<html><title>热点</title><img src="https://cdn.example.com/other.jpg" width="700" height="400" alt="家庭采购现场照片，与当前小节无关"></html>'),
    importImpl: async () => { throw new Error('不应下载无关图片'); },
    onTrace: entry => traces.push(entry),
  });
  assert.equal(item, null);
  assert.ok(traces.some(entry => entry.type === 'source-model-rank' && entry.selected.length === 0));
});

test('只抓取 HTTPS 公开页面，拒绝本机和 HTTP 热点页', async () => {
  for (const url of ['http://news.example.com/event', 'https://127.0.0.1/event', 'file:///tmp/page.html']) {
    let fetched = false;
    const item = await findSourcePageImage({
      pages: [url], query: '家庭采购 现场', kind: 'photo', model: null,
      fetchImpl: async () => { fetched = true; throw new Error('不应抓取'); },
      importImpl: async () => { throw new Error('不应下载'); },
    });
    assert.equal(item, null);
    assert.equal(fetched, false);
  }
});
