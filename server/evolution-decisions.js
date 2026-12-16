// 决策由现有的对照、冻结成绩、复盘和审核记录推导。没有外部模型调用，不修改任何原始判定。
import { createHash } from 'node:crypto';
import { claimSubject, compareReadings, forecastIssue } from './evolution-evidence.js';
import { taskPredictions } from './evolution-learning.js';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rows = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' ? value.trim() : '';
const timed = basis => basis === '24h' || basis === '72h';
const classified = label => label && !['其他','待定'].includes(label);
const names = { topic:'选题', angle:'角度', framework:'框架', opening:'开篇', ending:'结尾', titleStyle:'标题', visual:'配图', emphasis:'强调', wording:'措辞' };
const conclusion = { pending:'待验证', supported:'已验证', rejected:'已否定', confirmed:'命中', missed:'未中' };
const operators = { gt:'高于', gte:'不低于', lt:'低于', lte:'不高于' };

function candidate(type, key, fields) {
  return { id: `dc-${digest([type, key])}`, type, status: 'observe', actionable: false, ...fields };
}

function contrast(group, samples) {
  const main = new Set(group?.articleIds), reference = new Set(group?.referenceArticleIds);
  return {
    count: group?.count ?? 0, referenceCount: group?.referenceCount ?? 0,
    median: group?.medianReads ?? null, baseline: group?.baseline ?? null,
    samples: samples.filter(s => main.has(s.id) || reference.has(s.id)).map(s => ({ id: s.id, title:s.title,
      main: main.has(s.id), reference: reference.has(s.id), reads:s.reads, capturedAt:s.capturedAt, snapshotId:s.snapshotId,
      sensitive: Boolean(group.sensitiveIds?.includes(s.id)) })).sort((a,b) => a.id.localeCompare(b.id)),
  };
}

