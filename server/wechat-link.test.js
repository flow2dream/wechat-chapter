import test from 'node:test';
import assert from 'node:assert/strict';
import { safeWechatArticleUrl } from './wechat/link.mjs';

test('safe WeChat article URLs redact sensitive query fields and reject other paths', () => {
  assert.equal(safeWechatArticleUrl('https://mp.weixin.qq.com/s/abc?token=secret&source=share#top'), 'https://mp.weixin.qq.com/s/abc?source=share');
  assert.equal(safeWechatArticleUrl('https://mp.weixin.qq.com/cgi-bin/home?token=1'), '');
  assert.equal(safeWechatArticleUrl('https://example.com/s/abc'), '');
  assert.equal(safeWechatArticleUrl('https://user@mp.weixin.qq.com/s/abc'), '');
});
