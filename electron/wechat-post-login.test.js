import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import { inferWechatPageType } from './wechat-page.mjs';
import { createWechatLoginNavigator } from './wechat-login-navigation.mjs';
import { WECHAT_COLLECTION_PAGE_STATE_SCRIPT, wechatCollectionNavigationScript, wechatPublishedPageUrl } from './wechat-navigation.mjs';

const mainSource = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8');
const mainAst = parse(mainSource, { sourceType: 'module' });

function mainFunction(name, context) {
  const node = mainAst.program.body.find(item => item.type === 'FunctionDeclaration' && item.id?.name === name);
  assert.ok(node, `Expected to find ${name}`);
  return vm.runInNewContext(`(${mainSource.slice(node.start, node.end)})`, context);
}

function visibleElement(label, { href = '', click = () => {} } = {}) {
  return {
    innerText: label,
    disabled: false,
    getBoundingClientRect: () => ({ width: 140, height: 32 }),
    getAttribute: name => name === 'href' ? href : null,
    click,
  };
}

function fixture({ published = false, expanded = false, bothMenus = false, noMenus = false, previousThrottling = true, initialUrl = 'https://mp.weixin.qq.com/cgi-bin/home', statisticsColumns = false, directPageReady = true } = {}) {
  let clock = 0;
  let cancelled = false;
  let throttled = previousThrottling;
  let waitCalls = 0;
  let reads = 0;
  const clicks = [];
  const loadedUrls = [];
  const throttleChanges = [];
  const menu = visibleElement('内容管理', { click: () => { clicks.push('内容管理'); expanded = true; } });
  const records = visibleElement('发表记录', { href: '/cgi-bin/appmsg?action=list', click: () => { clicks.push('发表记录'); published = true; } });
  const legacy = visibleElement('已发表', { href: '/cgi-bin/appmsg?action=list', click: () => { clicks.push('已发表'); published = true; } });
  const document = {
    get title() { return published ? '发表记录' : '公众号'; },
    querySelectorAll(selector) {
      if (selector.startsWith('h1,h2')) return [visibleElement(published ? '发表记录' : '首页')];
      if (selector.startsWith('thead th')) return statisticsColumns ? [visibleElement('文章标题'), visibleElement('阅读人数')] : [];
      if (noMenus) return [];
      return expanded ? [menu, ...(bothMenus ? [legacy] : []), records] : [menu];
    },
  };
  const contents = {
    isDestroyed: () => false,
    getURL: () => published ? 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=list' : initialUrl,
    getBackgroundThrottling: () => throttled,
    setBackgroundThrottling(value) { throttled = value; throttleChanges.push(value); },
    async executeJavaScript(script) {
      reads += 1;
      return vm.runInNewContext(script, {
        URL,
        document,
        location: { href: contents.getURL() },
        getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
      });
    },
  };
  const context = {
    Date: { now: () => clock },
    setTimeout(callback, milliseconds) { clock += milliseconds; queueMicrotask(callback); return 1; },
    wechatView: { webContents: contents },
    waitForWechatPageLoad: async (contents, options = {}) => {
      waitCalls += 1;
      if (options.navigationUrl) {
        loadedUrls.push(options.navigationUrl);
        published = directPageReady;
      }
    },
    readWechatStatus: async () => ({ status: 'page_loaded', loggedIn: true }),
    WECHAT_COLLECTION_PAGE_STATE_SCRIPT,
    wechatCollectionNavigationScript,
    wechatPublishedPageUrl,
    inferWechatPageType,
  };
  const navigate = mainFunction('navigateWechatToPublished', context);
  return {
    context, navigate, contents, clicks, throttleChanges, loadedUrls,
    cancel: () => { cancelled = true; },
    isCancelled: () => cancelled,
    get published() { return published; },
    get waitCalls() { return waitCalls; },
    get reads() { return reads; },
    get clock() { return clock; },
  };
}

test('signed-in desktop state automatically opens publication records through the page menu without starting collection', async () => {
  const page = fixture();
  const navigator = createWechatLoginNavigator({ navigate: page.navigate });
  const readDesktopState = mainFunction('readWechatDesktopState', {
    readWechatStatus: async () => ({ status: 'page_loaded', loggedIn: true }),
    wechatLoginNavigator: navigator,
    wechatCollectionActive: false,
  });
  const initial = await readDesktopState();
  assert.equal(initial.loggedIn, true);
  assert.equal(initial.navigationStatus, 'navigating');
  await navigator.inFlight;
  assert.equal(page.published, true);
  assert.deepEqual(page.clicks, ['内容管理', '发表记录']);
  assert.deepEqual(page.throttleChanges, [false, true]);
  assert.equal((await readDesktopState()).navigationStatus, 'ready');
});

