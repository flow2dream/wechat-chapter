import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createArticleEvolutionStore } from './article-evolution.js';
import { explicitBaseline, matchSnapshot, snapshotWindows } from './evolution-evidence.js';

const HOUR = 3_600_000;
const start = Date.parse('2026-01-09T04:00:00Z');
const iso = hours => new Date(start + hours * HOUR).toISOString();

function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'evolution-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = () => start;
  return createArticleEvolutionStore(dir, { now, ...options });
}

function groups(t) {
  const store = setup(t);
  const items = [20, 30, 40, 100, 120, 150, 5, 6, 7].map((reads, i) => ({
    id: `s${i}`, title: `文章${i}`, reads,
    note: `选题:${['办公集成', '模型发布', '平台规则'][Math.floor(i / 3)]}；角度:其他；开篇:具体日期与官方动作；结尾:行动清单`,
  }));
  store.savePublishedRecent({ items });
  return store;
}

test('主组与对照按语序匹配，不能拿排行较高的对照组作为支持证据', t => {
  const store = groups(t);
  const claims = ['办公集成比模型发布阅读更高', '模型发布的阅读高于办公集成', '没有明确主组的内容高于模型发布',
    '办公集成不低于模型发布', '平台规则阅读高于不存在的对照组', '办公集成的阅读高于模型发布且长期稳定'];
  store.saveHypotheses(claims.map(claim => ({ claim, dimension: 'topic' })));
  const { hypotheses, aiSuggestions } = store.getMemory();
  const [lower, higher, unknown, notLower, missing, stable] = claims.map(text => hypotheses.find(row => row.claim === text).cohortEvidence);
  assert.equal(lower.suggestedStatus, 'rejected');
  assert.equal(lower.medianReads, 30);
  assert.equal(lower.baseline, 120);
  assert.equal(lower.lift, -0.75);
  assert.deepEqual(lower.articleIds, ['s0', 's1', 's2']);
  assert.deepEqual(lower.referenceArticleIds, ['s3', 's4', 's5']);
  assert.equal(higher.suggestedStatus, 'supported');
  assert.equal(notLower.suggestedStatus, 'rejected');
  assert.equal(unknown.suggestedStatus, 'pending');
  assert.equal(unknown.lift, null);
  assert.equal(missing.suggestedStatus, 'pending');
  assert.equal(stable.suggestedStatus, 'pending');
  assert.equal(aiSuggestions.suggestedCount, 3);
});

test('其他、单一分组、非阅读指标及错配时点均有具体待验证原因', t => {
  const store = groups(t);
  store.saveHypotheses([
    { dimension: 'ending', claim: '行动清单阅读量更高' },
    { dimension: 'topic', claim: '模型发布 24h 阅读高于基准' },
    { dimension: 'topic', claim: '模型发布带来更多收藏' },
    { dimension: 'angle', claim: '模型发布带来更多阅读' },
  ]);
  const memory = store.getMemory();
  assert.equal(memory.cohorts.dimensions.angle.coverage, 1);
  assert.equal(memory.cohorts.dimensions.angle.usableCoverage, 0);
  assert.equal(memory.cohorts.dimensions.angle.groups[0].reliable, false);
  assert.equal(memory.cohorts.dimensions.ending.groups[0].reason, '缺少对照');
  assert.ok(memory.hypotheses.every(item => item.cohortEvidence.reason && item.cohortEvidence.suggestedStatus === 'pending'));
  assert.equal(memory.aiSuggestions.suggestedCount, 0);
});

test('旧预测保留原文基准，未绑定文章不冒用参考文章，读取不会重写历史', t => {
  const store = groups(t);
  const path = join(store.root(), 'predictions.json');
  const original = JSON.stringify({ predictions: [{ id: 'p', dimension: 'topic', claim: '模型发布 24h 阅读高于基准 15',
    status: 'pending', expectedLift: 0.25, evidenceArticleIds: ['s4'], createdAt: iso(-36) }] });
  writeFileSync(path, original);
  const memory = store.getMemory();
  const [p] = memory.predictions;
  assert.equal(p.baselineReads, 15);
  assert.equal(p.evaluation.threshold, 19);
  assert.equal(p.evaluation.suggestedStatus, 'pending');
  assert.equal(p.evaluation.lift, null);
  assert.equal(memory.predictionSummary.unlinkedCount, 1);
  assert.equal(readFileSync(path, 'utf8'), original);
  for (const text of ['基准 30%', '基准 12.5％', '基准 10 %']) assert.equal(explicitBaseline(text), null);
  assert.throws(() => store.savePredictions([{ id: 'p', baselineReads: 12 }]), /基准/);
});