function hypothesesForReview(memory, reviews) {
  const result = [];
  for (const h of memory.hypotheses) {
    const ev = h.cohortEvidence;
    for (const track of h.track.topics.length ? h.track.topics : [h.track]) {
      const pair = h.dimension === 'topic' || !track.topic ? ev : ev.matchedTopics?.find(t => t.topic === track.topic);
      // 累计量会随采集持续变化，既不是独立证据也不能触发版本更新。
      const current = timed(ev.basis) ? contrast(pair, memory.samplesByBasis[ev.basis] || []) : {};
      const key = [h.id, track.definition, track.topic];
      const base = { hypothesisId:h.id, definition:track.definition, topic:track.topic, dimension:h.dimension,
        subject:ev.value, reference:ev.reference, basis:ev.basis, days:memory.cohorts.days, claim:h.claim };
      const counter = timed(ev.basis) && (track.conflict || track.level === '出现反例');
      const draftOnly = current.samples?.some(s => memory.features?.get(s.id)?.sources?.[h.dimension] === 'draft');
      const related = memory.standingRules.find(r => r.evidence?.hypothesisId === h.id && r.topic === track.topic);
      const disabled = related?.decisionStatus === 'disabled';
      const blocked = h.status === 'rejected' || disabled || counter || ev.truncated || track.stale || draftOnly || (timed(ev.basis) && track.sensitive);
      const usable = !blocked && timed(ev.basis) && track.verdict === 'supported' && classified(track.topic);
      const repeated = usable && track.repeated;
      const supports = track.activeSupport, against = track.activeAgainst;
      const evidence = { ...current, operator:ev.operator, threshold:ev.threshold, status:h.status,
        support:supports, against, overlapping:track.activeCounters.length, level:timed(ev.basis) ? track.level : '等待定时读数',
        verdict:timed(ev.basis) ? track.verdict : 'pending', articleIds:h.evidenceArticleIds, nextCheckAt:h.nextCheckAt,
        rounds:track.activeRounds.map(({ id, observedAt, verdict, articleIds, referenceArticleIds }) => ({ id, observedAt, verdict, articleIds, referenceArticleIds })),
        counterReviews:track.activeCounters.map(r => r.id),
        reviews:reviews.filter(r => !r.invalid && r.evidence.some(e => e.id === h.id && e.definition === track.definition
          && (!e.topic || !track.topic || e.topic === track.topic))).slice(0, 3).map(r => r.id) };
      const reason = disabled ? '作者已停用相应数据策略。' : ev.truncated ? '采集范围或观测不完整，暂停推断。'
        : draftOnly ? '当前分组使用了投稿正文推断的标签，请先核对发表版本。'
        : counter ? `出现相反证据或与原判断冲突。近 90 天独立反对 ${against} 轮，重叠反例 ${track.activeCounters.length} 条。`
          : h.status === 'rejected' ? '台账已否定这项假设。'
            : timed(ev.basis) && track.sensitive ? '移除一篇文章就可能改变结论。'
              : track.stale ? '历史读数已超出 90 天。'
                : !timed(ev.basis) ? '只有累计阅读，不能比较不同发布时间的文章。'
                  : usable ? `本轮符合比较条件，近 90 天有 ${supports} 轮独立支持。`
                    : track.topic && !pair ? '当前没有该题材的有效对照。'
                      : ev.reason || '当前差异未达到假设设定的门槛。';
      const next = disabled ? '如需重新使用，请先在全局记忆中复核。' : h.status === 'rejected' ? '保留否定判断，出现新证据时再复核。'
        : counter ? '暂停沿用，核对反例和分组后再做一次独立对照。'
          : usable && ev.operator?.startsWith('l') ? '核对阅读偏低的原因，暂不扩大使用。'
          : repeated ? '核对题材和反例，可提议为长期策略，等待作者确认。'
            : usable ? `再用不同文章复试，累计两轮独立支持后再考虑长期使用。`
              : ev.blocker === 'condition' || ev.blocker === 'metric' || !ev.value || !ev.reference || !ev.operator
                ? '核对主组、对照组和可测的阅读指标。'
                : `补齐${h.dimension === 'topic' ? '' : '同题材'}双方各至少 3 篇的${timed(ev.basis) ? ev.basis : '定时'}读数，再保存复盘。`;
      result.push(candidate('hypothesis', key, { ...base, title:h.claim, status: blocked ? 'hold' : repeated ? 'supported' : 'observe',
        reason, next, evidence }));
      if (!operators[ev.operator] || !timed(ev.basis) || !classified(track.topic) || !classified(ev.value) || !ev.reference || ev.value===ev.reference) continue;
      const below = ev.operator.startsWith('l');
      const explore = !blocked && !below && !usable && ['samples','match'].includes(ev.blocker)
        && (memory.samplesByBasis[ev.basis]?.length || 0) >= 3 && (current.count || current.referenceCount);
      if (!usable && !explore && !blocked) continue;
      const title = `${names[h.dimension]}试验 · ${ev.value} 与 ${ev.reference}`;
      const action = below ? `保留对照组，复查「${ev.value}」阅读偏低的原因，暂不扩大使用。`
        : `下一篇试用「${ev.value}」，保留「${ev.reference}」对照。先登记 ${ev.basis} 阅读目标。`;
      result.push(candidate(h.dimension === 'topic' ? 'topic' : 'writing', key, { ...base, title, evidence, reason,
        status:blocked || below ? 'hold' : repeated ? 'supported' : 'trial', actionable:!blocked && !below,
        next:blocked ? next : explore ? `仅作探索，先登记 ${ev.basis} 目标，试用「${ev.value}」。${next}` : action }));
      if (repeated && !below && !related) {
        result.push(candidate('memory', key, { ...base, evidence, status:'propose', reason,
          title:`建议保留「${track.topic}」的${names[h.dimension]}策略`, next,
          proposal:`在「${track.topic}」题材中${ev.operator==='gt'?'优先试用':'可选用'}「${ev.value}」，按 ${ev.basis} 阅读与「${ev.reference}」对照复核。` }));
      }
    }
  }
  return result;
}

