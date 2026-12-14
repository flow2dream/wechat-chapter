import { createHash } from 'node:crypto';
import { compareReadings, groupConditionIssue, readsOnly } from './evolution-evidence.js';

export const FEATURE_DIMENSIONS = ['topic', 'angle', 'framework', 'opening', 'ending', 'titleStyle', 'visual', 'emphasis'];
const dimensions = [...FEATURE_DIMENSIONS, 'wording'];

const horizon = 90 * 86400000;
const digest = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
const lastSample = rows => {
  const last = Math.max(...rows.map(r => Date.parse(r.capturedAt)));
  return Number.isFinite(last) ? new Date(last).toISOString() : null;
};

// 沿用老版本的定义指纹。旧档中没有分题判定的，只有能够找回实际读数才回放。
function definition(h, ev) {
  return digest([h.dimension, h.claim, ev.value, ev.reference, ev.operator, ev.threshold, ev.basis, ev.metric]);
}

function observations(pair, samples, dimension) {
  const used = new Set([...pair.articleIds, ...pair.referenceArticleIds]);
  return samples.filter(s => used.has(s.id)).map(({ id, reads, capturedAt, snapshotId, publishedAt, tags }) =>
    ({ id, reads, capturedAt, snapshotId, publishedAt, topic: tags?.topic, label: tags?.[dimension] })).sort((a,b) => a.id.localeCompare(b.id));
}

export function roundEvidence(h, ev, samples) {
  const matched = !ev.truncated && ev.matchedTopics?.filter(row => row.usable);
  const pairs = matched?.length ? matched : [{ ...ev, topic: h.dimension === 'topic' ? ev.value : '' }];
  return pairs.map(pair => {
    const articleIds = pair.articleIds || [], referenceArticleIds = pair.referenceArticleIds || [];
    const comparable = !ev.truncated && (pair.usable || (h.dimension === 'topic' && (ev.reliable || ev.roundVerdict)));
    const readings = comparable ? observations(pair, samples, h.dimension) : [];
    return { id: h.id, dimension: h.dimension, claim: h.claim, status: h.status, definition: definition(h, ev),
      operator: ev.operator, threshold: ev.threshold, metric: ev.metric, basis: ev.basis, topic: pair.topic,
      verdict: comparable ? pair.roundVerdict || 'pending' : 'pending', reason: matched?.length ? null : ev.reason,
      value: ev.value, reference: ev.reference, referenceMode: ev.referenceMode,
      count: pair.count, referenceCount: pair.referenceCount, medianReads: pair.medianReads, baseline: pair.baseline, lift: pair.lift,
      articleIds: readings.length ? articleIds : [], referenceArticleIds: readings.length ? referenceArticleIds : [],
      observedAt: lastSample(readings), readings };
  });
}

function sameIds(ids, rows) {
  if (!Array.isArray(ids) || !ids.length || ids.length !== rows.length) return false;
  const expected = new Set(ids);
  return expected.size === ids.length && rows.every(s => s.id && expected.delete(s.id));
}

function validSample(s, basis, at) {
  const due = Date.parse(s?.publishedAt) + ({ '24h': 24, '72h': 72 })[basis] * 3600000;
  const captured = Date.parse(s?.capturedAt);
  return typeof s?.id === 'string' && s.id && Number.isFinite(s.reads) && s.reads >= 0 && captured <= at && due <= at && Math.abs(captured - due) <= 3600000;
}

