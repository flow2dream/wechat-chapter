// 写稿记忆：落在 DATA_DIR/article-evolution/，跨 Agent / 换机可复用。
// published-recent 的指标和对照基准以本机最近 N 天已采集文章为准。
// standing-rules.json 是长期全局记忆：人确认后一直生效，Agent 只能提议。
// 进化日志只保留最近 MAX_LOG_ENTRIES 轮措辞观察；结构类复述会被拒绝。
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicationCutoff } from '../src/wechat-range.js';
import { assessGroup, assessPrediction, basisInClaim, cohortSnapshot, explicitBaseline, matchSnapshot, reviewComparison, snapshotWindows } from './evolution-evidence.js';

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
const MAX_FEATURES = 200;
const MAX_FEATURE_VALUE = 60;
const MAX_HYPOTHESES = 60;
const MAX_HYPOTHESIS_CLAIM = 240;
const MIN_COHORT_SIZE = 3;
// AI 自主决策日志：规则自动生效 / 假设自动研判 / 人工覆盖都会留痕，供人在「AI 决策」页回看与撤回。
const MAX_DECISIONS = 100;
const MAX_DECISION_SUMMARY = 160;
// Agent 提议规则时，置信度达到该值即视为证据充分，自动生效（AI 决策）；低于则保持 proposed 等人确认。
const RULE_AUTO_ACTIVE_MIN_CONFIDENCE = 0.6;
// 特征维度：选题/角度/框架/开篇/结尾，加上三条可量化结构特征（标题句式 / 图文 / 强调）。
// 搜的是「结构底线」而不是句子：它们能客观统计，能进 cohort 验证「带图是否真的涨阅读」。
const FEATURE_DIMENSIONS = ['topic', 'angle', 'framework', 'opening', 'ending', 'titleStyle', 'visual', 'emphasis'];
const HYPOTHESIS_DIMENSIONS = new Set([...FEATURE_DIMENSIONS, 'wording']);
const HYPOTHESIS_STATUSES = new Set(['pending', 'supported', 'rejected']);
// 写前预测分为单篇定时验证和旧版分组预测。相关证据只作为建议。
const MAX_PREDICTIONS = 60;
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
  try { return readFileSync(path, 'utf8'); }
  catch { return fallback; }
}

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return fallback; }
}

function clipText(value, max) {
  return String(value ?? '').slice(0, max);
}

function finiteNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeItem(raw = {}) {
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

function median(values) {
  const nums = values.filter(value => Number.isFinite(value)).sort((left, right) => left - right);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  if (nums.length % 2) return nums[mid];
  return Math.round((nums[mid - 1] + nums[mid]) / 2);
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

function writeJsonAtomic(path, value) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

function writeTextAtomic(path, text) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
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
  const time = Date.parse(card?.publishedAt);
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
  return String(text ?? '').toLowerCase().replace(/[\s，。、“”"「」《》！？、；：,.!?'"\-—]/g, '');
}

function overlapsText(left, right) {
  const a = compactComparable(left);
  const b = compactComparable(right);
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
  if (!text) return { error: 'points 需要恰好 3 条非空措辞观察' };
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

function renderLog(entries) {
  return entries.length ? `${entries.join('\n\n')}\n` : '';
}

function normalizePoints(points, rules) {
  if (!Array.isArray(points) || points.length !== 3) return null;
  return assertWordingPoints(points, rules);
}

function formatBaselineLine(baseline, windowDays) {
  const days = clampDays(baseline?.windowDays ?? windowDays);
  const count = baseline?.publishedCount;
  const countText = Number.isFinite(count) ? `${count} 篇` : '篇数未知';
  return `近 ${days} 天 ${countText}；阅读中位 ${formatStat(baseline?.medianReads)}；点赞中位 ${formatStat(baseline?.medianLikes)}`;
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

function normalizeFeatureInput(raw = {}) {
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
  feature.source = 'manual';
  return feature;
}

const LABELS = {
  topic: TOPIC_VALUES, angle: ANGLE_VALUES, framework: FRAMEWORK_VALUES,
  opening: OPENING_VALUES, ending: ENDING_VALUES, titleStyle: [...TITLE_STYLES, '其他'],
  visual: VISUAL_VALUES, emphasis: EMPHASIS_VALUES,
};

function buildCohort(rows, dimension, allRows = rows) {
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
  const baseline = median(all);
  const classified = rows.filter(row => isFilledValue(row.features?.[dimension]) && row.features[dimension] !== '其他').length;
  const usableCoverage = rows.length ? classified / rows.length : 0;
  const coverage = allRows.length ? filled / allRows.length : 0;
  const groupsList = [...groups.entries()]
    .map(([value, values]) => {
      const groupMedian = median(values.map(row => row.metric));
      const reason = value === '其他' ? '未细分'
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
    .sort((left, right) => (right.medianReads ?? -1) - (left.medianReads ?? -1));
  return {
    dimension,
    baseline,
    minCohort: MIN_COHORT_SIZE,
    labels: LABELS[dimension],
    classified,
    usableCoverage: Math.round(usableCoverage * 100) / 100,
    // 该维度的打标覆盖率：分母是全部近作（而不是缩小后的 cohort 子集），
    // 作为「这个维度能不能下结论」的护栏。
    coverage: Math.round(coverage * 100) / 100,
    filled,
    groups: groupsList,
  };
}

/** 同一轮 cohort 只用一个指标口径：优先全员 24h，其次 72h，不足再用累计。 */
function pickCohortBasis(rows) {
  const candidates = ['24h', '72h', 'total'].map(basis => ({
    basis,
    rows: rows.filter(row => row.basis === basis && Number.isFinite(row.metric)),
  }));
  const ready = candidates.find(candidate => candidate.rows.length >= MIN_COHORT_SIZE);
  if (ready) return ready;
  return candidates.reduce((best, candidate) =>
    candidate.rows.length > best.rows.length ? candidate : best);
}

function buildCohortReport(rows) {
  const { basis, rows: cohortRows } = pickCohortBasis(rows);
  const dimensions = {};
  for (const dimension of FEATURE_DIMENSIONS) dimensions[dimension] = buildCohort(cohortRows, dimension, rows);
  const byDimension = {};
  for (const dimension of FEATURE_DIMENSIONS) byDimension[dimension] = dimensions[dimension].coverage;
  return {
    metric: 'reads@24h > 72h > total',
    basis,
    basisCount: cohortRows.length,
    samples: cohortRows.map(row => ({
      id: row.item.id, title: row.item.title, reads: row.metric,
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
      at24h: rows.filter(row => row.basis === '24h').length,
      at72h: rows.filter(row => row.basis === '72h').length,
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

function buildPredictionSummary(predictions) {
  const pending = predictions.filter(item => item.status === 'pending');
  const withSuggestion = pending.filter(item =>
    item.evaluation && item.evaluation.suggestedStatus && item.evaluation.suggestedStatus !== 'pending');
  return {
    pendingCount: pending.length,
    unlinkedCount: pending.filter(item => item.basis && !item.targetArticleId).length,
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

function normalizeHypothesis(raw = {}) {
  const claim = String(raw.claim ?? raw.text ?? '').replace(/\s+/g, ' ').trim();
  if (claim.length < 4 || claim.length > MAX_HYPOTHESIS_CLAIM) {
    throw evolutionError('假设写成 4 到 240 字的可验证判断', 'INVALID_EVOLUTION');
  }
  const dimension = HYPOTHESIS_DIMENSIONS.has(raw.dimension) ? raw.dimension : 'topic';
  const status = HYPOTHESIS_STATUSES.has(raw.status) ? raw.status : 'pending';
  const evidence = Array.isArray(raw.evidenceArticleIds)
    ? [...new Set(raw.evidenceArticleIds.map(id => String(id).trim()).filter(Boolean))].slice(0, 20)
    : [];
  const confidence = finiteNumber(raw.confidence);
  return {
    id: String(raw.id ?? '').trim() || randomUUID(),
    dimension,
    claim,
    status,
    evidenceArticleIds: evidence,
    confidence: confidence == null ? 0.5 : Math.min(1, Math.max(0, confidence)),
    nextCheckAt: raw.nextCheckAt == null ? null : String(raw.nextCheckAt),
  };
}

function normalizePrediction(raw = {}) {
  const claim = String(raw.claim ?? raw.text ?? '').replace(/\s+/g, ' ').trim();
  if (claim.length < 4 || claim.length > MAX_PREDICTION_CLAIM) {
    throw evolutionError('预测写成 4 到 240 字的可验证判断，例如「工具更新 24h 阅读高于基准 20%」', 'INVALID_EVOLUTION');
  }
  const dimension = FEATURE_DIMENSIONS.includes(raw.dimension) ? raw.dimension : 'topic';
  const status = PREDICTION_STATUSES.has(raw.status) ? raw.status : 'pending';
  const evidence = Array.isArray(raw.evidenceArticleIds)
    ? [...new Set(raw.evidenceArticleIds.map(id => String(id).trim()).filter(Boolean))].slice(0, 20)
    : [];
  const expectedLift = finiteNumber(raw.expectedLift);
  const implied = basisInClaim(claim);
  const basis = raw.basis || implied;
  if (basis && !['24h', '72h'].includes(basis)) throw evolutionError('预测口径只能是 24h 或 72h');
  if (implied && basis !== implied) throw evolutionError('预测口径与原文不一致');
  const declared = explicitBaseline(claim);
  const baselineReads = raw.baselineReads == null ? declared : finiteNumber(raw.baselineReads);
  if (raw.baselineReads != null && !(baselineReads > 0)) throw evolutionError('预测基准必须大于零');
  if (declared != null && declared !== baselineReads) throw evolutionError('预测基准与原文不一致');
  return {
    id: String(raw.id ?? '').trim() || randomUUID(),
    dimension,
    claim,
    status,
    basis,
    targetArticleId: String(raw.targetArticleId ?? '').trim().slice(0, 160),
    baselineReads: baselineReads > 0 ? baselineReads : null,
    baselineSource: !(baselineReads > 0) ? null : raw.baselineSource || (declared != null ? 'claim' : 'manual'),
    expectedLift: expectedLift == null ? DEFAULT_EXPECTED_LIFT : Math.min(5, Math.max(0, expectedLift)),
    evidenceArticleIds: evidence,
    note: clipText(raw.note, 200),
    resolvedAt: raw.resolvedAt == null ? null : String(raw.resolvedAt),
  };
}

/**
 * @param {string} dataDir
 * @param {{
 *   listPublished?: (opts?: { days?: number, limit?: number }) => { items?: object[] },
 *   getPublished?: (id: string) => object | null,
 *   listSnapshots?: (id: string, opts?: { limit?: number }) => object[],
 *   listSnapshotsBatch?: (ids: string[], opts?: { limit?: number }) => Map<string, object[]>,
 *   now?: () => number,
 * }} [options]
 *   listPublished 应返回 pageType=published、按 publishedAt 降序的文章卡片（含最新指标）；
 *   会再按 days 时间窗在客户端裁剪，listPublished 是否支持 days 不影响最终结果。
 *   listSnapshotsBatch 可选：一次取回多个文章的采集快照，避免逐篇查询的 N+1。
 */
export function createArticleEvolutionStore(dataDir, { listPublished, getPublished, listSnapshots, listSnapshotsBatch, now } = {}) {
  const nowMs = () => {
    try { return Number(now?.()) || Date.now(); }
    catch { return Date.now(); }
  };
  const root = () => ensureDir(join(dataDir, 'article-evolution'));
  const publishedPath = () => join(root(), 'published-recent.json');
  const analysisPath = () => join(root(), 'latest-analysis.md');
  const contextPath = () => join(root(), 'latest-analysis-context.json');
  const analysisDigest = markdown => createHash('sha256').update(markdown.trim()).digest('hex');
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

  function subscribe(listener) {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  }

  // 同一轮保存可能写多个文件；合并成一次通知，避免页面重复拉取完整记忆。
  function notifyChange(area) {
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

  /** 取最近 days 天内发布的文章卡片（按 publishedAt 降序，最多 MAX_ITEMS 篇）。 */
  function liveCards({ days = DEFAULT_LIVE_DAYS, limit = LIVE_FETCH_LIMIT } = {}) {
    if (typeof listPublished !== 'function') return [];
    const windowDays = clampDays(days);
    const cutoff = publicationCutoff(windowDays, nowMs());
    try {
      const result = listPublished({
        days: windowDays,
        limit: Math.max(1, Math.min(LIVE_FETCH_LIMIT, Number(limit) || LIVE_FETCH_LIMIT)),
      });
      const cards = Array.isArray(result?.items) ? result.items : [];
      return cards.filter(card => inWindow(card, cutoff)).slice(0, MAX_ITEMS);
    } catch {
      return [];
    }
  }

  /** 按 id（优先）或 title 去重，保留先出现的一条。 */
  function uniqueItems(items) {
    const seen = new Set();
    const next = [];
    for (const item of items) {
      const key = item.id ? `id:${item.id}` : (item.title ? `title:${item.title}` : '');
      if (key) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      next.push(item);
    }
    return next;
  }

  /** 用最近 days 天的 live 指标刷新：快照锚定在时间窗内的文章上，保留匹配到的 note；
   *  窗外旧作会被剔除。live 为空（未配置 listPublished 或窗口内无文章）时退化为保留传入 items。 */
  function refreshItemsWithLive(items, { days = DEFAULT_LIVE_DAYS } = {}) {
    const normalized = (Array.isArray(items) ? items : []).map(normalizeItem);
    const cards = liveCards({ days });
    if (!cards.length) return uniqueItems(normalized).slice(0, MAX_ITEMS);
    const titles = uniqueTitles(cards);
    return cards.map(card => {
      const id = String(card?.id ?? '').trim();
      const title = String(card?.title ?? '').trim();
      const matched = (id && normalized.find(item => item.id === id))
        || (titles.has(title) && normalized.find(item => item.title === title));
      return cardToItem(card, matched?.note ?? '');
    }).slice(0, MAX_ITEMS);
  }

  function uniqueTitles(items) {
    const counts = new Map();
    for (const item of items) {
      const title = String(item.title ?? '').trim();
      if (title) counts.set(title, (counts.get(title) || 0) + 1);
    }
    return new Set([...counts].filter(([, count]) => count === 1).map(([title]) => title));
  }

  function snapshotFromItems(items, { days, source, syncedAt, liveRefreshedAt }) {
    const windowDays = clampDays(days);
    const list = (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS);
    const payload = {
      syncedAt: String(syncedAt ?? new Date(nowMs()).toISOString()),
      windowDays,
      baseline: computeBaseline(list, windowDays),
      items: list,
    };
    if (source) payload.source = String(source).slice(0, 200);
    if (liveRefreshedAt) payload.liveRefreshedAt = liveRefreshedAt;
    return payload;
  }

  function buildFromLive({ days = DEFAULT_LIVE_DAYS, notes = [], source } = {}) {
    const windowDays = clampDays(days);
    const cards = liveCards({ days: windowDays });
    if (!cards.length) return null;
    const noteById = new Map();
    const noteByTitle = new Map();
    const titles = uniqueTitles(cards);
    for (const raw of notes) {
      const item = normalizeItem(raw);
      if (item.id) noteById.set(item.id, item.note);
      if (titles.has(item.title)) noteByTitle.set(item.title, item.note);
    }
    const items = cards.map(card => {
      const id = String(card?.id ?? '').trim();
      const title = String(card?.title ?? '').trim();
      const note = noteById.get(id) ?? noteByTitle.get(title) ?? '';
      return cardToItem(card, note);
    });
    return snapshotFromItems(items, {
      days: windowDays,
      source: source ?? `live:listWechatArticles pageType=published sort=published days=${windowDays}`,
    });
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

  function withLiveRefresh(published) {
    const windowDays = clampDays(published?.windowDays);
    if (!published || !Array.isArray(published.items) || !published.items.length) {
      return buildFromLive({
        days: windowDays,
        notes: published?.items,
        source: published?.source,
      }) ?? (published ?? null);
    }
    const items = refreshItemsWithLive(published.items, { days: windowDays });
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
        days: windowDays,
        source: published.source,
        syncedAt: published.syncedAt,
        liveRefreshedAt: liveRefreshedStamp,
      }),
    };
  }

  function readEvolutionLog() {
    const raw = readText(logPath(), '');
    const text = renderLog(splitLogEntries(raw).slice(-MAX_LOG_ENTRIES));
    if (text !== raw && existsSync(logPath())) writeTextAtomic(logPath(), text);
    return text;
  }

  function readStandingRules() {
    const stored = readJson(rulesPath(), { rules: [] });
    const rules = Array.isArray(stored?.rules) ? stored.rules : [];
    return rules.map(rule => {
      const confidence = finiteNumber(rule?.confidence);
      return {
        id: String(rule?.id ?? ''),
        text: String(rule?.text ?? '').trim(),
        status: RULE_STATUSES.has(rule?.status) ? rule.status : 'active',
        source: RULE_SOURCES.has(rule?.source) ? rule.source : 'human',
        sourceNote: String(rule?.sourceNote ?? '').slice(0, MAX_SOURCE_NOTE),
        confidence: confidence == null ? 1 : Math.min(1, Math.max(0, confidence)),
        // AI 自动生效的规则会带这些标记，方便在 UI 上展示「AI 决策」并允许人工撤回。
        autoActive: Boolean(rule?.autoActive),
        promotedBy: rule?.promotedBy === 'agent' ? 'agent' : (rule?.promotedBy === 'human' ? 'human' : null),
        promotedAt: rule?.promotedAt ? String(rule.promotedAt) : null,
        decisionId: rule?.decisionId ? String(rule.decisionId) : null,
        createdAt: rule?.createdAt ? String(rule.createdAt) : null,
        updatedAt: rule?.updatedAt ? String(rule.updatedAt) : null,
      };
    }).filter(rule => rule.id && rule.text);
  }

  function writeStandingRules(rules) {
    writeJsonAtomic(rulesPath(), { rules });
    notifyChange('standingRules');
    return rules;
  }

  /* ---------- AI 决策日志：自动生效 / 自动研判 / 人工覆盖都留痕 ---------- */

  function readDecisions() {
    const stored = readJson(decisionsPath(), { decisions: [] });
    const list = Array.isArray(stored?.decisions) ? stored.decisions : [];
    return list
      .map(raw => { try { return normalizeDecision(raw); } catch { return null; } })
      .filter(Boolean)
      .slice(0, MAX_DECISIONS);
  }

  function writeDecisions(decisions) {
    writeJsonAtomic(decisionsPath(), { decisions, updatedAt: new Date(nowMs()).toISOString() });
    notifyChange('decisions');
    return decisions;
  }

  function appendDecision(input = {}) {
    const stamp = new Date(nowMs()).toISOString();
    const decision = normalizeDecision({ ...input, createdAt: input.createdAt ?? stamp });
    const next = [decision, ...readDecisions()].slice(0, MAX_DECISIONS);
    writeDecisions(next);
    return decision;
  }

  /** 人工覆盖一条 AI 决策：把原决策标成 overridden，并追加一条 actor=human 的覆盖记录。 */
  function markDecisionOverridden(decisionId, overriddenBy = 'human') {
    if (!decisionId) return null;
    const list = readDecisions();
    const index = list.findIndex(item => item.id === decisionId);
    if (index < 0) return null;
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
    writeDecisions([override, ...list].slice(0, MAX_DECISIONS));
    return override;
  }

  /**
   * 新增一条全局记忆。AI 为主：
   * - 人直接添加（source=human，非 propose）→ 立即 active。
   * - Agent 提议（propose=true，source=rejection/repeated）且置信度达标 → 自动 active（AI 决策），
   *   写入决策日志；人不认可时在页面停用/删除即覆盖。
   * - 置信度不足的提议 → 保持 proposed，等人确认（仍记一条决策）。
   */
  function addStandingRule({ text, source = 'human', sourceNote = '', propose = false, confidence } = {}) {
    const body = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (body.length < 4) throw evolutionError('全局记忆至少写 4 个字，并写成可以对照正文检查的句子', 'INVALID_EVOLUTION');
    if (body.length > MAX_RULE_TEXT) throw evolutionError('一条全局记忆请控制在 200 字以内', 'INVALID_EVOLUTION');
    const origin = RULE_SOURCES.has(source) ? source : 'human';
    if (propose && origin === 'human') throw evolutionError('提议请标明来自拒稿或连续出现的措辞', 'INVALID_EVOLUTION');
    const rules = readStandingRules();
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
    // 证据来源 + 置信度达标 → AI 自动生效，不再等人确认。
    const autoActive = Boolean(propose && origin !== 'human' && confidenceValue >= RULE_AUTO_ACTIVE_MIN_CONFIDENCE);
    const status = autoActive ? 'active' : (propose ? 'proposed' : 'active');
    const now = new Date(nowMs()).toISOString();
    const rule = {
      id: randomUUID(),
      text: body,
      status,
      source: origin,
      sourceNote: String(sourceNote ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SOURCE_NOTE),
      confidence: confidenceValue,
      autoActive,
      // 只要不是人工直接添加，都是 Agent 发起（含证据不足、待确认的提议），
      // 这样 UI 能标出「AI 提议」，确认 / 删除时也能追溯回原决策。
      promotedBy: autoActive || propose ? 'agent' : (origin === 'human' ? 'human' : null),
      promotedAt: autoActive ? now : null,
      decisionId: null,
      createdAt: now,
      updatedAt: now,
    };
    const next = [rule, ...rules];
    writeStandingRules(next);
    if (autoActive) {
      const decision = appendDecision({
        type: 'rule',
        action: 'auto_active',
        actor: 'ai',
        target: { kind: 'rule', id: rule.id, label: body },
        summary: `AI 自动生效全局记忆：${body}`,
        evidence: { source: origin, sourceNote: rule.sourceNote, confidence: confidenceValue },
      });
      rule.decisionId = decision.id;
      const index = next.findIndex(item => item.id === rule.id);
      next[index] = { ...rule };
      writeStandingRules(next);
    } else if (propose) {
      const decision = appendDecision({
        type: 'rule',
        action: 'proposed',
        actor: 'ai',
        target: { kind: 'rule', id: rule.id, label: body },
        summary: `AI 提议全局记忆（置信 ${Math.round(confidenceValue * 100)}%，待确认）：${body}`,
        evidence: { source: origin, sourceNote: rule.sourceNote, confidence: confidenceValue },
      });
      rule.decisionId = decision.id;
      const index = next.findIndex(item => item.id === rule.id);
      next[index] = { ...rule };
      writeStandingRules(next);
    }
    return rule;
  }

  /** actor 标识这次改动来自 human（UI）还是 agent（MCP），用于决策日志归因。 */
  function updateStandingRule(id, patch = {}, actor = 'human') {
    const rules = readStandingRules();
    const index = rules.findIndex(rule => rule.id === id);
    if (index < 0) throw evolutionError('没有这条全局记忆', 'STANDING_RULE_NOT_FOUND');
    const current = rules[index];
    const next = { ...current, updatedAt: new Date(nowMs()).toISOString() };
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
      if (current.autoActive && current.status === 'active' && patch.status === 'disabled' && current.decisionId) {
        markDecisionOverridden(current.decisionId, actor);
      }
      // 人工确认 AI 提议（proposed → active）→ 记一条人工确认决策。
      // 用 decisionId 判定来源，兼容早期 promotedBy 为空的历史数据。
      if (current.status === 'proposed' && patch.status === 'active' && current.decisionId) {
        appendDecision({
          type: 'rule', action: 'confirmed', actor,
          target: { kind: 'rule', id: current.id, label: current.text },
          summary: `人工确认生效全局记忆：${current.text}`,
          evidence: { source: current.source, confidence: current.confidence },
        });
      }
    }
    rules[index] = next;
    writeStandingRules(rules);
    return next;
  }

  function deleteStandingRule(id, actor = 'human') {
    const rules = readStandingRules();
    const target = rules.find(rule => rule.id === id);
    const next = rules.filter(rule => rule.id !== id);
    if (next.length === rules.length) throw evolutionError('没有这条全局记忆', 'STANDING_RULE_NOT_FOUND');
    writeStandingRules(next);
    // 只要这条规则有对应的 AI 决策（自动生效或待确认提议），删除都要把决策标为已覆盖；
    // 否则「AI 决策」页会留下一条指向已删除规则的幽灵记录，且再也撤不掉。
    if (target?.decisionId) {
      markDecisionOverridden(target.decisionId, actor);
    }
    return { id, deleted: true };
  }

  function readFeatureOverrides() {
    const stored = readJson(featuresPath(), { items: [] });
    return Array.isArray(stored?.items) ? stored.items : [];
  }

  /** 手写/纠正结构化特征：按 id 或 title 合并，未传的维度保留已有值。 */
  function saveArticleFeatures(items) {
    if (!Array.isArray(items)) throw evolutionError('features 需要 items 数组', 'INVALID_EVOLUTION');
    const stamp = new Date(nowMs()).toISOString();
    const existing = readFeatureOverrides()
      .map(raw => {
        try { return { ...normalizeFeatureInput(raw), updatedAt: raw.updatedAt }; } catch { return null; }
      })
      .filter(Boolean);
    const merged = [...existing];
    for (const raw of items) {
      const feature = normalizeFeatureInput(raw);
      const index = merged.findIndex(item => feature.id ? item.id === feature.id : !item.id && item.title === feature.title);
      if (index < 0) {
        merged.unshift({ ...feature, updatedAt: stamp });
        continue;
      }
      const current = merged[index];
      const next = { ...current };
      for (const key of FEATURE_DIMENSIONS) {
        if (raw[key] === null) next[key] = '';
        else if (feature[key]) next[key] = feature[key];
      }
      next.id = feature.id || current.id;
      next.title = feature.title || current.title;
      const confidence = finiteNumber(raw.confidence);
      if (confidence != null) next.confidence = Math.min(1, Math.max(0, confidence));
      next.source = 'manual';
      next.updatedAt = stamp;
      merged.splice(index, 1);
      merged.unshift(next);
    }
    const normalized = merged.filter(item => FEATURE_DIMENSIONS.some(key => item[key]))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, MAX_FEATURES);
    writeJsonAtomic(featuresPath(), { items: normalized, updatedAt: stamp });
    notifyChange('features');
    return normalized;
  }

  /** 把近作条目合并成「条目 + 结构化特征」；note 解析为主，手写特征覆盖。 */
  function buildFeatures(items) {
    const overrides = readFeatureOverrides();
    const byId = new Map();
    const byTitle = new Map();
    const titles = uniqueTitles(items);
    for (const raw of overrides) {
      let feature;
      try { feature = normalizeFeatureInput(raw); } catch { continue; }
      if (feature.id) byId.set(feature.id, feature);
      if (!feature.id && titles.has(feature.title)) byTitle.set(feature.title, feature);
    }
    return (Array.isArray(items) ? items : []).map(item => {
      const parsed = parseNoteFeatures(item?.note);
      const override = byId.get(String(item?.id ?? '')) || byTitle.get(String(item?.title ?? ''));
      const merged = { ...parsed };
      if (override) {
        for (const key of FEATURE_DIMENSIONS) {
          if (override[key]) merged[key] = override[key];
        }
      }
      const filled = FEATURE_DIMENSIONS.filter(key => isFilledValue(merged[key])).length;
      return {
        id: String(item?.id ?? '').trim(),
        title: String(item?.title ?? '').trim(),
        note: String(item?.note ?? '').trim(),
        inferred: parsed,
        overriddenFields: FEATURE_DIMENSIONS.filter(key => Boolean(override?.[key])),
        ...merged,
        confidence: override ? override.confidence : Math.round((filled / FEATURE_DIMENSIONS.length) * 100) / 100,
        source: override ? 'manual' : (filled ? 'note' : 'none'),
      };
    });
  }

  function buildMetricRows(items) {
    const clock = nowMs();
    const features = buildFeatures(items);
    // 一次批量取回所有文章的采集快照，避免每篇一次查询（最多 50 次/GET）。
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
      let snapshots = snapshotBatches?.get(feature.id) ?? null;
      if (snapshots == null && typeof listSnapshots === 'function') {
        try { snapshots = listSnapshots(item.id, { limit: 200 }) || []; } catch { snapshots = []; }
      }
      snapshots = snapshots ?? [];
      const observations = {
        '24h': matchSnapshot(snapshots, item.publishedAt, '24h', clock),
        '72h': matchSnapshot(snapshots, item.publishedAt, '72h', clock),
      };
      const basis = observations['24h'] ? '24h' : observations['72h'] ? '72h' : readCount(item) != null ? 'total' : 'unknown';
      return {
        item,
        features: feature,
        featureCount: FEATURE_DIMENSIONS.filter(key => isFilledValue(feature[key])).length,
        observations,
        metric: observations[basis]?.value ?? readCount(item),
        basis,
      };
    });
  }

  function readHypotheses() {
    const stored = readJson(hypothesesPath(), { hypotheses: [] });
    const list = Array.isArray(stored?.hypotheses) ? stored.hypotheses : [];
    return list.map(raw => {
      let normalized;
      try { normalized = normalizeHypothesis(raw); } catch { return null; }
      return {
        ...normalized,
        createdAt: raw?.createdAt ? String(raw.createdAt) : null,
        updatedAt: raw?.updatedAt ? String(raw.updatedAt) : null,
      };
    }).filter(Boolean).slice(0, MAX_HYPOTHESES);
  }

  /** 按 id 或同维度同 claim 合并；新条目补 createdAt，旧条目只更新状态与证据。 */
  function saveHypotheses(items) {
    if (!Array.isArray(items)) throw evolutionError('hypotheses 需要数组', 'INVALID_EVOLUTION');
    const map = new Map(readHypotheses().map(hypothesis => [hypothesis.id, hypothesis]));
    const stamp = new Date(nowMs()).toISOString();
    for (const raw of items) {
      const rawId = String(raw?.id ?? '').trim();
      let target = rawId ? map.get(rawId) : null;
      let normalized = null;
      if (!target) {
        // 显式带 id 说明是「更新已有假设」，找不到就是 404，而不是悄悄新建一条。
        if (rawId) throw evolutionError('没有这条假设', 'HYPOTHESIS_NOT_FOUND');
        const claimText = String(raw?.claim ?? raw?.text ?? '').trim();
        if (!claimText) throw evolutionError('更新假设需要 id，或提供 dimension + claim', 'INVALID_EVOLUTION');
        normalized = normalizeHypothesis(raw);
        target = [...map.values()].find(hypothesis =>
          hypothesis.dimension === normalized.dimension
          && compactComparable(hypothesis.claim) === compactComparable(normalized.claim)) || null;
      }
      if (!target) {
        map.set(normalized.id, { ...normalized, createdAt: stamp, updatedAt: stamp });
        continue;
      }
      const patch = {};
      for (const [key, value] of Object.entries(raw ?? {})) {
        if (value !== undefined) patch[key] = value;
      }
      const mergedRaw = { ...target, ...patch, id: target.id };
      if (raw?.text !== undefined && raw?.claim === undefined) mergedRaw.claim = raw.text;
      const merged = normalizeHypothesis(mergedRaw);
      map.set(target.id, {
        ...target,
        ...merged,
        id: target.id,
        createdAt: target.createdAt || stamp,
        updatedAt: stamp,
      });
    }
    const next = [...map.values()]
      .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')))
      .slice(0, MAX_HYPOTHESES);
    writeJsonAtomic(hypothesesPath(), { hypotheses: next, updatedAt: stamp });
    notifyChange('hypotheses');
    return next;
  }

  function deleteHypothesis(id) {
    const list = readHypotheses();
    const next = list.filter(hypothesis => hypothesis.id !== id);
    if (next.length === list.length) throw evolutionError('没有这条假设', 'HYPOTHESIS_NOT_FOUND');
    writeJsonAtomic(hypothesesPath(), { hypotheses: next, updatedAt: new Date(nowMs()).toISOString() });
    notifyChange('hypotheses');
    return { id, deleted: true };
  }

  /* ---------- 写前预测台账 ---------- */

  function readPredictions() {
    const stored = readJson(predictionsPath(), { predictions: [] });
    const list = Array.isArray(stored?.predictions) ? stored.predictions : [];
    return list.map(raw => {
      let normalized;
      try { normalized = normalizePrediction(raw); } catch { return null; }
      return {
        ...normalized,
        createdAt: raw?.createdAt ? String(raw.createdAt) : null,
        updatedAt: raw?.updatedAt ? String(raw.updatedAt) : null,
      };
    }).filter(Boolean).slice(0, MAX_PREDICTIONS);
  }

  // 新建时固定同口径中位数。旧记录只读取其原文中的基准，不拿今天的数据补写历史。
  function timedBaseline(basis, rows) {
    const values = rows.map(row => row.observations[basis]).filter(sample => sample && sample.diff <= 3_600_000).map(sample => sample.value);
    if (values.length < MIN_COHORT_SIZE) return null;
    return median(values) || null;
  }

  /** 按 id 或同维度同 claim 合并；状态明确改成 confirmed/missed 时补 resolvedAt。 */
  function savePredictions(items) {
    if (!Array.isArray(items)) throw evolutionError('predictions 需要数组', 'INVALID_EVOLUTION');
    const map = new Map(readPredictions().map(prediction => [prediction.id, prediction]));
    let referenceRows;
    const stamp = new Date(nowMs()).toISOString();
    for (const raw of items) {
      const rawId = String(raw?.id ?? '').trim();
      let target = rawId ? map.get(rawId) : null;
      let normalized = null;
      if (!target) {
        // 显式带 id 说明是「更新已有预测」，找不到就是 404，而不是悄悄新建一条。
        if (rawId) throw evolutionError('没有这条预测', 'PREDICTION_NOT_FOUND');
        const claimText = String(raw?.claim ?? raw?.text ?? '').trim();
        if (!claimText) throw evolutionError('更新预测需要 id，或提供 dimension + claim', 'INVALID_EVOLUTION');
        normalized = normalizePrediction(raw);
        target = raw.newRound ? null : [...map.values()].find(prediction =>
          prediction.dimension === normalized.dimension
          && compactComparable(prediction.claim) === compactComparable(normalized.claim)) || null;
      }
      if (!target) {
        if (normalized.basis && normalized.baselineReads == null && explicitBaseline(normalized.claim) == null && !normalized.targetArticleId) {
          referenceRows ??= buildMetricRows(withLiveRefresh(readJson(publishedPath(), null))?.items ?? []);
          normalized.baselineReads = timedBaseline(normalized.basis, referenceRows);
          if (normalized.baselineReads != null) normalized.baselineSource = 'registration';
        }
        map.set(normalized.id, {
          ...normalized,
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
      const mergedRaw = { ...target, ...patch, id: target.id };
      if (raw?.text !== undefined && raw?.claim === undefined) mergedRaw.claim = raw.text;
      if (target.basis && target.status !== 'pending' && raw.targetArticleId !== undefined && raw.targetArticleId !== target.targetArticleId) {
        throw evolutionError('先将预测退回待验证再更改关联');
      }
      if (target.basis && mergedRaw.claim !== target.claim) throw evolutionError('已登记的预测内容不能更改，请另建预测');
      if (target.basis && raw.expectedLift !== undefined && finiteNumber(raw.expectedLift) !== target.expectedLift) throw evolutionError('已登记的预测幅度不能更改，请另建预测');
      if (target.basis && mergedRaw.basis !== target.basis) throw evolutionError('已登记的预测口径不能更改，请另建预测');
      if (raw.baselineReads != null && target.baselineReads != null && Number(raw.baselineReads) !== target.baselineReads) {
        throw evolutionError('已登记的预测基准不能更改，请另建预测');
      }
      if (target.baselineReads != null) {
        mergedRaw.baselineReads = target.baselineReads;
        mergedRaw.baselineSource = target.baselineSource;
      }
      const merged = normalizePrediction(mergedRaw);
      map.set(target.id, {
        ...target,
        ...merged,
        id: target.id,
        resolvedAt: merged.status === 'pending' ? null : (target.resolvedAt || stamp),
        createdAt: target.createdAt || stamp,
        updatedAt: stamp,
      });
    }
    const next = [...map.values()]
      .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')))
      .slice(0, MAX_PREDICTIONS);
    writeJsonAtomic(predictionsPath(), { predictions: next, updatedAt: stamp });
    notifyChange('predictions');
    return next;
  }

  function deletePrediction(id) {
    const list = readPredictions();
    const next = list.filter(prediction => prediction.id !== id);
    if (next.length === list.length) throw evolutionError('没有这条预测', 'PREDICTION_NOT_FOUND');
    writeJsonAtomic(predictionsPath(), { predictions: next, updatedAt: new Date(nowMs()).toISOString() });
    notifyChange('predictions');
    return { id, deleted: true };
  }

  function resolvePrediction(id, status) {
    if (!PREDICTION_STATUSES.has(status)) throw evolutionError('预测状态只能是 pending / confirmed / missed', 'INVALID_EVOLUTION');
    return savePredictions([{ id, status }]).find(prediction => prediction.id === id) || null;
  }

  function getMemory() {
    const diskPublished = readJson(publishedPath(), null);
    const published = withLiveRefresh(diskPublished);
    const standingRules = readStandingRules();
    const items = published?.items ?? [];
    const savedPredictions = readPredictions();
    // 单篇预测可能跨过近作时间窗。补取指定文章，不让它们混入本轮基准。
    const recentIds = new Set(items.map(item => item.id));
    const extras = [];
    if (getPublished) {
      for (const id of new Set(savedPredictions.map(item => item.targetArticleId).filter(Boolean))) {
        if (recentIds.has(id)) continue;
        const article = getPublished(id);
        if (article) extras.push(cardToItem(article));
      }
    }
    const allRows = buildMetricRows([...items, ...extras]);
    const rows = allRows.slice(0, items.length);
    const observations = new Map(allRows.map(row => [row.item.id, row]));
    const cohorts = buildCohortReport(rows);
    const latestAnalysis = readText(analysisPath(), '');
    const context = readJson(contextPath(), null);
    const snapshot = context?.digest === analysisDigest(latestAnalysis) ? context.snapshot : null;
    const hypotheses = readHypotheses().map(hypothesis => ({
      ...hypothesis,
      cohortEvidence: assessGroup(hypothesis, cohorts),
    }));
    const predictions = savedPredictions.map(prediction => ({
      ...prediction,
      evaluation: assessPrediction(prediction, cohorts, observations, nowMs()),
    }));
    return {
      path: 'DATA_DIR/article-evolution',
      publishedRecent: published,
      standingRules,
      latestAnalysis,
      reviewComparison: reviewComparison(latestAnalysis, snapshot, cohorts),
      evolutionLog: readEvolutionLog(),
      evolutionLogLimit: MAX_LOG_ENTRIES,
      features: rows.map(row => row.features),
      cohorts,
      hypotheses,
      aiSuggestions: buildAiSuggestions(hypotheses),
      predictions,
      predictionSummary: buildPredictionSummary(predictions),
      decisions: readDecisions(),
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

  /** 从「AI 决策」页一键撤回：按决策类型执行对应的回退动作，并把原决策标为已覆盖。 */
  function overrideDecision(decisionId, actor = 'human') {
    const decision = readDecisions().find(item => item.id === decisionId);
    if (!decision) throw evolutionError('没有这条 AI 决策', 'DECISION_NOT_FOUND');
    if (decision.type === 'rule') {
      const ruleId = decision.target?.id;
      if (decision.action === 'auto_active') {
        updateStandingRule(ruleId, { status: 'disabled' }, actor);
      } else if (decision.action === 'proposed') {
        deleteStandingRule(ruleId, actor);
      } else {
        markDecisionOverridden(decisionId, actor);
      }
    } else {
      markDecisionOverridden(decisionId, actor);
    }
    return { id: decisionId, overridden: true, memory: getMemory() };
  }

  function savePublishedRecent(input = {}) {
    const hasItems = Array.isArray(input.items);
    const fromLive = Boolean(input.fromLive) || !hasItems || input.items.length === 0;
    if (!hasItems && !input.fromLive) {
      throw evolutionError('published-recent 需要 items 数组，或传 fromLive=true 由本机最近文章生成', 'INVALID_EVOLUTION');
    }
    const days = clampDays(input.days);
    let payload;
    if (fromLive) {
      // 合并磁盘上已有的 note：仅传入本次 items 时，未覆盖到的旧文章 note 要保留，
      // 否则一次漏传就会把已打标的文章擦成“AI 未打标”。buildFromLive 内部按
      // id/title 建 Map 且后写覆盖前写，因此 existing 在前、input 在后即“新值胜”。
      const existingItems = readJson(publishedPath(), null)?.items ?? [];
      payload = buildFromLive({
        days,
        notes: hasItems ? [...existingItems, ...input.items] : existingItems,
        source: input.source ?? `live:listWechatArticles pageType=published sort=published days=${days}`,
      });
      if (!payload) throw evolutionError(`本机最近 ${days} 天暂无已发表文章，无法从 live 生成近作快照`, 'INVALID_EVOLUTION');
      if (input.syncedAt) payload.syncedAt = String(input.syncedAt);
    } else {
      // 与 fromLive 一样，以磁盘已有条目打底合并：只回传部分文章时，未覆盖文章的
      // note 不能被擦空。新传入的值放前面，refreshItemsWithLive 按 find 命中即取，
      // 因此显式传入的新 note 仍然胜出。
      const existingItems = readJson(publishedPath(), null)?.items ?? [];
      const items = refreshItemsWithLive([...input.items, ...existingItems], { days });
      payload = snapshotFromItems(items, {
        days,
        source: input.source ?? 'wechat_list_articles',
        syncedAt: input.syncedAt,
        liveRefreshedAt: new Date(nowMs()).toISOString(),
      });
    }
    writeJsonAtomic(publishedPath(), payload);
    rememberLiveRefresh(payload.items, payload.liveRefreshedAt);
    notifyChange('publishedRecent');
    return payload;
  }

  /** 采集完成后调用：用本机最近 days 天的文章覆盖近作快照，保留已有 note，并重算对照基准。 */
  function refreshPublishedFromLive({ days = DEFAULT_LIVE_DAYS } = {}) {
    const windowDays = clampDays(days);
    const existing = readJson(publishedPath(), null) || {};
    const payload = buildFromLive({
      days: windowDays,
      notes: existing.items || [],
      source: 'live:after-collect',
    });
    if (!payload) return null;
    writeJsonAtomic(publishedPath(), payload);
    rememberLiveRefresh(payload.items, payload.liveRefreshedAt);
    notifyChange('publishedRecent');
    return payload;
  }

  function saveLatestAnalysis(markdown) {
    const text = clipText(markdown, MAX_ANALYSIS).trim();
    if (!text) throw evolutionError('latest-analysis 不能为空', 'INVALID_EVOLUTION');
    const existing = readText(analysisPath(), '');
    if (existing.trim() !== text) {
      const items = withLiveRefresh(readJson(publishedPath(), null))?.items ?? [];
      const snapshot = cohortSnapshot(buildCohortReport(buildMetricRows(items)));
      writeJsonAtomic(contextPath(), { digest: analysisDigest(text), snapshot: { ...snapshot, source: 'saved', at: new Date(nowMs()).toISOString() } });
    }
    writeTextAtomic(analysisPath(), `${text}\n`);
    notifyChange('latestAnalysis');
    return { bytes: Buffer.byteLength(`${text}\n`, 'utf8') };
  }

  function appendEvolutionLog(markdown) {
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

  function saveAnalysisBundle({ latestAnalysis, logEntry, points, apply, hypotheses } = {}) {
    const analysisText = clipText(latestAnalysis, MAX_ANALYSIS).trim();
    if (!analysisText) throw evolutionError('latest-analysis 不能为空', 'INVALID_EVOLUTION');
    if (hypotheses != null && !Array.isArray(hypotheses)) {
      throw evolutionError('hypotheses 需要数组', 'INVALID_EVOLUTION');
    }
    let entry;
    if (points != null) {
      const normalized = normalizePoints(points, readStandingRules());
      if (!normalized) throw evolutionError('points 需要恰好 3 条措辞观察', 'INVALID_EVOLUTION');
      const action = String(apply ?? '').replace(/\s+/g, ' ').trim();
      if (!action) throw evolutionError('apply 不能为空：写明本轮如何把要点写进正文', 'INVALID_EVOLUTION');
      const published = withLiveRefresh(readJson(publishedPath(), null));
      entry = renderStructuredEntry({
        points: normalized,
        apply: action.slice(0, MAX_APPLY),
        baseline: published?.baseline,
        windowDays: published?.windowDays,
        now: nowMs(),
      });
    } else {
      entry = String(logEntry ?? '');
      if (!entry.trim()) throw evolutionError('进化日志需要恰好 3 条 points，或一段 logEntry', 'INVALID_EVOLUTION');
    }
    if (points != null && hypotheses == null) {
      const pending = readHypotheses().filter(hypothesis => hypothesis.status === 'pending');
      if (pending.length) {
        throw evolutionError(
          `本轮有 ${pending.length} 条待验证假设，请把复核结果放进 hypotheses（可继续标 pending）再保存复盘`,
          'HYPOTHESES_REQUIRED',
        );
      }
    }
    const savedHypotheses = hypotheses == null ? null : saveHypotheses(hypotheses);
    const analysis = saveLatestAnalysis(analysisText);
    const log = appendEvolutionLog(entry);
    return { analysis, log, hypotheses: savedHypotheses, memory: getMemory() };
  }

  return {
    root: () => root(),
    subscribe,
    getMemory,
    savePublishedRecent,
    refreshPublishedFromLive,
    saveLatestAnalysis,
    appendEvolutionLog,
    saveAnalysisBundle,
    addStandingRule,
    updateStandingRule,
    deleteStandingRule,
    saveArticleFeatures,
    saveHypotheses,
    deleteHypothesis,
    savePredictions,
    deletePrediction,
    resolvePrediction,
    overrideDecision,
  };
}
