import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { WECHAT_COLLECTION_PAGE_STATE_SCRIPT, wechatCollectionNavigationScript, wechatPublishedPageUrl } from './wechat-navigation.mjs';

test('publication URL uses only the current WeChat session token and the read-only list route', () => {
  const result = new URL(wechatPublishedPageUrl('https://mp.weixin.qq.com/cgi-bin/home?token=123456789&action=delete&redirect=evil'));
  assert.equal(result.pathname, '/cgi-bin/appmsgpublish');
  assert.deepEqual([...result.searchParams], [['sub', 'list'], ['begin', '0'], ['count', '10'], ['token', '123456789'], ['lang', 'zh_CN']]);
  for (const url of ['https://mp.weixin.qq.com/', 'https://example.com/?token=123456789', 'http://mp.weixin.qq.com/?token=123456789', 'https://mp.weixin.qq.com.evil/?token=123456789', 'https://user:pass@mp.weixin.qq.com/?token=123456789', 'https://mp.weixin.qq.com/?token=invalid']) {
    assert.equal(wechatPublishedPageUrl(url), '');
  }
});

function control(label, { href = '', disabled = false, ariaDisabled = false, hidden = false, ariaLabel = '' } = {}) {
  return {
    innerText: label,
    disabled,
    clicks: 0,
    getBoundingClientRect: () => ({ width: hidden ? 0 : 160, height: hidden ? 0 : 32 }),
    getAttribute: name => ({ href, 'aria-disabled': ariaDisabled ? 'true' : null, 'aria-label': ariaLabel })[name] ?? null,
    click() { this.clicks += 1; },
  };
}

function navigate(pageType, controls, attemptedLabels = []) {
  return vm.runInNewContext(wechatCollectionNavigationScript(pageType, attemptedLabels), {
    URL,
    location: { href: 'https://mp.weixin.qq.com/cgi-bin/home' },
    document: { querySelectorAll: selector => selector === 'iframe,frame' || selector === '.icon_top_menu' ? [] : controls },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
  });
}

for (const [pageType, target] of [['published', '已发表'], ['drafts', '草稿箱'], ['analytics', '图文分析']]) {
  test(`${pageType} collection selects only its corresponding read-only menu`, () => {
    const controls = ['草稿箱', '已发表', '图文分析', '内容管理', '数据'].map(label => control(label));
    const result = navigate(pageType, controls);
    assert.equal(result.moved, true);
    assert.equal(result.label, target);
    assert.deepEqual(controls.filter(item => item.clicks).map(item => item.innerText), [target]);
  });
}

test('collection navigation rejects outside URLs, insecure URLs and disabled or hidden controls', () => {
  const blocked = [
    control('已发表', { href: 'https://example.com/articles' }),
    control('已发表', { href: 'https://mp.weixin.qq.com.example.com/articles' }),
    control('已发表', { href: 'http://mp.weixin.qq.com/articles' }),
    control('已发表', { href: 'javascript:alert(1)' }),
    control('已发表', { disabled: true }),
    control('已发表', { ariaDisabled: true }),
    control('已发表', { hidden: true }),
  ];
  const allowed = control('已发表', { href: '/cgi-bin/appmsg?action=list' });
  const result = navigate('published', [...blocked, allowed]);
  assert.equal(result.moved, true);
  assert.equal(allowed.clicks, 1);
  assert.ok(blocked.every(item => item.clicks === 0));
});

test('after a target click navigation waits without closing its parent menu', () => {
  const published = control('已发表');
  const content = control('内容管理');
  const first = navigate('published', [published, content]);
  assert.equal(first.label, '已发表');
  const second = navigate('published', [published, content], [first.label]);
  assert.equal(second.moved, false);
  assert.equal(second.stage, 'waiting_for_page');
  assert.equal(published.clicks, 1);
  assert.equal(content.clicks, 0);
});

test('title identifies the official menu span even when its text includes a badge', () => {
  const item = control('发表记录 2', { href: 'javascript:;' });
  const original = item.getAttribute;
  item.getAttribute = name => name === 'title' ? '发表记录' : original(name);
  assert.equal(navigate('published', [item]).label, '发表记录');
});

test('clicks the actual link instead of a wrapper inheriting the same text', () => {
  const wrapper = control('发表记录');
  const link = control('发表记录');
  link.matches = () => true;
  assert.equal(navigate('published', [wrapper, link]).label, '发表记录');
  assert.equal(wrapper.clicks, 0);
  assert.equal(link.clicks, 1);
});

test('offscreen, transparent and ancestor-hidden entries are not clicked', () => {
  const offscreen = control('发表记录');
  offscreen.getBoundingClientRect = () => ({ left: -200, right: -40, top: 0, bottom: 32, width: 160, height: 32 });
  const hidden = control('发表记录');
  hidden.parentElement = { getAttribute: name => name === 'aria-hidden' ? 'true' : null };
  assert.equal(navigate('published', [offscreen, hidden]).moved, false);
  assert.equal(offscreen.clicks + hidden.clicks, 0);
});

test('global navigation is expanded once using its accessible label', () => {
  const toggle = control('', { ariaLabel: '展开导航' });
  const first = navigate('published', [toggle]);
  assert.equal(first.label, '__expand_global_navigation__');
  assert.equal(navigate('published', [toggle], [first.label]).moved, false);
  assert.equal(toggle.clicks, 1);
});

test('page snapshot normalizes whitespace in official current-menu titles', () => {
  const item = control('  发表记录\n  12  ');
  const state = vm.runInNewContext(WECHAT_COLLECTION_PAGE_STATE_SCRIPT, {
    document: { title: '公众号', querySelectorAll: selector => selector.startsWith('h1,h2') ? [item] : [] },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  });
  assert.equal(state.headings[0], '发表记录 12');
});

test('collection can reveal a collapsed category before selecting the article submenu', () => {
  const category = control('内容与互动');
  const first = navigate('drafts', [category]);
  assert.equal(first.label, '内容与互动');
  const drafts = control('草稿箱', { href: 'https://mp.weixin.qq.com/cgi-bin/draft' });
  const second = navigate('drafts', [category, drafts], [first.label]);
  assert.equal(second.label, '草稿箱');
  assert.equal(category.clicks, 1);
  assert.equal(drafts.clicks, 1);
});

test('collection never activates publishing, deleting, sending or editing actions', () => {
  const controls = ['发布', '立即发布', '发表', '群发', '发送', '删除', '删除全部', '编辑', '新建图文', '发表记录删除'].map(label => control(label));
  for (const pageType of ['published', 'drafts', 'analytics']) {
    assert.equal(navigate(pageType, controls).moved, false);
  }
  assert.ok(controls.every(item => item.clicks === 0));
});

test('collection menu labels support whitespace and accessible labels without loose substring matches', () => {
  const broadLabel = control('查看图文分析并删除');
  const accessibleLabel = control('', { ariaLabel: '  图文分析  ' });
  const result = navigate('analytics', [broadLabel, accessibleLabel]);
  assert.equal(result.label, '图文分析');
  assert.equal(accessibleLabel.clicks, 1);
  assert.equal(broadLabel.clicks, 0);
});

test('navigation script rejects unsupported collection types', () => {
  assert.throws(() => wechatCollectionNavigationScript('publish'), /不支持/);
});
