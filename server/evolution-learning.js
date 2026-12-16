import { randomUUID } from 'node:crypto';
import { shanghaiDay, uploadMinuteOverlap } from '../src/wechat-range.js';
import { basisInClaim, claimSubject, forecastIssue, groupConditionIssue, readsOnly } from './evolution-evidence.js';

const unique = values => [...new Set(values.filter(Boolean))];
const list = value => Array.isArray(value) ? value : [];
export const taskPredictions = s => unique([...list(s?.evolution?.predictionIds), ...list(s?.evolution?.predictionLinks).map(l => l?.predictionId)]);
export const rate = (n, total) => total ? Math.round(1000 * n / total) / 1000 : null;

export function articleStats(title, body) {
  const result = { titleLength: [...String(title || '').replace(/\s/g, '')].length };
  if (typeof body !== 'string' || !body.trim()) return result;
  const text = body.replace(/```[\s\S]*?```|`[^`\n]+`/g, '');
  const image = /!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>/gi;
  const plain = text.replace(image, '').replace(/<\/?(?:div|p|section|br|h[1-6]|li)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_#>]/g, '');
  return { ...result, images: (text.match(image) ?? []).length,
    emphasisCount: (text.match(/\*\*[^*\n]+\*\*|__[^_\n]+__|<(?:strong|b)\b[^>]*>/gi) ?? []).length,
    characters: [...plain.replace(/\s/g, '')].length, paragraphs: plain.split(/\n+/).filter(s => s.trim()).length };
}

function adoptionDefinition(h, labels) {
  const { id, dimension, claim, reference, metric, operator, minLift } = h;
  return { id, dimension, claim, subject: claimSubject(h, labels), reference, metric, operator, minLift,
    basis: h.basis || basisInClaim(claim) };
}

function matchesDeclaration(p, h, labels) {
  return h.subject && h.subject === claimSubject(p, labels) && h.dimension === p.dimension
    && ['24h','72h'].includes(p.basis) && (!h.basis || h.basis === p.basis)
    && readsOnly(h) && !groupConditionIssue(h) && !forecastIssue(p);
}

export function taskForSubmission(input, predictions, hypotheses, submissions, labels) {
  const ids = (values, known) => {
    if (!Array.isArray(values) || values.length > 20 || values.some(id => !known.some(row => row.id === id))) {
      throw Object.assign(new Error('请检查关联的预测和假设 ID'), { code: 'INVALID_DRAFT' });
    }
    return unique(values);
  };
  const links = input.predictionLinks ?? [];
  const fail = () => { throw Object.assign(new Error('一条预测只能关联一条相同维度、写法和时点的阅读假设。同稿同假设每个时点限一条，请核对 predictionLinks'), { code: 'INVALID_DRAFT' }); };
  if (!Array.isArray(links) || links.length > 20 || new Set(links.map(l => l?.predictionId)).size !== links.length) fail();
  const predictionIds = ids(unique([...ids(input.predictionIds ?? (input.predictionId ? [input.predictionId] : []), predictions),
    ...ids(links.map(l => l?.predictionId), predictions)]), predictions);
  const hypothesisIds = ids(unique([...ids(input.hypothesisIds ?? [], hypotheses), ...ids(links.map(l => l?.hypothesisId), hypotheses)]), hypotheses);
  if (!predictionIds.length && !hypothesisIds.length) return null;
  const selected = predictions.filter(p => predictionIds.includes(p.id));
  if (selected.some(p => p.status !== 'pending' || p.hadBinding || p.targetArticleId || !p.basis)
    || submissions.some(s => taskPredictions(s).some(id => predictionIds.includes(id)))) {
    throw Object.assign(new Error('只能关联尚未投稿的待验证单篇预测。新稿请先登记新一轮预测。'), { code: 'INVALID_DRAFT' });
  }
  if (selected.some(p => forecastIssue(p))) {
    throw Object.assign(new Error('预测条件无法核验。请重新登记后再关联投稿。'), { code: 'INVALID_DRAFT' });
  }
  const declarations = hypotheses.filter(h => hypothesisIds.includes(h.id)).map(h => adoptionDefinition(h, labels));
  const assigned = new Set();
  const predictionLinks = links.map(({ predictionId, hypothesisId }) => {
    const p = selected.find(p => p.id === predictionId);
    const h = declarations.find(h => h.id === hypothesisId);
    const slot = `${hypothesisId}/${p.basis}`;
    if (!matchesDeclaration(p, h, labels) || assigned.has(slot)) fail();
    assigned.add(slot);
    return { predictionId, hypothesisId };
  });
  return { taskId: selected[0]?.taskId || randomUUID(), predictionIds, hypothesisIds, declarations, predictionLinks,
    originalTitle: String(input.title || '').trim().slice(0, 64) };
}

// 投稿与发表之间没有稳定的外部 ID。人工确认其中一个预测后，同一投稿的其他时点可复用确认结果。
export function submissionIndex(submissions) {
  const byPrediction = new Map(), conflicts = new Map();
  for (const s of submissions) for (const id of taskPredictions(s)) {
    if (!s.id || byPrediction.has(id)) {
      conflicts.set(id, s.id ? '同一预测出现在多篇投稿中。' : '缺少投稿编号。');
      byPrediction.delete(id);
    } else if (!conflicts.has(id)) byPrediction.set(id, s);
  }
  return { byPrediction, conflicts };
}

export function describeSubmission(s, items, prediction) {
  if (!s) return null;
  const normalized = value => String(value || '').replace(/\s/g, '').toLowerCase();
  const candidates = s.status === 'uploaded' && !prediction.targetArticleId ? items.filter(item =>
    [s.article?.title, s.evolution.originalTitle].some(title => title && normalized(item.title) === normalized(title))
    && (Date.parse(item.publishedAt) >= Date.parse(s.uploadedAt) || uploadMinuteOverlap(item.publishedAt,s.uploadedAt))
    && Date.parse(item.publishedAt) >= Date.parse(prediction.createdAt)) : [];
  const links = list(s.evolution.predictionLinks).filter(l => l?.predictionId === prediction.id);
  return { id: s.id, taskId: s.evolution.taskId, title: s.article?.title, originalTitle:s.evolution.originalTitle, status: s.status,
    titleChanged: s.article?.title !== s.evolution.originalTitle, edited: Boolean(s.evolution.editedAt),
    uploadedAt: s.uploadedAt, hypothesisIds: list(s.evolution.hypothesisIds),
    hypothesisId: links.length === 1 ? links[0].hypothesisId : null,
    candidateIds: candidates.map(item => item.id) };
}

// 一稿仅对一个假设计一次采用。只有投稿时明确关联、发表时仍保留的写法才能分时点列出伴随结果。
export function submissionOutcomes(hypotheses, submissions, predictions, observations, labels, topic) {
  const byId = new Map(predictions.map(p => [p.id, p]));
  const outcomes = [];
  for (const h of hypotheses) {
    const current = adoptionDefinition(h, labels);
    const groups = new Map();
    for (const submission of submissions) {
      const { evolution, status } = submission || {};
      if (!list(evolution?.hypothesisIds).includes(h.id)) continue;
      const declarations = list(evolution.declarations).filter(r => r?.id === h.id);
      const declared = declarations.length === 1 && declarations[0];
      const linked = taskPredictions(submission).map(id => byId.get(id)).filter(p => p?.targetArticleId);
      const articleId = linked[0]?.targetArticleId;
      // 无法唯一核对发表稿时，连题材也不能按第一条关联猜测。
      const verified = status === 'uploaded' && articleId && linked.every(p => p.targetArticleId === articleId && !p.evaluation?.invalidBinding);
      const feature = verified ? observations.get(articleId)?.features : null;
      const group = feature?.topic || '';
      if (topic && group !== topic) continue;
      const row = groups.get(group) ?? { id: h.id, claim: h.claim, topic: group, declared: 0, retained: 0, withdrawn: 0, unknown: 0,
        windows: { '24h': { hits: 0, count: 0 }, '72h': { hits: 0, count: 0 } } };
      groups.set(group, row);
      row.declared++;
      const actual = feature?.[h.dimension];
      const source = feature?.sources?.[h.dimension];
      if (!declared?.subject || Object.keys(current).some(key => declared[key] !== current[key])
        || !actual || ['其他','待定'].includes(actual) || !source || source === 'draft') { row.unknown++; continue; }
      if (actual !== declared.subject) { row.withdrawn++; continue; }
      row.retained++;
      // 从投稿原始映射判断唯一性，再看当前可计分的预测。时点丢失时该假设的两格都无法核实。
      const mapped = list(evolution.predictionLinks).filter(link => link?.hypothesisId === h.id).map(link => byId.get(link.predictionId));
      if (mapped.some(p => !p?.basis)) continue;
      for (const [basis, w] of Object.entries(row.windows)) {
        const matches = mapped.filter(p => p.basis === basis);
        if (matches.length !== 1) continue;
        const [p] = matches;
        if (p.targetArticleId !== articleId || p.submission?.hypothesisId !== h.id || p.submission.id !== submission.id) continue;
        if (!matchesDeclaration(p, declared, labels) || !p.evaluation?.frozenAt || !p.evaluation.reliable
          || !['confirmed','missed'].includes(p.evaluation.suggestedStatus)) continue;
        w.count++;
        if (p.evaluation.suggestedStatus === 'confirmed') w.hits++;
      }
    }
    outcomes.push(...groups.values());
  }
  return outcomes;
}

function scores(results) {
  const verified = results.filter(ev => ev?.frozenAt && ev.reliable && ['confirmed', 'missed'].includes(ev.suggestedStatus));
  const hits = verified.filter(ev => ev.suggestedStatus === 'confirmed').length;
  const months = new Map();
  for (const ev of verified) {
    const month = shanghaiDay(ev.dueAt).slice(0, 7);
    const key = `${month}/${ev.basis}`;
    const row = months.get(key) || { month, basis: ev.basis, hits: 0, count: 0, late: 0, unknown: 0 };
    row.count++;
    if (ev.suggestedStatus === 'confirmed') row.hits++;
    if (ev.binding === 'late') row.late++;
    if (!ev.binding || ev.binding === 'unknown') row.unknown++;
    months.set(key, row);
  }
  return { verified: verified.length, hits, misses: verified.length - hits, accuracy: rate(hits, verified.length),
    late: verified.filter(ev => ev.binding === 'late').length,
    unknown: verified.filter(ev => !ev.binding || ev.binding === 'unknown').length,
    trend: [...months.values()].sort((a,b) => b.month.localeCompare(a.month) || a.basis.localeCompare(b.basis))
      .map(row => ({ ...row, accuracy: rate(row.hits, row.count) })) };
}

export function forecastMetrics(predictions, archives = [], first) {
  const timed = predictions.filter(p => p.basis);
  const archived = archives.filter(p => p.basis);
  first ??= new Map([...timed, ...archived].map(p => [p.id, p.originalResult ?? p.evaluation]));
  const rejected = timed.filter(p => p.submission?.status === 'rejected');
  const eligible = timed.filter(p => !p.submission || p.submission.status === 'uploaded');
  const linked = eligible.filter(p => p.targetArticleId && !p.evaluation.invalidBinding);
  const due = linked.filter(p => p.evaluation.due);
  const corrected = scores(due.map(p => p.evaluation));
  const ids = new Set([...timed, ...archived].map(p => p.id));
  // 旧版删除过的预测可能只剩 SQLite 中的首次快照。保留其可核验成绩，不补造登记信息。
  const orphaned = [...first.keys()].filter(id => !ids.has(id)).length;
  return { ...scores([...first.values()]), corrected, registered: ids.size + orphaned, archived: archived.length, orphaned,
    rejected: rejected.length, awaitingReview: timed.length - rejected.length - eligible.length,
    invalidBindings: timed.filter(p => p.evaluation.invalidBinding).length,
    observationConflicts: due.filter(p => p.evaluation.observationConflict).length,
    conditionIssues: timed.filter(p => p.evaluation.blocker === 'condition').length,
    linked: linked.length, due: due.length, provisional: due.filter(p => p.evaluation.provisional).length,
    verificationRate: rate(corrected.verified, due.length),
    unsupportedDecisions: timed.filter(p => p.status !== 'pending' && !(p.evaluation.frozenAt && p.evaluation.reliable)).length };
}

export function overlaps(dimensions) {
  const buckets = new Map();
  for (const [dimension, dim] of Object.entries(dimensions)) for (const group of dim.groups) {
    if (!group.articleIds.length || group.value === '其他') continue;
    const key = JSON.stringify([...group.articleIds].sort());
    const bucket = buckets.get(key) ?? { count: group.articleIds.length, values: [], articleIds: group.articleIds, ratio: 1 };
    bucket.values.push({ dimension, value: group.value });
    buckets.set(key, bucket);
  }
  const rows = [...buckets.values()];
  const result = rows.filter(item => item.values.length > 1);
  for (const [i, a] of rows.entries()) {
    const ids = new Set(a.articleIds);
    for (const b of rows.slice(i + 1)) {
      const articleIds = b.articleIds.filter(id => ids.has(id));
      const count = articleIds.length;
      const total = a.count + b.count - count;
      if (count >= 2 && count / total >= 0.6) result.push({ count, total, partial: true,
        ratio: rate(count, total), articleIds, values: [...a.values, ...b.values] });
    }
  }
  return result;
}

export function writingAdvice(hypotheses, outcomes, rules, topic, holdFor = () => null) {
  const advice = hypotheses.flatMap(h => (h.track.topics.length ? h.track.topics : [h.track]).map(track => {
    const ev = h.cohortEvidence;
    const stop = holdFor(h.id,track.topic);
    const disabled = rules.some(r=>r.decisionStatus==='disabled' && r.evidence?.hypothesisId===h.id && r.topic===track.topic);
    const below = ev.operator?.startsWith('l');
    const action = stop ? stop.blocked || `作者已暂停。${stop.control.reason}`
      : disabled ? '作者已停用相应数据策略。'
      : ev.truncated ? '本轮取样不完整，请补齐数据或缩小验证范围。'
      : ev.basis === 'total' ? '只有累计阅读，请补齐定时快照。'
      : h.status === 'rejected' ? '作者已否定，暂缓沿用。'
      : track.conflict || track.level === '出现反例' ? '请检查反例，暂缓沿用原判断。'
      : track.stale ? '剔除超过 90 天的读数后，证据不足，请重新取样。'
      : track.sensitive ? '移除一篇文章就可能改变结论，请补充同题材样本。'
      : track.verdict === 'supported' && below ? '主组符合偏低的假设，复核差异，暂不扩大使用。'
      : track.verdict === 'supported' ? '在同类选题中复试，写前登记一个可测目标。'
      : track.topic && ev.matchedTopics?.some(p => p.topic === track.topic && p.usable) ? '本题材未达到比较门槛，继续观察。' : ev.reason || '等待可比样本。';
    return { id: h.id, dimension:h.dimension, claim: h.claim, level: track.level, action, due: track.due,
      support: track.activeSupport, against: track.activeAgainst, overlappingCounters: track.activeCounters.length,
      topic: track.topic, reference: ev.reference, basis: ev.basis, recommend: !stop && !below && !disabled && track.repeated && h.status !== 'rejected' };
  })).filter(r => !topic || !r.topic || r.topic === topic);
  return { topic, outcomes, preferences: rules.filter(r => r.applicable && r.kind === 'preference').map(r => r.text),
    suggestions: advice.filter(row => row.recommend),
    revisit: advice.filter(row => !row.recommend).sort((a,b) => Number(b.due) - Number(a.due)) };
}
