// 公众号文章数据台 API：服务端浏览器采集、查询文章与指标、导出备份、创建公众号草稿和 MCP。
// 写作、选题、发布链路已移除；草稿上传需要公众号 AppID 与 AppSecret。
import express from 'express';
import { shortlist, weights } from './editorial-memory.js';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { store } from './store.js';
import { createLogger } from './app-logger.js';
import { MAX_ITEMS, validateWechatSyncPayload } from './wechat-sync.js';
import { backupDatabase, exportFilename } from './backup.js';
import { listWechatArticles, wechatOverview, dailyTrend, wechatArticleDetail, wechatDump, toEvolutionSnapshot, toArticleCard } from './wechat-data.js';
import { createMcpHttpHandler } from './mcp-http.js';
import { mcpTools } from './mcp-tools.js';
import { WechatPublisher } from './wechat-publisher.js';
import { uploadWechatDraft } from './draft-service.js';
import { approveWechatSubmission, createWechatSubmission, deleteWechatSubmission, getWechatSubmission, listWechatSubmissions, rejectWechatSubmission, reopenWechatSubmission, updateWechatSubmission } from './draft-review.js';
import { WechatBrowserCollector } from './wechat-browser.js';
import { createCollectionScheduler, DEFAULT_COLLECT_DAYS } from './collect-scheduler.js';
import { createDailyCompactionScheduler } from './compaction-scheduler.js';
import { exportMigrationPackage, importMigrationPackage } from './migration.js';
import { loadWechatCredentials, saveWechatCredentials } from './wechat-credentials.js';
import { deleteMedia, listMedia, mediaMarkdown, readMedia, saveMedia, updateMedia } from './article-media.js';
import { createLocalCover, listWechatCovers, removeWechatCover, saveWechatCovers } from './wechat-covers.js';
import { resolveImageBuffer } from './image-source.js';
import { parseWechatSpreadsheet } from './wechat/csv.mjs';
import { hasExistingWechatContent, normalizeCollectionDays, resolveCollectionDays, resolveCollectionLimit } from './wechat/collection.mjs';
import { createUpdateService } from './app-update.js';
import { createAppFrontendService } from './app-frontend.js';
import { buildSkillBundleZip, getSkill, getSkillForAgent, isPublicSkillRequest, listSkills, readSkillFile } from './skills.js';
import {
  createAuthService,
  isPublicAuthPath,
  readSessionToken,
  requestWantsCrossSiteCookie,
  requestWantsSecureCookie,
} from './app-auth.js';
import { dataKeyStatus } from './data-key.js';
import { createArticleEvolutionStore, analyzeWording, isPendingPrediction } from './article-evolution.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use((_request, response, next) => {
  response.set('X-Content-Type-Options', 'nosniff');
  response.set('X-Frame-Options', 'DENY');
  response.set('Referrer-Policy', 'no-referrer');
  next();
});
// 零依赖 CORS 中间件：Android App WebView / 任意跨域客户端访问 /api/* 都能过
//（Web 版同源本来就不受影响；这里只对非同源加头）
app.use((request, response, next) => {
  const origin = request.headers.origin;
  // 只对带 Origin 的请求（即浏览器跨域）加 CORS 头，避免对爬虫/内部请求多此一举
  if (origin) {
    response.set('Access-Control-Allow-Origin', origin);
    response.set('Vary', 'Origin');
    response.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    response.set('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? 'Content-Type, Authorization, X-Requested-With');
    response.set('Access-Control-Expose-Headers', 'Content-Disposition');
    response.set('Access-Control-Allow-Credentials', 'true');
    response.set('Access-Control-Max-Age', '86400');
  }
  if (request.method === 'OPTIONS') {
    // 预检请求：204 No Content + 所有 Allow 头，不走后续路由
    response.status(204).end();
    return;
  }
  next();
});
const logger = createLogger({ store });
const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '..');
const serviceVersion = (() => {
  const injected = String(process.env.APP_VERSION ?? '').trim();
  if (injected) return injected;
  try { return JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version ?? 'unknown'; }
  catch { return 'unknown'; }
})();
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';
const apiBase = `http://127.0.0.1:${port}`;
// PUBLIC_BASE_URL 为空字符串时仍回退到本机地址，避免界面复制出相对路径 `/mcp`。
const publicBase = String(process.env.PUBLIC_BASE_URL || apiBase).replace(/\/$/, '');
const dataDir = resolve(process.env.DATA_DIR ?? 'data');
const appFrontend = createAppFrontendService({ dataDir, logger });
const listCandidates = () => store.getSetting('editorial.candidates', [])
  .filter(c => Date.now() - Date.parse(c.createdAt) < 86400000);
const articleEvolution = createArticleEvolutionStore(dataDir, {
  listCandidates,
  listSubmissions: () => store.evolutionSubmissions(),
  getSubmission: id => store.getWechatSubmission(id),
  listPublishedTitles: () => store.wechatContentRecords({ pageType: 'published' }),
  getPublished: id => {
    const row = store.wechatContentById(id);
    return row?.pageType === 'published' ? toArticleCard(row) : null;
  },
  listPublished: ({ days = 7, limit = 200 } = {}) => listWechatArticles(store, {
    pageType: 'published',
    sort: 'published',
    days,
    limit,
  }),
  // 发布后 24h / 72h 归一化阅读：用采集快照里最接近目标时刻的一条。
  listSnapshots: (id, { windows }) => store.wechatEvolutionSnapshots([id], windows).get(id).map(toEvolutionSnapshot),
  // 批量取快照，避免 GET 进化记忆时逐篇查询。
  listSnapshotsBatch: (ids, { windows }) => {
    const batches = store.wechatEvolutionSnapshots(ids, windows);
    return new Map([...batches].map(([id, list]) => [id, list.map(toEvolutionSnapshot)]));
  },
});
const auth = createAuthService({
  dataDir,
  envPassword: String(process.env.APP_PASSWORD ?? ''),
});
const mcpHandler = createMcpHttpHandler({
  baseUrl: apiBase,
  version: serviceVersion,
  headers: () => auth.internalHeader(),
});
const savedWechatCredentials = loadWechatCredentials(dataDir);
const credentialKeyStatus = dataKeyStatus(dataDir);
if (savedWechatCredentials && credentialKeyStatus.source === 'file') {
  console.log(`公众号 AppSecret 已加密，密钥文件与数据在同一目录（${credentialKeyStatus.file}）。要让数据目录备份无法单独解密，请设置 APP_DATA_KEY 后重新保存凭据。`);
}
let wechatCredentialSource = savedWechatCredentials ? 'settings' : (process.env.WECHAT_APP_ID && process.env.WECHAT_APP_SECRET ? 'env' : '');
const wechatPublisher = new WechatPublisher({
  store,
  ...(savedWechatCredentials ?? {}),
});
const wechatBrowser = new WechatBrowserCollector({
  dataDir,
  listPublications: () => store.wechatContentRecords({ pageType: 'published', accountId: 'wechat-account' }),
  headless: process.env.WECHAT_BROWSER_HEADLESS !== 'false',
  logger,
});
const storedCollectInterval = Number(store.getSetting('wechat.collectIntervalMinutes', 0));
const collectIntervalMinutes = Number.isFinite(storedCollectInterval) && storedCollectInterval > 0
  ? storedCollectInterval
  : Number(process.env.WECHAT_COLLECT_INTERVAL_MINUTES ?? 60);
const collectPageType = ['published', 'drafts', 'analytics'].includes(String(process.env.WECHAT_COLLECT_PAGE_TYPE ?? ''))
  ? String(process.env.WECHAT_COLLECT_PAGE_TYPE)
  : 'published';
const storedCollectDays = store.getSetting('wechat.collectDays', undefined);
// 最近三天按自然日截断，无法覆盖满 72 小时的目标时刻。显式配置仍优先。
const collectDaysEnv = String(process.env.WECHAT_COLLECT_DAYS ?? DEFAULT_COLLECT_DAYS).trim().toLowerCase();
const collectDaysFromEnv = (collectDaysEnv === '' || collectDaysEnv === 'all')
  ? null
  : (Number.isInteger(Number(collectDaysEnv)) && Number(collectDaysEnv) > 0 ? Number(collectDaysEnv) : DEFAULT_COLLECT_DAYS);
const collectDays = (() => {
  if (storedCollectDays === undefined || storedCollectDays === null) return collectDaysFromEnv;
  if (storedCollectDays === 'all' || storedCollectDays === '') return null;
  const days = Number(storedCollectDays);
  return Number.isInteger(days) && days > 0 ? days : collectDaysFromEnv;
})();
const collectLimitEnv = String(process.env.WECHAT_COLLECT_LIMIT ?? '').trim().toLowerCase();
const collectLimit = (collectLimitEnv === '' || collectLimitEnv === 'all')
  ? null
  : (Number.isInteger(Number(collectLimitEnv)) && Number(collectLimitEnv) > 0 ? Number(collectLimitEnv) : null);
