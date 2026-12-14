// 计算只读证据。宽窗口仅用于解释缺测，精确分组和预测均要求偏差不超过一小时。
import { createHash } from 'node:crypto';
const HOUR = 3_600_000;
const BASIS = { '24h': 24, '72h': 72 };
const MIN_LIFT = 0.1;
const READING_CONFLICT = '同一采集时刻的阅读次数有冲突';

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

// 所有条件都从同一段正文识别，原文保留给展示和追溯。只合并完整的千分位数。
function conditionText(claim) {
  return String(claim ?? '').replace(/《[^》]*》/g, ' ').normalize('NFKC')
    .replace(/\d+(?:,\d+)+/g, value => /^\d{1,3}(?:,\d{3})+$/.test(value) ? value.replaceAll(',', '') : value);
}

export function basisInClaim(text, legacy = false) {
  const hit = (legacy ? String(text) : conditionText(text)).match(/(?:^|\D)(24|72)\s*(?:h(?:ours?)?|小时)/i);
  return hit ? `${hit[1]}h` : '';
}

// 兼容历史预测的“基准 10”，避免将“高于基准 10%”当成基准值。
const baselinePattern = /基准(?:阅读(?:次数|量)?)?\s*(?:为|是|=|：|:)?\s*(\d+(?:\.\d+)?)(?![\d.]|\s*[%％])\s*(?:次)?(?=$|[，,。；;）)\s])/g;
export function explicitBaseline(text, legacy = false) {
  const value = (legacy ? String(text) : conditionText(text)).matchAll(baselinePattern).next().value;
  return value ? Number(value[1]) : null;
}

function readingTime(row, published, now) {
  if (typeof row?.capturedAt !== 'string' || (row.snapshotId != null && typeof row.snapshotId !== 'string' && !Number.isSafeInteger(row.snapshotId))) return null;
  const time = Date.parse(row.capturedAt);
  return time >= published && time <= now && Number.isFinite(row.reads) && row.reads >= 0 ? time : null;
}

export const snapshotOrderKey = row => JSON.stringify([row.snapshotId ?? null, row.capturedAt]);

// 暂时缺测、读取失败或新增了更近的样本，都不能改变已经冻结的观测。
export function hasObservationConflict(row, basis, frozen, now) {
  if (row?.issues?.[basis] === READING_CONFLICT) return true;
  if (!frozen?.reliable || !row?.snapshots?.length) return false;
  const original = Date.parse(frozen.capturedAt);
  const published = Date.parse(row.item.publishedAt);
  const hasId = Number.isSafeInteger(frozen.snapshotId) || (typeof frozen.snapshotId === 'string' && frozen.snapshotId.trim() !== '');
  return row.snapshots.some(sample => {
    const time = readingTime(sample, published, now);
    if (time == null) return false;
    if (time === original) return sample.reads !== frozen.actualReads;
    return hasId && sample.snapshotId === frozen.snapshotId;
  });
}

export function matchSnapshot(snapshots, publishedAt, basis, now, issues) {
  if (typeof publishedAt !== 'string') return null;
  const published = Date.parse(publishedAt);
  const hours = BASIS[basis];
  if (!hours || !Number.isFinite(published)) return null;
  const { target, tolerance } = timeWindow(published, hours);
  if (now < target) return null;
  // 每日压缩后可能只剩一条快照。延续原来的容差，但展示实际取样时刻。
  let closest = null, conflict = false;
  for (const row of Array.isArray(snapshots) ? snapshots : []) {
    const time = readingTime(row, published, now);
    if (time == null) continue;
    const diff = Math.abs(time - target);
    if (diff > tolerance || (closest && (diff > closest.diff || (diff === closest.diff && time < closest.time)))) continue;
    if (closest?.time === time) {
      if (row.reads !== closest.value) conflict = true;
      // 同时同值的重复快照也要稳定选取，避免查询顺序改变复盘指纹。
      if (snapshotOrderKey(row) >= snapshotOrderKey(closest)) continue;
    } else conflict = false;
    closest = { time, diff, precise: diff <= HOUR, snapshotId: row.snapshotId ?? null,
      value: row.reads, capturedAt: row.capturedAt, ageHours: Math.round((time - published) / 360000) / 10 };
  }
  if (conflict) {
    if (issues) issues[basis] = READING_CONFLICT;
    return null;
  }
  return closest;
}

