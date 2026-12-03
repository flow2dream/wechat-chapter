// 写稿近作记忆：落在 DATA_DIR/article-evolution/，跨 Agent / 换机可复用。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_ANALYSIS = 80_000;
const MAX_LOG_ENTRY = 40_000;
const MAX_LOG_FILE = 1_500_000;
const MAX_ITEMS = 50;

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

export function createArticleEvolutionStore(dataDir) {
  const root = () => ensureDir(join(dataDir, 'article-evolution'));
  const publishedPath = () => join(root(), 'published-recent.json');
  const analysisPath = () => join(root(), 'latest-analysis.md');
  const logPath = () => join(root(), 'evolution-log.md');

  function getMemory() {
    const published = readJson(publishedPath(), null);
    return {
      path: 'DATA_DIR/article-evolution',
      publishedRecent: published,
      latestAnalysis: readText(analysisPath(), ''),
      evolutionLog: readText(logPath(), ''),
      updatedAt: {
        publishedRecent: published?.syncedAt ?? null,
        latestAnalysis: existsSync(analysisPath()) ? true : false,
        evolutionLog: existsSync(logPath()) ? true : false,
      },
    };
  }

  function savePublishedRecent(input = {}) {
    const itemsIn = Array.isArray(input.items) ? input.items : null;
    if (!itemsIn) throw evolutionError('published-recent 需要 items 数组', 'INVALID_EVOLUTION');
    const items = itemsIn.slice(0, MAX_ITEMS).map(normalizeItem);
    const payload = {
      syncedAt: String(input.syncedAt ?? new Date().toISOString()),
      source: String(input.source ?? 'wechat_list_articles').slice(0, 200),
      baseline: input.baseline && typeof input.baseline === 'object' ? input.baseline : {},
      items,
    };
    writeFileSync(publishedPath(), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return payload;
  }

  function saveLatestAnalysis(markdown) {
    const text = clipText(markdown, MAX_ANALYSIS).trim();
    if (!text) throw evolutionError('latest-analysis 不能为空', 'INVALID_EVOLUTION');
    writeFileSync(analysisPath(), `${text}\n`, 'utf8');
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
    writeFileSync(logPath(), next, 'utf8');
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
    saveLatestAnalysis,
    appendEvolutionLog,
    saveAnalysisBundle,
  };
}
