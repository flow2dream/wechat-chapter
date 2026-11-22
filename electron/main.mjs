import { isWechatArticleTitle } from '../server/wechat-content-filter.js';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { app, BrowserWindow, WebContentsView, dialog, ipcMain, safeStorage, session, shell, utilityProcess } from 'electron';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { parseWechatSpreadsheet } from './wechat-csv.mjs';
import { filterWechatItemsByDays, normalizeCollectionDays, uniqueWechatMetrics, wechatMetricPeriod } from './wechat-collection.mjs';
import { validateDesktopConfig, mergeSavedDesktopConfig } from './desktop-config.mjs';
import {
  extractWechatArticleTitle,
  extractWechatDateLabel,
  inferWechatMetricName,
  inferWechatPageType,
  isWechatAuthenticatedEvidence,
  parseWechatArticleDate,
  resolveWechatPageStatus,
} from './wechat-page.mjs';
import { parseDesktopEnv } from './desktop-env.mjs';
import { safeWechatArticleUrl } from './wechat-link.mjs';
import { WECHAT_COLLECTION_PAGE_STATE_SCRIPT, wechatCollectionNavigationScript, wechatPublishedPageUrl } from './wechat-navigation.mjs';
import { createWechatLoginNavigator } from './wechat-login-navigation.mjs';

const WECHAT_HOSTS = new Set(['mp.weixin.qq.com', 'login.weixin.qq.com', 'open.weixin.qq.com', 'weixin.qq.com']);
const WECHAT_HOME = 'https://mp.weixin.qq.com/';
const isDevelopment = Boolean(process.env.ELECTRON_RENDERER_URL);
let mainWindow;
let wechatView;
let wechatSession;
let apiProcess;
let apiHasExited = false;
let apiExitCode = null;
let apiRestarting = false;
let apiPort;
let bridgeToken;
let shuttingDown = false;
let wechatVisible = false;
let requestedBounds = null;
let desktopConfig = null;
// 已保存配置未能加载时的降级原因；非空时设置页会提示用户去修复。
let desktopConfigWarning = '';
let wechatLoadError = '';
let wechatCollectionActive = false;
let wechatLoginNavigator;
let wechatLoginWatchTimer;

function isAllowedWechatUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && WECHAT_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function redactWechatUrl(value) {
  try {
    const url = new URL(value);
    for (const key of ['token', 'access_token', 'pass_ticket', 'ticket', 'wxtoken', 'session', 'sessionid', 'key', 'exportkey']) {
      url.searchParams.delete(key);
    }
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function syncPageIdentity(extracted) {
  const identities = extracted.tables.flatMap(table => table.rows
    .map(row => row.rowId || row.links.find(link => link.href)?.href || row.title || row.cells?.slice(0, 4).join('|')))
    .filter(Boolean);
  return identities.join('\n') || extracted.title;
}

const WECHAT_LIST_ADVANCE_SCRIPT = `(() => {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const clean = value => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  const dateLike = text => /(?:20[0-9]{2}[-/.年][0-9]{1,2}[-/.月][0-9]{1,2}日?|[0-9]{1,2}月[0-9]{1,2}日)/.test(text);
  const statusLike = text => /已发表|已群发|已发送|已发布|草稿|发布成功/.test(text);
  const titleLike = text => text.length >= 2 && text.length <= 200
    && !/^(全部|文章|图文|置顶|搜索|编辑|预览|数据统计|内容管理|文章管理|互动管理|素材库|已删除|账号设置|公众号内容|公众号后台|关于腾讯|规则中心|腾讯客服)$/.test(text)
    && !/^(收起|展开|关闭|删除|编辑|复制|预览|更多|查看)$/i.test(text)
    && !/版权|copyright|all rights reserved|服务协议|侵权投诉|上传日志|首页/i.test(text);
  const articleNodes = [...document.querySelectorAll('article,li,[role="listitem"],[class*="list-item"],[class*="item-row"],[class*="content-item"],[class*="published-item"],[class*="draft-item"],div')]
    .filter(visible).filter(element => {
      const lines = String(element.innerText || '').split(/\\n+/).map(line => line.replace(/[ \\t]+/g, ' ').trim()).filter(Boolean);
      if (!lines.length || lines.length > 12) return false;
      const links = [...element.querySelectorAll('a[href]')];
      const hasArticleLink = links.some(link => {
        try { const url = new URL(link.href); return url.protocol === 'https:' && url.hostname === 'mp.weixin.qq.com' && (url.pathname === '/s' || url.pathname.startsWith('/s/')); }
        catch { return false; }
      });
      return lines.some(dateLike) && lines.some(statusLike) && lines.some(titleLike) || hasArticleLink;
    });
  const roots = [...new Set([document.scrollingElement, ...articleNodes.flatMap(article => {
    const parents = [];
    for (let node = article.parentElement; node && node !== document.body; node = node.parentElement) parents.push(node);
    return parents;
  })].filter(Boolean))];
  const scrollables = roots.filter(element => {
    if (!visible(element)) return false;
    return element.clientHeight > 100 && element.scrollHeight > element.clientHeight + 24;
  }).map(element => {
    const count = articleNodes.filter(article => element.contains(article)).length;
    const ratio = Math.min(40, element.scrollHeight / Math.max(1, element.clientHeight));
    const isDocumentScroller = element === document.scrollingElement || element === document.documentElement || element === document.body;
    return { element, count, isDocumentScroller, score: count * 100 + ratio - (isDocumentScroller ? 5 : 0) };
  }).filter(candidate => candidate.count > 0).sort((left, right) => right.score - left.score);
  const candidate = scrollables[0];
  if (candidate) {
    const element = candidate.element;
    const maxScroll = element.scrollHeight - element.clientHeight;
    if (element.scrollTop + 12 < maxScroll) {
      const previous = element.scrollTop;
      element.scrollTop = Math.min(maxScroll, previous + Math.max(180, Math.floor(element.clientHeight * 0.75)));
      if (element.scrollTop > previous) return { moved: true, kind: 'scroll', before: previous, after: element.scrollTop, max: maxScroll };
    }
    if (candidate.isDocumentScroller && window.scrollY + 12 < document.documentElement.scrollHeight - window.innerHeight) {
      const previous = window.scrollY;
      window.scrollBy({ top: Math.max(180, Math.floor(window.innerHeight * 0.75)), behavior: 'instant' });
      if (window.scrollY > previous) return { moved: true, kind: 'scroll', before: previous, after: window.scrollY, max: document.documentElement.scrollHeight - window.innerHeight };
    }
  }
  const nextPage = [...document.querySelectorAll('button,a,[role="button"]')].filter(visible).find(control => {
    const className = typeof control.className === 'string' ? control.className : control.className?.baseVal || '';
    const label = clean(control.getAttribute('aria-label') || control.getAttribute('title') || control.innerText);
    const isNext = /下一页|下一篇|next page/i.test(label) || (/next/i.test(className) && /(page|pagination|pager)/i.test(className));
    const disabled = control.disabled || control.getAttribute('aria-disabled') === 'true' || /disabled/i.test(className);
    return isNext && !disabled;
  });
  if (nextPage) {
    nextPage.click();
    return { moved: true, kind: 'page' };
  }
  return { moved: false, kind: 'end' };
})()`;

async function readWechatStatus() {
  const contents = wechatView?.webContents;
  const viewAvailable = Boolean(contents && !contents.isDestroyed());
  const url = viewAvailable ? contents.getURL() : '';
  const allowed = isAllowedWechatUrl(url);
  let pageAuth = { loginVisible: false, authenticated: false };
  const isLoading = Boolean(viewAvailable && contents.isLoading());
  if (viewAvailable && allowed && !isLoading) {
    try {
      pageAuth = await contents.executeJavaScript(`(() => {
        const visible = element => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        };
        const text = (document.body?.innerText || '').slice(0, 5000);
        const logoutMarker = [...document.querySelectorAll('a,button,[role="button"]')].filter(visible)
          .some(element => /退出|切换账号|退出登录/.test((element.innerText || element.getAttribute('aria-label') || '').trim()));
        const loginTextVisible = /扫码登录|使用微信扫描二维码|登录微信公众平台|请使用微信扫描|请先登录/.test(text);
        const loginFormVisible = [...document.querySelectorAll('input[type="password"],[class*="qrcode" i],[class*="qr-code" i],[id*="qrcode" i]')].some(visible);
        const tokenValue = new URL(location.href).searchParams.get('token') || '';
        const tokenPresent = /^\\d{4,}$/.test(tokenValue);
        const signedInMarker = [...document.querySelectorAll('[class*="account" i],[class*="avatar" i],[class*="user-info" i],[data-testid*="account" i]')]
          .filter(visible).some(element => (element.innerText || element.getAttribute('aria-label') || '').trim().length > 0);
        const dashboardMarker = /总用户数|昨日阅读|昨日分享|新增关注|原创内容|公众号后台/.test(text);
        return { logoutVisible: logoutMarker, tokenPresent, accountMarker: signedInMarker, dashboardMarker, loginTextVisible, loginFormVisible };
      })()`, true);
      const authenticated = isWechatAuthenticatedEvidence(pageAuth);
      pageAuth = {
        authenticated,
        loginVisible: !authenticated && (pageAuth.loginFormVisible || (pageAuth.loginTextVisible && pageAuth.tokenPresent === false)),
      };
    } catch {}
  }
  const viewStillAvailable = Boolean(viewAvailable && !contents.isDestroyed() && contents === wechatView?.webContents);
  const pageChanged = Boolean(viewStillAvailable && (contents.getURL() !== url || contents.isLoading()));
  const loginRequired = !pageAuth.authenticated && (/loginpage|\/login(?:[/?#]|$)/i.test(url) || pageAuth.loginVisible);
  const { status, loggedIn } = resolveWechatPageStatus({
    viewAvailable: viewStillAvailable,
    visible: wechatVisible && viewStillAvailable,
    url: viewStillAvailable ? url : '',
    allowedUrl: allowed && viewStillAvailable,
    loading: isLoading || pageChanged,
    loadError: wechatLoadError,
    loginRequired,
    authenticated: pageAuth.authenticated,
  });
  return {
    supported: true,
    loggedIn,
    status,
    visible: wechatVisible && viewStillAvailable,
    url: allowed && viewStillAvailable ? redactWechatUrl(url) : '',
    title: viewStillAvailable ? contents.getTitle().slice(0, 200) : '',
    error: viewStillAvailable ? wechatLoadError : '',
  };
}

async function notifyWechatState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const state = await readWechatDesktopState();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('wechat:state', state);
}

async function readWechatDesktopState() {
  const state = await readWechatStatus();
  void wechatLoginNavigator?.observe(state, { collectionActive: wechatCollectionActive });
  return {
    ...state,
    navigationStatus: wechatLoginNavigator?.state.status || 'idle',
    navigationError: wechatLoginNavigator?.state.error || '',
  };
}

function updateWechatLoginWatch() {
  clearInterval(wechatLoginWatchTimer);
  wechatLoginWatchTimer = null;
  if (shuttingDown || !wechatLoginNavigator || wechatLoginNavigator.state.status !== 'idle') return;
  wechatLoginWatchTimer = setInterval(() => {
    if (!wechatView || wechatView.webContents.isDestroyed()) {
      clearInterval(wechatLoginWatchTimer);
      wechatLoginWatchTimer = null;
      return;
    }
    void notifyWechatState();
  }, 750);
  wechatLoginWatchTimer.unref();
}

function initializeWechatLoginNavigation() {
  wechatLoginNavigator?.stop();
  wechatLoginNavigator = createWechatLoginNavigator({
    navigate: navigateWechatToPublished,
    onUpdate: () => {
      updateWechatLoginWatch();
      void notifyWechatState();
    },
  });
  updateWechatLoginWatch();
}

async function navigateWechatToPublished(isCancelled) {
  const view = wechatView;
  if (!view || view.webContents.isDestroyed()) return;
  const contents = view.webContents;
  const previousThrottling = contents.getBackgroundThrottling();
  const attemptedLabels = [];
  let directNavigationAttempted = false;
  let deadline = Date.now() + 20_000;
  contents.setBackgroundThrottling(false);
  try {
    while (Date.now() < deadline) {
      if (isCancelled() || wechatView !== view || contents.isDestroyed()) return;
      await waitForWechatPageLoad(contents);
      if (isCancelled() || contents.isDestroyed()) return;
      const login = await readWechatStatus();
      if (login.status === 'login_required') throw new Error('公众号登录已失效，请重新扫码登录。');
      if (login.loggedIn) {
        const page = await contents.executeJavaScript(WECHAT_COLLECTION_PAGE_STATE_SCRIPT, true);
        if (isCancelled() || contents.isDestroyed()) return;
        const publicationListVisible = [page.title, ...page.headings].some(label => /^(?:发表记录|已发表(?:文章|内容)?|群发记录|已群发|已发送)(?:$|[\s\d（(·|\-])/.test(label));
        if (publicationListVisible && inferWechatPageType({ ...page, url: contents.getURL() }) === 'published') return;
        const publicationUrl = wechatPublishedPageUrl(contents.getURL());
        if (!directNavigationAttempted && publicationUrl) {
          directNavigationAttempted = true;
          await waitForWechatPageLoad(contents, { navigationUrl: publicationUrl, timeoutMs: 20_000 });
          deadline = Date.now() + 20_000;
          // Re-read authentication and page headings; a redirect/login/error page
          // must never count as successful navigation just because loadURL resolved.
          continue;
        }
        const navigation = await contents.executeJavaScript(wechatCollectionNavigationScript('published', attemptedLabels), true);
        if (navigation?.moved) attemptedLabels.push(navigation.label);
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 500));
    }
    throw new Error('已登录，但未能自动打开发表记录。自动导航超时，请点击“重试打开发表记录”；无需手动展开菜单。');
  } finally {
    if (!contents.isDestroyed()) contents.setBackgroundThrottling(previousThrottling);
  }
}

function applyWechatBounds() {
  if (!mainWindow || !wechatView || mainWindow.isDestroyed()) return;
  if (!requestedBounds) {
    wechatView.setVisible(false);
    const bounds = wechatView.getBounds();
    if (!bounds.width || !bounds.height) wechatView.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    return;
  }
  if (!wechatVisible) {
    wechatView.setVisible(false);
    return;
  }
  const { width: contentWidth, height: contentHeight } = mainWindow.getContentBounds();
  const left = Math.max(0, Math.min(contentWidth, Math.floor(requestedBounds.x)));
  const top = Math.max(0, Math.min(contentHeight, Math.floor(requestedBounds.y)));
  const right = Math.max(left, Math.min(contentWidth, Math.ceil(requestedBounds.x + requestedBounds.width)));
  const bottom = Math.max(top, Math.min(contentHeight, Math.ceil(requestedBounds.y + requestedBounds.height)));
  wechatView.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
  wechatView.setVisible(right > left && bottom > top);
}

async function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolvePort(address.port));
    });
  });
}