// 未建立假设时也能发现可复试的差异。缺少完整分组时只计划补样，不按阅读量给小组排序。
function discovery(memory, results) {
  const { cohorts } = memory;
  if (!timed(cohorts.basis) || cohorts.truncated || cohorts.samples.some(s => !s.id)) return;
  const samples = cohorts.samples;
  const topics = Map.groupBy(samples.filter(s => classified(s.tags.topic)), s => s.tags.topic);
  const seen = new Set();
  let gap;
  for (const dimension of ['topic','titleStyle','angle','framework','opening','ending','visual','emphasis']) {
    const type = dimension === 'topic' ? 'topic' : 'writing';
    if (cohorts.dimensions[dimension].insufficientCoverage) continue;
    const scopes = type === 'topic' ? [['', samples]] : topics;
    for (const [topic, scope] of scopes) {
      const groups = Map.groupBy(scope.filter(s => classified(s.tags[dimension]) && memory.features?.get(s.id)?.sources?.[dimension] !== 'draft'), s => s.tags[dimension]);
      const eligible = [...groups].filter(([,g]) => g.length >= 3);
      if (eligible.length < 2) {
        if (gap || groups.size < 2 || scope.length < 3 || results.some(r=>r.dimension===dimension && (!topic || !r.topic || r.topic===topic))) continue;
        const [[reference,right],[subject,left]] = [...groups].sort((a,b)=>b[1].length-a[1].length || a[0].localeCompare(b[0]));
        const group = compareReadings({operator:'gt',threshold:0.1},left,right);
        const scopeTopic = topic || subject;
        gap = candidate(type,[dimension,scopeTopic,subject,reference,cohorts.basis],{
          topic:scopeTopic,dimension,subject,reference,days:cohorts.days,basis:cohorts.basis,status:'trial',actionable:true,
          title:`补样试验 · ${subject} 与 ${reference}`,
          reason:`主组 ${left.length} 篇，对照 ${right.length} 篇。样本不足，尚不能判断哪一组更好。`,
          next:`题材合适时试写一篇「${subject}」，写前登记 ${cohorts.basis} 目标。主组还差 ${3-left.length} 篇，对照还差 ${Math.max(0,3-right.length)} 篇。`,
          evidence:contrast(group,scope) });
        continue;
      }
      const median = ([,g]) => { const v = g.map(s => s.reads).sort((a,b)=>a-b); return (v[(v.length-1)>>1]+v[v.length>>1])/2; };
      eligible.sort((a,b) => median(b)-median(a) || a[0].localeCompare(b[0]));
      const [[subject,left],[reference,right]] = eligible;
      const scopeTopic = topic || subject;
      if (results.some(r => r.dimension === dimension && (!r.topic || r.topic === scopeTopic || r.topic === reference)
        && (!r.subject || r.subject === subject || r.subject === reference))) continue;
      const group = compareReadings({ operator:'gt', threshold:0.1 },left,right);
      if (group.roundVerdict !== 'supported' || group.sensitiveIds.length) continue;
      const signature = digest([...group.articleIds,...group.referenceArticleIds].sort());
      if (seen.has(signature)) continue;
      seen.add(signature);
      results.push(candidate(type, [dimension,scopeTopic,subject,reference,cohorts.basis], {
        topic:scopeTopic, dimension, subject, reference, days:cohorts.days, basis:cohorts.basis, status:'trial', actionable:true,
        title:`试验${names[dimension]} · ${subject} 与 ${reference}`,
        reason:`${cohorts.basis} 阅读中位数 ${group.medianReads} 与 ${group.baseline} 次。仅供探索，题材与写法可能同时变化。`,
        next:`试用「${subject}」前登记 ${cohorts.basis} 阅读目标。与「${reference}」做独立对照。`,
        evidence:contrast(group,scope) }));
      if (seen.size >= 3) return;
    }
  }
  if (gap && !results.some(i=>i.actionable && i.subject)) results.push(gap);
}

// 依据拒稿中明确出现的词语给出检查项。与作者偏好的文字重合只用作检索线索。
const checks = [
  ['术语与单位',/术语|单位|缩写|看不懂|不知道.{0,5}(什么|意思)|\btok\b/i,'首次出现缩写时写明中文含义。数字写清对象、单位和时间范围。'],
  ['自然表达',/AI\s*味|机器味|对仗|口号|语气|段落.{0,12}(一样|字数|长短|等长)|不通顺/i,'朗读开头和结尾，删掉空泛对仗，按语义重新分段。'],
  ['证据与范围',/来源|事实|证据|夸大|核实|因果|口径|数据有误/,'逐项核实数字和出处，将推测与已证实的事实分开。'],
  ['标题范围',/标题|题文不符/,'逐句对照正文，收窄标题中无法证实的范围。'],
  ['配图',/配图|图片|图注|插图/,'核对每张图与上下文、说明和原始资料是否一致。'],
];

