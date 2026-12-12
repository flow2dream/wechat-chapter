// npm run test:ui。默认使用 Playwright Chromium，也可设置 PLAYWRIGHT_BROWSER_CHANNEL=chrome。
// 通过浏览器路由直接返回构建产物和内存数据，不启动采集器，不连接微信或线上数据台。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from '../server/article-evolution.js';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import appMeta from '../src/app/version.json' with { type: 'json' };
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

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function mobileData() {
  const drafts = structuredClone(submissions);
  drafts[0].article.content = '[![配图](/api/media/photo/file)](https://example.com/)\n\n' + '这是一段很长的投稿正文。\n\n'.repeat(45);
  drafts[1].article.cover = '';
  return {
    drafts, writes: [], memoryLoads: 0, failMemory: false, expired: false,
    release: { version: appMeta.version, hasApk: true },
    status: { open: false, loggedIn: false, collection: { status: 'idle' }, automation: { intervalMinutes: 180, days: 14 } },
    runs: [],
  };
}

async function openConsole(browser, mobile) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
    serviceWorkers: 'block',
  });
  const dir = new URL(mobile ? '../dist-app/' : '../dist/', import.meta.url);
  const errors = [];
  const fixture = mobile ? mobileData() : null;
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
    const headers = {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization', 'Access-Control-Allow-Methods': 'GET,OPTIONS,PUT,POST,PATCH,DELETE',
    };
    const json = (data, status = 200) => route.fulfill({ json: data, status, headers });
    const method = route.request().method();
    if (method === 'OPTIONS') return json({});
    if (url.origin === origin && (path === '/' || /^\/assets\/[\w.-]+$/.test(path))) {
      return route.fulfill({ path: fileURLToPath(new URL(path === '/' ? 'index.html' : path.slice(1), dir)) });
    }
    if (mobile) {
      if (fixture.expired) return json({ error: '请重新登录' }, 401);
      if (path === '/api/app-release' && method === 'GET') return json(fixture.release);
      if (path.startsWith('/api/media/')) return route.fulfill({ headers, contentType: 'image/png', body: image });
      if (path === '/api/wechat/evolution' && !url.search) {
        fixture.memoryLoads++;
        if (fixture.failMemory) return json({ error: '暂时无法读取记忆' }, 503);
      }
      if (path === '/api/wechat/submissions' && method === 'GET') {
        const items = fixture.drafts.filter(s => s.status === url.searchParams.get('status'));
        const counts = { pending: 0, uploaded: 0, rejected: 0 };
        for (const draft of fixture.drafts) counts[draft.status]++;
        return json({ items, counts, configured: true });
      }
      const draftPath = path.match(/^\/api\/wechat\/submissions\/(\d+)(?:\/(approve|reopen|reject))?$/);
      const draft = draftPath && fixture.drafts.find(s => s.id === draftPath[1]);
      if (draft && method === 'GET') return json(draft);
      if (method !== 'GET') {
        const body = path === '/api/wechat/cover' ? route.request().headers()['content-type'] : route.request().postDataJSON();
        fixture.writes.push({ method, path, body });
        if (path === '/api/wechat/cover') return json({ mediaId: 'image-c', name: '上传的图片', localUrl: '/api/media/c/file' }, 201);
        if (path === '/api/app-release/check') {
          fixture.release.error = '检查更新失败';
          return json(fixture.release, 502);
        }
        if (path === '/api/wechat/collect/schedule' && method === 'PUT') {
          fixture.status.automation = body;
          return json(body);
        }
        if (path === '/api/wechat/collect' && method === 'POST') {
          fixture.status.collection = { status: 'running', phase: 'reading', items: 2, days: fixture.status.automation.days };
          return json({ ...fixture.status, started: true, days: fixture.status.automation.days }, 202);
        }
        if (draft) {
          if (method === 'PATCH' || draftPath[2] === 'approve') {
            if (body.expectedUpdatedAt !== draft.updatedAt) return json({ error: '稿件已更新，请重新读取' }, 409);
          }
          if (method === 'PATCH') {
            draft.article.cover = body.cover;
            draft.updatedAt = '2026-12-04T08:00:00Z';
          } else if (draftPath[2] === 'approve') {
            draft.status = 'uploaded'; draft.mediaId = 'draft-b';
          } else if (draftPath[2] === 'reject') {
            draft.status = 'rejected'; draft.reviewNote = body.note;
          } else if (draftPath[2] === 'reopen') {
            draft.status = 'pending';
            return json({ submission: draft, draftDeleteError: '草稿箱暂不可用' });
          }
          return json({ submission: draft });
        }
      }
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
      case 'wechat/browser/status': return json(fixture?.status ?? {
        open: true, loggedIn: true, collection: { status: 'idle' }, automation: { intervalMinutes: 180, days: 14 },
      });
      case 'wechat/sync-runs': return json(fixture?.runs ?? []);
      case 'wechat/covers': return json({ items: [{ mediaId: 'image-b', localId: 'b', localUrl: '/api/media/b/file', name: '夜读封面' }] });
      case 'wechat/evolution/events': return route.fulfill({ headers, contentType: 'text/event-stream', body: ': ok\n\n' });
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
  return { page, errors, listLoads: () => listLoads, releaseNext, fixture };
}

