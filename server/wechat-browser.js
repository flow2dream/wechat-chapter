// 服务端公众号采集器：用 Playwright 持久化 Chromium 会话，扫码登录后读取后台列表。
// 不发布、不群发；页面脚本只读可见 DOM，登录态只保存在本机 DATA_DIR。
import { createHash } from 'node:crypto';
import { readContentAnalysis } from './wechat/content-analysis.mjs';
import { publicationCutoff } from '../src/wechat-range.js';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { filterWechatItemsByDays, normalizeCollectionDays, normalizeCollectionLimit, takeLatestWechatItems, uniqueWechatMetrics, wechatMetricPeriod } from './wechat/collection.mjs';
import { inferWechatPageType, isWechatAuthenticatedEvidence, parseWechatArticleDate, extractWechatArticleTitle, extractWechatDateLabel } from './wechat/page.mjs';
import { parseWechatMetric } from '../src/wechat-metric-names.js';
import { safeWechatArticleUrl } from './wechat/link.mjs';
import { publishedLinkMatches, wechatArticleIdentity } from './wechat-sync.js';
import { WECHAT_COLLECTION_PAGE_STATE_SCRIPT, wechatCollectionNavigationScript, wechatPublishedPageUrl } from './wechat/navigation.mjs';
import { WECHAT_EXTRACTOR_SCRIPT, WECHAT_LIST_ADVANCE_SCRIPT } from './wechat/scripts.mjs';

const WECHAT_HOME = 'https://mp.weixin.qq.com/';
const WECHAT_HOSTS = new Set(['mp.weixin.qq.com', 'login.weixin.qq.com', 'open.weixin.qq.com', 'weixin.qq.com']);
const SENSITIVE_QUERY_KEYS = ['token', 'access_token', 'pass_ticket', 'ticket', 'wxtoken', 'session', 'sessionid', 'key', 'exportkey'];
const PAGE_TYPES = new Set(['published', 'drafts', 'analytics']);
const PAGE_LABELS = { published: '已发表文章', drafts: '草稿箱', analytics: '数据分析' };

function rowDates(headers, row, pageType, reference) {
  const labels = headers.map(header => header.replace(/\s+/g, ''));
  const publicationIndex = labels.findIndex(label => /^(发布|发表|群发|发送)(时间|日期)$/.test(label)
    || (pageType === 'drafts' && /^创建(时间|日期)$/.test(label)));
  const statisticIndex = labels.findIndex(label => /^(统计日期|统计时间|数据日期)$/.test(label)
    || (label === '日期' && (pageType !== 'published' || publicationIndex >= 0)));
  const genericDate = pageType === 'published' && statisticIndex < 0 ? labels.findIndex(label => /^(日期|时间)$/.test(label)) : -1;
  const explicit = row.cells[publicationIndex] || row.cells[genericDate];
  const batchTime = pageType === 'published' && row.links?.find(link => link.publicationTime)?.publicationTime;
  const dateLabel = explicit || batchTime || (statisticIndex < 0 && pageType !== 'analytics'
    ? row.dateLabel || extractWechatDateLabel(row.cells) : '');
  const publishedAt = parseWechatArticleDate(dateLabel, reference);
  const statisticAt = parseWechatArticleDate(row.cells[statisticIndex], reference);
  const period = wechatMetricPeriod(statisticIndex >= 0 ? 'analytics' : pageType, statisticAt);
  return { dateLabel, publishedAt, period };
}

function rowMetrics(headers, row, period, measuredAt) {
  const metrics = [];
  const collect = (label, input, preserveName, defaultPeriod = period) => {
    const metric = parseWechatMetric(label, input, preserveName);
    if (!metric) return;
    metrics.push({ period: defaultPeriod, ...metric, measuredAt });
  };
  for (const hint of row.metricHints ?? []) collect(hint.name, hint.value, false, hint.period);
  if (headers.length === row.cells.length) headers.forEach((header, index) => collect(header, row.cells[index], true));
  return uniqueWechatMetrics(metrics);
}