function replayLegacy(row, pairs, samples, dimension) {
  const records = [];
  const failed = { records, invalid: true };
  if (!row.operator) return failed;
  const all = row.reference === '全组基准';
  const subjects = samples.filter(s => s.tags[dimension] === row.value);
  const references = all ? samples : samples.filter(s => s.tags[dimension] === row.reference);
  if (!sameIds(row.articleIds, subjects) || !sameIds(row.referenceArticleIds, references)) return failed;
  function add(topic, left, right) {
    const measured = compareReadings(row, left, right);
    if (!measured.usable) return;
    if (dimension === 'topic' && (Math.round(measured.medianReads) !== row.medianReads || Math.round(measured.baseline) !== row.baseline)) return;
    const readings = observations(measured, samples, dimension);
    records.push({ ...row, ...measured, topic, readings, referenceMode: all ? 'baseline' : 'group' });
  }
  if (dimension === 'topic') {
    add(row.value, subjects, references);
    return { records, invalid: pairs != null || !records.length };
  }
  if (!Array.isArray(pairs)) return failed;
  // 从原始样本还原应有的全部分题，遗漏、重复、错误的题材单独提示并排除。
  const topics = new Set(subjects.map(s => s.tags.topic));
  let checked = 0, expected = 0;
  for (const topic of topics) {
    if (!topic || ['其他','待定'].includes(topic)) continue;
    const left = subjects.filter(s => s.tags.topic === topic);
    const right = references.filter(s => s.tags.topic === topic);
    // 旧版分题统计通过 else if 排除了主组。先验原对照，再按现行全组定义还原。
    const oldRight = all ? right.filter(s => s.tags[dimension] !== row.value) : right;
    if (!oldRight.length) continue;
    expected++;
    const matches = pairs.filter(p => p?.topic === topic);
    if (matches.length !== 1) continue;
    const [pair] = matches;
    const old = compareReadings(row, left, oldRight);
    if (!sameIds(pair.articleIds, left) || !sameIds(pair.referenceArticleIds, oldRight)
      || pair.count !== left.length || pair.referenceCount !== oldRight.length || pair.usable !== old.usable
      || old.medianReads !== pair.medianReads || old.baseline !== pair.baseline) continue;
    checked++;
    if (old.usable) add(topic, left, right);
  }
  return { records, invalid: checked !== expected || checked !== pairs.length || !records.length };
}

// 按复盘当时的全部样本还原组别和读数。仅验证两组的并集会漏掉调换组别、重复 ID 和删去反例。
function replay(row, samples, dimension, mode, at) {
  if (!row.topic || ['其他','待定'].includes(row.topic) || !row.readings?.length || row.referenceMode !== mode
    || (dimension === 'topic' && row.topic !== row.value) || !Array.isArray(samples)) return null;
  const group = dimension === 'topic' ? samples : samples.filter(s => s.tags?.topic === row.topic);
  const left = group.filter(s => s.tags?.[dimension] === row.value);
  const right = mode === 'baseline' ? group : group.filter(s => mode === 'others' ? s.tags?.[dimension] !== row.value : s.tags?.[dimension] === row.reference);
  if (!sameIds(row.articleIds, left) || !sameIds(row.referenceArticleIds, right)
    || (row.count != null && row.count !== left.length) || (row.referenceCount != null && row.referenceCount !== right.length)) return null;
  const lookup = new Map(row.readings.map(s => [s.id, s]));
  const readings = observations(row, group, dimension);
  if (lookup.size !== row.readings.length || lookup.size !== readings.length || readings.some(r => {
    const saved = lookup.get(r.id);
    return !validSample(r, row.basis, at) || !saved || ['reads','publishedAt','capturedAt','topic','snapshotId'].some(k => r[k] !== saved[k])
      || (Object.hasOwn(saved,'label') && saved.label !== r.label);
  })) return null;
  const result = compareReadings(row, left, right);
  if (!result.usable || result.medianReads !== row.medianReads || result.baseline !== row.baseline) return null;
  return { ...row, dimension, readings, articleIds: result.articleIds, referenceArticleIds: result.referenceArticleIds,
    observedAt: lastSample(readings), count: result.count, referenceCount: result.referenceCount, lift: result.lift, verdict: result.roundVerdict };
}