const click = (within, name) => within.getByRole('button', { name, exact: true }).click();
const check = (page, selector, hasText) => page.locator(selector).filter({ hasText }).first().waitFor({ state: 'visible' });

async function evolutionChecks(page, mobile) {
  const tab = name => page.getByRole('tab', { name }).click();
  const fits = async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (mobile) await fitsScreen(page);
  };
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

async function fitsScreen(page) {
  const screen = page.locator('.app-screen-scroll:visible');
  const overflow = await screen.evaluate(el => el.scrollWidth - el.clientWidth);
  assert.equal(overflow, 0, `${page.url()} 的滚动区横向溢出 ${overflow}px`);
}

async function mobileCollection(page, fixture) {
  await check(page, '.app-collect-status', '尚未登录公众号');
  assert.deepEqual(fixture.writes, []);
  Object.assign(fixture.status, { open: true, loggedIn: true });
  await click(page, '刷新');
  await check(page, '.app-metric', '14 天');
  const interval = page.getByLabel('采集间隔');
  const days = page.getByLabel('采集范围');
  assert.equal(await interval.inputValue(), '180');
  await days.selectOption('all');
  await click(page, '取消');
  assert.equal(await days.inputValue(), '14');
  assert.deepEqual(fixture.writes, []);
  await days.selectOption('4');
  await interval.selectOption('20');
  await click(page, '保存设置');
  await check(page, '.app-success', '每 20 分钟采集最近 4 天');
  await click(page, '开始采集');
  await check(page, '.app-collect-status', '已发现 2 篇');
  assert.deepEqual(fixture.writes, [
    { method: 'PUT', path: '/api/wechat/collect/schedule', body: { intervalMinutes: 20, days: 4 } },
    { method: 'POST', path: '/api/wechat/collect', body: { pageType: 'published' } },
  ]);
  fixture.runs.push({ id: 'r1', status: 'succeeded', insertedCount: 2, changes: [{ contentId: 'a0', title: samples[0].title }] });
  fixture.status.collection = { status: 'succeeded', saved: 2, finishedAt: '2026-12-03T09:00:00Z' };
  await check(page, '.app-run-toggle', '新增 2');
  await page.locator('.app-run-toggle').click();
  await page.locator('.app-run-change').click();
  await check(page, '.app-story-title', samples[0].title);
  await page.keyboard.press('Escape');
  await check(page, '.app-run-toggle', '新增 2');
  await fitsScreen(page);
}

