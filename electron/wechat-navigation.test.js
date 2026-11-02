import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { wechatCollectionNavigationScript } from './wechat-navigation.mjs';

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
    document: { querySelectorAll: () => controls },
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

test('attempted labels prevent clicking the same collection menu repeatedly', () => {
  const published = control('已发表');
  const content = control('内容管理');
  const first = navigate('published', [published, content]);
  assert.equal(first.label, '已发表');
  const second = navigate('published', [published, content], [first.label]);
  assert.equal(second.label, '内容管理');
  const third = navigate('published', [published, content], [first.label, second.label]);
  assert.equal(third.moved, false);
  assert.equal(published.clicks, 1);
  assert.equal(content.clicks, 1);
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
