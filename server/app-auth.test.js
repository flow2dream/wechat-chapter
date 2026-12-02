import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  basicAuthHeader,
  createAuthService,
  formatSessionCookie,
  isPublicAuthPath,
  loadAccessPassword,
  parseCookies,
  passwordsEqual,
  readSessionToken,
  saveAccessPassword,
  SESSION_COOKIE,
} from './app-auth.js';

test('passwordsEqual compares utf8 secrets safely', () => {
  assert.equal(passwordsEqual('abc', 'abc'), true);
  assert.equal(passwordsEqual('', ''), true);
  assert.equal(passwordsEqual('abc', 'abd'), false);
  assert.equal(passwordsEqual('abc', 'ab'), false);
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
});

test('access password file overrides env and can clear auth', () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-auth-'));
  try {
    assert.equal(loadAccessPassword(dir, 'from-env'), 'from-env');
    saveAccessPassword(dir, 'from-file');
    assert.equal(loadAccessPassword(dir, 'from-env'), 'from-file');
    saveAccessPassword(dir, '');
    assert.equal(loadAccessPassword(dir, 'from-env'), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createAuthService supports cookie login and basic auth', () => {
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

    const basic = {
      headers: { authorization: basicAuthHeader('secret') },
      get: name => (name.toLowerCase() === 'authorization' ? basicAuthHeader('secret') : ''),
    };
    assert.equal(auth.isAuthorized(basic), true);

    auth.setPassword('newer', { currentPassword: 'secret', keepToken: readSessionToken(request) });
    assert.equal(auth.getPassword(), 'newer');
    assert.equal(auth.isAuthorized(request), true);
    assert.equal(auth.isAuthorized(basic), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
