import { createHash } from 'node:crypto';
import { executionsByDecision } from './evolution-decisions.js';

const versionOf = (data, revision) => createHash('sha256').update(JSON.stringify([data,revision])).digest('hex');
const suspended = new Set(['pause','adjust','discard','observe','propose']);
const isPaused = control => suspended.has(control?.action);
const stale = () => { throw Object.assign(new Error('决策或依据已变化，请刷新后重试'), { code:'DECISION_CHANGED' }); };
const invalid = message => { throw Object.assign(new Error(message), { code:'INVALID_EVOLUTION' }); };

export function validDecisionRow({target,record:r}) {
  const d = r?.data;
  return /^dc-[a-f0-9]{64}$/.test(target) && d?.id === target && r.id === target && Number.isSafeInteger(r.revision) && r.revision > 0
    && ['topic','writing','memory','rejection','hypothesis','prediction'].includes(d.type)
    && typeof d.title === 'string' && typeof d.reason === 'string' && typeof d.next === 'string'
    && d.evidence && Array.isArray(d.executions) && Number.isFinite(Date.parse(r.createdAt)) && Number.isFinite(Date.parse(r.updatedAt))
    && r.version === versionOf(d,r.revision);
}

export function decisionView(record) {
  const {data, ...meta} = record;
  const paused = isPaused(data.control);
  const live = !paused && !['archived','hold'].includes(data.status) && !data.blocked;
  const manual = { keep:'保留',adjust:'调整',discard:'放弃',observe:'继续观察',pause:'暂停' }[data.control?.action];
  const adopted = data.executions.filter(s => s.choice === 'adopt');
  const scored = adopted.flatMap(s=>s.windows.filter(w=>['confirmed','missed'].includes(w.status)));
  const missed = scored.filter(w=>w.status==='missed').length;
  const repeats = adopted.filter(s=>s.repeated).length;
  const result = manual || (data.status === 'archived' ? '归档' : !live ? '暂停复核' : repeats || missed || data.status==='missed' ? '建议调整' : '继续观察');
  return { ...data, ...meta, actionable:live && data.actionable, canPropose:live && data.status === 'propose', paused,
    assessment:{result,manual:Boolean(manual),adopted:adopted.length,retained:adopted.filter(s=>s.retained).length,
      verified:scored.length,missed,repeats} };
}

export function validateChoices(choices, items, actor) {
  if (!Array.isArray(choices) || choices.length > 12 || new Set(choices.map(c => c?.decisionId)).size !== choices.length) invalid('请核对决策数量和重复项');
  const valid = actor === 'agent' ? ['try','skip','recheck'] : ['pause','resume','keep','adjust','discard','observe','propose'];
  return choices.map(c => {
    const item = items.find(i => i.id === c?.decisionId);
    if (!item || c.version !== item.version || item.status === 'archived') stale();
    const reason = typeof c.reason === 'string' && c.reason.trim();
    if (!valid.includes(c.action) || !reason || reason.length > 300) invalid('请选择有效的处理方式，并写明 1 到 300 字理由');
    if ((c.action === 'propose' && !item.canPropose) || (c.action === 'try' && !item.actionable)
      || (c.action === 'keep' && (item.status === 'hold' || item.blocked))) stale();
    return { id:item.id, action:c.action, reason, basedOn:item.version };
  });
}

