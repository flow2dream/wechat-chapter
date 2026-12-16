// 写稿记忆：落在 DATA_DIR/article-evolution/，跨 Agent / 换机可复用。
// published-recent 的指标和对照基准以本机最近 N 天已采集文章为准。
// 作者偏好由人工维护，数据策略还要在原题材和时点持续复核。
// 进化日志只保留最近 MAX_LOG_ENTRIES 轮措辞观察；结构类复述会被拒绝。
import { attachEditorial, editorialHistory, readerInterests } from './editorial-memory.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicationCutoff, uploadMinuteOverlap } from '../src/wechat-range.js';
import { assessGroup, assessPrediction, basisInClaim, cohortSnapshot, comparisonOperator, explicitBaseline, forecastIssue, forecastTerms, groupConditionIssue, hasObservationConflict, matchSnapshot, needsThresholdConfirmation, reviewComparison, sampleFingerprint, snapshotWindows, targetReads } from './evolution-evidence.js';
import { analysisDigest, createEvolutionHistory, validSnapshotHeader } from './evolution-history.js';
import { articleStats, describeSubmission, forecastMetrics, overlaps, submissionIndex, submissionOutcomes, taskForSubmission, taskPredictions, writingAdvice } from './evolution-learning.js';
import { effectiveRule, evidenceTrack, FEATURE_DIMENSIONS, roundEvidence } from './evolution-tracks.js';
import { deriveDecisions, submissionDecisions } from './evolution-decisions.js';
import { decisionBrief, decisionCenter, decisionHold, decisionView, validDecisionRow, validateChoices } from './evolution-decision-ledger.js';

const MAX_ANALYSIS = 80_000;
const MAX_LOG_ENTRIES = 12;
const MAX_POINT = 360;
const MAX_APPLY = 400;
const MAX_RULES = 40;
const MAX_RULE_TEXT = 200;
const MAX_SOURCE_NOTE = 120;
const RULE_SOURCES = new Set(['human', 'rejection', 'repeated']);
const RULE_STATUSES = new Set(['active', 'disabled', 'proposed']);
const MAX_ITEMS = 50;
// 近作快照按「最近 N 天发布」选取，不再按最近 N 篇；默认 7 天。
const DEFAULT_LIVE_DAYS = 7;
const MAX_LIVE_DAYS = 3650;
// 向 listPublished 多取一些（按发布时间倒序），客户端再按时间窗裁剪，避免高频账号漏篇。
const LIVE_FETCH_LIMIT = 200;
// 结构化特征（选题/角度/框架/开篇/结尾）与 cohort 统计。
const MAX_FEATURE_VALUE = 60;
const MAX_HYPOTHESIS_CLAIM = 240;
const MIN_COHORT_SIZE = 3;
// 兼容旧版规则提议及撤回日志。自动推导和人工复核独立保存在历史库中。
const MAX_DECISION_SUMMARY = 160;
// 特征维度：选题/角度/框架/开篇/结尾，加上三条可量化结构特征（标题句式 / 图文 / 强调）。
// 搜的是「结构底线」而不是句子：它们能客观统计，能进 cohort 验证「带图是否真的涨阅读」。
const HYPOTHESIS_DIMENSIONS = new Set([...FEATURE_DIMENSIONS, 'wording']);
const HYPOTHESIS_STATUSES = new Set(['pending', 'supported', 'rejected']);
// 写前预测分为单篇定时验证和旧版分组预测。相关证据只作为建议。
const MAX_PREDICTION_CLAIM = 240;
const PREDICTION_STATUSES = new Set(['pending', 'confirmed', 'missed']);
const DEFAULT_EXPECTED_LIFT = 0.2;
const NOTE_FEATURE_KEYS = {
  选题: 'topic', 题材: 'topic', topic: 'topic',
  角度: 'angle', angle: 'angle',
  框架: 'framework', 结构: 'framework', framework: 'framework',
  开篇: 'opening', opening: 'opening',
  结尾: 'ending', ending: 'ending',
  标题: 'titleStyle', 标题句式: 'titleStyle', titlestyle: 'titleStyle',
  配图: 'visual', 图文: 'visual', visual: 'visual',
  强调: 'emphasis', 强调密度: 'emphasis', emphasis: 'emphasis',
};
// 先识别具体业务主题，避免“模型”“工具”“更新”等宽泛词吞掉计费和规则变化。
const TOPIC_RULES = [
  ['硬件与采购', /内存|显存|硬件|整机|芯片价格|采购时点/],
  ['办公集成', /办公套件|办公软件|协同办公|办公插件|办公集成/],
  ['权限与默认值', /权限|默认值|默认设置|共享开关|复制边界|组织设置|产品规则/],
  ['平台规则', /平台规则|配额|订阅额度|接入规则|平台准入|官方接纳/],
  ['定价与账单', /模型定价|计费|账单|资费|调用成本|定价与账单/],
  ['研究与评测', /研究披露|研究与评测|可靠性|水印|论文|基准评测/],
  ['格式与标准', /通用格式|文件格式|行业标准|格式与标准|跨工具标准/],
  ['智能体应用', /智能体|agent.{0,5}(?:接入|应用|技能)/i],
  ['基础设施', /基础设施|算力中心|数据中心|云计算/],
  ['企业应用', /组织与采购|企业采购|团队协作|商家经营|企业应用/],
  ['案例复盘', /案例|复盘|实测|经验|踩坑/],
  ['工具更新', /工具|插件|版本|功能|更新|升级/],
  ['模型发布', /模型|大模型|GPT|Claude|Gemini|Llama|发布|上新/],
  ['开源项目', /开源|GitHub|仓库|repo/i],
  ['行业政策', /政策|监管|法规|合规|融资|收购|公司|行业|厂商/],
  ['方法效率', /方法|效率|流程|技巧|自动化|工作流|提示词|模板/],
  ['观点判断', /观点|判断|趋势|预测|看法|评论/],
];
const TOPIC_VALUES = [...TOPIC_RULES.map(([name]) => name), '其他'];
const FRAMEWORKS = ['问题-方案-清单', '时间线-影响-动作', '对比-取舍-建议', '案例-拆解-复用'];
const FRAMEWORK_VALUES = [...FRAMEWORKS, '其他'];
const TITLE_STYLES = ['问句式', '数字式', '对比式', '悬念式', '直述式'];
const VISUAL_VALUES = ['无图', '1-2图', '3图+', '其他'];
const EMPHASIS_VALUES = ['无强调', '少量强调', '密集强调', '其他'];
// 角度 / 开篇 / 结尾同样是自由文本，靠受控词表收成稳定分组后才能进 cohort 对照。
const ANGLE_RULES = [
  ['成本取舍', /成本|预算|账单|定价|花费|多少钱|时间与钱|钱流向|涨.{0,12}跌|价格|采购/],
  ['权限边界', /权限|边界|开关|授权|默认值|管理员|由你定|谁能改/],
  ['使用门槛', /配额|额度|入口|门槛|谁能用|能用什么|等候名单|通用格式|同一份标准/],
  ['风险影响', /风险|波及|影响谁|谁受影响|合同|供应商|可靠性/],
  ['效果对照', /检测率|命中率|不成正比|效果差异|分化|准确率|效果对照/],
  ['操作变化', /不用|替用户|代替|自动调用|自动执行|往返|拆成|贴一段|一键|减少操作|转视频/],
  ['亲测体验', /亲测|实测|体验|上手|试用|自用|手把手/],
  ['对比评测', /对比|评测|横评|比较|vs|VS|哪个好|孰优/],
  ['教程方法', /教程|方法|步骤|指南|怎么|如何|流程|技巧|模板/],
  ['行业解读', /行业|趋势|解读|分析|市场|政策|观察|深度/],
  ['观点评论', /观点|评论|看法|判断|思考|吐槽|怒批/],
];
const ANGLE_VALUES = [...ANGLE_RULES.map(([name]) => name), '其他'];
const OPENING_RULES = [
  ['公告开场', /公告|官方动作|具体日期|当天公布|产品名|产品代号|组织调整/],
  ['劝阻开场', /劝阻|先别|别急/],
  ['对照开场', /价格对照|两类.{0,8}对照|正反对照/],
  ['冲突开场', /冲突|反常识|颠覆|争议|打脸|翻车|意外/],
  ['数字开场', /\d|数字/],
  ['结论开场', /结论|先说|直接说|一句话|一句断言|答案|结果/],
  ['提问开场', /[?？]|提问|为什么|如何|怎么|是否|吗/],
  ['场景开场', /场景|当你|想象|假如|如果|最近|昨天|今天|上周/],
];
const OPENING_VALUES = [...OPENING_RULES.map(([name]) => name), '其他'];
const ENDING_RULES = [
  ['行动清单', /清单|步骤|步|动作|照着做|checklist/i],
  ['号召关注', /关注|点赞|在看|转发|订阅|收藏|评论/],
  ['开放提问', /[?？]|你怎么|欢迎|留言|聊聊|讨论/],
  ['预告下篇', /下篇|下一篇|预告|明天|后续|敬请期待/],
  ['总结收束', /总结|综上|总之|最后|小结/],
];
const ENDING_VALUES = [...ENDING_RULES.map(([name]) => name), '其他'];

function canonicalTopic(value) {
  return canonicalRuleValue(value, TOPIC_RULES, TOPIC_VALUES);
}

function canonicalTitleStyle(value) {
  const text = String(value ?? '').replace(/\s+/g, '').trim();
  if (!text) return '';
  if (text === '待定') return '待定';
  if (TITLE_STYLES.includes(text)) return text;
  if (text === '问句' || text === '数字') return text + '式';
  if (/[?？]|吗$|如何|为什么|怎么|是什么/.test(text)) return '问句式';
  if (/\d/.test(text)) return '数字式';
  if (/对比|还是|vs|VS|与|比较|相比|取舍/.test(text)) return '对比式';
  if (/悬念|反转|揭秘|真相|没想到|竟然/.test(text)) return '悬念式';
  if (/直述|陈述|事实|通告|告知/.test(text)) return '直述式';
  return '其他';
}

function canonicalVisual(value) {
  const text = String(value ?? '').replace(/\s+/g, '').trim();
  if (!text) return '';
  if (text === '待定') return '待定';
  if (VISUAL_VALUES.includes(text)) return text;
  if (/无|没有|零|(?:^|\D)0(?:张|图)/.test(text)) return '无图';
  const num = text.match(/\d+/);
  if (num) {
    const count = Number(num[0]);
    if (count <= 0) return '无图';
    return count >= 3 ? '3图+' : '1-2图';
  }
  if (/多|密集|大量|很多/.test(text)) return '3图+';
  if (/少|一张|首图|一张图/.test(text)) return '1-2图';
  return '其他';
}

function canonicalEmphasis(value) {
  const text = String(value ?? '').replace(/\s+/g, '').trim();
  if (!text) return '';
  if (text === '待定') return '待定';
  if (EMPHASIS_VALUES.includes(text)) return text;
  if (/无|没有|零|^0(?:处|次)?$/.test(text)) return '无强调';
  if (Number(text.match(/\d+/)?.[0]) >= 3) return '密集强调';
  if (/多|密集|多处|充分|很多|频繁/.test(text)) return '密集强调';
  if (/少|局部|适量|一|两|1|2/.test(text)) return '少量强调';
  return '其他';
}

function canonicalRuleValue(value, rules, values) {
  const text = String(value ?? '').replace(/\s+/g, '').trim();
  if (!text) return '';
  if (text === '待定') return '待定';
  if (values.includes(text)) return text;
  const hit = rules.find(([, pattern]) => pattern.test(text));
  return hit ? hit[0] : '其他';
}

function canonicalAngle(value) {
  return canonicalRuleValue(value, ANGLE_RULES, ANGLE_VALUES);
}

function canonicalOpening(value) {
  return canonicalRuleValue(value, OPENING_RULES, OPENING_VALUES);
}

function canonicalEnding(value) {
  return canonicalRuleValue(value, ENDING_RULES, ENDING_VALUES);
}

function canonicalizeFeatures(features) {
  features.topic = canonicalTopic(features.topic);
  features.angle = canonicalAngle(features.angle);
  features.framework = canonicalFramework(features.framework);
  features.opening = canonicalOpening(features.opening);
  features.ending = canonicalEnding(features.ending);
  features.titleStyle = canonicalTitleStyle(features.titleStyle);
  features.visual = canonicalVisual(features.visual);
  features.emphasis = canonicalEmphasis(features.emphasis);
  return features;
}

function canonicalFramework(value) {
  const text = String(value ?? '').replace(/[—–－~～]/g, '-').replace(/\s+/g, '').trim();
  if (!text) return '';
  if (text === '待定') return '待定';
  if (FRAMEWORKS.includes(text)) return text;
  let best = '';
  let bestScore = 0;
  for (const name of FRAMEWORKS) {
    const score = name.split('-').filter(token => text.includes(token)).length;
    if (score > bestScore) { best = name; bestScore = score; }
  }
  return best || '其他';
}
const PIPE_LINE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})\s*\|/;

function evolutionError(message, code = 'INVALID_EVOLUTION') {
  return Object.assign(new Error(message), { code });
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

function readText(path, fallback = '') {
  if (!existsSync(path)) return fallback;
  return readFileSync(path, 'utf8');
}

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  // 解析异常时中止读改写，避免用空台账覆盖原文件。
  return JSON.parse(readFileSync(path, 'utf8'));
}

function clipText(value, max) {
  return String(value ?? '').slice(0, max);
}

function finiteNumber(value) {
  if (value == null || value === '') return null;
  if (!['string', 'number'].includes(typeof value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

const textFields = (...values) => values.every(value => value == null || typeof value === 'string');
const recordId = row => typeof row?.id === 'string' ? row.id.trim() : '';
const articleKey = row => recordId(row) ? `id:${recordId(row)}` : typeof row?.title === 'string' && row.title.trim() ? `title:${row.title.trim()}` : '';

// 旧数据只有标题时保留标题匹配。相同键的多条记录无法确定哪条有效，整组留在原文件待核对。
function uniqueRecords(rows, normalize, preserved, conflicts = new Set()) {
  const seen = new Set();
  for (const raw of rows) {
    const key = articleKey(raw);
    if (key && seen.has(key)) conflicts.add(key);
    seen.add(key);
  }
  return rows.flatMap(raw => {
    const key = articleKey(raw);
    if (!conflicts.has(key)) {
      try { return [normalize(raw)]; } catch { /* 保留原始行 */ }
    }
    if (key) conflicts.add(key);
    preserved?.push(raw);
    return [];
  });
}

function normalizeItem(raw = {}) {
  if (!raw || !textFields(raw.id, raw.title, raw.publishedAt, raw.url, raw.note)
    || (!recordId(raw) && !raw.title?.trim())) throw evolutionError('请核对近作编号、标题和备注');
  if ((raw.publishedAt && !Number.isFinite(Date.parse(raw.publishedAt)))
    || ['reads','readers','likes','shares','favorites'].some(key => raw[key] != null && raw[key] !== ''
      && (finiteNumber(raw[key]) == null || Number(raw[key]) < 0))) throw evolutionError('请核对近作的发布时间和数据');
  return {
    id: String(raw.id ?? '').trim(),
    title: String(raw.title ?? '').trim(),
    publishedAt: raw.publishedAt == null ? null : String(raw.publishedAt),
    url: String(raw.url ?? '').trim(),
    reads: finiteNumber(raw.reads),
    readers: finiteNumber(raw.readers),
    likes: finiteNumber(raw.likes),
    shares: finiteNumber(raw.shares),
    favorites: finiteNumber(raw.favorites),
    note: String(raw.note ?? '').trim().slice(0, 200),
  };
}

function cardToItem(card = {}, note = '') {
  return normalizeItem({
    id: card.id,
    title: card.title,
    publishedAt: card.publishedAt,
    url: card.url,
    reads: card.reads,
    readers: card.readers,
    likes: card.likes,
    shares: card.shares,
    favorites: card.favorites,
    note,
  });
}

function readCount(item) {
  return finiteNumber(item?.reads);
}

function median(values, exact = false) {
  const nums = values.filter(value => Number.isFinite(value)).sort((left, right) => left - right);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  if (nums.length % 2) return nums[mid];
  const middle = (nums[mid - 1] + nums[mid]) / 2;
  return exact ? middle : Math.round(middle);
}

function computeBaseline(items, windowDays) {
  const list = Array.isArray(items) ? items : [];
  return {
    windowDays,
    basis: 'total',
    publishedCount: list.length,
    medianReads: median(list.map(readCount)),
    medianReaders: median(list.map(item => finiteNumber(item?.readers))),
    medianLikes: median(list.map(item => finiteNumber(item?.likes))),
  };
}

function fileMtimeIso(path) {
  if (!existsSync(path)) return null;
  try { return new Date(statSync(path).mtimeMs).toISOString(); }
  catch { return null; }
}

function clampDays(value) {
  const days = Math.floor(Number(value));
  if (!Number.isFinite(days) || days <= 0) return DEFAULT_LIVE_DAYS;
  return Math.min(MAX_LIVE_DAYS, days);
}

function inWindow(card, cutoffMs) {
  const time = typeof card?.publishedAt === 'string' ? Date.parse(card.publishedAt) : NaN;
  return Number.isFinite(time) && time >= cutoffMs;
}

function shanghaiStamp(ms) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const pick = type => parts.find(part => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
}

function formatStat(value) {
  return Number.isFinite(value) ? String(value) : '—';
}

function headingOf(entry) {
  const line = String(entry ?? '').split('\n', 1)[0].trim();
  const match = line.match(/^##\s+([^#].*?)\s*$/);
  return match ? match[1] : '';
}

function unescapeLogNewlines(text) {
  return String(text ?? '').replace(/\\n/g, '\n');
}

function isEntryStart(line) {
  const trimmed = String(line ?? '').trim();
  if (/^##\s+\S/.test(trimmed) && !trimmed.startsWith('###')) return true;
  if (PIPE_LINE.test(trimmed)) return true;
  return /^\d{4}-\d{2}-\d{2}(?:[ T](?:\d{2}:\d{2}|\d{2}:\d{1,2}x))?\s+\S/.test(trimmed);
}

function splitRawBlocks(markdown) {
  const text = unescapeLogNewlines(markdown).replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const blocks = [];
  let current = [];
  const flush = () => {
    const block = current.join('\n').trim();
    if (block) blocks.push(block);
    current = [];
  };
  for (const line of text.split('\n')) {
    if (isEntryStart(line) && current.some(item => item.trim())) flush();
    current.push(line);
  }
  flush();
  return blocks;
}

function joinParts(parts) {
  return parts
    .flat()
    .map(part => String(part ?? '').replace(/\s+/g, ' ').trim())
    .filter(part => part && part !== '—' && part !== '-')
    .join('；')
    .replace(/；{2,}/g, '；')
    .replace(/。；/g, '。 ');
}

function clipField(text, max) {
  const value = joinParts([text]);
  if (!value) return '';
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function compactComparable(text) {
  // 句末标点可忽略，但 2.5% 与 25%、1-2 图与 12 图不能合成同一条判断。
  return String(text ?? '').toLowerCase().replace(/(?<!\d)[.\-—]|[.\-—](?!\d)|[\s，。、“”"「」《》！？、；：,!?']/g, '');
}

function overlapsText(left, right) {
  const a = compactComparable(left);
  const b = compactComparable(right);
  if (a && a === b) return true;
  if (a.length < 6 || b.length < 6) return false;
  return a.includes(b) || b.includes(a);
}

const CONTRACT_OBSERVATION = [
  /六段式/,
  /结尾.{0,8}三(?:步|条)/,
  /可以怎么做/,
  /1800\s*[-–~到至]\s*2400/,
  /标题带上?今/,
  /开篇先给数字/,
  /开篇.{0,6}给(?:可读的)?数字/,
];

function parseWordingPoint(raw) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/^\d+[.、)\]]\s*/, '');
  if (!text) return { error: '请移除空白观察，没有新发现可传空数组' };
  if (text.length > MAX_POINT) return { error: '一条措辞观察请控制在 360 字以内，并保留《标题》和「原文」' };
  const title = text.match(/《([^》]{1,80})》/);
  const quote = text.match(/[「“"]([^」”"]{4,160})[」”"]/);
  if (!title) return { error: `每条要带近作标题，写成《标题》：${text}` };
  if (!quote) return { error: `每条要引用近作里的一句原文，用「」括起来：${text}` };
  const observation = text
    .replace(title[0], ' ')
    .replace(quote[0], ' ')
    .replace(/[\s：:，,。；;、\-—]+/g, ' ')
    .trim();
  if (observation.length < 4) return { error: `写明这句原文的问题，以及本篇怎么换说法：${text}` };
  return { text, observation };
}

function assertWordingPoints(points, rules) {
  const active = (Array.isArray(rules) ? rules : []).filter(rule => rule.status === 'active');
  return points.map(point => {
    const parsed = parseWordingPoint(point);
    if (parsed.error) throw evolutionError(parsed.error, 'INVALID_EVOLUTION');
    if (CONTRACT_OBSERVATION.some(pattern => pattern.test(parsed.observation))) {
      throw evolutionError(`这是技能里已经规定的结构，本轮只写近作原文里的措辞：${parsed.text}`, 'CONTRACT_POINT');
    }
    const hit = active.find(rule => overlapsText(parsed.observation, rule.text));
    if (hit) throw evolutionError(`这条和已生效的全局记忆重复，不用再写进本轮观察：${hit.text}`, 'DUPLICATE_STANDING_RULE');
    return parsed.text;
  });
}

function splitPointText(text) {
  const cleaned = String(text ?? '').replace(/^.*?(?:进化要点|措辞观察)[:：]\s*/, '').trim();
  if (!cleaned || cleaned === '—') return [];
  const circled = cleaned.split(/(?=[①②③④⑤⑥])/).map(part => part.replace(/^[①②③④⑤⑥]\s*/, '').replace(/[；;。]\s*$/, '').trim()).filter(Boolean);
  if (circled.length > 1) return circled;
  if (cleaned.includes('/') || cleaned.includes('／')) {
    return cleaned.split(/[/／]/).map(part => part.trim()).filter(Boolean);
  }
  const pieces = cleaned.split(/[；;]/).map(part => part.trim()).filter(Boolean);
  return pieces.length > 1 ? pieces : [cleaned];
}

function pointsFromLines(lines) {
  const numbered = [];
  const rest = [];
  for (const line of lines) {
    const match = String(line).match(/^\d+[.、)\]]\s*(.+)$/);
    if (match) numbered.push(match[1].trim());
    else rest.push(line);
  }
  const points = numbered.length ? numbered : rest.flatMap(splitPointText);
  return points.map(point => point.replace(/^\d+[.、)\]]\s*/, '').trim()).filter(point => point && point !== '—').slice(0, 6);
}

function extractStamp(line) {
  const heading = /^\s*##\s+/.test(line);
  const cleaned = String(line ?? '').trim().replace(/^##\s+/, '');
  const match = cleaned.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}|\d{2}:\d{1,2}x))?/);
  if (!match) return { stamp: cleaned.slice(0, 80) || '历史记录', label: '', prose: '', pipe: '' };
  const stamp = match[2] ? `${match[1]} ${match[2]}` : match[1];
  const rest = cleaned.slice(match[0].length).trim();
  if (rest.startsWith('|')) return { stamp, label: '', prose: '', pipe: cleaned };
  if (heading) return { stamp, label: rest, prose: '', pipe: '' };
  return { stamp, label: '', prose: rest, pipe: '' };
}

