import test from 'node:test';
import assert from 'node:assert/strict';
import { inferWechatPageType } from './wechat-page.mjs';

test('WeChat page detection ignores generic navigation text and uses page headings or table headers', () => {
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['数据'], tableHeaders: [] }), '');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['草稿箱'] }), 'drafts');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['图文分析'] }), 'analytics');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', tableHeaders: ['文章标题', '阅读人数'] }), 'analytics');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/appmsg', title: '公众号' }), 'published');
});
