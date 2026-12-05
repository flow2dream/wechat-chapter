// 写稿近作记忆：落在 DATA_DIR/article-evolution/，跨 Agent / 换机可复用。
// published-recent 的指标以本机 SQLite 已采集文章为准；Agent 写入时会用 live 列表刷新，避免落盘陈旧数。
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_ANALYSIS = 80_000;
const MAX_LOG_ENTRY = 40_000;
const MAX_LOG_FILE = 1_500_000;
const MAX_ITEMS = 50;
const DEFAULT_LIVE_LIMIT = 10;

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

/**
 * @param {string} dataDir
 * @param {{ listPublished?: (opts?: { limit?: number }) => { items?: object[] } }} [options]
 *   listPublished 应返回 pageType=published、按 publishedAt 降序的文章卡片（含最新指标）。
 */
export function createArticleEvolutionStore(dataDir, { listPublished } = {}) {
  const root = () => ensureDir(join(dataDir, 'article-evolution'));
  const publishedPath = () => join(root(), 'published-recent.json');
  const analysisPath = () => join(root(), 'latest-analysis.md');
  const logPath = () => join(root(), 'evolution-log.md');

  function liveCards(limit = DEFAULT_LIVE_LIMIT) {
    if (typeof listPublished !== 'function') return [];
    try {
      const result = listPublished({ limit: Math.max(1, Math.min(MAX_ITEMS, Number(limit) || DEFAULT_LIVE_LIMIT)) });
      return Array.isArray(result?.items) ? result.items : [];
    } catch {
      return [];
    }
  }

  function indexLive(cards) {
    const byId = new Map();
    const byTitle = new Map();
    for (const card of cards) {
      const id = String(card?.id ?? '').trim();
      const title = String(card?.title ?? '').trim();
      if (id) byId.set(id, card);
      if (title && !byTitle.has(title)) byTitle.set(title, card);
    }
    return { byId, byTitle };
  }

  /** 用本机最新采集指标覆盖 Agent 传来的陈旧 reads/likes 等；保留 note。 */
  function refreshItemsWithLive(items, { liveLimit = 50 } = {}) {
    const cards = liveCards(liveLimit);
    if (!cards.length) return items.map(normalizeItem);
    const { byId, byTitle } = indexLive(cards);
    return items.map(raw => {
      const item = normalizeItem(raw);
      const live = (item.id && byId.get(item.id)) || (item.title && byTitle.get(item.title)) || null;
      if (!live) return item;
      return cardToItem(live, item.note);
    });
  }

  function buildFromLive({ limit = DEFAULT_LIVE_LIMIT, notes = [], baseline = {}, source } = {}) {
    const cards = liveCards(limit);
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
      source: String(source ?? 'live:listWechatArticles pageType=published sort=published').slice(0, 200),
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
    if (!published || !Array.isArray(published.items) || !published.items.length) {
      return buildFromLive({
        limit: DEFAULT_LIVE_LIMIT,
        baseline: published?.baseline,
        source: published?.source,
      }) ?? published ?? null;
    }
    const items = refreshItemsWithLive(published.items);
    return {
      ...published,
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
      throw evolutionError('published-recent 需要 items 数组，或传 fromLive=true 由本机最新文章生成', 'INVALID_EVOLUTION');
    }
    const baseline = input.baseline && typeof input.baseline === 'object' ? input.baseline : {};
    let payload;
    if (fromLive) {
      payload = buildFromLive({
        limit: input.limit ?? DEFAULT_LIVE_LIMIT,
        notes: hasItems ? input.items : [],
        baseline,
        source: input.source ?? 'live:listWechatArticles pageType=published sort=published',
      });
      if (!payload) throw evolutionError('本机暂无已发表文章，无法从 live 生成近作快照', 'INVALID_EVOLUTION');
      if (input.syncedAt) payload.syncedAt = String(input.syncedAt);
    } else {
      const items = refreshItemsWithLive(input.items.slice(0, MAX_ITEMS));
      payload = {
        syncedAt: String(input.syncedAt ?? new Date().toISOString()),
        source: String(input.source ?? 'wechat_list_articles').slice(0, 200),
        baseline,
        items,
        liveRefreshedAt: new Date().toISOString(),
      };
    }
    writeJsonAtomic(publishedPath(), payload);
    return payload;
  }

  /** 采集完成后调用：用本机最新文章覆盖近作快照指标，保留已有 note / baseline。 */
  function refreshPublishedFromLive({ limit = DEFAULT_LIVE_LIMIT } = {}) {
    const existing = readJson(publishedPath(), null) || {};
    const payload = buildFromLive({
      limit,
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
