import test from 'node:test';
import assert from 'node:assert/strict';
import { createWechatError, describeWechatError } from './wechat-errors.js';
import { resolvePublishMode } from './publish-mode.js';

test('40164 exposes the offending IP and the whitelist path', () => {
  const info = describeWechatError({ errcode: 40164, errmsg: 'invalid ip 203.0.113.7, not in whitelist rid: 1' });
  assert.equal(info.errcode, 40164);
  assert.match(info.message, /IP 白名单/);
  assert.match(info.action, /203\.0\.113\.7/);
  assert.match(info.action, /设置与开发 → 基本配置/);
  assert.equal(info.retryable, false);
});

test('40164 without an IP still gives a workable instruction', () => {
  const info = describeWechatError({ errcode: 40164, errmsg: 'not in whitelist' });
  assert.match(info.action, /IP 白名单/);
  assert.doesNotMatch(info.action, /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/);
});

test('48001 points subscription accounts to draft-only mode', () => {
  const info = describeWechatError({ errcode: 48001, errmsg: 'api unauthorized' });
  assert.match(info.message, /接口权限/);
  assert.match(info.action, /仅生成草稿/);
});

test('40113 explains unsupported cover file type', () => {
  const info = describeWechatError({ errcode: 40113, errmsg: 'unsupported file type hint: [x]' });
  assert.match(info.message, /文件类型不被微信接受/);
  assert.match(info.action, /900×500|重新选定/);
});

test('unknown error codes fall back to the raw errmsg', () => {
  const info = describeWechatError({ errcode: 99999, errmsg: 'something odd' });
  assert.equal(info.errcode, 99999);
  assert.equal(info.message, 'something odd');
  assert.equal(info.action, '');
});

test('createWechatError carries errcode, action and retryable', () => {
  const error = createWechatError({ errcode: 45009, errmsg: 'api freq out of limit' });
  assert.equal(error.errcode, 45009);
  assert.equal(error.retryable, true);
  assert.match(error.message, /^\[45009\]/);
  assert.match(error.message, /频率限制/);
  assert.match(error.action, /每日调用有上限/);
});

test('HTTP failures without an errcode keep the status in the message', () => {
  const error = createWechatError({}, { status: 500, fallback: '获取公众号 access_token 失败' });
  assert.equal(error.errcode, null);
  assert.match(error.message, /HTTP 500/);
});

test('publish mode forces draft-only for subscription accounts', () => {
  assert.equal(resolvePublishMode({ type: '订阅号', publishMode: 'auto' }), 'draft_only');
  assert.equal(resolvePublishMode({ type: '服务号', publishMode: 'draft_only' }), 'draft_only');
  assert.equal(resolvePublishMode({ type: '服务号' }), 'auto');
  assert.equal(resolvePublishMode({}), 'auto');
});
