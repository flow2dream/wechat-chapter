import test from 'node:test';
import assert from 'node:assert/strict';
import { findRealPhoto, photoGroupFor } from './illustration-photos.js';

test('按文章主题选择真实照片分类', () => {
  assert.equal(photoGroupFor('家庭采购 群聊 清单'), 'shopping');
  assert.equal(photoGroupFor('DeepSeek Harness 工具调用 评测'), 'technology');
  assert.equal(photoGroupFor('团队 协作 工作流程'), 'workplace');
  assert.equal(photoGroupFor('随便写点什么'), 'general');
});

test('真实照片库返回可追溯的实拍照片且跨位置去重', async () => {
  delete process.env.ILLUSTRATION_REAL_PHOTO_DISABLED;
  const calls = [];
  const usedKeys = new Set();
  const importImpl = async (url, options) => {
    calls.push(url);
    return { id: `photo-${calls.length}`, url: `/api/media/photo-${calls.length}/file`, source: options.source, caption: options.caption };
  };
  const first = await findRealPhoto({ query: '家庭采购 群聊', brief: '家庭群聊汇总采购清单', title: '家庭采购群助手', usedKeys, importImpl });
  assert.equal(first.illustrationOrigin, 'photo-catalog');
  assert.equal(first.illustrationKind, 'photo');
  assert.match(first.source, /Unsplash 实拍照片/);
  assert.match(first.illustrationImageUrl, /images\.unsplash\.com/);
  usedKeys.add(first.illustrationKey);
  const second = await findRealPhoto({ query: '家庭采购 群聊', brief: '家庭群聊汇总采购清单', title: '家庭采购群助手', usedKeys, importImpl });
  assert.ok(second);
  assert.notEqual(second.illustrationKey, first.illustrationKey);
  assert.equal(new Set([first.illustrationKey, second.illustrationKey]).size, 2);
});

test('显式禁用真实照片库时不联网', async () => {
  process.env.ILLUSTRATION_REAL_PHOTO_DISABLED = '1';
  let called = false;
  const item = await findRealPhoto({ query: '家庭采购 群聊', importImpl: async () => { called = true; throw new Error('不应下载'); } });
  assert.equal(item, null);
  assert.equal(called, false);
  delete process.env.ILLUSTRATION_REAL_PHOTO_DISABLED;
});