// 详情、趋势和建议共用一次回放。按保存时的定义核对，不能依赖仍存在或已经被修改的当前假设。
export function replayReview(review, now) {
  if (review.invalid) return { ...review, evidence: [] };
  const { snapshot, samples } = review;
  const at = Math.min(now, Date.parse(review.createdAt));
  const checks = new Map(), duplicates = new Set();
  let invalidEvidence = review.invalidEvidence;
  function accept(row) {
    const key = JSON.stringify([row.id, row.topic || '']);
    if (checks.has(key)) duplicates.add(key);
    checks.set(key, row);
  }
  for (const { matchedTopics, matchedLift, ...row } of review.evidence) {
    const dimension = row.dimension ?? dimensions.find(dimension => definition({ ...row, dimension }, row) === row.definition);
    if (!dimensions.includes(dimension) || definition({ ...row, dimension }, row) !== row.definition) {
      invalidEvidence = true;
      continue;
    }
    const incomplete = (snapshot?.incompleteList ?? snapshot?.truncated) || snapshot?.incompleteBases?.includes(row.basis);
    const legacy = !row.readings;
    // 旧版待验证可能是覆盖不足或对照无效，不能仅凭剩下的读数追认结果。
    const legacyPending = legacy && row.verdict === 'pending';
    const conditionIssue = groupConditionIssue(row);
    if (incomplete || row.basis === 'total' || legacyPending || conditionIssue || (!row.readings?.length && !row.articleIds?.length && !row.referenceArticleIds?.length)) {
      if (!conditionIssue && row.basis !== 'total' && row.verdict !== 'pending') invalidEvidence = true;
      accept({ ...row, dimension, verdict: 'pending', readings: [], articleIds: [], referenceArticleIds: [], observedAt: null,
        reason: incomplete ? '取样不完整，不计入验证。' : row.basis === 'total' ? '累计阅读不计入定时验证。' : conditionIssue || row.reason || '本轮证据不足，保留待验证。' });
      continue;
    }
    const mode = row.reference === '全组基准' ? 'baseline' : row.reference === '同题材其他文章' ? 'others' : 'group';
    const group = samples[row.basis];
    if (!Array.isArray(group) || group.some(s => !s.id) || new Set(group.map(s => s.id)).size !== group.length
      || !readsOnly(row) || row.metric !== 'reads' || !row.value || !row.reference || row.value === row.reference
      || !FEATURE_DIMENSIONS.includes(dimension) || (dimension === 'topic' && mode === 'others')) {
      if (!legacy || row.verdict !== 'pending') invalidEvidence = true;
      continue;
    }
    const { records, invalid } = legacy ? replayLegacy(row, matchedTopics, group, dimension) : { records: [row] };
    if (invalid) invalidEvidence = true;
    for (const record of records) {
      const fact = replay(record, group, dimension, mode, at);
      if (fact) accept(fact);
      else {
        invalidEvidence = true;
        duplicates.add(JSON.stringify([row.id, record.topic || '']));
      }
    }
  }
  for (const key of duplicates) checks.delete(key);
  return { ...review, invalidEvidence: invalidEvidence || duplicates.size > 0, evidence: [...checks.values()] };
}

// 小样本范围先占用文章。宽窗口只能用剩余样本另做完整对照，不能用原汇总结果给剩余文章投票。
// 同样大小按观测时刻和内容排序，编辑复盘时间不参与排序或续期。
function independent(candidates) {
  const used = new Set(), rounds = [], counters = [], seen = new Set();
  for (const row of candidates.sort((a,b) => a.readings.length - b.readings.length ||
    a.observedAt.localeCompare(b.observedAt) || a.digest.localeCompare(b.digest))) {
    if (seen.has(row.digest)) continue;
    seen.add(row.digest);
    const remaining = row.readings.filter(r => !used.has(r.id));
    const left = new Set(row.articleIds), right = new Set(row.referenceArticleIds);
    const result = compareReadings(row, remaining.filter(r => left.has(r.id)), remaining.filter(r => right.has(r.id)));
    if (remaining.length < row.readings.length && row.verdict === 'rejected' && result.roundVerdict !== 'rejected') {
      counters.push({ id: row.id, observedAt: row.observedAt });
    }
    if (!result.usable || result.roundVerdict === 'pending') continue;
    const ids = remaining.map(r => r.id);
    const observedAt = lastSample(remaining);
    rounds.push({ id: row.id, createdAt: row.createdAt, observedAt, verdict: result.roundVerdict, topic: row.topic,
      batchId: digest([row.definition, row.topic, remaining, result.articleIds]), articleIds: result.articleIds,
      referenceArticleIds: result.referenceArticleIds, sensitive: Boolean(result.sensitiveIds.length) });
    for (const id of ids) used.add(id);
  }
  return { rounds: rounds.sort((a,b) => b.observedAt.localeCompare(a.observedAt)), counters };
}

// 截掉过期读数后先重新检查双方样本和方向，再做跨轮去重。一篇新稿不能延长其余证据的有效期。
function recentEvidence(rows, cutoff) {
  return rows.flatMap(row => {
    const readings = row.readings.filter(r => Date.parse(r.capturedAt) >= cutoff);
    if (readings.length === row.readings.length) return [row];
    const left = new Set(row.articleIds), right = new Set(row.referenceArticleIds);
    const result = compareReadings(row, readings.filter(r => left.has(r.id)), readings.filter(r => right.has(r.id)));
    if (!result.usable) return [];
    return [{ ...row, readings, observedAt: lastSample(readings), verdict: result.roundVerdict,
      articleIds: result.articleIds, referenceArticleIds: result.referenceArticleIds,
      digest: digest([readings, result.articleIds, result.referenceArticleIds]) }];
  });
}

