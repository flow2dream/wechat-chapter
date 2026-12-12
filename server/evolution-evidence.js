// 计算只读证据。宽窗口仅用于解释缺测，精确分组和预测均要求偏差不超过一小时。
import { createHash } from 'node:crypto';
const HOUR = 3_600_000;
const BASIS = { '24h': 24, '72h': 72 };
const MIN_LIFT = 0.1;

function timeWindow(published, hours) {
  const target = published + hours * HOUR;
  const tolerance = Math.max(6, hours * 0.35) * HOUR;
  return { target, tolerance };
}

export function snapshotWindows(items, now) {
  const windows = [];
  for (const { id, publishedAt } of items) {
    const time = Date.parse(publishedAt);
    if (!id || !Number.isFinite(time)) continue;
    for (const hours of Object.values(BASIS)) {
      const { target, tolerance } = timeWindow(time, hours);
      if (target > now) continue;
      windows.push({ id, start: new Date(target - tolerance).toISOString(), end: new Date(Math.min(now, target + tolerance)).toISOString() });
    }
  }
  return windows;
}

export function basisInClaim(text) {
  const hit = String(text).match(/(?:^|\D)(24|72)\s*(?:h(?:ours?)?|小时)/i);
  return hit ? `${hit[1]}h` : '';
}

// 兼容历史预测的“基准 10”，避免将“高于基准 10%”当成基准值。
export function explicitBaseline(text) {
  const value = String(text).match(/基准(?:阅读(?:次数|量)?)?\s*(?:为|是|=|：|:)?\s*(\d+(?:\.\d+)?)(?![\d.]|\s*[%％])\s*(?:次)?(?=$|[，,。；;）)\s])/);
  return value ? Number(value[1]) : null;
}

export function matchSnapshot(snapshots, publishedAt, basis, now) {
  const published = Date.parse(publishedAt);
  const hours = BASIS[basis];
  if (!hours || !Number.isFinite(published)) return null;
  const { target, tolerance } = timeWindow(published, hours);
  if (now < target) return null;
  // 每日压缩后可能只剩一条快照。延续原来的容差，但展示实际取样时刻。
  let closest = null;
  for (const row of Array.isArray(snapshots) ? snapshots : []) {
    const time = Date.parse(row.capturedAt);
    if (!Number.isFinite(time) || time > now || time < published || !Number.isFinite(row.reads) || row.reads < 0) continue;
    const diff = Math.abs(time - target);
    if (diff > tolerance || (closest && (diff > closest.diff || (diff === closest.diff && time < closest.time)))) continue;
    closest = { time, diff, precise: diff <= HOUR, snapshotId: row.snapshotId || null,
      value: row.reads, capturedAt: row.capturedAt, ageHours: Math.round((time - published) / 360000) / 10 };
  }
  return closest;
}

const operators = /不低于|不高于|不如|优于|高于|低于|多于|少于|超过|不及|≥|≤|>|</;
const down = /更低|更差|偏弱|低于|少于|不如|不及|下降|不高|表现差|没用|下跌|降低|减少|≤|</;
const up = /更高|更好|有效|提升|多于|优于|带来|高于|增长|管用|表现好|超过|上涨|更容易|增加|≥|>/;

function directionOf(text) {
  if (/不低于/.test(text)) return 1;
  if (/不高于/.test(text)) return -1;
  const positive = up.test(text);
  const negative = down.test(text);
  if (positive === negative) return 0;
  const negated = /(?:没有|并未|并非|并不|没能|无法|难以|不会|不能|不曾|谈不上|算不上|不见得)(?:显著|明显)?(?:更高|更低|提升|下降|超过|高于|低于|更好|有效|增加|减少)/.test(text);
  return (positive ? 1 : -1) * (negated ? -1 : 1);
}

function splitClaim(claim) {
  const text = claim.replace(/（[^（）]*）|\([^()]*\)/g, '').replace(/\s+/g, '').replace(/[—–－]/g, '-');
  const index = text.search(/(?<!对|占)比(?!较|率|例|重|值|对|式)|相较于/);
  const op = text.match(operators);
  // “对比-取舍-建议”和“对比式”中的比属于标签。
  if (index >= 0 && (!op || index < op.index)) {
    const length = text.startsWith('相较于', index) ? 3 : 1;
    return [text.slice(0, index), text.slice(index + length)];
  }
  return op ? [text.slice(0, op.index), text.slice(op.index + op[0].length)] : [text, ''];
}

