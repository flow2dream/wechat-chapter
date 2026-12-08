// 写稿近作记忆：落在 DATA_DIR/article-evolution/，跨 Agent / 换机可复用。
// published-recent 的指标和对照基准以本机最近 N 天已采集文章为准。
// 进化日志只保留最近 MAX_LOG_ENTRIES 轮；传入 points 时由服务端生成短节，避免自由长文越积越长。
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_ANALYSIS = 80_000;
const MAX_LOG_ENTRY = 1_500;
const MAX_LOG_ENTRIES = 12;
const MAX_POINT = 200;
const MAX_APPLY = 400;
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
  const match = line.match(/^##\s+(.+?)\s*$/);
  return match ? match[1] : '';
}

function normalizeLegacyEntry(block) {
  const text = String(block ?? '').trim();
  if (!text) return '';
  if (text.startsWith('## ')) return clipText(text, MAX_LOG_ENTRY);
  const pipe = text.match(PIPE_LINE);
  const heading = pipe ? `${pipe[1]} ${pipe[2]}` : '历史记录';
  return clipText(`## ${heading}\n${text}`, MAX_LOG_ENTRY);
}

function splitLooseBlocks(text) {
  const blocks = [];
  let current = [];
  const flush = () => {
    const block = current.join('\n').trim();
    if (block) blocks.push(normalizeLegacyEntry(block));
    current = [];
  };
  for (const line of String(text ?? '').split('\n')) {
    if (PIPE_LINE.test(line.trim()) && current.some(item => item.trim())) flush();
    current.push(line);
  }
  flush();
  return blocks.filter(Boolean);
}

function splitLogEntries(markdown) {
  const text = String(markdown ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const matches = [...text.matchAll(/^## .+$/gm)];
  if (!matches.length) return splitLooseBlocks(text);
  const entries = [];
  if (matches[0].index > 0) entries.push(...splitLooseBlocks(text.slice(0, matches[0].index)));
  for (let index = 0; index < matches.length; index += 1) {
    const start = matches[index].index;
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    const block = text.slice(start, end).trim();
    if (block) entries.push(clipText(block, MAX_LOG_ENTRY));
  }
  return entries.filter(Boolean);
}

function renderLog(entries) {
  return entries.length ? `${entries.join('\n\n')}\n` : '';
}

function normalizePoints(points) {
  if (!Array.isArray(points) || points.length !== 3) return null;
  const cleaned = points.map(point => String(point ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\d+[.、)\]]\s*/, '')
    .slice(0, MAX_POINT));
  if (cleaned.some(point => !point)) return null;
  return cleaned;
}

function formatBaselineLine(baseline, windowDays) {
  const days = clampDays(baseline?.windowDays ?? windowDays);
  const count = baseline?.publishedCount;
  const countText = Number.isFinite(count) ? `${count} 篇` : '篇数未知';
  return `近 ${days} 天 ${countText}；阅读中位 ${formatStat(baseline?.medianReads)}；点赞中位 ${formatStat(baseline?.medianLikes)}`;
}

function renderStructuredEntry({ points, apply, baseline, windowDays, now }) {
  return [
    `## ${shanghaiStamp(now)}`,
    '### 样本摘要',
    `- ${formatBaselineLine(baseline, windowDays)}`,
    '### 进化要点',
    ...points.map((point, index) => `${index + 1}. ${point}`),
    '### 本轮将如何落实',
    `- ${apply}`,
  ].join('\n');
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

  function getMemory() {
    const diskPublished = readJson(publishedPath(), null);
    const published = withLiveRefresh(diskPublished);
    return {
      path: 'DATA_DIR/article-evolution',
      publishedRecent: published,
      latestAnalysis: readText(analysisPath(), ''),
      evolutionLog: readEvolutionLog(),
      evolutionLogLimit: MAX_LOG_ENTRIES,
      updatedAt: {
        publishedRecent: published?.liveRefreshedAt ?? published?.syncedAt ?? diskPublished?.syncedAt ?? null,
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
    const entry = clipText(normalizeLegacyEntry(markdown), MAX_LOG_ENTRY).trim();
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
      const normalized = normalizePoints(points);
      if (!normalized) throw evolutionError('points 需要恰好 3 条非空要点', 'INVALID_EVOLUTION');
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
  };
}
