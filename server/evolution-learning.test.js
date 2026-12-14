import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from './article-evolution.js';

const HOUR = 3600000;
const base = Date.parse('2026-04-15T00:00:00Z');
const at = h => new Date(base + h * HOUR).toISOString();
function workspace(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-outcomes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return createArticleEvolutionStore(dir, { now: () => base, ...options });
}

test('同一篇独立计入两个到期窗口，近似读数仅解释缺测，精确零值有效', t => {
  const s = workspace(t, { listSnapshots: id => [
    { reads: 0, capturedAt: at(-72) }, { reads: 52, capturedAt: at(id === 'b' ? -26 : -24) },
  ] });
  s.savePublishedRecent({ items: ['a','b','c','d'].map(id => ({ id, title: id, publishedAt: at(-96), reads: 100 })) });
  const memory = s.getMemory({ basis: '72h' });
  assert.deepEqual(memory.cohorts.windows['72h'], { due: 4, precise: 3, approximate: 1, missing: 0 });
  assert.equal(memory.cohorts.coverage.at24h, 4);
  assert.equal(memory.cohorts.basisCount, 3);
  assert.equal(memory.cohorts.dimensions.topic.baseline, 52);
  assert.equal(s.getMemory().cohorts.dimensions.topic.baseline, 0);
});

test('同一投稿两个时点共享确认，自动复核不覆盖手工结果，原始基准、稿件统计及取样保留', t => {
  let hour = 0;
  let measured = true;
  const submissions = [];
  const cards = [1,2,3].map(i => ({ id: `ref${i}`, reads: 90, publishedAt: at(-90), title: `参考${i}` }));
  const s = workspace(t, { now: () => base + hour * HOUR, listPublished: () => ({ items: cards }),
    listSubmissions: () => submissions, getPublished: id => cards.find(row => row.id === id),
    listSnapshots: id => id === 'article' ? measured ? [{ capturedAt: at(26), reads: 33 }, { capturedAt: at(74), reads: 10 }] : []
      : [{ capturedAt: at(-66), reads: 20 }, { capturedAt: at(-18), reads: 30 }] });
  const saved = s.savePredictions(['24h','72h'].map(basis => ({ basis, claim: `本篇 ${basis} 阅读高于基准` })));
  assert.equal(saved[0].baselineSamples.length, 3);
  assert.equal(saved[0].baselineReads, 20);
  const input = { predictionIds: saved.map(p => p.id), title: '初稿标题' };
  const evolution = s.submissionContext(input);
  submissions.push({ id: 'submitted', status: 'pending', evolution, article: { title: '标题改了吗？', content: '**一段**\n\n![图片](x)\n\n第二段' } });
  assert.throws(() => s.submissionContext(input), /尚未投稿/);
  assert.equal(s.getMemory().predictionSummary.metrics.awaitingReview, 2);
  submissions[0].status = 'rejected';
  assert.equal(s.getMemory().predictionSummary.metrics.rejected, 2);
  Object.assign(submissions[0], { status: 'uploaded', uploadedAt: at(1) });
  cards.unshift({ id: 'article', title: '标题改了吗？', publishedAt: at(2), reads: 123 });
  hour = 3;
  const pending = s.getMemory().predictions[0];
  assert.deepEqual(pending.submission.candidateIds, ['article']);
  assert.equal(pending.targetArticleId, '');
  assert.throws(() => s.savePredictions([{ id: pending.id, targetArticleId: 'ref1' }]), /发表记录/);
  s.savePredictions([{ id: pending.id, targetArticleId: 'article' }]);
  assert.ok(s.getMemory().predictions.every(p => p.targetArticleId === 'article'));
  assert.equal(s.getMemory().predictionSummary.metrics.accuracy, null);
  hour = 76;
  s.refreshPublishedFromLive();
  measured = false;
  const result = s.getMemory();
  assert.ok(result.predictions.every(p => p.evaluation.frozenAt));
  assert.equal(result.predictionSummary.metrics.accuracy, 0.5);
  assert.equal(result.predictionSummary.metrics.verificationRate, 1);
  assert.equal(result.predictionSummary.metrics.trend.length, 2);
  assert.equal(result.features[0].stats.images, 1);
  assert.equal(result.features[0].titleStyle, '问句式');
  assert.equal(result.features[0].sources.emphasis, 'draft');
  assert.equal(s.articleProfile('article').predictions.length, 2);
  s.resolvePrediction(pending.id, 'missed', '人工复查');
  assert.equal(s.getMemory().predictionSummary.metrics.hits, 1);
  assert.equal(s.predictionChanges(pending.id)[0].reason, '人工复查');
});

test('历史手工命中无关联不能计入有效命中率，缺失登记基准禁止事后回填', t => {
  const s = workspace(t);
  // 从旧文件载入没有复核依据和判定日期的手工记录。
  const p = { id:'legacy', claim:'本篇 24h 阅读提升', status:'confirmed', createdAt:at(-8) };
  writeFileSync(join(s.root(), 'predictions.json'), JSON.stringify({predictions:[p]}));
  assert.throws(() => s.savePredictions([{id:p.id,baselineReads:90}]), /事后/);
  const [updated] = s.savePredictions([{id:p.id,note:'核对旧记录'}]);
  assert.equal(updated.resolvedAt, null);
  assert.equal(s.getMemory().predictionSummary.metrics.accuracy, null);
  assert.equal(s.getMemory().predictionSummary.metrics.unsupportedDecisions, 1);
});