function groupName(fragment, labels) {
  const matches = labels.filter(name => name !== '其他' && name !== '待定' && fragment.includes(name));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return '';
  // 仅在明确出现同义术语时归组。笼统的“工具”不能命中“工具更新”。
  const aliases = [
    [/硬件成本|内存价格|显存价格/, '硬件与采购'], [/办公套件|办公插件/, '办公集成'],
    [/产品规则|权限默认值/, '权限与默认值'], [/研究披露|检测可靠性/, '研究与评测'],
    [/通用格式|行业标准/, '格式与标准'], [/接入规则|订阅配额|规则与配额/, '平台规则'],
  ];
  const names = aliases.filter(([regex, name]) => regex.test(fragment) && labels.includes(name));
  return names.length === 1 ? names[0][1] : '';
}

const pending = (data, reason) => ({ ...data, suggestedStatus: 'pending', confidence: null, reason });
const relative = (value, base) => base > 0 ? Math.round((value - base) / base * 10_000) / 10_000 : null;

const otherMetric = /收藏|点赞|转发|分享|点击率|打开率|阅读人数|更容易被点开|曝光量|完读率/;

// 同类选题分别对照。各题等权，避免某个题材在一组占比更高而改变方向。
function matchedTopics(samples, left, right, minimum) {
  const subjects = new Set(left);
  const peers = new Set(right);
  const topics = new Map();
  for (const sample of samples) {
    const topic = sample.tags.topic;
    if (!topic || ['其他', '待定'].includes(topic)) continue;
    const pair = topics.get(topic) ?? { topic, left: [], right: [] };
    if (subjects.has(sample.id)) pair.left.push(sample);
    else if (peers.has(sample.id)) pair.right.push(sample);
    topics.set(topic, pair);
  }
  const median = rows => {
    const sorted = rows.map(row => row.reads).sort((a,b) => a - b);
    return (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
  };
  return [...topics.values()].filter(p => p.left.length && p.right.length).map(({ topic, left, right }) => ({
    topic, count: left.length, referenceCount: right.length, medianReads: median(left), baseline: median(right),
    articleIds: left.map(row => row.id), referenceArticleIds: right.map(row => row.id),
    usable: left.length >= minimum && right.length >= minimum && median(right) > 0,
  }));
}

export function assessGroup(entry, cohorts, { prediction = false } = {}) {
  const { claim, dimension, expectedLift } = entry;
  const dim = cohorts.dimensions[dimension];
  const requested = entry.basis || basisInClaim(claim);
  const text = claim.replace(/（[^（）]*）|\([^()]*\)/g, '');
  const operator = entry.operator || (/不低于|≥/.test(text) ? 'gte' : /不高于|≤/.test(text) ? 'lte' : '');
  const direction = operator ? (operator.startsWith('g') ? 1 : -1) : directionOf(text);
  const inclusive = ['gte', 'lte'].includes(operator);
  const threshold = prediction ? expectedLift : (entry.minLift ?? (inclusive ? 0 : MIN_LIFT));
  const data = { scope: 'group', dimension, basis: cohorts.basis, direction, expectedLift, reliable: false,
    operator: operator || (direction === 1 ? 'gt' : direction === -1 ? 'lt' : ''), threshold, metric: entry.metric || 'reads' };
  if (!dim) return pending(data, '此维度需要人工复核。');
  const [subject, other] = splitClaim(claim);
  const name = entry.subject || groupName(subject, dim.labels);
  const vsGroup = entry.reference ? entry.reference !== 'baseline' : Boolean(other && !/^(?:本号|全体|账号|整体|平均|本轮|同口径|近作|大盘)*(?:基准|中位|均值)/.test(other));
  const control = vsGroup ? entry.reference || groupName(other, dim.labels) : '全组基准';
  const group = dim.groups.find(row => row.value === name);
  const peer = vsGroup && dim.groups.find(row => row.value === control);
  const baseline = vsGroup ? peer?.medianReads : dim.baseline;
  Object.assign(data, {
    value: name, count: group?.count ?? 0, medianReads: group?.medianReads ?? null,
    reference: control, referenceCount: vsGroup ? peer?.count ?? 0 : cohorts.basisCount,
    baseline: baseline ?? null, coverage: dim.coverage, usableCoverage: dim.usableCoverage,
    articleIds: group?.articleIds ?? [], referenceArticleIds: vsGroup ? peer?.articleIds ?? [] : (cohorts.samples ?? []).map(item => item.id).filter(Boolean),
    lift: group ? relative(group.medianReads, baseline) : null,
  });
  if (requested && requested !== cohorts.basis) return pending({ ...data, lift: null }, `需要 ${requested} 快照，当前分组口径为 ${cohorts.basis === 'total' ? '累计' : cohorts.basis}。`);
  if (data.metric !== 'reads' || otherMetric.test(claim)) return pending({ ...data, lift: null, blocker: 'metric' }, '缺少对应指标。阅读次数无法验证打开率或互动表现，请另立可测假设。');
  if (!name) return pending(data, '未识别出唯一的主组，请在判断中写明选题或标签名称。');
  if (!control || name === control) return pending(data, '请指定另一个明确的对照组，或写明与基准比较。');
  if (!direction) return pending(data, '未识别出明确的比较方向。');
  const small = [group?.count >= dim.minCohort ? null : `${name} ${data.count} 篇`,
    vsGroup && !(peer?.count >= dim.minCohort) ? `${control} ${data.referenceCount} 篇` : null].filter(Boolean);
  data.missing = { subject: Math.max(0, dim.minCohort - data.count), reference: vsGroup ? Math.max(0, dim.minCohort - data.referenceCount) : 0 };
  if (small.length) return pending({ ...data, blocker: 'samples' }, `${small.join('、')}，主组还需 ${data.missing.subject} 篇，对照还需 ${data.missing.reference} 篇。`);
  if (dim.coverage < 0.5 || dim.usableCoverage < 0.5) return pending(data, '打标覆盖或同口径有效分类不足一半，先补标。');
  if (!vsGroup && data.count === dim.classified) return pending(data, '已明确分类的样本都属于同一组，缺少可对照的文章。');
  if (data.lift == null) return pending(data, '对照读数缺失或为零，无法计算相对差异。');
  let effect = (group.medianReads - baseline) / baseline;
  if (dimension !== 'topic' && (vsGroup || cohorts.basis !== 'total')) {
    data.matchedTopics = matchedTopics(cohorts.samples, data.articleIds, data.referenceArticleIds, dim.minCohort);
    const usable = data.matchedTopics.filter(row => row.usable);
    if (!usable.length) return pending({ ...data, blocker: 'match' }, '同类选题证据不足。至少一个相同选题下双方各需 3 篇且对照中位数大于零。');
    const effects = usable.map(row => (row.medianReads - row.baseline) / row.baseline);
    if (effects.some(x => x > 0) && effects.some(x => x < 0)) return pending(data, '不同选题下比较方向相反，请分开复核。');
    effect = effects.reduce((sum, value) => sum + value, 0) / effects.length;
    data.matchedLift = Math.round(effect * 10000) / 10000;
  }
  data.reliable = true;
  const delta = direction * effect;
  const matched = inclusive ? delta >= -threshold - 1e-9 : delta > 0 && delta >= threshold - 1e-9;
  const opposite = inclusive ? !matched : prediction ? delta <= 0 : delta < 0 && delta <= -threshold + 1e-9;
  if (!matched && !opposite) return pending(data, `差异未达 ${Math.round(threshold * 100)}%，继续观察。`);
  const roundVerdict = matched ? 'supported' : 'rejected';
  if (/稳定|连续多轮|长期|持续优于/.test(claim)) return pending({ ...data, roundVerdict, blocker: 'rounds' }, '稳定性需要不重复的多轮样本。');
  return { ...data, roundVerdict, suggestedStatus: prediction ? (matched ? 'confirmed' : 'missed') : roundVerdict, confidence: null };
}

export function assessPrediction(prediction, cohorts, observations, now) {
  const { claim, expectedLift, targetArticleId, baselineReads, basis } = prediction;
  if (!basis && !targetArticleId) return assessGroup(prediction, cohorts, { prediction: true });
  const direction = directionOf(claim.replace(/（[^（）]*）|\([^()]*\)/g, ''));
  const data = { scope: 'article', basis, direction, expectedLift, baseline: baselineReads, targetArticleId,
    baselineSource: prediction.baselineSource, reliable: false, lift: null };
  if (!basis) return pending(data, '需要指定 24h 或 72h。');
  if (!direction || otherMetric.test(claim)) return pending(data, '请明确阅读次数的变化方向。');
  if (baselineReads > 0) {
    const threshold = baselineReads * (1 + direction * expectedLift);
    data.threshold = direction > 0 ? Math.ceil(threshold - 1e-9) : Math.floor(threshold + 1e-9);
  }
  if (!targetArticleId) return pending(data, '请关联这次预测对应的文章，再用它的阅读次数核对。');
  const row = observations.get(targetArticleId);
  if (!row) return pending(data, '找不到已关联文章，请核对文章或重新关联。');
  data.title = row.item.title;
  const published = Date.parse(row.item.publishedAt);
  if (!Number.isFinite(published)) return pending(data, '缺少发布时间，暂时无法核对。');
  if (!Number.isFinite(Date.parse(prediction.createdAt))) return pending(data, '原记录缺少预测登记时间，请人工核对。');
  if (published < Date.parse(prediction.createdAt)) return pending(data, '文章早于预测登记，不能作为写前预测结果。');
  if (!(baselineReads > 0)) return pending(data, '登记时没有有效基准，请人工复核。');
  if (data.threshold < 0) return pending(data, '下降目标超过 100%，请核对预期幅度。');
  const due = published + BASIS[basis] * HOUR;
  data.dueAt = new Date(due).toISOString();
  if (now < due) return pending(data, `发布未满 ${basis}，到时再核对。`);
  const sample = row.observations[basis];
  if (!sample) return pending(data, `缺少 ${basis} 附近的阅读快照，保留待验证。`);
  if (sample.diff > HOUR) return pending(data, `最近快照在发布后 ${sample.ageHours} 小时，距离目标超过 1 小时，需人工复核。`);
  const hit = direction > 0 ? sample.value >= data.threshold : sample.value <= data.threshold;
  return { ...data, actualReads: sample.value, capturedAt: sample.capturedAt, ageHours: sample.ageHours, snapshotId: sample.snapshotId,
    reliable: true, lift: relative(sample.value, baselineReads), suggestedStatus: hit ? 'confirmed' : 'missed', confidence: null };
}

export function cohortSnapshot(cohorts) {
  const evidence = [...cohorts.samples].sort((a, b) => a.id.localeCompare(b.id));
  return { basis: cohorts.basis, days: cohorts.days, count: cohorts.basisCount, baseline: cohorts.dimensions.topic.baseline,
    fingerprint: createHash('sha256').update(JSON.stringify(evidence)).digest('hex') };
}

export function reviewComparison(markdown, saved, cohorts) {
  if (!markdown) return null;
  const current = cohortSnapshot(cohorts);
  let previous = saved;
  if (!previous) {
    // 旧版没有结构化快照。只识别复盘开头同一行明确给出的三个数字，避免把正文里的数据当基准。
    const header = markdown.split('\n').slice(0, 8).find(line => /样本.*basisCount/i.test(line));
    const match = header?.match(/cohort\s*口径\s*(24h|72h|累计)[^\n]*?basisCount\s*[:：=]?\s*(\d+)[^\n]*?cohort\s*基准\s*[:：=]?\s*(\d+(?:\.\d+)?)/i);
    if (match) previous = { basis: match[1] === '累计' ? 'total' : match[1].toLowerCase(), count: Number(match[2]), baseline: Number(match[3]), source: 'markdown' };
  }
  const changed = previous ? ['basis', 'count', 'baseline'].some(key => previous[key] !== current[key]) || Boolean(previous.days && previous.days !== current.days)
    || Boolean(previous.fingerprint && previous.fingerprint !== current.fingerprint) : null;
  return { previous, current, changed };
}