// 同一条决策只在依据、实际执行、作者裁决或 Agent 复核发生变化时追加版本。
// 取样筛选和普通读取均不写事件，也不把当年的证据日期用作生成时间。
export function decisionCenter(candidates, {history, sync, now, submissions, predictions, observations, labels, cohorts}) {
  const prior = new Map(), broken = new Set();
  for (const row of history.decisionRows()) {
    if (validDecisionRow(row)) prior.set(row.target,row.record);
    else broken.add(row.target);
  }
  const current = new Map(candidates.map(item => [item.id,item]));
  for (const [id,{data}] of prior) {
    if (!current.has(id)) current.set(id, { ...data, status:'archived', actionable:false,
      next:'原有依据已移出当前范围或被更新，仅保留历史及已关联的执行结果。' });
  }
  const executions = executionsByDecision([...current.values()],submissions,predictions,observations,labels);
  const items = [], changes = [];
  const at = new Date(now).toISOString();
  // 作者暂停一项试验后，同题材的假设和提议不能从另一入口继续推荐。
  const controls = new Map([...prior].map(([id,r]) => [id,r.data.control]));
  if (sync?.actor === 'human') for (const choice of sync.choices) controls.set(choice.id,choice);
  const holds = [...current.values()].filter(i => i.status !== 'archived' && i.hypothesisId && isPaused(controls.get(i.id)));
  for (const [id,item] of current) {
    if (broken.has(id)) continue;
    const old = prior.get(id);
    const data = { ...item, executions:executions.get(id) || [], control:old?.data.control ?? null, feedback:old?.data.feedback ?? null };
    const held = item.hypothesisId && holds.find(other => other.id !== id && other.hypothesisId === item.hypothesisId
      && (!other.topic || !item.topic || other.topic === item.topic));
    if (held && item.status !== 'archived') data.blocked = `作者已暂停关联决策「${held.title}」。`;
    const change = sync?.choices?.find(c => c.id === id);
    if (change) {
      const key = sync.actor === 'agent' ? 'feedback' : 'control';
      data[key] = { ...change, at, reviewId:sync.reviewId, ruleId:sync.ruleId };
    }
    const same = old && old.version === versionOf(data,old.revision);
    const revision = (old?.revision || 0) + 1;
    const record = same ? old : { id, data, revision, version:versionOf(data,revision),
      origin:old?.origin || (!sync || ['startup','import'].includes(sync.trigger) ? 'retrospective' : 'automatic'),
      createdAt:old?.createdAt || (sync ? at : null), updatedAt:sync ? at : null,
      actor:change ? sync.actor : 'system', trigger:sync?.trigger || 'preview' };
    if (!same && sync) changes.push(record);
    items.push(decisionView(record));
  }
  if (sync) history.recordDecisions(changes);
  const priority = i => i.status === 'archived' ? 8 : i.paused ? 7 : i.canPropose ? 0 : i.actionable ? 1 : i.status === 'hold' || i.blocked ? 2 : i.status === 'observe' ? 3 : 4;
  items.sort((a,b) => priority(a)-priority(b) || String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id));
  const active = items.filter(i => i.status !== 'archived');
  const gaps = [];
  if (cohorts.truncated) gaps.push('本轮样本不完整，先补采或核对快照。');
  if (!active.some(i => i.subject && i.actionable)) gaps.push(`近 ${cohorts.days} 天可用定时读数为 24h ${cohorts.windows['24h'].precise} 篇、72h ${cohorts.windows['72h'].precise} 篇。选题或写法比较需要同一时点、每组至少 3 篇，写法还需同题材。`);
  if (!active.length) gaps.push('有审核反馈、已登记的预测、假设或带出处的复盘后，系统会自动复核。');
  return { days:cohorts.days, basis:cohorts.basis, items, generated:items.length, actionable:active.filter(i => i.actionable).length,
    holds:active.filter(i => i.status === 'hold' || i.paused || i.blocked).length, proposals:active.filter(i => i.canPropose).length,
    observations:active.filter(i => !i.paused && !i.blocked && i.status === 'observe').length, gaps, skipped:broken.size };
}

export function decisionBrief(center, topic) {
  const items = center.items.filter(i => i.status !== 'archived' && (!topic || !i.topic || i.topic === topic));
  const summarize = ({id,version,type,title,reason,next,topic,basis,days,dimension,subject,reference,hypothesisId,status,paused,blocked,actionable,control,assessment,feedback}) =>
    ({id,version,type,title,reason,next:paused || blocked ? blocked || '作者已暂停，暂不采用。' : next,
      topic,basis,days,dimension,subject,reference,hypothesisId,status,paused,blocked,actionable,control,assessment,feedback});
  return { days:center.days, basis:center.basis, gaps:center.gaps, actions:items.filter(i => i.actionable && (!i.subject || ['topic','titleStyle'].includes(i.dimension))).map(summarize),
    holds:items.filter(i => i.paused || i.blocked || i.status === 'hold').map(summarize),
    observe:items.filter(i => !i.paused && !i.blocked && ['observe','propose'].includes(i.status)).slice(0,12).map(summarize) };
}

export function decisionHold(center, hypothesisId, topic) {
  return center.items.find(i => i.hypothesisId === hypothesisId && i.status !== 'archived' && (i.paused || i.blocked)
    && (!i.topic || !topic || i.topic === topic));
}