async function mobileReview(page, fixture) {
  const rows = page.locator('.app-row:visible');
  const entry = rows.filter({ hasText: '第一篇投稿' });
  await entry.click();
  const url = page.url();
  await page.locator('.app-markdown a img:visible').click();
  await page.getByRole('dialog', { name: '图片' }).waitFor();
  assert.equal(page.url(), url);
  await page.keyboard.press('Escape');
  await check(page, '.app-story-title', '第一篇投稿');
  await click(page, '拒绝');
  const field = page.getByLabel('拒绝说明', { exact: false });
  assert.ok(await field.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  await field.fill('请补充来源');
  await click(page, '取消');
  assert.ok(!fixture.writes.some(req => req.path.endsWith('/reject')));
  await click(page, '拒绝');
  await click(page, '确认拒绝');
  await check(page, '.app-success:visible', '已拒绝稿件');
  assert.deepEqual(fixture.writes.at(-1), { method: 'POST', path: '/api/wechat/submissions/1/reject', body: { note: '请补充来源' } });

  await rows.filter({ hasText: '第二篇投稿' }).click();
  await click(page, '选择封面');
  const file = page.getByLabel('上传封面');
  await file.setInputFiles({ name: 'bad.gif', mimeType: 'image/gif', buffer: image });
  await check(page, '.app-review-tools', 'JPG 或 PNG');
  assert.ok(!fixture.writes.some(req => req.path.endsWith('/cover')));
  await file.setInputFiles({ name: 'picture.png', mimeType: 'image/png', buffer: image });
  await check(page, '.app-cover[aria-pressed=true]', '上传的图片');
  assert.equal(fixture.writes.at(-1).body, 'image/png');
  // 另一个客户端在选封面期间更新了正文。旧时间戳不能写入草稿箱。
  fixture.drafts[1].updatedAt = '2026-12-04T07:00:00Z';
  await click(page, '通过并写入草稿箱');
  await check(page, '.app-review-tools', '稿件已更新');
  assert.ok(!fixture.writes.some(req => req.path.endsWith('/approve')));
  await click(page, '刷新投稿');
  await check(page, '.app-review-tools', '已重新读取稿件');
  await click(page, '夜读封面');
  await click(page, '通过并写入草稿箱');
  await check(page, '.app-success:visible', '已写入公众号草稿箱');
  assert.deepEqual(fixture.writes.slice(-2), [
    { method: 'PATCH', path: '/api/wechat/submissions/2', body: { cover: 'image-b', expectedUpdatedAt: '2026-12-04T07:00:00Z' } },
    { method: 'POST', path: '/api/wechat/submissions/2/approve', body: { expectedUpdatedAt: '2026-12-04T08:00:00Z' } },
  ]);
  await click(page, '已入库');
  await rows.filter({ hasText: '第二篇投稿' }).click();
  let prompt;
  page.once('dialog', dialog => { prompt = dialog.message(); return dialog.dismiss(); });
  await click(page, '退回待审核');
  assert.match(prompt, /删除公众号草稿/);
  assert.ok(!fixture.writes.some(req => req.path.endsWith('/reopen')));
  page.once('dialog', dialog => dialog.accept());
  await click(page, '退回待审核');
  await check(page, '.app-error:visible', '微信草稿删除失败');
}

async function mobileChecks(browser) {
  const { page, errors, releaseNext, fixture } = await openConsole(browser, true);
  const tab = name => click(page.locator('.app-tabs'), name);
  const rows = '.app-page:not(.is-off) .app-row';
  await check(page, '.app-hero-value', '130');
  await check(page, '.app-chart', '含估算');
  await click(page, '7 天');
  await page.getByRole('slider', { name: '近 7 天新增阅读折线' }).press('ArrowLeft');
  await check(page, '.app-chart figcaption', '12/2');
  await click(page, '取消选中');
  await check(page, '.app-chart figcaption', '合计');
  await click(page, '30 天');
  await page.getByRole('slider', { name: '近 30 天新增阅读折线' }).waitFor();
  await click(page, '设置');
  await check(page, 'h2.app-section', '已是最新版本');
  await click(page, '检查更新');
  await check(page, '.app-error', '检查更新失败');
  await check(page, 'h2.app-section', '未获取到最新版本');
  await click(page, '返回');
  await click(page, '设置');
  await check(page, '.app-error', '检查更新失败');
  await check(page, 'h2.app-section', '未获取到最新版本');
  await click(page, '返回');
  fixture.writes.length = 0;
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
  await mobileCollection(page, fixture);
  await page.setViewportSize({ width: 320, height: 640 });
  await tab('进化');
  await check(page, '.app-evo-card-meta', '人数 80');
  assert.equal(fixture.memoryLoads, 1);
  fixture.failMemory = true;
  await click(page, '刷新');
  await check(page, '.app-evo-head', '暂时无法读取记忆');
  await check(page, '.app-evo-card-meta', '人数 80');
  fixture.failMemory = false;
  await click(page, '重试');
  await page.locator('.app-evo-head .app-error').waitFor({ state: 'hidden' });
  await evolutionChecks(page, true);
  await tab('审核');
  await mobileReview(page, fixture);
  await tab('概览');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 740, height: 360 });
  await fitsScreen(page);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
  const homeCached = () => page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('gaoxu_home_v1:')));
  assert.equal(await homeCached(), true);
  fixture.expired = true;
  await click(page, '刷新');
  await check(page, '.app-gate', '登录稿序');
  assert.equal(await homeCached(), false);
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
