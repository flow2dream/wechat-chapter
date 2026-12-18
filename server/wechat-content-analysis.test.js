import test from 'node:test';
import assert from 'node:assert/strict';
import { detailMetrics, matchAnalysisRows } from './wechat/content-analysis.mjs';
import { toArticleCard } from './wechat-data.js';
const article={title:'某篇 文章',accountId:'wechat-account',pageType:'published',publishedAt:'2026-12-15T18:22:00Z',url:'https://mp.weixin.qq.com/s/example'};
const row={title:'某篇\u00a0文章', day:'2026-12-16'};
test('单篇分析必须按账号、完整标题和上海发表日唯一匹配',()=>{
  assert.equal(matchAnalysisRows([row],[article]).length,1);
  assert.equal(matchAnalysisRows([row,row],[article]).length,0);
  assert.equal(matchAnalysisRows([row],[article,{...article,url:'https://mp.weixin.qq.com/s/other'}]).length,0);
  for(const override of [{accountId:'other'},{url:''},{publishedAt:null},{title:'某篇'},{pageType:'drafts'}]) {
    assert.deepEqual(matchAnalysisRows([row],[{...article,...override}]),[]);
  }
});
test('文章分析页核对截止日及标题，发后30天内的人数与累计、日数据隔离',()=>{
  const detail={titles:['某篇 文章'],through:'2026-12-17',lines:['阅读 163 人','收藏 0 人','分享 4 人']};
  const at='2026-12-18T03:22:09.123Z';
  const metrics=detailMetrics(detail,row,at);
  const card=toArticleCard({...article,metrics});
  assert.equal(card.post30d.readers,163); assert.equal(card.post30d.favoriters,0);
  assert.equal(card.post30d.through,detail.through);
  assert.equal(card.readers,null);assert.equal(card.shares,null);assert.equal(card.favoriters,null);
  for(const override of [{through:'2026-12-25'},{through:'2026-12-03'},{titles:['同名不同篇']},{lines:['收藏 55 次']}]){
    assert.deepEqual(detailMetrics({...detail,...override},row,at),[]);
  }
});