const collectScheduler = createCollectionScheduler({
  collector: wechatBrowser,
  save: saveWechatCollection,
  intervalMinutes: collectIntervalMinutes,
  tiered: store.getSetting('wechat.tiered', false) === true,
  tierHistory: store.getSetting('wechat.tierHistory', {}),
  saveTiers: history => store.saveSetting('wechat.tierHistory', history),
  pageType: collectPageType,
  days: collectDays,
  limit: collectLimit,
  resolveOptions: ({ pageType, days, limit }) => {
    const hasExistingContent = hasExistingWechatContent(store, pageType);
    return {
      pageType,
      days: resolveCollectionDays(days, { hasExistingContent }),
      limit: resolveCollectionLimit(limit, { hasExistingContent }),
    };
  },
  logger,
  enabled: collectIntervalMinutes > 0,
  runOnStart: process.env.WECHAT_COLLECT_RUN_ON_START === 'true',
});
// 每天凌晨把采集快照按天折叠成一条，防止按小时采集让快照表无限膨胀。
const compactScheduler = createDailyCompactionScheduler({
  compact: options => store.compactWechatSnapshots({ ...options, frozen: articleEvolution.frozenObservations() }),
  hour: process.env.WECHAT_COMPACT_HOUR ?? 0,
  minute: process.env.WECHAT_COMPACT_MINUTE ?? 10,
  logger,
  enabled: process.env.WECHAT_COMPACT_DISABLED !== '1',
});
const updateService = createUpdateService({
  rootDir,
  store,
  logger,
  currentVersion: serviceVersion,
  canStartUpdate: () => {
    if (wechatBrowser.snapshot?.().collection?.status === 'running' || collectScheduler.status?.().running) {
      return { ok: false, reason: '正在采集公众号数据，请完成后再更新。' };
    }
    return { ok: true };
  },
});

// 投稿 / 封面 import 常带 base64；旧 2mb 会在「长正文 + 封面」时顶满，并被错误处理成不透明 500。
// JSON_BODY_LIMIT 仅供测试缩小上限；生产默认 16mb。
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '16mb' }));

app.get('/api/auth/session', (request, response) => response.json(auth.snapshot(request)));
const clientKeyOf = request => String(request.ip || request.socket?.remoteAddress || 'local');
const sendThrottled = (response, blocked) => {
  const sec = Math.max(1, Math.ceil(
    Number.isFinite(blocked?.retryAfterMs) ? blocked.retryAfterMs / 1000 : Number(blocked?.retryAfterSec ?? 1),
  ));
  const minutes = Math.max(1, Math.ceil(sec / 60));
  response.set('Retry-After', String(sec));
  return response.status(429).json({
    error: blocked?.message || `尝试次数过多，请 ${minutes} 分钟后再试`,
  });
};

app.post('/api/auth/login', (request, response) => {
  try {
    const secure = requestWantsSecureCookie(request, publicBase);
    const crossSite = requestWantsCrossSiteCookie(request, publicBase);
    const sameSite = crossSite ? 'None' : 'Lax';
    const result = auth.login(String(request.body?.password ?? ''), { secure, sameSite, clientKey: clientKeyOf(request) });
    if (result.cookie) response.setHeader('Set-Cookie', result.cookie);
    return response.json({
      ok: true,
      authRequired: result.authRequired,
      authenticated: result.authenticated,
      username: result.username,
      hasPassword: result.hasPassword,
      // Capacitor App 用：Android WebView 默认拒绝第三方 cookie，
      // App 改为 localStorage 存此 token，后续请求带 Authorization: Bearer 头。
      sessionToken: result.token ?? null,
    });
  } catch (error) {
    if (error.code === 'AUTH_THROTTLED') return sendThrottled(response, error);
    const status = error.code === 'AUTH_INVALID' ? 401 : 400;
    return response.status(status).json({ error: error.message || '登录失败' });
  }
});
app.post('/api/auth/logout', (request, response) => {
  const secure = requestWantsSecureCookie(request, publicBase);
  const crossSite = requestWantsCrossSiteCookie(request, publicBase);
  const sameSite = crossSite ? 'None' : 'Lax';
  const result = auth.logout(request, { secure, sameSite });
  if (result.cookie) response.setHeader('Set-Cookie', result.cookie);
  return response.json({
    ok: true,
    authRequired: result.authRequired,
    authenticated: false,
    username: result.username,
    hasPassword: result.hasPassword,
  });
});
app.get('/api/auth/password', (request, response) => {
  if (!auth.isAuthorized(request)) return response.status(401).json({ error: '需要登录' });
  return response.json(auth.snapshot(request));
});
app.put('/api/auth/password', (request, response) => {
  if (!auth.isAuthorized(request)) return response.status(401).json({ error: '需要登录' });
  try {
    const keepToken = readSessionToken(request);
    const status = auth.setPassword(String(request.body?.password ?? ''), {
      currentPassword: String(request.body?.currentPassword ?? ''),
      keepToken,
    });
    // 新设密码且当前还没有会话时，直接签发 Cookie，避免改完密码被踢回登录页。
    if (status.authRequired && !auth.isSessionAuthorized(request)) {
      const secure = requestWantsSecureCookie(request, publicBase);
      const crossSite = requestWantsCrossSiteCookie(request, publicBase);
      const sameSite = crossSite ? 'None' : 'Lax';
      const loggedIn = auth.login(String(request.body?.password ?? ''), { secure, sameSite, throttle: false });
      if (loggedIn.cookie) response.setHeader('Set-Cookie', loggedIn.cookie);
    }
    return response.json({
      ok: true,
      ...auth.snapshot(request),
      mcpNote: status.authRequired
        ? '访问密码已更新。复制 MCP 配置时在弹窗中输入新密码即可。'
        : '已关闭访问密码。',
    });
  } catch (error) {
    const statusCode = error.code === 'AUTH_INVALID' ? 401 : error.code === 'AUTH_WEAK' ? 400 : 400;
    return response.status(statusCode).json({ error: error.message || '保存访问密码失败' });
  }
});

// 访问控制：浏览器走登录页 Cookie；MCP / 脚本仍可用 Basic Auth。
// 不再发送 WWW-Authenticate，避免浏览器每次弹出系统账号框。
// 静态页面放行，由前端展示登录页；Skill 文本公开可读，不含密钥。
app.use((request, response, next) => {
  const path = String(request.path ?? '');
  const isApi = path.startsWith('/api/') || path === '/mcp';
  if (!isApi) return next();
  if (isPublicAuthPath(request) || isPublicSkillRequest(request)) return next();
  if (!auth.snapshot().authRequired) return next();
  if (auth.isAuthorized(request)) return next();
  const clientKey = clientKeyOf(request);
  const already = auth.isThrottled(clientKey);
  if (already) return sendThrottled(response, already);
  if (String(request.get('authorization') ?? '')) {
    const locked = auth.noteFailure(clientKey);
    if (locked) return sendThrottled(response, locked);
  }
  return response.status(401).json({ error: '需要登录', authRequired: true });
});
// 请求日志：记录方法、路径、状态码与耗时；不记录头信息与正文。
app.use((request, response, next) => {
  const startedAt = Date.now();
  response.on('finish', () => {
    if (!String(request.path ?? '').startsWith('/api')) return;
    if (request.path === '/api/logs') return; // 避免看日志本身产生日志
    logger.request({ method: request.method, path: request.path, status: response.statusCode, durationMs: Date.now() - startedAt });
  });
  next();
});

app.get('/api/health', (_request, response) => response.json({
  ok: true,
  service: 'wechat-data-api',
  version: serviceVersion,
  time: new Date().toISOString(),
  mcp: { http: `${publicBase}/mcp`, stdio: join(here, 'mcp-stdio.js') },
  features: { browserCollection: true, draftUpload: true },
}));

// 本机素材库：先上传到软件，审核通过写入草稿时再同步到微信图床。
app.get('/api/media', (_request, response) => response.json({ items: listMedia() }));

app.post('/api/media', express.raw({ type: ['image/png', 'image/jpeg', 'application/octet-stream'], limit: '8mb' }), (request, response) => {
  try {
    if (!Buffer.isBuffer(request.body) || !request.body.length) throw new Error('请上传 PNG 或 JPEG 图片');
    const item = saveMedia(request.body, {
      name: String(request.query.name ?? '图片').slice(0, 100),
      caption: String(request.query.caption ?? '').slice(0, 300),
      source: '软件上传',
    });
    store.addAudit({
      id: randomUUID(),
      action: 'media.uploaded',
      actor: 'workspace-owner',
      targetId: item.id,
      detail: item.name,
      createdAt: item.createdAt,
    });
    return response.status(201).json({ ...item, markdown: mediaMarkdown(item) });
  } catch (error) {
    return response.status(400).json({ error: error.message || '图片上传失败' });
  }
});

// Agent / JSON 客户端：用 base64 或 https URL 导入正文图片。
app.post('/api/media/import', express.json({ limit: '12mb' }), async (request, response) => {
  try {
    const buffer = await resolveImageBuffer({
      imageBase64: request.body?.imageBase64,
      imageUrl: request.body?.imageUrl,
    });
    const item = saveMedia(buffer, {
      name: String(request.body?.name ?? '图片').slice(0, 100),
      caption: String(request.body?.caption ?? '').slice(0, 300),
      source: request.body?.imageUrl ? 'MCP链接导入' : 'MCP上传',
    });
    store.addAudit({
      id: randomUUID(),
      action: 'media.uploaded',
      actor: 'agent',
      targetId: item.id,
      detail: item.name,
      createdAt: item.createdAt,
    });
    return response.status(201).json({ ...item, markdown: mediaMarkdown(item) });
  } catch (error) {
    return response.status(400).json({ error: error.message || '图片导入失败' });
  }
});

