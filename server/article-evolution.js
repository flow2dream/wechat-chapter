// 写稿近作记忆：落在 DATA_DIR/article-evolution/，跨 Agent / 换机可复用。
// published-recent 的指标以本机 SQLite 已采集文章为准；Agent 写入时会用 live 列表刷新，避免落盘陈旧数。
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_ANALYSIS = 80_000;
const MAX_LOG_ENTRY = 40_000;
const MAX_LOG_FILE = 1_500_000;
const MAX_ITEMS = 50;
// 近作快照按「最近 N 天发布」选取，不再按最近 N 篇；默认 7 天。
const DEFAULT_LIVE_DAYS = 7;
const MAX_LIVE_DAYS = 3650;
// 向 listPublished 多取一些（按发布时间倒序），客户端再按时间窗裁剪，避免高频账号漏篇。
const LIVE_FETCH_LIMIT = 200;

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

function normalizeItem(raw = {}) {
  return {
    id: String(raw.id ?? '').trim(),
    title: String(raw.title ?? '').trim(),
    publishedAt: raw.publishedAt == null ? null : String(raw.publishedAt),
    url: String(raw.url ?? '').trim(),
    reads: raw.reads == null || raw.reads === '' ? null : Number(raw.reads),
    readers: raw.readers == null || raw.readers === '' ? null : Number(raw.readers),
    likes: raw.likes == null || raw.likes === '' ? null : Number(raw.likes),
    shares: raw.shares == null || raw.shares === '' ? null : Number(raw.shares),
    favorites: raw.favorites == null || raw.favorites === '' ? null : Number(raw.favorites),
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

  function buildFromLive({ days = DEFAULT_LIVE_DAYS, notes = [], baseline = {}, source } = {}) {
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
    return {
      syncedAt: new Date().toISOString(),
      source: String(source ?? `live:listWechatArticles pageType=published sort=published days=${windowDays}`).slice(0, 200),
      windowDays,
      baseline: baseline && typeof baseline === 'object' ? baseline : {},
      items: cards.map(card => {
        const id = String(card?.id ?? '').trim();
        const title = String(card?.title ?? '').trim();
        const note = noteById.get(id) || noteByTitle.get(title) || '';
        return cardToItem(card, note);
      }),
    };
  }

  function withLiveRefresh(published) {
    const windowDays = clampDays(published?.windowDays);
    if (!published || !Array.isArray(published.items) || !published.items.length) {
      return buildFromLive({
        days: windowDays,
        baseline: published?.baseline,
        source: published?.source,
      }) ?? published ?? null;
    }
    const items = refreshItemsWithLive(published.items, { days: windowDays });
    return {
      ...published,
      windowDays,
      items,
      liveRefreshedAt: new Date().toISOString(),
    };
  }

  function getMemory() {
    const diskPublished = readJson(publishedPath(), null);
    const published = withLiveRefresh(diskPublished);
    return {
      path: 'DATA_DIR/article-evolution',
      publishedRecent: published,
      latestAnalysis: readText(analysisPath(), ''),
      evolutionLog: readText(logPath(), ''),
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
    const baseline = input.baseline && typeof input.baseline === 'object' ? input.baseline : {};
    let payload;
    if (fromLive) {
      payload = buildFromLive({
        days,
        notes: hasItems ? input.items : [],
        baseline,
        source: input.source ?? `live:listWechatArticles pageType=published sort=published days=${days}`,
      });
      if (!payload) throw evolutionError(`本机最近 ${days} 天暂无已发表文章，无法从 live 生成近作快照`, 'INVALID_EVOLUTION');
      if (input.syncedAt) payload.syncedAt = String(input.syncedAt);
    } else {
      const items = refreshItemsWithLive(input.items.slice(0, MAX_ITEMS), { days });
      payload = {
        syncedAt: String(input.syncedAt ?? new Date().toISOString()),
        source: String(input.source ?? 'wechat_list_articles').slice(0, 200),
        windowDays: days,
        baseline,
        items,
        liveRefreshedAt: new Date().toISOString(),
      };
    }
    writeJsonAtomic(publishedPath(), payload);
    return payload;
  }

  /** 采集完成后调用：用本机最近 days 天的文章覆盖近作快照，保留已有 note / baseline。 */
  function refreshPublishedFromLive({ days = DEFAULT_LIVE_DAYS } = {}) {
    const windowDays = clampDays(days);
    const existing = readJson(publishedPath(), null) || {};
    const payload = buildFromLive({
      days: windowDays,
      notes: existing.items || [],
      baseline: existing.baseline || {},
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
    const entry = clipText(markdown, MAX_LOG_ENTRY).trim();
    if (!entry) throw evolutionError('evolution-log 追加内容不能为空', 'INVALID_EVOLUTION');
    const existing = readText(logPath(), '');
    let next = existing ? `${existing.replace(/\s+$/, '')}\n\n${entry}\n` : `${entry}\n`;
    if (next.length > MAX_LOG_FILE) {
      next = next.slice(next.length - MAX_LOG_FILE);
      const cut = next.indexOf('\n## ');
      if (cut > 0) next = next.slice(cut + 1);
    }
    writeTextAtomic(logPath(), next);
    return { bytes: Buffer.byteLength(next, 'utf8'), appended: true };
  }

  function saveAnalysisBundle({ latestAnalysis, logEntry } = {}) {
    const analysis = saveLatestAnalysis(latestAnalysis);
    const log = appendEvolutionLog(logEntry);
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