function parsePipe(line) {
  const parts = String(line).split('|').map(part => part.trim()).filter(Boolean).slice(1);
  const sample = [];
  const points = [];
  const apply = [];
  for (const part of parts) {
    const pointMatch = part.match(/^\d+条[:：]\s*(.+)$/);
    if (pointMatch) {
      points.push(...splitPointText(pointMatch[1]));
      continue;
    }
    if (/^下一篇/.test(part)) {
      apply.push(part);
      continue;
    }
    sample.push(part);
  }
  return { sample: joinParts(sample), points, apply: joinParts(apply) };
}

function parseSections(body) {
  const sections = new Map();
  let current = '前文';
  sections.set(current, []);
  for (const line of String(body).split('\n')) {
    const heading = line.trim().match(/^###\s+(.+)$/);
    if (heading) {
      current = heading[1].trim();
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    const text = line.trim().replace(/^[-*]\s+/, '').trim();
    if (text) sections.get(current).push(text);
  }
  const linesOf = (...names) => names.flatMap(name => sections.get(name) || []);
  return {
    sample: joinParts(linesOf('样本摘要', '样本', '前文', '原因')),
    points: pointsFromLines(linesOf('措辞观察', '进化要点')),
    apply: joinParts(linesOf('本轮将如何落实', '落实')),
  };
}

function parseBullets(body) {
  const sample = [];
  const apply = [];
  const points = [];
  for (const line of String(body).split('\n')) {
    const text = line.trim().replace(/^[-*]\s+/, '').trim();
    if (!text) continue;
    if (/进化要点|措辞观察/.test(text)) {
      points.push(...splitPointText(text));
      continue;
    }
    if (/^(判断|动作|选题|触发|落实|本轮选题|本轮|今日已提交|已提交)/.test(text)) {
      apply.push(text);
      continue;
    }
    const numbered = text.match(/^\d+[.、)\]]\s*(.+)$/);
    if (numbered) {
      points.push(numbered[1].trim());
      continue;
    }
    sample.push(text);
  }
  return { sample: joinParts(sample), points: points.filter(Boolean).slice(0, 6), apply: joinParts(apply) };
}

function renderCanonical({ stamp, sample, points, apply }) {
  const cleanPoints = (Array.isArray(points) ? points : [])
    .map(point => clipField(point, MAX_POINT))
    .filter(Boolean)
    .slice(0, 6);
  return [
    `## ${stamp || '历史记录'}`,
    '### 样本摘要',
    `- ${clipField(sample, 500) || '—'}`,
    '### 措辞观察',
    ...(cleanPoints.length ? cleanPoints.map((point, index) => `${index + 1}. ${point}`) : ['- —']),
    '### 本轮将如何落实',
    `- ${clipField(apply, MAX_APPLY) || '—'}`,
  ].join('\n');
}

function canonicalizeEntry(block) {
  const text = unescapeLogNewlines(block).replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  const lines = text.split('\n');
  const { stamp, label, prose, pipe } = extractStamp(lines[0]);
  const body = [prose, ...lines.slice(1)].filter(line => String(line ?? '').trim()).join('\n');
  const parsed = pipe ? parsePipe(pipe) : (/^###\s+/m.test(body) ? parseSections(body) : parseBullets(body));
  return renderCanonical({
    stamp,
    sample: joinParts([label, parsed.sample]),
    points: parsed.points,
    apply: parsed.apply,
  });
}

function splitLogEntries(markdown) {
  return splitRawBlocks(markdown).map(canonicalizeEntry).filter(Boolean);
}

function parsedEvolutionLog(markdown) {
  return splitLogEntries(markdown).map(block => {
    const lines = block.split('\n');
    const { stamp } = extractStamp(lines[0]);
    const body = lines.slice(1).filter(line => line.trim()).join('\n');
    const parsed = /^###\s+/m.test(body) ? parseSections(body) : parseBullets(body);
    return { stamp, points: parsed.points, apply: parsed.apply };
  });
}

function renderLog(entries) {
  return entries.length ? `${entries.join('\n\n')}\n` : '';
}

function normalizePoints(points, rules) {
  if (!Array.isArray(points) || points.length > 3) return null;
  return assertWordingPoints(points, rules);
}

function formatBaselineLine(baseline, windowDays) {
  const days = clampDays(baseline?.windowDays ?? windowDays);
  const count = baseline?.publishedCount;
  const countText = Number.isFinite(count) ? `${count} 篇` : '篇数未知';
  const label = baseline.basis === 'total' ? `；点赞中位 ${formatStat(baseline.medianLikes)}（累计）` : `（${baseline.basis}）`;
  return `近 ${days} 天 ${countText}；阅读中位 ${baseline.medianReads ?? '—'}${label}`;
}

function renderStructuredEntry({ points, apply, baseline, windowDays, now }) {
  return renderCanonical({
    stamp: shanghaiStamp(now),
    sample: formatBaselineLine(baseline, windowDays),
    points,
    apply,
  });
}

/* ---------- 结构化特征：note → 选题 / 角度 / 框架 / 开篇 / 结尾 ---------- */

function parseNoteFeatures(note) {
  const text = String(note ?? '').trim();
  const features = {
    topic: '', angle: '', framework: '', opening: '', ending: '',
    titleStyle: '', visual: '', emphasis: '',
  };
  if (!text) return features;
  let hits = 0;
  for (const part of text.split(/[；;\n]/)) {
    const match = part.match(/^\s*([^:：]{1,10})[:：]\s*(.+)$/);
    if (!match) continue;
    const rawKey = match[1].trim();
    const key = NOTE_FEATURE_KEYS[rawKey.toLowerCase()] || NOTE_FEATURE_KEYS[rawKey];
    if (!key) continue;
    const value = match[2].replace(/\s+/g, ' ').trim().slice(0, MAX_FEATURE_VALUE);
    if (!value) continue;
    features[key] = value;
    hits += 1;
  }
  // 兼容旧 note：没有标签时把整句当题材，至少在 cohort 里可见。
  if (!hits) features.topic = text.slice(0, MAX_FEATURE_VALUE);
  return canonicalizeFeatures(features);
}

function normalizeFeatureValue(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_FEATURE_VALUE);
}

// 「待定」表示还没打标，不能算作已填特征，否则覆盖率与 confidence 会虚高。
function isFilledValue(value) {
  const text = String(value ?? '').trim();
  return Boolean(text) && text !== '待定';
}

function normalizeFeatureInput(raw = {}, actor = 'manual') {
  if (!raw || !textFields(raw.id, raw.title, raw.updatedAt, ...FEATURE_DIMENSIONS.map(k => raw[k]))
    || recordId(raw).length > 160 || (!recordId(raw) && raw.title?.trim().length > 160)) {
    throw evolutionError('请核对文章特征和编号');
  }
  const feature = {
    id: String(raw.id ?? '').trim().slice(0, 160),
    title: String(raw.title ?? '').trim().slice(0, 160),
  };
  if (!feature.id && !feature.title) throw evolutionError('每条特征至少要有 id 或 title', 'INVALID_EVOLUTION');
  for (const key of FEATURE_DIMENSIONS) feature[key] = normalizeFeatureValue(raw[key]);
  canonicalizeFeatures(feature);
  const filled = FEATURE_DIMENSIONS.filter(key => isFilledValue(feature[key])).length;
  const confidence = finiteNumber(raw.confidence);
  feature.confidence = confidence == null
    ? Math.round((filled / FEATURE_DIMENSIONS.length) * 100) / 100
    : Math.min(1, Math.max(0, confidence));
  feature.sources = Object.fromEntries(FEATURE_DIMENSIONS.filter(key => feature[key]).map(key =>
    [key, raw.sources?.[key] === 'agent' ? 'agent' : actor]));
  feature.source = actor;
  return feature;
}

const LABELS = {
  topic: TOPIC_VALUES, angle: ANGLE_VALUES, framework: FRAMEWORK_VALUES,
  opening: OPENING_VALUES, ending: ENDING_VALUES, titleStyle: [...TITLE_STYLES, '其他'],
  visual: VISUAL_VALUES, emphasis: EMPHASIS_VALUES,
};