function loadAppEnv() {
  if (!isDevelopment || typeof process.loadEnvFile !== 'function') return;
  const envPath = resolve(app.getAppPath(), '.env');
  try { process.loadEnvFile(envPath); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function desktopConfigPath() {
  return join(app.getPath('userData'), 'desktop-config.enc');
}

async function loadDesktopConfig() {
  desktopConfig = {
    imageBaseUrl: process.env.IMAGE_BASE_URL ?? '',
    imageModel: process.env.IMAGE_MODEL ?? '',
    imageApiKey: process.env.IMAGE_API_KEY ?? '',
    modelBaseUrl: process.env.MODEL_BASE_URL ?? '',
    modelName: process.env.MODEL_NAME ?? '',
    modelApiKey: process.env.MODEL_API_KEY ?? '',
    wechatAppId: process.env.WECHAT_APP_ID ?? '',
    wechatAppSecret: process.env.WECHAT_APP_SECRET ?? '',
    wechatThumbMediaId: process.env.WECHAT_THUMB_MEDIA_ID ?? '',
  };
  let encrypted = null;
  try { encrypted = await readFile(desktopConfigPath()); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // 读取失败只降级为警告：钥匙串不可用或配置无法解密时，应用仍须能启动让用户修复。
  const merged = mergeSavedDesktopConfig(desktopConfig, {
    encrypted,
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    decryptString: value => safeStorage.decryptString(value),
  });
  desktopConfig = merged.config;
  desktopConfigWarning = merged.warning;
  applyDesktopConfigToEnvironment();
}

function applyDesktopConfigToEnvironment() {
  process.env.IMAGE_BASE_URL = desktopConfig.imageBaseUrl??'';
  process.env.IMAGE_MODEL = desktopConfig.imageModel??'';
  process.env.IMAGE_API_KEY = desktopConfig.imageApiKey??'';
  process.env.MODEL_BASE_URL = desktopConfig.modelBaseUrl;
  process.env.MODEL_NAME = desktopConfig.modelName;
  process.env.MODEL_API_KEY = desktopConfig.modelApiKey;
  process.env.WECHAT_APP_ID = desktopConfig.wechatAppId;
  process.env.WECHAT_APP_SECRET = desktopConfig.wechatAppSecret;
  process.env.WECHAT_THUMB_MEDIA_ID = desktopConfig.wechatThumbMediaId;
}

function publicDesktopConfig() {
  return {
    imageBaseUrl: desktopConfig.imageBaseUrl,
    imageModel: desktopConfig.imageModel,
    imageApiKeyConfigured: Boolean(desktopConfig.imageApiKey),
    modelBaseUrl: desktopConfig.modelBaseUrl,
    modelName: desktopConfig.modelName,
    modelApiKeyConfigured: Boolean(desktopConfig.modelApiKey),
    wechatAppId: desktopConfig.wechatAppId,
    wechatAppSecretConfigured: Boolean(desktopConfig.wechatAppSecret),
    wechatThumbMediaIdConfigured: Boolean(desktopConfig.wechatThumbMediaId),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    warning: desktopConfigWarning,
  };
}

async function stopLocalApi() {
  if (!apiProcess) return;
  const processToStop = apiProcess;
  apiProcess = null;
  await new Promise(resolveExit => {
    const timeout = setTimeout(() => { try { processToStop.kill(); } catch {} resolveExit(); }, 2500);
    processToStop.once('exit', () => { clearTimeout(timeout); resolveExit(); });
    try { processToStop.kill(); } catch { clearTimeout(timeout); resolveExit(); }
  });
}

async function startLocalApi({ choosePort = false } = {}) {
  if (!apiPort || choosePort) apiPort = isDevelopment ? 3001 : await findFreePort();
  bridgeToken = randomBytes(32).toString('hex');
  const apiEnv = {
    ...process.env,
    PORT: String(apiPort),
    HOST: '127.0.0.1',
    DATA_DIR: join(app.getPath('userData'), 'data'),
    WECHAT_DESKTOP_BRIDGE_TOKEN: bridgeToken,
    // 打包后 package.json 在 app.asar 内，服务侧读不到；这里注入权威版本号。
    APP_VERSION: app.getVersion(),
  };
  const appPath = app.getAppPath();
  const unpackedAppPath = app.isPackaged ? appPath.replace(/app\.asar$/, 'app.asar.unpacked') : appPath;
  const servicePath = join(unpackedAppPath, 'server', 'index.js');
  apiProcess = utilityProcess.fork(servicePath, [], {
    serviceName: 'publisher-api',
    env: apiEnv,
    stdio: 'pipe',
  });
  apiHasExited = false;
  apiExitCode = null;
  apiProcess.stdout?.on('data', chunk => process.stdout.write(`[publisher-api] ${chunk}`));
  apiProcess.stderr?.on('data', chunk => process.stderr.write(`[publisher-api] ${chunk}`));
  apiProcess.on('exit', code => {
    apiHasExited = true;
    apiExitCode = code;
    if (!shuttingDown && !apiRestarting && code !== 0) {
      mainWindow?.webContents.send('desktop:service-error', { message: '本地内容服务已退出，请重启应用。' });
    }
  });
  const serviceUrl = `http://127.0.0.1:${apiPort}`;
  const healthUrl = `${serviceUrl}/api/health`;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (!apiProcess || apiHasExited) throw new Error(`本地内容服务启动失败${apiExitCode === null ? '' : `（退出码 ${apiExitCode}）`}`);
    try {
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(900) });
      if (response.ok) return serviceUrl;
    } catch {}
    await new Promise(resolveDelay => setTimeout(resolveDelay, 300));
  }
  throw new Error('本地内容服务未能在 25 秒内启动');
}

