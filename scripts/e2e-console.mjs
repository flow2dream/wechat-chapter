// npm run test:ui。默认使用 Playwright Chromium，也可设置 PLAYWRIGHT_BROWSER_CHANNEL=chrome。
// 通过浏览器路由直接返回构建产物和内存数据，不启动采集器，不连接微信或线上数据台。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from '../server/article-evolution.js';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import appMeta from '../src/app/version.json' with { type: 'json' };
import { toArticleCard, listWechatArticles, wechatOverview, wechatArticleDetail } from '../server/wechat-data.js';
import { aggregateWechatDays } from '../server/wechat-daily.js';
import { WechatBrowserCollector } from '../server/wechat-browser.js';
import { validateWechatSyncPayload } from '../server/wechat-sync.js';

const origin = 'http://127.0.0.1:32001';
const samples = Array.from({ length: 23 }, (_, i) => ({
  id: `a${i}`, pageType: 'published', title: `示例文章第${i + 1}篇`, author: '编辑部',
  publishedAt: `2026-12-03T02:${String(30 - i).padStart(2, '0')}:00Z`,
  metrics: i === 0 ? [{ name: '阅读次数', value: 130 }, { name: '分享次数', value: 9 }, { name: '分享人数', value: 4 }]
    : i === 1 ? [{ name: '阅读人数', value: 80 }, { name: '分享人数', value: 2 }, { name: '分享', value: 7 }]
      : i === 2 ? [{ name: '分享人数', value: 0, unit: 'count' }] : [],
}));
const snapshots = [100, 120, 130].map((value, i) => ({
  ...samples[0], contentId: 'a0', capturedAt: `2026-12-0${i + 1}T03:00:00Z`,
  metrics: [{ name: '阅读次数', value }, { name: '阅读人数', value: 70 + i }, { name: '分享次数', value: 7 + i }, { name: '分享人数', value: 2 + i }],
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
  const observations = [{ capturedAt: '2026-12-04T02:30:00Z', reads: 122 }];
  const tasks = [];
  const evolution = createArticleEvolutionStore(dirName, {
    now: () => clock,
    listSubmissions: () => [...tasks,{id:'feedback',status:'rejected',article:{title:'上次投稿'},reviewNote:'缺少单位说明'}],
    listSnapshots: id => id === 'a0' ? observations : [],
  });
  const [prediction] = evolution.savePredictions([{ claim: '工具更新发布满 24h 阅读高于基准', baselineReads: 100, expectedLift: 0.2 }]);
  const conflict = enabled => {
    tasks.length = 0;
    if (enabled) for (const id of ['draft-a','draft-b']) tasks.push({ id, status: 'uploaded', uploadedAt: '2026-12-02T05:00:00Z',
      evolution: { predictionIds: [prediction.id] } });
  };
  evolution.saveHypotheses([{ claim: '办公集成高于模型发布 2.5%', dimension: 'topic' }]);
  evolution.addStandingRule({ text: '开篇写明项目名称' });
  evolution.addStandingRule({ text: '价格数字写明币种', source:'repeated' });
  evolution.addStandingRule({ text: '结尾给出操作步骤', source:'rejection' });
  evolution.saveLatestAnalysis('# 样本复盘');
  clock = Date.parse('2026-12-04T08:00:00Z');
  evolution.savePublishedRecent({ items: samples.slice(0, 2).map(item => ({ ...toArticleCard(item), note: '选题:工具更新；角度:教程方法' })) });
  evolution.syncDecisions('startup');
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  let listLoads = 0;
  let unlinkAttempts = 0, historyAttempts = 0, reviewAttempts = 0;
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
        const body = path === '/api/wechat/cover' ? route.request().headers()['content-type'] : route.request().postData() ? route.request().postDataJSON() : null;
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
      const { predictions } = route.request().postDataJSON();
      if (!predictions[0].targetArticleId && ++unlinkAttempts === 1) return json({ error: '暂时无法解除关联' }, 503);
      evolution.savePredictions(predictions);
      return json({ memory: evolution.getMemory() });
    }
    if (method === 'POST' && path.startsWith('/api/wechat/evolution/predictions/') && path.endsWith('/resolve')) {
      const {status, reason} = route.request().postDataJSON();
      if (++reviewAttempts === 1) return json({ error: '暂时无法保存判定' }, 503);
      evolution.resolvePrediction(path.split('/').at(-2), status, reason);
      return json({ memory: evolution.getMemory() });
    }
    if (method === 'DELETE' && path.startsWith('/api/wechat/evolution/predictions/')) {
      evolution.deletePrediction(path.split('/').at(-1), route.request().postDataJSON().reason);
      return json({ memory: evolution.getMemory() });
    }
    if (method === 'PATCH' && path.startsWith('/api/wechat/evolution/standing-rules/')) {
      evolution.updateStandingRule(path.split('/').at(-1), route.request().postDataJSON());
      return json({ memory: evolution.getMemory() });
    }
    if (method === 'POST' && path.startsWith('/api/wechat/evolution/decisions/') && path.endsWith('/override')) {
      return json(evolution.overrideDecision(path.split('/').at(-2), route.request().postDataJSON().actor));
    }
    if (path.startsWith('/api/wechat/evolution/decisions/')) {
      const id = path.split('/').at(-2);
      if (method==='GET' && path.endsWith('/history')) return json({versions:evolution.decisionHistory(id)});
      if (method==='POST' && path.endsWith('/review')) return json(evolution.actOnDecision(id,route.request().postDataJSON()));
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
        return json(listWechatArticles(store, { ...args, query: args.q, requireReads: args.requireReads === '1', incomplete: args.incomplete === '1' }));
      case 'wechat/browser/status': return json(fixture?.status ?? {
        open: true, loggedIn: true, collection: { status: 'idle' }, automation: { intervalMinutes: 180, days: 14 },
      });
      case 'wechat/sync-runs': return json(fixture?.runs ?? [{ id: 'r1', status: 'succeeded', pageType: 'published', itemCount: 4, shareCoverage: 0, changes: [] }]);
      case 'wechat/covers': return json({ items: [{ mediaId: 'image-b', localId: 'b', localUrl: '/api/media/b/file', name: '夜读封面' }] });
      case 'wechat/evolution/events': return route.fulfill({ headers, contentType: 'text/event-stream', body: ': ok\n\n' });
      case 'wechat/evolution/editorial': return json({ ...evolution.getMemory({days:30,basis:'24h',editorial:true}).editorial,
        weights:{heat:30, news:25, interest:15, timing:5, headline:25},
        candidates:[{id:'test',title:'测试事件',titles:['本地 Agent 测试选题','备选标题'],event:'示例服务调整价格',
          scores:{heat:null,news:23,interest:null,timing:5,headline:20},total:null,reason:'核对价格变化',signals:[],similar:[],
          createdAt:'2026-12-03T02:30:00Z',disclosedAt:'2026-12-03T01:30:00Z',sourceTitle:'原始公告',sourceUrl:'https://example.com'}] });
      case 'wechat/evolution': return json(evolution.getMemory(args));
      case 'wechat/submissions': return json({ items: args.status === 'pending' ? submissions : [], counts: { pending: 2 }, configured: true });
      case 'wechat/publisher': return json({ configured: true, covers: [] });
      case 'skills': return json({ items: [{ id: 'sample', name: '写稿指南' }] });
      case 'skills/sample': return json({ id: 'sample', name: '写稿指南', files: [{ path: 'SKILL.md', content: `# 指南内容 ${++skillVersion}` }] });
      case 'logs': return json({ items: [{ id: '1', source: 'import', level: 'info', message: '模拟导入完成' }] });
      default:
        if (path.startsWith('/api/wechat/evolution/reviews/')) return json(evolution.review(path.split('/').at(-1)));
        if (path.startsWith('/api/wechat/evolution/articles/')) return json(evolution.articleProfile(path.split('/').at(-1)));
        if (path.endsWith('/changes')) return ++historyAttempts === 1 ? json({ error: '暂时不可用' }, 503) : json({ changes: evolution.predictionChanges(path.split('/').at(-2)) });
        if (path.startsWith('/api/wechat/articles/')) return json(wechatArticleDetail(store, path.split('/').at(-1)));
        return json({});
    }
  });
  await page.goto(origin);
  const legacyCondition = () => {
    const file = join(dirName, 'article-evolution', 'predictions.json');
    const ledger = JSON.parse(readFileSync(file,'utf8'));
    ledger.predictions[0].claim = ledger.predictions[0].claim.replace('阅读高于','阅读时长高于');
    writeFileSync(file, JSON.stringify(ledger));
  };
  return { page, errors, listLoads: () => listLoads, releaseNext, fixture, observations, legacyCondition, conflict };
}