function rejectionDecisions(submissions, rules, now) {
  const groups = new Map();
  for (const item of submissions) {
    const note = text(item?.reviewNote);
    if (item?.status !== 'rejected' || !text(item.id) || !note) continue;
    const matched = checks.filter(([,pattern]) => pattern.test(note));
    if (!matched.length) matched.push([`稿件复核 · ${text(item.article?.title) || item.id}`,null,'按原始反馈逐项复核，在投稿说明中写明修改位置。']);
    for (const [title,pattern,next] of matched) {
      const key = pattern ? title : `submission/${item.id}`;
      if (!groups.has(key)) groups.set(key, { title, pattern, next, feedback:[] });
      groups.get(key).feedback.push({ id:item.id, title:text(item.article?.title), note:note.slice(0,500), at:item.reviewedAt || item.updatedAt || null });
    }
  }
  return [...groups].map(([key,{title,pattern,next,feedback}]) => {
    feedback.sort((a,b) => String(b.at).localeCompare(String(a.at)) || a.id.localeCompare(b.id));
    const related = rules.filter(r => (r.kind === 'preference' && r.applicable && pattern?.test(r.text)) || feedback.some(f => f.id === r.evidence?.rejectionId))
      .map(({id,text,decisionStatus}) => ({id,text,status:decisionStatus}));
    const stale = feedback.every(f=>Date.parse(f.at)<now-90*86400000);
    return candidate('rejection', key, { title, status:stale?'archived':'check', actionable:!stale,
      next:stale?'最近反馈已超过 90 天，仅保留历史。作者偏好仍按原设置执行。':next,
      reason:`${feedback.length} 份拒稿反馈。${related.length ? '找到相关记忆，先检查执行情况。' : '请与现有规则逐项核对。'}`,
      evidence:{ feedback, related } });
  });
}

function forecastDecision(p) {
  const ev = p.evaluation || {};
  const conflict = ev.invalidBinding || ev.observationConflict || ['condition','baseline'].includes(ev.blocker) || ev.invalidResult;
  const measured = !conflict && !p.archivedAt && (!p.submission || p.submission.status === 'uploaded') && ev.frozenAt && ev.reliable && ['confirmed','missed'].includes(ev.suggestedStatus);
  const status = p.archivedAt ? 'archived' : conflict || p.submission?.status === 'rejected' ? 'hold' : measured ? ev.suggestedStatus : 'observe';
  const original = p.originalResult;
  const reason = p.archivedAt ? `已归档。${p.archiveReason || ''}` : measured ? `冻结读数 ${ev.actualReads} 次，${conclusion[status]}。`
    : !p.basis ? '旧分组预测缺少单篇定时目标，无法核验单篇成绩。'
    : ev.provisional ? '仍在观测容差内，暂不计分。' : ev.reason || '尚无可验证的单篇定时成绩。';
  const next = p.archivedAt ? '仅保留历史记录。' : measured ? status === 'missed' ? '复核目标和基准偏差，下篇重新登记，不改写原目标。' : '保留本次结果，下一篇用独立样本复试。'
    : !p.basis ? '旧分组预测仅供参考，下篇单独登记 24h 或 72h。'
      : ev.blocker === 'baseline' ? '缺少登记时的基准，请下一篇写前登记，不事后回填。'
      : conflict ? '先核对原始条件、关联文章和读数。' : p.submission?.status === 'rejected' ? '拒稿不计入成绩，重写后另行登记。'
        : !p.targetArticleId ? '确认发表后再关联文章。' : `核对发布后 ${p.basis} 前后 1 小时的快照。`;
  return candidate('prediction', p.id, { title:p.claim, predictionId:p.id, basis:p.basis, status, next, reason,
    evidence:{ articleId:p.targetArticleId, title:ev.title, baseline:p.baselineReads, target:p.basis ? p.targetReads ?? ev.threshold : null,
      direction:ev.direction, observed:measured ? ev.actualReads : null, dueAt:ev.dueAt, capturedAt:ev.capturedAt, frozenAt:ev.frozenAt,
      binding:ev.binding, declared:conclusion[p.status], note:p.reason, submissionId:p.submission?.id,
      original:original?.reliable ? { id:original.targetArticleId, reads:original.actualReads, status:conclusion[original.suggestedStatus] } : null } });
}

function wordingChecks(reviews, logs, now) {
  const unique = new Map();
  for (const review of reviews) {
    if (review.invalid) continue;
    for (const w of review.wording.items || []) if (text(w.point) && !unique.has(w.point)) {
      unique.set(w.point,{ reviewId:review.id, articleId:w.articleId, verification:w.verification, at:review.createdAt, apply:review.wording.apply });
    }
  }
  for (const log of logs) for (const point of log.points) {
    if (text(point) && point !== '—' && !unique.has(point)) unique.set(point,{ stamp:log.stamp, apply:log.apply });
  }
  return [...unique].map(([point,evidence],index) => {
    const stale = index >= 3 || (evidence.at && now - Date.parse(evidence.at) > 90 * 86400000);
    const actionable = !stale && Boolean(evidence.articleId && evidence.verification === '已在投稿正文找到');
    return candidate('writing', ['wording',point], { dimension:'wording', title:'复核措辞', reason:point,
      next:actionable && evidence.apply && evidence.apply !== '—' ? evidence.apply : '核对原文，判断同类表达是否需要调整。',
      actionable, status:stale ? 'archived' : actionable ? 'check' : 'observe', evidence });
  });
}

