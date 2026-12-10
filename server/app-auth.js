// 站点访问密码与浏览器会话。
// 密码只以 scrypt 哈希落盘。浏览器走 Cookie；外部 MCP 仍用 Basic Auth。
// 登录令牌写在 DATA_DIR/app-sessions.json，容器重建后仍认同一枚 Cookie。
// 进程内 MCP 回环调用使用一次性 Internal 令牌，避免把密码留在内存里再送出去。
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeSecretFile } from './data-key.js';

export const SESSION_COOKIE = 'wdc_session';
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
// 活跃会话的过期时间在内存里每次请求都顺延。落盘最多每小时一次，避免页面轮询写爆磁盘。
const SESSION_PERSIST_GAP_MS = 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;
const accessFile = dataDir => join(dataDir, 'app-access.json');
const sessionsFile = dataDir => join(dataDir, 'app-sessions.json');

export function passwordsEqual(left, right) {
  const a = Buffer.from(String(left ?? ''), 'utf8');
  const b = Buffer.from(String(right ?? ''), 'utf8');
  if (a.length !== b.length) {
    const pad = Buffer.alloc(32);
    timingSafeEqual(pad, pad);
    return false;
  }
  if (a.length === 0) return true;
  return timingSafeEqual(a, b);
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  const n = 16384;
  const r = 8;
  const p = 1;
  const hash = scryptSync(String(password), salt, 32, { N: n, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${n}$${r}$${p}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export function verifyPassword(password, encoded) {
  try {
    const parts = String(encoded ?? '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(n) || n < 16384 || n > 131072 || (n & (n - 1)) !== 0) return false;
    if (r !== 8 || p !== 1) return false;
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');
    if (salt.length < 8 || expected.length !== 32) return false;
    const actual = scryptSync(String(password ?? ''), salt, expected.length, { N: n, r, p, maxmem: 64 * 1024 * 1024 });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function readAccessFile(dataDir) {
  const file = accessFile(dataDir);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { return null; }
}

export function loadAccessRecord(dataDir, envPassword = '') {
  const parsed = readAccessFile(dataDir);
  if (parsed && (Object.prototype.hasOwnProperty.call(parsed, 'passwordHash') || parsed.v === 2)) {
    const hash = String(parsed.passwordHash ?? '');
    if (Object.prototype.hasOwnProperty.call(parsed, 'password')) {
      writeSecretFile(accessFile(dataDir), `${JSON.stringify({ v: 2, passwordHash: hash }, null, 2)}\n`);
    }
    return { enabled: Boolean(hash), hash, secret: '', source: 'settings' };
  }
  if (parsed && Object.prototype.hasOwnProperty.call(parsed, 'password')) {
    const plain = String(parsed.password ?? '');
    const hash = plain ? hashPassword(plain) : '';
    writeSecretFile(accessFile(dataDir), `${JSON.stringify({ v: 2, passwordHash: hash }, null, 2)}\n`);
    return { enabled: Boolean(hash), hash, secret: '', source: 'settings' };
  }
  const secret = String(envPassword ?? '');
  if (!secret) return { enabled: false, hash: '', secret: '', source: '' };
  return { enabled: true, hash: '', secret, source: 'env' };
}

export function saveAccessPassword(dataDir, password) {
  const normalized = String(password ?? '');
  const hash = normalized ? hashPassword(normalized) : '';
  writeSecretFile(accessFile(dataDir), `${JSON.stringify({ v: 2, passwordHash: hash }, null, 2)}\n`);
  return { enabled: Boolean(hash), hash };
}

export function basicAuthHeader(password, username = 'admin') {
  const value = String(password ?? '');
  if (!value) return '';
  return `Basic ${Buffer.from(`${username}:${value}`).toString('base64')}`;
}

function parseBasicAuth(header) {
  const match = /^Basic\s+([A-Za-z0-9+/=_-]+)$/i.exec(String(header ?? '').trim());
  if (!match) return null;
  let decoded = '';
  try { decoded = Buffer.from(match[1], 'base64').toString('utf8'); }
  catch { return null; }
  const index = decoded.indexOf(':');
  if (index < 0) return null;
  return { username: decoded.slice(0, index), password: decoded.slice(index + 1) };
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(value); }
    catch { out[key] = value; }
  }
  return out;
}

export function readSessionToken(request) {
  const cookies = parseCookies(request?.headers?.cookie ?? request?.get?.('cookie') ?? '');
  return String(cookies[SESSION_COOKIE] ?? '').trim();
}

/**
 * 读取 `Authorization: Bearer <token>` 中的会话令牌。
 * 供 Capacitor App 使用：Android WebView 默认拒绝第三方 cookie，
 * App 改为 localStorage 存 token、每次请求带 Bearer 头，不依赖 cookie。
 */
export function readBearerToken(request) {
  const header = String(request?.get?.('authorization') ?? request?.headers?.authorization ?? '');
  const match = /^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(header.trim());
  if (match) return match[1];
  if (header.trim()) return ''; // 显式带了 Authorization 头就以头为准，不再回退查询参数
  // EventSource 无法自定义请求头：手机 App 的 SSE 长连接把会话令牌放在查询参数里。
  // 仅在没有 Authorization 头时回退；令牌同样要过格式校验，避免脏值入会话表。
  const queryToken = String(request?.query?.token ?? '');
  return /^[A-Za-z0-9_-]+$/.test(queryToken) ? queryToken : '';
}

export function sessionCookieOptions({ secure = false, sameSite = 'Lax', maxAgeMs = SESSION_TTL_MS, clear = false } = {}) {
  const parts = [
    `${SESSION_COOKIE}=${clear ? '' : '{token}'}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sameSite}`,
  ];
  if (secure) parts.push('Secure');
  if (clear) parts.push('Max-Age=0');
  else parts.push(`Max-Age=${Math.max(1, Math.floor(maxAgeMs / 1000))}`);
  return parts;
}

export function formatSessionCookie(token, { secure = false, sameSite = 'Lax', maxAgeMs = SESSION_TTL_MS } = {}) {
  return sessionCookieOptions({ secure, sameSite, maxAgeMs })
    .map(part => (part.includes('{token}') ? part.replace('{token}', encodeURIComponent(token)) : part))
    .join('; ');
}

export function clearSessionCookie({ secure = false, sameSite = 'Lax' } = {}) {
  return sessionCookieOptions({ secure, sameSite, clear: true }).join('; ');
}

export function requestWantsSecureCookie(request, publicBase = '') {
  if (String(publicBase).startsWith('https://')) return true;
  const proto = String(request?.get?.('x-forwarded-proto') ?? request?.headers?.['x-forwarded-proto'] ?? '').split(',')[0].trim();
  return proto === 'https' || Boolean(request?.secure);
}

/**
 * 判断本次请求是否需要跨站 Cookie。
 * 带 Origin 且 Origin host ≠ 当前站点 host → 跨站（Capacitor App / 第三方客户端）。
 * 跨站时 Cookie 必须 SameSite=None; Secure，否则 Chrome/WebView 直接拒收。
 */
export function requestWantsCrossSiteCookie(request, publicBase = '') {
  const origin = String(request?.headers?.['origin'] ?? '').trim();
  if (!origin) return false;
  let originHost;
  try { originHost = new URL(origin).host.toLowerCase(); } catch { return true; }
  let siteHost;
  try {
    if (publicBase) siteHost = new URL(publicBase).host.toLowerCase();
    else siteHost = String(request?.headers?.host ?? '').split(':')[0].toLowerCase();
  } catch { return true; }
  return Boolean(originHost) && originHost !== siteHost;
}

function throttleError(blocked) {
  const sec = Math.max(1, Math.ceil(Number(blocked?.retryAfterMs ?? 1000) / 1000));
  const minutes = Math.max(1, Math.ceil(sec / 60));
  return Object.assign(new Error(`尝试次数过多，请 ${minutes} 分钟后再试`), {
    code: 'AUTH_THROTTLED',
    retryAfterSec: sec,
  });
}

function loadSessions(dataDir, now) {
  const sessions = new Map();
  const file = sessionsFile(dataDir);
  if (!existsSync(file)) return sessions;
  let parsed;
  try { parsed = JSON.parse(readFileSync(file, 'utf8')); }
  catch { return sessions; }
  const stored = parsed?.sessions;
  if (!stored || typeof stored !== 'object') return sessions;
  const ts = now();
  for (const [token, session] of Object.entries(stored)) {
    if (!/^[a-f0-9]{48}$/i.test(token)) continue;
    const createdAt = Number(session?.createdAt);
    const expiresAt = Number(session?.expiresAt);
    if (!Number.isFinite(createdAt) || !Number.isFinite(expiresAt) || expiresAt <= ts) continue;
    sessions.set(token, { createdAt, expiresAt, persistedExpiresAt: expiresAt });
  }
  return sessions;
}

function persistSessions(dataDir, sessions) {
  const stored = {};
  for (const [token, session] of sessions) {
    stored[token] = { createdAt: session.createdAt, expiresAt: session.expiresAt };
  }
  const file = sessionsFile(dataDir);
  mkdirSync(dataDir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ v: 1, sessions: stored })}\n`, { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* 部分文件系统没有权限位 */ }
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* 同上 */ }
}

export function createAuthService({
  dataDir,
  envPassword = '',
  username = 'admin',
  now = () => Date.now(),
  loginLimit = 8,
  loginWindowMs = 15 * 60 * 1000,
} = {}) {
  let state = loadAccessRecord(dataDir, envPassword);
  const sessions = loadSessions(dataDir, now);
  const failures = new Map();
  const internalToken = randomBytes(32).toString('hex');
  const internalAuthorization = Buffer.from(`Internal ${internalToken}`);

  const matches = candidate => {
    if (!state.enabled) return true;
    if (state.hash) return verifyPassword(candidate, state.hash);
    if (!state.secret) return false;
    return passwordsEqual(candidate, state.secret);
  };

  const blocked = key => {
    if (!key) return null;
    const slot = failures.get(key);
    if (!slot) return null;
    if (slot.resetAt <= now()) {
      failures.delete(key);
      return null;
    }
    if (slot.count < loginLimit) return null;
    return { retryAfterMs: Math.max(0, slot.resetAt - now()) };
  };

  const noteFailure = key => {
    if (!key) return null;
    const ts = now();
    const current = failures.get(key);
    if (!current || current.resetAt <= ts) {
      const slot = { count: 1, resetAt: ts + loginWindowMs };
      failures.set(key, slot);
      return slot.count >= loginLimit ? { retryAfterMs: loginWindowMs } : null;
    }
    current.count += 1;
    return current.count >= loginLimit ? { retryAfterMs: Math.max(0, current.resetAt - ts) } : null;
  };

  const noteSuccess = key => {
    if (key) failures.delete(key);
  };

  const prune = () => {
    const ts = now();
    for (const [token, session] of sessions) {
      if (!session?.expiresAt || session.expiresAt <= ts) sessions.delete(token);
    }
  };

  const saveSessions = () => {
    prune();
    try { persistSessions(dataDir, sessions); }
    catch { /* 数据盘暂时不可写时仍保持本次进程内的登录 */ }
  };

  const authorizationHeader = request => String(request?.get?.('authorization') ?? request?.headers?.authorization ?? '');

  const isInternalAuthorized = request => {
    const provided = Buffer.from(authorizationHeader(request));
    if (provided.length !== internalAuthorization.length) return false;
    return timingSafeEqual(provided, internalAuthorization);
  };

  const isBasicAuthorized = request => {
    if (!state.enabled) return true;
    const parsed = parseBasicAuth(authorizationHeader(request));
    // 没有 Basic 头时直接拒绝，避免页面轮询每次都做一次 scrypt。
    if (!parsed) return false;
    const userOk = passwordsEqual(parsed.username, username);
    const passOk = matches(parsed.password);
    return userOk && passOk;
  };

  const isSessionAuthorized = request => {
    if (!state.enabled) return true;
    const token = readSessionToken(request) || readBearerToken(request);
    if (!token) return false;
    prune();
    const session = sessions.get(token);
    if (!session) return false;
    const expiresAt = now() + SESSION_TTL_MS;
    const persistedExpiresAt = session.persistedExpiresAt || 0;
    session.expiresAt = expiresAt;
    sessions.set(token, session);
    if (expiresAt - persistedExpiresAt >= SESSION_PERSIST_GAP_MS) {
      session.persistedExpiresAt = expiresAt;
      saveSessions();
    }
    return true;
  };

  const isAuthorized = request => (
    isInternalAuthorized(request)
    || !state.enabled
    || isSessionAuthorized(request)
    || isBasicAuthorized(request)
  );

  const snapshot = (request = null) => {
    prune();
    return {
      authRequired: state.enabled,
      authenticated: !state.enabled || (request ? isAuthorized(request) : false),
      username,
      hasPassword: state.enabled,
      source: state.source,
    };
  };

  const login = (candidate, { secure = false, sameSite = 'Lax', clientKey = '', throttle = true } = {}) => {
    if (!state.enabled) return { ok: true, ...snapshot(), cookie: null };
    if (throttle) {
      const locked = blocked(clientKey);
      if (locked) throw throttleError(locked);
    }
    if (!matches(candidate)) {
      if (throttle) {
        const next = noteFailure(clientKey);
        if (next) throw throttleError(next);
      }
      throw Object.assign(new Error('访问密码不正确'), { code: 'AUTH_INVALID' });
    }
    if (throttle) noteSuccess(clientKey);
    const token = randomBytes(24).toString('hex');
    const createdAt = now();
    const expiresAt = createdAt + SESSION_TTL_MS;
    sessions.set(token, { createdAt, expiresAt, persistedExpiresAt: expiresAt });
    saveSessions();
    return {
      ok: true,
      authRequired: true,
      authenticated: true,
      username,
      hasPassword: true,
      token,
      cookie: formatSessionCookie(token, { secure, sameSite }),
    };
  };

  const logout = (request, { secure = false, sameSite = 'Lax' } = {}) => {
    const token = readSessionToken(request) || readBearerToken(request);
    if (token) sessions.delete(token);
    saveSessions();
    return { ok: true, cookie: clearSessionCookie({ secure, sameSite }), ...snapshot() };
  };

  const setPassword = (nextPassword, { currentPassword = '', revokeOtherSessions = true, keepToken = '' } = {}) => {
    if (state.enabled && !matches(currentPassword)) {
      throw Object.assign(new Error('当前密码不正确'), { code: 'AUTH_INVALID' });
    }
    const normalized = String(nextPassword ?? '');
    if (normalized && normalized.length < MIN_PASSWORD_LENGTH) {
      throw Object.assign(new Error(`新密码至少 ${MIN_PASSWORD_LENGTH} 位`), { code: 'AUTH_WEAK' });
    }
    const saved = saveAccessPassword(dataDir, normalized);
    state = { enabled: saved.enabled, hash: saved.hash, secret: '', source: 'settings' };
    if (revokeOtherSessions) {
      for (const token of [...sessions.keys()]) {
        if (keepToken && token === keepToken) continue;
        sessions.delete(token);
      }
      saveSessions();
    }
    return snapshot();
  };

  return {
    snapshot,
    isAuthorized,
    isBasicAuthorized,
    isSessionAuthorized,
    isInternalAuthorized,
    login,
    logout,
    setPassword,
    noteFailure,
    isThrottled: blocked,
    internalHeader: () => ({ Authorization: `Internal ${internalToken}` }),
  };
}

export function isPublicAuthPath(request) {
  const path = String(request?.path ?? '');
  const method = String(request?.method ?? 'GET').toUpperCase();
  if (path === '/api/health') return true;
  if (path === '/api/auth/session' && (method === 'GET' || method === 'HEAD')) return true;
  if (path === '/api/auth/login' && method === 'POST') return true;
  // 手机 App 的图片标签带不上登录令牌。素材编号不可猜测，只放开这一份文件本身。
  if ((method === 'GET' || method === 'HEAD') && /^\/api\/media\/[^/]+\/file$/.test(path)) return true;
  return false;
}
