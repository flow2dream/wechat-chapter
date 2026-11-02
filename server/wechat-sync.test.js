import test from 'node:test';
import assert from 'node:assert/strict';
import { validateWechatSyncPayload } from './wechat-sync.js';

const base = {
  sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg', pageType: 'published', accountId: 'identity-test',
  capturedAt: '2026-11-01T08:00:00.000Z', items: [{ externalId: 'row-before', title: '身份测试', url: 'https://mp.weixin.qq.com/s?__biz=account-a&mid=42&idx=1&sn=first&scene=1' }],
};
const normalize = item => validateWechatSyncPayload({ ...base, items: [{ ...base.items[0], ...item }] }).items[0];

test('WeChat identity prioritizes article identifiers over DOM IDs and share tracking', () => {
  assert.equal(normalize({}).identityKey, normalize({ externalId: 'row-after', url: 'https://mp.weixin.qq.com/s?scene=999&idx=1&sn=changed&mid=42&__biz=account-a#tracking' }).identityKey);
  assert.notEqual(normalize({}).identityKey, normalize({ url: 'https://mp.weixin.qq.com/s?__biz=account-a&mid=42&idx=2' }).identityKey);
  assert.notEqual(normalize({}).identityKey, normalize({ url: 'https://mp.weixin.qq.com/s?__biz=account-b&mid=42&idx=1' }).identityKey);
});

test('WeChat short article links ignore share query fields when deriving identity', () => {
  assert.equal(normalize({ url: 'https://mp.weixin.qq.com/s/short-link?scene=1' }).identityKey, normalize({ externalId: 'another-row', url: 'https://mp.weixin.qq.com/s/short-link?from=timeline#anchor' }).identityKey);
});

test('WeChat missing identifiers use title and publication date instead of one shared empty key', () => {
  const first = normalize({ externalId: '', url: '', title: '第一篇', publishedAt: '2026-10-31T08:00:00.000Z' });
  assert.equal(first.identityKey, normalize({ externalId: '', url: '', title: '第一篇', publishedAt: '2026-10-31T08:00:00.000Z' }).identityKey);
  assert.notEqual(first.identityKey, normalize({ externalId: '', url: '', title: '第二篇', publishedAt: '2026-10-31T08:00:00.000Z' }).identityKey);
  assert.notEqual(first.identityKey, normalize({ externalId: '', url: '', title: '第一篇', publishedAt: '2026-10-30T08:00:00.000Z' }).identityKey);
});

test('WeChat normalization removes sensitive URL query fields and rejects embedded credentials', () => {
  const payload = validateWechatSyncPayload({ ...base, sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg?token=test-only#account', items: [{ ...base.items[0], url: 'https://mp.weixin.qq.com/s/short-link?access_token=test-only&key=test-only&scene=1#tracking' }] });
  assert.equal(payload.sourceUrl, 'https://mp.weixin.qq.com/cgi-bin/appmsg');
  assert.equal(payload.items[0].url, 'https://mp.weixin.qq.com/s/short-link?scene=1');
  assert.throws(() => normalize({ url: 'https://user:password@mp.weixin.qq.com/s/article' }), /WeChat article URL/);
});