export function deriveDecisions(memory, { reviews, submissions, logs, now = Date.now() }) {
  const results = hypothesesForReview(memory, reviews);
  discovery(memory, results);
  results.push(...rejectionDecisions(submissions, memory.standingRules,now), ...wordingChecks(reviews, logs, now),
    ...memory.predictions.map(forecastDecision), ...memory.archivedPredictions.map(forecastDecision));
  for (const rule of memory.standingRules) {
    if (rule.kind !== 'strategy') continue;
    const status = rule.decisionStatus === 'disabled' ? 'archived' : rule.needsReview ? 'hold' : rule.decisionStatus === 'proposed' ? 'pending' : 'supported';
    results.push(candidate('memory', rule.id, { status, title:rule.text, topic:rule.topic, hypothesisId:rule.evidence?.hypothesisId,
      basis:rule.basis, days:rule.days, reason:rule.needsReview ? rule.reviewReason : status === 'archived' ? '作者已停用。'
        : status === 'pending' ? '等待作者确认。' : '作者已确认，同题材独立对照仍支持。',
      next:status === 'hold' ? '暂停推荐，保留作者原决定。核对同题材证据后再使用。' : '在全局记忆中核对原规则与适用范围。',
      evidence:{ruleId:rule.id, rounds:rule.currentEvidence?.activeRounds} }));
  }
  return results;
}

// 采用是投稿时的明确声明。服务器保存当时的条件，不接受客户端传来的策略、成绩或生效状态。
export function submissionDecisions(links, items, task, predictions, labels) {
  const fail = message => { throw Object.assign(new Error(message), { code:'INVALID_DRAFT' }); };
  if (!Array.isArray(links) || links.length > 12 || new Set(links.map(l => l?.decisionId)).size !== links.length) fail('请逐项核对决策，不能重复关联');
  const occupied = new Set();
  return links.map(link => {
    const item = items.find(i => i.id === link?.decisionId);
    if (!item || !item.actionable || item.version !== link.version) fail('决策已更新、暂停或不可执行，请重新获取最新写稿建议');
    const { choice, predictionIds = [] } = link;
    const reason = text(link.reason);
    if (!['adopt','skip'].includes(choice) || !reason || reason.length > 300) fail('请用 1 到 300 字说明采用位置或跳过原因');
    if (!Array.isArray(predictionIds) || predictionIds.length > 2 || (choice === 'skip' && predictionIds.length)) fail('请核对决策关联的预测');
    if (choice === 'adopt' && item.subject) {
      if (item.topic !== link.topic) fail('题材与决策适用范围不符');
      const bases = new Set();
      for (const id of predictionIds) {
        const p = predictions.find(p => p.id === id);
        if (!p || !task?.predictionIds.includes(id) || occupied.has(id) || !timed(p.basis) || bases.has(p.basis)
          || p.dimension !== item.dimension || claimSubject(p, labels) !== item.subject || forecastIssue(p) || !p.operator?.startsWith('g')
          || (!item.hypothesisId && task.predictionLinks?.some(l=>l.predictionId===id))
          || (item.hypothesisId && !task.predictionLinks.some(l => l.predictionId === id && l.hypothesisId === item.hypothesisId))) {
          fail('请关联同一稿件、维度、标签和假设的写前预测，每个时点限一条');
        }
        bases.add(p.basis);
        occupied.add(id);
      }
      if (!bases.has(item.basis)) fail(`采用试验前请先关联 ${item.basis} 的写前预测`);
    } else if (predictionIds.length) fail('检查项和跳过的决策不能计入阅读成绩');
    const { id, version, revision, type, title, topic, subject, dimension, basis, hypothesisId, definition } = item;
    return { decisionId:id, version, revision, type, title, topic, subject, dimension, basis, hypothesisId, definition, choice, reason, predictionIds };
  });
}