const click = (within, name) => within.getByRole('button', { name, exact: true }).click();
const check = (page, selector, hasText) => page.locator(selector).filter({ hasText }).first().waitFor({ state: 'visible' });

async function editorialChecks(page) {
  await check(page,'.ed-card','本地 Agent 测试选题');
  await page.locator('.ed-card summary').first().click();
  await check(page,'.ed-card','备选标题');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await click(page,'标题与复盘');
  await check(page,'.ed-board','两种判断');
  await click(page,'读者兴趣');
  await page.getByLabel('观测范围').selectOption('14');
  await page.getByRole('tab',{name:/^近作/}).click();
}

async function evolutionChecks(page, mobile, observations, legacyCondition, conflict) {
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
  await check(page, '.learn-panel', '当前快照仅覆盖 7 天，无法验证所选的 30 天');
  await fits();
  if (mobile) await page.locator('.app-evo-dim summary').first().click();
  await page.locator('.memory-samples summary').first().click();
  await check(page, '.memory-samples li', '示例文章第1篇');
  await tab(/假设/);
  await check(page, '.memory-evidence', '模型发布');
  await page.getByText('核对比较条件',{exact:true}).click();
  const minLift = page.locator('input[name=minLift]');
  assert.equal(await minLift.getAttribute('placeholder'), '原文 2.5%');
  await page.getByLabel('比较符').selectOption('lt');
  assert.equal(await minLift.getAttribute('max'), '500');
  await minLift.fill('15');
  await page.getByLabel('比较符').selectOption('gte');
  assert.equal(await minLift.getAttribute('max'), '100');
  assert.equal(await minLift.inputValue(), '');
  assert.ok(await minLift.evaluate(input => input.validity.valueMissing));
  await minLift.fill('0');
  const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/wechat/evolution/hypotheses'));
  await click(page, '保存条件并重新验证');
  const comparison = (await (await saved).json()).memory.hypotheses[0];
  assert.deepEqual([comparison.operator,comparison.minLift], ['gte',0]);
  await check(page, '.memory-evidence', '本轮取样不完整');
  await page.getByLabel('验证天数').selectOption('7');
  await check(page, '.memory-evidence', '主组还需');
  await page.getByLabel('验证天数').selectOption('30');
  await check(page, '.memory-evidence', '本轮取样不完整');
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
  const refresh = () => click(page.locator(mobile ? '.app-evo-head' : '.evolution-page'), '刷新');
  const accept = page.getByRole('button', { name:'采纳建议', exact:true });
  const article = page.getByLabel('选择预测对应的文章');
  const manual = page.getByText('人工复核与更正', {exact:true});
  await accept.waitFor();
  conflict(true);
  await refresh();
  await check(page,'.memory-evidence','同一预测出现在多篇投稿中');
  await check(page,'.learn-panel','更正后月报 · 0/0');
  await manual.click();
  assert.deepEqual(await article.locator('option').evaluateAll(rows => rows.map(r => r.value)), ['', 'a0']);
  assert.equal(await page.getByText('查找更早发表的文章').count(), 0);
  assert.equal(await page.getByRole('button', { name:/标记命中|标记未中|采纳建议/ }).count(), 0);
  await page.getByRole('button', {name:'归档预测',exact:true}).waitFor();
  await manual.click();
  conflict(false);
  await refresh();
  await check(page,'.learn-panel','更正后月报 · 1/1 · 100%');
  await accept.waitFor();
  observations.push({ ...observations[0], reads: 80 });
  await refresh();
  await check(page,'.learn-panel','1 条观测冲突');
  await check(page,'.learn-panel','原始月报 · 1/1 · 100%');
  await check(page,'.learn-panel','更正后月报 · 0/0');
  await check(page,'.memory-evidence','观测待核对');
  await check(page,mobile ? '.app-evo-pill' : '.evolution-pill','暂停计分');
  assert.equal(await accept.count(),0);
  await fits();
  observations.pop();
  await refresh();
  await check(page,'.learn-panel','更正后月报 · 1/1 · 100%');
  await accept.waitFor();
  await fits();
  await page.getByLabel('选择预测对应的文章').selectOption('');
  assert.ok(await page.getByRole('button', { name: '解除关联', exact: true }).isDisabled());
  await page.getByLabel('关联更正原因').fill('核对投稿后发现选错文章');
  await click(page, '解除关联');
  await page.getByText('暂时无法解除关联', { exact:true }).first().waitFor();
  assert.equal(await page.getByLabel('关联更正原因').inputValue(), '核对投稿后发现选错文章');
  assert.equal(await page.getByLabel('选择预测对应的文章').inputValue(), '');
  await click(page, '解除关联');
  await check(page, '.memory-evidence', '待关联');
  await check(page, '.memory-evidence', '首次冻结');
  await check(page, '.learn-panel', '原始月报 · 1/1 · 100%');
  await check(page, '.learn-panel', '更正后月报 · 0/0');
  await page.getByText('登记基准与变更记录', { exact: true }).click();
  await click(page, '重试加载记录');
  await check(page, '.learn-more', '核对投稿后发现选错文章');
  await article.selectOption('a0');
  await page.getByLabel('关联更正原因').fill('根据发表时间重新确认');
  await click(page, '关联文章');
  await check(page, '.learn-panel', '更正后月报 · 1/1 · 100%');
  legacyCondition();
  await refresh();
  await check(page, '.learn-panel', '1 条预测条件无法核验');
  await check(page, '.memory-evidence', '条件待核对');
  await check(page, '.memory-evidence', '只能核验阅读次数');
  await check(page, '.learn-panel', '原始月报 · 1/1 · 100%');
  await check(page, mobile ? '.app-evo-pill' : '.evolution-pill', '暂停计分');
  assert.deepEqual(await article.locator('option').evaluateAll(rows => rows.map(r => r.value)), ['', 'a0']);
  await article.selectOption('');
  await page.getByLabel('关联更正原因').fill('旧预测时点不再适用');
  await click(page, '解除关联');
  await article.waitFor({ state: 'detached' });
  await fits();
  await page.getByText('人工复核与更正', {exact:true}).click();
  const reason = page.getByLabel('复核依据');
  await reason.fill('核对原文后人工登记');
  await click(page, '标记未中');
  await page.getByText('暂时无法保存判定', {exact:true}).first().waitFor();
  assert.equal(await reason.inputValue(), '核对原文后人工登记');
  await click(page, '标记未中');
  await check(page, '.memory-evidence', '人工判定为未达目标');
  assert.equal(await reason.inputValue(), '');
  assert.ok(await page.getByRole('button', {name:'退回待验证',exact:true}).isDisabled());
  await reason.fill('取消此次人工判定');
  await click(page, '退回待验证');
  await page.getByRole('button', {name:'标记未中',exact:true}).waitFor();
  assert.equal(await reason.inputValue(), '');
  assert.ok(await page.getByRole('button', {name:'归档预测',exact:true}).isDisabled());
  await reason.fill('本次任务已结束');
  page.once('dialog', dialog => dialog.accept());
  await click(page, '归档预测');
  await page.getByText(/归档记录 · 1 条/).click();
  await check(page, '.learn-more', '本次任务已结束');
  await check(page, '.learn-panel', '原始月报 · 1/1 · 100%');
  await tab(mobile ? /规则/ : /全局记忆/);
  await click(page, '停用');
  await click(page, '重新启用');
  await page.getByRole('button', { name: '停用', exact: true }).waitFor();
  const rule = page.locator(mobile ? '.app-evo-card' : '.evolution-rule').filter({hasText:'价格数字写明币种'});
  page.once('dialog', dialog => dialog.accept());
  await click(rule, '设为作者偏好');
  await rule.getByRole('button', {name:'停用',exact:true}).waitFor();
  await tab(/决策/);
  const center = page.getByRole('region',{name:'决策中心'});
  await center.getByLabel('决策类型').selectOption('rejection');
  await center.getByText('依据与执行记录',{exact:true}).click();
  await check(page,'.dc-evidence','缺少单位说明');
  await click(center,'处理这条决策');
  await center.getByLabel('处理方式').selectOption('pause');
  await center.getByLabel('处理理由').fill('等待核对单位');
  await fits();
  await click(center,'保存处理');
  await check(page,'.dc-row','作者 · 暂停 · 等待核对单位');
  await center.getByLabel('决策状态').selectOption('held');
  await center.getByText('变更历史',{exact:true}).click();
  await check(page,'.dc-row','第 1 版');
  await fits();
  await center.getByLabel('决策状态').selectOption('');
  await click(center,'处理这条决策');
  await center.getByLabel('处理理由').fill('本轮已核对');
  await click(center,'保存处理');
  await check(page,'.dc-row','作者 · 恢复跟踪 · 本轮已核对');
  await center.getByLabel('决策类型').selectOption('');
  await page.getByText('历史提议',{exact:true}).waitFor();
  const undo = page.getByRole('button', {name:'撤回',exact:true});
  assert.equal(await undo.count(),1);
  let prompt;
  page.once('dialog', async dialog => { prompt = dialog.message(); await dialog.dismiss(); });
  await undo.click();
  assert.match(prompt,/删除这条待确认的提议[\s\S]*结尾给出操作步骤/);
  page.once('dialog', dialog => dialog.accept());
  await undo.click();
  await page.getByText('已撤回',{exact:true}).waitFor();
  assert.equal(await undo.count(),0);
  if (!mobile) await check(page,'.agent-panel-meta','已撤回 1 条');
  await fits();
  await tab(mobile ? /规则/ : /全局记忆/);
  await rule.getByRole('button', {name:'停用',exact:true}).waitFor();
  assert.equal(await page.getByText('结尾给出操作步骤',{exact:true}).count(),0);
  await fits();
  await tab(/复盘/);
  await check(page, '.memory-evidence', '查看范围与复盘时不同');
  await page.getByLabel('验证天数').selectOption('7');
  await check(page, '.memory-evidence', '复盘后样本或基准已变化');
  await page.getByText(/历史版本 · /).click();
  await page.getByLabel('选择复盘版本').selectOption({index:1});
  await check(page, '.learn-more pre', '样本复盘');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

async function collectorChecks(browser) {
  const page = await browser.newPage();
  await page.route('**/*', route => route.abort());
  const collector = new WechatBrowserCollector({ dataDir: tmpdir() });
  collector.page = page;
  await page.setContent('<title>发表记录</title><article><a href="https://mp.weixin.qq.com/s/delayed">延迟加载</a><span class="appmsg-view">81</span><span class="appmsg-share">—</span><span class="icon-forward">9</span></article>');
  await page.evaluate(() => { setTimeout(() => { document.querySelector('.appmsg-share').innerText = '2'; }, 550); });
  const delayed = await collector.extractArticles('published', null);
  assert.equal(toArticleCard(delayed.items[0]).shares, 2);
  const published = [[0, 0, 0, 0], [4, 0, 0, 0], [17, 0, 0, 0], [81, 2, 2, 1], [93, 5, 7, 3]];
  const counter = (type, value) => `<a href="#stats" class="counter"><i class="weui-desktop-icon appmsg-${type}"></i><span>${value}</span></a>`;
  await page.setContent(`<title>发表记录</title><style>i{display:inline-block;width:16px;height:16px}</style>
    ${published.map(([reads, likes, shares, hearts], index) => `<div class="published-item">
      <div>今天 0${index}:36</div><div>已发表</div><a href="https://mp.weixin.qq.com/s/row${index}">发表文章${index}</a>
      <div>${counter('view', reads)} ${counter('like', likes)} ${counter('share', shares)} ${counter('haokan', hearts)}
        ${counter('comment', '开启留言')} ${counter('underline', 6)} ${counter('forward', 8)}</div></div>`).join('')}
    <article><a href="https://mp.weixin.qq.com/s/missing">未加载文章</a>${counter('share', '—')}${counter('forward', 5)}</article>
    <article><a href="https://mp.weixin.qq.com/s/icon">图标文章</a>
      <span><i class="weui-desktop-icon__appmsg-share"></i>2</span>
      <span title="转发"><i class="weui-desktop-icon__appmsg-forward"></i>12</span></article>`);
  const capture = await collector.extractArticles('published', null);
  const records = validateWechatSyncPayload({ ...capture, sourceUrl: 'https://mp.weixin.qq.com/' }).items;
  const cards = records.map(toArticleCard);
  assert.deepEqual(cards.slice(0, published.length).map(article => [article.reads, article.likers, article.shares]),
    published.map(([reads, likes, shares]) => [reads, likes, shares]));
  assert.deepEqual(cards.map(article => article.shares), [0, 0, 0, 2, 7, null, 2]);
  const summary = listWechatArticles({ wechatContentRecords: () => records }).summary;
  assert.deepEqual(summary.shares, { field: 'shares', label: '分享', value: 11, coverage: 6 });
  await page.setContent(`<title>发表记录</title><style>i,svg{display:inline-block;width:16px;height:16px}</style>
    <article><a href="https://mp.weixin.qq.com/s/flat">平行图标</a><div>
      <i class="appmsg-view"></i>81<i class="appmsg-like"></i><span>5</span><i class="appmsg-share"></i><span>2</span>
      <i class="appmsg-haokan"></i>1<i class="appmsg-forward" title="转发"></i>9</div></article>
    <article><a href="https://mp.weixin.qq.com/s/vector">矢量图标</a><div>
      <svg><use href="#appmsg-share"/></svg>3<span class="icon-forward">7</span></div></article>
    <article><a href="https://mp.weixin.qq.com/s/absent">图标缺值</a><div><i class="appmsg-share"></i><span class="appmsg-like">4</span></div></article>
    <article><a href="https://mp.weixin.qq.com/s/subtotal">分享分项</a><div><span>分享后阅读人数</span><i class="appmsg-share"></i><span>92</span><i class="appmsg-haokan"></i>0</div></article>`);
  const adjacent = await collector.extractArticles('published', null);
  assert.deepEqual(adjacent.items.map(toArticleCard).map(article => [article.reads, article.likers, article.shares]),
    [[81, 5, 2], [null, null, 3], [null, 4, null], [null, null, null]]);
  const counters = [
    '<span aria-label="分享次数" class="icon-share">9</span>',
    '<span title="分享人数"><i class="icon-share"></i>4</span>',
    '<span class="weui-icon-inread">99</span>',
    '<span title="分享到朋友圈次数" class="icon-share-count">8</span>',
    '<span data-metric="share_rate">0.3</span>',
    '<span data-stat-name="share_count" hidden>27</span>',
  ];
  for (const fields of [counters, [...counters].reverse()]) {
    await page.setContent(`<title>发表记录</title><div class="published-item">
      <a href="https://mp.weixin.qq.com/s/example">示例文章</a><div>今天 13:47</div>${fields.join(' ')}
      </div><article><a href="https://mp.weixin.qq.com/s/unknown">另一篇文章</a><span class="icon-share">7</span></article>`);
    const payload = await collector.extractArticles('published', null);
    const { items } = validateWechatSyncPayload({ ...payload, sourceUrl: 'https://mp.weixin.qq.com/' });
    assert.equal(items.length, 2);
    const [article, icon] = items.map(toArticleCard);
    assert.deepEqual([article.shares, article.reads, icon.shares], [9, null, 7]);
  }
  await page.setContent(`<title>发表记录</title><li>
    <article><a href="https://mp.weixin.qq.com/s/first">甲文章</a>
      <div><span title="分享次数">9</span><span title="分享人数">4</span></div>
      <div><span>分享到朋友圈</span><span class="icon-share-count">8</span></div>
      <div><span>分享率</span><span class="icon-share-count">3</span>%</div>
    </article>
    <article><a href="https://mp.weixin.qq.com/s/second">乙文章</a>
      <div><span>分享次数</span><span>7</span></div><span>分享人数 2</span>
    </article>
    <article><a href="https://mp.weixin.qq.com/s/third">丙文章</a>
      <span aria-label="分享：5次" class="icon-share">5</span><span aria-label="分享：3人" class="icon-share">3</span>
    </article></li>`);
  const nested = await collector.extractArticles('published', null);
  assert.deepEqual(nested.items.map(toArticleCard).map(card => [card.title, card.shares]), [
    ['甲文章', 9], ['乙文章', 7], ['丙文章', 5],
  ]);
  await page.setContent(`<title>图文分析</title><article><a href="https://mp.weixin.qq.com/s/example">示例文章</a>
    <span title="累计分享次数">9</span><span title="分享次数">2</span></article>`);
  const analytics = await collector.extractArticles('analytics', null);
  assert.equal(toArticleCard(analytics.items[0]).shares, 9);
  assert.equal(analytics.items[0].metrics.find(metric => metric.period === 'unknown').value, 2);
  const batchArticle = (id, likes, shares) => '<div><a class="weui-desktop-mass-appmsg__title" href="https://mp.weixin.qq.com/s/batch' + id
    + '">同批文章' + id + '</a><div>' + counter('view', 10 + id) + counter('like', likes) + counter('share', shares) + '</div></div>';
  await page.setContent('<title>发表记录</title><style>i{display:inline-block;width:16px;height:16px}</style>'
    + '<div class="publish_hover_content"><em class="weui-desktop-mass__time">2026年12月18日 11:07</em>'
    + '<table hidden><tbody><tr><td>干扰日期</td><td>2026-12-12</td></tr></tbody></table>'
    + batchArticle(1, 0, 2) + batchArticle(2, 3, 0) + '</div>'
    + '<div class="publish_hover_content"><em class="weui-desktop-mass__time">2026-12-17 08:59</em>' + batchArticle(3, 4, 1) + '</div>');
  const batches = await collector.extractArticles('published', null);
  assert.deepEqual(batches.items.map(toArticleCard).map(c => [c.publishedAt, c.reads, c.likers, c.shares]), [
    ['2026-12-18T03:07:00.000Z', 11, 0, 2], ['2026-12-18T03:07:00.000Z', 12, 3, 0], ['2026-12-17T00:59:00.000Z', 13, 4, 1],
  ]);
  for (const [type, title] of [['published', '发表记录'], ['analytics', '图文分析']]) {
    await page.setContent('<title>' + title + '</title><table><thead><tr><th>文章标题</th><th>日期</th><th>阅读次数</th></tr></thead>'
      + '<tbody><tr><td>日期对照测试</td><td>2026-12-17</td><td>10</td></tr></tbody></table>');
    const { items: [row] } = await collector.extractArticles(type, null);
    assert.equal(row.publishedAt, type === 'published' ? '2026-12-16T16:00:00.000Z' : null);
    assert.equal(row.metrics[0].period, type === 'published' ? null : 'day:2026-12-17');
  }
  await page.close();
  console.log('WeChat collector OK');
}

async function webChecks(browser) {
  const { page, errors, listLoads, observations, legacyCondition, conflict } = await openConsole(browser, false);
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
  await check(page, '.articles-summary-bar', '分享 16');
  assert.deepEqual(await page.locator('.data-article-head span').filter({ hasText: '分享' }).allTextContents(), ['分享']);
  assert.deepEqual((await page.locator('.data-article-row [data-label="分享"]').allTextContents()).slice(0, 4), ['9', '7', '0', '—']);
  assert.equal(listLoads(), 1);
  await check(page, '.data-article-row:nth-child(2)', '阅读人数 80');
  const desktopSize = page.viewportSize();
  for (const width of [390, 900]) {
    await page.setViewportSize({ width, height: 844 });
    for (const selector of ['.data-article-date', '[data-label="分享"]', '[data-label="点赞次数"]']) {
      assert.ok(await page.locator('.data-article-row').first().locator(selector).isVisible(), selector + ' at ' + width);
    }
  }
  await page.setViewportSize(desktopSize);
  await page.getByLabel('文章排序').selectOption('readers');
  await check(page, '.data-article-row:first-child', '示例文章第2篇');
  await page.getByLabel('文章排序').selectOption('reads');
  await check(page, '.data-article-row:first-child', '示例文章第1篇');
  await page.locator('.data-article-row').first().click();
  await check(page, '.article-detail-stats', '阅读人数');
  await check(page, '.article-detail-stats', '分享9');
  await click(page.locator('.article-history-head'), '分享');
  await check(page, '.snapshot-table-row:first-child', '分享 9');
  assert.doesNotMatch(await page.locator('.article-detail-drawer').innerText(), /分享次数|分享人数|分享待核/);
  assert.equal(await page.locator('.mini-trend circle').count(), 3);
  await page.keyboard.press('Escape');
  await click(page, '下一页');
  await check(page, '.content-pagination', '第 2 / 2 页');
  await check(page, '.data-article-row:first-child', '示例文章第21篇');
  // 让空查询的 300ms 防抖窗口过去，第二页必须仍在。真正搜索时才回到首页。
  await page.getByLabel('搜索已采集文章').fill('  ');
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.match(await page.locator('.content-pagination').innerText(), /第 2 \/ 2 页/);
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
  await page.locator('.sync-run-row').first().click();
  await check(page, '.sync-run-details', '本轮读到分享 0/4 篇');
  await page.getByLabel('采集范围', { exact: true }).selectOption('all');
  assert.equal(await page.getByLabel('采集天数').count(), 0);
  await visit('进化记忆');
  await editorialChecks(page);
  await evolutionChecks(page, false, observations, legacyCondition, conflict);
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
  fixture.runs.push({ id: 'r1', status: 'succeeded', itemCount: 2, shareCoverage: 2, insertedCount: 2, changes: [{ contentId: 'a0', title: samples[0].title }] });
  fixture.status.collection = { status: 'succeeded', saved: 2, finishedAt: '2026-12-03T09:00:00Z' };
  await check(page, '.app-run-toggle', '新增 2');
  await page.locator('.app-run-toggle').click();
  await check(page, '.app-run-changes', '本轮读到分享 2/2 篇');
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
  const { page, errors, releaseNext, fixture, observations, legacyCondition, conflict } = await openConsole(browser, true);
  const tab = name => click(page.locator('.app-tabs'), name);
  const rows = '.app-page:not(.is-off) .app-row';
  await check(page, '.app-hero-value', '130');
  await check(page, '.app-hero .app-metric', '16分享');
  assert.doesNotMatch(await page.locator('.app-hero').innerText(), /分享次数|分享人数|分享待核/);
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
  await check(page, '.app-detail-numbers .app-metric', '7分享');
  assert.doesNotMatch(await page.locator('.app-detail-numbers').innerText(), /分享次数|分享人数|分享待核/);
  await click(page, '返回');
  await tab('采集');
  await mobileCollection(page, fixture);
  await page.setViewportSize({ width: 320, height: 640 });
  await tab('进化');
  await editorialChecks(page);
  await check(page, '.app-evo-card-meta', '人数 80');
  assert.equal(fixture.memoryLoads, 1);
  fixture.failMemory = true;
  await click(page, '刷新');
  await check(page, '.app-evo-head', '暂时无法读取记忆');
  await check(page, '.app-evo-card-meta', '人数 80');
  fixture.failMemory = false;
  await click(page, '重试');
  await page.locator('.app-evo-head .app-error').waitFor({ state: 'hidden' });
  await evolutionChecks(page, true, observations, legacyCondition, conflict);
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
  await collectorChecks(browser);
  await webChecks(browser);
  await mobileChecks(browser);
} finally {
  await browser.close();
}
