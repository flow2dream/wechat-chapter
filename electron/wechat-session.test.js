import { isWechatArticleTitle } from '../server/wechat-content-filter.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import { filterWechatItemsByDays, normalizeCollectionDays, uniqueWechatMetrics, wechatMetricPeriod } from './wechat-collection.mjs';
import {
  extractWechatArticleTitle, extractWechatDateLabel, inferWechatMetricName,
  inferWechatPageType, isWechatAuthenticatedEvidence, parseWechatArticleDate,
  resolveWechatPageStatus,
} from './wechat-page.mjs';
import { wechatCollectionNavigationScript, wechatPublishedPageUrl } from './wechat-navigation.mjs';
import { safeWechatArticleUrl } from './wechat-link.mjs';

const mainSource = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8');
const rendererSource = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');

function findFunction(source, name, plugins = []) {
  const ast = parse(source, { sourceType: 'module', plugins });
  let found;
  const visit = node => {
    if (!node || typeof node !== 'object' || found) return;
    if (node.type === 'FunctionDeclaration' && node.id?.name === name) found = node;
    if (node.type === 'VariableDeclarator' && node.id?.name === name
      && ['ArrowFunctionExpression', 'FunctionExpression'].includes(node.init?.type)) found = node.init;
    if (found) return;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(ast.program);
  assert.ok(found, `Expected to find ${name}`);
  return source.slice(found.start, found.end);
}

function mainFunction(name, dependencies) {
  return vm.runInNewContext(`(${findFunction(mainSource, name)})`, {
    URL, setTimeout, clearTimeout, ...dependencies,
  }, { filename: `electron/main.mjs:${name}` });
}

function mainConstant(name) {
  const ast = parse(mainSource, { sourceType: 'module' });
  const declaration = ast.program.body.flatMap(node => node.type === 'VariableDeclaration' ? node.declarations : [])
    .find(node => node.id?.name === name);
  assert.ok(declaration?.init, `Expected to find ${name}`);
  return vm.runInNewContext(mainSource.slice(declaration.init.start, declaration.init.end));
}

function loadableContents({ loading = true, loadURL = async () => {} } = {}) {
  const contents = new EventEmitter();
  contents.loading = loading;
  contents.isLoading = () => contents.loading;
  contents.loadURL = loadURL;
  return contents;
}

test('initial WeChat home load rejects on timeout even if loadURL never settles', async () => {
  const contents = loadableContents({ loadURL: () => new Promise(() => {}) });
  const waitForLoad = mainFunction('waitForWechatPageLoad', { WECHAT_HOME: 'https://mp.weixin.qq.com/' });
  await assert.rejects(waitForLoad(contents, { loadHome: true, timeoutMs: 10 }), /加载超时/);
  assert.equal(contents.listenerCount('did-stop-loading'), 0);
  assert.equal(contents.listenerCount('destroyed'), 0);
});

test('initial WeChat home load resolves and removes loading listeners', async () => {
  const loadedUrls = [];
  const contents = loadableContents({ loadURL: async url => { loadedUrls.push(url); } });
  const waitForLoad = mainFunction('waitForWechatPageLoad', { WECHAT_HOME: 'https://mp.weixin.qq.com/' });
  await waitForLoad(contents, { loadHome: true, timeoutMs: 100 });
  assert.deepEqual(loadedUrls, ['https://mp.weixin.qq.com/']);
  assert.equal(contents.listenerCount('did-stop-loading'), 0);
  assert.equal(contents.listenerCount('destroyed'), 0);
});

test('direct page loading uses the existing contents and sanitizes load failures', async () => {
  const target = 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?token=123456789';
  const loaded = [];
  const contents = loadableContents({ loading: false, loadURL: async url => { loaded.push(url); throw new Error(url); } });
  const waitForLoad = mainFunction('waitForWechatPageLoad', {});
  await assert.rejects(waitForLoad(contents, { navigationUrl: target }), error => {
    assert.match(error.message, /加载失败/);
    assert.doesNotMatch(error.message, /token|123456789/);
    return true;
  });
  assert.deepEqual(loaded, [target]);
  assert.equal(contents.listenerCount('did-stop-loading'), 0);
});

test('an active WeChat load resolves on stop and removes both lifecycle listeners', async () => {
  const contents = loadableContents();
  const waitForLoad = mainFunction('waitForWechatPageLoad', { WECHAT_HOME: 'https://mp.weixin.qq.com/' });
  const waiting = waitForLoad(contents, { timeoutMs: 100 });
  assert.equal(contents.listenerCount('did-stop-loading'), 1);
  contents.loading = false;
  contents.emit('did-stop-loading');
  await waiting;
  assert.equal(contents.listenerCount('did-stop-loading'), 0);
  assert.equal(contents.listenerCount('destroyed'), 0);
});

test('destroying a loading WeChat view rejects and removes loading listeners', async () => {
  const contents = loadableContents();
  const waitForLoad = mainFunction('waitForWechatPageLoad', { WECHAT_HOME: 'https://mp.weixin.qq.com/' });
  const waiting = waitForLoad(contents, { timeoutMs: 100 });
  contents.emit('destroyed');
  await assert.rejects(waiting, /会话已关闭/);
  assert.equal(contents.listenerCount('did-stop-loading'), 0);
  assert.equal(contents.listenerCount('destroyed'), 0);
});

function hiddenView({ authenticated = true, executeJavaScript } = {}) {
  const calls = [];
  return {
    calls,
    webContents: {
      getURL: () => 'https://mp.weixin.qq.com/cgi-bin/appmsg',
      getTitle: () => '已发表文章',
      isDestroyed: () => false,
      isLoading: () => false,
      executeJavaScript: executeJavaScript ?? (async () => {
        calls.push('read-login-evidence');
        return authenticated
          ? { logoutVisible: true, accountMarker: true }
          : { loginFormVisible: true, loginTextVisible: true, tokenPresent: false };
      }),
    },
  };
}

test('hidden logged-in WeChat view reads authentication evidence without opening the admin page', async () => {
  const view = hiddenView();
  const readStatus = mainFunction('readWechatStatus', {
    wechatView: view,
    wechatVisible: false,
    wechatLoadError: '',
    isAllowedWechatUrl: () => true,
    redactWechatUrl: value => value,
    isWechatAuthenticatedEvidence,
    resolveWechatPageStatus,
  });
  const status = await readStatus();
  assert.deepEqual(view.calls, ['read-login-evidence']);
  assert.equal(status.loggedIn, true);
  assert.equal(status.visible, false);
  assert.equal(status.status, 'page_loaded');
  assert.equal(status.title, '已发表文章');
});

test('hidden expired WeChat view reports a required login after reading the page', async () => {
  const view = hiddenView({ authenticated: false });
  const readStatus = mainFunction('readWechatStatus', {
    wechatView: view,
    wechatVisible: false,
    wechatLoadError: '',
    isAllowedWechatUrl: () => true,
    redactWechatUrl: value => value,
    isWechatAuthenticatedEvidence,
    resolveWechatPageStatus,
  });
  const status = await readStatus();
  assert.deepEqual(view.calls, ['read-login-evidence']);
  assert.equal(status.loggedIn, false);
  assert.equal(status.status, 'login_required');
});

test('hidden WeChat view retains a usable layout size and is hidden through visibility', () => {
  for (const initialBounds of [{ x: 0, y: 0, width: 0, height: 0 }, { x: 60, y: 100, width: 1000, height: 650 }]) {
    const calls = [];
    let bounds = { ...initialBounds };
    const view = {
      getBounds: () => bounds,
      setVisible: value => calls.push(['visible', value]),
      setBounds: value => { bounds = { ...value }; calls.push(['bounds', bounds]); },
    };
    const applyBounds = mainFunction('applyWechatBounds', {
      mainWindow: { isDestroyed: () => false },
      wechatView: view,
      wechatVisible: false,
      requestedBounds: null,
    });
    applyBounds();
    assert.ok(calls.some(([name, value]) => name === 'visible' && value === false));
    assert.ok(bounds.width > 0 && bounds.height > 0, 'the DOM must retain a nonzero viewport for extraction');
    assert.ok(calls.every(([name, value]) => name !== 'bounds' || value.width > 0 && value.height > 0));
    if (initialBounds.width) assert.deepEqual(bounds, initialBounds);
  }
});

test('collection reaches DOM extraction and emits progress while the signed-in view is hidden', async () => {
  const sentinel = new Error('stop after reaching the collection DOM reader');
  const progress = [];
  let reads = 0;
  const view = hiddenView({ executeJavaScript: async () => { reads += 1; throw sentinel; } });
  const collect = mainFunction('syncWechatCurrentPage', {
    normalizeCollectionDays,
    wechatView: view,
    wechatVisible: false,
    wechatLoadError: '',
    WECHAT_HOME: 'https://mp.weixin.qq.com/',
    createWechatView: () => { assert.fail('an existing persistent session should be reused'); },
    waitForWechatPageLoad: async contents => { assert.equal(contents, view.webContents); },
    readWechatStatus: async () => ({ loggedIn: true, visible: false, status: 'page_loaded' }),
    isAllowedWechatUrl: () => true,
  });
  await assert.rejects(collect({ pageType: 'published', days: 30, onProgress: value => progress.push(value) }), error => error === sentinel);
  assert.ok(reads > 0, 'collection must reach the DOM reader even when the admin view is hidden');
  assert.ok(progress.some(value => value.phase === 'connecting' && value.days === 30));
});

function rendererCollector(syncCurrentPage) {
  const calls = { busy: [], progress: [], errors: [], navigation: [], toasts: [], refreshed: [] };
  const collect = vm.runInNewContext(`(${findFunction(rendererSource, 'syncWechatPage', ['jsx'])})`, {
    window: { wechatDesktop: {
      getStatus: async () => ({ open: false, visible: false, loggedIn: true }),
      syncCurrentPage,
    } },
    setWechatBusy: value => calls.busy.push(value),
    setWechatProgress: value => calls.progress.push(value),
    setWechatError: value => calls.errors.push(value),
    setWechatStatus: () => {},
    setToast: value => calls.toasts.push(value),
    choosePage: value => calls.navigation.push(value),
    refreshWechatData: async () => { calls.refreshed.push('data'); },
    refreshWechatStatus: async () => { calls.refreshed.push('status'); },
    userFacingDesktopError: error => error.message,
  }, { filename: 'src/main.jsx:syncWechatPage' });
  return { collect, calls };
}

test('start collection invokes the desktop collector directly without changing renderer pages', async () => {
  const requests = [];
  const { collect, calls } = rendererCollector(async options => {
    requests.push({ ...options });
    return { itemCount: 8, insertedCount: 5, updatedCount: 3, pageCount: 2 };
  });
  await collect('published', 90);
  assert.deepEqual(requests, [{ pageType: 'published', days: 90 }]);
  assert.deepEqual(calls.navigation, []);
  assert.deepEqual(calls.busy, [true, false]);
  assert.equal(calls.progress[0].phase, 'starting');
  assert.equal(calls.progress.at(-1), null);
  assert.deepEqual(calls.refreshed.sort(), ['data', 'status']);
  assert.match(calls.toasts.at(-1), /8 篇/);
});

test('collection errors remain on the content page and clear the busy state', async () => {
  const { collect, calls } = rendererCollector(async () => { throw new Error('请重新登录公众号'); });
  await collect('', null);
  assert.deepEqual(calls.navigation, []);
  assert.deepEqual(calls.errors, ['', '请重新登录公众号']);
  assert.deepEqual(calls.busy, [true, false]);
  assert.equal(calls.progress.at(-1), null);
});

for (const direct of [false, true]) test(`hidden collection reaches and saves articles via ${direct ? 'direct page navigation' : 'menus'} without renderer navigation`, async () => {
  let stage = 'home';
  let fakeNow = Date.parse('2026-11-02T04:00:00Z');
  let navigationClicks = 0;
  let articleSnapshots = 0;
  const location = { href: `https://mp.weixin.qq.com/cgi-bin/home${direct ? '?token=123456789' : ''}` };
  let directLoads = 0;
  const progress = [];
  const requests = [];
  const element = (innerText, attributes = {}, children = {}) => ({
    innerText,
    id: '',
    getBoundingClientRect: () => ({ width: 500, height: 32 }),
    getAttribute: name => attributes[name] ?? null,
    querySelectorAll: selector => children[selector] ?? [],
  });
  const link = element('采集流程回归验证');
  link.href = 'https://mp.weixin.qq.com/s/regression-article';
  const row = element('采集流程回归验证\n2026年11月01日', { 'data-id': 'article-1' }, {
    'th,td': [element('采集流程回归验证'), element('2026年11月01日')],
    'a[href]': [link],
  });
  const table = element('', {}, {
    'thead th': [element('文章标题'), element('发布时间')],
    'tbody tr': [row],
  });
  const menu = element('已发表');
  menu.click = () => {
    navigationClicks += 1;
    stage = 'loading-list';
    location.href = 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=list';
  };
  const body = { get innerText() { return stage === 'home' ? '公众号' : stage === 'loading-list' ? '正在加载' : row.innerText; } };
  const document = {
    body,
    scrollingElement: null,
    documentElement: { scrollHeight: 800 },
    get title() { return stage === 'home' ? '公众号' : '已发表文章'; },
    querySelectorAll(selector) {
      if (selector === 'table') return stage === 'articles' ? [table] : [];
      if (selector === 'h1,h2,[role="heading"]') return stage === 'home' ? [] : [element('已发表')];
      if (selector === 'a,button,[role="button"],[role="tab"],[role="menuitem"],[class*="menu"]'
        || selector === 'button,a,[role="button"]') return direct ? [] : [menu];
      return [];
    },
  };
  class TestDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fakeNow])); }
    static now() { return fakeNow; }
  }
  const view = {
    webContents: {
      getURL: () => location.href,
      isDestroyed: () => false,
      isLoading: () => false,
      async executeJavaScript(script) {
        const result = vm.runInNewContext(script, {
          URL, Date: TestDate, document, location,
          getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
        });
        if (result?.tables) {
          articleSnapshots += 1;
          if (stage === 'loading-list') stage = 'articles';
        }
        return result;
      },
    },
  };
  const collect = mainFunction('syncWechatCurrentPage', {
    Date: TestDate,
    setTimeout: (callback, milliseconds) => { fakeNow += milliseconds; queueMicrotask(callback); return 1; },
    clearTimeout: () => {},
    AbortSignal: { timeout: () => ({}) },
    wechatView: view,
    wechatVisible: false,
    wechatLoadError: '',
    waitForWechatPageLoad: async (contents, options = {}) => {
      if (options.navigationUrl) {
        directLoads += 1;
        location.href = options.navigationUrl;
        stage = 'loading-list';
      }
    },
    readWechatStatus: async () => ({ loggedIn: true, visible: false, status: 'page_loaded' }),
    isAllowedWechatUrl: () => true,
    normalizeCollectionDays, filterWechatItemsByDays, uniqueWechatMetrics, wechatMetricPeriod, isWechatArticleTitle,
    inferWechatPageType, extractWechatArticleTitle, extractWechatDateLabel,
    parseWechatArticleDate, inferWechatMetricName,
    syncPageIdentity: mainFunction('syncPageIdentity', {}),
    redactWechatUrl: mainFunction('redactWechatUrl', {}),
    wechatCollectionNavigationScript,
    wechatPublishedPageUrl,
    safeWechatArticleUrl,
    WECHAT_LIST_ADVANCE_SCRIPT: mainConstant('WECHAT_LIST_ADVANCE_SCRIPT'),
    apiPort: 43210,
    bridgeToken: 'test-bridge-token',
    fetch: async (url, options) => {
      requests.push({ url, options, payload: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ id: 'test-sync-run', itemCount: 1, insertedCount: 1, updatedCount: 0, skippedCount: 0 }) };
    },
  });
  let result;
  const renderer = rendererCollector(async options => {
    result = await collect({ ...options, onProgress: value => progress.push(value) });
    return result;
  });
  await renderer.collect('published', 30);
  assert.deepEqual(renderer.calls.errors, ['']);
  assert.deepEqual(renderer.calls.navigation, []);
  assert.equal(navigationClicks, direct ? 0 : 1);
  assert.equal(directLoads, direct ? 1 : 0);
  assert.equal(articleSnapshots, 3, 'home, loading list and populated list are read in order');
  assert.deepEqual(progress.map(value => value.phase), ['connecting', 'navigating', 'loading_list', 'reading', 'saving', 'complete']);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'http://127.0.0.1:43210/api/wechat/sync');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers['X-Desktop-Bridge-Token'], 'test-bridge-token');
  assert.equal(requests[0].payload.pageType, 'published');
  assert.equal(requests[0].payload.sourceUrl, mainFunction('redactWechatUrl', {})(location.href));
  assert.doesNotMatch(JSON.stringify(requests[0].payload), /123456789/);
  assert.equal(requests[0].payload.items.length, 1);
  assert.equal(requests[0].payload.items[0].title, '采集流程回归验证');
  assert.equal(requests[0].payload.items[0].url, link.href);
  assert.equal(requests[0].payload.items[0].externalId, link.href);
  assert.equal(requests[0].payload.items[0].publishedAt, parseWechatArticleDate('2026年11月01日'));
  assert.equal(result.itemCount, 1);
  assert.equal(result.insertedCount, 1);
  assert.equal(progress.at(-1).saved, 1);
});
