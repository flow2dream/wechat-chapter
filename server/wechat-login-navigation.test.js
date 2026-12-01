import test from 'node:test';
import assert from 'node:assert/strict';
import { createWechatLoginNavigator } from './wechat/login-navigation.mjs';

const signedIn = { status: 'page_loaded', loggedIn: true };
const loading = { status: 'loading', loggedIn: false };
const signedOut = { status: 'login_required', loggedIn: false };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

test('confirmation of login navigates once and ordinary page loads do not restart it', async () => {
  const updates = [];
  let calls = 0;
  const navigator = createWechatLoginNavigator({ navigate: async () => { calls += 1; }, onUpdate: state => updates.push(state) });
  assert.equal(navigator.observe(loading), null);
  await navigator.observe(signedIn);
  navigator.observe(loading);
  navigator.observe(signedIn);
  assert.equal(calls, 1);
  assert.deepEqual(navigator.state, { status: 'ready', error: '' });
  assert.deepEqual(updates.map(state => state.status), ['navigating', 'ready']);
  assert.equal(navigator.inFlight, null);
});

test('concurrent login observations share one navigation promise', async () => {
  const wait = deferred();
  let calls = 0;
  const navigator = createWechatLoginNavigator({ navigate: () => { calls += 1; return wait.promise; } });
  const first = navigator.observe(signedIn);
  assert.equal(navigator.observe(signedIn), first);
  assert.equal(navigator.inFlight, first);
  await Promise.resolve();
  assert.equal(calls, 1);
  wait.resolve();
  await first;
});

test('an update callback cannot reenter and start a duplicate navigation', async () => {
  let navigator;
  let calls = 0;
  navigator = createWechatLoginNavigator({
    navigate: async () => { calls += 1; },
    onUpdate: () => navigator.observe(signedIn),
  });
  await navigator.observe(signedIn);
  assert.equal(calls, 1);
});

test('explicit login expiry permits navigation after the next successful login', async () => {
  let calls = 0;
  const navigator = createWechatLoginNavigator({ navigate: async () => { calls += 1; } });
  await navigator.observe(signedIn);
  navigator.observe(signedOut);
  navigator.observe(signedOut);
  await navigator.observe(signedIn);
  assert.equal(calls, 2);
});

test('an active collector owns navigation and automatic navigation does not run later', async () => {
  let calls = 0;
  const navigator = createWechatLoginNavigator({ navigate: async () => { calls += 1; } });
  assert.equal(navigator.observe(signedIn, { collectionActive: true }), null);
  navigator.observe(signedIn);
  assert.equal(calls, 0);
  assert.deepEqual(navigator.state, { status: 'ready', error: '' });
});

test('a collector can wait for navigation already in progress', async () => {
  const wait = deferred();
  const navigator = createWechatLoginNavigator({ navigate: () => wait.promise });
  const task = navigator.observe(signedIn);
  assert.equal(navigator.observe(signedIn, { collectionActive: true }), task);
  assert.equal(navigator.state.status, 'navigating');
  wait.resolve();
  await task;
  assert.equal(navigator.state.status, 'ready');
});

test('navigation failure is visible and only retries when explicitly reset', async () => {
  let calls = 0;
  const navigator = createWechatLoginNavigator({ navigate: async () => {
    calls += 1;
    if (calls === 1) throw new Error('发表记录加载超时');
  } });
  await navigator.observe(signedIn);
  assert.deepEqual(navigator.state, { status: 'failed', error: '发表记录加载超时' });
  navigator.observe(signedIn);
  assert.equal(calls, 1);
  navigator.reset();
  await navigator.observe(signedIn);
  assert.equal(calls, 2);
  assert.equal(navigator.state.status, 'ready');
});

test('reset cancels the old run and ignores its late result before starting a new run', async () => {
  const wait = deferred();
  let isCancelled;
  let calls = 0;
  const navigator = createWechatLoginNavigator({ navigate: cancelled => {
    calls += 1;
    isCancelled = cancelled;
    return calls === 1 ? wait.promise : Promise.resolve();
  } });
  const oldTask = navigator.observe(signedIn);
  await Promise.resolve();
  assert.equal(isCancelled(), false);
  navigator.reset();
  assert.equal(isCancelled(), true);
  assert.equal(navigator.observe(signedIn), oldTask, 'cancelled runs must finish before another navigation starts');
  wait.reject(new Error('old run failed late'));
  await oldTask;
  assert.deepEqual(navigator.state, { status: 'idle', error: '' });
  await navigator.observe(signedIn);
  assert.equal(calls, 2);
  assert.equal(navigator.state.status, 'ready');
});

test('stop prevents future observations and ignores a late navigation success', async () => {
  const wait = deferred();
  let isCancelled;
  const navigator = createWechatLoginNavigator({ navigate: cancelled => { isCancelled = cancelled; return wait.promise; } });
  const task = navigator.observe(signedIn);
  await Promise.resolve();
  navigator.stop();
  assert.equal(isCancelled(), true);
  wait.resolve();
  await task;
  assert.equal(navigator.observe(signedIn), null);
  assert.deepEqual(navigator.state, { status: 'idle', error: '' });
});

test('login expiry cancels in-flight navigation without exposing a stale failure', async () => {
  const wait = deferred();
  let isCancelled;
  const navigator = createWechatLoginNavigator({ navigate: cancelled => { isCancelled = cancelled; return wait.promise; } });
  const task = navigator.observe(signedIn);
  await Promise.resolve();
  navigator.observe(signedOut);
  assert.equal(isCancelled(), true);
  wait.reject(new Error('session expired during navigation'));
  await task;
  assert.deepEqual(navigator.state, { status: 'idle', error: '' });
});

test('caller cannot mutate coordinator state through a returned state value', async () => {
  const navigator = createWechatLoginNavigator({ navigate: async () => {} });
  const returnedState = navigator.state;
  returnedState.status = 'failed';
  assert.equal(navigator.state.status, 'idle');
  assert.throws(() => createWechatLoginNavigator({}), /navigate must be a function/);
});
