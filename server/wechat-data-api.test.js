import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectMetricChanges, listWechatArticles, latestMetricValue, wechatOverview, dailyTrend, wechatArticleDetail } from './wechat-data.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fakeStore() {
  const records = [
    {
      id: 'a1', accountId: 'wechat-account', pageType: 'published', title: '阅读最高', author: '号主', summary: 'AI',
      url: 'https://mp.weixin.qq.com/s/a1', publishedAt: '2026-11-28T02:00:00.000Z', lastSeenAt: '2026-11-30T02:00:00.000Z',
      capturedAt: '2026-11-30T02:00:00.000Z',
      metrics: [
        { name: '阅读次数', value: 1200, unit: '次', period: 'total', measuredAt: '2026-11-30T02:00:00.000Z' },
        { name: '阅读次数', value: 10, unit: '次', period: 'day:2026-11-29', measuredAt: '2026-11-30T02:00:00.000Z' },
        { name: '阅读人数', value: 900, unit: '人', period: 'total', measuredAt: '2026-11-30T02:00:00.000Z' },
        { name: '点赞次数', value: 30, unit: '次', period: 'total', measuredAt: '2026-11-30T02:00:00.000Z' },
      ],
    },
    {
      id: 'a2', accountId: 'wechat-account', pageType: 'published', title: '阅读较低', author: '号主', summary: '',
      url: 'https://mp.weixin.qq.com/s/a2', publishedAt: '2026-11-20T02:00:00.000Z', lastSeenAt: '2026-11-29T02:00:00.000Z',
      capturedAt: '2026-11-29T02:00:00.000Z',
      metrics: [
        { name: '阅读量', value: 300, unit: '次', period: '累计', measuredAt: '2026-11-29T02:00:00.000Z' },
        { name: '阅读人数', value: 240, unit: '人', period: 'total', measuredAt: '2026-11-29T02:00:00.000Z' },
      ],
    },
    { id: 'd1', accountId: 'wechat-account', pageType: 'drafts', title: '草稿文章', url: '', publishedAt: null, lastSeenAt: '2026-11-30T03:00:00.000Z', metrics: [] },
  ];
  return {
    wechatContentRecords: ({ pageType = '', query = '' } = {}) => records.filter(record =>
      (!pageType || record.pageType === pageType)
      && (!query || `${record.title}${record.summary}${record.author}`.includes(query))),
    wechatContentById: id => records.find(record => record.id === id) ?? null,
    wechatContentSnapshots: id => id === 'a1' ? [
      { capturedAt: '2026-11-30T02:00:00.000Z', createdAt: '2026-11-30T02:00:01.000Z', metrics: [{ name: '阅读次数', value: 1200, unit: '次', period: 'total' }] },
      { capturedAt: '2026-11-29T02:00:00.000Z', createdAt: '2026-11-29T02:00:01.000Z', metrics: [{ name: '阅读次数', value: 1000, unit: '次', period: 'total' }] },
    ] : [],
    wechatSyncRuns: () => [{ id: 'run-1', status: 'succeeded', itemCount: 3, insertedCount: 3, updatedCount: 0, capturedAt: '2026-11-30T02:00:00.000Z' }],
    wechatSnapshotCount: () => 2,
    wechatDailyAnalytics: () => [
      { day: '2026-11-29', daily: { reads: { value: 10, coverage: 1 }, readers: { value: 8, coverage: 1 } }, cumulative: { reads: { value: 1300, coverage: 2 }, readers: { value: 1140, coverage: 2 } } },
      { day: '2026-11-30', daily: { reads: { value: 12, coverage: 1 } }, cumulative: { reads: { value: 1200, coverage: 1 }, readers: { value: 900, coverage: 1 } } },
    ],
  };
}

test('latestMetricValue ignores daily periods and picks the cumulative count', () => {
  const record = fakeStore().wechatContentRecords()[0];
  assert.equal(latestMetricValue(record.metrics, 'reads'), 1200);
  assert.equal(latestMetricValue(record.metrics, 'readers'), 900);
  assert.equal(latestMetricValue(record.metrics, 'favorites'), null);
});

test('collectMetricChanges reports readable from-to diffs', () => {
  const previous = [{ name: '阅读次数', value: 10, unit: '次', period: 'total' }];
  const next = [
    { name: '阅读次数', value: 18, unit: '次', period: 'total' },
    { name: '点赞次数', value: 2, unit: '次', period: 'total' },
  ];
  const changes = collectMetricChanges(previous, next);
  assert.deepEqual(changes, [
    { field: 'reads', label: '阅读量', from: 10, to: 18 },
    { field: 'likes', label: '点赞次数', from: null, to: 2 },
  ]);
});

