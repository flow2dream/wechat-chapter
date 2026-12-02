// 站点访问密码与浏览器会话：页面用 Cookie 登录，MCP 仍可用 Basic Auth。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SESSION_COOKIE = 'wdc_session';
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const accessFile = dataDir => join(dataDir, 'app-access.json');

export function passwordsEqual(left, right) {
  const a = Buffer.from(String(left ?? ''), 'utf8');
  const b = Buffer.from(String(right ?? ''), 'utf8');
  if (a.length !== b.length) {
    // 长度不同时仍做一次比较，降低时序差异。
    const pad = createHash('sha256').update(a).digest();
    timingSafeEqual(pad, pad);
    return false;
  }
  if (a.length === 0) return true;
  return timingSafeEqual(a, b);
}

export function loadAccessPassword(dataDir, envPassword = '') {
  const file = accessFile(dataDir);
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      const password = String(parsed?.password ?? '');
      // 空字符串表示用户主动关闭了访问密码。
      if (Object.prototype.hasOwnProperty.call(parsed ?? {}, 'password')) return password;
    } catch { /* 损坏时回退环境变量 */ }
  }
  return String(envPassword ?? '');
}

export function saveAccessPassword(dataDir, password) {
  mkdirSync(dataDir, { recursive: true });
  const file = accessFile(dataDir);
  writeFileSync(file, JSON.stringify({ password: String(password ?? '') }, null, 2), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* 部分文件系统无权限位 */ }
  return String(password ?? '');
}

export function basicAuthHeader(password, username = 'admin') {
  const value = String(password ?? '');
  if (!value) return '';
  return `Basic ${Buffer.from(`${username}:${value}`).toString('base64')}`;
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

export function sessionCookieOptions({ secure = false, maxAgeMs = SESSION_TTL_MS, clear = false } = {}) {
  const parts = [
    `${SESSION_COOKIE}=${clear ? '' : '{token}'}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  if (clear) parts.push('Max-Age=0');
  else parts.push(`Max-Age=${Math.max(1, Math.floor(maxAgeMs / 1000))}`);
  return parts;
}

export function formatSessionCookie(token, { secure = false, maxAgeMs = SESSION_TTL_MS } = {}) {
  return sessionCookieOptions({ secure, maxAgeMs })
    .map(part => (part.includes('{token}') ? part.replace('{token}', encodeURIComponent(token)) : part))
    .join('; ');
}

export function clearSessionCookie({ secure = false } = {}) {
  return sessionCookieOptions({ secure, clear: true }).join('; ');
}

export function requestWantsSecureCookie(request, publicBase = '') {
  if (String(publicBase).startsWith('https://')) return true;
  const proto = String(request?.get?.('x-forwarded-proto') ?? request?.headers?.['x-forwarded-proto'] ?? '').split(',')[0].trim();
  return proto === 'https' || Boolean(request?.secure);
}

export function createAuthService({
  dataDir,
  envPassword = '',
  username = 'admin',
  now = () => Date.now(),
} = {}) {
  let password = loadAccessPassword(dataDir, envPassword);
  const sessions = new Map();

  const prune = () => {
    const ts = now();
    for (const [token, session] of sessions) {
      if (!session?.expiresAt || session.expiresAt <= ts) sessions.delete(token);
    }
  };

  const snapshot = (request = null) => {
    prune();
    const required = Boolean(password);
    let authenticated = !required;
    if (required && request) {
      authenticated = isAuthorized(request);
    }
    return {
      authRequired: required,
      authenticated,
      username,
      hasPassword: required,
      source: existsSync(accessFile(dataDir)) ? 'settings' : (envPassword ? 'env' : ''),
    };
  };

  const isBasicAuthorized = request => {
    if (!password) return true;
    const provided = String(request?.get?.('authorization') ?? request?.headers?.authorization ?? '');
    const expected = basicAuthHeader(password, username);
    if (!expected || provided.length !== expected.length) return false;
    return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  };

  const isSessionAuthorized = request => {
    if (!password) return true;
    const token = readSessionToken(request);
    if (!token) return false;
    prune();
    const session = sessions.get(token);
    if (!session) return false;
    session.expiresAt = now() + SESSION_TTL_MS;
    sessions.set(token, session);
    return true;
  };

  const isAuthorized = request => isSessionAuthorized(request) || isBasicAuthorized(request);

  const login = (candidate, { secure = false } = {}) => {
    if (!password) {
      return { ok: true, ...snapshot(), cookie: null };
    }
    if (!passwordsEqual(candidate, password)) {
      const error = Object.assign(new Error('访问密码不正确'), { code: 'AUTH_INVALID' });
      throw error;
    }
    const token = randomBytes(24).toString('hex');
    sessions.set(token, { createdAt: now(), expiresAt: now() + SESSION_TTL_MS });
    return {
      ok: true,
      authRequired: true,
      authenticated: true,
      username,
      hasPassword: true,
      cookie: formatSessionCookie(token, { secure }),
    };
  };

  const logout = (request, { secure = false } = {}) => {
    const token = readSessionToken(request);
    if (token) sessions.delete(token);
    return { ok: true, cookie: clearSessionCookie({ secure }), ...snapshot() };
  };

  const setPassword = (nextPassword, { currentPassword = '', revokeOtherSessions = true, keepToken = '' } = {}) => {
    if (password && !passwordsEqual(currentPassword, password)) {
      throw Object.assign(new Error('当前密码不正确'), { code: 'AUTH_INVALID' });
    }
    const normalized = String(nextPassword ?? '');
    if (normalized && normalized.length < 4) {
      throw Object.assign(new Error('新密码至少 4 位'), { code: 'AUTH_WEAK' });
    }
    password = saveAccessPassword(dataDir, normalized);
    if (revokeOtherSessions) {
      for (const token of [...sessions.keys()]) {
        if (keepToken && token === keepToken) continue;
        sessions.delete(token);
      }
    }
    return snapshot();
  };

  const authHeader = () => basicAuthHeader(password, username);

  return {
    snapshot,
    isAuthorized,
    isBasicAuthorized,
    isSessionAuthorized,
    login,
    logout,
    setPassword,
    authHeader,
    getPassword: () => password,
  };
}

export function isPublicAuthPath(request) {
  const path = String(request?.path ?? '');
  const method = String(request?.method ?? 'GET').toUpperCase();
  if (path === '/api/health') return true;
  if (path === '/api/auth/session' && (method === 'GET' || method === 'HEAD')) return true;
  if (path === '/api/auth/login' && method === 'POST') return true;
  return false;
}