// 图片文件按编号读取，不要求登录：手机 App 的 img 无法附带 Bearer。列表、上传和删除仍要登录。
app.get('/api/media/:id/file', (request, response) => {
  try {
    const item = readMedia(request.params.id);
    response.set('Cache-Control', 'public, max-age=31536000, immutable');
    return response.type(item.mime).send(item.buffer);
  } catch {
    return response.status(404).json({ error: '素材不存在' });
  }
});

app.patch('/api/media/:id', (request, response) => {
  try {
    const item = updateMedia(request.params.id, {
      name: request.body?.name,
      caption: request.body?.caption,
    });
    store.addAudit({
      id: randomUUID(),
      action: 'media.updated',
      actor: 'workspace-owner',
      targetId: item.id,
      detail: item.name || item.id,
      createdAt: item.updatedAt || new Date().toISOString(),
    });
    return response.json({ ...item, markdown: mediaMarkdown(item) });
  } catch (error) {
    return response.status(404).json({ error: error.message || '素材不存在' });
  }
});

app.delete('/api/media/:id', (request, response) => {
  try {
    const removed = deleteMedia(request.params.id);
    const covers = listWechatCovers(store).filter(item => item.localId !== removed.id);
    if (covers.length !== listWechatCovers(store).length) saveWechatCovers(store, covers);
    store.addAudit({
      id: randomUUID(),
      action: 'media.deleted',
      actor: 'workspace-owner',
      targetId: removed.id,
      detail: removed.name || removed.id,
      createdAt: new Date().toISOString(),
    });
    return response.json({ ok: true, id: removed.id });
  } catch (error) {
    return response.status(404).json({ error: error.message || '素材不存在' });
  }
});

app.get('/api/logs', (request, response) => {
  const limit = Math.min(1000, Math.max(1, Number.parseInt(request.query.limit, 10) || 200));
  return response.json({
    items: store.logs({
      limit,
      level: String(request.query.level ?? ''),
      query: String(request.query.q ?? '').slice(0, 200),
      before: String(request.query.before ?? ''),
    }),
  });
});
app.delete('/api/logs', (_request, response) => response.json({ removed: store.clearLogs() }));

// 工作区显示名：只影响本机 UI / MCP 账号描述，不改公众号后台，也不参与采集登录。
app.get('/api/settings/account', (_request, response) => {
  const account = store.getSetting('account', { name: '我的公众号', type: '订阅号', profile: '' });
  return response.json({ name: account.name ?? '我的公众号', type: account.type ?? '订阅号', profile: account.profile ?? '' });
});
app.put('/api/settings/account', (request, response) => {
  const current = store.getSetting('account', { name: '我的公众号', type: '订阅号', profile: '' });
  const account = {
    name: String(request.body?.name ?? current.name).trim().slice(0, 80) || current.name,
    type: ['服务号', '订阅号'].includes(request.body?.type) ? request.body.type : current.type,
    profile: String(request.body?.profile ?? current.profile ?? '').slice(0, 500),
  };
  store.saveSetting('account', account);
  store.addAudit({ id: randomUUID(), action: 'account.settings_updated', actor: 'workspace-owner', targetId: 'wechat-account', detail: `${account.name} · ${account.type}`, createdAt: new Date().toISOString() });
  return response.json(account);
});

const credentialStatus = () => ({
  appId: wechatPublisher.appId ?? '',
  appIdHint: wechatPublisher.appId ? `****${String(wechatPublisher.appId).slice(-4)}` : '',
  hasSecret: Boolean(wechatPublisher.appSecret),
  configured: wechatPublisher.configured,
  source: wechatCredentialSource,
});
app.get('/api/settings/wechat-credentials', (_request, response) => response.json(credentialStatus()));
app.post('/api/settings/wechat-credentials', (request, response) => {
  const appId = String(request.body?.appId ?? '').trim();
  const suppliedSecret = String(request.body?.appSecret ?? '').trim();
  const appSecret = suppliedSecret || String(wechatPublisher.appSecret ?? '').trim();
  if (!appId || !appSecret) return response.status(400).json({ error: 'AppID 和 AppSecret 都不能为空' });
  try {
    saveWechatCredentials(dataDir, { appId, appSecret });
    wechatPublisher.setCredentials({ appId, appSecret });
    wechatCredentialSource = 'settings';
    store.addAudit({
      id: randomUUID(),
      action: 'wechat.credentials_updated',
      actor: 'workspace-owner',
      targetId: 'wechat-credentials',
      detail: `AppID ${appId.slice(0, 4)}****${appId.slice(-4)}`,
      createdAt: new Date().toISOString(),
    });
    logger.info('wechat', '公众号接口凭据已保存', `AppID ${appId.slice(0, 4)}****${appId.slice(-4)}`);
    return response.json({ ok: true, ...credentialStatus() });
  } catch (error) {
    return response.status(500).json({ error: error.message || '保存公众号接口凭据失败' });
  }
});

// 总览：文章数、指标汇总、覆盖率、最近采集、账号分布与趋势摘要。
app.get('/api/overview', (request, response) => {
  const days = Math.min(3650, Math.max(1, Number.parseInt(request.query.days, 10) || 30));
  const includeTrend = request.query.includeTrend !== '0';
  return response.json({ ...wechatOverview(store, { days, includeTrend }), account: store.getSetting('account', { name: '我的公众号', type: '订阅号' }) });
});