// “最近 N 篇”按篇限额。把同篇的候选行一起交给存储层，让它结合旧记录
// 判断链接是否唯一，不能在这里提前丢掉无链接行的指标。
function takeLatestCandidates(items, pageType, limit) {
  if (pageType !== 'published' || limit == null) return takeLatestWechatItems(items, limit);
  const matches = publishedLinkMatches(items);
  // 发表记录按时间倒序。缺日期时保留后台顺序，避免首页新文被旧文挤出篇数上限。
  const take = rows => rows.some(row => !row.publishedAt)
    ? { items: rows.slice(0, limit), truncatedCount: Math.max(0, rows.length - limit) }
    : takeLatestWechatItems(rows, limit);
  if (!matches.size) return take(items);
  const groups = new Map();
  for (const item of items) {
    const article = matches.get(item) || item;
    if (!groups.has(article)) groups.set(article, []);
    groups.get(article).push(item);
  }
  const result = take([...groups.keys()]);
  return { ...result, items: result.items.flatMap(item => groups.get(item)) };
}

function redactWechatUrl(value) {
  try {
    const url = new URL(value);
    for (const key of SENSITIVE_QUERY_KEYS) url.searchParams.delete(key);
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function isAllowedWechatUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && WECHAT_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function safeError(error) {
  if (isTransientPageError(error)) return '公众号页面正在跳转，读取被中断；请稍后重试。';
  const message = String(error?.message || error || '公众号采集失败');
  return message.replace(/https:\/\/mp\.weixin\.qq\.com[^\s"']*/gi, url => redactWechatUrl(url)).slice(0, 500);
}

function createCollectorError(message, code, action = '') {
  return Object.assign(new Error(message), { code, action });
}

function isTransientPageError(error) {
  const message = String(error?.message || error || '');
  return /Execution context was destroyed|Execution context is not available|Cannot find context with specified id|Navigating frame was detached|Frame was detached|frame was detached/i.test(message);
}

function syncPageIdentity(extracted) {
  const identities = extracted.tables.flatMap(table => table.rows
    .map(row => row.rowId || row.links.find(link => link.href)?.href || row.title || row.cells?.slice(0, 4).join('|')))
    .filter(Boolean);
  return identities.join('\n') || extracted.title;
}

const LOGIN_STATE_SCRIPT = `(() => {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const text = (document.body?.innerText || '').slice(0, 6000);
  const controls = [...document.querySelectorAll('a,button,[role="button"]')].filter(visible);
  const logoutVisible = controls.some(element => /退出|切换账号|退出登录/.test((element.innerText || element.getAttribute('aria-label') || '').trim()));
  const loginTextVisible = /扫码登录|使用微信扫描二维码|登录微信公众平台|请使用微信扫描|请先登录/.test(text);
  const loginFormVisible = [...document.querySelectorAll('input[type="password"],[class*="qrcode" i],[class*="qr-code" i],[id*="qrcode" i]')].some(visible);
  const token = new URL(location.href).searchParams.get('token') || '';
  const tokenPresent = /^\\d{4,20}$/.test(token);
  const accountMarker = [...document.querySelectorAll('[class*="account" i],[class*="avatar" i],[class*="user-info" i]')].filter(visible).some(element => (element.innerText || '').trim().length > 0);
  const dashboardMarker = /总用户数|昨日阅读|昨日分享|新增关注|原创内容|公众号后台/.test(text);
  return {
    url: location.href,
    title: document.title,
    loginTextVisible,
    loginFormVisible,
    tokenPresent,
    logoutVisible,
    accountMarker,
    dashboardMarker,
  };
})()`;

export class WechatBrowserCollector {
  constructor({ dataDir, listPublications = () => [], headless = true, launch = null, logger = null } = {}) {
    if (!dataDir) throw new Error('WechatBrowserCollector 需要 dataDir');
    this.dataDir = dataDir;
    this.listPublications = listPublications;
    this.profileDir = join(dataDir, 'wechat-browser-profile');
    this.headless = headless;
    this.launch = launch;
    this.logger = logger;
    this.context = null;
    this.page = null;
    this.openTask = null;
    this.collectionTask = null;
    this.status = 'closed';
    this.loggedIn = false;
    this.url = '';
    this.title = '';
    this.error = '';
    this.qrVersion = 0;
    this.collection = { status: 'idle', phase: '', page: 0, items: 0, saved: 0, error: '', result: null };
  }

  get open() {
    return Boolean(this.context && this.page && !this.page.isClosed());
  }

  snapshot() {
    return {
      supported: true,
      open: this.open,
      loggedIn: this.loggedIn,
      status: this.status,
      url: this.url,
      title: this.title,
      error: this.error,
      qrAvailable: this.status === 'login_required' && !this.loggedIn,
      qrVersion: this.qrVersion,
      collection: { ...this.collection },
      profile: '本机浏览器配置目录',
    };
  }

  async launchBrowser() {
    await mkdir(this.profileDir, { recursive: true });
    let context;
    if (this.launch) {
      context = await this.launch(this.profileDir, { headless: this.headless });
    } else {
      const { chromium } = await import('playwright');
      context = await chromium.launchPersistentContext(this.profileDir, {
        headless: this.headless,
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        viewport: { width: 1440, height: 1000 },
        deviceScaleFactor: 2,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled', '--lang=zh-CN'],
      });
    }
    this.context = context;
    this.page = context.pages()[0] ?? await context.newPage();
    this.context.setDefaultTimeout?.(20_000);
    this.context.on?.('close', () => {
      this.context = null;
      this.page = null;
      this.loggedIn = false;
      this.status = 'closed';
    });
    this.page.on?.('close', () => {
      if (this.page?.isClosed?.()) {
        this.page = null;
        this.status = 'closed';
      }
    });
  }

  async openPage() {
    if (this.openTask) return this.openTask;
    this.openTask = this.#openPage().finally(() => { this.openTask = null; });
    return this.openTask;
  }

  async #openPage() {
    this.error = '';
    if (!this.open) {
      this.status = 'opening';
      await this.launchBrowser();
    }
    if (!this.page) throw createCollectorError('浏览器页面未创建', 'WECHAT_BROWSER_FAILED');
    const current = this.page.url();
    if (!current || current === 'about:blank' || !isAllowedWechatUrl(current)) {
      this.status = 'loading';
      await this.page.goto(WECHAT_HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await this.waitForPageSettled({ timeout: 10_000 });
    }
    await this.page.waitForTimeout(1200);
    this.qrVersion += 1;
    return this.refreshStatus();
  }

  // 公众号后台会在翻页、刷新和登录态检查时跳转页面。
  // Playwright 的 evaluate 可能正好落在旧执行上下文上，重试到新页面就绪，避免把正常跳转报成采集失败。
  async evaluateStable(script, { attempts = 12, delay = 400 } = {}) {
    let lastError;
    for (let index = 0; index < attempts; index += 1) {
      if (!this.page || this.page.isClosed?.()) throw lastError || createCollectorError('浏览器页面已关闭', 'WECHAT_BROWSER_CLOSED');
      try {
        return await this.page.evaluate(script);
      } catch (error) {
        lastError = error;
        if (!isTransientPageError(error) || index === attempts - 1) throw error;
        await this.page.waitForTimeout?.(delay + index * 150);
      }
    }
    throw lastError;
  }

  async waitForPageSettled({ timeout = 12_000 } = {}) {
    if (!this.page || this.page.isClosed?.()) return;
    await this.page.waitForLoadState?.('domcontentloaded', { timeout }).catch(() => {});
    await this.page.waitForTimeout?.(350);
  }

  async waitForPageChange(previousUrl, { timeout = 12_000 } = {}) {
    if (!this.page || this.page.isClosed?.()) return;
    const deadline = Date.now() + Math.min(timeout, 3_000);
    while (Date.now() < deadline) {
      if (this.page.url() !== previousUrl) break;
      await this.page.waitForTimeout?.(200);
    }
    await this.waitForPageSettled({ timeout });
  }

  async refreshStatus() {
    if (!this.open) {
      this.status = 'closed';
      this.loggedIn = false;
      this.url = '';
      this.title = '';
      return this.snapshot();
    }
    try {
      const info = await this.evaluateStable(LOGIN_STATE_SCRIPT, { attempts: 5, delay: 300 });
      this.url = redactWechatUrl(info.url);
      this.title = String(info.title || '').slice(0, 200);
      const authenticated = isWechatAuthenticatedEvidence({
        logoutVisible: info.logoutVisible,
        tokenPresent: info.tokenPresent,
        accountMarker: info.accountMarker,
        dashboardMarker: info.dashboardMarker,
      });
      this.loggedIn = Boolean(authenticated && !info.loginTextVisible);
      this.status = this.loggedIn ? 'logged_in' : (info.loginTextVisible || info.loginFormVisible || info.tokenPresent === false) ? 'login_required' : 'loading';
      this.error = '';
    } catch (error) {
      this.error = safeError(error);
      this.status = 'load_failed';
    }
    return this.snapshot();
  }

  async reloadPage() {
    if (this.collection.status === 'running') throw createCollectorError('正在采集，完成后再刷新登录页', 'WECHAT_COLLECT_BUSY');
    if (!this.open) return this.openPage();
    this.status = 'loading';
    this.error = '';
    await this.page.goto(WECHAT_HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await this.waitForPageSettled({ timeout: 10_000 });
    await this.page.waitForTimeout(1200);
    this.qrVersion += 1;
    return this.refreshStatus();
  }

  async qrImage() {
    if (!this.open) throw createCollectorError('公众号后台尚未打开', 'WECHAT_NOT_OPEN', '先点击“打开登录页”');
    await this.refreshStatus();
    if (this.loggedIn) throw createCollectorError('已经登录，不需要二维码', 'WECHAT_ALREADY_LOGGED_IN');
    for (let attempt = 0; attempt < 10; attempt += 1) {
      for (const frame of this.page.frames()) {
        for (const selector of ['img[src^="data:image"]', 'img[src*="qrcode" i]', 'img[class*="qrcode" i]', '[class*="qrcode" i] img', 'canvas']) {
          try {
            const locator = frame.locator(selector).first();
            if (await locator.count() === 0) continue;
            const box = await locator.boundingBox();
            if (!box || box.width < 90 || box.height < 90) continue;
            return await locator.screenshot({ type: 'png' });
          } catch { /* try next selector */ }
        }
      }
      await this.page.waitForTimeout(500);
    }
    // 二维码可能画在 canvas 或背景图里，退回整页截图，仍可直接扫码。
    return this.page.screenshot({ type: 'png', fullPage: false });
  }

  async close() {
    if (this.collection.status === 'running') throw createCollectorError('正在采集，完成后再关闭公众号后台', 'WECHAT_COLLECT_BUSY');
    const context = this.context;
    this.context = null;
    this.page = null;
    this.loggedIn = false;
    this.status = 'closed';
    this.url = '';
    this.title = '';
    if (context) await context.close().catch(() => {});
    return this.snapshot();
  }

  async signOut() {
    await this.close();
    await rm(this.profileDir, { recursive: true, force: true });
    await mkdir(this.profileDir, { recursive: true });
    return this.openPage();
  }

  async startCollection({ pageType = '', days = null, limit = null, hours = null, save } = {}) {
    if (this.collection.status === 'running') throw createCollectorError('已有采集任务正在运行', 'WECHAT_COLLECT_BUSY');
    if (pageType && !PAGE_TYPES.has(pageType)) throw createCollectorError('不支持的采集类型', 'INVALID_PAGE_TYPE');
    const collectionDays = normalizeCollectionDays(days);
    const collectionLimit = normalizeCollectionLimit(limit);
    this.collection = {
      status: 'running', phase: 'connecting', page: 0, items: 0, saved: 0,
      error: '', result: null, startedAt: new Date().toISOString(), finishedAt: null,
      pageType: pageType || 'auto', days: collectionDays, limit: collectionLimit,
    };
    const run = async () => {
      try {
        const payload = await this.collectData({ pageType, days: collectionDays, limit: collectionLimit, hours });
        if (typeof save !== 'function') throw new Error('采集结果没有保存回调');
        this.collection.phase = 'saving';
        this.collection.items = payload.items.length;
        const result = await save(payload);
        this.collection.status = result?.status === 'partial' ? 'partial' : 'succeeded';
        this.collection.phase = 'complete';
        this.collection.saved = result?.itemCount ?? payload.items.length;
        this.collection.result = result;
        if (this.collection.status === 'partial') this.logger?.warn?.('wechat', '公众号采集部分完成', JSON.stringify(result.coverage));
        else this.logger?.info?.('wechat', '公众号采集完成', `${this.collection.saved} 篇 · ${PAGE_LABELS[payload.pageType] || payload.pageType}`);
      } catch (error) {
        this.collection.status = 'failed';
        this.collection.error = safeError(error);
        this.collection.action = error?.action || '';
      } finally {
        this.collection.finishedAt = new Date().toISOString();
        this.collectionTask = null;
      }
    };
    this.collectionTask = run();
    return this.snapshot();
  }

  async waitForCollection() {
    if (this.collectionTask) await this.collectionTask;
    return { ...this.collection };
  }

  async collectData({ pageType = '', days = null, limit = null, hours = null } = {}) {
    const collectionDays = normalizeCollectionDays(days);
    const collectionLimit = normalizeCollectionLimit(limit);
    this.collection.phase = 'connecting';
    await this.openPage();
    await this.refreshStatus();
    if (!this.loggedIn) {
      throw createCollectorError('未检测到有效的公众号登录会话，请先扫码登录', 'WECHAT_LOGIN_REQUIRED', '在「公众号后台」扫码登录后重试');
    }
    const requestedPageType = PAGE_TYPES.has(pageType) ? pageType : '';
    await this.preparePage(requestedPageType, collectionDays);
    if (requestedPageType === 'analytics' && new URL(this.page.url()).pathname === '/misc/appmsganalysis') {
      this.collection.phase = 'reading';
      return readContentAnalysis(this.page, this.listPublications());
    }
    return this.extractArticles(requestedPageType, collectionDays, collectionLimit, hours);
  }

  async preparePage(requestedPageType, collectionDays) {
    const deadline = Date.now() + 30_000;
    const navigationLabels = [];
    let directNavigationAttempted = false;
    let firstPageResetAttempted = false;
    while (Date.now() < deadline) {
      await this.refreshStatus();
      if (!this.loggedIn) throw createCollectorError('公众号登录会话已失效，请重新扫码登录', 'WECHAT_LOGIN_REQUIRED');
      const state = await this.evaluateStable(WECHAT_COLLECTION_PAGE_STATE_SCRIPT);
      const inferred = inferWechatPageType({ ...state, url: this.page.url() });
      if (PAGE_TYPES.has(inferred) && (!requestedPageType || inferred === requestedPageType)) {
        // 上一次采集可能停在最后一页；再采集时必须回到第一页，否则只会保存最后一屏。
        if (inferred === 'published' && !firstPageResetAttempted) {
          firstPageResetAttempted = true;
          const target = !directNavigationAttempted && !navigationLabels.length && wechatPublishedPageUrl(this.page.url());
          if (target) {
            this.collection.phase = 'navigating';
            await this.page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45_000 });
            await this.waitForPageSettled({ timeout: 12_000 });
            continue;
          }
        }
        return;
      }
      this.collection.phase = 'navigating';
      if (!directNavigationAttempted && (!requestedPageType || requestedPageType === 'published')) {
        const target = wechatPublishedPageUrl(this.page.url());
        if (target) {
          directNavigationAttempted = true;
          await this.page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45_000 });
          await this.waitForPageSettled({ timeout: 12_000 });
          continue;
        }
      }
      const navigation = await this.evaluateStable(wechatCollectionNavigationScript(requestedPageType || 'published', navigationLabels));
      if (navigation?.moved) {
        navigationLabels.push(navigation.label);
        await this.waitForPageSettled({ timeout: 10_000 });
        continue;
      }
      await this.page.waitForTimeout(600);
    }
    throw new Error(`已登录，但未能自动打开${PAGE_LABELS[requestedPageType] || '文章列表'}；请稍后重试。`);
  }

  async extractArticles(requestedPageType, collectionDays, collectionLimit = null, hours = null) {
    // 只按同账号原文链接查旧时间，限于控制翻页和范围；不会计作本轮实测。
    const known = new Map();
    if (requestedPageType === 'published' && collectionDays != null) {
      for (const row of this.listPublications()) {
        const key = wechatArticleIdentity(row.url);
        if (key && row.publishedAt) known.set(key, row.publishedAt);
      }
    }
    const knownDate = item => known.get(wechatArticleIdentity(item.url));
    const extractionLimit = collectionLimit ?? 10_000;
    const maximumAdvances = 120;
    const seenIdentities = new Set();
    const gatheredCandidates = new Map();
    let extracted;
    let pageType = requestedPageType;
    let pageCount = 0;
    let currentPage = 1;
    let capped = false;
    let stalled = false;
    let pendingPageTransitionKey = '';
    let currentUrl = this.page.url();
    const navigationLabels = [];
    let directNavigationAttempted = false;
    let navigationDeadline = Date.now() + 20_000;

    while (pageCount < maximumAdvances) {
      await this.waitForPageSettled({ timeout: 12_000 });
      extracted = await this.evaluateStable(WECHAT_EXTRACTOR_SCRIPT, { attempts: 16 });
      let pageKey = syncPageIdentity(extracted);
      if (pendingPageTransitionKey && pageKey === pendingPageTransitionKey) {
        for (let attempt = 0; attempt < 12 && pageKey === pendingPageTransitionKey; attempt += 1) {
          await this.page.waitForTimeout(450);
          extracted = await this.evaluateStable(WECHAT_EXTRACTOR_SCRIPT, { attempts: 8 });
          pageKey = syncPageIdentity(extracted);
        }
        if (pageKey === pendingPageTransitionKey) { stalled = true; break; }
      }
      pendingPageTransitionKey = '';
      if ((extracted.pendingShares || extracted.pendingPublication || extracted.pendingCounters) && !seenIdentities.has(pageKey) && (!pageType || pageType === 'published')) {
        for (let retry = 0; retry < 2 && (extracted.pendingShares || extracted.pendingPublication || extracted.pendingCounters); retry += 1) {
          await this.page.waitForTimeout(400);
          const refreshed = await this.evaluateStable(WECHAT_EXTRACTOR_SCRIPT, { attempts: 8 });
          if (!refreshed.tables.some(table => table.rows.length) || syncPageIdentity(refreshed) !== pageKey) continue;
          // 延迟加载期间保留同一篇前一次已显示的计数。
          const previous = new Map();
          const articleKey = row => {
            const keys = new Set(row.links.filter(link => safeWechatArticleUrl(link.href)).map(link => wechatArticleIdentity(link.href)).filter(Boolean));
            return keys.size === 1 ? [...keys][0] : null;
          };
          for (const row of extracted.tables.flatMap(t => t.rows)) {
            const key = articleKey(row);
            if (key && row.metricHints) {
              const hints = previous.get(key) ?? [];
              hints.push(...row.metricHints);
              previous.set(key, hints);
            }
          }
          for (const row of refreshed.tables.flatMap(t => t.rows)) {
            const old = previous.get(articleKey(row));
            if (!old || !row.metricHints) continue;
            for (const hint of old) {
              if (!row.metricHints.some(m => m.name === hint.name && m.period === hint.period)) row.metricHints.push(hint);
            }
          }
          extracted = refreshed;
        }
      }
      const headers = extracted.tables.flatMap(table => table.headers ?? []);
      const inferredPageType = inferWechatPageType({ url: this.page.url(), title: extracted.title, headings: extracted.headings, tableHeaders: headers });
      const supportedPage = PAGE_TYPES.has(inferredPageType);
      const matchesRequestedPage = !requestedPageType || requestedPageType === inferredPageType;
      if ((!supportedPage || !matchesRequestedPage) && pageCount === 0 && Date.now() < navigationDeadline) {
        this.collection.phase = 'navigating';
        const publicationUrl = (!requestedPageType || requestedPageType === 'published') && wechatPublishedPageUrl(this.page.url());
        if (!directNavigationAttempted && publicationUrl) {
          directNavigationAttempted = true;
          await this.page.goto(publicationUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
          await this.waitForPageSettled({ timeout: 12_000 });
          navigationDeadline = Date.now() + 20_000;
          await this.refreshStatus();
          if (!this.loggedIn) throw createCollectorError('公众号登录会话已失效，请重新扫码登录', 'WECHAT_LOGIN_REQUIRED');
          continue;
        }
        const navigation = await this.evaluateStable(wechatCollectionNavigationScript(requestedPageType || 'published', navigationLabels));
        if (navigation?.moved) navigationLabels.push(navigation.label);
        await this.page.waitForTimeout(600);
        continue;
      }
      const listHasRows = extracted.tables.some(table => table.rows.length > 0);
      const emptyListVisible = /暂无(?:文章|内容|草稿|数据)|还没有(?:文章|内容|草稿)|没有已发表的内容/.test(extracted.bodyText);
      if (supportedPage && matchesRequestedPage && !listHasRows && !emptyListVisible && pageCount === 0 && Date.now() < navigationDeadline) {
        this.collection.phase = 'loading_list';
        await this.page.waitForTimeout(600);
        continue;
      }
      const pageTypeForView = requestedPageType || inferredPageType;
      if (!supportedPage) {
        await this.refreshStatus();
        if (!this.loggedIn) throw createCollectorError('公众号登录会话已失效，请重新扫码登录', 'WECHAT_LOGIN_REQUIRED');
        throw new Error('公众号文章列表尚未加载成功，请稍后重试。');
      }
      if (requestedPageType && inferredPageType && requestedPageType !== inferredPageType) throw new Error(`页面识别为“${inferredPageType}”，与所选“${requestedPageType}”不一致。`);
      currentUrl = this.page.url();
      pageType = pageType || pageTypeForView;
      if (pageType !== pageTypeForView) throw new Error('翻页后公众号页面类型发生变化，已停止同步。');
      const reference = new Date(extracted.capturedAt);
      for (const table of extracted.tables) {
        for (const row of table.rows) {
          const links = row.links.filter(item => /^https:\/\/mp\.weixin\.qq\.com\/s[/?]/.test(item.href));
          if (links.length > 1 && new Set(links.map(item => wechatArticleIdentity(item.href))).size > 1) continue;
          const [link] = links;
          const titleIndex = table.headers.findIndex(header => /标题|文章|内容名称/.test(header));
          let title = link?.text || row.title || extractWechatArticleTitle([row.cells[titleIndex], ...row.cells].filter(Boolean));
          // “原创 / 已修改 / 置顶”是列表里的独立状态标签，不要把标签拼进文章标题。
          const titleBadges = new Set(row.cells.map(cell => String(cell ?? '').replace(/\s+/g, '').trim()));
          if (['原创', '已修改', '置顶'].some(badge => titleBadges.has(badge))) {
            title = title.replace(/(?:\s*(?:原创|已修改|置顶))+$/, '').trim();
          }
          if (!title) continue;
          const { dateLabel, publishedAt, period } = rowDates(table.headers, row, pageTypeForView, reference);
          const articleUrl = link ? safeWechatArticleUrl(link.href) : '';
          if (!articleUrl && titleIndex < 0 && !(row.metricHints?.length) && !dateLabel && !(pageTypeForView === 'drafts' && row.rowId)) continue;
          const identity = articleUrl || pageType + '\n' + title + '\n' + (publishedAt ?? dateLabel);
          const item = {
            externalId: identity.length <= 256 ? identity : createHash('sha256').update(identity).digest('hex'),
            title: title.slice(0, 200),
            author: table.headers.findIndex(header => /作者/.test(header)) >= 0 ? row.cells[table.headers.findIndex(header => /作者/.test(header))] : '',
            summary: table.headers.findIndex(header => /摘要|简介/.test(header)) >= 0 ? row.cells[table.headers.findIndex(header => /摘要|简介/.test(header))] : '',
            url: articleUrl || (pageType === 'drafts' && row.rowId ? 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&media_id=' + encodeURIComponent(row.rowId) : ''),
            publishedAt,
            dateLabel,
            metrics: rowMetrics(table.headers, row, period, extracted.capturedAt),
          };
          const key = articleUrl ? wechatArticleIdentity(articleUrl) : identity;
          const existing = gatheredCandidates.get(key);
          if (!existing) gatheredCandidates.set(key, item);
          else {
            // 同一文章可能同时出现在卡片、表格或相邻页，保留互补列和不同统计日。
            existing.metrics = uniqueWechatMetrics([...existing.metrics, ...item.metrics]);
            for (const key of ['author', 'summary', 'publishedAt', 'dateLabel']) existing[key] ||= item[key];
          }
        }
      }
      const repeatedPage = seenIdentities.has(pageKey);
      seenIdentities.add(pageKey);
      this.collection.phase = 'reading';
      this.collection.page = currentPage;
      this.collection.items = gatheredCandidates.size;
      if (collectionLimit != null && pageType === 'published' && gatheredCandidates.size >= extractionLimit) {
        this.collection.items -= publishedLinkMatches(gatheredCandidates.values()).size;
      }
      if (this.collection.items >= extractionLimit) { capped = true; break; }
      // 列表通常按发布时间倒序：本页已发表日期全部早于「最近 N 天」窗口时停止翻页。
      if (collectionDays !== null && Number.isFinite(Date.parse(extracted.capturedAt))) {
        const cutoff = hours ? Date.parse(extracted.capturedAt) - hours * 3600000 : publicationCutoff(collectionDays, extracted.capturedAt);
        let datedOnPage = 0;
        let allOlderThanWindow = true;
        for (const table of extracted.tables) {
          for (const row of table.rows) {
            const { publishedAt } = rowDates(table.headers, row, pageTypeForView, reference);
            const linked = row.links.find(link => safeWechatArticleUrl(link.href));
            const publishedTime = Date.parse(publishedAt || knownDate({ url: linked?.href }) || '');
            if (!Number.isFinite(publishedTime)) continue;
            datedOnPage += 1;
            if (publishedTime >= cutoff) allOlderThanWindow = false;
          }
        }
        if (datedOnPage > 0 && allOlderThanWindow) break;
      }
      const beforeAdvanceUrl = this.page.url();
      const advance = await this.evaluateStable(WECHAT_LIST_ADVANCE_SCRIPT);
      if (!advance?.moved) break;
      if (repeatedPage && advance.kind !== 'scroll' && advance.kind !== 'page') break;
      if (advance.kind === 'page') {
        pendingPageTransitionKey = pageKey;
        await this.waitForPageChange(beforeAdvanceUrl, { timeout: 12_000 });
      } else {
        await this.page.waitForTimeout(900);
      }
      currentPage += 1;
      pageCount += 1;
      if (pageCount >= maximumAdvances) capped = true;
    }

    if (!PAGE_TYPES.has(pageType)) throw new Error('未识别出公众号文章列表、草稿箱或数据分析页面。');
    const allArticles = [...gatheredCandidates.values()];
    const filtered = filterWechatItemsByDays(allArticles, collectionDays, extracted.capturedAt, { knownDate, hours });
    const limited = takeLatestCandidates(filtered.items, pageType, collectionLimit);
    const articles = limited.items.map(({ dateLabel: _dateLabel, ...article }) => article);
    if (!articles.length && !allArticles.length) {
      throw new Error('当前页面没有读取到文章卡片，请确认页面已加载或改用文件导入。');
    }
    return {
      sourceUrl: redactWechatUrl(currentUrl),
      sourcePageTitle: String(extracted.title || '').slice(0, 200),
      pageType,
      accountId: 'wechat-account',
      capturedAt: extracted.capturedAt,
      items: articles,
      pageCount: currentPage,
      filteredOutCount: filtered.filteredOutCount + limited.truncatedCount,
      undatedCount: articles.filter(item => !item.publishedAt).length,
      capped: capped || limited.truncatedCount > 0,
      safetyLimit: capped && (collectionLimit == null || pageCount >= maximumAdvances),
      stalled,
      limit: collectionLimit,
    };
  }
}
