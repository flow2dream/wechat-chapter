import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadRequest } from './lib/read-request.js';

test('慢请求未结束时轮询不会抢走加载状态，后续轮询仍可发起', () => {
  const slot = createReadRequest();
  const first = slot.start();
  assert.equal(slot.start(true), null);
  assert.equal(first.signal.aborted, false);
  assert.equal(first.finish(), true);
  assert.equal(slot.start(true).finish(), true);
});

test('切换筛选时中止旧请求，迟到的响应不能关闭新请求的加载状态', () => {
  const slot = createReadRequest();
  const old = slot.start(true);
  const next = slot.start();
  assert.equal(old.signal.aborted, true);
  assert.equal(old.finish(), false);
  assert.equal(slot.start(true), null);
  assert.equal(next.finish(), true);
  const pending = slot.start();
  slot.cancel();
  assert.equal(pending.signal.aborted, true);
  assert.equal(pending.finish(), false);
});