test('listWechatArticles sorts by reads, filters drafts and paginates', () => {
  const store = fakeStore();
  const page = listWechatArticles(store, { sort: 'reads', limit: 1 });
  assert.equal(page.total, 3);
  assert.equal(page.items[0].id, 'a1');
  assert.equal(page.items[0].reads, 1200);
  assert.equal(page.summary.articles, 3);
  assert.equal(page.summary.publishedArticles, 2);
  assert.equal(page.summary.reads.value, 1500);
  const published = listWechatArticles(store, { pageType: 'published', sort: 'title' });
  assert.deepEqual(published.items.map(item => item.id), ['a2', 'a1']);
  const filtered = listWechatArticles(store, { query: 'AI' });
  assert.deepEqual(filtered.items.map(item => item.id), ['a1']);
  const minReads = listWechatArticles(store, { minReads: 500 });
  assert.deepEqual(minReads.items.map(item => item.id), ['a1']);
});

test('overview and trend aggregate the same records without cross-article deduplication', () => {
  const store = fakeStore();
  const readRuns = store.wechatSyncRuns;
  let syncQueries = 0;
  store.wechatSyncRuns = options => { syncQueries += 1; return readRuns(options); };
  const overview = wechatOverview(store, { days: 30 });
  assert.equal(syncQueries, 1);
  assert.equal(overview.totalArticles, 3);
  assert.equal(overview.publishedArticles, 2);
  assert.equal(overview.metrics.reads.value, 1500);
  assert.equal(overview.metrics.reads.coverage, 2);
  assert.equal(overview.metrics.likes.value, 30);
  assert.equal(overview.snapshots, 2);
  assert.equal(overview.sync.lastRun.id, 'run-1');
  const trend = dailyTrend(fakeStore(), { days: 30 });
  assert.equal(trend.points.length, 2);
  assert.equal(trend.totals.dailyReads, 22);
  assert.equal(trend.totals.cumulativeReads, 1200);
  assert.equal(trend.totals.cumulativeReaders, 900);
  assert.equal(overview.trendSummary.cumulativeReads, 1200);
});

test('article detail returns metrics, history and snapshots', () => {
  const detail = wechatArticleDetail(fakeStore(), 'a1');
  assert.equal(detail.article.title, '阅读最高');
  assert.equal(detail.metrics.length, 4);
  assert.deepEqual(detail.history.map(point => point.reads), [1000, 1200]);
  assert.equal(detail.snapshots.length, 2);
  assert.equal(wechatArticleDetail(fakeStore(), 'missing'), null);
});

function freePort() {
  return Number(execFileSync(process.execPath, ['--input-type=module', '--eval',
    "import {createServer} from 'node:net';const s=createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"], { encoding: 'utf8' }).trim());
}

function seed(dataDir) {
  const script = `
    import { store } from './server/store.js';
    import { validateWechatSyncPayload } from './server/wechat-sync.js';
    const now = new Date();
    const item = (i, reads) => ({
      externalId: 'a' + i, title: '接口测试文章 ' + i, author: '测试号', summary: '摘要',
      url: 'https://mp.weixin.qq.com/s/api-test-' + i, publishedAt: new Date(now - i * 86400000).toISOString(),
      metrics: [
        { name: '阅读次数', value: reads, unit: '次', period: 'total' },
        { name: '阅读人数', value: reads - 100, unit: '人', period: 'total' },
        { name: '点赞次数', value: 10, unit: '次', period: 'total' }
      ]
    });
    for (let run = 0; run < 2; run += 1) {
      const payload = validateWechatSyncPayload({
        sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list', pageType: 'published',
        sourcePageTitle: '发表记录', accountId: 'wechat-account',
        capturedAt: new Date(now - (1 - run) * 3600000).toISOString(),
        items: [item(1, 1000 + run * 100), item(2, 500)]
      });
      store.saveWechatSync(payload, 'run-' + run);
    }
  `;
  execFileSync(process.execPath, ['--input-type=module', '--eval', script], { cwd: projectRoot, env: { ...process.env, DATA_DIR: dataDir }, stdio: 'pipe' });
}

