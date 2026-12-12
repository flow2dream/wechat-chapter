// npm run test:ui。默认使用 Playwright Chromium，也可设置 PLAYWRIGHT_BROWSER_CHANNEL=chrome。
// 通过浏览器路由直接返回构建产物和内存数据，不启动采集器，不连接微信或线上数据台。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from '../server/article-evolution.js';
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
  const dirName = mkdtempSync(join(tmpdir(), 'console-evolution-'));
  page.on('close', () => rmSync(dirName, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-02T04:00:00Z');
  const evolution = createArticleEvolutionStore(dirName, {
    now: () => clock,
    listSnapshots: id => id === 'a0' ? [{ capturedAt: '2026-12-04T02:30:00Z', reads: 122 }] : [],
  });
  evolution.savePredictions([{ claim: '工具更新发布满 24h 阅读高于基准', baselineReads: 100, expectedLift: 0.2 }]);
  evolution.saveHypotheses([{ claim: '办公集成高于模型发布', dimension: 'topic' }]);
  evolution.saveLatestAnalysis('# 样本复盘');
  clock = Date.parse('2026-12-04T08:00:00Z');
  evolution.savePublishedRecent({ items: samples.slice(0, 2).map(item => ({ ...toArticleCard(item), note: '选题:工具更新；角度:教程方法' })) });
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
      'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Allow-Methods': 'GET,OPTIONS,PUT',
    } });
    if (route.request().method() === 'OPTIONS') return json({});
    if (url.origin === origin && (path === '/' || /^\/assets\/[\w.-]+$/.test(path))) {
      return route.fulfill({ path: fileURLToPath(new URL(path === '/' ? 'index.html' : path.slice(1), dir)) });
    }
    if (route.request().method() === 'PUT' && path === '/api/wechat/evolution/predictions') {
      evolution.savePredictions(route.request().postDataJSON().predictions);
      return json({ memory: evolution.getMemory() });
    }
    if (route.request().method() === 'PUT' && path === '/api/wechat/evolution/features') {
      evolution.saveArticleFeatures(route.request().postDataJSON().features);
      return json({ memory: evolution.getMemory() });
    }
    if (route.request().method() === 'PUT' && path === '/api/wechat/evolution/hypotheses') {
      evolution.saveHypotheses(route.request().postDataJSON().hypotheses);
      return json({ memory: evolution.getMemory() });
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
      case 'wechat/evolution': return json(evolution.getMemory(args));
      case 'wechat/submissions': return json({ items: args.status === 'pending' ? submissions : [], counts: { pending: 2 }, configured: true });
      case 'wechat/publisher': return json({ configured: true, covers: [] });
      case 'skills': return json({ items: [{ id: 'sample', name: '写稿指南' }] });
      case 'skills/sample': return json({ id: 'sample', name: '写稿指南', files: [{ path: 'SKILL.md', content: `# 指南内容 ${++skillVersion}` }] });
      case 'logs': return json({ items: [{ id: '1', source: 'import', level: 'info', message: '模拟导入完成' }] });
      default:
        if (path.startsWith('/api/wechat/evolution/reviews/')) return json(evolution.review(path.split('/').at(-1)));
        if (path.startsWith('/api/wechat/evolution/articles/')) return json(evolution.articleProfile(path.split('/').at(-1)));
        if (path.endsWith('/changes')) return json({ changes: evolution.predictionChanges(path.split('/').at(-2)) });
        if (path.startsWith('/api/wechat/articles/')) return json(wechatArticleDetail(store, path.split('/').at(-1)));
        return json({});
    }
  });
  await page.goto(origin);
  return { page, errors, listLoads: () => listLoads, releaseNext };
}

const click = (within, name) => within.getByRole('button', { name, exact: true }).click();
const check = (page, selector, hasText) => page.locator(selector).filter({ hasText }).first().waitFor({ state: 'visible' });

async function evolutionChecks(page, mobile) {
  const tab = name => page.getByRole('tab', { name }).click();
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('.learn-article summary').first().click();
  await check(page,'.learn-article[open]','122 次');
  await fits();
  await page.getByRole('button', { name: '编辑标签' }).first().click();
  assert.equal(await page.locator('.memory-fields select').count(), 8);
  await page.getByLabel('角度', { exact: true }).selectOption('权限边界');
  await click(page, '保存标签');
  await check(page, mobile ? '.app-evo-tags' : '.evolution-feature-tags', '权限边界');
  await page.getByRole('button', { name: '编辑标签' }).first().click();
  await page.getByLabel('角度', { exact: true }).selectOption('');
  await click(page, '保存标签');
  await page.locator('.memory-fields').waitFor({ state: 'hidden' });
  assert.match(await page.locator(mobile ? '.app-evo-tags' : '.evolution-feature-tags').first().innerText(), /教程方法/);
  await tab(/写稿建议/);
  await check(page, '.learn-brief', '下一篇怎么写');
  await page.getByLabel('筛选选题').selectOption('办公集成');
  await check(page, '.learn-list', '办公集成');
  await fits();
  await tab(mobile ? /归因/ : /选题\/框架/);
  await check(page, '.learn-panel', '72h 精确观测');
  await page.getByLabel('阅读时点').selectOption('72h');
  await check(page, '.learn-panel', '24h 精确观测');
  await page.getByLabel('阅读时点').selectOption('24h');
  await page.getByLabel('验证天数').selectOption('30');
  await check(page, '.learn-panel', '近似');
  await fits();
  if (mobile) await page.locator('.app-evo-dim summary').first().click();
  await page.locator('.memory-samples summary').first().click();
  await check(page, '.memory-samples li', '示例文章第1篇');
  await tab(/假设/);
  await check(page, '.memory-evidence', '模型发布');
  await page.getByText('核对比较条件',{exact:true}).click();
  await page.getByLabel('比较符').selectOption('gte');
  await click(page, '保存条件并重新验证');
  await check(page, '.memory-evidence', '主组还需');
  await fits();
  await tab(/预测/);
  await check(page, '.learn-panel', '暂无可验证结果');
  await page.getByText('查找更早发表的文章').click();
  await click(page, '搜索历史');
  await check(page,'.learn-more','可选 23 篇');
  await check(page, '.memory-evidence', '目标 ≥ 120 次');
  await page.getByLabel('选择预测对应的文章').selectOption('a0');
  await click(page, '关联文章');
  await check(page, '.memory-evidence', '采到 122 次');
  await check(page, '.memory-evidence', '达到目标');
  await check(page,'.learn-panel','100%');
  await fits();
  await page.getByLabel('选择预测对应的文章').selectOption('');
  await click(page, '解除关联');
  await check(page, '.memory-evidence', '待关联');
  await tab(/复盘/);
  await check(page, '.memory-evidence', '复盘后样本或基准已变化');
  await page.getByText(/历史版本 · /).click();
  await page.getByLabel('选择复盘版本').selectOption({index:1});
  await check(page, '.learn-more pre', '样本复盘');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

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
  await visit('进化记忆');
  await evolutionChecks(page, false);
  for (const name of ['图片素材', '设置与 MCP', '运行日志', '扫码登录', '数据概览']) await visit(name);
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
  await evolutionChecks(page, true);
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
