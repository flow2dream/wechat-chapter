import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractWechatArticleTitle,
  extractWechatDateLabel,
  inferWechatMetricName,
  isWechatAuthenticatedEvidence,
  inferWechatPageType,
  isWechatDateLabel,
  parseWechatArticleDate,
  resolveWechatPageStatus,
} from './wechat/page.mjs';

test('WeChat page detection ignores generic navigation text and uses page headings or table headers', () => {
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['数据'], tableHeaders: [] }), '');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['草稿箱'] }), 'drafts');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['图文分析'] }), 'analytics');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', tableHeaders: ['文章标题', '阅读人数'] }), 'analytics');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/appmsg', title: '公众号' }), 'published');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list', title: '公众号', tableHeaders: ['文章标题', '阅读次数', '分享'] }), 'published');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/appmsg', title: '公众号', headings: ['发表记录'], tableHeaders: ['文章标题', '阅读人数'] }), 'published');
});

test('published card lines keep the article title and infer the latest past year for a short date', () => {
  const lines = ['09月23日', '已发表', '月饼卖不动，卖不动的到底是什么', '4', '2'];
  const reference = new Date('2026-11-30T04:00:00.000Z'); // 上海 12:00
  assert.equal(isWechatDateLabel(lines[0]), true);
  assert.equal(extractWechatDateLabel(lines), '09月23日');
  // 日历日按 Asia/Shanghai 墙钟解析，避免容器 UTC 把「今天 18:50」解错。
  assert.equal(parseWechatArticleDate('09月23日', reference), '2026-09-22T16:00:00.000Z');
  assert.equal(parseWechatArticleDate('12月30日', reference), '2025-12-29T16:00:00.000Z');
  assert.equal(parseWechatArticleDate('09月23日', new Date('2026-01-02T04:00:00.000Z')), '2025-09-22T16:00:00.000Z');
  assert.equal(extractWechatArticleTitle(lines), '月饼卖不动，卖不动的到底是什么');
  assert.equal(parseWechatArticleDate('2026年09月23日'), '2026-09-22T16:00:00.000Z');
  assert.equal(extractWechatArticleTitle(['2026-09-23 12:30:00', '已发表', '标题正文说明']), '标题正文说明');
  assert.equal(extractWechatArticleTitle(['09月23日', '已发表', '短标题']), '短标题');
  assert.equal(extractWechatArticleTitle(['09月23日', '已发表', '内容管理']), '');
  assert.equal(extractWechatArticleTitle(['09月23日', '已发表', '收起']), '');
  assert.equal(extractWechatArticleTitle(['Copyright © 2012-2026 Tencent. All Rights Reserved.', '已发表']), '');
});

test('published cards parse 今天/昨天 with Shanghai wall-clock time', () => {
  const reference = new Date('2026-12-01T10:58:00.000Z'); // 上海 18:58
  assert.equal(isWechatDateLabel('今天 18:50'), true);
  assert.equal(extractWechatDateLabel(['今天 18:50', '已发表', 'MCP不再只是插头']), '今天 18:50');
  assert.equal(parseWechatArticleDate('今天 18:50', reference), '2026-12-01T10:50:00.000Z');
  assert.equal(parseWechatArticleDate('昨天 09:05', reference), '2026-11-30T01:05:00.000Z');
  assert.equal(extractWechatArticleTitle(['今天 18:50', '已发表', 'MCP不再只是插头：它开始发技能']), 'MCP不再只是插头：它开始发技能');
});

test('WeChat metric names are inferred only from explicit semantic labels', () => {
  assert.equal(inferWechatMetricName('weui-icon-read-count'), '阅读量');
  assert.equal(inferWechatMetricName('aria-label="点赞"'), '点赞人数');
  assert.equal(inferWechatMetricName('4'), '');
});

test('识别发表记录分享图标与旧表头，排除其他操作、分项和比例', () => {
  for (const name of ['分享转发次数', '分享（次）', '转发次数', 'share_count', 'weui-icon-share-pv']) {
    assert.equal(inferWechatMetricName(name), '分享次数', name);
  }
  for (const name of ['分享人数', '分享/转发人数', '转发（人）', 'share_user', 'weui-icon-share-uv']) {
    assert.equal(inferWechatMetricName(name), '分享人数', name);
  }
  for (const name of ['分享', '转发', 'weui-icon-share', 'appmsg-share', '#appmsg-share', 'weui-desktop-icon__appmsg-share']) assert.equal(inferWechatMetricName(name), '分享', name);
  assert.equal(inferWechatMetricName('weui-icon-inread'), '在看人数');
  for (const name of ['分享率', '分享后阅读人数', '分享到朋友圈次数', '群聊转发人数', '分享人数占比', 'share_count_rate', 'preview', 'appmsg-forward', 'weui-desktop-icon_appmsg-forward', 'appmsg-underline']) {
    assert.equal(inferWechatMetricName(name), '', name);
  }
});

test('WeChat logged-in evidence prioritizes account/dashboard markers over login copy', () => {
  assert.equal(isWechatAuthenticatedEvidence({ tokenPresent: true, dashboardMarker: true }), true);
  assert.equal(isWechatAuthenticatedEvidence({ tokenPresent: true, accountMarker: true }), true);
  assert.equal(isWechatAuthenticatedEvidence({ logoutVisible: true }), true);
  assert.equal(isWechatAuthenticatedEvidence({ tokenPresent: true }), false);
  assert.equal(isWechatAuthenticatedEvidence({ loginCopyVisible: true }), false);
});

test('hidden persistent WeChat sessions stay authenticated and can be collected without opening the admin view', () => {
  assert.deepEqual(resolveWechatPageStatus({
    viewAvailable: true,
    visible: false,
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
    allowedUrl: true,
    authenticated: true,
  }), { status: 'page_loaded', loggedIn: true });
  assert.deepEqual(resolveWechatPageStatus({
    viewAvailable: true,
    visible: false,
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
    allowedUrl: true,
    loading: true,
    authenticated: true,
  }), { status: 'loading', loggedIn: false });
});

test('发表记录按上海自然日解析星期、前天、跨年和周日', () => {
  const ref = new Date('2026-01-01T16:32:00Z'); // 周五 00:32
  assert.equal(parseWechatArticleDate('星期三 17:48',ref), '2025-12-31T09:48:00.000Z');
  assert.equal(parseWechatArticleDate('周日 09:42',ref), '2025-12-28T01:42:00.000Z');
  assert.equal(parseWechatArticleDate('前天 17:48',ref), '2025-12-31T09:48:00.000Z');
  assert.equal(parseWechatArticleDate('星期五 17:48',ref), null);
  assert.equal(parseWechatArticleDate('星期三 24:01',ref), null);
  assert.equal(extractWechatArticleTitle(['星期三 17:48','已发表','周日更新公告']), '周日更新公告');
});