async function saveDesktopConfig(input) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，无法安全保存密钥');
  const next = validateDesktopConfig(input, desktopConfig);
  const configPath = desktopConfigPath();
  const temporaryPath = `${configPath}.${randomBytes(8).toString('hex')}.tmp`;
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(temporaryPath, safeStorage.encryptString(JSON.stringify(next)), { mode: 0o600, flag: 'wx' });
  await rename(temporaryPath, configPath);
  desktopConfig = next;
  applyDesktopConfigToEnvironment();
  if (apiProcess) {
    apiRestarting = true;
    try {
      await stopLocalApi();
      await startLocalApi();
    } finally {
      apiRestarting = false;
    }
  }
  return publicDesktopConfig();
}

async function importDesktopEnv() {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: '导入模型和公众号配置',
    properties: ['openFile'],
    filters: [{ name: '环境配置文件', extensions: ['env'] }],
  });
  if (selection.canceled || !selection.filePaths[0]) return { canceled: true };
  const fileStat = await stat(selection.filePaths[0]);
  if (fileStat.size > 64 * 1024) throw new Error('配置文件不能超过 64 KB');
  const text = await readFile(selection.filePaths[0], 'utf8');
  const imported = parseDesktopEnv(text);
  const saved = await saveDesktopConfig(imported);
  return { ...saved, imported: true };
}

async function waitForWechatPageLoad(contents, { loadHome = false, navigationUrl = '', timeoutMs = 30_000 } = {}) {
  if (!loadHome && !navigationUrl && !contents.isLoading()) return;
  await new Promise((resolveLoad, rejectLoad) => {
    const finish = error => {
      clearTimeout(timeout);
      contents.removeListener('did-stop-loading', onStop);
      contents.removeListener('destroyed', onDestroyed);
      if (error) rejectLoad(error);
      else resolveLoad();
    };
    const onStop = () => { if (!contents.isLoading()) finish(); };
    const onDestroyed = () => finish(new Error('公众号后台会话已关闭，请重试。'));
    const timeout = setTimeout(() => finish(new Error('公众号后台加载超时，请检查网络后重试。')), timeoutMs);
    contents.once('did-stop-loading', onStop);
    contents.once('destroyed', onDestroyed);
    if (loadHome || navigationUrl) {
      void contents.loadURL(navigationUrl || WECHAT_HOME).then(() => finish(), () => finish(new Error('公众号后台加载失败，请检查网络后重试。')));
    } else if (!contents.isLoading()) finish();
  });
}

