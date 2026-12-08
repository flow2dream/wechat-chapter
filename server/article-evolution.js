// 写稿记忆：落在 DATA_DIR/article-evolution/，跨 Agent / 换机可复用。
// published-recent 的指标和对照基准以本机最近 N 天已采集文章为准。
// standing-rules.json 是长期全局规则：人确认后一直生效，Agent 只能提议。
// 进化日志只保留最近 MAX_LOG_ENTRIES 轮措辞观察；结构类复述会被拒绝。
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_ANALYSIS = 80_000;
const MAX_LOG_ENTRY = 1_500;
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
  const reads = finiteNumber(item?.reads);
  if (reads != null) return reads;
  return finiteNumber(item?.readers);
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
    publishedCount: list.length,
    medianReads: median(list.map(readCount)),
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
    if (hit) throw evolutionError(`这条和已生效的全局规则重复，不用再写进本轮观察：${hit.text}`, 'DUPLICATE_STANDING_RULE');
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

/**
 * @param {string} dataDir
 * @param {{
 *   listPublished?: (opts?: { days?: number, limit?: number }) => { items?: object[] },
 *   now?: () => number,
 * }} [options]
 *   listPublished 应返回 pageType=published、按 publishedAt 降序的文章卡片（含最新指标）；
 *   会再按 days 时间窗在客户端裁剪，listPublished 是否支持 days 不影响最终结果。
 */