function buildCohort(rows, dimension, allRows, truncated) {
  const groups = new Map();
  let filled = 0;
  for (const row of allRows) {
    if (isFilledValue(row.features?.[dimension])) filled += 1;
  }
  for (const row of rows) {
    const value = String(row.features?.[dimension] ?? '').trim();
    if (!isFilledValue(value)) continue;
    if (!Number.isFinite(row.metric)) continue;
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  const all = rows.map(row => row.metric).filter(value => Number.isFinite(value));
  const baseline = median(all, true);
  const classified = rows.filter(row => isFilledValue(row.features?.[dimension]) && row.features[dimension] !== '其他').length;
  const usableCoverage = rows.length ? classified / rows.length : 0;
  const coverage = allRows.length ? filled / allRows.length : 0;
  const groupsList = [...groups.entries()]
    .map(([value, values]) => {
      const groupMedian = median(values.map(row => row.metric), true);
      const reason = truncated ? '取样不完整' : value === '其他' ? '未细分'
        : values.length < MIN_COHORT_SIZE ? '样本少'
          : coverage < 0.5 || usableCoverage < 0.5 ? '覆盖不足'
            : values.length === classified ? '缺少对照' : baseline > 0 ? '' : '基准为零';
      return {
        value,
        count: values.length,
        medianReads: groupMedian,
        lift: baseline && groupMedian != null ? Math.round((groupMedian / baseline - 1) * 100) / 100 : null,
        articleIds: values.map(row => row.item.id).filter(Boolean),
        reliable: !reason,
        reason,
      };
    })
    .sort((left, right) => Number(right.reliable) - Number(left.reliable) || (right.medianReads ?? -1) - (left.medianReads ?? -1));
  return {
    dimension,
    baseline,
    minCohort: MIN_COHORT_SIZE,
    labels: LABELS[dimension],
    classified,
    insufficientCoverage: coverage < 0.5 || usableCoverage < 0.5,
    usableCoverage: Math.round(usableCoverage * 100) / 100,
    // 该维度的打标覆盖率：分母是全部近作（而不是缩小后的 cohort 子集），
    // 作为「这个维度能不能下结论」的护栏。
    coverage: Math.round(coverage * 100) / 100,
    filled,
    groups: groupsList,
  };
}

/** 同一轮 cohort 只用一个指标口径：优先全员 24h，其次 72h，不足再用累计。 */
function pickCohortBasis(rows, selected) {
  const candidates = ['24h', '72h', 'total'].map(basis => ({
    basis,
    rows: basis === 'total' ? rows.filter(row => row.basis === 'total' && Number.isFinite(row.metric))
      : rows.filter(row => row.observations[basis]?.precise).map(row => ({ ...row, metric: row.observations[basis].value })),
  }));
  if (['24h','72h','total'].includes(selected)) return candidates.find(c => c.basis === selected);
  const ready = candidates.find(candidate => candidate.rows.length >= MIN_COHORT_SIZE);
  if (ready) return ready;
  return candidates.reduce((best, candidate) =>
    candidate.rows.length > best.rows.length ? candidate : best);
}

function buildCohortReport(rows, selected, { days, requestedDays, limitReached, truncated, incompleteList = truncated }) {
  const { basis, rows: cohortRows } = pickCohortBasis(rows, selected);
  const errors = ['24h','72h'].map(key => [key,rows.filter(row => row.issues[key]).length]).filter(([,n]) => n);
  const collectionWarning = errors.map(([key,n]) => `${key} 有 ${n} 篇文章快照读取失败或读数冲突，该时点暂不作为完整样本。`).join('');
  const incompleteBases = errors.map(([key]) => key);
  if (errors.length) incompleteBases.push('total');
  truncated = Boolean(incompleteList || incompleteBases.includes(basis));
  const dimensions = {};
  for (const dimension of FEATURE_DIMENSIONS) dimensions[dimension] = buildCohort(cohortRows, dimension, rows, truncated);
  const byDimension = {};
  for (const dimension of FEATURE_DIMENSIONS) byDimension[dimension] = dimensions[dimension].coverage;
  const windows = Object.fromEntries(['24h', '72h'].map(key => {
    const due = rows.filter(row => row.due[key]).length;
    const precise = rows.filter(row => row.observations[key]?.precise).length;
    const approximate = rows.filter(row => row.observations[key]?.precise === false).length;
    return [key, { due, precise, approximate, missing: due - precise - approximate }];
  }));
  return {
    days, requestedDays, limitReached, truncated, incompleteList, incompleteBases, collectionWarning, windows, overlaps: overlaps(dimensions),
    metric: 'reads@24h > 72h > total',
    basis,
    basisCount: cohortRows.length,
    samples: cohortRows.map(row => ({
      id: row.item.id, title: row.item.title, reads: row.metric, publishedAt: row.item.publishedAt,
      tags: Object.fromEntries(FEATURE_DIMENSIONS.map(key => [key, row.features[key] || ''])),
      capturedAt: row.observations[basis]?.capturedAt ?? null, snapshotId: row.observations[basis]?.snapshotId ?? null,
      ageHours: row.observations[basis]?.ageHours ?? null,
    })),
    taxonomy: {
      topics: TOPIC_VALUES,
      angles: ANGLE_VALUES,
      frameworks: FRAMEWORK_VALUES,
      openings: OPENING_VALUES,
      endings: ENDING_VALUES,
      titleStyles: LABELS.titleStyle,
      visuals: VISUAL_VALUES,
      emphases: EMPHASIS_VALUES,
    },
    coverage: {
      total: rows.length,
      featured: rows.filter(row => row.featureCount > 0).length,
      at24h: windows['24h'].precise,
      at72h: windows['72h'].precise,
      totalFallback: rows.filter(row => row.basis === 'total').length,
      unknown: rows.filter(row => row.basis === 'unknown').length,
    },
    // 打标覆盖率：note 缺失、维度没填的篇目越多，越不该据此下结论。
    featureCoverage: {
      total: rows.length,
      missingNote: rows.filter(row => !String(row.item?.note ?? '').trim()).length,
      byDimension,
    },
    dimensions,
  };
}

export function isPendingPrediction(item) {
  return item.status === 'pending' && item.submission?.status !== 'rejected' && !item.evaluation.frozenAt && !item.evaluation.invalidBinding
    && !(item.basis && item.evaluation.blocker === 'condition');
}

function buildPredictionSummary(predictions, archives, first) {
  const pending = predictions.filter(isPendingPrediction);
  const withSuggestion = pending.filter(item =>
    item.evaluation && !item.evaluation.provisional && item.evaluation.suggestedStatus && item.evaluation.suggestedStatus !== 'pending');
  return {
    metrics: forecastMetrics(predictions, archives, first),
    pendingCount: pending.length,
    unlinkedCount: pending.filter(item => item.basis && !item.targetArticleId && (!item.submission || item.submission.status === 'uploaded')).length,
    confirmedCount: predictions.filter(item => item.status === 'confirmed').length,
    missedCount: predictions.filter(item => item.status === 'missed').length,
    suggestedCount: withSuggestion.length,
    suggestedConfirmed: withSuggestion.filter(item => item.evaluation.suggestedStatus === 'confirmed').length,
    suggestedMissed: withSuggestion.filter(item => item.evaluation.suggestedStatus === 'missed').length,
  };
}

// 去 AI 味量化：把「读起来像 AI」拆成可数的硬指标，供 Agent 在提交前自检，也供进化页展示。
const AI_TRANSITIONS = ['与此同时', '不仅如此', '值得注意的是', '综上所述', '不难发现', '众所周知', '毋庸置疑', '总而言之', '换言之', '换句话说'];
const AI_HEDGES = ['在一定程度上', '或许可以认为', '相对而言', '某种程度上', '可以说'];

/**
 * 分析一段正文的「AI 味」：句长结构、长句比例、禁用过渡词与 hedging 频次。
 * 只做确定性统计，不做主观判断；返回的 aiSmell 0-100 越高越像 AI 稿。
 */
export function analyzeWording(input) {
  const raw = String(input ?? '');
  const text = raw.replace(/\r\n/g, '\n').trim();
  // 段落只按空行切分：单个换行是段内换行，不应被算成独立段落。
  const paragraphs = text.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
  const sentences = text
    .split(/[。！？!?；;\n]/)
    .map(part => part.replace(/\s+/g, '').trim())
    .filter(part => part.length >= 2);
  const lengths = sentences.map(part => part.length);
  const total = lengths.reduce((sum, value) => sum + value, 0);
  const chars = text.replace(/\s+/g, '').length;
  const avgSentenceLength = lengths.length ? Math.round((total / lengths.length) * 10) / 10 : 0;
  const longSentences = lengths.filter(value => value >= 40).length;
  const shortSentences = lengths.filter(value => value <= 6).length;
  const longSentenceRatio = lengths.length ? Math.round((longSentences / lengths.length) * 100) / 100 : 0;
  const countHits = terms => terms
    .map(term => ({ term, count: raw.split(term).length - 1 }))
    .filter(item => item.count > 0);
  const transitions = countHits(AI_TRANSITIONS);
  const hedges = countHits(AI_HEDGES);
  const transitionTotal = transitions.reduce((sum, item) => sum + item.count, 0);
  const hedgeTotal = hedges.reduce((sum, item) => sum + item.count, 0);
  const emphasisMarks = [
    ...(raw.match(/\*\*[^*]{1,80}\*\*/g) || []),
    ...(raw.match(/<(strong|b|em|u|span)\b[^>]*>/gi) || []),
  ].length;
  let penalty = 0;
  if (longSentenceRatio > 0.5) penalty += 30;
  else if (longSentenceRatio > 0.3) penalty += 18;
  if (avgSentenceLength > 35) penalty += 15;
  else if (avgSentenceLength > 25) penalty += 8;
  penalty += Math.min(transitionTotal, 5) * 8;
  penalty += Math.min(hedgeTotal, 5) * 6;
  if (paragraphs.length && chars / paragraphs.length > 120) penalty += 10;
  const aiSmell = Math.max(0, Math.min(100, Math.round(penalty)));
  const issues = [];
  if (longSentenceRatio > 0.3) issues.push({ code: 'LONG_SENTENCES', label: `${Math.round(longSentenceRatio * 100)}% 的句子超过 40 字，长短没交错` });
  if (transitionTotal) issues.push({ code: 'TRANSITIONS', label: `出现 ${transitionTotal} 处 AI 过渡词：${transitions.map(item => item.term).join('、')}` });
  if (hedgeTotal) issues.push({ code: 'HEDGES', label: `出现 ${hedgeTotal} 处 hedging：${hedges.map(item => item.term).join('、')}` });
  if (!emphasisMarks) issues.push({ code: 'NO_EMPHASIS', label: '正文没有加粗等强调，重音句没跳出来' });
  return {
    chars,
    paragraphs: paragraphs.length,
    sentences: sentences.length,
    avgSentenceLength,
    longSentences,
    shortSentences,
    longSentenceRatio,
    emphasisMarks,
    transitions,
    hedges,
    aiSmell,
    verdict: aiSmell >= 50 ? 'high' : (aiSmell >= 25 ? 'medium' : 'low'),
    issues,
  };
}

function buildAiSuggestions(hypotheses) {
  const pending = hypotheses.filter(hypothesis => hypothesis.status === 'pending');
  const withSuggestion = pending.filter(hypothesis =>
    hypothesis.cohortEvidence && hypothesis.cohortEvidence.suggestedStatus && hypothesis.cohortEvidence.suggestedStatus !== 'pending');
  return {
    pendingCount: pending.length,
    suggestedCount: withSuggestion.length,
    suggestedSupported: withSuggestion.filter(h => h.cohortEvidence.suggestedStatus === 'supported').length,
    suggestedRejected: withSuggestion.filter(h => h.cohortEvidence.suggestedStatus === 'rejected').length,
  };
}

function normalizeDecision(raw = {}) {
  const actor = raw.actor === 'human' ? 'human' : 'ai';
  return {
    id: String(raw.id ?? '').trim() || randomUUID(),
    type: String(raw.type ?? '').trim().slice(0, 40),
    actor,
    action: String(raw.action ?? '').trim().slice(0, 40),
    target: {
      kind: String(raw.target?.kind ?? '').trim().slice(0, 20),
      id: String(raw.target?.id ?? '').trim().slice(0, 160),
      label: String(raw.target?.label ?? '').trim().slice(0, 120),
    },
    summary: clipText(raw.summary, MAX_DECISION_SUMMARY),
    evidence: raw.evidence && typeof raw.evidence === 'object' ? raw.evidence : {},
    overrides: raw.overrides ? String(raw.overrides) : null,
    overridden: Boolean(raw.overridden),
    createdAt: raw.createdAt ? String(raw.createdAt) : null,
  };
}

function comparisonFields(raw, dimension) {
  const fields = {};
  const references = [...(LABELS[dimension] ?? []), 'baseline'];
  if (dimension !== 'topic') references.push('others');
  for (const [key, values] of Object.entries({ subject: LABELS[dimension] ?? [], reference: references,
    metric: ['reads', 'openRate', 'shares', 'favorites', 'likes', 'readers'], basis: ['24h', '72h'], operator: ['gt', 'gte', 'lt', 'lte'] })) {
    if (raw[key] == null || raw[key] === '') continue;
    if (raw[key] === '其他' || !values.includes(raw[key])) throw evolutionError(`假设比较条件无效 ${key}`);
    fields[key] = raw[key];
  }
  if (fields.subject && fields.subject === fields.reference) throw evolutionError('主组和对照组不能相同');
  const implied = basisInClaim(raw.claim);
  if (implied && fields.basis && implied !== fields.basis) throw evolutionError('观测时点与原文不一致，请另建假设');
  if (raw.minLift != null && raw.minLift !== '') {
    const value = finiteNumber(raw.minLift);
    if (value == null || value < 0 || value > (['gte','lte'].includes(comparisonOperator(raw)) ? 1 : 5)) throw evolutionError('请检查最小差异或允许偏差');
    fields.minLift = value;
  }
  return fields;
}

function claimFields(raw, prediction) {
  const name = prediction ? '预测' : '假设';
  if (!raw || !textFields(raw.id, raw.claim, raw.text)) throw evolutionError(`请核对${name}编号和原文`);
  const claim = (raw.claim ?? raw.text ?? '').replace(/\s+/g, ' ').trim();
  const { dimension = 'topic', status = 'pending' } = raw;
  if (!(prediction ? FEATURE_DIMENSIONS.includes(dimension) : HYPOTHESIS_DIMENSIONS.has(dimension))) throw evolutionError(`${name}维度无效`);
  if (!(prediction ? PREDICTION_STATUSES : HYPOTHESIS_STATUSES).has(status)) throw evolutionError(`${name}状态无效`);
  const ids = raw.evidenceArticleIds ?? [];
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw evolutionError('请核对参考文章编号');
  return { claim, dimension, status, evidence: [...new Set(ids.map(id => id.trim()).filter(Boolean))].slice(0, 20) };
}

function normalizeHypothesis(raw = {}) {
  const { claim, dimension, status, evidence } = claimFields(raw, false);
  if (claim.length < 4 || claim.length > MAX_HYPOTHESIS_CLAIM) {
    throw evolutionError('假设写成 4 到 240 字的可验证判断', 'INVALID_EVOLUTION');
  }
  if (!textFields(raw.nextCheckAt) || (raw.nextCheckAt && !Number.isFinite(Date.parse(raw.nextCheckAt)))) throw evolutionError('请核对复核时间');
  const confidence = finiteNumber(raw.confidence);
  return {
    id: String(raw.id ?? '').trim() || randomUUID(),
    dimension,
    claim,
    status,
    evidenceArticleIds: evidence,
    confidence: confidence == null ? 0.5 : Math.min(1, Math.max(0, confidence)),
    nextCheckAt: raw.nextCheckAt == null ? null : String(raw.nextCheckAt),
    ...comparisonFields({ ...raw, claim }, dimension),
  };
}

const managedPredictionFields = ['createdAt','updatedAt','resolvedAt','boundAt','hadBinding','baselineSamples','baselineSource',
  'taskId','ruleVersion','targetReads','archivedAt','archiveReason','verifiedUpload'];

function normalizePrediction(raw = {}, registering = false) {
  const { claim, dimension, status, evidence } = claimFields(raw, true);
  if (claim.length < 4 || claim.length > MAX_PREDICTION_CLAIM) {
    throw evolutionError('预测写成 4 到 240 字的可验证判断，例如「工具更新 24h 阅读高于基准 20%」', 'INVALID_EVOLUTION');
  }
  if (raw.ruleVersion !== undefined && ![1, 2].includes(raw.ruleVersion)) throw evolutionError('无法识别预测规则版本');
  if (!textFields(raw.reason, raw.note, raw.targetArticleId, raw.taskId, raw.baselineSource, raw.boundAt, raw.resolvedAt, raw.basis)
    || (raw.boundAt && !Number.isFinite(Date.parse(raw.boundAt))) || (raw.hadBinding != null && typeof raw.hadBinding !== 'boolean')) {
    throw evolutionError('请核对预测关联和时间');
  }
  const expectedLift = finiteNumber(raw.expectedLift);
  // 旧版写前预测按登记时的解析方式读取，不能因扩展数字格式而追认一个新目标。
  const legacy = !registering && raw.ruleVersion !== 2 && raw.basis !== '';
  const implied = basisInClaim(claim, legacy);
  const basis = raw.basis || implied;
  if (basis && !['24h', '72h'].includes(basis)) throw evolutionError('预测口径只能是 24h 或 72h');
  if (implied && basis !== implied) throw evolutionError('预测口径与原文不一致');
  const declared = explicitBaseline(claim, legacy);
  const baselineReads = raw.baselineReads == null ? declared : finiteNumber(raw.baselineReads);
  if ((declared != null || raw.baselineReads != null) && !(baselineReads > 0 && Number.isFinite(baselineReads))) throw evolutionError('预测基准必须大于零');
  if (declared != null && declared !== baselineReads) throw evolutionError('预测基准与原文不一致');
  const ruleVersion = registering ? (basis ? 2 : 1) : raw.ruleVersion ?? 1;
  const samples = raw.baselineSamples ?? [];
  if (!registering && ruleVersion === 2 && !Number.isFinite(Date.parse(raw.createdAt))) throw evolutionError('缺少预测登记时间');
  const source = !(baselineReads > 0) ? null : declared != null ? 'claim' : samples.length ? 'registration' : 'manual';
  if ((!registering && (ruleVersion === 2 || raw.baselineSource != null) && raw.baselineSource !== source)
    || (samples.length && source !== 'registration')) throw evolutionError('预测基准来源与原文或样本不一致');
  if (!Array.isArray(samples) || samples.some(s => !recordId(s) || !Number.isFinite(s.reads) || s.reads < 0
    || (s.snapshotId != null && typeof s.snapshotId !== 'string' && !Number.isSafeInteger(s.snapshotId))
    || typeof s.capturedAt !== 'string' || !Number.isFinite(Date.parse(s.capturedAt)) || Date.parse(s.capturedAt) > Date.parse(raw.createdAt))
    || new Set(samples.map(recordId)).size !== samples.length
    || (source === 'registration' && (samples.length < MIN_COHORT_SIZE || !Number.isFinite(Date.parse(raw.createdAt))
      || median(samples.map(s => s.reads), ruleVersion === 2) !== baselineReads))) throw evolutionError('登记基准样本异常');
  const terms = forecastTerms(claim);
  const issue = basis ? forecastIssue({ ...raw, claim }, terms) : groupConditionIssue({ claim }, terms);
  if (registering && issue) throw evolutionError(issue);
  const operator = ruleVersion === 2 ? raw.operator ?? (registering ? terms.operator : '') : '';
  const lift = expectedLift ?? (ruleVersion === 2 ? terms.percentages[0] ?? 0 : DEFAULT_EXPECTED_LIFT);
  if (ruleVersion === 2) {
    if (!basis) throw evolutionError('缺少定时预测时点');
    if (!operator) throw evolutionError('请明确阅读次数的比较方向，每条预测只写一个目标');
    if (!['gt','gte','lt','lte'].includes(operator)) throw evolutionError('预测比较符无效');
    // 新规则无法解释旧原文时，保留可复算的原始条件和首次成绩，禁止用新的解析结果补写或改判。
    if (!registering && (expectedLift == null || raw.baselineReads !== baselineReads || raw.targetReads === undefined)) throw evolutionError('缺少原始预测条件');
    if (!issue && terms.operator && terms.operator !== operator) throw evolutionError('预测比较符与原文不一致');
    if (!issue && terms.percentages.some(p => Math.abs(p - lift) > 1e-9)) throw evolutionError('预测幅度与原文不一致');
    if ((raw.expectedLift != null && expectedLift == null) || lift < 0 || lift > (operator.startsWith('l') ? 1 : 5)) throw evolutionError('请检查预测幅度');
    if (registering && raw.targetReads != null) throw evolutionError('目标次数由服务端根据基准、幅度和比较符确定');
    if (!registering && raw.targetReads !== targetReads({ operator, expectedLift: lift, baselineReads })) throw evolutionError('已登记目标次数与原始条件不一致');
  }
  return {
    id: String(raw.id ?? '').trim() || randomUUID(),
    dimension,
    claim,
    status,
    basis,
    targetArticleId: String(raw.targetArticleId ?? '').trim().slice(0, 160),
    taskId: String(raw.taskId || raw.id || randomUUID()).slice(0, 160),
    baselineSamples: samples,
    reason: clipText(raw.reason, 240),
    baselineReads: baselineReads > 0 ? baselineReads : null,
    baselineSource: source,
    expectedLift: Math.min(5, Math.max(0, lift)), operator, ruleVersion,
    targetReads: !registering && ruleVersion === 2 ? finiteNumber(raw.targetReads) : null,
    ...(typeof raw.verifiedUpload === 'string' && !registering && { verifiedUpload:raw.verifiedUpload }),
    boundAt: registering ? null : raw.boundAt || null, hadBinding: !registering && Boolean(raw.hadBinding || raw.targetArticleId),
    evidenceArticleIds: evidence,
    note: clipText(raw.note, 200),
    resolvedAt: raw.resolvedAt == null ? null : String(raw.resolvedAt),
  };
}

/**
 * @param {string} dataDir
 * @param {{
 *   listPublished?: (opts?: { days?: number, limit?: number }) => { items?: object[] },
 *   listPublishedTitles?: () => { id: string, title: string }[],
 *   getPublished?: (id: string) => object | null,
 *   listSnapshots?: (id: string, opts?: { limit?: number }) => object[],
 *   listSnapshotsBatch?: (ids: string[], opts?: { limit?: number, windows?: object[] }) => Map<string, object[]>,
 *   listSubmissions?: () => object[],
 *   listCandidates?: () => object[],
 *   getSubmission?: (id: string) => object | null,
 *   now?: () => number,
 * }} [options]
 *   listPublished 应返回 pageType=published、按 publishedAt 降序的文章卡片（含最新指标）；
 *   会再按 days 时间窗在客户端裁剪，listPublished 是否支持 days 不影响最终结果。
 *   listSnapshotsBatch 可选：一次取回多个文章的采集快照，避免逐篇查询的 N+1。
 */
export function createArticleEvolutionStore(dataDir, { listPublished, listPublishedTitles, getPublished, listSnapshots, listSnapshotsBatch, listSubmissions = () => [], getSubmission, listCandidates = () => [], now } = {}) {
  const nowMs = () => {
    try { return Number(now?.()) || Date.now(); }
    catch { return Date.now(); }
  };
  const root = () => ensureDir(join(dataDir, 'article-evolution'));
  const history = createEvolutionHistory(root, nowMs);
  function submissionContext(input) {
    const task = submissionTask(input);
    return attachEditorial(task, input ?? {}, input?.candidateId ? listCandidates() : [], nowMs());
  }
  function submissionTask(input) {
    if (!input?.predictionIds && !input?.predictionId && !input?.hypothesisIds && !input?.predictionLinks && input?.decisionLinks == null) return null;
    const predictions = readPredictions().active;
    const task = taskForSubmission(input, predictions, readHypotheses(), listSubmissions(), LABELS);
    if (input.forecastPair && !predictions.some(p => p.id === input.forecastPair.predictionId && p.basis === '24h' && p.targetReads != null)) {
      throw Object.assign(new Error('双份判断需要有明确目标的 24h 预测'), { code:'INVALID_DRAFT' });
    }
    if (input.decisionLinks == null) return task;
    // 在投稿进入审核队列之前固化采用依据。两次采集之间刚到期的观测可能尚未产生持久版本。
    const links = coordinated(() => submissionDecisions(input.decisionLinks,
      getMemory({},undefined,{trigger:'beforeSubmission'}).decisionCenter.items, task, predictions, LABELS))();
    if (!links.length) return task;
    return { ...(task || { taskId:randomUUID(), originalTitle:String(input.title || '').trim().slice(0,64), predictionIds:[], hypothesisIds:[] }), decisionLinks:links };
  }
  const publishedPath = () => join(root(), 'published-recent.json');
  const analysisPath = () => join(root(), 'latest-analysis.md');
  const contextPath = () => join(root(), 'latest-analysis-context.json');
  const logPath = () => join(root(), 'evolution-log.md');
  const rulesPath = () => join(root(), 'standing-rules.json');
  const featuresPath = () => join(root(), 'article-features.json');
  const hypothesesPath = () => join(root(), 'hypotheses.json');
  const predictionsPath = () => join(root(), 'predictions.json');
  const decisionsPath = () => join(root(), 'decisions.json');
  const changeListeners = new Set();
  const pendingAreas = new Set();
  let changeQueued = false;
  // 读时从 live 刷新近作指标；用内容签名判断数据是否真的变化，
  // 没变就沿用上一次的 liveRefreshedAt，避免 GET 每次都把 updatedAt 顶新。
  let liveRefreshedSignature = null;
  let liveRefreshedStamp = null;
  let pendingWrite = null;

  function writeTextAtomic(path, text) {
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, text, { flag: 'wx' });
      if (pendingWrite && !pendingWrite.files.has(path)) {
        const backup = existsSync(path) ? `${tmp}.bak` : null;
        if (backup) copyFileSync(path, backup);
        pendingWrite.files.set(path, backup);
      }
      renameSync(tmp, path);
    } finally { if (existsSync(tmp)) unlinkSync(tmp); }
  }

  function writeJsonAtomic(path, value) {
    writeTextAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
  }

  // 同步联动保存，在文件替换或 SQLite 提交失败时恢复原件。备份与目标同目录，回滚无需再次分配文件空间。
  function coordinated(save) {
    return (...args) => {
      if (pendingWrite) return save(...args);
      const previous = [liveRefreshedSignature, liveRefreshedStamp];
      const files = new Map(), areas = new Set();
      pendingWrite = { files, areas };
      function restore() {
        [liveRefreshedSignature, liveRefreshedStamp] = previous;
        const failures = [];
        for (const [path, backup] of [...files].reverse()) {
          try {
            if (backup) renameSync(backup, path);
            else if (existsSync(path)) unlinkSync(path);
          } catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures);
      }
      let value;
      try { value = history.transaction(() => save(...args), restore); }
      finally { pendingWrite = null; }
      for (const backup of files.values()) {
        if (backup) try { unlinkSync(backup); } catch { /* 提交已完成，保留无法清理的备份。 */ }
      }
      for (const area of areas) notifyChange(area);
      return value;
    };
  }

  function subscribe(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  }

  // 同一轮保存可能写多个文件；合并成一次通知，避免页面重复拉取完整记忆。
  function notifyChange(area) {
    if (pendingWrite) { pendingWrite.areas.add(area); return; }
    pendingAreas.add(area);
    if (changeQueued) return;
    changeQueued = true;
    queueMicrotask(() => {
      changeQueued = false;
      const event = { areas: [...pendingAreas], at: new Date(nowMs()).toISOString() };
      pendingAreas.clear();
      for (const listener of changeListeners) {
        try { listener(event); } catch { /* 页面通知失败不能回滚已经完成的写入。 */ }
      }
    });
  }

  // 磁盘旧行逐条隔离，保存时原样保留。新提交的内容仍需完整通过校验。
  function readPublished(preserved = [], conflicts) {
    const raw = readJson(publishedPath(), undefined);
    if (raw === undefined) return null;
    if (!Array.isArray(raw?.items) || !textFields(raw.syncedAt, raw.source, raw.liveRefreshedAt)
      || (raw.windowDays != null && clampDays(raw.windowDays) !== raw.windowDays)
      || (raw.truncated !== undefined && typeof raw.truncated !== 'boolean')
      || (raw.limitReached !== undefined && typeof raw.limitReached !== 'boolean')) {
      throw evolutionError('无法识别近作快照，已保留原文件');
    }
    const items = uniqueRecords(raw.items, normalizeItem, preserved, conflicts);
    return snapshotFromItems(items, { ...raw, days: raw.windowDays,
      truncated: preserved.length || items.length > MAX_ITEMS ? true : raw.truncated });
  }

  /** 验证样本最多 200 篇，近作列表单独截取前 50 篇。 */
  function liveCards({ days = DEFAULT_LIVE_DAYS, limit = LIVE_FETCH_LIMIT } = {}, stats = {}) {
    if (typeof listPublished !== 'function') return [];
    const windowDays = clampDays(days);
    const cutoff = publicationCutoff(windowDays, nowMs());
    try {
      const result = listPublished({
        days: windowDays,
        limit: Math.max(1, Math.min(LIVE_FETCH_LIMIT, Number(limit) || LIVE_FETCH_LIMIT)),
      });
      if (!Array.isArray(result?.items)) throw evolutionError('文章列表格式异常');
      const cards = [];
      const clock = nowMs();
      for (const row of result.items) {
        const card = liveItem(row);
        if (!card) { stats.skipped = (stats.skipped || 0) + 1; continue; }
        if (inWindow(card, cutoff) && Date.parse(card.publishedAt) <= clock) cards.push(card);
      }
      const duplicates = [];
      const distinct = uniqueRecords(cards, card => card, duplicates);
      stats.skipped = (stats.skipped || 0) + duplicates.length;
      const hasTotal = Number.isSafeInteger(result.total) && result.total >= 0;
      stats.limitReached = result.items.length > LIVE_FETCH_LIMIT || (result.items.length === LIVE_FETCH_LIMIT
        && (!hasTotal || result.total > result.items.length));
      stats.incomplete = Boolean(stats.skipped || (result.total != null && (!hasTotal || result.total !== result.items.length)));
      return distinct.slice(0, LIVE_FETCH_LIMIT);
    } catch (error) { throw evolutionError(`读取近作失败，已保留原始记录。${error.message}`); }
  }

  function liveItem(row, note) {
    if (!recordId(row) || !row.publishedAt) return null;
    try { return cardToItem(row, note); } catch { return null; }
  }

  // 先按 ID 匹配，再接受唯一标题的旧备注。窗口扩大时从历史找回已移出近作列表的备注。
  function attachNotes(cards, notes, catalog) {
    if (!catalog && notes.some(row => !row.id)) catalog = articleTitles(cards, notes);
    const ids = new Map(), names = new Map();
    for (const item of notes) {
      if (item.id) ids.set(item.id, item.note);
      else names.set(item.title, item.note);
    }
    const previous = history.articles(cards.filter(c => !ids.has(c.id)).map(c => c.id));
    return cards.map(card => {
      const legacy = !card.id || catalog?.titles.get(card.title) === card.id ? names.get(card.title) : null;
      return { ...card, note: ids.get(card.id) ?? legacy ?? previous.get(card.id)?.note ?? '' };
    });
  }

  function snapshotFromItems(items, { days, source, syncedAt, liveRefreshedAt, truncated, limitReached }) {
    const windowDays = clampDays(days);
    const list = (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS);
    const payload = {
      syncedAt: String(syncedAt ?? new Date(nowMs()).toISOString()),
      windowDays,
      limitReached: Boolean(limitReached || items.length > MAX_ITEMS || (items.length === MAX_ITEMS && truncated == null)),
      truncated: Boolean(limitReached || items.length > MAX_ITEMS || (truncated ?? items.length === MAX_ITEMS)),
      baseline: computeBaseline(list, windowDays),
      items: list,
    };
    if (source) payload.source = String(source).slice(0, 200);
    if (liveRefreshedAt) payload.liveRefreshedAt = liveRefreshedAt;
    return payload;
  }

  // 近作内容签名：只取会随采集变化的稳定字段，排序后序列化，作为「是否需要顶新刷新时间」的依据。
  function liveItemsSignature(items) {
    const rows = (Array.isArray(items) ? items : []).map(item => [
      String(item?.id ?? ''),
      String(item?.title ?? ''),
      finiteNumber(item?.reads),
      finiteNumber(item?.readers),
      finiteNumber(item?.likes),
      finiteNumber(item?.shares),
      finiteNumber(item?.favorites),
      String(item?.publishedAt ?? ''),
      String(item?.note ?? ''),
    ]);
    rows.sort((left, right) =>
      left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]));
    return JSON.stringify(rows);
  }

  function rememberLiveRefresh(items, stamp) {
    liveRefreshedSignature = liveItemsSignature(items);
    liveRefreshedStamp = stamp ? String(stamp) : null;
  }

  function offlineItems(items, days) {
    const clock = nowMs();
    const cutoff = publicationCutoff(clampDays(days), clock);
    // 兼容没有发表时间的旧手工近作。没有时间的文章无法进入定时观测。
    return items.filter(item => !item.publishedAt || (inWindow(item, cutoff) && Date.parse(item.publishedAt) <= clock));
  }

  function recentItems(published, stats = {}) {
    const items = published?.items ?? [];
    if (listPublished) return attachNotes(liveCards({ days: published?.windowDays }, stats), items);
    stats.limitReached = Boolean(published?.limitReached);
    stats.incomplete = Boolean(published?.truncated);
    return offlineItems(items, published?.windowDays);
  }

  function withLiveRefresh(published, recent, stats) {
    const windowDays = clampDays(published?.windowDays);
    if (!listPublished) return published && snapshotFromItems(recent, { ...published, days: windowDays });
    const items = recent.slice(0, MAX_ITEMS);
    const truncated = Boolean(stats.limitReached || stats.incomplete || recent.length > MAX_ITEMS);
    if (!published) return items.length ? snapshotFromItems(items, { days: windowDays, truncated, limitReached: stats.limitReached, source: 'live:listWechatArticles' }) : null;
    const signature = liveItemsSignature(items);
    if (liveRefreshedSignature == null) {
      liveRefreshedSignature = liveItemsSignature(published.items);
      liveRefreshedStamp = published.liveRefreshedAt ? String(published.liveRefreshedAt) : null;
    }
    if (signature !== liveRefreshedSignature) {
      liveRefreshedSignature = signature;
      liveRefreshedStamp = new Date(nowMs()).toISOString();
    }
    return {
      ...snapshotFromItems(items, {
        days: windowDays, truncated, limitReached: stats.limitReached || recent.length > MAX_ITEMS,
        source: published.source,
        syncedAt: published.syncedAt,
        liveRefreshedAt: liveRefreshedStamp,
      }),
    };
  }

  function readEvolutionLog() {
    const raw = readText(logPath(), '');
    const text = renderLog(splitLogEntries(raw).slice(-MAX_LOG_ENTRIES));
    return text;
  }

  function readStandingRules(preserved) {
    return readLedger(rulesPath(), 'rules', rule => {
      if (!RULE_SOURCES.has(rule.source) || !RULE_STATUSES.has(rule.status) || typeof rule.text !== 'string'
        || !rule.text.trim() || (rule.preference != null && typeof rule.preference !== 'boolean')
        || (rule.autoActive != null && typeof rule.autoActive !== 'boolean')
        || (rule.evidence != null && (typeof rule.evidence !== 'object' || Array.isArray(rule.evidence)))
        || (rule.days != null && ![7,30,90].includes(rule.days)) || (rule.basis != null && !['','24h','72h'].includes(rule.basis))
        || (rule.evidence?.rounds != null && !Array.isArray(rule.evidence.rounds))
        || !textFields(rule.topic, rule.definition, rule.sourceNote, rule.decisionId, rule.promotedAt, rule.evidence?.hypothesisId,
          rule.evidence?.topic, rule.evidence?.level, rule.evidence?.rejectionId, rule.evidence?.reason)) {
        throw evolutionError('无法识别写作规则');
      }
      const confidence = finiteNumber(rule?.confidence);
      return {
        id: rule.id.trim(), text: rule.text.trim(), status: rule.status, source: rule.source,
        sourceNote: String(rule?.sourceNote ?? '').slice(0, MAX_SOURCE_NOTE),
        evidence: rule?.evidence ?? null,
        topic: rule.topic || '', definition: rule.definition || '', preference: rule.preference === true,
        days: rule?.days || null, basis: rule?.basis || '',
        confidence: confidence == null ? 1 : Math.min(1, Math.max(0, confidence)),
        // AI 自动生效的规则会带这些标记，方便在 UI 上展示「AI 决策」并允许人工撤回。
        autoActive: Boolean(rule?.autoActive),
        promotedBy: rule?.promotedBy === 'agent' ? 'agent' : (rule?.promotedBy === 'human' ? 'human' : null),
        promotedAt: rule?.promotedAt ? String(rule.promotedAt) : null,
        decisionId: rule?.decisionId ? String(rule.decisionId) : null,
      };
    }, preserved);
  }

  function writeStandingRules(rules, preserved) {
    writeJsonAtomic(rulesPath(), { rules: [...rules, ...preserved] });
    notifyChange('standingRules');
    return rules;
  }

  /* ---------- 原有全局记忆提议及覆盖记录 ---------- */

  function readDecisions(preserved) {
    return readLedger(decisionsPath(), 'decisions', raw => {
      if (!['ai','human'].includes(raw.actor) || !textFields(raw.type, raw.action, raw.summary, raw.target?.id,
        raw.target?.label, raw.target?.kind, raw.overrides) || (raw.overridden != null && typeof raw.overridden !== 'boolean')) {
        throw evolutionError('无法识别决策记录');
      }
      return normalizeDecision(raw);
    }, preserved);
  }

  function writeDecisions(decisions) {
    writeJsonAtomic(decisionsPath(), { decisions, updatedAt: new Date(nowMs()).toISOString() });
    notifyChange('decisions');
    return decisions;
  }

  function appendDecision(input = {}) {
    const stamp = new Date(nowMs()).toISOString();
    const decision = normalizeDecision({ ...input, createdAt: input.createdAt ?? stamp });
    const preserved = [];
    writeDecisions([decision, ...readDecisions(preserved), ...preserved]);
    return decision;
  }

  // 日志永久保留。撤回只作用于仍由该决策直接控制的规则，不能跟随旧引用删掉作者的决定。
  function canOverride(decision, rule) {
    if (decision.actor !== 'ai' || decision.overridden || decision.type !== 'rule' || !rule
      || rule.id !== decision.target.id || rule.decisionId !== decision.id || rule.promotedBy === 'human'
      || rule.preference || rule.source === 'human') return false;
    const status = rule.decisionStatus ?? rule.status;
    return decision.action === 'proposed' ? status === 'proposed' && !rule.autoActive
      : decision.action === 'auto_active' && status === 'active' && rule.autoActive;
  }

  function markDecisionOverridden(rule, overriddenBy = 'human') {
    const { decisionId } = rule;
    if (!decisionId) return null;
    const preserved = [];
    const list = readDecisions(preserved);
    const index = list.findIndex(item => item.id === decisionId);
    if (index < 0 || !canOverride(list[index], rule)) return null;
    const original = { ...list[index], overridden: true };
    list[index] = original;
    const override = normalizeDecision({
      type: original.type || 'override',
      action: 'override',
      actor: overriddenBy === 'ai' ? 'ai' : 'human',
      target: original.target,
      summary: `人工撤回了 AI 决策：${original.summary}`,
      overrides: decisionId,
      createdAt: new Date(nowMs()).toISOString(),
    });
    writeDecisions([override, ...list, ...preserved]);
    return override;
  }

  // 只有人工偏好直接生效。拒稿和独立复盘都保留引用，置信度不能代替证据。
  function addStandingRule({ text, source = 'human', sourceNote = '', propose = false, confidence, rejectionId, hypothesisId, topic, days, basis, actor } = {}, systemSuggestion = false) {
    if (!textFields(text, sourceNote, rejectionId, hypothesisId, topic) || typeof propose !== 'boolean') throw evolutionError('请核对写作规则和来源');
    if ((days != null || basis) && !hypothesisId) throw evolutionError('策略范围需要关联假设');
    const body = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (body.length < 4) throw evolutionError('全局记忆至少写 4 个字，并写成可以对照正文检查的句子', 'INVALID_EVOLUTION');
    if (body.length > MAX_RULE_TEXT) throw evolutionError('一条全局记忆请控制在 200 字以内', 'INVALID_EVOLUTION');
    if (!RULE_SOURCES.has(source)) throw evolutionError('写作规则来源无效');
    const origin = source;
    if (propose && origin === 'human') throw evolutionError('提议请标明来自拒稿或连续出现的措辞', 'INVALID_EVOLUTION');
    const preserved = [];
    const rules = readStandingRules(preserved);
    const hit = rules.find(rule => overlapsText(body, rule.text));
    if (hit) {
      throw evolutionError(hit.status === 'disabled'
        ? '已有一条停用的相近记忆，在页面上重新启用即可'
        : '已经有一条相近的全局记忆', 'DUPLICATE_STANDING_RULE');
    }
    if (rules.length >= MAX_RULES) throw evolutionError(`全局记忆最多保留 ${MAX_RULES} 条`, 'INVALID_EVOLUTION');
    const rawConfidence = finiteNumber(confidence);
    const confidenceValue = rawConfidence == null
      ? (origin === 'human' ? 1 : 0.6)
      : Math.min(1, Math.max(0, rawConfidence));
    const rejected = origin === 'rejection' && rejectionId && getSubmission?.(String(rejectionId));
    if (rejectionId && !(rejected?.status === 'rejected' && rejected.reviewNote?.trim())) throw evolutionError('请核对拒稿记录和理由');
    const scope = origin === 'repeated' && hypothesisId && ruleScope(hypothesisId, days, basis);
    const hypothesis = scope?.hypothesis;
    if (hypothesisId && !hypothesis) throw evolutionError('请核对提议依据的假设');
    const track = topic ? hypothesis?.track.topics.find(t => t.topic === topic) : hypothesis?.track;
    if (topic && !track) throw evolutionError('假设没有该题材的对照');
    if (hypothesis && (actor === 'agent' || systemSuggestion)) {
      if (!track?.topic || !track.repeated || hypothesis.status === 'rejected' || hypothesis.cohortEvidence.operator?.startsWith('l')) {
        throw evolutionError('请先取得同题材两轮独立支持，并核对适用方向和反例');
      }
      const center = getMemory().decisionCenter;
      if (decisionHold(center,hypothesisId,track.topic)) throw evolutionError('该决策已暂停，请作者先复核');
      if (!center.items.some(i => i.canPropose && i.hypothesisId === hypothesisId && i.topic === track.topic
        && i.days === scope.days && i.basis === scope.basis && i.definition === track.definition)) {
        throw evolutionError('当前范围没有可提交的长期建议，请核对已有规则、撤回记录和最新复盘');
      }
    }
    const evidence = rejected?.status === 'rejected' && rejected.reviewNote?.trim()
      ? { rejectionId: rejected.id, reason: clipText(rejected.reviewNote, MAX_SOURCE_NOTE) }
      : hypothesis ? { hypothesisId, rounds: track.activeRounds, level: track.level, topic: track.topic, definition: track.definition, days: scope.days, basis: scope.basis } : null;
    propose = Boolean(propose || origin !== 'human');
    const status = propose ? 'proposed' : 'active';
    const now = new Date(nowMs()).toISOString();
    const rule = {
      id: randomUUID(),
      text: body,
      status,
      source: origin,
      sourceNote: String(sourceNote ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SOURCE_NOTE),
      confidence: confidenceValue,
      autoActive: false, evidence, topic: track?.topic || '', definition: track?.definition || '',
      days: scope?.days || null, basis: scope?.basis || '',
      promotedBy: propose ? 'agent' : 'human',
      promotedAt: propose ? null : now,
      decisionId: null,
      createdAt: now,
      updatedAt: now,
    };
    const next = [rule, ...rules];
    if (propose) {
      const decision = appendDecision({
        type: 'rule',
        action: 'proposed',
        actor: 'ai',
        target: { kind: 'rule', id: rule.id, label: body },
        summary: systemSuggestion ? `作者提交系统建议，等待确认。${body}` : `AI 提议全局记忆（置信 ${Math.round(confidenceValue * 100)}%，待确认）：${body}`,
        evidence: { source: origin, sourceNote: rule.sourceNote, confidence: confidenceValue, ...evidence, ...(systemSuggestion && {originator:'system'}) },
      });
      rule.decisionId = decision.id;
    }
    writeStandingRules(next, preserved);
    return rule;
  }

  /** actor 标识这次改动来自 human（UI）还是 agent（MCP），用于决策日志归因。 */
  function updateStandingRule(id, patch = {}, actor = 'human') {
    if (!textFields(patch.text, patch.topic, patch.basis)) throw evolutionError('请核对写作规则和适用范围');
    const preserved = [];
    const rules = readStandingRules(preserved);
    const index = rules.findIndex(rule => rule.id === id);
    if (index < 0) throw evolutionError('没有这条全局记忆', 'STANDING_RULE_NOT_FOUND');
    const current = rules[index];
    const next = { ...current, updatedAt: new Date(nowMs()).toISOString() };
    const rescope = patch.topic != null || patch.days != null || patch.basis != null;
    if (actor !== 'human' && (rescope || patch.preference != null || patch.status === 'active')) throw evolutionError('请作者确认适用题材或偏好');
    if (patch.preference != null && typeof patch.preference !== 'boolean') throw evolutionError('请明确是否设为作者偏好');
    if (patch.preference != null) next.preference = patch.preference;
    if (rescope) {
      if (!current.evidence?.hypothesisId || patch.preference) throw evolutionError('请选择有关联假设的数据策略');
      next.preference = false;
    }
    if (!next.preference && current.evidence?.hypothesisId && (rescope || patch.status === 'active' || patch.preference === false)) {
      const scope = ruleScope(current.evidence.hypothesisId, patch.days ?? current.days, patch.basis ?? current.basis);
      const h = scope.hypothesis;
      const topic = patch.topic ?? current.topic;
      if (!topic || !h || h.status === 'rejected' || !h.track.topics.some(row => row.topic === topic && row.repeated)) {
        throw evolutionError('请先核对假设，选择有独立样本重复支持的题材');
      }
      if (!patch.topic && current.definition !== h.track.definition) throw evolutionError('比较条件已改变，请重新确认题材');
      const confirmed = h.track.topics.find(row => row.topic === topic);
      Object.assign(next, { topic, definition: h.track.definition, days: scope.days, basis: scope.basis,
        evidence: { ...current.evidence, confirmed: { topic, definition: h.track.definition, days: scope.days, basis: scope.basis,
          at: next.updatedAt, rounds: confirmed.activeRounds } } });
    }
    if (patch.text != null) {
      const body = String(patch.text).replace(/\s+/g, ' ').trim();
      if (body.length < 4 || body.length > MAX_RULE_TEXT) throw evolutionError('全局记忆写成 4 到 200 字、可以对照正文检查的句子', 'INVALID_EVOLUTION');
      const hit = rules.find(rule => rule.id !== id && overlapsText(body, rule.text));
      if (hit) throw evolutionError('已经有一条相近的全局记忆', 'DUPLICATE_STANDING_RULE');
      next.text = body;
    }
    if (patch.status != null) {
      if (!RULE_STATUSES.has(patch.status) || patch.status === 'proposed') throw evolutionError('状态只能改成生效或停用', 'INVALID_EVOLUTION');
      next.status = patch.status;
      // 人工停用 AI 自动生效的规则 → 覆盖那条 AI 决策。
      if (patch.status === 'disabled' && current.status !== 'disabled') {
        markDecisionOverridden(current, actor);
        next.autoActive = false;
      }
    }
    // 重新启用、转换作者偏好或由作者修改旧自动规则后，AI 的原始提议只作历史记录。
    if (actor === 'human' && current.decisionId && next.status === 'active'
      && (current.status !== 'active' || (current.autoActive && (rescope || patch.preference != null || patch.text != null || patch.status === 'active')))) {
      next.autoActive = false;
      next.promotedBy = 'human';
      next.promotedAt = next.updatedAt;
      appendDecision({
        type: 'rule', action: 'confirmed', actor,
        target: { kind: 'rule', id: current.id, label: next.text },
        summary: `人工确认生效全局记忆：${next.text}`,
        evidence: { source: next.source, confidence: next.confidence },
      });
    }
    history.record('rule', [{ id, actor, previous: current, rule: next }]);
    rules[index] = next;
    writeStandingRules(rules, preserved);
    return next;
  }

  function deleteStandingRule(id, actor = 'human') {
    const preserved = [];
    const rules = readStandingRules(preserved);
    const target = rules.find(rule => rule.id === id);
    const next = rules.filter(rule => rule.id !== id);
    if (next.length === rules.length) throw evolutionError('没有这条全局记忆', 'STANDING_RULE_NOT_FOUND');
    writeStandingRules(next, preserved);
    markDecisionOverridden(target, actor);
    return { id, deleted: true };
  }

  function readFeatureOverrides(preserved, conflicts) {
    const { items } = readJson(featuresPath(), { items: [] }) ?? {};
    if (!Array.isArray(items)) throw evolutionError('无法识别文章特征，已保留原文件');
    return uniqueRecords(items, raw => ({ ...normalizeFeatureInput(raw), updatedAt: raw.updatedAt }), preserved, conflicts);
  }

  // 只在涉及无编号的旧标签或备注时查发表目录。不能因为当前窗口只有一篇同名文章就认定归属。
  function articleTitles(items, overrides) {
    const titles = new Map(), names = new Map();
    const remember = row => {
      const id = recordId(row), title = typeof row?.title === 'string' && row.title.trim();
      if (id && title) names.set(id, title);
    };
    for (const row of overrides) remember(row);
    for (const row of history.articleTitles()) remember(row);
    for (const row of readPublished()?.items ?? []) remember(row);
    const published = listPublishedTitles ? listPublishedTitles() : liveCards({ days: 90 });
    for (const row of published) remember(row);
    for (const row of items) remember(row);
    for (const [id, title] of names) titles.set(title, titles.has(title) ? null : id);
    return { titles, names };
  }

  function titleCatalog(existing, patches, preserved, live = []) {
    if (![...existing, ...patches, ...preserved].some(row => !recordId(row) && row?.title)) return null;
    return articleTitles(listPublished ? live : patches, existing);
  }

  function articleIdentity(row, catalog) {
    let id = recordId(row);
    if (!id && catalog) {
      const match = catalog.titles.get(row.title);
      if (match === null) throw evolutionError('同名文章无法区分，请按文章编号保存');
      id = match || '';
    }
    const title = catalog?.names.get(id);
    const alias = title && catalog.titles.get(title) === id ? `title:${title}` : '';
    return { id, title, alias, key: id ? `id:${id}` : articleKey(row) };
  }

  // 同一篇文章可能同时有按标题和按编号保存的记录。逐字段选择，人工优先，同来源时编号优先。
  function combineFeatures(primary, legacy) {
    if (!primary || !legacy) return primary || legacy;
    const result = { ...primary, sources: { ...primary.sources } };
    for (const key of FEATURE_DIMENSIONS) {
      if (legacy[key] && (!primary[key] || (legacy.sources[key] === 'manual' && primary.sources[key] === 'agent'))) {
        result[key] = legacy[key];
        result.sources[key] = legacy.sources[key];
      }
    }
    return result;
  }

  /** 手写/纠正结构化特征：按 id 或 title 合并，未传的维度保留已有值。 */
  function saveArticleFeatures(items, actor = 'manual') {
    if (!Array.isArray(items)) throw evolutionError('features 需要 items 数组', 'INVALID_EVOLUTION');
    const stamp = new Date(nowMs()).toISOString();
    const preserved = [];
    const keys = new Set();
    const existing = readFeatureOverrides(preserved, keys);
    const merged = new Map(existing.map(row => [articleKey(row), row]));
    const patches = items.map(raw => normalizeFeatureInput({ ...raw, sources: null }, actor));
    const catalog = titleCatalog(existing, patches, preserved);
    for (const [i, feature] of patches.entries()) {
      const raw = items[i];
      const { id, title, alias, key } = articleIdentity(feature, catalog);
      feature.id = id;
      if (keys.has(key) || keys.has(alias)) throw evolutionError('文章特征的编号或标题重复，请先核对冲突记录', 'DUPLICATE_FEATURE');
      keys.add(key);
      const current = combineFeatures(merged.get(key), merged.get(alias));
      if (alias) merged.delete(alias);
      if (!current) {
        merged.set(key, { ...feature, updatedAt: stamp });
        continue;
      }
      const next = { ...current, sources: { ...current.sources } };
      for (const key of FEATURE_DIMENSIONS) {
        if (actor === 'agent' && current.sources[key] === 'manual') continue;
        if (raw[key] === null) { next[key] = ''; delete next.sources[key]; }
        else if (feature[key]) { next[key] = feature[key]; next.sources[key] = actor; }
      }
      next.id = feature.id || current.id;
      next.title = title || feature.title || current.title;
      const confidence = finiteNumber(raw.confidence);
      if (confidence != null && actor !== 'agent') next.confidence = Math.min(1, Math.max(0, confidence));
      next.source = actor;
      next.updatedAt = stamp;
      merged.set(key, next);
    }
    const normalized = [...merged.values()].filter(item => FEATURE_DIMENSIONS.some(key => item[key]))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    writeJsonAtomic(featuresPath(), { items: [...normalized, ...preserved], updatedAt: stamp });
    notifyChange('features');
    return normalized;
  }

  /** 把近作条目合并成「条目 + 结构化特征」；note 解析为主，手写特征覆盖。 */
  function buildFeatures(items, drafts, skipped) {
    const overrides = readFeatureOverrides(skipped);
    const byId = new Map();
    const byTitle = new Map();
    const catalog = overrides.some(row => !row.id) ? articleTitles(items, overrides) : null;
    for (const feature of overrides) {
      if (feature.id) byId.set(feature.id, feature);
      else byTitle.set(feature.title, feature);
    }
    return (Array.isArray(items) ? items : []).map(item => {
      const parsed = parseNoteFeatures(item?.note);
      const draft = drafts.get(item.id);
      const stats = articleStats(item.title, draft?.article?.content);
      const sources = Object.fromEntries(FEATURE_DIMENSIONS.filter(key => parsed[key]).map(key => [key, 'note']));
      if (!parsed.titleStyle && item.title) {
        const inferred = canonicalTitleStyle(item.title);
        if (inferred && inferred !== '其他') {
          parsed.titleStyle = inferred;
          sources.titleStyle = 'title';
        }
      }
      if (stats.images != null && !parsed.visual) {
        parsed.visual = canonicalVisual(`${stats.images}张`);
        sources.visual = 'draft';
      }
      if (stats.emphasisCount != null && !parsed.emphasis) {
        parsed.emphasis = canonicalEmphasis(`${stats.emphasisCount}处`);
        sources.emphasis = 'draft';
      }
      const legacy = !item.id || catalog?.titles.get(item.title) === item.id ? byTitle.get(item.title) : null;
      const override = combineFeatures(byId.get(item.id), legacy);
      const merged = { ...parsed };
      if (override) {
        for (const key of FEATURE_DIMENSIONS) {
          if (override[key]) { merged[key] = override[key]; sources[key] = override.sources[key]; }
        }
      }
      const filled = FEATURE_DIMENSIONS.filter(key => isFilledValue(merged[key])).length;
      return {
        id: String(item?.id ?? '').trim(),
        title: String(item?.title ?? '').trim(),
        note: String(item?.note ?? '').trim(),
        inferred: parsed, sources, stats,
        overriddenFields: FEATURE_DIMENSIONS.filter(key => Boolean(override?.[key])),
        ...merged,
        confidence: override ? override.confidence : Math.round((filled / FEATURE_DIMENSIONS.length) * 100) / 100,
        source: override ? (Object.values(override.sources).includes('manual') ? 'manual' : 'agent')
          : !filled ? 'none' : item.note ? 'note' : 'extracted',
      };
    });
  }

  function buildMetricRows(items, drafts = new Map(), skipped) {
    const clock = nowMs();
    const features = buildFeatures(items, drafts, skipped);
    // 一次批量取回同一验证窗口的采集快照，避免每篇一次查询。
    let snapshotBatches = null;
    if (typeof listSnapshotsBatch === 'function') {
      const ids = features.map(feature => feature.id).filter(Boolean);
      if (ids.length) {
        try {
          snapshotBatches = listSnapshotsBatch(ids, { limit: 200, windows: snapshotWindows(items, clock) });
          if (!(snapshotBatches instanceof Map)) snapshotBatches = null;
        } catch {
          snapshotBatches = null;
        }
      }
    }
    return features.map((feature, index) => {
      const item = items[index] || {};
      const issues = {};
      const timed = feature.id && item.publishedAt && clock >= Date.parse(item.publishedAt) + 86400000;
      let snapshots = snapshotBatches?.get(feature.id);
      if (timed && !Array.isArray(snapshots) && typeof listSnapshots === 'function') {
        try { snapshots = listSnapshots(item.id, { limit: 200, windows: snapshotWindows([item], clock) }); }
        catch { snapshots = null; }
      }
      if (timed && !Array.isArray(snapshots) && (listSnapshots || listSnapshotsBatch)) {
        issues['24h'] = '读取快照失败';
        if (clock >= Date.parse(item.publishedAt) + 259200000) issues['72h'] = '读取快照失败';
      }
      const observations = {
        '24h': matchSnapshot(snapshots, item.publishedAt, '24h', clock, issues),
        '72h': matchSnapshot(snapshots, item.publishedAt, '72h', clock, issues),
      };
      const basis = observations['24h']?.precise ? '24h' : observations['72h']?.precise ? '72h'
        : !Object.keys(issues).length && readCount(item) != null && !observations['24h'] && !observations['72h'] ? 'total' : 'unknown';
      return {
        item, issues, snapshots: Array.isArray(snapshots) ? snapshots : [],
        features: feature,
        featureCount: FEATURE_DIMENSIONS.filter(key => isFilledValue(feature[key])).length,
        observations,
        due: { '24h': clock >= Date.parse(item.publishedAt) + 86400000, '72h': clock >= Date.parse(item.publishedAt) + 259200000 },
        metric: basis === 'total' ? readCount(item) : observations[basis]?.value ?? null,
        basis,
      };
    });
  }

  // 单条旧记录无法按新标准解释时，不让它参与推断；读改写时仍把原始记录保存在同一台账中。
  function readLedger(path, key, normalize, preserved) {
    const stored = readJson(path, { [key]: [] });
    if (!Array.isArray(stored?.[key])) throw evolutionError(`无法识别 ${key} 台账，已保留原文件`);
    return verifiedRows(stored[key], normalize, preserved);
  }

  function verifiedRows(rows, normalize, preserved, all = rows) {
    const counts = new Map();
    for (const row of all) {
      const id = recordId(row);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return rows.map(raw => {
      const id = recordId(raw);
      if (id && counts.get(id) === 1 && [raw.createdAt, raw.updatedAt].every(date => date == null
        || (typeof date === 'string' && Number.isFinite(Date.parse(date))))) {
        try { return { ...normalize(raw), createdAt: raw.createdAt ?? null, updatedAt: raw.updatedAt ?? null }; }
        catch { /* 保留无法按当前格式解释的原记录。 */ }
      }
      preserved?.push(raw);
      return null;
    }).filter(Boolean);
  }

  function readHypotheses(preserved) {
    return readLedger(hypothesesPath(), 'hypotheses', normalizeHypothesis, preserved);
  }

  const hypothesisKey = ({ dimension = 'topic', claim, text }) => `${dimension}:${compactComparable(claim ?? text)}`;

  function hypothesisId(raw, byClaim) {
    if (!raw || !textFields(raw.id, raw.claim, raw.text)) throw evolutionError('请核对假设编号和原文');
    if (recordId(raw)) return recordId(raw);
    if (!(raw.claim ?? raw.text)?.trim()) throw evolutionError('更新假设需要 id，或提供 dimension + claim');
    const matches = byClaim.get(hypothesisKey(raw));
    if (matches?.length > 1) throw evolutionError('已有多条同名假设，请按假设编号 id 更新');
    return matches?.[0].id;
  }

  /** 按 id 或同维度同 claim 合并；新条目补 createdAt，旧条目只更新状态与证据。 */
  function saveHypotheses(items) {
    if (!Array.isArray(items)) throw evolutionError('hypotheses 需要数组', 'INVALID_EVOLUTION');
    const preserved = [];
    const map = new Map(readHypotheses(preserved).map(hypothesis => [hypothesis.id, hypothesis]));
    const previous = new Map(map);
    // 所有改动都按本批开始时的台账定位，避免前一条改名改变后一条的指向。
    const byClaim = Map.groupBy(previous.values(), hypothesisKey);
    const stamp = new Date(nowMs()).toISOString();
    for (const raw of items) {
      const id = hypothesisId(raw, byClaim);
      const target = previous.get(id);
      if (id && !target) throw evolutionError('没有这条假设', 'HYPOTHESIS_NOT_FOUND');
      if (target && map.get(id) !== target) throw evolutionError('同一批中每条假设只能提交一次，请合并修改');
      if (!target) {
        const normalized = normalizeHypothesis(raw);
        map.set(normalized.id, { ...normalized, createdAt: stamp, updatedAt: stamp });
        continue;
      }
      const patch = {};
      for (const [key, value] of Object.entries(raw ?? {})) {
        if (value !== undefined) patch[key] = value;
      }
      const mergedRaw = { ...target, ...patch, id: target.id };
      if (raw?.text !== undefined && raw?.claim === undefined) mergedRaw.claim = raw.text;
      if ((patch.minLift == null || patch.minLift === '') && needsThresholdConfirmation(target, mergedRaw)) {
        throw evolutionError('比较方式已变化，请重新填写最小差异或允许偏差 minLift，允许填写 0');
      }
      const merged = normalizeHypothesis(mergedRaw);
      if (['dimension','claim','subject','reference','operator','minLift','metric','basis'].some(k => merged[k] !== target[k])) {
        // 改写判断不能顺带沿用旧结论。只有同时明确提交新状态和证据才保留这次判定。
        if (!HYPOTHESIS_STATUSES.has(patch.status) || !Array.isArray(patch.evidenceArticleIds) || !merged.evidenceArticleIds.length) merged.status = 'pending';
        if (!Array.isArray(patch.evidenceArticleIds)) merged.evidenceArticleIds = [];
        if (patch.confidence == null) merged.confidence = 0.5;
        if (patch.nextCheckAt == null) merged.nextCheckAt = null;
      }
      map.set(target.id, {
        ...merged,
        id: target.id,
        createdAt: target.createdAt || stamp,
        updatedAt: stamp,
      });
    }
    const next = [...map.values()].sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
    // 既有同名记录允许按编号独立维护，但不能通过新建或改名再引入冲突。
    for (const [key, rows] of Map.groupBy(next, hypothesisKey)) {
      if (rows.length > 1 && rows.some(h => !previous.has(h.id) || hypothesisKey(previous.get(h.id)) !== key)) {
        throw evolutionError('同一维度出现同名假设，请合并为一次提交或修改判断原文');
      }
    }
    history.record('hypothesis', next.filter(h => h !== previous.get(h.id)).map(h => ({ ...h, previous: previous.get(h.id) || null })));
    writeJsonAtomic(hypothesesPath(), { hypotheses: [...next, ...preserved], updatedAt: stamp });
    notifyChange('hypotheses');
    return next;
  }

  function deleteHypothesis(id) {
    const preserved = [];
    const list = readHypotheses(preserved);
    const next = list.filter(hypothesis => hypothesis.id !== id);
    if (next.length === list.length) throw evolutionError('没有这条假设', 'HYPOTHESIS_NOT_FOUND');
    history.record('hypothesis', [{ id, action: 'delete', previous: list.find(h => h.id === id) }]);
    writeJsonAtomic(hypothesesPath(), { hypotheses: [...next, ...preserved], updatedAt: new Date(nowMs()).toISOString() });
    notifyChange('hypotheses');
    return { id, deleted: true };
  }

  /* ---------- 写前预测台账 ---------- */

  function readPredictions() {
    const { predictions, archive = [] } = readJson(predictionsPath(), { predictions: [] }) ?? {};
    if (!Array.isArray(predictions) || !Array.isArray(archive)) throw evolutionError('无法识别预测台账或归档，已保留原文件');
    const all = [...predictions, ...archive], preserved = [], invalidArchive = [];
    const active = verifiedRows(predictions, normalizePrediction, preserved, all);
    const archived = verifiedRows(archive, raw => {
      if (!textFields(raw.archivedAt, raw.archiveReason) || !Number.isFinite(Date.parse(raw.archivedAt))
        || Date.parse(raw.archivedAt) < Date.parse(raw.createdAt)) throw evolutionError('归档日期或原因异常');
      // 不信任旧版归档缓存的投稿和评估字段，成绩统一来自冻结记录。
      return { ...normalizePrediction(raw), archivedAt: raw.archivedAt, archiveReason: raw.archiveReason ?? '' };
    }, invalidArchive, all);
    return { active, archived, archive, preserved, skippedArchive: invalidArchive.length,
      excluded: new Set([...preserved, ...invalidArchive].map(recordId)) };
  }

  // 新建时固定同口径中位数。旧记录只读取其原文中的基准，不拿今天的数据补写历史。
  function timedBaseline(basis, rows) {
    if (rows.some(row => row.issues[basis])) throw evolutionError('定时快照读取失败或读数冲突，无法自动登记基准，请重试或明确填写基准次数');
    const samples = rows.filter(row => row.observations[basis]?.precise).map(row => {
      const sample = row.observations[basis];
      return { id: row.item.id, reads: sample.value, capturedAt: sample.capturedAt, snapshotId: sample.snapshotId };
    });
    const baseline = samples.length >= MIN_COHORT_SIZE ? median(samples.map(s => s.reads), true) || null : null;
    return { baseline, samples };
  }

  function validPublication(p, submission, card) {
    const published = Date.parse(card?.publishedAt);
    return card?.id === p.targetArticleId && published <= nowMs() && published >= Date.parse(p.createdAt)
      && (!p.boundAt || (Date.parse(p.boundAt) >= published && Date.parse(p.boundAt) <= nowMs()))
      && (!submission || published >= Date.parse(submission.uploadedAt)
        || (p.verifiedUpload === submission.uploadedAt && uploadMinuteOverlap(card.publishedAt,submission.uploadedAt)
          && Date.parse(p.boundAt) >= Date.parse(submission.uploadedAt)));
  }

  // 同稿更正或解绑后不恢复旧关联。最后一条已绑定预测归档后仍保留投稿的发表归属，不再计入当前成绩。
  function currentBindings(active, archived, { byPrediction, conflicts }) {
    const latest = new Map();
    // 异常条件的解绑只针对该时点，不能当作对整篇投稿发表记录的撤销。
    const representsSubmission = p => p.hadBinding && (p.targetArticleId || !p.basis || !forecastIssue(p));
    for (const p of archived) {
      const submission = byPrediction.get(p.id);
      if (submission && representsSubmission(p)) latest.set(submission.id, p);
    }
    for (const p of active) if (representsSubmission(p)) latest.delete(byPrediction.get(p.id)?.id);
    return [...active, ...latest.values(), ...archived.filter(p => conflicts.has(p.id))];
  }

  // 旧绑定也要复核。只有同一投稿、同一发表记录且时间线成立时，才能用投稿正文推断特征。
  function checkBindings(predictions, tasks, { byPrediction, conflicts }, items, frozen) {
    const cards = new Map(items.map(item => [item.id, item]));
    const owners = new Map(), publications = new Map(), drafts = new Map();
    const byId = new Map(predictions.map(p => [p.id, p]));
    for (const s of tasks) for (const id of taskPredictions(s)) {
      const target = byId.get(id)?.targetArticleId;
      if (!target) continue;
      if (!owners.has(target)) owners.set(target, new Set());
      if (!publications.has(s.id)) publications.set(s.id, new Set());
      owners.get(target).add(s.id);
      publications.get(s.id).add(target);
    }
    for (const p of predictions) {
      const id = p.targetArticleId;
      const s = byPrediction.get(p.id);
      if (!id || conflicts.has(p.id)) continue;
      const pinned = frozen.get(JSON.stringify([p.id, id]));
      const due = Date.parse(pinned?.dueAt);
      const expected = due - parseInt(p.basis, 10) * 3600000;
      let card = cards.get(id);
      if (!card && pinned?.reliable && pinned.frozenAt && Number.isFinite(expected)) {
        card = { id, publishedAt: pinned.publishedAt || new Date(expected).toISOString() };
      }
      const reason = pinned?.invalidResult ? '冻结记录异常，无法核实首次读数。'
        : s && s.status !== 'uploaded' ? (s.status === 'rejected' ? '稿件已拒绝。' : '投稿尚未通过审核。')
        : s && owners.get(id)?.size > 1 ? '同一文章已关联多篇投稿。'
          : s && publications.get(s.id)?.size > 1 ? '同一投稿的预测关联了不同文章。'
            : !card ? '找不到已关联文章。'
              : !validPublication(p, s, card) ? '请核对发表记录与预测登记、上传时间。'
                : pinned && Date.parse(card.publishedAt) !== expected ? '发表时间与冻结记录不一致。' : '';
      if (reason) conflicts.set(p.id, reason);
      else if (s) drafts.set(id, s);
    }
    return { conflicts, drafts };
  }

  /** 按 id 或同维度同 claim 合并；状态明确改成 confirmed/missed 时补 resolvedAt。 */
  function savePredictions(items, actor = 'human') {
    if (!Array.isArray(items)) throw evolutionError('predictions 需要数组', 'INVALID_EVOLUTION');
    const { active, archive, archived, preserved } = readPredictions();
    const map = new Map(active.map(prediction => [prediction.id, prediction]));
    const original = new Map(map);
    const reasons = new Map();
    const submissionMap = submissionIndex(listSubmissions());
    const { byPrediction: index, conflicts } = submissionMap;
    let referenceRows;
    const stamp = new Date(nowMs()).toISOString();
    for (const raw of items) {
      const rawId = String(raw?.id ?? '').trim();
      let target = rawId ? map.get(rawId) : null;
      if (managedPredictionFields.some(key => raw?.[key] !== undefined && (!target || !isDeepStrictEqual(raw[key],target[key])))) {
        throw evolutionError('登记时间、基准来源、样本、目标次数、规则版本及绑定历史由系统保存，不能更改');
      }
      let normalized = null;
      if (!target) {
        // 显式带 id 说明是「更新已有预测」，找不到就是 404，而不是悄悄新建一条。
        if (rawId) throw evolutionError('没有这条预测', 'PREDICTION_NOT_FOUND');
        const claimText = String(raw?.claim ?? raw?.text ?? '').trim();
        if (!claimText) throw evolutionError('更新预测需要 id，或提供 dimension + claim', 'INVALID_EVOLUTION');
        normalized = normalizePrediction({ ...raw, baselineSamples: [], baselineSource: null, taskId: randomUUID() }, true);
        if (!raw.newRound) {
          const claim = compactComparable(normalized.claim);
          const matches = [...map.values()].filter(p => p.dimension === normalized.dimension && compactComparable(p.claim) === claim);
          if (matches.length > 1) throw evolutionError('同一判断已有多轮预测，请按预测编号 id 更新，另开一轮请指定 newRound');
          target = matches[0];
        }
      }
      // 每条更新都会替换 map 内的对象，也可能通过判断原文命中本批刚新增的预测。
      if (target && target !== original.get(target.id)) throw evolutionError('同一批中每条预测只能提交一次，请合并修改');
      if (!target) {
        if (normalized.basis && normalized.status !== 'pending' && !normalized.reason.trim()) {
          throw evolutionError('请填写初次人工判定的依据，写前登记可保留待验证');
        }
        if (normalized.basis && normalized.baselineReads == null && explicitBaseline(normalized.claim) == null && !normalized.targetArticleId) {
          if (!referenceRows) {
            const stats = {}, skipped = [];
            const cards = recentItems(readPublished(skipped), stats);
            if (stats.limitReached || stats.incomplete || (!listPublished && skipped.length)) {
              throw evolutionError('近作取样不完整，无法自动登记基准。请补齐数据或明确填写基准次数');
            }
            referenceRows = buildMetricRows(cards);
          }
          const { baseline, samples } = timedBaseline(normalized.basis, referenceRows);
          normalized.baselineReads = baseline;
          normalized.baselineSamples = baseline ? samples : [];
          if (normalized.baselineReads != null) normalized.baselineSource = 'registration';
        }
        map.set(normalized.id, {
          ...normalized,
          targetReads: normalized.ruleVersion === 2 ? targetReads(normalized) : null,
          resolvedAt: normalized.status === 'pending' ? null : stamp,
          createdAt: stamp,
          updatedAt: stamp,
        });
        continue;
      }
      const patch = {};
      for (const [key, value] of Object.entries(raw ?? {})) {
        if (value !== undefined) patch[key] = value;
      }
      const mergedRaw = { ...target, ...patch, id: target.id, taskId: target.taskId,
        baselineSamples: target.baselineSamples, baselineSource: target.baselineSource };
      if (raw?.text !== undefined && raw?.claim === undefined) mergedRaw.claim = raw.text;
      if (target.basis && target.status !== 'pending' && raw.targetArticleId !== undefined && raw.targetArticleId !== target.targetArticleId) {
        throw evolutionError('先将预测退回待验证再更改关联');
      }
      if (target.basis && mergedRaw.claim !== target.claim) throw evolutionError('已登记的预测内容不能更改，请另建预测');
      if (target.basis && ['operator','targetReads','ruleVersion'].some(k => mergedRaw[k] !== target[k])) throw evolutionError('已登记的比较符、目标或规则版本不能更改');
      if (!target.basis && (mergedRaw.basis || basisInClaim(mergedRaw.claim))) throw evolutionError('分组预测不能改为定时预测，请重新登记');
      if (!target.basis && mergedRaw.claim !== target.claim) {
        const issue = groupConditionIssue(mergedRaw);
        if (issue) throw evolutionError(issue);
      }
      Object.assign(mergedRaw, { boundAt: target.boundAt, hadBinding: target.hadBinding });
      if (raw.targetArticleId !== undefined) reasons.set(target.id, clipText(raw.reason, 240).trim());
      if (target.basis && raw.expectedLift !== undefined && finiteNumber(raw.expectedLift) !== target.expectedLift) throw evolutionError('已登记的预测幅度不能更改，请另建预测');
      if (target.basis && mergedRaw.basis !== target.basis) throw evolutionError('已登记的预测口径不能更改，请另建预测');
      if (target.basis && target.baselineReads == null && raw.baselineReads != null) throw evolutionError('登记时没有基准，不能事后补设目标');
      if (target.basis && mergedRaw.dimension !== target.dimension) throw evolutionError('已登记的预测维度不能更改');
      if (raw.baselineReads !== undefined && target.baselineReads != null && finiteNumber(raw.baselineReads) !== target.baselineReads) {
        throw evolutionError('已登记的预测基准不能更改，请另建预测');
      }
      if (target.baselineReads != null) {
        mergedRaw.baselineReads = target.baselineReads;
        mergedRaw.baselineSource = target.baselineSource;
      }
      const merged = normalizePrediction(mergedRaw);
      const changingStatus = merged.status !== target.status;
      // 补备注、重复提交相同状态不应擦掉原始依据，也不能把未知的历史判定时间写成今天。
      if (target.basis && !changingStatus && !merged.reason.trim()) merged.reason = target.reason;
      if (target.basis && changingStatus) {
        if (!clipText(raw.reason, 240).trim()) throw evolutionError('请填写本次改判或退回待验证的依据');
        const submission = index.get(target.id);
        if (merged.status !== 'pending' && submission && submission.status !== 'uploaded') {
          throw evolutionError('投稿尚未通过审核或已拒绝，不能标记命中或未中');
        }
        if (merged.status !== 'pending' && conflicts.has(target.id)) throw evolutionError(conflicts.get(target.id));
      }
      map.set(target.id, {
        ...target,
        ...merged,
        id: target.id,
        resolvedAt: merged.status === 'pending' ? null : changingStatus ? stamp : target.resolvedAt,
        createdAt: target.createdAt,
        updatedAt: stamp,
      });
    }
    const updates = [...map.values()].filter(p => p !== original.get(p.id));
    const shared = new Map(), sharedReasons = new Map();
    for (const p of updates) {
      const before = original.get(p.id);
      if (p.targetArticleId === (before?.targetArticleId ?? '')) continue;
      if (p.basis && forecastIssue(p)) {
        if (p.targetArticleId) throw evolutionError('预测条件无法核验，只能解除原有关联，不能新绑或改绑');
        continue;
      }
      if (p.targetArticleId && conflicts.has(p.id)) throw evolutionError(conflicts.get(p.id));
      const submission = index.get(p.id);
      if (submission) {
        if (shared.has(submission.id) && shared.get(submission.id) !== p.targetArticleId) throw evolutionError('同一投稿的预测需关联同一篇文章');
        shared.set(submission.id, p.targetArticleId);
        if (reasons.get(p.id)) sharedReasons.set(submission.id, reasons.get(p.id));
      }
    }
    for (const [id, p] of map) {
      const s = index.get(id);
      if (!s || !shared.has(s.id) || shared.get(s.id) === p.targetArticleId) continue;
      // 无法核验的旧时点只接受显式解除，不能随正常时点静默改绑、解绑或产生同稿多目标。
      if (p.basis && forecastIssue(p)) {
        if (p.targetArticleId && shared.get(s.id)) throw evolutionError('请先解除同稿异常预测的旧关联，再更正发表记录');
        continue;
      }
      if (p.status !== 'pending') throw evolutionError('同一投稿已有确认结果，请先退回待验证');
      map.set(id, { ...p, targetArticleId: shared.get(s.id), updatedAt: stamp });
    }
    // 同稿多个时点各有登记时间，须以整批同步后的结果逐条校验。旧稿之间的冲突不应阻塞其他稿件。
    const changedTargets = new Set();
    for (const p of map.values()) {
      const before = original.get(p.id);
      if ((before?.targetArticleId || '') === p.targetArticleId) continue;
      if ((before && before.status !== 'pending') || p.status !== 'pending') throw evolutionError('请先单独退回待验证再更改关联');
      const s = index.get(p.id);
      const reason = reasons.get(p.id) || (s && !forecastIssue(p) && sharedReasons.get(s.id)) || '';
      delete p.verifiedUpload;
      if (before?.hadBinding && !reason) throw evolutionError('请填写改绑或解除关联的原因');
      if (p.targetArticleId) {
        if (!before || !p.basis) throw evolutionError('请先登记单篇预测，再核对发表记录');
        if (s && s.status !== 'uploaded') throw evolutionError('投稿尚未入草稿或已拒绝，不能绑定发表记录');
        const card = getPublished ? liveItem(getPublished(p.targetArticleId)) : recentItems(readPublished()).find(row => row.id === p.targetArticleId);
        if (s && uploadMinuteOverlap(card?.publishedAt,s.uploadedAt)) {
          if (actor !== 'human' || !reason) throw evolutionError('发表时间仅精确到分钟，请作者在页面核实上传顺序并填写依据');
          p.verifiedUpload = s.uploadedAt;
        }
        if (!validPublication({ ...p, boundAt: stamp }, s, card)) throw evolutionError('请核对发表记录与预测登记、上传时间');
        if (s) changedTargets.add(p.targetArticleId);
      }
      p.hadBinding = true;
      p.boundAt = p.targetArticleId ? stamp : null;
      p.reason = reason;
    }
    const owners = new Map();
    for (const p of currentBindings([...map.values()], archived, submissionMap)) {
      if (changedTargets.has(p.targetArticleId) && conflicts.has(p.id)) throw evolutionError(conflicts.get(p.id));
      const s = index.get(p.id);
      if (!s || !changedTargets.has(p.targetArticleId)) continue;
      if (owners.has(p.targetArticleId) && owners.get(p.targetArticleId) !== s.id) throw evolutionError('文章已关联另一篇投稿，请核对');
      owners.set(p.targetArticleId, s.id);
    }
    const next = [...map.values()].sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
    // 上一次采集后刚越过冻结时刻时，也要先结算旧关联，再执行更正。
    if (next.some(p => original.get(p.id)?.targetArticleId && original.get(p.id).targetArticleId !== p.targetArticleId)) getMemory();
    history.record('prediction', next.filter(p => p !== original.get(p.id)).map(p => {
      const before = original.get(p.id);
      const changed = !before || p.status !== before.status || p.targetArticleId !== before.targetArticleId || p.reason !== before.reason;
      return { id: p.id, actor, status: p.status, previousStatus: before?.status ?? null, boundAt: p.boundAt,
        targetArticleId: p.targetArticleId, previous: before?.targetArticleId || null, reason: changed ? p.reason : '' };
    }));
    writeJsonAtomic(predictionsPath(), { predictions: [...next, ...preserved], archive, updatedAt: stamp });
    if (updates.some(p => p.targetArticleId)) getMemory();
    notifyChange('predictions');
    return next;
  }

  function deletePrediction(id, reason) {
    const { active: list, archive, preserved } = readPredictions();
    const next = list.filter(prediction => prediction.id !== id);
    if (next.length === list.length) throw evolutionError('没有这条预测', 'PREDICTION_NOT_FOUND');
    const p = list.find(row => row.id === id);
    if (!textFields(reason)) throw evolutionError('请填写归档预测的原因');
    const archiveReason = clipText(reason, 240).trim();
    if (p.basis && !archiveReason) throw evolutionError('请填写归档预测的原因');
    const stamp = new Date(nowMs()).toISOString();
    if (p.targetArticleId) getMemory();
    archive.push({ ...p, archivedAt: stamp, archiveReason });
    history.record('prediction', [{ id, actor: 'human', action: 'archive', previous: p.targetArticleId, targetArticleId: null, status: p.status, reason: archiveReason }]);
    writeJsonAtomic(predictionsPath(), { predictions: [...next, ...preserved], archive, updatedAt: stamp });
    notifyChange('predictions');
    return { id, deleted: true };
  }

  function resolvePrediction(id, status, reason) {
    if (!PREDICTION_STATUSES.has(status)) throw evolutionError('预测状态只能是 pending / confirmed / missed', 'INVALID_EVOLUTION');
    return savePredictions([{ id, status, reason }]).find(prediction => prediction.id === id) || null;
  }

  function collectSample({ days, basis } = {}) {
    const skippedPublished = [], recentStats = {};
    const diskPublished = readPublished(skippedPublished);
    const recent = recentItems(diskPublished, recentStats);
    const published = withLiveRefresh(diskPublished, recent, recentStats);
    const items = published?.items ?? [];
    const { active: savedPredictions, archived: archivedPredictions, excluded, skippedArchive, preserved } = readPredictions();
    const tasks = listSubmissions();
    const index = submissionIndex(tasks);
    const submissionConflicts = new Set(index.conflicts.keys());
    const bindings = currentBindings(savedPredictions, archivedPredictions, index);
    const submissions = index.byPrediction;
    const savedDays = published?.windowDays || DEFAULT_LIVE_DAYS;
    const requested = [7, 30, 90].includes(Number(days)) ? Number(days) : savedDays;
    const validationDays = listPublished ? requested : Math.min(requested, savedDays);
    const stats = !listPublished || validationDays === savedDays ? recentStats : {};
    let sampleItems = recent.length === items.length ? items : recent;
    if (listPublished && validationDays !== savedDays) {
      sampleItems = attachNotes(liveCards({ days: validationDays }, stats), recent);
    }
    if (!listPublished && validationDays < savedDays) {
      sampleItems = offlineItems(items, validationDays);
    }
    // 单篇预测可能跨过近作时间窗。补取指定文章，不让它们混入本轮基准。
    const recentIds = new Set(items.map(item => item.id));
    const extras = [];
    for (const item of sampleItems) {
      if (!recentIds.has(item.id)) extras.push(item);
      recentIds.add(item.id);
    }
    if (getPublished) {
      for (const id of new Set(bindings.map(item => item.targetArticleId).filter(Boolean))) {
        if (recentIds.has(id)) continue;
        const article = liveItem(getPublished(id), history.articles([id]).get(id)?.note);
        if (article?.id === id) extras.push(article);
      }
    }
    const allItems = [...items, ...extras];
    const frozen = history.results([...archivedPredictions, ...savedPredictions]);
    const { conflicts, drafts } = checkBindings(bindings, tasks, index, allItems, frozen);
    const skippedFeatures = [];
    const allRows = buildMetricRows(allItems, drafts, skippedFeatures);
    const rows = allRows.slice(0, items.length);
    const observations = new Map(allRows.map(row => [row.item.id, row]));
    const sampleRows = sampleItems === items ? rows : listPublished ? sampleItems.map(item => observations.get(item.id)).filter(Boolean)
      : rows.filter(row => sampleItems.includes(row.item));
    const limitReached = Boolean(stats.limitReached);
    const truncated = Boolean(requested > validationDays || limitReached || stats.incomplete || (!listPublished && skippedPublished.length));
    const cohorts = buildCohortReport(sampleRows, basis, { days: validationDays, requestedDays: requested, limitReached, truncated });
    return { diskPublished, published, items, savedPredictions, submissions, tasks, rows, observations, sampleRows, cohorts, conflicts, submissionConflicts, drafts, frozen,
      archivedPredictions, archivedBindings: bindings.filter(p => p.archivedAt), excluded, skippedArchive, skipped: preserved.length, skippedFeatures: skippedFeatures.length,
      skippedPublished: skippedPublished.length + Math.max(stats.skipped || 0, recentStats.skipped || 0) };
  }

  function evaluateHypotheses({ cohorts, sampleRows }, reviews, definitions = readHypotheses()) {
    const reports = new Map([[cohorts.basis, cohorts]]);
    const hypotheses = definitions.map(hypothesis => {
      const window = hypothesis.basis || basisInClaim(hypothesis.claim) || cohorts.basis;
      if (!reports.has(window)) reports.set(window, buildCohortReport(sampleRows, window, cohorts));
      const report = reports.get(window);
      const ev = assessGroup(hypothesis, report);
      const track = evidenceTrack(hypothesis, ev, reviews, nowMs());
      if (ev.blocker === 'rounds' && track.repeated && ev.roundVerdict === 'supported') {
        ev.suggestedStatus = 'supported';
        ev.reason = '已有独立样本重复支持，请核对当前适用范围。';
      }
      return { ...hypothesis, track, cohortEvidence: ev };
    });
    return { reports, hypotheses };
  }

  function ruleScope(id, days, basis) {
    validateScope(days, basis);
    const h = readHypotheses().find(row => row.id === id);
    if (!h) throw evolutionError('请核对提议依据的假设');
    const fixed = h.basis || basisInClaim(h.claim);
    if (fixed && basis && fixed !== basis) throw evolutionError('策略时点与假设不一致');
    const sample = collectSample({ days: Number(days) || 7, basis: fixed || basis });
    if (sample.cohorts.days !== (Number(days) || 7)) throw evolutionError('当前数据无法覆盖策略指定的天数');
    if (sample.cohorts.truncated) throw evolutionError('取样不完整，请在覆盖全部文章的范围内确认策略');
    if (!['24h','72h'].includes(sample.cohorts.basis)) throw evolutionError('请为策略指定 24h 或 72h，累计阅读不能验证定时策略');
    const [hypothesis] = evaluateHypotheses(sample, history.reviews(), [h]).hypotheses;
    return { hypothesis, days: sample.cohorts.days, basis: hypothesis.cohortEvidence.basis };
  }

  function analysisContext(markdown, reviews) {
    const digest = analysisDigest(markdown);
    let context;
    try { context = readJson(contextPath(), undefined); }
    catch (err) { if (!(err instanceof SyntaxError)) throw err; context = null; }
    // 同一段正文可能在不同窗口重复保存，已有编号时只认对应版本。
    const matching = reviews.filter(r => r.digest === digest);
    const saved = context?.reviewId != null ? matching.find(r => r.id === context.reviewId) : matching.length === 1 ? matching[0] : null;
    if (saved && !saved.invalid && saved.snapshot) {
      const intact = context?.digest === digest && context.reviewId === saved.id && validSnapshotHeader(context.snapshot)
        && ['basis','days','requestedDays','truncated','incompleteList','count','baseline','fingerprint','source','at'].every(key => saved.snapshot[key] === context.snapshot[key])
        && isDeepStrictEqual(saved.snapshot.incompleteBases, context.snapshot.incompleteBases)
        && ['24h','72h','total'].every(key => saved.snapshot.fingerprints?.[key] === context.snapshot.fingerprints?.[key]);
      return { snapshot: saved.snapshot, skipped: Number(!intact) };
    }
    if (!matching.length && context?.reviewId == null && context?.digest === digest && validSnapshotHeader(context.snapshot)) {
      return { snapshot: context.snapshot, skipped: 0 };
    }
    return { snapshot: null, skipped: Number(context !== undefined || matching.length > 0) };
  }

  function getMemory(options = {}, sample = collectSample(options), sync = null) {
    const { topic = '' } = options;
    const { diskPublished, published, items, savedPredictions, submissions, rows, observations, cohorts } = sample;
    const latestAnalysis = readText(analysisPath(), '');
    const reviews = history.reviews();
    const context = analysisContext(latestAnalysis, reviews);
    const skipped = [];
    const definitions = readHypotheses(skipped);
    const { reports, hypotheses } = evaluateHypotheses(sample, reviews, definitions);
    const samplesByBasis = Object.fromEntries([...reports].map(([key, report]) => [key, report.samples]));
    // 已删除的假设也可能用到另一个时点。只为对照旧复盘补取，不把无关时点带进下一次保存。
    const comparisonSamples = { ...samplesByBasis };
    for (const key of Object.keys(context.snapshot?.fingerprints ?? {})) {
      comparisonSamples[key] ??= buildCohortReport(sample.sampleRows, key, cohorts).samples;
    }
    // 查看范围不会改写作者确认的策略。按天数复用取样，每种时点只计算一次。
    const samples = new Map([[cohorts.requestedDays, sample]]);
    const scopes = new Map(cohorts.requestedDays === cohorts.days ? [[`${cohorts.days}/${cohorts.basis}`, hypotheses]] : []);
    const skippedRules = [];
    const standingRules = readStandingRules(skippedRules).map(rule => {
      if (rule.preference || !rule.evidence?.hypothesisId || ![7,30,90].includes(rule.days) || !['24h','72h'].includes(rule.basis)) {
        return effectiveRule(rule, hypotheses, topic);
      }
      const key = `${rule.days}/${rule.basis}`;
      if (!scopes.has(key)) {
        if (!samples.has(rule.days)) samples.set(rule.days, collectSample(rule));
        const scoped = samples.get(rule.days);
        if (scoped.cohorts.days !== rule.days) return { ...effectiveRule(rule, hypotheses, topic), applicable: false, needsReview: true,
          status: rule.status === 'active' ? 'review' : rule.status, currentEvidence: null, reviewReason: '当前数据无法覆盖策略指定的天数' };
        const report = scoped.cohorts.basis === rule.basis ? scoped.cohorts : buildCohortReport(scoped.sampleRows, rule.basis, scoped.cohorts);
        scopes.set(key, evaluateHypotheses({ ...scoped, cohorts: report }, reviews, definitions).hypotheses);
      }
      return effectiveRule(rule, scopes.get(key), topic);
    });
    let frozen = sample.frozen;
    const predictions = savedPredictions.map(prediction => {
      const submission = describeSubmission(submissions.get(prediction.id), items, prediction);
      const key = JSON.stringify([prediction.id, prediction.targetArticleId]);
      const saved = frozen.get(key);
      const evaluation = { ...(saved ?? assessPrediction(prediction, cohorts, observations, nowMs())) };
      const row = observations.get(prediction.targetArticleId);
      const conditionIssue = prediction.basis && forecastIssue(prediction);
      const target = row?.item;
      const dueAt = target && prediction.basis ? Date.parse(target.publishedAt) + parseInt(prediction.basis, 10) * 3600000 : NaN;
      evaluation.due = nowMs() >= (Date.parse(evaluation.dueAt) || dueAt);
      if (sample.conflicts.has(prediction.id)) {
        evaluation.invalidBinding = true;
        if (sample.submissionConflicts.has(prediction.id)) evaluation.submissionConflict = true;
        evaluation.reliable = false;
        evaluation.suggestedStatus = 'pending';
        evaluation.reason = `${sample.conflicts.get(prediction.id)}不计入当前成绩。`;
      } else if (submission && submission.status !== 'uploaded') {
        evaluation.reliable = false;
        evaluation.suggestedStatus = 'pending';
        evaluation.reason = submission.status === 'rejected' ? '稿件已拒绝，不计入预测结果。' : '投稿尚未通过审核。';
      } else if (!conditionIssue && evaluation.dueAt && hasObservationConflict(row, prediction.basis, saved, nowMs())) {
        evaluation.observationConflict = true;
        evaluation.reliable = false;
        evaluation.suggestedStatus = 'pending';
        if (saved) evaluation.reason = `${prediction.basis} 观测记录有冲突，暂停计分。核对读数和实测时间后自动复核，原始月报保留。`;
      }
      if (conditionIssue) {
        evaluation.blocker = 'condition';
        evaluation.reliable = false;
        evaluation.suggestedStatus = 'pending';
        const otherIssue = evaluation.invalidBinding || (submission && submission.status !== 'uploaded');
        evaluation.reason = otherIssue ? `${evaluation.reason}${conditionIssue}` : conditionIssue;
      }
      return { ...prediction, submission, evaluation };
    });
    if (history.pinResults(predictions)) sample.frozen = frozen = history.results([...sample.archivedPredictions, ...savedPredictions]);
    const first = new Map();
    for (const [key, result] of frozen) {
      const [id] = JSON.parse(key);
      if (!first.has(id) && !sample.excluded.has(id)) first.set(id, result);
    }
    for (const p of predictions) {
      p.originalResult = first.get(p.id) || null;
      const result = frozen.get(JSON.stringify([p.id, p.targetArticleId]));
      if (result && p.evaluation.reliable) p.evaluation = { ...result, due: true,
        boundAt: p.boundAt, binding: !p.boundAt ? 'unknown' : Date.parse(p.boundAt) >= Date.parse(result.dueAt) ? 'late' : 'before' };
      p.evaluation.provisional = Boolean(p.basis && p.evaluation.reliable && !p.evaluation.frozenAt);
    }
    const archivedPredictions = sample.archivedPredictions.map(p => ({ ...p, originalResult: first.get(p.id) || null }));
    // 全部归档保留原时点以核对投稿映射，只有仍代表当前发表归属的记录携带文章编号。
    const owners = new Set(sample.archivedBindings.map(p => p.id));
    const archivedLinks = sample.archivedPredictions.map(p => ({ id: p.id, basis: p.basis, archivedAt:p.archivedAt,
      targetArticleId: owners.has(p.id) ? p.targetArticleId : '', evaluation: { invalidBinding: sample.conflicts.has(p.id) } }));
    const outcomes = submissionOutcomes(hypotheses, sample.tasks, [...predictions, ...archivedLinks], observations, LABELS, topic);
    const skippedDecisions = [];
    const rulesById = new Map(standingRules.map(rule => [rule.id, rule]));
    const decisions = readDecisions(skippedDecisions).map(decision => ({ ...decision,
      canOverride: canOverride(decision, rulesById.get(decision.target.id)) }));
    const evolutionLog = readEvolutionLog();
    // 决策沿用最近有效复盘的范围。读者切换筛选条件不应改动决策、改变采用版本或撤销已有执行。
    const saved = reviews.find(r => !r.invalid && r.snapshot)?.snapshot;
    const days = saved?.days || published?.windowDays || DEFAULT_LIVE_DAYS;
    const basis = ['24h','72h'].includes(saved?.basis) ? saved.basis : undefined;
    const scoped = samples.get(days) || collectSample({ days, basis });
    const report = (basis ? scoped.cohorts.basis === basis : scoped === sample && !options.basis) ? scoped.cohorts
      : buildCohortReport(scoped.sampleRows,basis,scoped.cohorts);
    const evaluated = report === cohorts ? { reports,hypotheses } : evaluateHypotheses({ ...scoped,cohorts:report },reviews,definitions);
    const derived = deriveDecisions({ cohorts:report, samplesByBasis:Object.fromEntries([...evaluated.reports].map(([k,v]) => [k,v.samples])),
      features:new Map(scoped.sampleRows.map(r=>[r.item.id,r.features])), standingRules, hypotheses:evaluated.hypotheses, predictions, archivedPredictions },
    { reviews, submissions:sample.tasks, logs:parsedEvolutionLog(evolutionLog).reverse(), now:nowMs() });
    const center = decisionCenter(derived.filter(i => !i.proposal || (!standingRules.some(r => overlapsText(i.proposal,r.text))
      && !decisions.some(d => d.overridden && d.evidence?.hypothesisId===i.hypothesisId && d.evidence.topic===i.topic && d.evidence.definition===i.definition))),
      { history, sync, now:nowMs(), submissions:sample.tasks, predictions:[...predictions,...archivedLinks], observations, labels:LABELS, cohorts:report });
    for (const rule of standingRules) {
      if (rule.kind !== 'strategy' || rule.decisionStatus !== 'active' || rule.needsReview) continue;
      const hold = decisionHold(center,rule.evidence.hypothesisId,rule.topic);
      if (hold) Object.assign(rule,{ status:'review', applicable:false, needsReview:true,
        reviewReason:hold.blocked || `决策已暂停。${hold.control.reason}` });
    }
    const advice = writingAdvice(hypotheses, outcomes, standingRules, topic, (id,scope) => decisionHold(center,id,scope));
    advice.decisions = decisionBrief(center,topic);
    return {
      ...(options.editorial && { editorial:{
        ...editorialHistory(sample.tasks,predictions,observations),
        interests:readerInterests(cohorts.samples,nowMs()),
        samples:cohorts.samples.map(({id,title,publishedAt,reads,tags}) => ({id,title,publishedAt,reads,topic:tags.topic})),
        incomplete:cohorts.truncated,
      } }),
      skippedRecords: { predictions: sample.skipped, hypotheses: skipped.length, rules: skippedRules.length, archive: sample.skippedArchive,
        decisions: skippedDecisions.length + center.skipped, features: sample.skippedFeatures, published: sample.skippedPublished, context: context.skipped,
        results: [...frozen.values()].filter(r => r.invalidResult).length, reviews: reviews.filter(r => r.invalid || r.invalidEvidence).length },
      path: 'DATA_DIR/article-evolution',
      publishedRecent: published,
      standingRules,
      latestAnalysis,
      reviewComparison: reviewComparison(latestAnalysis, context.snapshot, cohorts, comparisonSamples),
      evolutionLog,
      evolutionLogLimit: MAX_LOG_ENTRIES,
      features: rows.map(row => ({ ...row.features, observations: row.observations, issues: row.issues })),
      samplesByBasis,
      reviews: reviews.map(({ id, createdAt, snapshot, invalid, invalidEvidence }) => ({ id, createdAt, snapshot, invalid, invalidEvidence })),
      advice,
      cohorts,
      hypotheses,
      aiSuggestions: buildAiSuggestions(hypotheses),
      predictions,
      archivedPredictions,
      predictionSummary: buildPredictionSummary(predictions, archivedPredictions, first),
      decisions,
      decisionCenter:center,
      updatedAt: {
        publishedRecent: published?.liveRefreshedAt ?? published?.syncedAt ?? diskPublished?.syncedAt ?? null,
        standingRules: fileMtimeIso(rulesPath()),
        latestAnalysis: fileMtimeIso(analysisPath()),
        evolutionLog: fileMtimeIso(logPath()),
        features: fileMtimeIso(featuresPath()),
        hypotheses: fileMtimeIso(hypothesesPath()),
        predictions: fileMtimeIso(predictionsPath()),
        decisions: fileMtimeIso(decisionsPath()),
      },
    };
  }

  function articleProfile(id) {
    const stored = history.articles([id]).get(id);
    const recent = readPublished()?.items.find(row => row.id === id);
    const live = liveItem(getPublished?.(id), recent?.note ?? stored?.note);
    const article = live?.id === id ? live : recent ?? stored;
    if (!article) return null;
    const sample = collectSample();
    const memory = getMemory({}, sample);
    const predictions = memory.predictions.filter(p => p.targetArticleId === id);
    const row = sample.observations.get(id) ?? buildMetricRows([article], sample.drafts)[0];
    return { article, features: row.features, observations: row.observations, issues: row.issues, predictions, reviews: history.articleReviews(id) };
  }

  /** 从「AI 决策」页一键撤回：按决策类型执行对应的回退动作，并把原决策标为已覆盖。 */
  function overrideDecision(decisionId, actor = 'human') {
    const decision = readDecisions().find(item => item.id === decisionId);
    if (!decision) throw evolutionError('没有这条 AI 决策', 'DECISION_NOT_FOUND');
    const rule = readStandingRules().find(item => item.id === decision.target.id);
    if (actor !== 'human' || !canOverride(decision, rule)) {
      throw evolutionError('该决定已处理或关联规则已变化，无法撤回。请刷新后在全局记忆中核对。', 'DECISION_NOT_REVERSIBLE');
    }
    if (decision.action === 'auto_active') updateStandingRule(rule.id, { status: 'disabled' }, actor);
    else deleteStandingRule(rule.id, actor);
    return { id: decisionId, overridden: true, memory: getMemory({},undefined,{trigger:'override'}) };
  }

  function actOnDecision(decisionId, input = {}) {
    const before = getMemory({},undefined,{trigger:'recheck'}).decisionCenter.items;
    const choices = validateChoices([{...input,decisionId}],before,'human');
    let rule;
    if (choices[0].action === 'propose') {
      const item = before.find(i => i.id === decisionId);
      rule = addStandingRule({ text:item.proposal, source:'repeated', propose:true, sourceNote:`作者提交系统建议。${choices[0].reason}`,
        hypothesisId:item.hypothesisId, topic:item.topic, days:item.days, basis:item.basis },true);
    }
    const memory = getMemory({},undefined,{ trigger:'reviewDecision', actor:'human', choices, ruleId:rule?.id });
    notifyChange('decisions');
    return { memory,rule };
  }

  function syncDecisions(trigger) {
    const center = getMemory({},undefined,{trigger}).decisionCenter;
    if (center.generated) notifyChange('decisions');
    return center;
  }

  function persistPublished(existing, items, preserved, options) {
    // 自动采集也可能重新带回异常行的编号。保留原文，避免追加第二行后每次刷新重复膨胀。
    if (preserved.length) {
      const reserved = new Set(preserved.map(articleKey));
      items = items.filter(item => !reserved.has(articleKey(item)));
    }
    const payload = snapshotFromItems(items, { ...options, truncated: Boolean(preserved.length || options.truncated || items.length > MAX_ITEMS),
      liveRefreshedAt: new Date(nowMs()).toISOString() });
    // 落库保留完整样本的备注，JSON 中只展示最近 50 篇，另附无法识别的原始行。
    history.saveArticles([...existing, ...items]);
    writeJsonAtomic(publishedPath(), { ...payload, items: [...payload.items, ...preserved] });
    rememberLiveRefresh(payload.items, payload.liveRefreshedAt);
    notifyChange('publishedRecent');
    return payload;
  }

  function savePublishedRecent(input = {}) {
    if (!input || !textFields(input.source, input.syncedAt) || (input.items != null && !Array.isArray(input.items))
      || (input.fromLive != null && typeof input.fromLive !== 'boolean')) throw evolutionError('请核对近作 items 和 fromLive');
    const hasItems = Array.isArray(input.items);
    const fromLive = Boolean(input.fromLive) || !hasItems || input.items.length === 0;
    if (!hasItems && !input.fromLive) {
      throw evolutionError('published-recent 需要 items 数组，或传 fromLive=true 由本机最近文章生成', 'INVALID_EVOLUTION');
    }
    const preserved = [];
    const keys = new Set();
    const previous = readPublished(preserved, keys);
    const existing = previous?.items ?? [];
    const days = clampDays(input.days ?? (!listPublished ? previous?.windowDays : null));
    const stats = { limitReached: !listPublished && previous?.limitReached,
      incomplete: !listPublished && Boolean(previous?.truncated || (previous && days > previous.windowDays)) };
    const live = listPublished ? liveCards({ days }, stats) : [];
    const patches = (input.items ?? []).map(normalizeItem);
    const catalog = titleCatalog(existing, patches, preserved, live);
    const liveIds = new Set(live.map(item => item.id));
    const byKey = new Map(existing.map(item => [articleKey(item), item]));
    const incoming = patches.map((row, index) => {
      const { id, key, alias } = articleIdentity(row, catalog);
      if (keys.has(key) || keys.has(alias)) throw evolutionError('近作编号或标题重复，请先核对冲突记录');
      if (listPublished && !row.id && !liveIds.has(id) && input.items[index].note != null) {
        throw evolutionError('当前近作中没有找到这个标题，请核对时间范围和文章编号');
      }
      keys.add(key);
      if (alias) keys.add(alias);
      const prior = byKey.get(key) ?? byKey.get(alias);
      return !listPublished && prior ? normalizeItem({ ...prior, ...input.items[index], id }) : { ...row, id };
    });
    // 只提交指标时保留旧备注，显式传空字符串仍可清空。
    const notes = [...existing, ...incoming.filter((_, i) => input.items[i].note != null)];
    const items = listPublished ? attachNotes(live, notes, catalog)
      : fromLive ? [] : attachNotes(offlineItems([...incoming, ...existing.filter(row => !keys.has(articleKey(row)))], days), notes, catalog);
    if (fromLive && !items.length) throw evolutionError(`本机最近 ${days} 天暂无已发表文章，无法从 live 生成近作快照`);
    return persistPublished(existing, items, preserved, { days, syncedAt: input.syncedAt, limitReached: stats.limitReached, truncated: stats.limitReached || stats.incomplete,
      source: input.source ?? (fromLive ? `live:listWechatArticles pageType=published sort=published days=${days}` : 'wechat_list_articles') });
  }

  /** 采集完成后调用：用本机最近 days 天的文章覆盖近作快照，保留已有 note，并重算对照基准。 */
  function refreshPublishedFromLive({ days = DEFAULT_LIVE_DAYS } = {}) {
    const windowDays = clampDays(days);
    const preserved = [];
    const existing = readPublished(preserved)?.items ?? [];
    const stats = {};
    const items = attachNotes(liveCards({ days: windowDays }, stats), existing);
    if (!items.length) { syncDecisions('collection'); return null; }
    const payload = persistPublished(existing, items, preserved, { days: windowDays, limitReached: stats.limitReached, truncated: stats.limitReached || stats.incomplete, source: 'live:after-collect' });
    getMemory({},undefined,{trigger:'collection'});
    return payload;
  }

  function validateScope(days, basis) {
    if (days != null && ![7,30,90,'7','30','90'].includes(days)) throw evolutionError('验证天数只能为 7、30 或 90 天');
    if (basis != null && !['','24h','72h'].includes(basis)) throw evolutionError('验证时点只能为 24h 或 72h');
  }

  function validateAnalysis(markdown, points, apply, days, basis) {
    validateScope(days, basis);
    if (typeof markdown !== 'string' || !textFields(apply)) throw evolutionError('复盘正文和应用说明需要文本');
    if (points != null && (!Array.isArray(points) || points.length > 3 || points.some(p => typeof p !== 'string'))) {
      throw evolutionError('points 需要 0 到 3 条措辞观察');
    }
  }

  function saveLatestAnalysis(markdown, { points = [], apply = '', newReview = false, days, basis, requireReview = false } = {}, sample) {
    validateAnalysis(markdown, points, apply, days, basis);
    const text = clipText(markdown, MAX_ANALYSIS).trim();
    if (!text) throw evolutionError('latest-analysis 不能为空', 'INVALID_EVOLUTION');
    if (requireReview) reviewedHypotheses([]);
    const existing = readText(analysisPath(), '');
    const memory = getMemory({ days, basis }, sample);
    if (existing.trim() && !memory.reviews.length) {
      history.saveReview({ markdown: existing, digest: analysisDigest(existing), snapshot: memory.reviewComparison?.previous ?? null,
        created: fileMtimeIso(analysisPath()), samples: [], evidence: [] });
    }
    // 明确选择范围即保存本次取样，完全相同的重试由历史库去重。旧客户端仅重传正文时不刷新原始基准。
    if (existing.trim() !== text || newReview || days != null || basis != null) {
      const snapshot = { ...cohortSnapshot(memory.cohorts), days: memory.cohorts.days, source: 'saved', at: new Date(nowMs()).toISOString() };
      snapshot.fingerprints = Object.fromEntries(Object.entries(memory.samplesByBasis).map(([key, rows]) =>
        [key, key === snapshot.basis ? snapshot.fingerprint : sampleFingerprint(rows)]));
      const evidence = memory.hypotheses.flatMap(h => roundEvidence(h, h.cohortEvidence, memory.samplesByBasis[h.cohortEvidence.basis]));
      const wording = (points || []).map(point => {
        const title = point.match(/《([^》]+)》/)?.[1];
        const articles = memory.cohorts.samples.filter(item => item.title === title);
        const articleId = articles.length === 1 ? articles[0].id : null;
        const submissionId = articleId && memory.predictions.find(p => p.targetArticleId === articleId && !p.evaluation.invalidBinding && p.submission?.status === 'uploaded')?.submission?.id;
        const quote = point.match(/[「“"]([^」”"]{4,160})[」”"]/)?.[1];
        const content = submissionId ? getSubmission?.(submissionId)?.article?.content : null;
        const verification = typeof content !== 'string' || !content || !quote ? '待核对原文' : content.includes(quote) ? '已在投稿正文找到' : '投稿正文未找到，请核对发表版';
        return { point, articleId, verification };
      });
      const digest = analysisDigest(text);
      const saved = history.saveReview({ markdown: text, digest, snapshot, samples: memory.samplesByBasis,
        evidence, wording: { items: wording, apply: clipText(apply, MAX_APPLY) } });
      writeJsonAtomic(contextPath(), { digest, snapshot: saved.snapshot, reviewId: saved.id });
    }
    writeTextAtomic(analysisPath(), `${text}\n`);
    notifyChange('latestAnalysis');
    return { bytes: Buffer.byteLength(`${text}\n`, 'utf8') };
  }

  function appendEvolutionLog(markdown) {
    if (typeof markdown !== 'string') throw evolutionError('日志需要文本');
    const entry = canonicalizeEntry(markdown);
    if (!entry) throw evolutionError('evolution-log 追加内容不能为空', 'INVALID_EVOLUTION');
    const entries = splitLogEntries(readText(logPath(), ''));
    const heading = headingOf(entry);
    let replaced = false;
    if (heading && heading !== '历史记录' && entries.length && headingOf(entries[entries.length - 1]) === heading) {
      entries.pop();
      replaced = true;
    }
    entries.push(entry);
    const kept = entries.slice(-MAX_LOG_ENTRIES);
    const text = renderLog(kept);
    writeTextAtomic(logPath(), text);
    notifyChange('evolutionLog');
    return {
      bytes: Buffer.byteLength(text, 'utf8'),
      appended: !replaced,
      replaced,
      kept: kept.length,
      limit: MAX_LOG_ENTRIES,
    };
  }

  function reviewedHypotheses(updates) {
    const existing = readHypotheses();
    const byClaim = Map.groupBy(existing, hypothesisKey);
    const pending = new Set(existing.filter(h => h.status === 'pending').map(h => h.id));
    const seen = new Set();
    const fail = () => { throw evolutionError('请逐条复核待验证假设，每条只提交一次，明确填写 status，可继续标 pending', 'HYPOTHESES_REQUIRED'); };
    const rows = (updates ?? []).map(raw => {
      const id = hypothesisId(raw, byClaim);
      if (id && seen.has(id)) fail();
      if (id) seen.add(id);
      if (pending.has(id) && !HYPOTHESIS_STATUSES.has(raw.status)) fail();
      pending.delete(id);
      return id ? { ...raw, id } : raw;
    });
    if (pending.size) fail();
    return rows;
  }

  function saveAnalysisBundle({ latestAnalysis, logEntry, points, apply, hypotheses, days, basis, topic, decisionFeedback = [] } = {}) {
    validateAnalysis(latestAnalysis, points, apply, days, basis);
    if (!textFields(logEntry, topic)) throw evolutionError('复盘日志和题材需要文本');
    const analysisText = clipText(latestAnalysis, MAX_ANALYSIS).trim();
    if (!analysisText) throw evolutionError('latest-analysis 不能为空', 'INVALID_EVOLUTION');
    if (hypotheses != null && !Array.isArray(hypotheses)) {
      throw evolutionError('hypotheses 需要数组', 'INVALID_EVOLUTION');
    }
    const reviewed = reviewedHypotheses(hypotheses);
    const options = { days, basis, topic };
    const sample = collectSample(options);
    const before = points != null || decisionFeedback?.length ? getMemory(options,sample,decisionFeedback?.length ? {trigger:'recheck'} : null) : null;
    const choices = validateChoices(decisionFeedback,before?.decisionCenter.items || [],'agent');
    const { cohorts, sampleRows } = sample;
    const selectedIds = new Set(cohorts.samples.map(s => s.id));
    const baseline = { basis: cohorts.basis, windowDays: cohorts.days, publishedCount: cohorts.basisCount,
      medianReads: cohorts.dimensions.topic.baseline,
      medianLikes: median(sampleRows.filter(row => selectedIds.has(row.item.id)).map(row => row.item.likes)) };
    let entry, normalized = [];
    if (points != null) {
      const rules = before.standingRules.filter(r => r.applicable && (r.kind === 'preference' || r.topic === topic));
      normalized = normalizePoints(points, rules);
      if (!normalized) throw evolutionError('points 需要 0 到 3 条措辞观察', 'INVALID_EVOLUTION');
      const action = String(apply ?? '').replace(/\s+/g, ' ').trim();
      if (normalized.length && !action) throw evolutionError('请写明本轮如何把观察写进正文', 'INVALID_EVOLUTION');
      entry = renderStructuredEntry({
        points: normalized,
        apply: action.slice(0, MAX_APPLY),
        baseline,
        now: nowMs(),
      });
    } else {
      entry = canonicalizeEntry(logEntry ?? '');
      if (!entry.trim()) throw evolutionError('请传入 points 数组，没有新观察时传空数组', 'INVALID_EVOLUTION');
      entry = entry.replace(/(### 样本摘要\n- ).*/, `$1${formatBaselineLine(baseline)}`);
    }
    const savedHypotheses = hypotheses == null ? null : saveHypotheses(reviewed);
    const analysis = saveLatestAnalysis(analysisText, { points: normalized, apply, days, basis, newReview: true }, sample);
    const log = appendEvolutionLog(entry);
    const reviewId = choices.length ? history.reviews()[0]?.id : undefined;
    return { analysis, log, hypotheses: savedHypotheses, memory: getMemory(options, sample, { trigger:'review', actor:'agent', choices, reviewId }) };
  }

  // HTTP 接口还要回传整份记忆。把读取和可能发生的成绩冻结放在提交前，
  // 其他台账读取失败时，文件、历史记录和通知与本次修改一起撤销。
  const mutations = {
    addStandingRule, updateStandingRule, deleteStandingRule, saveArticleFeatures,
    saveHypotheses, deleteHypothesis, savePredictions, deletePrediction, resolvePrediction,
  };
  const writes = {}, withMemory = {};
  for (const [name, save] of Object.entries(mutations)) {
    writes[name] = coordinated(save);
    withMemory[name] = coordinated((...args) => {
      const result = save(...args);
      return { result, memory: getMemory({},undefined,{trigger:name}) };
    });
  }

  return {
    root: () => root(),
    subscribe,
    // 只读检查迁移目录。沿用台账读取时的单行隔离，不触发 getMemory 的成绩冻结。
    validateForImport() {
      history.validateForImport();
      readPublished();
      readPredictions();
      readHypotheses();
      readStandingRules();
      readFeatureOverrides();
      readDecisions();
      readText(analysisPath());
      readEvolutionLog();
    },
    getMemory(options = {}) {
      validateScope(options.days, options.basis);
      return getMemory(options);
    },
    submissionContext,
    syncDecisions: coordinated(syncDecisions),
    actOnDecision: coordinated(actOnDecision),
    decisionHistory: id => history.decisionRows(id).filter(validDecisionRow).map(row => decisionView(row.record)),
    // 每日整理要核对所有曾经冻结的绑定，包括改绑、归档前的记录。无需触发一次完整的记忆复核。
    frozenObservations: () => [...history.results().values()].filter(row => row.reliable),
    articleProfile,
    review: history.review,
    predictionChanges: id => history.changes('prediction', id),
    savePublishedRecent: coordinated((input,refresh = false) => {
      const result = savePublishedRecent(input);
      if (refresh) getMemory({},undefined,{trigger:'published'});
      return result;
    }),
    refreshPublishedFromLive: coordinated(refreshPublishedFromLive),
    saveLatestAnalysis: coordinated((markdown,options = {}) => {
      const sample = collectSample(options);
      const result = saveLatestAnalysis(markdown,options,sample);
      getMemory(options,sample,{trigger:'review'});
      return result;
    }),
    appendEvolutionLog: coordinated(markdown => {
      const result = appendEvolutionLog(markdown);
      getMemory({},undefined,{trigger:'log'});
      return result;
    }),
    saveAnalysisBundle: coordinated(saveAnalysisBundle),
    ...writes,
    withMemory,
    overrideDecision: coordinated(overrideDecision),
  };
}