test('单篇预测锁定登记基准，未满 24h 暂缓，期满只读取目标稿的快照', t => {
  let clock = start;
  const now = () => clock;
  const cards = [10, 20, 30].map((reads, i) => ({ id: `b${i}`, title: `文章${i}`, reads, publishedAt: iso(-30) }));
  const store = setup(t, { now, listPublished: () => ({ items: cards }),
    listSnapshots: id => id === 'new' ? [{ capturedAt: iso(23), reads: 12 }, { capturedAt: iso(25), reads: 23 }]
      : [{ capturedAt: iso(-6), reads: cards.find(row => row.id === id).reads }],
  });
  const spec = { dimension: 'topic', claim: '新文章发布后 24 小时阅读高于基准', expectedLift: 0.2 };
  const [prediction] = store.savePredictions([spec]);
  assert.equal(prediction.baselineReads, 20);
  cards[1].reads = 45;
  cards.push({ id: 'new', title: '后续文章', reads: 2000, publishedAt: iso(1) });
  clock = start + 23 * HOUR;
  store.savePredictions([{ id: prediction.id, targetArticleId: 'new' }]);
  const read = () => store.getMemory().predictions[0];
  assert.match(read().evaluation.reason, /未满/);
  assert.equal(read().evaluation.threshold, 24);
  clock = start + 26 * HOUR;
  const checked = read();
  assert.equal(checked.evaluation.actualReads, 23);
  assert.equal(checked.evaluation.ageHours, 24);
  assert.equal(checked.evaluation.suggestedStatus, 'missed');
  assert.equal(checked.status, 'pending');
  assert.equal(checked.baselineReads, 20);
  assert.throws(() => store.resolvePrediction(prediction.id, 'missed'), /依据/);
  store.resolvePrediction(prediction.id, 'missed', '核对 24 小时读数，未到目标');
  assert.equal(read().status, 'missed');
  assert.throws(() => store.savePredictions([{ id: prediction.id, targetArticleId: 'b1' }]), /待验证/);
  assert.equal(store.savePredictions([{ ...spec, newRound: true }]).length, 2);
});

test('72h 下降预测跨出近作范围后仍可核对，0 次为有效观测', t => {
  let clock = start;
  const store = setup(t, { now: () => clock, getPublished: id => ({ id, title: '历史文章', publishedAt: iso(1) }),
    listSnapshots: () => [{ capturedAt: iso(25), reads: 50 }, { capturedAt: iso(73), reads: 0 }],
  });
  const [p] = store.savePredictions([{ claim: '阅读量会下降', basis: '72h', baselineReads: 21, expectedLift: 0.2 }]);
  clock += 12 * 24 * HOUR;
  store.savePredictions([{ id: p.id, targetArticleId: 'archived' }]);
  const memory = store.getMemory();
  const ev = memory.predictions[0].evaluation;
  assert.equal(ev.threshold, 16);
  assert.equal(ev.actualReads, 0);
  assert.equal(ev.suggestedStatus, 'confirmed');
  assert.equal(memory.cohorts.basisCount, 0);
});

test('标签按文章 ID 独立保存，可逐字段撤回并恢复备注识别', t => {
  const store = setup(t);
  const items = [
    { id: 'a', title: '同名稿', note: '选题:显存采购；角度:价格取舍；开篇:官方公告；配图:10张' },
    { id: 'b', title: '同名稿', note: '选题:订阅配额；角度:权限边界；开篇:先别着急' },
  ];
  store.savePublishedRecent({ items });
  store.saveArticleFeatures([{ id: 'a', title: '同名稿', topic: '模型发布', angle: '教程方法' },
    { id: 'b', title: '同名稿', angle: '行业解读' }]);
  const [a, b] = store.getMemory().features;
  assert.equal(a.inferred.topic, '硬件与采购');
  assert.equal(a.angle, '教程方法');
  assert.equal(a.visual, '3图+');
  assert.equal(b.topic, '平台规则');
  assert.equal(b.angle, '行业解读');
  store.saveArticleFeatures([{ id: 'a', topic: null }]);
  const [reset] = store.getMemory().features;
  assert.equal(reset.topic, '硬件与采购');
  assert.deepEqual(reset.overriddenFields, ['angle']);
  assert.equal(reset.note, items[0].note);
});

test('复盘保留当轮口径，能读旧版样本摘要且不把累计中位数认成定时基准', t => {
  const store = groups(t);
  const path = join(store.root(), 'latest-analysis.md');
  writeFileSync(path, '# 复盘\n- 样本：阅读中位 100，cohort 口径 24h，basisCount 8，cohort 基准 26');
  const old = store.getMemory().reviewComparison;
  assert.equal(old.previous.baseline, 26);
  assert.equal(old.previous.count, 8);
  assert.equal(old.current.baseline, 30);
  store.saveLatestAnalysis('# 新的复盘');
  assert.equal(store.getMemory().reviewComparison.changed, false);
  store.savePublishedRecent({ items: [{ id: 'a', title: '新文', reads: 600 }] });
  store.saveLatestAnalysis('# 新的复盘');
  const next = store.getMemory().reviewComparison;
  assert.equal(next.changed, true);
  assert.equal(next.previous.baseline, 30);
  assert.equal(next.current.count, 10);
});

test('观测窗口按每篇发布时间生成，未来和过远的快照不能参与', () => {
  const article = { id: 'a', publishedAt: iso(0) };
  assert.equal(snapshotWindows([article], start + 20 * HOUR).length, 0);
  assert.equal(snapshotWindows([article], start + 48 * HOUR).length, 1);
  assert.equal(snapshotWindows([article], start + 80 * HOUR).length, 2);
  assert.equal(matchSnapshot([{ capturedAt: iso(10), reads: 7 }, { capturedAt: iso(26), reads: 50 }],
    article.publishedAt, '24h', start + 25 * HOUR), null);
});

test('相距超过一小时的观测只供人工核对，不把估算值用于单篇结论', t => {
  let clock = start;
  const store = setup(t, { now: () => clock,
    getPublished: id => ({ id, title: '历史稿件', publishedAt: iso(1) }),
    listSnapshots: () => [{ capturedAt: iso(21), reads: 300 }],
  });
  const [prediction] = store.savePredictions([{ claim: '新稿 24h 阅读高于基准', baselineReads: 10 }]);
  clock += 30 * HOUR;
  store.savePredictions([{ id: prediction.id, targetArticleId: 'a' }]);
  const evidence = store.getMemory().predictions[0].evaluation;
  assert.match(evidence.reason, /超过 1 小时/);
  assert.equal(evidence.suggestedStatus, 'pending');
  assert.equal(evidence.actualReads, undefined);
});