async function withServer(work) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wechat-data-api-'));
  seed(dataDir);
  const port = freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      WECHAT_DESKTOP_BRIDGE_TOKEN: 'bridge-token',
      SCHEDULER_DISABLED: '1',
      WECHAT_BROWSER_PROBE_ON_START: 'false',
      WECHAT_COLLECT_INTERVAL_MINUTES: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try { const response = await fetch(`${base}/api/health`); if (response.ok) break; } catch { /* 等待端口就绪 */ }
      await new Promise(done => setTimeout(done, 100));
    }
    await work(base);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
}

test('HTTP API serves article data, overview, trend and detail', async () => {
  await withServer(async base => {
    const healthResponse = await fetch(`${base}/api/health`);
    const health = await healthResponse.json();
    assert.equal(healthResponse.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthResponse.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthResponse.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(healthResponse.headers.get('x-powered-by'), null);
    assert.equal(health.service, 'wechat-data-api');
    assert.match(health.mcp.http, /\/mcp$/);

    const overview = await (await fetch(`${base}/api/overview?days=30`)).json();
    assert.equal(overview.totalArticles, 2);
    assert.equal(overview.metrics.reads.value, 1600);
    const lean = await (await fetch(`${base}/api/overview?days=30&includeTrend=0`)).json();
    assert.deepEqual(lean.metrics, overview.metrics);
    assert.equal(lean.trendPoints, undefined);

    const list = await (await fetch(`${base}/api/wechat/articles?sort=reads&limit=10`)).json();
    assert.equal(list.total, 2);
    assert.equal(list.items[0].reads, 1100);

    const detail = await (await fetch(`${base}/api/wechat/articles/${list.items[0].id}`)).json();
    assert.equal(detail.article.reads, 1100);
    assert.equal(detail.history.length, 2);

    const trend = await (await fetch(`${base}/api/wechat/trend?days=30`)).json();
    assert.ok(Array.isArray(trend.points));
    assert.deepEqual(overview.trendPoints, trend.points);

    const browserStatus = await (await fetch(`${base}/api/wechat/browser/status`)).json();
    assert.equal(browserStatus.supported, true);
    assert.equal(browserStatus.open, false);

    const importedDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const csv = Buffer.from(`文章标题,发布时间,阅读次数,阅读人数,分享次数,分享人数,分享率,朋友圈分享次数\n导入测试文章,${importedDate},321,300,12,4,3%,7\n`);
    const imported = await fetch(`${base}/api/wechat/import?name=import.csv&pageType=published&days=30`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: csv,
    });
    assert.equal(imported.status, 201);
    const importResult = await imported.json();
    assert.equal(importResult.itemCount, 1);
    const importedList = await (await fetch(`${base}/api/wechat/articles?keyword=${encodeURIComponent('导入测试文章')}`)).json();
    const importedItem = importedList.items.find(item => item.title === '导入测试文章');
    assert.equal(importedList.total, 1);
    assert.ok(importedItem);
    assert.equal(importedItem.reads, 321);
    assert.equal(importedItem.shares, 12);
    assert.deepEqual(Object.keys(importedItem).filter(key => key.startsWith('share')), ['shares']);
    assert.deepEqual(importedList.summary.shares, { field: 'shares', label: '分享', value: 12, coverage: 1 });
    const importedDetail = await (await fetch(`${base}/api/wechat/articles/${importedItem.id}`)).json();
    assert.deepEqual(importedDetail.history.map(point => point.shares), [12]);
    assert.deepEqual(importedDetail.metrics.map(metric => metric.name), ['阅读次数', '阅读人数', '分享']);
    const after = await (await fetch(`${base}/api/overview`)).json();
    assert.deepEqual(Object.keys(after.metrics).filter(key => key.startsWith('share')), ['shares']);
    assert.deepEqual(after.metrics.shares, importedList.summary.shares);
  });
});

