// npm run test:ui。默认使用 Playwright Chromium，也可设置 PLAYWRIGHT_BROWSER_CHANNEL=chrome。
// 通过浏览器路由直接返回构建产物和内存数据，不启动采集器，不连接微信或线上数据台。
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { toArticleCard, listWechatArticles, wechatOverview, wechatArticleDetail } from '../server/wechat-data.js';
import { aggregateWechatDays } from '../server/wechat-daily.js';

const origin = 'http://127.0.0.1:32001';
const samples = Array.from({ length: 23 }, (_, i) => ({
  id: `a${i}`, pageType: 'published', title: `示例文章第${i + 1}篇`, author: '编辑部',
  publishedAt: `2026-12-03T02:${String(30 - i).padStart(2, '0')}:00Z`,
  metrics: i === 0 ? [{ name: '阅读次数', value: 130 }] : i === 1 ? [{ name: '阅读人数', value: 80 }] : [],
}));
const snapshots = [100, 120, 130].map((value, i) => ({
  ...samples[0], contentId: 'a0', capturedAt: `2026-12-0${i + 1}T03:00:00Z`,
  metrics: [{ name: '阅读次数', value }, { name: '阅读人数', value: 70 + i }],
}));
const store = {
  wechatContentRecords: ({ query } = {}) => samples.filter(row => !query || row.title.includes(query)),
  wechatSyncRuns: () => [],
  wechatSnapshotCount: () => snapshots.length,
  wechatDailyAnalytics: () => aggregateWechatDays(snapshots),
  wechatContentById: id => samples.find(row => row.id === id),
  wechatContentSnapshots: id => id === 'a0' ? [...snapshots].reverse() : [],
};
const submissions = ['第一篇投稿', '第二篇投稿'].map((title, index) => ({
  id: String(index + 1), updatedAt: '2026-12-03T08:00:00Z', status: 'pending',
  article: { title, content: '# 正文\n\n初稿内容', cover: 'image-a' },
}));

async function openConsole(browser, mobile) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
    serviceWorkers: 'block',
  });
  const dir = new URL(mobile ? '../dist-app/' : '../dist/', import.meta.url);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  let listLoads = 0;
  let skillVersion = 0;
  let releaseNext;
  const delayedPage = new Promise(resolve => { releaseNext = resolve; });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = data => route.fulfill({ json: data, headers: {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Allow-Methods': 'GET,OPTIONS',
    } });
    if (route.request().method() === 'OPTIONS') return json({});
    if (url.origin === origin && (path === '/' || /^\/assets\/[\w.-]+$/.test(path))) {
      return route.fulfill({ path: fileURLToPath(new URL(path === '/' ? 'index.html' : path.slice(1), dir)) });
    }
    if (!path.startsWith('/api/') || route.request().method() !== 'GET') return route.abort();
    const args = Object.fromEntries(url.searchParams);
    switch (path.slice(5)) {
      case 'overview': return json(wechatOverview(store, { includeTrend: args.includeTrend !== '0' }));
      case 'wechat/daily': return json(store.wechatDailyAnalytics());
      case 'wechat/articles':
        if (!mobile && args.limit === '20' && args.offset === '0' && !args.q && args.sort === 'published') {
          // 保持请求未完成，跨过一次 5 秒定时刷新。
          if (++listLoads === 1) await new Promise(resolve => setTimeout(resolve, 5300));
        }
        if (mobile && args.offset === '20') await delayedPage;
        return json(listWechatArticles(store, { ...args, query: args.q, requireReads: args.requireReads === '1' }));
      case 'wechat/browser/status': return json({
        open: true, loggedIn: true, collection: { status: 'idle' }, automation: { intervalMinutes: 180, days: 14 },
      });
      case 'wechat/sync-runs': return json([]);
      case 'wechat/evolution/events': return route.fulfill({ contentType: 'text/event-stream', body: ': ok\n\n' });
      case 'wechat/evolution': return json({ publishedRecent: {
        items: samples.slice(0, 2).map(toArticleCard), baseline: { medianReads: 130, medianReaders: 80 },
      } });
      case 'wechat/submissions': return json({ items: args.status === 'pending' ? submissions : [], counts: { pending: 2 }, configured: true });
      case 'wechat/publisher': return json({ configured: true, covers: [] });
      case 'skills': return json({ items: [{ id: 'sample', name: '写稿指南' }] });
      case 'skills/sample': return json({ id: 'sample', name: '写稿指南', files: [{ path: 'SKILL.md', content: `# 指南内容 ${++skillVersion}` }] });
      case 'logs': return json({ items: [{ id: '1', source: 'import', level: 'info', message: '模拟导入完成' }] });
      default:
        if (path.startsWith('/api/wechat/articles/')) return json(wechatArticleDetail(store, path.split('/').at(-1)));
        return json({});
    }
  });
  await page.goto(origin);
  return { page, errors, listLoads: () => listLoads, releaseNext };
}

