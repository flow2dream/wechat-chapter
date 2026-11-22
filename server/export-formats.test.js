import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWechatPasteHtml, buildMarkdownExport, adaptArticleForPlatform, checkWechatHtmlIntegrity, platformTargets, getPlatformTarget } from './export-formats.js';

const article = {
  id: 'a1',
  title: '一次真实的产品上线复盘',
  digest: '三个关键决定，和一个差点翻车的瞬间。',
  author: '稿序编辑部',
  status: '草稿',
  styleId: 'clean',
  content: [
    '# 一次真实的产品上线复盘',
    '',
    '上周四晚上十点，我们把新版本推到了生产环境。',
    '',
    '## 决定一：推迟一周',
    '',
    '压测数据比预期差了 30%，我们决定推迟一周修完连接池问题再上。',
    '',
    '## 决定二：保留旧入口',
    '',
    '旧入口保留两周，用户可以随时回去，数据没有掉。',
    '',
    '## 决定三：只发一半流量',
    '',
    '灰度 50% 观察一晚，第二天全量。当晚报警群很安静。',
  ].join('\n'),
};

test('wechat paste html renders inline styles and passes integrity', () => {
  const result = buildWechatPasteHtml(article);
  assert.ok(result.html);
  assert.match(result.html, /<section[^>]*style="/);
  // 微信编辑器会剥离 style 标签，样式必须内联
  assert.doesNotMatch(result.html, /<style[\s>]/);
  assert.ok(result.integrity.ok, JSON.stringify(result.integrity.problems));
  assert.equal(result.integrity.imageCount, 0);
  assert.equal(result.warning, '');
});

test('integrity check rejects external images but allows qpic and local media', () => {
  const external = checkWechatHtmlIntegrity({ ...article, content: `![x](https://example.com/a.png)` });
  assert.equal(external.ok, false);
  assert.ok(external.problems.some(item => item.level === 'error' && item.message.includes('外链')));

  const qpic = checkWechatHtmlIntegrity({ ...article, content: '![x](https://mmbiz.qpic.cn/mmbiz_png/abc/123)' });
  assert.equal(qpic.ok, true);

  const local = checkWechatHtmlIntegrity({ ...article, content: '![x](/api/media/0f0e0d0c-1111-2222-3333-444455556666/file)' });
  assert.equal(local.ok, true);
  assert.ok(local.problems.some(item => item.level === 'warning' && item.message.includes('本机素材')));

  const localHtml = buildWechatPasteHtml({ ...article, content: '![x](/api/media/0f0e0d0c-1111-2222-3333-444455556666/file)' });
  assert.match(localHtml.warning, /先创建公众号草稿/);
});

test('buildWechatPasteHtml throws on empty content instead of returning empty html', () => {
  assert.throws(() => buildWechatPasteHtml({ ...article, content: '' }), /正文为空/);
  assert.throws(() => buildWechatPasteHtml({ ...article, content: '![x](https://cdn.example.com/x.png)' }), /外链图片/);
});

test('markdown export includes metadata header and original body', () => {
  const markdown = buildMarkdownExport(article);
  assert.match(markdown, /^# 一次真实的产品上线复盘/);
  assert.match(markdown, /> 三个关键决定/);
  assert.match(markdown, /- 作者：稿序编辑部/);
  assert.ok(markdown.includes('## 决定二：保留旧入口'));
});

test('xiaohongshu adaptation produces short body with emoji and topic tags', () => {
  const result = adaptArticleForPlatform(article, 'xiaohongshu');
  assert.equal(result.platform, 'xiaohongshu');
  assert.ok(result.body.length <= 1000);
  assert.match(result.body, /#一次真实/);
  assert.ok(result.body.includes('📌') || result.body.includes('✅'));
  assert.match(result.note, /小红书/);
  // 正文里不应再保留 Markdown 小标题语法
  assert.doesNotMatch(result.body, /^#{1,3}\s/m);
});

test('toutiao adaptation keeps section structure', () => {
  const result = adaptArticleForPlatform(article, 'toutiao');
  assert.ok(result.body.includes('**决定一：推迟一周**'));
  assert.ok(result.body.length > article.digest.length);
  assert.ok(result.length > 100);
});

test('zhihu adaptation keeps full argument structure with headings', () => {
  const result = adaptArticleForPlatform(article, 'zhihu');
  assert.ok(result.body.includes('## 决定一：推迟一周'));
  assert.ok(result.length > 100);
});

test('long titles are truncated per platform limit', () => {
  const longTitle = '这是一个特别长的文章标题用来验证各平台标题长度限制是否被正确执行';
  const xhs = adaptArticleForPlatform({ ...article, title: longTitle }, 'xiaohongshu');
  assert.ok(xhs.title.length <= 20);
  assert.ok(xhs.title.endsWith('…'));
  const toutiao = adaptArticleForPlatform({ ...article, title: longTitle }, 'toutiao');
  assert.ok(toutiao.title.length <= 30);
});

test('first section heading equal to article title is not repeated in body', () => {
  const result = adaptArticleForPlatform(article, 'xiaohongshu');
  // 标题行 + 话题标签各出现一次是预期的；正文小标题不应再重复一次。
  // 排除标题行（📌 前缀）与话题标签行，只看真正的正文段落
  const bodyOnly = result.body.split('\n').filter(line => !line.startsWith('#') && !line.startsWith('📌')).join('\n');
  const occurrences = bodyOnly.split('一次真实的产品上线复盘').length - 1;
  assert.equal(occurrences, 0, `正文不应重复标题，实际 ${occurrences} 次`);
});

test('image caption lines are dropped from plain-text platform bodies', () => {
  const withCaption = {
    ...article,
    content: '## 决定一\n\n![概念图](/api/media/0f0e0d0c-1111-2222-3333-444455556666/file)\n\n*概念图 · 测试素材*\n\n推迟一周修完连接池问题。',
  };
  const result = adaptArticleForPlatform(withCaption, 'xiaohongshu');
  assert.equal(result.body.includes('测试素材'), false, '图片说明行不应进入平台正文');
  assert.ok(result.body.includes('推迟一周'));
});

test('topic tags use whole phrases instead of cross-word fragments', () => {
  const result = adaptArticleForPlatform(article, 'xiaohongshu');
  const tags = result.body.split('\n').filter(line => line.trim().startsWith('#'));
  assert.ok(tags.length > 0, '需要话题标签');
  // 跨词碎片：「的」「和」「在」等虚词结尾，或长度不足 2 的切片
  assert.equal(tags.some(line => /#[^\s#]{1,2}(?=\s|$)/.test(line) && /[的了和与在把被让给对从就都还也很更最]\s/.test(line)), false, `标签不应含跨词碎片：${tags.join(' ')}`);
});

test('article tags are preferred as topic tags when provided', () => {
  const tagged = { ...article, tags: ['AI Agent', '工作流'] };
  const result = adaptArticleForPlatform(tagged, 'xiaohongshu');
  assert.ok(result.body.includes('#AI Agent'));
  assert.ok(result.body.includes('#工作流'));
});

test('unknown platform id is rejected', () => {
  assert.throws(() => getPlatformTarget('nope'), /不支持的平台/);
  assert.throws(() => adaptArticleForPlatform(article, ''), /不支持的平台/);
  assert.ok(platformTargets.length >= 3);
  const ids = platformTargets.map(item => item.id);
  assert.deepEqual([...new Set(ids)], ids);
});

test('empty article content is rejected for platform export', () => {
  assert.throws(() => adaptArticleForPlatform({ ...article, content: '' }, 'zhihu'), /正文为空/);
});