test('先无链接后补原文，文章列表、详情、概览和进化近作都只计一篇', async () => {
  await withServer(async base => {
    const title = '补齐原文链接的文章';
    const publishedAt = new Date(Date.now() - 86400000).toISOString().slice(0, 10) + 'T05:47:00Z';
    const url = 'https://mp.weixin.qq.com/s/publication';
    const read = path => fetch(base + path).then(response => response.json());
    const upload = async (link, reads) => {
      const response = await fetch(`${base}/api/wechat/import?name=rows.csv&pageType=published`, {
        method: 'POST', headers: { 'Content-Type':'application/octet-stream' },
        body: Buffer.from(`文章标题,发表时间,文章链接,阅读次数\n${title},${publishedAt},${link},${reads}`),
      });
      assert.equal(response.status, 201);
      return response.json();
    };
    const before = await read('/api/overview');
    const initial = await upload('', 0);
    const id = initial.changes[0].contentId;
    const updated = await upload(url, 1);
    assert.deepEqual([updated.insertedCount, updated.updatedCount], [0, 1]);
    const list = await read(`/api/wechat/articles?pageType=published&q=${encodeURIComponent(title)}`);
    assert.equal(list.total, 1);
    assert.equal(list.items[0].id, id);
    assert.equal(list.items[0].url, url);
    const detail = await read(`/api/wechat/articles/${id}`);
    assert.deepEqual(detail.history.map(p => p.reads), [0, 1]);
    const after = await read('/api/overview');
    assert.equal(after.publishedArticles, before.publishedArticles + 1);
    assert.equal(after.snapshots, before.snapshots + 2);
    const memory = await read('/api/wechat/evolution');
    assert.deepEqual(memory.publishedRecent.items.filter(row => row.title === title).map(row => row.id), [id]);
  });
});

test('大文件导入先整体验证，跨 500 行分界的同一文章只记录一次', async () => {
  await withServer(async base => {
    const first = Array.from({ length: 500 }, (_, i) => `批量测试第${i}篇,${i}`);
    const upload = last => fetch(`${base}/api/wechat/import?name=rows.csv&pageType=published&limit=all`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from(['文章标题,阅读次数,文章链接', ...first, last].join('\n')),
    });
    const overview = () => fetch(`${base}/api/overview`).then(response => response.json());
    const before = await overview();
    const invalid = await upload(`错误链接行,3,https://mp.weixin.qq.com/s/${'a'.repeat(4096)}`);
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /url exceeds/);
    const unchanged = await overview();
    assert.equal(unchanged.snapshots, before.snapshots);
    assert.equal(unchanged.totalArticles, before.totalArticles);
    assert.deepEqual(unchanged.sync.runs, before.sync.runs);
    const valid = await upload('批量测试第0篇,99');
    assert.equal(valid.status, 201);
    const saved = await valid.json();
    assert.equal(saved.runIds.length, 1);
    assert.equal(saved.insertedCount, 500);
    assert.equal(saved.skippedCount, 1);
    const after = await overview();
    assert.equal(after.snapshots, before.snapshots + 500);
    assert.equal(after.metrics.reads.value, before.metrics.reads.value + 499 * 500 / 2 + 99);
  });
});

test('HTTP MCP endpoint lists and calls tools', async () => {
  await withServer(async base => {
    const init = await (await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
    })).json();
    assert.equal(init.result.serverInfo.name, 'wechat-data');
    assert.ok(init.result.instructions);

    const call = await (await fetch(`${base}/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wechat_list_articles', arguments: { sort: 'reads', limit: 1 } } }),
    })).json();
    assert.equal(call.result.isError, false);
    const data = JSON.parse(call.result.content[0].text);
    assert.equal(data.total, 2);
    assert.equal(data.items[0].reads, 1100);
  });
});

test('列表按首采时间托底，重采旧文不置顶，未确定时间的文章不进入近期口径', () => {
  const now = Date.now();
  const ago = n => new Date(now-n*60000).toISOString();
  const old = Array.from({length:95},(_,i)=>({id:String(i),title:'旧文章'+i,pageType:'published',publishedAt:ago(200+i),lastSeenAt:ago(0),firstSeenAt:ago(100+i)}));
  const undated = [{id:'PHP',firstSeenAt:ago(50)},{id:'Meta',firstSeenAt:ago(5)}].map(item=>({...item,title:item.id,pageType:'published',lastSeenAt:ago(0),metrics:[]}));
  const store={wechatContentRecords:()=>old.concat(undated)};
  const list=listWechatArticles(store,{pageType:'published',sort:'published'});
  assert.equal(list.total,97);
  assert.deepEqual(list.items.slice(0,2).map(c=>c.id),['Meta','PHP']);
  assert.equal(list.items[0].publishedAt,null);
  assert.equal(list.summary.undated,2);
  assert.equal(listWechatArticles(store,{days:7}).total,95);
  assert.equal(listWechatArticles(store,{offset:80}).items.length,17);
});