// 文章列表：服务端排序、筛选与分页，MCP 与网页共用。
app.get('/api/wechat/articles', (request, response) => {
  try {
    return response.json(listWechatArticles(store, {
      query: String(request.query.q ?? request.query.keyword ?? ''),
      pageType: String(request.query.pageType ?? ''),
      accountId: String(request.query.accountId ?? ''),
      sort: String(request.query.sort ?? 'captured'),
      minReads: Number(request.query.minReads ?? 0),
      requireReads: request.query.requireReads === '1',
      incomplete: request.query.incomplete === '1',
      limit: Number(request.query.limit ?? 20),
      offset: Number(request.query.offset ?? 0),
      days: Number(request.query.days ?? 0),
    }));
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});

app.get('/api/wechat/articles/:id', (request, response) => {
  const limit = Math.min(200, Math.max(1, Number.parseInt(request.query.historyLimit, 10) || 60));
  const detail = wechatArticleDetail(store, request.params.id, { snapshotLimit: limit });
  if (!detail) return response.status(404).json({ error: '文章不存在或尚未采集' });
  return response.json(detail);
});

app.get('/api/wechat/daily', (_request, response) => response.json(store.wechatDailyAnalytics()));
app.get('/api/wechat/trend', (request, response) => {
  const days = Math.min(3650, Math.max(0, Number.parseInt(request.query.days, 10) || 0));
  return response.json(dailyTrend(store, {
    days,
    startDate: String(request.query.startDate ?? '').slice(0, 10),
    endDate: String(request.query.endDate ?? '').slice(0, 10),
    metric: String(request.query.metric ?? 'reads'),
  }));
});

// 兼容旧版分析组件：返回带原始 metrics 的记录，供趋势卡片自行汇总。
app.get('/api/wechat/content', (request, response) => {
  const limit = Math.min(500, Math.max(1, Number.parseInt(request.query.limit, 10) || 100));
  const items = store.wechatContents({
    accountId: String(request.query.accountId ?? ''),
    pageType: String(request.query.pageType ?? ''),
    query: String(request.query.q ?? ''),
    limit,
  });
  return response.json({ items, total: items.length, limit });
});
app.get('/api/wechat/content/:id/snapshots', (request, response) => {
  const limit = Math.min(500, Math.max(1, Number.parseInt(request.query.limit, 10) || 100));
  return response.json(store.wechatContentSnapshots(request.params.id, { limit }));
});
app.get('/api/wechat/sync-runs', (request, response) => {
  const limit = Math.min(200, Math.max(1, Number.parseInt(request.query.limit, 10) || 50));
  return response.json(store.wechatSyncRuns({ limit }));
});

// 公众号草稿：只创建草稿，不发布。凭据来自设置页或环境变量。
app.get('/api/wechat/publisher', (_request, response) => response.json({
  configured: wechatPublisher.configured,
  ready: wechatPublisher.ready,
  appIdHint: wechatPublisher.appId ? `****${String(wechatPublisher.appId).slice(-4)}` : '',
  credentialSource: wechatCredentialSource,
  thumbMediaIdConfigured: Boolean(wechatPublisher.thumbMediaId),
  thumbMediaId: wechatPublisher.thumbMediaId || '',
  defaultMediaId: wechatPublisher.thumbMediaId || '',
  covers: listWechatCovers(store),
  drafts: store.wechatDrafts({ limit: 50 }),
}));

app.get('/api/wechat/covers', (_request, response) => response.json({
  items: listWechatCovers(store),
  defaultMediaId: wechatPublisher.thumbMediaId || '',
  configured: wechatPublisher.configured,
  ready: wechatPublisher.ready,
}));

app.post('/api/wechat/cover', express.raw({ type: ['image/png', 'image/jpeg', 'application/octet-stream'], limit: '8mb' }), async (request, response) => {
  try {
    const result = await createLocalCover({
      store,
      publisher: wechatPublisher,
      buffer: request.body,
      name: String(request.query.name ?? '').slice(0, 100),
    });
    store.addAudit({
      id: randomUUID(),
      action: 'wechat.cover_uploaded',
      actor: 'workspace-owner',
      targetId: result.cover.mediaId || result.cover.localId,
      detail: `${result.cover.name}${result.syncError ? ` · 微信同步待写入草稿时重试：${result.syncError}` : ''}`,
      createdAt: result.cover.createdAt,
    });
    return response.status(201).json({
      ...result.cover,
      mediaId: result.cover.mediaId || result.cover.localId,
      warning: result.syncError ? `已保存到本软件；写入草稿时再同步微信：${result.syncError}` : '',
    });
  } catch (error) {
    return response.status(400).json({ error: error.message || '封面上传失败' });
  }
});

// Agent / JSON 客户端：用 base64 或 https URL 导入封面，并进入封面库。
app.post('/api/wechat/covers/import', express.json({ limit: '12mb' }), async (request, response) => {
  try {
    const buffer = await resolveImageBuffer({
      imageBase64: request.body?.imageBase64,
      imageUrl: request.body?.imageUrl,
    });
    const result = await createLocalCover({
      store,
      publisher: wechatPublisher,
      buffer,
      name: String(request.body?.name ?? '封面').slice(0, 100),
    });
    store.addAudit({
      id: randomUUID(),
      action: 'wechat.cover_uploaded',
      actor: 'agent',
      targetId: result.cover.mediaId || result.cover.localId,
      detail: `${result.cover.name}${result.syncError ? ` · 微信同步待写入草稿时重试：${result.syncError}` : ''}`,
      createdAt: result.cover.createdAt,
    });
    return response.status(201).json({
      ...result.cover,
      coverId: result.cover.id,
      mediaId: result.cover.mediaId || result.cover.localId,
      warning: result.syncError ? `已保存到本软件；写入草稿时再同步微信：${result.syncError}` : '',
    });
  } catch (error) {
    return response.status(400).json({ error: error.message || '封面导入失败' });
  }
});

app.delete('/api/wechat/covers/:id', (request, response) => {
  try {
    const covers = removeWechatCover(store, request.params.id);
    const removedDefault = wechatPublisher.thumbMediaId && !covers.some(item => item.mediaId === wechatPublisher.thumbMediaId);
    if (removedDefault) {
      const nextDefault = covers.find(item => item.mediaId)?.mediaId || '';
      wechatPublisher.thumbMediaId = nextDefault;
      store.saveSetting('wechat.thumbMediaId', nextDefault);
    }
    return response.json({ ok: true, items: covers, defaultMediaId: wechatPublisher.thumbMediaId || '' });
  } catch (error) {
    return response.status(404).json({ error: error.message || '封面不存在' });
  }
});

app.put('/api/wechat/covers/default', (request, response) => {
  try {
    const key = String(request.body?.id ?? request.body?.mediaId ?? request.body?.localId ?? '').trim();
    const cover = listWechatCovers(store).find(item => item.id === key || item.mediaId === key || item.localId === key);
    if (!cover) throw new Error('封面不存在');
    if (cover.mediaId) {
      wechatPublisher.thumbMediaId = cover.mediaId;
      store.saveSetting('wechat.thumbMediaId', cover.mediaId);
    } else if (cover.localId) {
      // 本机封面：先记成本地默认引用，真正 media_id 在写入草稿时生成。
      store.saveSetting('wechat.thumbMediaId', cover.localId);
      wechatPublisher.thumbMediaId = cover.localId;
    } else {
      throw new Error('这张封面没有可用的素材引用');
    }
    return response.json({ ok: true, defaultMediaId: wechatPublisher.thumbMediaId, cover });
  } catch (error) {
    return response.status(400).json({ error: error.message || '设置默认封面失败' });
  }
});

// 投稿和迁移已在各自的存储中完成。决策同步失败不能让客户端重复投稿，下次采集或重启会重试。
function refreshDecisions(trigger) {
  try { articleEvolution.syncDecisions(trigger); }
  catch (error) { logger.warn('wechat','决策更新未完成，下一轮重新核对',error.message || String(error)); }
}

// 写稿近作记忆：落在 DATA_DIR/article-evolution，供 MCP / 换机复用。
app.get('/api/wechat/evolution/events', (request, response) => {
  response.status(200);
  response.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders?.();
  response.write(': connected\n\n');
  const write = chunk => {
    if (response.destroyed || response.writableEnded) return false;
    response.write(chunk);
    return true;
  };
  const unsubscribe = articleEvolution.subscribe(event => {
    write(`data: ${JSON.stringify({ type: 'changed', ...event })}\n\n`);
  });
  const heartbeat = setInterval(() => write(': ping\n\n'), 20_000);
  heartbeat.unref?.();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };
  request.on('close', close);
  response.on('close', close);
  response.on('error', close);
});

app.get('/api/wechat/evolution', (request, response) => {
  const { days, basis, topic } = request.query;
  let memory;
  try { memory = articleEvolution.getMemory({ days, basis, topic: String(topic || '').slice(0, 60) }); }
  catch (error) {
    if (error.code !== 'INVALID_EVOLUTION') throw error;
    return response.status(400).json({ error: error.message, code: error.code });
  }
  // 历史结构试验仍可查阅，默认写稿建议只突出选题与标题。
  const primary = s => ['topic','titleStyle'].includes(s.dimension);
  memory.advice.suggestions = memory.advice.suggestions.filter(primary);
  memory.advice.revisit = memory.advice.revisit.filter(primary);
  const scope = collectScheduler.status().days;
  if (scope && scope < 4) memory.cohorts.collectionWarning += `采集范围为最近 ${scope} 个自然日，可能覆盖不到 72 小时。`;
  if (request.query.view === 'brief') return response.json({ advice: memory.advice, predictionSummary: memory.predictionSummary,
    standingRules: memory.standingRules.filter(rule => rule.applicable),
    reviewRules: memory.standingRules.filter(rule => rule.status === 'review' && !rule.outOfScope).map(({ id, text, topic, reviewReason }) => ({ id, text, topic, reviewReason })),
    windows: memory.cohorts.windows, days: memory.cohorts.days, requestedDays: memory.cohorts.requestedDays, basis: memory.cohorts.basis,
    basisCount: memory.cohorts.basisCount, baseline: memory.cohorts.dimensions.topic.baseline, incompleteList: memory.cohorts.incompleteList,
    truncated: memory.cohorts.truncated, limitReached: memory.cohorts.limitReached, incompleteBases: memory.cohorts.incompleteBases,
    collectionWarning: memory.cohorts.collectionWarning,
    skippedRecords: memory.skippedRecords,
    bindingIssues: memory.predictions.filter(p => p.evaluation.invalidBinding).map(p => ({ id: p.id, reason: p.evaluation.reason })),
    conditionIssues: memory.predictions.filter(p => p.basis && p.evaluation.blocker === 'condition')
      .map(p => ({ id: p.id, basis: p.basis, reason: p.evaluation.reason })),
    observationIssues: memory.predictions.filter(p => p.evaluation.observationConflict)
      .map(p => ({ id: p.id, articleId: p.targetArticleId, basis: p.basis, reason: p.evaluation.reason })),
    tasks: memory.predictions.filter(isPendingPrediction)
      .map(p => ({ id: p.id, taskId: p.submission?.taskId ?? p.taskId, claim: p.claim, submission: p.submission, evaluation: p.evaluation })) });
  return response.json(memory);
});
// 热点由写稿 Agent 在本地核对，这里只接收本次选题依据。
const editorialMemory = () => articleEvolution.getMemory({ days:30, basis:'24h', editorial:true }).editorial;
app.get('/api/wechat/evolution/editorial', (_request,response) => {
  return response.json({ weights, candidates:listCandidates(), ...editorialMemory() });
});
app.post('/api/wechat/evolution/editorial/candidates', (request,response) => {
  try {
    const candidates = shortlist(request.body, editorialMemory().samples);
    const existing = listCandidates();
    store.saveSetting('editorial.candidates', [...candidates,...existing].slice(0,100));
    return response.status(201).json({ candidates, weights });
  } catch(error) {
    if (error.code !== 'INVALID_DRAFT') throw error;
    return response.status(400).json({ error:error.message, code:error.code });
  }
});
app.get('/api/wechat/evolution/reviews/:id', (request, response) => {
  const review = articleEvolution.review(request.params.id);
  return review ? response.json(review) : response.status(404).json({ error: '没有这份复盘' });
});
app.get('/api/wechat/evolution/articles/:id', (request, response) => {
  const profile = articleEvolution.articleProfile(request.params.id);
  return profile ? response.json(profile) : response.status(404).json({ error: '没有这篇文章的记忆' });
});
app.get('/api/wechat/evolution/predictions/:id/changes', (request, response) => {
  return response.json({ changes: articleEvolution.predictionChanges(request.params.id) });
});