const click = (within, name) => within.getByRole('button', { name, exact: true }).click();
const check = (page, selector, hasText) => page.locator(selector).filter({ hasText }).first().waitFor({ state: 'visible' });

async function webChecks(browser) {
  const { page, errors, listLoads } = await openConsole(browser, false);
  const visit = async name => {
    await click(page.locator('.sidebar-nav'), name);
    await check(page, '.breadcrumb-current', name);
    await page.locator('.page-cache:not([hidden])').first().waitFor();
  };
  await check(page, '.trend-focus', '区间合计');
  const amount = () => page.locator('.trend-focus strong').textContent();
  assert.equal(await amount(), '30');
  await click(page, '累计');
  assert.equal(await amount(), '130');
  await click(page, '阅读人数');
  assert.equal(await amount(), '72');
  await click(page, '阅读次数');
  await click(page, '7 天');
  await page.locator('.trend-chart rect[role=button]').press('ArrowLeft');
  await check(page, '.trend-focus-meta', '2026-12-02');
  assert.equal(await amount(), '30');

  await visit('文章列表');
  await check(page, '.data-article-row', '示例文章第1篇');
  assert.equal(listLoads(), 1);
  await page.getByLabel('文章排序').selectOption('readers');
  await check(page, '.data-article-row:first-child', '示例文章第2篇');
  await page.getByLabel('文章排序').selectOption('reads');
  await check(page, '.data-article-row:first-child', '示例文章第1篇');
  await page.locator('.data-article-row').first().click();
  await check(page, '.article-detail-stats', '阅读人数');
  await page.keyboard.press('Escape');
  await click(page, '下一页');
  await check(page, '.content-pagination', '第 2 / 2 页');
  await page.getByLabel('搜索已采集文章').fill('第21篇');
  await check(page, '.articles-summary-bar', '1 篇');

  await visit('待审核');
  await click(page, '编辑');
  await page.locator('.review-content-input').fill('保留我的修改');
  await page.locator('.review-item').nth(1).click();
  await click(page.locator('.confirm-dialog'), '取消');
  assert.equal(await page.locator('.review-content-input').inputValue(), '保留我的修改');
  await page.locator('.review-item').nth(1).click();
  await click(page, '放弃修改');
  await check(page, '.review-preview-panel', '第二篇投稿');
  await visit('写稿 Skills');
  await check(page, '.skills-reader', '指南内容 1');
  await click(page, '刷新 Skills');
  await check(page, '.skills-reader', '指南内容 2');
  await visit('数据采集');
  await page.getByLabel('采集范围', { exact: true }).selectOption('all');
  assert.equal(await page.getByLabel('采集天数').count(), 0);
  for (const name of ['进化记忆', '图片素材', '设置与 MCP', '运行日志', '扫码登录', '数据概览']) await visit(name);
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Web console OK');
}

async function mobileChecks(browser) {
  const { page, errors, releaseNext } = await openConsole(browser, true);
  const tab = name => click(page.locator('.app-tabs'), name);
  const rows = '.app-page:not(.is-off) .app-row';
  await check(page, '.app-hero-value', '130');
  await check(page, '.app-chart', '含估算');
  await tab('文章');
  await check(page, rows, '示例文章第1篇');
  const started = page.waitForRequest(req => req.method() === 'GET' && new URL(req.url()).searchParams.get('offset') === '20');
  await page.locator('.app-more').click();
  await started;
  await page.getByLabel('搜索文章').fill('第21篇');
  await check(page, rows, '示例文章第21篇');
  releaseNext();
  await page.waitForLoadState('networkidle');
  assert.equal(await page.locator(rows).count(), 1);
  await page.getByLabel('搜索文章').fill('');
  await click(page, '阅读人数');
  await check(page, `${rows}:first-child`, '示例文章第2篇');
  await page.locator(rows).first().click();
  await check(page, '.app-page:not(.is-off) .app-metric', '—阅读次数');
  await click(page, '返回');
  await tab('采集');
  await check(page, '.app-metric', '14 天');
  await tab('进化');
  await check(page, '.app-evo-card-meta', '人数 80');
  await page.locator('.app-tabs button').nth(2).click();
  await check(page, rows, '第一篇投稿');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Mobile console OK');
}

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL || undefined });
try {
  await webChecks(browser);
  await mobileChecks(browser);
} finally {
  await browser.close();
}
