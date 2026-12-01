import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareDraftArticle, uploadWechatDraft } from './draft-service.js';

test('prepareDraftArticle keeps qpic images and strips remote images with warnings', () => {
  const prepared = prepareDraftArticle({
    title: '  一篇  测试文章 ',
    author: '作者',
    digest: '摘要',
    content: '# 标题\n\n正文\n\n![本地](https://mmbiz.qpic.cn/a.png)\n\n![外链](https://example.com/b.png)\n\n<img src="https://example.com/c.png">',
  });
  assert.equal(prepared.article.title, '一篇 测试文章');
  assert.match(prepared.article.content, /mmbiz\.qpic\.cn\/a\.png/);
  assert.doesNotMatch(prepared.article.content, /example\.com/);
  assert.equal(prepared.warnings.length, 2);
  assert.equal(prepared.strippedImageCount, 2);
});

test('prepareDraftArticle rejects missing title, empty content and oversized input', () => {
  assert.throws(() => prepareDraftArticle({ content: '正文' }), /缺少文章标题/);
  assert.throws(() => prepareDraftArticle({ title: '标题', content: '  ' }), /缺少文章正文/);
  assert.throws(() => prepareDraftArticle({ title: '标题', content: 'a'.repeat(100_001) }), /正文过长/);
  assert.throws(() => prepareDraftArticle({ title: '标'.repeat(65), content: '正文' }), /不能超过 64 字/);
});

test('prepareDraftArticle rejects content that only contains external images', () => {
  assert.throws(() => prepareDraftArticle({ title: '标题', content: '![外链](https://example.com/a.png)' }), /正文为空/);
});

test('uploadWechatDraft calls createDraft, saves the local record and audits once', async () => {
  const drafts = [];
  const audits = [];
  const store = {
    saveWechatDraft: draft => { drafts.push(draft); return draft; },
    addAudit: audit => { audits.push(audit); return audit; },
  };
  const calls = [];
  const publisher = {
    configured: true,
    execute: async (action, input) => {
      calls.push({ action, input });
      return { draftId: 'draft-1', thumbMediaId: 'cover-resolved', mode: 'live' };
    },
  };
  const result = await uploadWechatDraft({
    publisher,
    store,
    input: { title: '标题', content: '# 标题\n\n正文', author: '作者', digest: '摘要' },
  });
  assert.equal(result.mediaId, 'draft-1');
  assert.equal(result.thumbMediaId, 'cover-resolved');
  assert.equal(calls[0].action, 'createDraft');
  assert.equal(calls[0].input.article.content, '# 标题\n\n正文');
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].status, 'draft');
  assert.equal(drafts[0].mediaId, 'draft-1');
  assert.equal(drafts[0].cover, 'cover-resolved');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'wechat.draft_uploaded');
});

test('uploadWechatDraft refuses to call the API when credentials are missing', async () => {
  const publisher = { configured: false, execute: async () => { throw new Error('should not run'); } };
  await assert.rejects(
    uploadWechatDraft({ publisher, store: {}, input: { title: '标题', content: '正文' } }),
    error => error.code === 'WECHAT_NOT_CONFIGURED' && /设置页保存 AppID/.test(error.message),
  );
});