function execution(item, s, link, byId, observations, labels) {
  const row = { id:s.id, title:text(s.article?.title), status:s.status, at:s.createdAt, editedAt:s.evolution.editedAt,
    version:link.version, revision:link.revision, choice:link.choice, reason:link.reason, windows:[], actor:s.source === 'page' ? 'human' : 'agent' };
  if (link.choice === 'skip') return { ...row, outcome:'已跳过' };
  if (s.status === 'rejected') {
    const repeated = item.type === 'rejection' && item.evidence.feedback?.some(f => f.id === s.id);
    return { ...row, outcome:repeated ? '同类反馈再次出现，需调整' : '拒稿，不计成绩', repeated, note:text(s.reviewNote).slice(0,500) };
  }
  if (s.status !== 'uploaded') return { ...row, outcome:'等待审核' };
  if (!item.subject) return { ...row, outcome:'已通过审核，仍需核对发表版' };
  const linked = taskPredictions(s).map(id => byId.get(id)).filter(p => p?.targetArticleId);
  const articleId = linked[0]?.targetArticleId;
  if (!articleId || linked.some(p => p.targetArticleId !== articleId || p.evaluation?.invalidBinding)) return { ...row, outcome:'待核对发表归属' };
  const article = observations.get(articleId), feature = article?.features;
  Object.assign(row, { articleId, publishedAt:article?.item.publishedAt, publishedTitle:article?.item.title });
  const known = key => classified(feature?.[key]) && feature.sources?.[key] && feature.sources[key] !== 'draft';
  if (!known('topic') || !known(item.dimension)) return { ...row, outcome:'待核对发表版特征' };
  if (feature.topic !== item.topic || feature[item.dimension] !== item.subject) return { ...row, outcome:'发表版题材或写法已变，不计成绩', retained:false };
  const assigned = rows(link.predictionIds).map(id => byId.get(id));
  if (!assigned.some(p=>p?.basis===item.basis) || assigned.some(p => !p || !timed(p.basis)) || new Set(assigned.map(p => p.basis)).size !== assigned.length) return { ...row, outcome:'预测映射异常' };
  for (const p of assigned) {
    if (p.archivedAt) { row.windows.push({id:p.id,basis:p.basis,status:'archived'}); continue; }
    if (p.submission?.id !== s.id || (item.hypothesisId && p.submission.hypothesisId !== item.hypothesisId)
      || p.dimension !== item.dimension || claimSubject(p,labels) !== item.subject || forecastIssue(p) || !p.operator?.startsWith('g')) continue;
    const ev = p.evaluation;
    const counted = p.targetArticleId === articleId && ev.frozenAt && ev.reliable && !ev.observationConflict && ['confirmed','missed'].includes(ev.suggestedStatus);
    row.windows.push({ id:p.id, basis:p.basis, target:p.targetReads ?? ev.threshold, direction:ev.direction,
      status:counted ? ev.suggestedStatus : 'pending', observed:counted ? ev.actualReads : null, capturedAt:ev.capturedAt, binding:ev.binding });
  }
  const live = row.windows.filter(w=>w.status !== 'archived');
  return { ...row, retained:true, outcome:row.windows.length !== assigned.length ? '保留写法，预测映射待复核'
    : !live.length ? '保留写法，预测均已归档' : live.some(w => w.status === 'missed') ? '保留写法，目标未中，复查偏差'
      : live.every(w => w.status === 'confirmed') ? '保留写法，目标命中，继续观察' : '保留写法，等待可核验读数' };
}

export function executionsByDecision(items, submissions, predictions, observations, labels) {
  const candidates = new Map(items.map(i => [i.id,i]));
  const byId = new Map(predictions.map(p => [p.id,p]));
  const result = new Map();
  for (const s of submissions) {
    const links = rows(s.evolution?.decisionLinks);
    for (const link of links) {
      const item = candidates.get(link?.decisionId);
      if (!item || !text(s.id) || !['adopt','skip'].includes(link.choice) || !text(link.reason) || !Number.isSafeInteger(link.revision)
        || link.revision < 1 || !/^[a-f0-9]{64}$/.test(text(link.version)) || links.filter(l => l?.decisionId === item.id).length !== 1
        || ['type','topic','dimension','subject','definition','basis','hypothesisId'].some(k => item[k] !== link[k])) continue;
      if (!result.has(item.id)) result.set(item.id,[]);
      result.get(item.id).push(execution(item,s,link,byId,observations,labels));
    }
  }
  for (const list of result.values()) list.sort((a,b) => String(b.at).localeCompare(String(a.at)) || a.id.localeCompare(b.id));
  return result;
}