function track(h, current, history, now, topic, definition, truncated = false) {
  const all = independent(history);
  const { rounds, counters } = all;
  const support = rounds.filter(r => r.verdict === 'supported').length;
  const active = history.some(row => row.readings.some(r => Date.parse(r.capturedAt) < now - horizon))
    ? independent(recentEvidence(history, now - horizon)) : all;
  const activeSupport = active.rounds.filter(r => r.verdict === 'supported').length;
  const activeAgainst = active.rounds.length - activeSupport;
  const stale = Boolean(rounds.length && !active.rounds.length);
  const verdict = truncated ? 'pending' : current?.roundVerdict || 'pending';
  const conflict = (h.status === 'supported' && verdict === 'rejected') || (h.status === 'rejected' && verdict === 'supported');
  const counter = conflict || verdict === 'rejected' || activeAgainst > 0 || active.counters.length > 0;
  const sensitive = Boolean(current?.sensitiveIds?.length || active.rounds.some(r => r.sensitive));
  const repeated = !counter && !sensitive && verdict === 'supported' && activeSupport >= 2;
  const level = truncated ? '取样不完整' : counter ? '出现反例' : stale ? '需要更新' : sensitive ? '受单篇影响'
    : verdict === 'pending' ? '等待证据' : repeated ? '重复支持' : '初步线索';
  return { definition, topic, level, verdict, support, against: rounds.length - support, rounds, counters,
    activeSupport, activeAgainst, activeRounds: active.rounds, activeCounters: active.counters,
    stale, conflict, sensitive, repeated, due: Boolean(h.nextCheckAt && Date.parse(h.nextCheckAt) <= now) };
}

export function evidenceTrack(h, ev, reviews, now) {
  const key = definition(h, ev);
  const byTopic = new Map();
  const current = h.dimension === 'topic' ? [{ ...ev, topic: ev.value || '' }] : ev.matchedTopics || [];
  for (const pair of current) byTopic.set(pair.topic, []);
  for (const review of reviews) for (const row of review.evidence) {
    if (row.id !== h.id || row.definition !== key || !row.readings.length) continue;
    const group = byTopic.get(row.topic) ?? [];
    group.push({ ...row, id: review.id, createdAt: review.createdAt,
      digest: digest([row.readings, row.articleIds, row.referenceArticleIds]) });
    byTopic.set(row.topic, group);
  }
  const topics = [...byTopic].map(([topic, rows]) => track(h, current.find(p => p.topic === topic),
    rows, now, topic, key, ev.truncated));
  if (topics.length === 1) return { ...topics[0], topics };
  const summary = track(h, null, [], now, '', key, ev.truncated);
  // 总览展示单一题材最多有多少轮，不能把不同题材的轮次叠加。
  if (topics.length) Object.assign(summary, { level: ev.truncated ? '取样不完整' : '按题材复核', support: Math.max(...topics.map(t => t.support)),
    activeSupport: Math.max(...topics.map(t => t.activeSupport)), activeAgainst: Math.max(...topics.map(t => t.activeAgainst)),
    against: Math.max(...topics.map(t => t.against)), conflict: topics.some(t => t.conflict) });
  return { ...summary, topics };
}

export function effectiveRule(rule, hypotheses, topic) {
  const kind = rule.source === 'human' || rule.preference ? 'preference' : rule.evidence?.hypothesisId ? 'strategy' : 'exploration';
  const base = { ...rule, kind, decisionStatus: rule.status };
  if (kind === 'preference') return { ...base, applicable: rule.status === 'active' };
  const h = hypotheses.find(h => h.id === rule.evidence?.hypothesisId);
  const scope = rule.topic || rule.evidence?.topic;
  const current = h?.track.topics.find(row => row.topic === scope);
  const outOfScope = kind === 'strategy' && Boolean(scope) && topic !== scope;
  const issue = kind === 'exploration' ? '探索经验，仅供参考' : !h ? '关联假设已移除'
    : !scope || !rule.definition || ![7,30,90].includes(rule.days) || !['24h','72h'].includes(rule.basis) ? '缺少原始条件，请重新核对题材和假设'
      : h.track.definition !== rule.definition ? '比较条件已改变' : h.status === 'rejected' ? '作者已否定假设'
        : !current?.repeated ? current?.level || '缺少同题材证据' : '';
  const reason = issue || (outOfScope ? topic ? '不适用于当前选题' : `仅适用于「${scope}」` : '');
  return { ...base, currentEvidence: current || null, reviewReason: reason, outOfScope, needsReview: kind === 'strategy' && Boolean(issue), applicable: rule.status === 'active' && !reason,
    status: rule.status === 'active' && reason && kind === 'strategy' ? 'review' : rule.status };
}
