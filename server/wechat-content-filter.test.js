import test from 'node:test';
import assert from 'node:assert/strict';
import { isWechatArticleTitle } from './wechat-content-filter.js';
test('reject interface labels and footer text without excluding articles about those subjects', () => {
  for (const title of ['收起', '互动管理', '素材库', '已删除', ' Copyright © 2012-2026 Tencent. All Rights Reserved. ', '已发表', '123']) assert.equal(isWechatArticleTitle(title), false, title);
  for (const title of ['如何做好互动管理', '素材库的整理方法', '已删除的文件如何恢复', '收起焦虑，开始写作', '「2026年04月25日 今日科技热点汇总」']) assert.equal(isWechatArticleTitle(title), true, title);
});