async function syncWechatCurrentPage({ pageType: requestedPageType = '', days = null, onProgress = () => {} } = {}) {
  const collectionDays = normalizeCollectionDays(days);
  onProgress({ phase: 'connecting', page: 0, items: 0, days: collectionDays });
  if (!wechatView || wechatView.webContents.isDestroyed()) createWechatView();
  const contents = wechatView.webContents;
  const loadHome = !contents.getURL() || contents.getURL() === 'about:blank';
  if (loadHome) wechatLoadError = '';
  await waitForWechatPageLoad(contents, { loadHome });
  let loginStatus = await readWechatStatus();
  const authenticationDeadline = Date.now() + 8_000;
  while (!loginStatus.loggedIn && !['login_required', 'load_failed'].includes(loginStatus.status) && Date.now() < authenticationDeadline) {
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
    await waitForWechatPageLoad(contents);
    loginStatus = await readWechatStatus();
  }
  if (loginStatus.status === 'load_failed') throw new Error('公众号后台加载失败，请检查网络后重试。');
  if (!loginStatus.loggedIn) throw new Error('未检测到有效的公众号登录会话。请打开公众号后台完成登录，再返回此页开始采集。');
  let currentUrl = contents.getURL();
  if (!isAllowedWechatUrl(currentUrl) || new URL(currentUrl).hostname !== 'mp.weixin.qq.com') {
    throw new Error('请先在公众号后台打开文章列表或图文数据页面。');
  }

  const extractorScript = `(() => {
    const visible = element => {
      if (element.closest?.('nav,header,footer,aside,[role="navigation"],[role="menu"],[role="menubar"],[role="contentinfo"],.weui-desktop-menu')) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const clean = value => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 1000);
    const cleanLines = value => String(value || '').split(/\\n+/).map(line => line.replace(/[ \\t]+/g, ' ').trim()).filter(Boolean).slice(0, 50);
    const tables = [...document.querySelectorAll('table')].filter(visible).slice(0, 10).map(table => {
      const headers = [...table.querySelectorAll('thead th')].filter(visible).map(cell => clean(cell.innerText));
      const rows = [...table.querySelectorAll('tbody tr')].filter(visible).slice(0, 200).map(row => {
        const cells = [...row.querySelectorAll('th,td')].filter(visible);
        const links = [...row.querySelectorAll('a[href]')].filter(visible).map(link => ({ text: clean(link.innerText), href: link.href }));
        return {
          cells: cells.map(cell => clean(cell.innerText)),
          links,
          rowId: clean(row.getAttribute('data-media-id') || row.getAttribute('data-id') || row.id),
        };
      }).filter(row => row.cells.some(Boolean));
      return { headers, rows };
    }).filter(table => table.rows.length);
    const grids = [...document.querySelectorAll('[role="grid"],[role="table"]')].filter(visible).slice(0, 10).map(grid => {
      const headers = [...grid.querySelectorAll('[role="columnheader"]')].filter(visible).map(cell => clean(cell.innerText));
      const rows = [...grid.querySelectorAll('[role="row"]')].filter(visible).slice(0, 200).map(row => {
        const cells = [...row.querySelectorAll('[role="gridcell"],[role="cell"],[role="columnheader"]')].filter(visible);
        const links = [...row.querySelectorAll('a[href]')].filter(visible).map(link => ({ text: clean(link.innerText), href: link.href }));
        return { cells: cells.length ? cells.map(cell => clean(cell.innerText)) : clean(row.innerText).split(/\\n+/), links, rowId: clean(row.getAttribute('data-id') || row.getAttribute('data-row-key') || row.id) };
      }).filter(row => row.cells.some(Boolean));
      return { headers, rows };
    }).filter(grid => grid.rows.length);
    const cards = [...document.querySelectorAll('article,li,[role="listitem"],[class*="list-item"],[class*="item-row"],[class*="content-item"],[class*="published-item"],[class*="draft-item"]')]
      .filter(visible).slice(0, 500).map(card => {
        const text = cleanLines(card.innerText);
        const links = [...card.querySelectorAll('a[href]')].filter(visible).map(link => ({ text: clean(link.innerText), href: link.href }));
        return { headers: [], rows: [{ cells: text, links, rowId: clean(card.getAttribute('data-media-id') || card.getAttribute('data-id') || card.id) }] };
      }).filter(card => {
        const row = card.rows[0];
        return row.cells.some(Boolean) && (row.links.some(link => /^https:\\/\\/mp\\.weixin\\.qq\\.com\\/s(?:\\/|\\?)/.test(link.href)) || row.rowId || /阅读(?:人数|次数)|分享(?:人数|次数)|收藏|点赞|在看/.test(row.cells.join(' ')));
      });
    const dateLike = line => /^(?:(?:20[0-9]{2})[-/.年])?[0-9]{1,2}[-/.月][0-9]{1,2}日?$/.test(line);
    const statusLike = line => /^(已发表|已群发|已发送|已发布|发布成功|群发成功|草稿|发布失败|审核中|待发布)$/.test(line);
    const dateToken = line => String(line || '').match(/^(?:20[0-9]{2}[-/.年][0-9]{1,2}[-/.月][0-9]{1,2}日?|[0-9]{1,2}月[0-9]{1,2}日)(?:[ ]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?$/)?.[0] || '';
    const candidateTitle = lines => lines.map(line => line
      .replace(/^(?:(?:20[0-9]{2}[-/.年])?[0-9]{1,2}[-/.月][0-9]{1,2}日?)[ ]*/, '')
      .replace(/^(已发表|已群发|已发送|已发布|草稿)[ ]*/, '')
      .trim()).find(line => line.length >= 2 && line.length <= 200 && !dateLike(line) && !statusLike(line)
        && !/^[0-9][0-9,.]*[ ]*万?$/.test(line) && !/^发表了[ ]*[0-9]+[ ]*次文章$/.test(line)
        && !/^(?:[0-2]?[0-9]):[0-5][0-9](?::[0-5][0-9])?$/.test(line)
        && !/^(全部|文章|图文|置顶|搜索|编辑|预览|数据统计|内容管理|文章管理|互动管理|素材库|已删除|账号设置|公众号内容|公众号后台|关于腾讯|规则中心|腾讯客服|首页|公众号)$/.test(line)
        && !/^(收起|展开|关闭|删除|编辑|复制|预览|更多|查看)$/i.test(line)
        && !/(copyright|all rights reserved|版权所有|关于腾讯|服务协议|规则中心|腾讯客服|侵权投诉|反馈官号|上传日志)/i.test(line)
        ) || '';
    const semanticMetricName = value => {
      const label = String(value || '').toLowerCase();
      if (/阅读原文/.test(label)) return '阅读原文人数';
      if (/阅读|浏览|read|view|eye/.test(label)) return '阅读人数';
      if (/点赞|like|thumb/.test(label)) return '点赞人数';
      if (/分享|转发|share|forward/.test(label)) return '分享人数';
      if (/收藏|favorite|collect/.test(label)) return '收藏人数';
      if (/在看|wow|inread/.test(label)) return '在看人数';
      if (/评论|留言|comment/.test(label)) return '留言人数';
      if (/送达|send/.test(label)) return '送达人数';
      return '';
    };
    const readMetricHints = card => {
      const nodes = [card, ...card.querySelectorAll('[aria-label],[title],[data-stat-name],[data-metric],[data-name],[data-type],[class],use')].filter(visible);
      const found = new Map();
      for (const node of nodes) {
        const className = typeof node.className === 'string' ? node.className : node.className?.baseVal || '';
        const semantics = [node.getAttribute('aria-label'), node.getAttribute('title'), node.getAttribute('data-stat-name'), node.getAttribute('data-metric'), node.getAttribute('data-name'), node.getAttribute('data-type'), className, node.getAttribute('href'), node.getAttribute('xlink:href')].filter(Boolean).join(' ');
        const name = semanticMetricName(semantics);
        if (!name) continue;
        let current = node;
        for (let depth = 0; current && depth < 4 && card.contains(current); depth += 1, current = current.parentElement) {
          const match = clean(current.innerText).match(/^([0-9][0-9,.]*)(万)?$/);
          if (!match) continue;
          const value = Number(match[1].replace(/,/g, '')) * (match[2] ? 10000 : 1);
          if (Number.isFinite(value) && value >= 0) found.set(name + ':' + value, { name, value });
          break;
        }
      }
      return [...found.values()];
    };
    const genericCandidates = [...document.querySelectorAll('div')].filter(visible).slice(0, 2500).map(element => {
      const lines = cleanLines(element.innerText);
      if (!lines.length || lines.length > 30) return null;
      const title = candidateTitle(lines);
      const dateLabels = lines.map(dateToken).filter(Boolean);
      if (dateLabels.length > 1) return null;
      const dateLabel = dateLabels[0] || '';
      const hasStatus = lines.some(line => statusLike(line) || line.split(' ').some(statusLike));
      const links = [...element.querySelectorAll('a[href]')].filter(visible).map(link => ({ text: clean(link.innerText), href: link.href }));
      const rowId = clean(element.getAttribute('data-media-id') || element.getAttribute('data-id') || element.getAttribute('data-row-key') || element.id);
      const hasArticleLink = links.some(link => {
        try {
          const url = new URL(link.href);
          return url.protocol === 'https:' && url.hostname === 'mp.weixin.qq.com' && (url.pathname === '/s' || url.pathname.startsWith('/s/'));
        } catch { return false; }
      });
      const metricHints = readMetricHints(element);
      const draftIdentity = element.hasAttribute('data-media-id');
      if (!title || (!hasArticleLink && !((dateLabel || hasStatus) && metricHints.length) && !draftIdentity)) return null;
      let depth = 0;
      for (let node = element; node && node !== document.body && depth < 100; node = node.parentElement) depth += 1;
      return { element, depth, row: { title, dateLabel, cells: lines, links, rowId, metricHints } };
    }).filter(Boolean);
    const genericByIdentity = new Map();
    const candidateScore = candidate => Math.min(candidate.row.metricHints.length, 10) * 1000 + candidate.depth;
    for (const candidate of genericCandidates) {
      // A list container may contain metrics belonging to several articles.
      if (genericCandidates.some(child => child !== candidate && candidate.element.contains(child.element) && child.row.title !== candidate.row.title)) continue;
      const key = candidate.row.title + '|' + candidate.row.dateLabel;
      const current = genericByIdentity.get(key);
      if (!current || candidateScore(candidate) > candidateScore(current)) {
        genericByIdentity.set(key, candidate);
      }
    }
    const genericCards = [...genericByIdentity.values()].map(({ row }) => ({ headers: [], rows: [row] }));
    const roleRows = [...document.querySelectorAll('[role="row"]')].filter(visible).slice(0, 500).map(row => {
      if (row.closest('[role="grid"],[role="table"],table')) return null;
      const cells = [...row.querySelectorAll('[role="gridcell"],[role="cell"]')].filter(visible).map(cell => clean(cell.innerText));
      const links = [...row.querySelectorAll('a[href]')].filter(visible).map(link => ({ text: clean(link.innerText), href: link.href }));
      const content = cells.length ? cells : cleanLines(row.innerText);
      return { headers: [], rows: [{ cells: content, links, rowId: clean(row.getAttribute('data-id') || row.getAttribute('data-row-key') || row.id) }] };
    }).filter(Boolean).filter(group => {
      const row = group.rows[0];
      return row.cells.some(Boolean) && (row.links.length || row.rowId || /阅读(?:人数|次数)|分享(?:人数|次数)|收藏|点赞|在看/.test(row.cells.join(' ')));
    });
    const headings = [...document.querySelectorAll('h1,h2,[role="heading"]')].filter(visible).map(node => clean(node.innerText)).filter(Boolean).slice(0, 30);
    const bodyText = clean(document.body?.innerText).slice(0, 5000);
    return { title: clean(document.title), headings, url: location.href, capturedAt: new Date().toISOString(), tables: [...tables, ...grids, ...cards, ...genericCards, ...roleRows].slice(0, 500), bodyText };
  })()`;

  const extractionLimit = 10000;
  const maximumAdvances = 120;
  const seenIdentities = new Set();
  const gatheredCandidates = new Map();
  let extracted;
  let pageType = requestedPageType;
  let pageCount = 0;
  let currentPage = 1;
  let capped = false;
  let pendingPageTransitionKey = '';
  const navigationLabels = [];
  let directNavigationAttempted = false;
  let navigationDeadline = Date.now() + 20_000;
  while (pageCount < maximumAdvances) {
    extracted = await contents.executeJavaScript(extractorScript, true);
    let pageKey = syncPageIdentity(extracted);
    if (pendingPageTransitionKey && pageKey === pendingPageTransitionKey) {
      for (let attempt = 0; attempt < 12 && pageKey === pendingPageTransitionKey; attempt += 1) {
        await new Promise(resolveDelay => setTimeout(resolveDelay, 450));
        extracted = await contents.executeJavaScript(extractorScript, true);
        pageKey = syncPageIdentity(extracted);
      }
      if (pageKey === pendingPageTransitionKey) break;
    }
    pendingPageTransitionKey = '';
    const headers = extracted.tables.flatMap(table => table.headers ?? []);
    const inferredPageType = inferWechatPageType({ url: contents.getURL(), title: extracted.title, headings: extracted.headings, tableHeaders: headers });
    const supportedPage = ['published', 'drafts', 'analytics'].includes(inferredPageType);
    const matchesRequestedPage = !requestedPageType || requestedPageType === inferredPageType;
    if ((!supportedPage || !matchesRequestedPage) && pageCount === 0 && Date.now() < navigationDeadline) {
      onProgress({ phase: 'navigating', page: 0, items: 0, days: collectionDays });
      const publicationUrl = (!requestedPageType || requestedPageType === 'published') && wechatPublishedPageUrl(contents.getURL());
      if (!directNavigationAttempted && publicationUrl) {
        directNavigationAttempted = true;
        await waitForWechatPageLoad(contents, { navigationUrl: publicationUrl, timeoutMs: 20_000 });
        navigationDeadline = Date.now() + 20_000;
        const status = await readWechatStatus();
        if (!status.loggedIn) throw new Error('公众号登录会话已失效。请在公众号后台重新扫码登录，再开始采集。');
        continue;
      }
      const navigation = await contents.executeJavaScript(wechatCollectionNavigationScript(requestedPageType || 'published', navigationLabels), true);
      if (navigation?.moved) navigationLabels.push(navigation.label);
      await new Promise(resolveDelay => setTimeout(resolveDelay, 500));
      continue;
    }
    const listHasRows = extracted.tables.some(table => table.rows.length > 0);
    const emptyListVisible = /暂无(?:文章|内容|草稿|数据)|还没有(?:文章|内容|草稿)|没有已发表的内容/.test(extracted.bodyText);
    if (supportedPage && matchesRequestedPage && !listHasRows && !emptyListVisible && pageCount === 0 && Date.now() < navigationDeadline) {
      onProgress({ phase: 'loading_list', page: 0, items: 0, days: collectionDays });
      await new Promise(resolveDelay => setTimeout(resolveDelay, 500));
      continue;
    }
    const pageTypeForView = requestedPageType || inferredPageType;
    if (!supportedPage) {
      const status = await readWechatStatus();
      if (!status.loggedIn) throw new Error('公众号登录会话已失效。请在公众号后台重新扫码登录，再开始采集。');
      throw new Error('公众号文章列表尚未加载成功。请稍后重试，或在公众号后台检查文章列表。');
    }
    if (requestedPageType && inferredPageType && requestedPageType !== inferredPageType) throw new Error(`页面识别为“${inferredPageType}”，与所选“${requestedPageType}”不一致。`);
    currentUrl = contents.getURL();
    pageType = pageType || pageTypeForView;
    if (pageType !== pageTypeForView) throw new Error('翻页后公众号页面类型发生变化，已停止同步。');
    for (const table of extracted.tables) {
      for (const row of table.rows) {
        const link = row.links.find(item => /^https:\/\/(mp\.weixin\.qq\.com\/s\/|mp\.weixin\.qq\.com\/s\?)/.test(item.href));
        const titleIndex = table.headers.findIndex(header => /标题|文章|内容名称/.test(header));
        const dateIndex = table.headers.findIndex(header => /时间|日期/.test(header));
        const title = link?.text || row.title || extractWechatArticleTitle([row.cells[titleIndex], ...row.cells].filter(Boolean));
        if (!isWechatArticleTitle(title)) continue;
        const dateLabel = row.dateLabel || extractWechatDateLabel([dateIndex >= 0 ? row.cells[dateIndex] : '', ...row.cells]);
        const publishedAt = parseWechatArticleDate(dateIndex >= 0 ? row.cells[dateIndex] : '') ?? parseWechatArticleDate(dateLabel);
        const articleUrl = link ? safeWechatArticleUrl(link.href) : '';
        // Arbitrary DOM ids and status text alone are not evidence of an article.
        if (!articleUrl && titleIndex < 0 && !(row.metricHints?.length) && !dateLabel && !(pageTypeForView === 'drafts' && row.rowId)) continue;
        const identity = articleUrl || pageType + '\n' + title + '\n' + (publishedAt ?? dateLabel);
        const metrics = (row.metricHints ?? []).map(metric => ({
          name: inferWechatMetricName(metric.name) || metric.name,
          value: metric.value,
          unit: 'count',
          period: wechatMetricPeriod(pageTypeForView, publishedAt),
          measuredAt: extracted.capturedAt,
        }));
        for (let index = 0; index < Math.min(table.headers.length, row.cells.length); index += 1) {
          const name = table.headers[index].trim();
          if (!/阅读|分享|收藏|点赞|在看|送达|阅读原文/.test(name)) continue;
          const normalized = String(row.cells[index] ?? '').replace(/,/g, '').trim();
          const match = normalized.match(/^([0-9]+(?:[.][0-9]+)?)(\s*万)?$/);
          if (!match) continue;
          metrics.push({ name, value: Number(match[1]) * (match[2] ? 10000 : 1), unit: 'count', period: wechatMetricPeriod(pageTypeForView, publishedAt), measuredAt: extracted.capturedAt });
        }
        const item = {
          externalId: identity.length <= 256 ? identity : createHash('sha256').update(identity).digest('hex'),
          title: title.slice(0, 200),
          author: table.headers.findIndex(header => /作者/.test(header)) >= 0 ? row.cells[table.headers.findIndex(header => /作者/.test(header))] : '',
          summary: table.headers.findIndex(header => /摘要|简介/.test(header)) >= 0 ? row.cells[table.headers.findIndex(header => /摘要|简介/.test(header))] : '',
          url: articleUrl || (pageType === 'drafts' && row.rowId ? 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&media_id=' + encodeURIComponent(row.rowId) : ''),
          publishedAt,
          dateLabel,
          metrics: uniqueWechatMetrics(metrics),
        };
        const existing = gatheredCandidates.get(identity);
        if (!existing || item.metrics.length > existing.metrics.length) gatheredCandidates.set(identity, item);
      }
    }
    const repeatedPage = seenIdentities.has(pageKey);
    seenIdentities.add(pageKey);
    onProgress({ phase: 'reading', page: currentPage, items: gatheredCandidates.size, days: collectionDays });
    if (gatheredCandidates.size >= extractionLimit) { capped = true; break; }
    const advance = await contents.executeJavaScript(WECHAT_LIST_ADVANCE_SCRIPT, true);
    if (!advance?.moved) break;
    if (repeatedPage && advance.kind !== 'scroll' && advance.kind !== 'page') break;
    if (advance.kind === 'page') pendingPageTransitionKey = pageKey;
    currentPage += 1;
    pageCount += 1;
    if (pageCount >= maximumAdvances) capped = true;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 900));
  }

  if (!['published', 'drafts', 'analytics'].includes(pageType)) {
    throw new Error('未识别出公众号文章列表、草稿箱或数据分析页面。请先打开其中一个页面再同步。');
  }
  const allArticles = [...gatheredCandidates.values()];
  const filtered = filterWechatItemsByDays(allArticles, collectionDays, extracted.capturedAt);
  const articles = filtered.items.map(({ dateLabel: _dateLabel, ...article }) => article);
  if (!articles.length) {
    if (allArticles.length) throw new Error(`当前列表共读取到 ${allArticles.length} 条文章，但所选时间范围内为 0 条。`);
    throw new Error('当前页面没有读取到文章卡片。请确认页面已加载，或改用“导入导出文件”。');
  }

  const aggregate = { itemCount: 0, insertedCount: 0, updatedCount: 0, skippedCount: 0, runIds: [] };
  const batchSize = 500;
  for (let offset = 0; offset < articles.length; offset += batchSize) {
    const items = articles.slice(offset, offset + batchSize);
    onProgress({ phase: 'saving', page: currentPage, items: articles.length, saved: offset, days: collectionDays });
    const response = await fetch(`http://127.0.0.1:${apiPort}/api/wechat/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Desktop-Bridge-Token': bridgeToken },
      body: JSON.stringify({
        sourceUrl: redactWechatUrl(currentUrl),
        sourcePageTitle: extracted.title,
        pageType,
        accountId: 'wechat-account',
        capturedAt: extracted.capturedAt,
        items,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `本地同步接口返回 HTTP ${response.status}`);
    for (const field of ['itemCount', 'insertedCount', 'updatedCount', 'skippedCount']) aggregate[field] += result[field] ?? 0;
    aggregate.runIds.push(result.id);
  }
  onProgress({ phase: 'complete', page: currentPage, items: articles.length, saved: articles.length, days: collectionDays });
  return { ...aggregate, id: aggregate.runIds.at(-1), pageCount: currentPage, filteredOutCount: filtered.filteredOutCount, undatedCount: filtered.undatedCount, capped };
}

async function importWechatCsv({ pageType: requestedPageType = '', days = null } = {}) {
  const collectionDays = normalizeCollectionDays(days);
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: '导入公众号后台导出的 CSV',
    properties: ['openFile'],
    filters: [{ name: '公众号导出文件', extensions: ['csv', 'xlsx', 'xls'] }],
  });
  if (selection.canceled || !selection.filePaths[0]) return { canceled: true };
  const filePath = selection.filePaths[0];
  const fileStat = await stat(filePath);
  if (fileStat.size > 10 * 1024 * 1024) throw new Error('CSV 文件不能超过 10 MB');
  const fileBuffer = await readFile(filePath);
  const payload = parseWechatSpreadsheet(fileBuffer, { fileName: filePath, pageType: requestedPageType, days: collectionDays });
  if (!payload.items.length) throw new Error(`文件中没有符合${collectionDays ? `最近 ${collectionDays} 天` : '当前'}范围的文章。`);
  const response = await fetch(`http://127.0.0.1:${apiPort}/api/wechat/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Desktop-Bridge-Token': bridgeToken },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `本地同步接口返回 HTTP ${response.status}`);
  return { ...result, filteredOutCount: payload.filteredOutCount ?? 0, undatedCount: payload.undatedCount ?? 0 };
}

function registerIpc() {
  const assertMainSender = event => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('无效的桌面调用来源');
  };
  ipcMain.handle('desktop:config:get', event => {
    assertMainSender(event);
    return publicDesktopConfig();
  });
  ipcMain.handle('desktop:config:save', async (event, input) => {
    assertMainSender(event);
    return saveDesktopConfig(input);
  });
  ipcMain.handle('desktop:config:import-env', async event => {
    assertMainSender(event);
    return importDesktopEnv();
  });
  ipcMain.handle('wechat:get-status', async event => {
    assertMainSender(event);
    return readWechatDesktopState();
  });
  ipcMain.handle('wechat:open', async event => {
    assertMainSender(event);
    if (!wechatView || wechatView.webContents.isDestroyed()) createWechatView();
    wechatVisible = true;
    applyWechatBounds();
    if (wechatLoadError) {
      wechatLoadError = '';
      void wechatView.webContents.reload();
    } else if (!wechatView.webContents.getURL()) {
      wechatLoadError = '';
      void wechatView.webContents.loadURL(WECHAT_HOME).catch(error => {
        wechatLoadError = error.message || '公众号后台页面加载失败';
        notifyWechatState();
      });
    }
    if (wechatLoginNavigator?.state.status === 'failed') wechatLoginNavigator.reset();
    void notifyWechatState();
    return { opened: true };
  });
  ipcMain.handle('wechat:close', event => {
    assertMainSender(event);
    wechatVisible = false;
    applyWechatBounds();
    notifyWechatState();
    return { closed: true };
  });
  ipcMain.handle('wechat:set-bounds', (event, rect) => {
    assertMainSender(event);
    if (rect === null) {
      requestedBounds = null;
      applyWechatBounds();
      return;
    }
    if (!rect || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key])) || rect.width < 0 || rect.height < 0) {
      throw new Error('无效的公众号视图区域');
    }
    requestedBounds = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, Math.max(0, Math.min(10000, rect[key]))]));
    applyWechatBounds();
  });
  ipcMain.handle('wechat:sign-out', async event => {
    assertMainSender(event);
    wechatLoginNavigator?.stop();
    clearInterval(wechatLoginWatchTimer);
    await wechatSession.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] });
    await wechatSession.clearAuthCache();
    if (wechatView && !wechatView.webContents.isDestroyed()) {
      wechatLoadError = '';
      void wechatView.webContents.loadURL(WECHAT_HOME).catch(error => {
        wechatLoadError = error.message || '公众号后台页面加载失败';
        notifyWechatState();
      });
    }
    initializeWechatLoginNavigation();
    void notifyWechatState();
    return { signedOut: true };
  });
  ipcMain.handle('wechat:open-article', async (event, value) => {
    assertMainSender(event);
    const articleUrl = safeWechatArticleUrl(value);
    if (!articleUrl) throw new Error('文章链接无效或不是微信文章地址');
    await shell.openExternal(articleUrl);
    return { opened: true };
  });
  ipcMain.handle('wechat:sync-current-page', async (event, options) => {
    assertMainSender(event);
    const { pageType = '', days = null } = options ?? {};
    if (pageType !== '' && !['published', 'drafts', 'analytics'].includes(pageType)) throw new Error('不支持的公众号页面类型');
    const collectionDays = normalizeCollectionDays(days);
    if (wechatCollectionActive) throw new Error('公众号采集正在进行，请等待本次完成。');
    wechatCollectionActive = true;
    let collectionContents;
    let previousThrottling;
    try {
      if (wechatLoginNavigator?.inFlight) {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wechat:sync-progress', { phase: 'navigating', page: 0, items: 0, days: collectionDays });
        await wechatLoginNavigator.inFlight;
      }
      if (!wechatView || wechatView.webContents.isDestroyed()) createWechatView();
      collectionContents = wechatView.webContents;
      previousThrottling = collectionContents.getBackgroundThrottling();
      collectionContents.setBackgroundThrottling(false);
      return await syncWechatCurrentPage({ pageType, days: collectionDays, onProgress: progress => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wechat:sync-progress', progress);
      } });
    } finally {
      if (collectionContents && !collectionContents.isDestroyed() && previousThrottling !== undefined) collectionContents.setBackgroundThrottling(previousThrottling);
      wechatCollectionActive = false;
      void notifyWechatState();
    }
  });
  ipcMain.handle('wechat:import-csv', async (event, options) => {
    assertMainSender(event);
    const { pageType = '', days = null } = options ?? {};
    if (pageType !== '' && !['published', 'drafts', 'analytics'].includes(pageType)) throw new Error('不支持的导入内容类型');
    const collectionDays = normalizeCollectionDays(days);
    return importWechatCsv({ pageType, days: collectionDays });
  });
}

