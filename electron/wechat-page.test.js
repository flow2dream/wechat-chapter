import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import {
  extractWechatArticleTitle,
  extractWechatDateLabel,
  inferWechatMetricName,
  isWechatAuthenticatedEvidence,
  inferWechatPageType,
  isWechatDateLabel,
  parseWechatArticleDate,
  resolveWechatPageStatus,
} from './wechat-page.mjs';

test('WeChat page detection ignores generic navigation text and uses page headings or table headers', () => {
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['数据'], tableHeaders: [] }), '');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['草稿箱'] }), 'drafts');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', headings: ['图文分析'] }), 'analytics');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/frame', title: '公众号', tableHeaders: ['文章标题', '阅读人数'] }), 'analytics');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/appmsg', title: '公众号' }), 'published');
  assert.equal(inferWechatPageType({ url: 'https://mp.weixin.qq.com/cgi-bin/appmsg', title: '公众号', headings: ['发表记录'], tableHeaders: ['文章标题', '阅读人数'] }), 'published');
});

test('published card lines keep the article title and do not guess a year from a short date', () => {
  const lines = ['09月23日', '已发表', '月饼卖不动，卖不动的到底是什么', '4', '2'];
  assert.equal(isWechatDateLabel(lines[0]), true);
  assert.equal(extractWechatDateLabel(lines), '09月23日');
  assert.equal(parseWechatArticleDate('09月23日'), null);
  assert.equal(extractWechatArticleTitle(lines), '月饼卖不动，卖不动的到底是什么');
  assert.equal(parseWechatArticleDate('2026年09月23日'), new Date(2026, 8, 23).toISOString());
  assert.equal(extractWechatArticleTitle(['2026-09-23 12:30:00', '已发表', '标题正文说明']), '标题正文说明');
  assert.equal(extractWechatArticleTitle(['09月23日', '已发表', '短标题']), '短标题');
  assert.equal(extractWechatArticleTitle(['09月23日', '已发表', '内容管理']), '');
  assert.equal(extractWechatArticleTitle(['09月23日', '已发表', '收起']), '');
  assert.equal(extractWechatArticleTitle(['Copyright © 2012-2026 Tencent. All Rights Reserved.', '已发表']), '');
});

test('WeChat metric names are inferred only from explicit semantic labels', () => {
  assert.equal(inferWechatMetricName('weui-icon-read-count'), '阅读人数');
  assert.equal(inferWechatMetricName('aria-label="点赞"'), '点赞人数');
  assert.equal(inferWechatMetricName('4'), '');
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

test('embedded WeChat DOM extractor compiles after template-string escaping', () => {
  const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8');
  const ast = parse(source, { sourceType: 'module' });
  let extractorScript = '';
  let advanceScript = '';
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && node.init?.type === 'TemplateLiteral') {
      const script = node.init.quasis.map(part => part.value.cooked).join('');
      if (node.id?.name === 'extractorScript') {
        assert.equal(node.init.expressions.length, 0);
        extractorScript = script;
      }
      if (node.id?.name === 'WECHAT_LIST_ADVANCE_SCRIPT') {
        assert.equal(node.init.expressions.length, 0);
        advanceScript = script;
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(ast.program);
  assert.ok(extractorScript.includes('dateToken'));
  assert.ok(extractorScript.includes('all rights reserved'));
  assert.ok(advanceScript.includes('scrollHeight'));
  assert.ok(advanceScript.includes('document.scrollingElement'));
  assert.doesNotThrow(() => parse(extractorScript, { sourceType: 'script' }));
  assert.doesNotThrow(() => new Function(extractorScript));
  assert.doesNotThrow(() => parse(advanceScript, { sourceType: 'script' }));
  assert.doesNotThrow(() => new Function(advanceScript));
});
