import test from 'node:test';
import assert from 'node:assert/strict';
import { articleFieldLimits, articleStatuses, normalizeArticleInput, normalizeArticlePatch } from './article-patch.js';

test('articleStatuses 只包含文章库已知的四个状态', () => {
  assert.deepEqual(articleStatuses, ['草稿', '待审核', '退回修改', '已发布']);
});

test('normalizeArticleInput 截断标题、作者、摘要并补齐默认状态', () => {
  const fields = normalizeArticleInput({
    title: `  ${'t'.repeat(200)}`,
    author: 'a'.repeat(200),
    digest: 'd'.repeat(300),
    content: '正文内容',
  }, { status: '草稿' });
  assert.equal(fields.title.length, articleFieldLimits.title);
  assert.equal(fields.author.length, articleFieldLimits.author);
  assert.equal(fields.digest.length, articleFieldLimits.digest);
  assert.equal(fields.title.startsWith('t'), true);
  assert.equal(fields.content, '正文内容');
  assert.equal(fields.status, '草稿');
});

test('normalizeArticleInput 缺省字段落为空串，不产生 undefined', () => {
  const fields = normalizeArticleInput({}, { status: '草稿' });
  assert.deepEqual(fields, { title: '', author: '', digest: '', content: '', status: '草稿' });
});

test('normalizeArticleInput 拒绝非法状态、超长正文与非文本字段', () => {
  assert.throws(() => normalizeArticleInput({ title: 'x' }, { status: '已发布中' }), /文章状态无效/);
  assert.throws(() => normalizeArticleInput({ content: 'x'.repeat(articleFieldLimits.content + 1) }), /正文超过/);
  assert.throws(() => normalizeArticleInput({ content: 42 }), /正文必须是文本/);
  assert.throws(() => normalizeArticleInput({ title: 42 }), /标题必须是文本/);
  assert.throws(() => normalizeArticleInput(null), /文章数据格式无效/);
  assert.throws(() => normalizeArticleInput([]), /文章数据格式无效/);
});

test('normalizeArticleInput 允许正文刚好等于上限', () => {
  const content = 'x'.repeat(articleFieldLimits.content);
  assert.equal(normalizeArticleInput({ content }).content.length, articleFieldLimits.content);
});

test('normalizeArticlePatch 只接受白名单字段，未知字段被忽略', () => {
  const current = { id: 'a1', title: '原标题', content: '原正文', status: '草稿', createdAt: '2026-01-01T00:00:00.000Z' };
  const patch = normalizeArticlePatch(current, {
    title: '新标题',
    status: '待审核',
    id: 'hijack',
    createdAt: '1999-01-01T00:00:00.000Z',
    topicId: 'x',
    sourceReferences: ['y'],
  });
  assert.deepEqual(patch, { title: '新标题', status: '待审核' });
});

test('normalizeArticlePatch 拒绝非法状态与超长正文', () => {
  const current = { id: 'a1', status: '草稿' };
  assert.throws(() => normalizeArticlePatch(current, { status: '已提交' }), /文章状态无效/);
  assert.throws(() => normalizeArticlePatch(current, { content: 'x'.repeat(articleFieldLimits.content + 1) }), /正文超过/);
  assert.throws(() => normalizeArticlePatch(current, { content: {} }), /正文必须是文本/);
  assert.throws(() => normalizeArticlePatch(current, { media: 'not-an-array' }), /素材列表格式无效/);
  assert.throws(() => normalizeArticlePatch(current, { revisions: {} }), /修改记录格式无效/);
  assert.throws(() => normalizeArticlePatch(current, { cover: 42 }), /封面素材 ID 必须是文本/);
});

test('normalizeArticlePatch 空补丁不改动任何字段', () => {
  const current = { id: 'a1', title: '原标题', status: '草稿' };
  assert.deepEqual(normalizeArticlePatch(current, {}), {});
});

test('normalizeArticlePatch 缺少文章时直接报错', () => {
  assert.throws(() => normalizeArticlePatch(null, {}), /文章不存在/);
  assert.throws(() => normalizeArticlePatch({ id: 'a1' }, null), /文章数据格式无效/);
});

test('normalizeArticlePatch 把修改记录限制在最近五条', () => {
  const current = { id: 'a1' };
  const patch = normalizeArticlePatch(current, { revisions: Array.from({ length: 9 }, (_, index) => ({ id: `r${index}` })) });
  assert.equal(patch.revisions.length, 5);
  assert.equal(patch.revisions[0].id, 'r4');
});