function createWechatView() {
  wechatSession = session.fromPartition('persist:wechat-official-backend');
  wechatSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  wechatView = new WebContentsView({
    webPreferences: {
      partition: 'persist:wechat-official-backend',
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  wechatView.setVisible(false);
  wechatView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const blockUntrustedNavigation = (event, url, _inPlace, isMainFrame) => {
    if (isMainFrame && !isAllowedWechatUrl(url)) event.preventDefault();
  };
  wechatView.webContents.on('will-navigate', blockUntrustedNavigation);
  wechatView.webContents.on('will-redirect', blockUntrustedNavigation);
  wechatView.webContents.on('did-start-loading', () => {
    wechatLoadError = '';
    void notifyWechatState();
  });
  wechatView.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    wechatLoadError = String(errorDescription || '公众号后台页面加载失败').slice(0, 180);
    void notifyWechatState();
  });
  wechatView.webContents.on('did-navigate', () => { wechatLoadError = ''; });
  for (const eventName of ['did-start-navigation', 'did-navigate', 'did-navigate-in-page', 'did-stop-loading', 'page-title-updated']) {
    wechatView.webContents.on(eventName, notifyWechatState);
  }
  mainWindow.contentView.addChildView(wechatView);
  applyWechatBounds();
  initializeWechatLoginNavigation();
}

async function createMainWindow(serviceUrl) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#f5f7f5',
    webPreferences: {
      preload: join(app.getAppPath(), 'electron', 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  if (wechatView && !wechatView.webContents.isDestroyed()) mainWindow.contentView.addChildView(wechatView);
  else if (wechatView) { wechatView = null; wechatVisible = false; }
  mainWindow.on('resize', applyWechatBounds);
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const expected = new URL(serviceUrl);
    let next;
    try { next = new URL(url); } catch { event.preventDefault(); return; }
    if (next.origin !== expected.origin && !(isDevelopment && next.origin === new URL(process.env.ELECTRON_RENDERER_URL).origin)) event.preventDefault();
  });
  await mainWindow.loadURL(isDevelopment ? process.env.ELECTRON_RENDERER_URL : serviceUrl);
  mainWindow.show();
  mainWindow.webContents.send('desktop:ready', { platform: process.platform });
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(wechatLoginWatchTimer);
  wechatLoginNavigator?.stop();
  try { wechatView?.webContents.close({ waitForBeforeUnload: false }); } catch {}
  if (apiProcess) {
    const processToStop = apiProcess;
    apiProcess = null;
    await new Promise(resolveExit => {
      const timeout = setTimeout(() => {
        try { processToStop.kill(); } catch {}
        resolveExit();
      }, 2500);
      processToStop.once('exit', () => { clearTimeout(timeout); resolveExit(); });
      try { processToStop.kill(); } catch { clearTimeout(timeout); resolveExit(); }
    });
  }
}

app.whenReady().then(async () => {
  loadAppEnv();
  await loadDesktopConfig();
  registerIpc();
  const serviceUrl = await startLocalApi();
  await createMainWindow(serviceUrl);
  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) await createMainWindow(serviceUrl);
  });
}).catch(error => {
  console.error('Desktop startup failed:', error.message);
  dialog.showErrorBox('稿序启动失败', `${error.message}\n\n请检查桌面配置或重新启动应用。`);
  app.quit();
});

app.on('before-quit', event => {
  if (!shuttingDown) {
    event.preventDefault();
    void shutdown().finally(() => app.quit());
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