const operators = /不低于|不少于|至少|不高于|不超过|至多|不如|优于|高于|低于|多于|少于|超过|不及|≥|≤|>=|<=|>|</g;
const atLeast = /不低于|不少于|至少|≥|>=/;
const atMost = /不高于|不超过|至多|≤|<=/;
const down = /更低|更差|偏弱|低于|少于|不如|不及|下降|不高|表现差|没用|下跌|降低|减少|≤|</;
const up = /更高|更好|有效|提升|多于|优于|带来|高于|增长|管用|表现好|超过|上涨|上升|更容易|增加|≥|>/;

// 否定一个比较不能直接反转方向。“不超过”等本身是明确的比较符，只有前面另有否定时才拦截。
const uncertainDirection = /(?:没(?:有|能)?|未(?:能|必)?|并非|无法|难以|谈不上|算不上|不(?:会|能|曾|一定|见得|太可能|可能|是|再)|不(?!低于|高于|少于|超过|如|及))(?:(?:显著|明显|一定|会|能|再|大幅|持续|稳定|有所|带来|阅读(?:次数|量)?)){0,4}(?:比(?!较|率|例|重|值|对|式)|相较|较|不低于|不高于|不少于|不超过|不如|不及|超过|高于|低于|多于|少于|优于|更高|更好|更低|更差|提升|上升|上涨|增长|增加|减少|下降|下跌|降低|有效|管用|[<>≥≤])/;

function directionOf(text) {
  if (/不低于/.test(text)) return 1;
  if (/不高于/.test(text)) return -1;
  const positive = up.test(text);
  const negative = down.test(text);
  return positive === negative ? 0 : positive ? 1 : -1;
}