test('比较符区分相等，框架缺少同题材对照时拦截，重叠分组提示，旧判断保留', t => {
  const s = workspace(t);
  s.savePublishedRecent({ items: Array.from({length: 6}, (_,i) => ({id: String(i), reads: 30,
    note: i < 3 ? '选题:工具更新；框架:时间线-影响-动作' : '选题:模型发布；框架:问题-方案-清单' })) });
  s.saveHypotheses([
    { claim: '工具更新不低于模型发布' }, { claim: '工具更新高于模型发布' },
    { claim: '两个框架差异', dimension: 'framework', subject: '时间线-影响-动作', reference: '问题-方案-清单', operator: 'gt', status: 'supported' },
  ]);
  const { hypotheses, cohorts } = s.getMemory();
  assert.equal(hypotheses[0].cohortEvidence.suggestedStatus, 'supported');
  assert.equal(hypotheses[1].cohortEvidence.suggestedStatus, 'pending');
  assert.equal(hypotheses[2].cohortEvidence.blocker, 'match');
  assert.equal(hypotheses[2].status, 'supported');
  assert.equal(cohorts.overlaps.length, 2);
});

test('同一批文章重复复盘只算一轮，新独立样本才晋级，出现反例或证据过期后暂停建议', t => {
  let time = 0, cohort = 1, reverse = false;
  const articles = () => Array.from({ length: 6 }, (_,i) => ({id: `${cohort}-${i}`, publishedAt: at(time - 35), title: `文章${i}`,
    note: i < 3 ? '选题:工具更新' : '选题:模型发布' }));
  const s = workspace(t, { now: () => base + time * HOUR, listPublished: () => ({ items: articles() }),
    listSnapshots: id => [{ capturedAt: at(time - 11), reads: (Number(id.split('-')[1]) < 3) !== reverse ? 100 : 10 }] });
  s.savePublishedRecent({ fromLive:true, items: articles() });
  const [h] = s.saveHypotheses([{claim:'工具更新长期稳定高于模型发布', basis:'24h'}]);
  s.saveLatestAnalysis('第一轮');
  s.saveLatestAnalysis('相同文章继续讨论');
  assert.equal(s.getMemory().hypotheses[0].track.support, 1);
  cohort++; time += 170;
  s.savePublishedRecent({ fromLive:true, items: articles() });
  assert.equal(s.getMemory().reviewComparison.changed, true);
  s.saveLatestAnalysis('第二轮');
  const current = s.getMemory();
  assert.equal(current.advice.suggestions.length, 1);
  assert.equal(s.review(current.reviews[0].id).samples['24h'].length, 6);
  const proposed = s.addStandingRule({ text:'今后优先写工具更新', propose:true, source:'repeated', hypothesisId:h.id, confidence:1 });
  assert.equal(proposed.evidence.rounds.length, 2);
  assert.equal(proposed.status, 'proposed');
  reverse = true;
  assert.equal(s.getMemory().advice.suggestions.length, 0);
  assert.equal(s.getMemory().hypotheses[0].track.level, '出现反例');
  time += 91*24;
  assert.equal(s.getMemory().hypotheses[0].track.stale, true);
});

test('近作与验证窗口互不覆盖，人工字段不会被 AI 擦掉，空观察保存历史原文', t => {
  const rows = [{id:'old',title:'旧文章',publishedAt:at(-250),reads:4}, {id:'new',title:'新文章',publishedAt:at(-28),reads:24}];
  const s = workspace(t, {listPublished: () => ({items:rows})});
  s.savePublishedRecent({ fromLive:true });
  s.saveArticleFeatures([{id:'new',topic:'工具更新'}]);
  s.saveArticleFeatures([{id:'new',topic:'企业应用',angle:'操作变化'}], 'agent');
  const m = s.getMemory({days:30});
  assert.equal(m.publishedRecent.items.length, 1);
  assert.equal(m.cohorts.coverage.total, 2);
  assert.equal(m.features[0].topic,'工具更新');
  assert.equal(m.features[0].sources.angle,'agent');
  const file = join(s.root(),'latest-analysis.md');
  writeFileSync(file, '旧版完整复盘');
  s.saveAnalysisBundle({latestAnalysis:'新一轮复盘',points:[],apply:''});
  const versions = s.getMemory().reviews;
  assert.equal(s.review(versions[1].id).markdown,'旧版完整复盘');
  assert.match(readFileSync(file,'utf8'),/新一轮/);
});

test('旧证据的年龄按观测而非复盘编辑时间计算，重复保存不会刷新时效', t => {
  let clock = base;
  const s = workspace(t, { now: () => clock, listSnapshots: id => [{ capturedAt: at(-1), reads: Number(id) < 3 ? 80 : 40 }] });
  s.savePublishedRecent({ items: Array.from({length: 6}, (_, i) => ({ id: String(i), title: `文章${i}`, publishedAt: at(-25),
    note: i < 3 ? '选题:基础设施' : '选题:企业应用' })) });
  s.saveHypotheses([{claim:'基础设施高于企业应用', basis:'24h'}]);
  s.saveLatestAnalysis('初次记录');
  clock += 91 * 86400000;
  s.saveLatestAnalysis('再次整理相同证据');
  const { track } = s.getMemory().hypotheses[0];
  assert.equal(track.rounds.length, 1);
  assert.equal(track.stale, true);
  assert.equal(track.rounds[0].observedAt,at(-1));
});
