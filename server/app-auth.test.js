import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  basicAuthHeader,
  createAuthService,
  formatSessionCookie,
  hashPassword,
  isPublicAuthPath,
  loadAccessRecord,
  parseCookies,
  passwordsEqual,
  readSessionToken,
  saveAccessPassword,
  SESSION_COOKIE,
  verifyPassword,
} from './app-auth.js';

test('passwordsEqual compares utf8 secrets safely', () => {
  assert.equal(passwordsEqual('abc', 'abc'), true);
  assert.equal(passwordsEqual('', ''), true);
  assert.equal(passwordsEqual('abc', 'abd'), false);
  assert.equal(passwordsEqual('abc', 'ab'), false);
});

test('password hash verifies and does not keep the secret', () => {
  const encoded = hashPassword('correct-horse');
  assert.equal(encoded.includes('correct-horse'), false);
  assert.equal(verifyPassword('correct-horse', encoded), true);
  assert.equal(verifyPassword('wrong-horse', encoded), false);
  assert.equal(verifyPassword('correct-horse', 'scrypt$2$8$1$aaaa$bbbb'), false);
});

test('parseCookies and session cookie helpers', () => {
  assert.deepEqual(parseCookies(`${SESSION_COOKIE}=abc%20123; other=1`), { [SESSION_COOKIE]: 'abc 123', other: '1' });
  const cookie = formatSessionCookie('tok', { secure: true, maxAgeMs: 1000 });
  assert.match(cookie, new RegExp(`^${SESSION_COOKIE}=tok;`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /Max-Age=1/);
  assert.equal(readSessionToken({ headers: { cookie } }), 'tok');
});

test('isPublicAuthPath allows session and login endpoints', () => {
  assert.equal(isPublicAuthPath({ method: 'GET', path: '/api/auth/session' }), true);
  assert.equal(isPublicAuthPath({ method: 'POST', path: '/api/auth/login' }), true);
  assert.equal(isPublicAuthPath({ method: 'POST', path: '/api/auth/logout' }), false);
  assert.equal(isPublicAuthPath({ method: 'GET', path: '/api/overview' }), false);
  assert.equal(isPublicAuthPath({ method: 'GET', path: '/api/media/11111111-2222-3333-4444-555555555555/file' }), true);
  assert.equal(isPublicAuthPath({ method: 'HEAD', path: '/api/media/11111111-2222-3333-4444-555555555555/file' }), true);
  assert.equal(isPublicAuthPath({ method: 'GET', path: '/api/media' }), false);
  assert.equal(isPublicAuthPath({ method: 'DELETE', path: '/api/media/11111111-2222-3333-4444-555555555555/file' }), false);
});

test('access password file overrides env, stores a hash, and can clear auth', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-'));
  try {
    assert.equal(loadAccessRecord(dir, 'from-env').source, 'env');
    assert.equal(loadAccessRecord(dir, 'from-env').secret, 'from-env');
    saveAccessPassword(dir, 'from-file');
    const stored = loadAccessRecord(dir, 'from-env');
    assert.equal(stored.source, 'settings');
    assert.equal(stored.secret, '');
    assert.equal(verifyPassword('from-file', stored.hash), true);
    assert.equal(readFileSync(join(dir, 'app-access.json'), 'utf8').includes('from-file'), false);
    saveAccessPassword(dir, '');
    const cleared = loadAccessRecord(dir, 'from-env');
    assert.equal(cleared.enabled, false);
    assert.equal(cleared.source, 'settings');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy plaintext password file is rewritten as a hash', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-legacy-'));
  try {
    writeFileSync(join(dir, 'app-access.json'), JSON.stringify({ password: 'legacy-secret' }));
    const auth = createAuthService({ dataDir: dir, envPassword: 'env-secret' });
    assert.equal(auth.login('legacy-secret').authenticated, true);
    const raw = readFileSync(join(dir, 'app-access.json'), 'utf8');
    assert.equal(raw.includes('legacy-secret'), false);
    assert.match(raw, /scrypt\$/);
    assert.throws(() => auth.login('env-secret', { clientKey: 'other' }), /不正确/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createAuthService supports cookie login and basic auth without revealing the password', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-svc-'));
  try {
    const auth = createAuthService({ dataDir: dir, envPassword: 'secret' });
    assert.equal(auth.snapshot().authRequired, true);
    assert.equal(auth.snapshot().authenticated, false);

    assert.throws(() => auth.login('wrong'), /不正确/);
    const loggedIn = auth.login('secret', { secure: false });
    assert.equal(loggedIn.authenticated, true);
    assert.match(loggedIn.cookie, new RegExp(`${SESSION_COOKIE}=`));

    const request = { headers: { cookie: loggedIn.cookie.split(';')[0] }, get: () => '' };
    assert.equal(auth.isAuthorized(request), true);

    const basicHeader = basicAuthHeader('secret');
    const basic = {
      headers: { authorization: basicHeader },
      get: name => (name.toLowerCase() === 'authorization' ? basicHeader : ''),
    };
    assert.equal(auth.isAuthorized(basic), true);

    const internal = auth.internalHeader();
    const internalRequest = {
      headers: { authorization: internal.Authorization },
      get: name => (name.toLowerCase() === 'authorization' ? internal.Authorization : ''),
    };
    assert.equal(auth.isAuthorized(internalRequest), true);

    auth.setPassword('newer-password', { currentPassword: 'secret', keepToken: readSessionToken(request) });
    assert.equal(readFileSync(join(dir, 'app-access.json'), 'utf8').includes('newer-password'), false);
    assert.equal(auth.isAuthorized(request), true);
    assert.equal(auth.isAuthorized(basic), false);
    assert.equal(auth.login('newer-password').authenticated, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('login failures are throttled per client and then expire', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-throttle-'));
  let now = 1_000_000;
  try {
    const auth = createAuthService({
      dataDir: dir,
      envPassword: 'secret-value',
      now: () => now,
      loginLimit: 3,
      loginWindowMs: 10_000,
    });
    assert.throws(() => auth.login('nope', { clientKey: 'a' }), /不正确/);
    assert.throws(() => auth.login('nope', { clientKey: 'a' }), /不正确/);
    assert.throws(() => auth.login('nope', { clientKey: 'a' }), error => error.code === 'AUTH_THROTTLED');
    assert.throws(() => auth.login('secret-value', { clientKey: 'a' }), error => error.code === 'AUTH_THROTTLED');
    assert.equal(auth.login('secret-value', { clientKey: 'b' }).authenticated, true);
    now += 10_001;
    assert.equal(auth.login('secret-value', { clientKey: 'a' }).authenticated, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('login sessions stay valid after the process restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-sessions-'));
  let now = 1_700_000_000_000;
  try {
    const auth = createAuthService({ dataDir: dir, envPassword: 'secret-value', now: () => now });
    const loggedIn = auth.login('secret-value');
    const token = loggedIn.token;
    const request = { headers: { cookie: `${SESSION_COOKIE}=${token}` }, get: () => '' };
    const stored = readFileSync(join(dir, 'app-sessions.json'), 'utf8');
    assert.equal(stored.includes(token), true);
    assert.equal(statSync(join(dir, 'app-sessions.json')).mode & 0o777, 0o600);

    const restarted = createAuthService({ dataDir: dir, envPassword: 'secret-value', now: () => now });
    assert.equal(restarted.isAuthorized(request), true);
    const beforeSlide = readFileSync(join(dir, 'app-sessions.json'), 'utf8');
    now += 60 * 60 * 1000 - 1;
    assert.equal(restarted.isAuthorized(request), true);
    assert.equal(readFileSync(join(dir, 'app-sessions.json'), 'utf8'), beforeSlide);
    now += 2;
    assert.equal(restarted.isAuthorized(request), true);
    assert.notEqual(readFileSync(join(dir, 'app-sessions.json'), 'utf8'), beforeSlide);

    restarted.logout(request);
    const afterLogout = createAuthService({ dataDir: dir, envPassword: 'secret-value', now: () => now });
    assert.equal(afterLogout.isAuthorized(request), false);
    assert.equal(readFileSync(join(dir, 'app-sessions.json'), 'utf8').includes(token), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('expired or unreadable session files do not block login', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-sessions-bad-'));
  try {
    const stale = 'a'.repeat(48);
    writeFileSync(join(dir, 'app-sessions.json'), JSON.stringify({
      v: 1,
      sessions: { nothex: { createdAt: 1, expiresAt: Date.now() + 60_000 }, [stale]: { createdAt: 1, expiresAt: 1 } },
    }));
    const expired = createAuthService({ dataDir: dir, envPassword: 'secret-value' });
    assert.equal(expired.isAuthorized({ headers: { cookie: `${SESSION_COOKIE}=${stale}` }, get: () => '' }), false);
    writeFileSync(join(dir, 'app-sessions.json'), '{');
    const broken = createAuthService({ dataDir: dir, envPassword: 'secret-value' });
    assert.equal(broken.login('secret-value').authenticated, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('password change drops other sessions on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-sessions-revoke-'));
  try {
    const auth = createAuthService({ dataDir: dir, envPassword: 'secret-value' });
    const kept = auth.login('secret-value');
    const other = auth.login('secret-value');
    const keptRequest = { headers: { cookie: `${SESSION_COOKIE}=${kept.token}` }, get: () => '' };
    const otherRequest = { headers: { cookie: `${SESSION_COOKIE}=${other.token}` }, get: () => '' };
    auth.setPassword('newer-password', { currentPassword: 'secret-value', keepToken: kept.token });
    const restarted = createAuthService({ dataDir: dir, envPassword: 'ignored-by-file' });
    assert.equal(restarted.isAuthorized(keptRequest), true);
    assert.equal(restarted.isAuthorized(otherRequest), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readBearerToken accepts a token query parameter for headerless clients like EventSource', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-sse-'));
  try {
    const auth = createAuthService({ dataDir: dir, envPassword: 'secret' });
    const { token } = auth.login('secret');
    const sseRequest = { query: { token }, headers: {}, get: () => '' };
    assert.equal(auth.isAuthorized(sseRequest), true);
    // 显式带了 Authorization 头就以头为准，不会回退到查询参数。
    const headerWins = { query: { token }, headers: { authorization: 'Bearer wrong' }, get: name => (name.toLowerCase() === 'authorization' ? 'Bearer wrong' : '') };
    assert.equal(auth.isAuthorized(headerWins), false);
    assert.equal(auth.isAuthorized({ query: { token: 'not-a-token' }, headers: {}, get: () => '' }), false);
    assert.equal(auth.isAuthorized({ query: {}, headers: {}, get: () => '' }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