app.put('/api/wechat/evolution/published-recent', (request, response) => {
  try {
    const publishedRecent = articleEvolution.savePublishedRecent(request.body ?? {},true);
    return response.json({ ok: true, publishedRecent });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

app.put('/api/wechat/evolution/latest-analysis', (request, response) => {
  try {
    const markdown = request.body?.markdown ?? request.body?.latestAnalysis ?? '';
    const result = articleEvolution.saveLatestAnalysis(markdown, { requireReview: true, days: request.body?.days, basis: request.body?.basis });
    return response.json({ ok: true, ...result });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

app.post('/api/wechat/evolution/log', (request, response) => {
  try {
    const markdown = request.body?.markdown ?? request.body?.logEntry ?? '';
    const result = articleEvolution.appendEvolutionLog(markdown);
    return response.json({ ok: true, ...result });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

app.put('/api/wechat/evolution/analysis', (request, response) => {
  try {
    const result = articleEvolution.saveAnalysisBundle({
      days: request.body?.days, basis: request.body?.basis, topic: request.body?.topic,
      latestAnalysis: request.body?.latestAnalysis ?? request.body?.markdown ?? '',
      logEntry: request.body?.logEntry ?? '',
      points: request.body?.points,
      apply: request.body?.apply ?? '',
      hypotheses: request.body?.hypotheses,
      decisionFeedback: request.body?.decisionFeedback,
    });
    return response.json({ ok: true, ...result });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

app.post('/api/wechat/evolution/standing-rules', (request, response) => {
  try {
    const { result: rule, memory } = articleEvolution.withMemory.addStandingRule(request.body ?? {});
    return response.status(201).json({ ok: true, rule, standingRules: memory.standingRules, memory });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

app.patch('/api/wechat/evolution/standing-rules/:id', (request, response) => {
  try {
    const { result: rule, memory } = articleEvolution.withMemory.updateStandingRule(request.params.id, request.body ?? {}, request.body?.actor);
    return response.json({ ok: true, rule, standingRules: memory.standingRules, memory });
  } catch (error) {
    const status = error.code === 'STANDING_RULE_NOT_FOUND' ? 404 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

app.delete('/api/wechat/evolution/standing-rules/:id', (request, response) => {
  try {
    const { result, memory } = articleEvolution.withMemory.deleteStandingRule(request.params.id, request.body?.actor);
    return response.json({ ok: true, ...result, standingRules: memory.standingRules, memory });
  } catch (error) {
    const status = error.code === 'STANDING_RULE_NOT_FOUND' ? 404 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

app.get('/api/wechat/evolution/decisions/:id/history', (request,response) => {
  return response.json({ versions:articleEvolution.decisionHistory(request.params.id) });
});
app.post('/api/wechat/evolution/decisions/:id/review', (request,response) => {
  try {
    const result = articleEvolution.actOnDecision(request.params.id,request.body ?? {});
    return response.json({ ok:true, ...result });
  } catch (error) {
    return response.status(error.code === 'DECISION_CHANGED' ? 409 : 400).json({ error:error.message,code:error.code ?? '' });
  }
});

// 撤回旧规则提议，保留历史和已经由人确认的规则。
app.post('/api/wechat/evolution/decisions/:id/override', (request, response) => {
  try {
    const result = articleEvolution.overrideDecision(request.params.id, request.body?.actor ?? 'human');
    return response.json({ ok: true, ...result });
  } catch (error) {
    const status = error.code === 'DECISION_NOT_FOUND' ? 404 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

// 结构化特征：手写纠正 note 解析，或由 Agent 批量写入。
app.put('/api/wechat/evolution/features', (request, response) => {
  try {
    const { result: features, memory } = articleEvolution.withMemory.saveArticleFeatures(
      request.body?.items ?? request.body?.features, request.body?.actor === 'agent' ? 'agent' : 'manual');
    return response.json({ ok: true, features, memory });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

// 假设台账：按 id 或同维度同 claim 合并。
app.put('/api/wechat/evolution/hypotheses', (request, response) => {
  try {
    // 回带 cohortEvidence：前端整表替换后仍能展示 AI 研判。
    const { memory } = articleEvolution.withMemory.saveHypotheses(request.body?.hypotheses ?? request.body?.items);
    return response.json({ ok: true, hypotheses: memory.hypotheses, aiSuggestions: memory.aiSuggestions, memory });
  } catch (error) {
    const status = error.code === 'HYPOTHESIS_NOT_FOUND' ? 404 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

app.delete('/api/wechat/evolution/hypotheses/:id', (request, response) => {
  try {
    const { result, memory } = articleEvolution.withMemory.deleteHypothesis(request.params.id);
    return response.json({ ok: true, ...result, memory });
  } catch (error) {
    const status = error.code === 'HYPOTHESIS_NOT_FOUND' ? 404 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

// 写前预测：写稿前登记，发布后按指定文章和观测时点复核。
app.put('/api/wechat/evolution/predictions', (request, response) => {
  try {
    const { result: predictions, memory } = articleEvolution.withMemory.savePredictions(
      request.body?.predictions ?? request.body?.items, request.body?.actor === 'agent' ? 'agent' : 'human');
    return response.json({ ok: true, predictions, memory });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

app.post('/api/wechat/evolution/predictions/:id/resolve', (request, response) => {
  try {
    const { result: prediction, memory } = articleEvolution.withMemory.resolvePrediction(request.params.id, request.body?.status, request.body?.reason);
    return response.json({ ok: true, prediction, memory });
  } catch (error) {
    const status = error.code === 'PREDICTION_NOT_FOUND' ? 404 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

app.delete('/api/wechat/evolution/predictions/:id', (request, response) => {
  try {
    const { result, memory } = articleEvolution.withMemory.deletePrediction(request.params.id, request.body?.reason);
    return response.json({ ok: true, ...result, memory });
  } catch (error) {
    const status = error.code === 'PREDICTION_NOT_FOUND' ? 404 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

// 去 AI 味量化：纯统计，供 Agent 提交前自检，也供进化页展示。
app.post('/api/wechat/evolution/wording-check', (request, response) => {
  try {
    return response.json({ ok: true, ...analyzeWording(request.body?.text ?? request.body?.content ?? '') });
  } catch (error) {
    return response.status(400).json({ error: error.message, code: error.code ?? '' });
  }
});

// MCP 投稿先进入本地待审核队列；用户通过后才写公众号草稿箱。
app.get('/api/wechat/submissions', (request, response) => {
  const status = ['pending', 'uploaded', 'rejected'].includes(String(request.query.status ?? '')) ? String(request.query.status) : '';
  const limit = Math.min(200, Math.max(1, Number.parseInt(request.query.limit, 10) || 100));
  return response.json({
    ...listWechatSubmissions({ store, status, limit }),
    configured: wechatPublisher.configured,
    ready: wechatPublisher.ready,
  });
});

app.get('/api/wechat/submissions/:id', (request, response) => {
  try {
    return response.json(getWechatSubmission({ store, id: request.params.id }));
  } catch (error) {
    return response.status(404).json({ error: error.message, code: error.code ?? '' });
  }
});

app.post('/api/wechat/submissions', (request, response) => {
  const input = request.body?.article && typeof request.body.article === 'object' ? request.body.article : request.body;
  try {
    const submission = createWechatSubmission({
      store,
      input,
      evolution: articleEvolution.submissionContext({ ...request.body, ...input }),
      source: String(request.body?.source ?? 'mcp') === 'page' ? 'page' : 'mcp',
      actor: 'agent',
    });
    if (submission.evolution) refreshDecisions('submission');
    logger.info('wechat', '公众号文章已提交待审核', `${submission.article.title} · ${submission.id}`);
    return response.status(201).json({
      submissionId: submission.id,
      status: submission.status,
      reviewUrl: `${publicBase}/#review`,
      warnings: submission.warnings,
      submission,
    });
  } catch (error) {
    const status = error.code === 'INVALID_DRAFT' ? 400 : 500;
    return response.status(status).json({ error: error.message, errcode: error.errcode ?? null, action: error.action ?? '' });
  }
});

app.patch('/api/wechat/submissions/:id', (request, response) => {
  try {
    const actor = String(request.body?.source ?? '') === 'mcp' ? 'agent' : 'workspace-owner';
    const submission = updateWechatSubmission({ store, id: request.params.id, input: request.body ?? {}, actor });
    if (submission.evolution) refreshDecisions('edit');
    logger.info('wechat', '待审核文章已修改', `${submission.article.title} · ${submission.id}`);
    return response.json({ submission });
  } catch (error) {
    const status = error.code === 'SUBMISSION_NOT_FOUND' ? 404
      : ['SUBMISSION_ALREADY_UPLOADED', 'SUBMISSION_REJECTED', 'SUBMISSION_BUSY', 'SUBMISSION_CHANGED'].includes(error.code) ? 409
        : error.code === 'INVALID_DRAFT' ? 400
          : 500;
    return response.status(status).json({ error: error.message, code: error.code ?? '', errcode: error.errcode ?? null, action: error.action ?? '' });
  }
});

app.delete('/api/wechat/submissions/:id', async (request, response) => {
  try {
    const actor = String(request.query.source ?? '') === 'mcp' ? 'agent' : 'workspace-owner';
    const result = await deleteWechatSubmission({ store, publisher: wechatPublisher, id: request.params.id, actor });
    refreshDecisions('delete');
    logger.info('wechat', '待审核文章已删除', `${result.title} · ${result.id}${result.draftDeleted ? ' · 已删微信草稿' : ''}`);
    return response.json(result);
  } catch (error) {
    const status = error.code === 'SUBMISSION_NOT_FOUND' ? 404
      : error.code === 'SUBMISSION_BUSY' ? 409
        : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '', action: error.action ?? '' });
  }
});

app.post('/api/wechat/submissions/:id/approve', async (request, response) => {
  try {
    const result = await approveWechatSubmission({ store, publisher: wechatPublisher, id: request.params.id, expectedUpdatedAt: request.body?.expectedUpdatedAt, actor: 'workspace-owner' });
    refreshDecisions('approve');
    logger.info('wechat', result.alreadyUploaded ? '待审核文章已在草稿箱' : '待审核文章已通过并入草稿箱', `${result.submission.article.title} · ${result.submission.mediaId}`);
    return response.json(result);
  } catch (error) {
    const status = error.code === 'SUBMISSION_NOT_FOUND' ? 404
      : ['SUBMISSION_BUSY', 'SUBMISSION_REJECTED', 'SUBMISSION_CHANGED'].includes(error.code) ? 409
        : error.code === 'WECHAT_NOT_CONFIGURED' || error.code === 'WECHAT_NOT_READY' || error.code === 'COVER_REQUIRED' ? 400
          : 502;
    return response.status(status).json({ error: error.message, errcode: error.errcode ?? null, action: error.action ?? '' });
  }
});

app.post('/api/wechat/submissions/:id/reopen', async (request, response) => {
  try {
    const result = await reopenWechatSubmission({ store, publisher: wechatPublisher, id: request.params.id, actor: 'workspace-owner' });
    refreshDecisions('reopen');
    logger.info('wechat', '投稿已退回待审核', `${result.submission.article.title} · ${result.submission.id}`);
    return response.json(result);
  } catch (error) {
    const status = error.code === 'SUBMISSION_NOT_FOUND' ? 404 : error.code === 'SUBMISSION_BUSY' ? 409 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

app.post('/api/wechat/submissions/:id/reject', (request, response) => {
  try {
    const submission = rejectWechatSubmission({ store, id: request.params.id, note: request.body?.note ?? '', actor: 'workspace-owner' });
    refreshDecisions('reject');
    logger.info('wechat', '待审核文章已拒绝', submission.article.title);
    return response.json({ submission });
  } catch (error) {
    const status = error.code === 'SUBMISSION_NOT_FOUND' ? 404 : error.code === 'SUBMISSION_ALREADY_UPLOADED' || error.code === 'SUBMISSION_BUSY' ? 409 : 400;
    return response.status(status).json({ error: error.message, code: error.code ?? '' });
  }
});

app.get('/api/wechat/drafts', (_request, response) => response.json({
  items: store.wechatDrafts({ limit: 100 }),
  configured: wechatPublisher.configured,
  ready: wechatPublisher.ready,
}));

app.post('/api/wechat/drafts', async (request, response) => {
  const input = request.body?.article && typeof request.body.article === 'object' ? request.body.article : request.body;
  try {
    const result = await uploadWechatDraft({ publisher: wechatPublisher, store, input, actor: 'workspace-owner' });
    logger.info('wechat', '公众号草稿已上传', `${result.draft.title} · ${result.mediaId}`);
    return response.status(201).json(result);
  } catch (error) {
    const status = error.code === 'INVALID_DRAFT' ? 400 : error.code === 'WECHAT_NOT_CONFIGURED' ? 400 : 502;
    return response.status(status).json({ error: error.message, errcode: error.errcode ?? null, action: error.action ?? '' });
  }
});

app.delete('/api/wechat/drafts/:mediaId', async (request, response) => {
  if (!wechatPublisher.configured) return response.status(400).json({ error: '公众号接口未配置，无法删除草稿；请在设置页保存 AppID 和 AppSecret' });
  const mediaId = String(request.params.mediaId ?? '').trim();
  if (!mediaId) return response.status(400).json({ error: '缺少草稿 media_id' });
  try {
    await wechatPublisher.execute('deleteDraft', { mediaId });
  } catch (error) {
    return response.status(502).json({ error: error.message });
  }
  store.markWechatDraftDeleted(mediaId);
  store.addAudit({ id: randomUUID(), action: 'wechat.draft_deleted', actor: 'workspace-owner', targetId: mediaId, detail: '公众号草稿已删除', createdAt: new Date().toISOString() });
  return response.json({ ok: true, mediaId });
});

function saveWechatCollection(payload, { browser = true } = {}) {
  // 分批校验，整次采集只开一个写事务。跨批次重复项也只占一个快照。
  let collection;
  for (let offset = 0; offset < payload.items.length; offset += MAX_ITEMS) {
    const normalized = validateWechatSyncPayload({
      sourceUrl: payload.sourceUrl,
      sourcePageTitle: payload.sourcePageTitle,
      pageType: payload.pageType,
      accountId: payload.accountId,
      capturedAt: payload.capturedAt,
      items: payload.items.slice(offset, offset + MAX_ITEMS),
    });
    if (collection) collection.items.push(...normalized.items);
    else collection = normalized;
  }
  const aggregate = { itemCount: 0, insertedCount: 0, updatedCount: 0, skippedCount: 0, runIds: [], changes: [] };
  if (collection) {
    const run = store.saveWechatSync(collection, randomUUID(), { audit: true, browser, capped: payload.safetyLimit, stalled: payload.stalled, analysisTotal: payload.analysisTotal });
    Object.assign(aggregate, { status: run.status, coverage: run.coverage, analysisTotal: run.analysisTotal, stalled: run.stalled, recoveredDates: run.recoveredDates, undatedCount: run.undatedCount });
    for (const key of ['itemCount', 'insertedCount', 'updatedCount', 'skippedCount', 'changes']) aggregate[key] = run[key];
    aggregate.runIds.push(run.id);
  }
  logger.info('wechat', '公众号数据已保存', `${aggregate.itemCount} 条 · 新增 ${aggregate.insertedCount} · 更新 ${aggregate.updatedCount}`);
  // 采集落库后刷新进化记忆近作快照指标，避免 Agent / 页面仍读到旧数
  try {
    const refreshed = articleEvolution.refreshPublishedFromLive({ days: 7 });
    if (refreshed) logger.info('wechat', '近作快照已按最新采集刷新', `${refreshed.items?.length ?? 0} 篇`);
  } catch (error) {
    logger.warn('wechat', '近作快照刷新失败', error.message || String(error));
  }
  return { ...aggregate, id: aggregate.runIds.at(-1), pageCount: payload.pageCount, filteredOutCount: payload.filteredOutCount, undatedCount: aggregate.undatedCount ?? payload.undatedCount, capped: payload.capped };
}

app.get('/api/wechat/browser/status', async (request, response) => {
  const ensure = ['1', 'true', 'yes'].includes(String(request.query.ensure ?? '').toLowerCase());
  try {
    // ensure=1：若后台未打开则启动持久化会话并探测登录态（复用 DATA_DIR 里的扫码结果）。
    // 普通轮询不加 ensure，避免每次请求都反复 goto。
    const state = ensure && !wechatBrowser.open
      ? await wechatBrowser.openPage()
      : await wechatBrowser.refreshStatus();
    return response.json({ ...state, automation: collectScheduler.status() });
  } catch (error) {
    const status = ensure ? 502 : 500;
    return response.status(status).json({ error: error.message || '读取公众号浏览器状态失败', action: error.action ?? '' });
  }
});

app.get('/api/wechat/collect/schedule', (_request, response) => response.json({ ...collectScheduler.status(), compaction: compactScheduler.status() }));
app.put('/api/wechat/collect/schedule', (request, response) => {
  const raw = Number(request.body?.intervalMinutes);
  if (!Number.isFinite(raw) || raw < 5 || raw > 10080) {
    return response.status(400).json({ error: '采集间隔需在 5 分钟到 7 天之间' });
  }
  const intervalMinutes = Math.round(raw);
  let nextDays;
  try {
    if (Object.prototype.hasOwnProperty.call(request.body || {}, 'days')) {
      nextDays = normalizeCollectionDays(request.body.days);
    }
  } catch (error) {
    return response.status(400).json({ error: error.message || '采集天数无效' });
  }
  try {
    if (typeof request.body?.tiered === 'boolean') {
      store.saveSetting('wechat.tiered', request.body.tiered);
      collectScheduler.setScope({ tiered: request.body.tiered });
    }
    store.saveSetting('wechat.collectIntervalMinutes', intervalMinutes);
    if (nextDays !== undefined) {
      store.saveSetting('wechat.collectDays', nextDays === null ? 'all' : nextDays);
      collectScheduler.setScope({ days: nextDays });
    }
    collectScheduler.setIntervalMinutes(intervalMinutes);
    const status = collectScheduler.start();
    const daysLabel = status.days == null ? '全部历史' : `最近 ${status.days} 天`;
    store.addAudit({
      id: randomUUID(),
      action: 'wechat.collect_schedule_updated',
      actor: 'workspace-owner',
      targetId: 'wechat-collect-schedule',
      detail: `每 ${intervalMinutes} 分钟 · ${daysLabel}`,
      createdAt: new Date().toISOString(),
    });
    logger.info('wechat', '定时采集已更新', `每 ${intervalMinutes} 分钟 · ${daysLabel}`);
    return response.json(status);
  } catch (error) {
    return response.status(500).json({ error: error.message || '保存定时采集间隔失败' });
  }
});

app.post('/api/wechat/browser/open', async (_request, response) => {
  try {
    return response.json(await wechatBrowser.openPage());
  } catch (error) {
    return response.status(502).json({ error: error.message || '公众号后台打开失败', action: error.action ?? '' });
  }
});

app.post('/api/wechat/browser/reload', async (_request, response) => {
  try {
    return response.json(await wechatBrowser.reloadPage());
  } catch (error) {
    return response.status(409).json({ error: error.message || '刷新二维码失败' });
  }
});

app.post('/api/wechat/browser/close', async (_request, response) => {
  try {
    return response.json(await wechatBrowser.close());
  } catch (error) {
    return response.status(409).json({ error: error.message || '公众号后台关闭失败' });
  }
});

app.post('/api/wechat/browser/signout', async (_request, response) => {
  try {
    return response.json(await wechatBrowser.signOut());
  } catch (error) {
    return response.status(502).json({ error: error.message || '退出登录失败' });
  }
});

app.get('/api/wechat/browser/qr', async (_request, response) => {
  try {
    const image = await wechatBrowser.qrImage();
    response.set('Content-Type', 'image/png');
    response.set('Cache-Control', 'no-store, max-age=0');
    return response.send(image);
  } catch (error) {
    return response.status(error.code === 'WECHAT_ALREADY_LOGGED_IN' ? 409 : 404).json({ error: error.message || '二维码尚未生成' });
  }
});

app.post('/api/wechat/collect', async (request, response) => {
  try {
    const pageType = String(request.body?.pageType ?? '');
    const hasExistingContent = hasExistingWechatContent(store, pageType);
    const hasDaysKey = Object.prototype.hasOwnProperty.call(request.body ?? {}, 'days');
    // 未显式传 days 时，与定时采集共用 wechat.collectDays
    const scheduleDays = collectScheduler.status()?.days;
    const storedDays = store.getSetting('wechat.collectDays', scheduleDays === undefined ? DEFAULT_COLLECT_DAYS : scheduleDays);
    const requestedDays = hasDaysKey ? request.body.days : storedDays;
    const days = resolveCollectionDays(requestedDays, { hasExistingContent });
    const hasLimitKey = Object.prototype.hasOwnProperty.call(request.body ?? {}, 'limit');
    const requestedLimit = hasLimitKey ? (request.body.limit ?? null) : null;
    const limit = resolveCollectionLimit(requestedLimit, { hasExistingContent });
    const state = await wechatBrowser.startCollection({
      pageType,
      days,
      limit,
      save: payload => saveWechatCollection(payload),
    });
    return response.status(202).json({
      started: true,
      firstCollection: !hasExistingContent,
      days,
      limit,
      ...state,
    });
  } catch (error) {
    return response.status(error.code === 'WECHAT_COLLECT_BUSY' || error.code === 'INVALID_PAGE_TYPE' ? 409 : 400).json({ error: error.message || '采集任务启动失败', action: error.action ?? '' });
  }
});

app.post('/api/wechat/import', express.raw({
  type: ['application/octet-stream', 'text/csv', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  limit: '10mb',
}), (request, response) => {
  try {
    if (!Buffer.isBuffer(request.body) || !request.body.length) throw new Error('请选择 CSV 或 XLSX 文件');
    const pageType = String(request.query.pageType ?? '');
    const fileName = String(request.query.name ?? 'import.csv').slice(0, 180);
    const hasExistingContent = hasExistingWechatContent(store, pageType);
    const days = resolveCollectionDays(request.query.days ?? null, { hasExistingContent });
    const hasLimitKey = Object.prototype.hasOwnProperty.call(request.query ?? {}, 'limit');
    const requestedLimit = hasLimitKey
      ? (request.query.limit ?? null)
      : (request.query.days == null ? 10 : null);
    const limit = resolveCollectionLimit(requestedLimit, { hasExistingContent });
    const payload = parseWechatSpreadsheet(request.body, { fileName, pageType, days, limit });
    if (!payload.items.length) throw new Error('文件中没有符合范围的文章');
    const result = saveWechatCollection(payload, { browser: false });
    return response.status(201).json({ ...result, firstCollection: !hasExistingContent, days, limit });
  } catch (error) {
    return response.status(400).json({ error: error.message || '文件导入失败' });
  }
});

// 迁移包包含 SQLite 与文章素材，不包含 .env 和公众号登录态。
app.get('/api/migration/export', (_request, response) => {
  try {
    const pkg = exportMigrationPackage({ store, dataDir, appVersion: serviceVersion });
    response.set('Content-Type', 'application/zip');
    response.set('Content-Disposition', `attachment; filename="${pkg.filename}"`);
    response.set('Content-Length', String(pkg.bytes));
    return response.send(pkg.buffer);
  } catch (error) {
    return response.status(500).json({ error: `迁移包导出失败：${error.message}` });
  }
});

app.post('/api/migration/import', express.raw({
  type: ['application/zip', 'application/octet-stream'],
  limit: '250mb',
}), async (request, response) => {
  if (!Buffer.isBuffer(request.body) || !request.body.length) {
    return response.status(400).json({ error: '请选择迁移 zip 文件' });
  }
  if (wechatBrowser.snapshot().collection?.status === 'running') {
    return response.status(409).json({ error: '正在采集，完成后再导入迁移包' });
  }
  collectScheduler.stop();
  try {
    await wechatBrowser.close().catch(() => {});
    const result = importMigrationPackage({ store, dataDir, buffer: request.body });
    refreshDecisions('import');
    store.addAudit({
      id: randomUUID(),
      action: 'wechat.migration_imported',
      actor: 'workspace-owner',
      targetId: result.backupPath,
      detail: `迁移包导入完成 · 备份 ${result.backupPath}`,
      createdAt: new Date().toISOString(),
    });
    const importedInterval = Number(store.getSetting('wechat.collectIntervalMinutes', 0));
    if (Number.isFinite(importedInterval) && importedInterval > 0) collectScheduler.setIntervalMinutes(importedInterval);
    logger.info('wechat', '迁移包已导入', `${result.manifest?.exportedAt ?? ''} · 备份 ${result.backupPath}`);
    return response.json(result);
  } catch (error) {
    logger.warn('wechat', '迁移包导入失败', error.message || String(error));
    return response.status(400).json({ error: error.message || '迁移包导入失败' });
  } finally {
    collectScheduler.start();
  }
});

// 导出只包含采集数据与设置，不包含任何密钥。
app.get('/api/export', (_request, response) => {
  try {
    const bundle = {
      app: 'wechat-data',
      version: serviceVersion,
      exportedAt: new Date().toISOString(),
      settings: { account: store.getSetting('account', { name: '我的公众号', type: '订阅号', profile: '' }) },
      audit: store.audit(),
      ...wechatDump(store),
    };
    response.set('Content-Type', 'application/json; charset=utf-8');
    response.set('Content-Disposition', `attachment; filename="${exportFilename(new Date(bundle.exportedAt))}"`);
    return response.send(JSON.stringify(bundle, null, 2));
  } catch (error) {
    return response.status(500).json({ error: `导出失败：${error.message}` });
  }
});

app.get('/api/backup', (_request, response) => {
  let backup;
  try {
    backup = backupDatabase(store);
  } catch (error) {
    return response.status(500).json({ error: `备份失败：${error.message}` });
  }
  response.set('Content-Type', 'application/octet-stream');
  response.set('Content-Disposition', `attachment; filename="${backup.filename}"`);
  response.set('Content-Length', String(backup.bytes));
  return response.send(backup.buffer).once('finish', () => { backup.cleanup?.(); }).once('close', () => { backup.cleanup?.(); });
});

// 写稿 Skill：线上源码在仓库 skills/；Agent 经 MCP wechat_get_skill 按需读取，不必本机安装。
app.get('/api/skills', (_request, response) => {
  try {
    return response.json({ items: listSkills(rootDir, { publicBase }) });
  } catch (error) {
    return response.status(500).json({ error: `读取 Skill 失败：${error.message}` });
  }
});

app.get('/api/skills/:id/download/bundle.zip', (request, response) => {
  let bundle;
  try {
    bundle = buildSkillBundleZip(rootDir, request.params.id);
    if (!bundle) return response.status(404).json({ error: '未找到该 Skill' });
    response.set('Content-Type', bundle.contentType);
    response.set('Content-Disposition', `attachment; filename="${bundle.filename}"`);
    response.set('Content-Length', String(bundle.buffer.length));
    return response.send(bundle.buffer);
  } catch (error) {
    return response.status(500).json({ error: `打包 Skill 失败：${error.message}` });
  } finally {
    bundle?.cleanup?.();
  }
});

app.get('/api/skills/:id/download/SKILL.md', (request, response) => {
  try {
    const file = readSkillFile(rootDir, request.params.id, 'SKILL.md');
    if (!file) return response.status(404).json({ error: '未找到该 Skill' });
    response.set('Content-Type', file.contentType);
    response.set('Content-Disposition', `attachment; filename="${file.filename}"`);
    return response.send(file.buffer);
  } catch (error) {
    return response.status(500).json({ error: `下载 Skill 失败：${error.message}` });
  }
});

app.get('/api/skills/:id/download/references/:name', (request, response) => {
  try {
    const file = readSkillFile(rootDir, request.params.id, `references/${request.params.name}`);
    if (!file) return response.status(404).json({ error: '未找到该文件' });
    response.set('Content-Type', file.contentType);
    response.set('Content-Disposition', `attachment; filename="${file.filename}"`);
    return response.send(file.buffer);
  } catch (error) {
    return response.status(500).json({ error: `下载 Skill 文件失败：${error.message}` });
  }
});

app.get('/api/skills/:id', (request, response) => {
  try {
    const path = String(request.query.path ?? '').trim();
    if (path) {
      const payload = getSkillForAgent(rootDir, request.params.id, { path, publicBase });
      if (!payload) return response.status(404).json({ error: '未找到该 Skill 文件' });
      return response.json(payload);
    }
    const skill = getSkill(rootDir, request.params.id, { publicBase });
    if (!skill) return response.status(404).json({ error: '未找到该 Skill' });
    return response.json(skill);
  } catch (error) {
    return response.status(500).json({ error: `读取 Skill 失败：${error.message}` });
  }
});

// MCP 接入信息：界面直接展示可复制的配置。
app.get('/api/mcp', (_request, response) => {
  const inDocker = existsSync('/.dockerenv') || String(process.env.WECHAT_UPDATE_IN_DOCKER ?? '') === '1';
  const httpUrl = `${publicBase}/mcp`;
  const authRequired = auth.snapshot().authRequired;
  const httpServer = { type: 'http', url: httpUrl };
  // Docker 容器内的 node /app 路径不能拿去给本机 Cursor 直接跑；远端部署以 HTTP 为准。
  const stdioUsable = !inDocker;
  const stdio = stdioUsable
    ? {
      command: process.execPath,
      args: [join(here, 'mcp-stdio.js')],
      env: { WECHAT_MCP_API: apiBase },
    }
    : null;
  return response.json({
    authRequired,
    name: 'wechat-data',
    version: serviceVersion,
    instructions: '读取已采集的微信公众号文章数据，并可把文章提交到网页待审核队列。用户通过后才写入公众号草稿箱，不发布、不群发。写稿前必须先 wechat_get_skill 拉取最新约定（失败则停写），再 wechat_list_rejected_feedback / wechat_get_evolution_memory。选题前由本地 Agent 自行查热榜与一手来源，用 wechat_get_editorial 核对同类近作，用 wechat_save_candidates 保存事件与备选标题。资讯写清事实即可。按当前选题查询，核对 advice.decisions 的暂停项、缺口和试验，复盘用 decisionFeedback 说明意向，投稿用 decisionLinks 声明实际采用或跳过。只遵守 applicable=true 的作者偏好，数据策略仅供同题材参考。提议用 wechat_propose_standing_rule，不能直接生效。可用 wechat_update_submission / wechat_delete_submission 修改或删除 pending 投稿。',
    recommended: 'http',
    transports: {
      http: { url: httpUrl, type: 'streamable-http' },
      ...(stdio ? { stdio } : {}),
    },
    clientConfigs: {
      http: { mcpServers: { 'wechat-data': httpServer } },
      ...(stdio ? { stdio: { mcpServers: { 'wechat-data': stdio } } } : {}),
    },
    notes: {
      http: authRequired
        ? '访问密码已启用。复制完整配置时会弹出密码框，仅在本地生成 Authorization。'
        : '把下方 HTTP 配置粘贴到 Cursor MCP 设置即可。',
      stdio: stdioUsable
        ? '仅在本机源码目录直接运行本服务时使用 stdio。'
        : '当前是 Docker / 远端部署，请用上方 HTTP 配置；不要复制容器内的 /app 路径。',
    },
    tools: mcpTools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
  });
});

app.get('/api/update', (_request, response) => response.json(updateService.status()));
app.post('/api/update/check', async (_request, response) => {
  try {
    return response.json(await updateService.check());
  } catch (error) {
    return response.status(502).json({ error: error.message || '检查更新失败' });
  }
});
app.post('/api/update/apply', async (_request, response) => {
  try {
    return response.json(await updateService.apply());
  } catch (error) {
    const status = error.code === 'UPDATE_BUSY' || error.code === 'UPDATE_BLOCKED' ? 409
      : error.code === 'UPDATE_UNSUPPORTED' || error.code === 'UPDATE_UP_TO_DATE' ? 400
        : 500;
    return response.status(status).json({ error: error.message || '更新失败', ...updateService.status() });
  }
});
app.put('/api/update/auto', (request, response) => {
  const enabled = Boolean(request.body?.enabled);
  return response.json(updateService.setAutoApply(enabled));
});

app.get('/api/app-release', (_request, response) => response.json(appFrontend.snapshot()));
app.post('/api/app-release/check', async (_request, response) => {
  try {
    return response.json(await appFrontend.check());
  } catch (error) {
    return response.status(502).json({ error: error.message || '检查安装包失败', ...appFrontend.snapshot() });
  }
});

app.post('/mcp', mcpHandler);
app.get('/mcp', mcpHandler);
app.delete('/mcp', mcpHandler);

app.get('/download/android', async (_request, response) => {
  try {
    // 命中本地缓存：直接下发完整校验过的安装包。
    const cached = await appFrontend.androidCachedFile();
    if (cached) {
      response.download(cached.path, cached.name, {
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'Cache-Control': 'private, max-age=3600',
        },
      }, error => {
        if (!error || response.headersSent) return;
        response.status(500).type('text/plain').send(error.message || '暂时无法下载安装包');
      });
      return;
    }
    // 缓存未命中：拿到上游响应后立刻流式转发，首字节立即下发，手机端马上能看到下载进度，
    // 而不是等服务器把整个 APK 下完（之前会卡在「正在更新…」直到超时）。
    const { response: upstream, name } = await appFrontend.openAndroidStream();
    const length = upstream.headers.get('content-length');
    response.setHeader('Content-Type', 'application/vnd.android.package-archive');
    response.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    response.setHeader('Cache-Control', 'private, max-age=3600');
    if (length) response.setHeader('Content-Length', length);
    const stream = Readable.fromWeb(upstream.body);
    stream.on('error', () => {
      if (!response.headersSent) response.status(502).type('text/plain').send('下载中断');
      else response.end();
    });
    stream.pipe(response);
    // 后台并发预热：把完整校验过的安装包落盘，下次请求直接命中本地文件。
    appFrontend.ensureCached();
  } catch (error) {
    if (response.headersSent) return;
    const status = error.code === 'APP_DOWNLOAD_MISSING' ? 404 : 502;
    response.status(status).type('text/plain').send(error.message || '暂时无法下载安装包');
  }
});

app.use('/app', (_request, response) => {
  response.status(404).type('text/plain').send('没有这个页面');
});
app.use(express.static(resolve(here, '../dist')));
app.get('/{*path}', (request, response, next) => {
  if (request.path.startsWith('/api/') || request.path === '/mcp') return next();
  if (request.path === '/app' || request.path.startsWith('/app/')) {
    return response.status(404).type('text/plain').send('没有这个页面');
  }
  return response.sendFile(resolve(here, '../dist/index.html'));
});
app.use((error, _request, response, _next) => {
  const tooLarge = error?.type === 'entity.too.large'
    || error?.status === 413
    || error?.statusCode === 413
    || /entity too large|request entity too large|payload too large/i.test(String(error?.message ?? ''));
  if (tooLarge) {
    return response.status(413).json({
      error: '请求体过大：请把封面改为先调用 wechat_upload_cover（或缩小图片），正文单独 wechat_submit_draft；单次 JSON 上限 16MB',
      code: 'PAYLOAD_TOO_LARGE',
      action: '先 wechat_upload_cover 拿到 coverId，再提交正文；勿把大图 base64 与长正文塞进同一次请求',
    });
  }
  console.error(error);
  const diskFull = error?.code === 'ENOSPC' || /no space left/i.test(String(error?.message ?? ''));
  if (diskFull) {
    return response.status(507).json({
      error: '服务器磁盘空间不足，无法保存投稿',
      code: 'DISK_FULL',
      action: '清理服务器磁盘后重试',
    });
  }
  response.status(500).json({ error: '服务器内部错误' });
});

refreshDecisions('startup');
const server = app.listen(port, host, () => {
  console.log(`WeChat data API listening on http://${host}:${port} · MCP http://${host}:${port}/mcp`);
  collectScheduler.start();
  compactScheduler.start();
  updateService.startAutoLoop();
  // 启动后默认探测一次登录态：复用 DATA_DIR 持久化会话，无需先点「打开登录页」。
  // 测试可设 WECHAT_BROWSER_PROBE_ON_START=false，避免无头拉起 Chromium。
  if (process.env.WECHAT_BROWSER_PROBE_ON_START !== 'false') {
    queueMicrotask(() => {
      wechatBrowser.openPage().catch(error => {
        logger.warn('wechat', '启动时探测公众号登录态失败', error.message || String(error));
      });
    });
  }
});

async function shutdown(signal) {
  console.log(`收到 ${signal}，正在关闭服务`);
  updateService.stopAutoLoop();
  collectScheduler.stop();
  compactScheduler.stop();
  await wechatBrowser.close().catch(async () => { await wechatBrowser.context?.close?.().catch(() => {}); });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