export function createArticleEvolutionStore(dataDir, { listPublished, now } = {}) {
  const nowMs = () => {
    try { return Number(now?.()) || Date.now(); }
    catch { return Date.now(); }
  };
  const root = () => ensureDir(join(dataDir, 'article-evolution'));
  const publishedPath = () => join(root(), 'published-recent.json');
  const analysisPath = () => join(root(), 'latest-analysis.md');
  const logPath = () => join(root(), 'evolution-log.md');
  const rulesPath = () => join(root(), 'standing-rules.json');

  /** 取最近 days 天内发布的文章卡片（按 publishedAt 降序，最多 MAX_ITEMS 篇）。 */
  function liveCards({ days = DEFAULT_LIVE_DAYS, limit = LIVE_FETCH_LIMIT } = {}) {
    if (typeof listPublished !== 'function') return [];
    const windowDays = clampDays(days);
    const cutoff = nowMs() - windowDays * 86400000;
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

  /** 用最近 days 天的 live 指标刷新：快照锚定在时间窗内的文章上，保留匹配到的 note；
   *  窗外旧作会被剔除。live 为空（未配置 listPublished 或窗口内无文章）时退化为保留传入 items。 */
  function refreshItemsWithLive(items, { days = DEFAULT_LIVE_DAYS } = {}) {
    const normalized = (Array.isArray(items) ? items : []).map(normalizeItem);
    const cards = liveCards({ days });
    if (!cards.length) return normalized.slice(0, MAX_ITEMS);
    return cards.map(card => {
      const id = String(card?.id ?? '').trim();
      const title = String(card?.title ?? '').trim();
      const matched = normalized.find(item =>
        (id && item.id === id) || (title && item.title === title));
      return cardToItem(card, matched?.note ?? '');
    }).slice(0, MAX_ITEMS);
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
    for (const raw of notes) {
      const item = normalizeItem(raw);
      if (item.id) noteById.set(item.id, item.note);
      if (item.title) noteByTitle.set(item.title, item.note);
    }
    const items = cards.map(card => {
      const id = String(card?.id ?? '').trim();
      const title = String(card?.title ?? '').trim();
      const note = noteById.get(id) || noteByTitle.get(title) || '';
      return cardToItem(card, note);
    });
    return snapshotFromItems(items, {
      days: windowDays,
      source: source ?? `live:listWechatArticles pageType=published sort=published days=${windowDays}`,
    });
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
    return {
      ...snapshotFromItems(items, {
        days: windowDays,
        source: published.source,
        syncedAt: published.syncedAt,
        liveRefreshedAt: new Date(nowMs()).toISOString(),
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
    return rules.map(rule => ({
      id: String(rule?.id ?? ''),
      text: String(rule?.text ?? '').trim(),
      status: RULE_STATUSES.has(rule?.status) ? rule.status : 'active',
      source: RULE_SOURCES.has(rule?.source) ? rule.source : 'human',
      sourceNote: String(rule?.sourceNote ?? '').slice(0, MAX_SOURCE_NOTE),
      createdAt: rule?.createdAt ? String(rule.createdAt) : null,
      updatedAt: rule?.updatedAt ? String(rule.updatedAt) : null,
    })).filter(rule => rule.id && rule.text);
  }

  function writeStandingRules(rules) {
    writeJsonAtomic(rulesPath(), { rules });
    return rules;
  }

  function addStandingRule({ text, source = 'human', sourceNote = '', propose = false } = {}) {
    const body = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (body.length < 4) throw evolutionError('全局规则至少写 4 个字，并写成可以对照正文检查的句子', 'INVALID_EVOLUTION');
    if (body.length > MAX_RULE_TEXT) throw evolutionError('一条全局规则请控制在 200 字以内', 'INVALID_EVOLUTION');
    const origin = RULE_SOURCES.has(source) ? source : 'human';
    if (propose && origin === 'human') throw evolutionError('提议请标明来自拒稿或连续出现的措辞，确认后才会生效', 'INVALID_EVOLUTION');
    const rules = readStandingRules();
    const hit = rules.find(rule => overlapsText(body, rule.text));
    if (hit) {
      throw evolutionError(hit.status === 'disabled'
        ? '已有一条停用的相近规则，在页面上重新启用即可'
        : '已经有一条相近的全局规则', 'DUPLICATE_STANDING_RULE');
    }
    if (rules.length >= MAX_RULES) throw evolutionError(`全局规则最多保留 ${MAX_RULES} 条`, 'INVALID_EVOLUTION');
    const now = new Date(nowMs()).toISOString();
    const rule = {
      id: randomUUID(),
      text: body,
      status: propose ? 'proposed' : 'active',
      source: origin,
      sourceNote: String(sourceNote ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SOURCE_NOTE),
      createdAt: now,
      updatedAt: now,
    };
    const next = [rule, ...rules];
    writeStandingRules(next);
    return rule;
  }

  function updateStandingRule(id, patch = {}) {
    const rules = readStandingRules();
    const index = rules.findIndex(rule => rule.id === id);
    if (index < 0) throw evolutionError('没有这条全局规则', 'STANDING_RULE_NOT_FOUND');
    const current = rules[index];
    const next = { ...current, updatedAt: new Date(nowMs()).toISOString() };
    if (patch.text != null) {
      const body = String(patch.text).replace(/\s+/g, ' ').trim();
      if (body.length < 4 || body.length > MAX_RULE_TEXT) throw evolutionError('全局规则写成 4 到 200 字、可以对照正文检查的句子', 'INVALID_EVOLUTION');
      const hit = rules.find(rule => rule.id !== id && overlapsText(body, rule.text));
      if (hit) throw evolutionError('已经有一条相近的全局规则', 'DUPLICATE_STANDING_RULE');
      next.text = body;
    }
    if (patch.status != null) {
      if (!RULE_STATUSES.has(patch.status) || patch.status === 'proposed') throw evolutionError('状态只能改成生效或停用', 'INVALID_EVOLUTION');
      next.status = patch.status;
    }
    rules[index] = next;
    writeStandingRules(rules);
    return next;
  }

  function deleteStandingRule(id) {
    const rules = readStandingRules();
    const next = rules.filter(rule => rule.id !== id);
    if (next.length === rules.length) throw evolutionError('没有这条全局规则', 'STANDING_RULE_NOT_FOUND');
    writeStandingRules(next);
    return { id, deleted: true };
  }

  function getMemory() {
    const diskPublished = readJson(publishedPath(), null);
    const published = withLiveRefresh(diskPublished);
    const standingRules = readStandingRules();
    return {
      path: 'DATA_DIR/article-evolution',
      publishedRecent: published,
      standingRules,
      latestAnalysis: readText(analysisPath(), ''),
      evolutionLog: readEvolutionLog(),
      evolutionLogLimit: MAX_LOG_ENTRIES,
      updatedAt: {
        publishedRecent: published?.liveRefreshedAt ?? published?.syncedAt ?? diskPublished?.syncedAt ?? null,
        standingRules: fileMtimeIso(rulesPath()),
        latestAnalysis: fileMtimeIso(analysisPath()),
        evolutionLog: fileMtimeIso(logPath()),
      },
    };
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
      payload = buildFromLive({
        days,
        notes: hasItems ? input.items : [],
        source: input.source ?? `live:listWechatArticles pageType=published sort=published days=${days}`,
      });
      if (!payload) throw evolutionError(`本机最近 ${days} 天暂无已发表文章，无法从 live 生成近作快照`, 'INVALID_EVOLUTION');
      if (input.syncedAt) payload.syncedAt = String(input.syncedAt);
    } else {
      const items = refreshItemsWithLive(input.items.slice(0, MAX_ITEMS), { days });
      payload = snapshotFromItems(items, {
        days,
        source: input.source ?? 'wechat_list_articles',
        syncedAt: input.syncedAt,
        liveRefreshedAt: new Date(nowMs()).toISOString(),
      });
    }
    writeJsonAtomic(publishedPath(), payload);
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
    return payload;
  }

  function saveLatestAnalysis(markdown) {
    const text = clipText(markdown, MAX_ANALYSIS).trim();
    if (!text) throw evolutionError('latest-analysis 不能为空', 'INVALID_EVOLUTION');
    writeTextAtomic(analysisPath(), `${text}\n`);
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
    return {
      bytes: Buffer.byteLength(text, 'utf8'),
      appended: !replaced,
      replaced,
      kept: kept.length,
      limit: MAX_LOG_ENTRIES,
    };
  }

  function saveAnalysisBundle({ latestAnalysis, logEntry, points, apply } = {}) {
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
    const analysis = saveLatestAnalysis(latestAnalysis);
    const log = appendEvolutionLog(entry);
    return { analysis, log, memory: getMemory() };
  }

  return {
    root: () => root(),
    getMemory,
    savePublishedRecent,
    refreshPublishedFromLive,
    saveLatestAnalysis,
    appendEvolutionLog,
    saveAnalysisBundle,
    addStandingRule,
    updateStandingRule,
    deleteStandingRule,
  };
}