function splitClaim(claim) {
  const text = conditionText(claim).replace(/\([^()]*\)/g, '').replace(/\s+/g, '').replace(/[—–]/g, '-');
  const index = text.search(/(?<!对|占)比(?!较|率|例|重|值|对|式)|相较于/);
  const op = text.matchAll(operators).next().value;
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

export const claimSubject = (entry, labels = {}) => entry.subject || groupName(splitClaim(entry.claim || '')[0], labels[entry.dimension] || []);
const pending = (data, reason) => ({ ...data, suggestedStatus: 'pending', confidence: null, reason });
const relative = (value, base) => base > 0 ? Math.round((value - base) / base * 10_000) / 10_000 : null;

// 只匹配具体指标，保留“观点评论”“号召关注”等合法标签。
const otherMetric = /收藏|点赞|转发|分享|打开率|更容易被点开|阅读(?:人数|时长|时间|率|完成率|进度)|完读|转化率|(?:互动|曝光|点击|评论|留言|在看|关注)(?:率|量|数|人数|次数)/;
export const readsOnly = entry => (!entry.metric || entry.metric === 'reads') && !otherMetric.test(conditionText(entry.claim));

function median(rows, index = -1) {
  const n = rows.length - Number(index >= 0);
  if (!n) return null;
  const value = i => rows[i + Number(index >= 0 && i >= index)].reads;
  return (value(Math.floor(n / 2)) + value(Math.floor((n - 1) / 2))) / 2;
}

// 首次计算、同题材核对、历史汇总扣除旧文章后，使用完全相同的比较和稳健性规则。
export function compareReadings(condition, left, right, minimum = 3, prediction = false) {
  const { operator, threshold } = condition;
  const inclusive = ['gte','lte'].includes(operator);
  const direction = ['gt','gte'].includes(operator) ? 1 : -1;
  const valid = ['gt','lt','gte','lte'].includes(operator) && Number.isFinite(threshold) && threshold >= 0 && threshold <= (inclusive ? 1 : 5);
  const sort = rows => [...rows].sort((a,b) => a.reads - b.reads || String(a.id).localeCompare(String(b.id)));
  const a = sort(left), b = sort(right);
  const baseline = median(b), medianReads = median(a);
  // 同一篇可能以不同的对象出现在两组；没有编号的离线记录只按自身识别。
  const positions = rows => new Map(rows.map((row,i) => [row.id || row, i]));
  const subject = positions(a), reference = positions(b);
  const distinct = new Set([...subject.keys(), ...reference.keys()]);
  const usable = valid && a.length >= minimum && b.length >= minimum && baseline > 0 && distinct.size > a.length
    && subject.size === a.length && reference.size === b.length;
  function verdict(value, base) {
    if (!(base > 0) || value == null) return 'pending';
    const delta = direction * (value - base) / base;
    const matched = inclusive ? delta >= -threshold - 1e-9 : delta > 0 && delta >= threshold - 1e-9;
    const opposite = inclusive ? !matched : prediction ? delta <= 0 : delta < 0 && delta <= -threshold + 1e-9;
    return matched ? 'supported' : opposite ? 'rejected' : 'pending';
  }
  const roundVerdict = usable ? verdict(medianReads, baseline) : 'pending';
  // 全体对照中同一篇可能位于两侧，删一篇时必须从两侧同时去掉。
  const sensitiveIds = usable ? [...distinct].filter(key =>
    verdict(median(a, subject.get(key)), median(b, reference.get(key))) !== roundVerdict)
    .map(key => (a[subject.get(key)] ?? b[reference.get(key)]).id) : [];
  return { count: a.length, referenceCount: b.length, medianReads, baseline, usable, roundVerdict,
    articleIds: a.map(row => row.id), referenceArticleIds: b.map(row => row.id),
    lift: a.length ? relative(medianReads, baseline) : null,
    difference: a.length && b.length ? medianReads - baseline : null,
    distribution: { subject: a.map(r => r.reads), reference: b.map(r => r.reads) }, sensitiveIds };
}

function matchedTopics(samples, left, right, minimum, condition, prediction) {
  const subjects = new Set(left);
  const peers = new Set(right);
  const topics = new Map();
  for (const sample of samples) {
    const topic = sample.tags.topic;
    if (!topic || ['其他', '待定'].includes(topic)) continue;
    const pair = topics.get(topic) ?? { topic, left: [], right: [] };
    if (subjects.has(sample.id)) pair.left.push(sample);
    if (peers.has(sample.id)) pair.right.push(sample);
    topics.set(topic, pair);
  }
  return [...topics.values()].filter(p => p.left.length && p.right.length).map(({ topic, left, right }) =>
    ({ topic, ...compareReadings(condition, left, right, minimum, prediction) }));
}

// 先区分配图标签、时点、基准和目标。数字基准仅对单篇的定时预测有意义。
function quantities(text) {
  text = text.replace(/(?<!\d)(?:1\s*[-–—]\s*2\s*图|3\s*图\s*\+)/g, '配图');
  const hours = /\d+(?:\.\d+)?\s*(?:h(?:ours?)?(?![a-z])|小时)/gi;
  const windows = new Set([...text.matchAll(hours)].map(m => m[0].match(/^[\d.]+/)[0]));
  const unsupportedWindow = [...windows].some(n => n !== '24' && n !== '72')
    || /\d\s*(?:[-~–—/至到和及或、])\s*\d+\s*(?:h|小时)|(?:发布后|发表后|发文后|发布满)\s*\d+\s*(?:天|日|分钟)/i.test(text);
  const twoWindows = windows.has('24') && windows.has('72');
  const baselines = [...text.matchAll(baselinePattern)].length;
  const percentages = [...text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map(m => Number(m[1]) / 100);
  const remaining = text.replace(hours, '')
    .replace(baselinePattern, '基准').replace(/\d+(?:\.\d+)?\s*%/g, '');
  const absolute = /\d\s*(?:万|千)?\s*次|(?:至少|至多|高于|低于|多于|少于|超过|提升|增加|下降|减少|目标|达到|突破|基准|阅读(?:次数|量)?|[<>≥≤]=?)\s*(?:为|是|:)?\s*\d/.test(remaining);
  const multiple = baselines > 1 || percentages.length > 1 || /\d,\d/.test(text)
    || /(?:[+\-−~]|\d\s*[-–—至到])\s*\d+(?:\.\d+)?\s*%/.test(text);
  const issue = unsupportedWindow || twoWindows ? '每条只写一个观测时点，支持 24h 或 72h。'
    : /的\s*\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*倍/.test(text) ? '请把目标写成相对变化，例如“高于基准 20%”。'
    : uncertainDirection.test(text.replace(/\s+/g, ''))
      ? '请直接写明比较方向，例如“不超过”或“不低于”。' : '';
  return { percentages, absolute, baselines, multiple, twoWindows, issue };
}

// 分组只比较当轮的两组读数，指定时点之外的条件不能靠调整比较符或幅度消除。
export function groupConditionIssue(entry, parsed = quantities(conditionText(entry.claim))) {
  const { issue, baselines, absolute } = parsed;
  return issue || (baselines || absolute ? '分组按对照组中位数比较，请使用相对幅度。指定阅读次数请登记单篇定时预测。' : '');
}

function groupTerms(entry) {
  const claim = conditionText(entry.claim);
  const text = claim.replace(/\([^()]*\)/g, '');
  const parsed = quantities(claim);
  const { percentages, multiple } = parsed;
  const comparisons = text.match(operators) || [];
  // “至少提升”限定的是差异，不能将它当成允许低于对照组的容差。
  const directionText = text.replace(/至少\s*(?=提升|增长|上升|增加|下降|减少|降低)/g, '');
  const direction = directionOf(directionText);
  const operator = entry.operator || (atLeast.test(directionText) ? 'gte' : atMost.test(directionText) ? 'lte'
    : direction > 0 ? 'gt' : direction < 0 ? 'lt' : '');
  const inclusive = ['gte','lte'].includes(operator);
  const threshold = entry.minLift ?? (inclusive ? 0 : percentages[0] ?? MIN_LIFT);
  const reason = groupConditionIssue(entry, parsed);
  const ambiguous = Boolean(reason) || (entry.minLift == null && (multiple || (inclusive && percentages.length > 0)))
    || (!entry.operator && (comparisons.length > 1 || (atLeast.test(directionText) && /下降|减少|下跌|降低|更低/.test(text))
      || (atMost.test(directionText) && /提升|上升|增加|增长|上涨|更高/.test(text))))
    || threshold > (inclusive ? 1 : 5);
  return { operator, threshold, ambiguous, reason, thresholdSource: entry.minLift != null ? 'manual' : percentages.length && !ambiguous ? 'claim' : 'default' };
}

export const comparisonOperator = entry => groupTerms(entry).operator;

export function needsThresholdConfirmation(previous, next) {
  const { operator, thresholdSource } = groupTerms(previous);
  const inclusive = ['gte','lte'].includes(comparisonOperator(next));
  return inclusive !== ['gte','lte'].includes(operator) && (previous.minLift != null || (inclusive && thresholdSource === 'claim'));
}

export function assessGroup(entry, cohorts, { prediction = false } = {}) {
  const { claim, dimension, expectedLift } = entry;
  const dim = cohorts.dimensions[dimension];
  const requested = entry.basis || basisInClaim(claim);
  const terms = groupTerms(entry);
  const { operator } = terms;
  const direction = operator ? (operator.startsWith('g') ? 1 : -1) : 0;
  const threshold = prediction ? expectedLift : terms.threshold;
  const data = { scope: 'group', dimension, basis: cohorts.basis, direction, expectedLift, reliable: false,
    operator, threshold, thresholdSource: prediction ? 'prediction' : terms.thresholdSource,
    metric: entry.metric || 'reads', truncated: Boolean(cohorts.truncated) };
  if (!dim) return pending(data, '此维度需要人工复核。');
  const [subject, other] = splitClaim(claim);
  const name = entry.subject || groupName(subject, dim.labels);
  const others = dimension !== 'topic' && (entry.reference ? entry.reference === 'others' : /^(?:同题材|同选题)(?:的)?其他文章/.test(other));
  const vsGroup = entry.reference ? entry.reference !== 'baseline' : Boolean(other && !/^(?:本号|全组|全体|账号|整体|平均|本轮|同口径|近作|大盘)*(?:基准|中位|均值)/.test(other));
  const control = others ? '同题材其他文章' : vsGroup ? entry.reference || groupName(other, dim.labels) : '全组基准';
  const group = dim.groups.find(row => row.value === name);
  const left = new Set(group?.articleIds);
  const subjects = cohorts.samples.filter(s => left.has(s.id));
  const topics = new Set(subjects.map(s => s.tags.topic));
  const rest = others ? cohorts.samples.filter(s => !left.has(s.id) && topics.has(s.tags.topic) && s.tags.topic && !['其他','待定'].includes(s.tags.topic)) : [];
  const peer = others ? { articleIds: rest.map(s => s.id), count: rest.length, medianReads: median([...rest].sort((a,b) => a.reads - b.reads)) }
    : vsGroup && dim.groups.find(row => row.value === control);
  const baseline = vsGroup ? peer?.medianReads : dim.baseline;
  Object.assign(data, {
    value: name, count: group?.count ?? 0, medianReads: group?.medianReads ?? null,
    reference: control, referenceMode: others ? 'others' : vsGroup ? 'group' : 'baseline', referenceCount: vsGroup ? peer?.count ?? 0 : cohorts.basisCount,
    baseline: baseline ?? null, coverage: dim.coverage, usableCoverage: dim.usableCoverage,
    articleIds: group?.articleIds ?? [], referenceArticleIds: vsGroup ? peer?.articleIds ?? [] : (cohorts.samples ?? []).map(item => item.id).filter(Boolean),
    lift: group ? relative(group.medianReads, baseline) : null,
  });
  if (cohorts.truncated) return pending({ ...data, blocker: 'incomplete' }, '本轮取样不完整，仅展示统计，不参与策略判断。');
  if (requested && requested !== cohorts.basis) return pending({ ...data, lift: null }, `需要 ${requested} 快照，当前分组口径为 ${cohorts.basis === 'total' ? '累计' : cohorts.basis}。`);
  if (!readsOnly(entry)) return pending({ ...data, lift: null, blocker: 'metric' }, '缺少对应指标。阅读次数无法验证打开率或互动表现，请另立可测假设。');
  if (terms.ambiguous) return pending({ ...data, blocker: 'condition' }, terms.reason || '比较目标不明确。每条只写一个时点、方向和相对幅度，或核对比较条件。');
  if (!name) return pending(data, '未识别出唯一的主组，请在判断中写明选题或标签名称。');
  if (!control || name === control) return pending(data, '请指定另一个明确的对照组，或写明与基准比较。');
  if (!direction) return pending(data, '未识别出明确的比较方向。');
  const small = [group?.count >= dim.minCohort ? null : `${name} ${data.count} 篇`,
    vsGroup && !(peer?.count >= dim.minCohort) ? `${control} ${data.referenceCount} 篇` : null].filter(Boolean);
  data.missing = { subject: Math.max(0, dim.minCohort - data.count), reference: vsGroup ? Math.max(0, dim.minCohort - data.referenceCount) : 0 };
  if (small.length) return pending({ ...data, blocker: 'samples' }, `${small.join('、')}，主组还需 ${data.missing.subject} 篇，对照还需 ${data.missing.reference} 篇。`);
  if (dim.insufficientCoverage ?? (dim.coverage < 0.5 || dim.usableCoverage < 0.5)) return pending(data, '打标覆盖或同口径有效分类不足一半，先补标。');
  if (!vsGroup && data.count === dim.classified) return pending(data, '已明确分类的样本都属于同一组，缺少可对照的文章。');
  const peers = new Set(data.referenceArticleIds);
  const overall = compareReadings(data, subjects, cohorts.samples.filter(s => peers.has(s.id)), dim.minCohort, prediction);
  Object.assign(data, { distribution: overall.distribution, sensitiveIds: overall.sensitiveIds, difference: overall.difference });
  let roundVerdict = overall.roundVerdict;
  if (dimension !== 'topic') {
    data.matchedTopics = matchedTopics(cohorts.samples, data.articleIds, data.referenceArticleIds, dim.minCohort, data, prediction);
    const usable = data.matchedTopics.filter(row => row.usable);
    if (!usable.length) return pending({ ...data, blocker: 'match' }, '同类选题证据不足。至少一个相同选题下双方各需 3 篇且对照中位数大于零。');
    const effects = usable.map(row => (row.medianReads - row.baseline) / row.baseline);
    data.matchedLift = Math.round(effects.reduce((sum, value) => sum + value, 0) * 10000 / effects.length) / 10000;
    if (new Set(usable.map(row => row.roundVerdict)).size > 1) return pending(data, '不同选题下比较结果不一致，请分开复核。');
    roundVerdict = usable[0].roundVerdict;
  } else if (data.lift == null) return pending(data, '对照读数缺失或为零，无法计算相对差异。');
  data.reliable = true;
  if (roundVerdict === 'pending') return pending(data, `差异未达 ${Number((threshold * 100).toFixed(8))}%，继续观察。`);
  if (/稳定|连续多轮|长期|持续优于/.test(conditionText(claim))) return pending({ ...data, roundVerdict, blocker: 'rounds' }, '稳定性需要不重复的多轮样本。');
  return { ...data, roundVerdict, suggestedStatus: prediction ? (roundVerdict === 'supported' ? 'confirmed' : 'missed') : roundVerdict, confidence: null };
}

export function forecastTerms(original) {
  const claim = conditionText(original);
  const comparisons = claim.match(operators) || [];
  const words = comparisons[0];
  const direction = directionOf(claim);
  const operator = !words ? direction > 0 ? 'gt' : direction < 0 ? 'lt' : ''
    : atLeast.test(words) ? 'gte' : atMost.test(words) ? 'lte' : down.test(words) ? 'lt' : 'gt';
  const quantitiesInClaim = quantities(claim);
  const { percentages } = quantitiesInClaim;
  const ambiguous = comparisons.length > 1 || percentages.length > 1
    || (operator.startsWith('g') && /下降|减少|下跌|降低|更低/.test(claim))
    || (operator.startsWith('l') && /提升|上升|增加|增长|上涨|更高/.test(claim));
  return { operator, ambiguous, ...quantitiesInClaim };
}

// 复核当前成绩时只暂停有歧义的旧预测，不重算它的目标和首次成绩。
export function forecastIssue(prediction, terms = forecastTerms(prediction.claim)) {
  if (terms.issue) return terms.issue;
  if (!readsOnly(prediction)) return '定时预测只能核验阅读次数。';
  if (terms.ambiguous) return '请明确阅读次数的比较方向，每条预测只写一个目标。';
  if (terms.absolute || terms.multiple) return '请写明唯一的基准和目标，例如“不低于基准 100 次”或“高于基准 20%”。暂不支持绝对次数差。';
  return '';
}

export function targetReads({ operator, expectedLift, baselineReads }) {
  if (!operator || !(baselineReads > 0)) return null;
  const above = operator.startsWith('g');
  const raw = baselineReads * (1 + (above ? 1 : -1) * expectedLift);
  // 严格比较要求跨过基准，正幅度为至少达到的差异。例如基准 20、要求提升 20% 时，24 次已达标。
  if (above) return Math.max(Math.ceil(raw - 1e-9), operator === 'gt' ? Math.floor(baselineReads) + 1 : 0);
  return Math.min(Math.floor(raw + 1e-9), operator === 'lt' ? Math.ceil(baselineReads) - 1 : Infinity);
}

export function assessPrediction(prediction, cohorts, observations, now) {
  const { claim, expectedLift, targetArticleId, baselineReads, basis } = prediction;
  if (!basis && !targetArticleId) return assessGroup(prediction, cohorts, { prediction: true });
  const direction = prediction.operator ? (prediction.operator.startsWith('g') ? 1 : -1) : directionOf(claim.replace(/（[^（）]*）|\([^()]*\)/g, ''));
  const data = { scope: 'article', basis, direction, expectedLift, baseline: baselineReads, targetArticleId,
    baselineSource: prediction.baselineSource, reliable: false, lift: null, operator: prediction.operator, ruleVersion: prediction.ruleVersion };
  if (!basis) return pending(data, '需要指定 24h 或 72h。');
  if (!direction || !readsOnly(prediction)) return pending(data, '请明确阅读次数的变化方向。');
  if (!(baselineReads > 0)) return pending({ ...data, blocker: 'baseline' }, '登记时没有有效基准，无法自动计分。基准不能事后补写，请人工复核。');
  const threshold = baselineReads * (1 + direction * expectedLift);
  data.threshold = prediction.ruleVersion === 2 ? prediction.targetReads : direction > 0 ? Math.ceil(threshold - 1e-9) : Math.floor(threshold + 1e-9);
  if (data.threshold == null) return pending(data, '登记时未记录目标，请人工复核。');
  if (!targetArticleId) return pending(data, '请关联这次预测对应的文章，再用它的阅读次数核对。');
  const row = observations.get(targetArticleId);
  if (!row) return pending(data, '找不到已关联文章，请核对文章或重新关联。');
  data.title = row.item.title;
  const published = Date.parse(row.item.publishedAt);
  if (!Number.isFinite(published)) return pending(data, '缺少发布时间，暂时无法核对。');
  if (!Number.isFinite(Date.parse(prediction.createdAt))) return pending(data, '原记录缺少预测登记时间，请人工核对。');
  if (published < Date.parse(prediction.createdAt)) return pending(data, '文章早于预测登记，不能作为写前预测结果。');
  if (data.threshold < 0) return pending(data, '下降目标超过 100%，请核对预期幅度。');
  const due = published + BASIS[basis] * HOUR;
  data.dueAt = new Date(due).toISOString();
  data.boundAt = prediction.boundAt;
  data.binding = !prediction.boundAt ? 'unknown' : Date.parse(prediction.boundAt) >= due ? 'late' : 'before';
  if (now < due) return pending(data, `发布未满 ${basis}，到时再核对。`);
  if (row.issues?.[basis]) return pending(data, `${row.issues[basis]}，暂不冻结成绩。`);
  const sample = row.observations[basis];
  if (!sample) return pending(data, `缺少 ${basis} 附近的阅读快照，保留待验证。`);
  if (sample.diff > HOUR) return pending(data, `最近快照在发布后 ${sample.ageHours} 小时，距离目标超过 1 小时，需人工复核。`);
  const hit = direction > 0 ? sample.value >= data.threshold : sample.value <= data.threshold;
  return { ...data, publishedAt: row.item.publishedAt, actualReads: sample.value, capturedAt: sample.capturedAt, ageHours: sample.ageHours, snapshotId: sample.snapshotId,
    reliable: true, lift: relative(sample.value, baselineReads), suggestedStatus: hit ? 'confirmed' : 'missed', confidence: null };
}

export function sampleFingerprint(samples) {
  const evidence = [...samples].sort((a, b) => a.id.localeCompare(b.id));
  return createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
}

export function cohortSnapshot(cohorts) {
  return { basis: cohorts.basis, days: cohorts.days, count: cohorts.basisCount, baseline: cohorts.dimensions.topic.baseline,
    incompleteList: Boolean(cohorts.incompleteList), incompleteBases: cohorts.incompleteBases || [],
    requestedDays: cohorts.requestedDays, truncated: Boolean(cohorts.truncated), fingerprint: sampleFingerprint(cohorts.samples) };
}

export function reviewComparison(markdown, saved, cohorts, samplesByBasis = {}) {
  if (!markdown) return null;
  const current = cohortSnapshot(cohorts);
  let previous = saved;
  if (!previous) {
    // 旧版没有结构化快照。只识别复盘开头同一行明确给出的三个数字，避免把正文里的数据当基准。
    const header = markdown.split('\n').slice(0, 8).find(line => /样本.*basisCount/i.test(line));
    const match = header?.match(/cohort\s*口径\s*(24h|72h|累计)[^\n]*?basisCount\s*[:：=]?\s*(\d+)[^\n]*?cohort\s*基准\s*[:：=]?\s*(\d+(?:\.\d+)?)/i);
    if (match) previous = { basis: match[1] === '累计' ? 'total' : match[1].toLowerCase(), count: Number(match[2]), baseline: Number(match[3]), source: 'markdown' };
  }
  const scopeChanged = Boolean(previous && (previous.basis !== current.basis || (previous.days && previous.days !== current.days)
    || (previous.requestedDays && previous.requestedDays !== current.requestedDays)));
  const fingerprints = previous?.fingerprints ?? (previous?.fingerprint ? { [previous.basis]: previous.fingerprint } : {});
  const changedBases = scopeChanged ? [] : Object.keys(fingerprints).filter(basis => {
    const hash = basis === current.basis ? current.fingerprint : samplesByBasis[basis] && sampleFingerprint(samplesByBasis[basis]);
    return hash !== fingerprints[basis] || Boolean(previous.incompleteBases?.includes(basis)) !== current.incompleteBases.includes(basis);
  });
  const changed = previous && !scopeChanged ? ['count', 'baseline'].some(key => previous[key] !== current[key])
    || Boolean(previous.truncated) !== current.truncated || changedBases.length > 0 : null;
  return { previous, current, changed, changedBases, scopeChanged };
}
