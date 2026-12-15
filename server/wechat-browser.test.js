import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WechatBrowserCollector } from './wechat-browser.js';

function fakePage() {
  const page = {
    closed: false,
    isClosed() { return page.closed; },
    url() { return 'https://mp.weixin.qq.com/'; },
    async goto() {},
    async waitForTimeout() {},
    on() {},
    frames() { return []; },
    async evaluate(script) {
      const source = String(script);
      if (source.includes('capturedAt') && source.includes('tables')) {
        const today = new Date().toISOString().slice(0, 10);
        return {
          title: '发表记录',
          headings: ['发表记录'],
          bodyText: '',
          capturedAt: new Date().toISOString(),
          tables: [{
            headers: ['标题', '发布时间', '阅读次数'],
            rows: [{
              cells: ['测试文章', today, '1234'],
              links: [{ href: 'https://mp.weixin.qq.com/s/abc?chksm=secret', text: '测试文章' }],
              title: '', dateLabel: '', metricHints: [], rowId: '',
            }],
          }],
        };
      }
      if (source.includes('tableHeaders')) return { title: '发表记录', headings: ['发表记录'], tableHeaders: ['标题', '阅读次数'] };
      if (source.includes('moved')) return { moved: false, kind: 'end' };
      return {
        url: 'https://mp.weixin.qq.com/',
        title: '微信公众平台',
        loginTextVisible: true,
        loginFormVisible: true,
        tokenPresent: false,
        logoutVisible: false,
        accountMarker: false,
        dashboardMarker: false,
      };
    },
    async screenshot() { return Buffer.from('png'); },
  };
  return page;
}

function fakeLauncher(page) {
  const context = {
    pages: () => [page],
    newPage: async () => page,
    setDefaultTimeout() {},
    on() {},
    async close() {},
  };
  return async () => context;
}

test('server collector opens a browser, reports login_required and exposes no token', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wechat-browser-'));
  try {
    const page = fakePage();
    const collector = new WechatBrowserCollector({ dataDir, launch: fakeLauncher(page) });
    const state = await collector.openPage();
    assert.equal(state.open, true);
    assert.equal(state.loggedIn, false);
    assert.equal(state.status, 'login_required');
    assert.equal(state.qrAvailable, true);
    assert.equal(state.url, 'https://mp.weixin.qq.com/');
    assert.equal('token' in state, false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('extractArticles parses one list screen and strips token from the source URL', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wechat-browser-'));
  try {
    const page = fakePage();
    page.url = () => 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list&begin=0&count=10&token=123456&lang=zh_CN';
    const collector = new WechatBrowserCollector({ dataDir, launch: fakeLauncher(page) });
    collector.page = page;
    const payload = await collector.extractArticles('published', 30);
    assert.equal(payload.pageType, 'published');
    assert.equal(payload.items.length, 1);
    assert.equal(payload.items[0].title, '测试文章');
    assert.equal(payload.items[0].metrics[0].value, 1234);
    assert.equal(payload.items[0].url.includes('chksm'), false);
    assert.equal(payload.sourceUrl.includes('token'), false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('同一篇文章重复出现在卡片和表格时保留互补指标并区分人数和次数', async () => {
  const page = fakePage();
  page.url = () => 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list';
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async script => {
    const result = await evaluate(script);
    if (!result.tables) return result;
    const row = result.tables[0].rows[0];
    result.tables.push({ headers: [], rows: [{ ...row, title: '测试文章', metricHints: [{ name: '阅读人数', value: 900 }] }] });
    return result;
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'wechat-merge-'));
  try {
    const collector = new WechatBrowserCollector({ dataDir, launch: fakeLauncher(page) });
    collector.page = page;
    const payload = await collector.extractArticles('published', 30);
    assert.equal(payload.items.length, 1);
    assert.deepEqual(payload.items[0].metrics.map(({ name, value }) => [name, value]), [['阅读次数', 1234], ['阅读人数', 900]]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('限采两篇时，首篇的临时卡片不占第二篇的额度，采集结果按实际入库篇数显示', async () => {
  const page = fakePage();
  page.url = () => 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list';
  const evaluate = page.evaluate.bind(page);
  let advanced = false;
  page.evaluate = async script => {
    const result = await evaluate(script);
    if (!result.tables) {
      if ('moved' in result && !advanced) { advanced = true; return { moved: true, kind: 'scroll' }; }
      return result;
    }
    result.capturedAt = '2026-12-15T06:08:03Z';
    const table = result.tables[0];
    const row = table.rows[0];
    row.cells[1] = '今天 13:47';
    if (advanced) {
      table.rows = [{...row, cells:['第二篇文章','今天 11:38','7'], links:[]}];
    } else {
      table.rows.unshift({...row, links:[], cells:['测试文章','今天 13:47',''], metricHints:[{name:'点赞人数',value:3}]});
    }
    return result;
  };
  const dataDir = mkdtempSync(join(tmpdir(), 'wechat-limit-'));
  try {
    const collector = new WechatBrowserCollector({ dataDir, launch: fakeLauncher(page) });
    collector.page = page;
    const payload = await collector.extractArticles('published', 7, 2);
    assert.equal(advanced, true);
    assert.deepEqual(payload.items.map(row=>row.title), ['测试文章','测试文章','第二篇文章']);
    assert.equal(payload.items[0].publishedAt, '2026-12-15T05:47:00.000Z');
    assert.equal(payload.filteredOutCount, 0);
    collector.collectData = async () => payload;
    await collector.startCollection({ pageType:'published', limit:2, save:async () => ({itemCount:2}) });
    assert.equal((await collector.waitForCollection()).saved, 2);
  } finally {
    rmSync(dataDir, { recursive:true, force:true });
  }
});

test('extractArticles retries when a page navigation destroys the execution context', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wechat-browser-'));
  try {
    const page = fakePage();
    page.url = () => 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list&begin=0&count=10&token=123456&lang=zh_CN';
    const original = page.evaluate.bind(page);
    let destroyed = false;
    page.evaluate = async script => {
      if (!destroyed && String(script).includes('capturedAt')) {
        destroyed = true;
        throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation');
      }
      return original(script);
    };
    const collector = new WechatBrowserCollector({ dataDir, launch: fakeLauncher(page) });
    collector.page = page;
    const payload = await collector.extractArticles('published', 30);
    assert.equal(destroyed, true);
    assert.equal(payload.items.length, 1);
    assert.equal(payload.items[0].title, '测试文章');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('collection without a valid login fails in the job state instead of throwing at the route', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wechat-browser-'));
  try {
    const collector = new WechatBrowserCollector({ dataDir, launch: fakeLauncher(fakePage()) });
    const started = await collector.startCollection({ pageType: 'published', days: 30, save: async () => ({ itemCount: 0 }) });
    assert.equal(started.collection.status, 'running');
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (collector.collection.status !== 'running') break;
      await new Promise(done => setTimeout(done, 10));
    }
    assert.equal(collector.collection.status, 'failed');
    assert.match(collector.collection.error, /登录/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