test('signed-in session opens the publication URL even when the collapsed menu is unrecognizable', async () => {
  const page = fixture({ noMenus: true, initialUrl: 'https://mp.weixin.qq.com/cgi-bin/home?token=123456789' });
  await page.navigate(page.isCancelled);
  assert.equal(page.published, true);
  assert.equal(page.loadedUrls.length, 1);
  const target = new URL(page.loadedUrls[0]);
  assert.equal(target.pathname, '/cgi-bin/appmsgpublish');
  assert.equal(target.searchParams.get('token'), '123456789');
  assert.deepEqual(page.clicks, []);
});

test('a resolved direct URL load without publication content does not report success or loop navigation', async () => {
  const page = fixture({ noMenus: true, directPageReady: false, initialUrl: 'https://mp.weixin.qq.com/cgi-bin/home?token=123456789' });
  await assert.rejects(page.navigate(page.isCancelled), /未能自动打开发表记录/);
  assert.equal(page.loadedUrls.length, 1);
});

test('login expiry after direct navigation is reported without retaining a ready state', async () => {
  const page = fixture({ noMenus: true, directPageReady: false, initialUrl: 'https://mp.weixin.qq.com/cgi-bin/home?token=123456789' });
  page.context.readWechatStatus = async () => page.loadedUrls.length
    ? { status: 'login_required', loggedIn: false }
    : { status: 'page_loaded', loggedIn: true };
  await assert.rejects(page.navigate(page.isCancelled), /登录已失效/);
  assert.equal(page.loadedUrls.length, 1);
});

test('post-login navigation prefers 发表记录 when 已发表 is also visible', async () => {
  const page = fixture({ expanded: true, bothMenus: true });
  await page.navigate(page.isCancelled);
  assert.deepEqual(page.clicks, ['发表记录']);
  assert.equal(page.published, true);
});

test('a published page is recognized without clicking any navigation controls', async () => {
  const page = fixture({ published: true, expanded: true });
  await page.navigate(page.isCancelled);
  assert.deepEqual(page.clicks, []);
  assert.equal(page.reads, 1);
  assert.deepEqual(page.throttleChanges, [false, true]);
});

test('a generic appmsg URL does not count as reaching publication records', async () => {
  const page = fixture({ expanded: true, initialUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit' });
  await page.navigate(page.isCancelled);
  assert.deepEqual(page.clicks, ['发表记录']);
  assert.equal(page.published, true);
});

test('publication records with reading statistics stay recognized as the publication list', async () => {
  const page = fixture({ published: true, statisticsColumns: true });
  await page.navigate(page.isCancelled);
  assert.deepEqual(page.clicks, []);
  assert.equal(page.reads, 1);
});

test('cancelling during page preparation prevents clicks and restores the original throttling setting', async () => {
  for (const previousThrottling of [true, false]) {
    const page = fixture({ previousThrottling });
    page.context.waitForWechatPageLoad = async () => { page.cancel(); };
    await page.navigate(page.isCancelled);
    assert.deepEqual(page.clicks, []);
    assert.equal(page.reads, 0);
    assert.equal(page.contents.getBackgroundThrottling(), previousThrottling);
    assert.deepEqual(page.throttleChanges, [false, previousThrottling]);
  }
});

test('cancellation after opening a parent menu does not click the article submenu', async () => {
  const page = fixture();
  const originalExecute = page.contents.executeJavaScript;
  page.contents.executeJavaScript = async script => {
    const result = await originalExecute(script);
    if (page.clicks.length) page.cancel();
    return result;
  };
  await page.navigate(page.isCancelled);
  assert.deepEqual(page.clicks, ['内容管理']);
  assert.equal(page.contents.getBackgroundThrottling(), true);
});

test('missing publication menus time out with a safe user message and restore throttling', async () => {
  const page = fixture({ noMenus: true });
  await assert.rejects(page.navigate(page.isCancelled), error => {
    assert.match(error.message, /未能自动打开发表记录/);
    assert.doesNotMatch(error.message, /https:|token|cookie|sessionid/i);
    return true;
  });
  assert.equal(page.clock, 20_000);
  assert.deepEqual(page.clicks, []);
  assert.deepEqual(page.throttleChanges, [false, true]);
});

test('expired authentication stops automatic navigation and restores throttling', async () => {
  const page = fixture();
  page.context.readWechatStatus = async () => ({ status: 'login_required', loggedIn: false });
  await assert.rejects(page.navigate(page.isCancelled), /登录已失效/);
  assert.deepEqual(page.clicks, []);
  assert.deepEqual(page.throttleChanges, [false, true]);
});
