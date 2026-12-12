import { createHash, randomUUID } from 'node:crypto';
import { shanghaiDay } from '../src/wechat-range.js';

const DAY = 86400000;
const unique = values => [...new Set(values.filter(Boolean))];
export const rate = (n, total) => total ? Math.round(1000 * n / total) / 1000 : null;

export function articleStats(title, body) {
  const result = { titleLength: [...String(title || '').replace(/\s/g, '')].length };
  if (!body?.trim()) return result;
  const text = body.replace(/```[\s\S]*?```|`[^`\n]+`/g, '');
  const image = /!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>/gi;
  const plain = text.replace(image, '').replace(/<\/?(?:div|p|section|br|h[1-6]|li)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_#>]/g, '');
  return { ...result, images: (text.match(image) ?? []).length,
    emphasisCount: (text.match(/\*\*[^*\n]+\*\*|__[^_\n]+__|<(?:strong|b)\b[^>]*>/gi) ?? []).length,
    characters: [...plain.replace(/\s/g, '')].length, paragraphs: plain.split(/\n+/).filter(s => s.trim()).length };
}

export function taskForSubmission(input, predictions, hypotheses, submissions) {
  const ids = (values, known) => {
    if (!Array.isArray(values) || values.length > 20 || values.some(id => !known.some(row => row.id === id))) {
      throw Object.assign(new Error('请检查关联的预测和假设 ID'), { code: 'INVALID_DRAFT' });
    }
    return unique(values);
  };
  const predictionIds = ids(input.predictionIds ?? (input.predictionId ? [input.predictionId] : []), predictions);
  const hypothesisIds = ids(input.hypothesisIds ?? [], hypotheses);
  if (!predictionIds.length && !hypothesisIds.length) return null;
  const selected = predictions.filter(p => predictionIds.includes(p.id));
  if (selected.some(p => p.status !== 'pending' || p.targetArticleId || !p.basis)
    || submissions.some(s => s.evolution?.predictionIds.some(id => predictionIds.includes(id)))) {
    throw Object.assign(new Error('只能关联尚未投稿的待验证单篇预测。新稿请先登记新一轮预测。'), { code: 'INVALID_DRAFT' });
  }
  return { taskId: selected[0]?.taskId || randomUUID(), predictionIds, hypothesisIds,
    originalTitle: String(input.title || '').trim().slice(0, 64) };
}

// 投稿与发表之间没有稳定的外部 ID。人工确认其中一个预测后，同一投稿的其他时点可复用确认结果。
export function submissionIndex(submissions) {
  const byPrediction = new Map();
  for (const s of submissions) for (const id of s.evolution?.predictionIds ?? []) byPrediction.set(id, s);
  return byPrediction;
}

export function describeSubmission(s, items, prediction) {
  if (!s) return null;
  const normalized = value => String(value || '').replace(/\s/g, '').toLowerCase();
  const candidates = s.status === 'uploaded' && !prediction.targetArticleId ? items.filter(item =>
    normalized(item.title) === normalized(s.article.title) && Date.parse(item.publishedAt) >= Date.parse(s.uploadedAt)
    && Date.parse(item.publishedAt) >= Date.parse(prediction.createdAt)) : [];
  return { id: s.id, taskId: s.evolution.taskId, title: s.article.title, status: s.status,
    titleChanged: s.article.title !== s.evolution.originalTitle, edited: Boolean(s.evolution.editedAt),
    uploadedAt: s.uploadedAt, hypothesisIds: s.evolution.hypothesisIds,
    candidateIds: candidates.map(item => item.id) };
}

export function forecastMetrics(predictions) {
  const timed = predictions.filter(p => p.basis);
  const rejected = timed.filter(p => p.submission?.status === 'rejected');
  const eligible = timed.filter(p => !p.submission || p.submission.status === 'uploaded');
  const linked = eligible.filter(p => p.targetArticleId);
  const due = linked.filter(p => p.evaluation.due);
  const verified = due.filter(p => p.evaluation.reliable);
  const hits = verified.filter(p => p.evaluation.suggestedStatus === 'confirmed').length;
  const months = new Map();
  for (const p of verified) {
    const month = shanghaiDay(p.evaluation.dueAt).slice(0, 7);
    const key = `${month}/${p.basis}`;
    const row = months.get(key) || { month, basis: p.basis, hits: 0, count: 0 };
    row.count++;
    if (p.evaluation.suggestedStatus === 'confirmed') row.hits++;
    months.set(key, row);
  }
  return { registered: timed.length, rejected: rejected.length, awaitingReview: timed.length - rejected.length - eligible.length,
    linked: linked.length, due: due.length, verified: verified.length, hits, misses: verified.length - hits,
    accuracy: rate(hits, verified.length), verificationRate: rate(verified.length, due.length),
    unsupportedDecisions: timed.filter(p => p.status !== 'pending' && !verified.includes(p)).length,
    trend: [...months.values()].sort((a,b) => b.month.localeCompare(a.month)).map(row => ({ ...row, accuracy: rate(row.hits, row.count) })) };
}

export function overlaps(dimensions) {
  const buckets = new Map();
  for (const [dimension, dim] of Object.entries(dimensions)) for (const group of dim.groups) {
    if (!group.articleIds.length || group.value === '其他') continue;
    const key = JSON.stringify([...group.articleIds].sort());
    const bucket = buckets.get(key) ?? { count: group.articleIds.length, values: [] };
    bucket.values.push({ dimension, value: group.value });
    buckets.set(key, bucket);
  }
  return [...buckets.values()].filter(item => item.values.length > 1);
}

export function roundEvidence(hypothesis, ev, samples = []) {
  const definition = [hypothesis.dimension, hypothesis.claim, ev.value, ev.reference, ev.operator, ev.threshold, ev.basis, ev.metric];
  const used = new Set([...(ev.articleIds || []), ...(ev.referenceArticleIds || [])]);
  const captured = samples.filter(s => used.has(s.id) && s.capturedAt).map(s => s.capturedAt).sort();
  return { id: hypothesis.id, claim: hypothesis.claim, definition: createHash('sha256').update(JSON.stringify(definition)).digest('hex'),
    observedAt: captured.at(-1) || null, matchedTopics: ev.matchedTopics, matchedLift: ev.matchedLift,
    operator: ev.operator, threshold: ev.threshold, metric: ev.metric, status: hypothesis.status,
    basis: ev.basis, verdict: ev.roundVerdict || 'pending', reason: ev.reason, value: ev.value, reference: ev.reference,
    medianReads: ev.medianReads, baseline: ev.baseline, articleIds: ev.articleIds ?? [], referenceArticleIds: ev.referenceArticleIds ?? [] };
}

// 只把不含重复文章的定时观察算作独立证据。新反例优先，滚动窗口重复保存不会增加票数。
export function evidenceTrack(hypothesis, ev, reviews, now) {
  const fact = roundEvidence(hypothesis, ev);
  const used = new Set();
  const rounds = [];
  for (const review of reviews) {
    const row = review.evidence.find(e => e.id === hypothesis.id && e.definition === fact.definition);
    if (!row || row.verdict === 'pending' || row.basis === 'total') continue;
    const ids = unique([...row.articleIds, ...row.referenceArticleIds]);
    if (!ids.length || ids.some(id => used.has(id))) continue;
    for (const id of ids) used.add(id);
    rounds.push({ id: review.id, createdAt: review.createdAt, observedAt: row.observedAt || review.createdAt, verdict: row.verdict });
  }
  const support = rounds.filter(row => row.verdict === 'supported').length;
  const against = rounds.length - support;
  const last = rounds[0];
  const stale = Boolean(last && now - Date.parse(last.observedAt) > 90 * DAY);
  const conflict = (hypothesis.status === 'supported' && fact.verdict === 'rejected') || (hypothesis.status === 'rejected' && fact.verdict === 'supported');
  const counter = conflict || last?.verdict === 'rejected' || fact.verdict === 'rejected';
  const repeated = support >= 2 && rounds.slice(0, 2).every(row => row.verdict === 'supported' && now - Date.parse(row.observedAt) <= 90 * DAY);
  const level = stale ? '需要更新' : counter ? '出现反例' : fact.verdict === 'pending' ? '等待证据'
    : repeated ? '重复支持' : '初步线索';
  return { level, support, against, rounds, stale, conflict, repeated: repeated && !stale && !counter,
    due: Boolean(hypothesis.nextCheckAt && Date.parse(hypothesis.nextCheckAt) <= now) };
}

export function writingAdvice(hypotheses, predictions, rules, topic) {
  const relevant = hypotheses.filter(h => !topic || (h.dimension === 'topic'
    ? [h.cohortEvidence.value, h.cohortEvidence.reference].includes(topic)
    : !h.cohortEvidence.matchedTopics?.some(t => t.usable) || h.cohortEvidence.matchedTopics.some(t => t.usable && t.topic === topic)));
  const advice = relevant.map(h => {
    const ev = h.cohortEvidence;
    const uses = predictions.filter(p => p.submission?.hypothesisIds?.includes(h.id) && p.evaluation.reliable && p.evaluation.scope === 'article');
    const action = h.track.stale ? '原有证据已超过 90 天，请重新取样。' : h.track.conflict || h.track.level === '出现反例'
      ? '请检查反例，暂缓沿用原判断。' : ev.reason || (ev.suggestedStatus === 'supported' ? '在同类选题中复试，写前登记一个可测目标。' : '等待可比样本。');
    return { id: h.id, claim: h.claim, level: h.track.level, action, due: h.track.due,
      adopted: new Set(uses.map(p => p.targetArticleId)).size, verified: uses.length,
      hits: uses.filter(p => p.evaluation.suggestedStatus === 'confirmed').length,
      topic: ev.dimension === 'topic' ? ev.value : '', reference: ev.reference, relatedTopics: ev.matchedTopics?.filter(row => row.usable).map(row => row.topic),
      recommend: h.track.repeated && ev.suggestedStatus === 'supported' && h.status !== 'rejected' };
  });
  return { topic, preferences: rules.filter(r => r.status === 'active' && r.source === 'human').map(r => r.text),
    suggestions: advice.filter(row => row.recommend),
    revisit: advice.filter(row => !row.recommend).sort((a,b) => Number(b.due) - Number(a.due)) };
}
