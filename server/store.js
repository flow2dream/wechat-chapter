import { aggregateWechatDays } from './wechat-daily.js';
import { uniqueWechatMetrics } from './wechat/collection.mjs';
import { shanghaiDay } from '../src/wechat-range.js';
import { isWechatArticleTitle } from './wechat-content-filter.js';
import { coreFields, metricDefinitions } from '../src/wechat-metrics.js';
import { observedFields, collectMetricChanges, latestMetricValue, normalizeMetricChanges, toEvolutionSnapshot } from './wechat-data.js';
import { matchSnapshot, snapshotOrderKey } from './evolution-evidence.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { publishedLinkMatches, wechatArticleIdentity, wechatContentIdentityKeys } from './wechat-sync.js';

const MAX_RUN_CHANGES = 100;

const dbPath = resolve(process.env.DATA_DIR ?? 'data', 'publisher.sqlite');
mkdirSync(dirname(dbPath), { recursive: true });const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS topic_research (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS topics (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit_events (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS operation_keys (key TEXT PRIMARY KEY, scope TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS wechat_contents (
    id TEXT PRIMARY KEY,
    identity_key TEXT NOT NULL UNIQUE,
    account_id TEXT NOT NULL,
    page_type TEXT NOT NULL,
    source_url TEXT NOT NULL,
    data TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS wechat_contents_account_idx ON wechat_contents(account_id, last_seen_at DESC);
  -- 旧版把无链接和有链接的两次观测分配了不同编号。只建立连接内的映射，
  -- 原表、快照、冻结读数和历史编号均不改写。出现第二个候选链接后可自动解除映射。
  CREATE TEMP TABLE wechat_publication_pairs (
    partial_id TEXT PRIMARY KEY, linked_id TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL,
    data TEXT NOT NULL, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
  );
  CREATE TEMP VIEW wechat_articles AS
    SELECT c.id, c.account_id, c.page_type, coalesce(p.data,c.data) AS data,
      coalesce(p.first_seen_at,c.first_seen_at) AS first_seen_at, coalesce(p.last_seen_at,c.last_seen_at) AS last_seen_at
    FROM wechat_contents c LEFT JOIN wechat_publication_pairs p ON p.linked_id=c.id
    WHERE c.id NOT IN (SELECT partial_id FROM wechat_publication_pairs);
  CREATE TEMP VIEW wechat_article_sources AS
    SELECT id AS article_id, id AS content_id FROM wechat_contents
    UNION ALL SELECT linked_id, partial_id FROM wechat_publication_pairs
    UNION ALL SELECT partial_id, linked_id FROM wechat_publication_pairs;
  CREATE TABLE IF NOT EXISTS wechat_content_snapshots (
    id TEXT PRIMARY KEY,
    content_id TEXT NOT NULL REFERENCES wechat_contents(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL,
    data TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(content_id, run_id)
  );
  CREATE INDEX IF NOT EXISTS wechat_snapshots_content_idx ON wechat_content_snapshots(content_id, captured_at DESC);
  CREATE TABLE IF NOT EXISTS wechat_evolution_checkpoints (
    content_id TEXT NOT NULL REFERENCES wechat_contents(id) ON DELETE CASCADE,
    hours INTEGER NOT NULL, captured_at TEXT NOT NULL, deviation_ms INTEGER NOT NULL,
    snapshot_id TEXT NOT NULL, metrics TEXT NOT NULL, PRIMARY KEY(content_id, hours)
  );
  CREATE TABLE IF NOT EXISTS wechat_sync_runs (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wechat_drafts (
    media_id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS wechat_drafts_updated_idx ON wechat_drafts(updated_at DESC);
  CREATE TABLE IF NOT EXISTS wechat_submissions (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS wechat_submissions_status_idx ON wechat_submissions(status, updated_at DESC);
  CREATE TABLE IF NOT EXISTS app_logs (
    id TEXT PRIMARY KEY,
    level TEXT NOT NULL,
    source TEXT NOT NULL,
    message TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS app_logs_created_idx ON app_logs(created_at DESC);
  CREATE TABLE IF NOT EXISTS hotspot_snapshots (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS hotspot_snapshots_created_idx ON hotspot_snapshots(created_at DESC);
`);

const staticTopicMigration = 'migration:remove_static_topics';
const migrationTables = [
  'topic_research', 'topics', 'articles', 'workflows', 'audit_events', 'settings',
  'operation_keys', 'wechat_contents', 'wechat_content_snapshots', 'wechat_evolution_checkpoints', 'wechat_sync_runs',
  'wechat_drafts', 'wechat_submissions', 'app_logs', 'hotspot_snapshots',
];
const quoteIdentifier = value => `"${String(value).replaceAll('"', '""')}"`;
const snapshotLimit = 40;
if (!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(staticTopicMigration)) {
  for (const id of ['topic-01', 'topic-02', 'topic-03', 'topic-04', 'topic-05']) {
    db.prepare('DELETE FROM topics WHERE id = ?').run(id);
  }
  db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(staticTopicMigration, 'true', new Date().toISOString());
}

function rows(table, order = 'created_at DESC') {
  return db.prepare(`SELECT data FROM ${table} ORDER BY ${order}`).all().map(row => JSON.parse(row.data));
}

// 列表用的文章摘要：不带正文，只有展示与排序需要的字段。
function articleSummary(article) {
  return {
    id: article.id,
    title: article.title ?? '',
    author: article.author ?? '',
    digest: article.digest ?? '',
    status: article.status ?? '草稿',
    cover: article.cover ?? '',
    contentLength: typeof article.content === 'string' ? article.content.length : 0,
    createdAt: article.createdAt ?? null,
    updatedAt: article.updatedAt ?? null,
  };
}

function mergeWechatMetrics(previous = [], incoming = [], previousCapturedAt = '', capturedAt = '') {
  const dated = (items, fallback) => items.map(metric => metric.measuredAt ? metric : { ...metric, measuredAt: fallback });
  return uniqueWechatMetrics([...dated(previous, previousCapturedAt), ...dated(incoming, capturedAt)]);
}

// 快照整合以公众号后台同时区（Asia/Shanghai）的自然日为单位分桶。
const snapshotTimeZone = 'Asia/Shanghai';
function snapshotLocalDay(value, timeZone = snapshotTimeZone) {
  if (timeZone === snapshotTimeZone) return shanghaiDay(value);
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(time);
}

function mergeWechatContent(previous, incoming) {
  const next = { ...previous };
  const isNewer = !previous.capturedAt || incoming.capturedAt >= previous.capturedAt;
  for (const [key, value] of Object.entries(incoming)) {
    if (key === 'metrics' || key === 'capturedAt') continue;
    // 微信导出文件有时仅含日期，上海零点不能覆盖同日已知的具体发表时刻。
    if (key === 'publishedAt' && previous.publishedAt && (Date.parse(value) + 8 * 3600000) % 86400000 === 0
      && shanghaiDay(previous.publishedAt) === shanghaiDay(value)) continue;
    if (value !== '' && value !== null && value !== undefined && (isNewer || next[key] === '' || next[key] === null || next[key] === undefined)) next[key] = value;
  }
  next.metrics = mergeWechatMetrics(previous.metrics, incoming.metrics, previous.capturedAt, incoming.capturedAt);
  next.capturedAt = isNewer ? incoming.capturedAt : previous.capturedAt;
  if (previous.pageType === 'published' && incoming.pageType === 'analytics') next.pageType = 'published';
  return next;
}

function refreshPublicationPairs(accountId) {
  const accounts = new Map();
  const rows = db.prepare(`SELECT id, account_id, data, first_seen_at, last_seen_at FROM wechat_contents
    WHERE page_type='published' AND json_valid(data) ${accountId ? 'AND account_id=?' : ''}`);
  for (const row of rows.iterate(...(accountId ? [accountId] : []))) {
    if (!accounts.has(row.account_id)) accounts.set(row.account_id, []);
    accounts.get(row.account_id).push({ ...row, data: JSON.parse(row.data) });
  }
  if (accountId) db.prepare('DELETE FROM wechat_publication_pairs WHERE account_id=?').run(accountId);
  else db.exec('DELETE FROM wechat_publication_pairs');
  const add = db.prepare('INSERT INTO wechat_publication_pairs VALUES (?,?,?,?,?,?)');
  for (const [account, records] of accounts) {
    const byData = new Map(records.map(row => [row.data, row]));
    for (const [partial, linked] of publishedLinkMatches([], byData.keys())) {
      const a = byData.get(partial), b = byData.get(linked);
      const data = mergeWechatContent(partial, linked);
      data.externalId = linked.externalId;
      add.run(a.id, b.id, account, JSON.stringify(data), [a.first_seen_at,b.first_seen_at].sort()[0],
        [a.last_seen_at,b.last_seen_at].sort()[1]);
    }
  }
}

function pairedArticles(accountId) {
  return new Map(db.prepare('SELECT linked_id, data FROM wechat_publication_pairs WHERE account_id=?')
    .all(accountId).map(row => [row.linked_id, JSON.parse(row.data)]));
}

refreshPublicationPairs();

function snapshotReading(row, data = JSON.parse(row.data)) {
  const { metrics, readSnapshotId } = data;
  return { ...toEvolutionSnapshot({ metrics, readSnapshotId, capturedAt: row.captured_at, snapshotId: row.id }), metrics };
}

function checkpointReading(row) {
  return snapshotReading(row, { metrics: JSON.parse(row.metrics) });
}

// 只合并有一致读数的自然日。先跨日、跨整理批次核对同刻读数，再从将被替换的样本中选取原始观测。
function planSnapshotCompaction(contentId, byDay, cutoffDay, publishedAt, pinned, checkpoints, frozen) {
  const eligible = (day, rows) => day < cutoffDay && rows.length > 1;
  if (![...byDay].some(([day, rows]) => eligible(day, rows))) return [];
  const buckets = [], publicationTimes = new Set();
  const values = new Map(), conflicts = new Set();
  // 最佳采样点可能已换成更接近目标的补采值。冻结成绩仅用于检测迟到的更正，不参与重新选样。
  const originalTimes = new Map();
  for (const row of frozen) {
    const time = Date.parse(row.capturedAt);
    if (row.snapshotId != null && row.snapshotId !== '') originalTimes.set(row.snapshotId, time);
    check({ capturedAt: row.capturedAt, reads: row.actualReads });
  }
  function check({ capturedAt, reads, snapshotId }) {
    if (reads == null) return;
    const time = Date.parse(capturedAt);
    if ((values.has(time) && values.get(time) !== reads)
      || (originalTimes.has(snapshotId) && originalTimes.get(snapshotId) !== time)) conflicts.add(time);
    values.set(time, reads);
  }
  for (const sample of pinned) check(sample);
  // 只有历史多条记录可以折叠，但单条和近期批次也可能带来旧时刻的补采。
  for (const [day, rows] of byDay) {
    const bucket = eligible(day, rows) ? [] : null;
    for (const row of rows) {
      const data = JSON.parse(row.data);
      const sample = snapshotReading(row, data);
      check(sample);
      const time = typeof data.publishedAt === 'string' ? Date.parse(data.publishedAt) : NaN;
      if (Number.isFinite(time)) publicationTimes.add(time);
      if (bucket) bucket.push({ row, entry: { ...data, capturedAt: row.captured_at }, sample });
    }
    if (bucket) buckets.push(bucket);
  }
  if (typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) {
    publishedAt = publicationTimes.size === 1 ? new Date([...publicationTimes][0]).toISOString() : null;
  }
  // 每个时点只有一个固定位置。原观测有争议时，保留该位置及相同窗口内的新原始读数。
  const disputed = new Set(pinned.filter(s => conflicts.has(Date.parse(s.capturedAt))).map(s => s.hours));
  const safe = buckets.filter(bucket => !bucket.some(({ sample }) => {
    if (sample.reads == null) return false;
    if (!publishedAt || conflicts.has(Date.parse(sample.capturedAt))) return true;
    for (const hours of disputed) {
      if (matchSnapshot([sample], publishedAt, `${hours}h`, Infinity)?.precise) return true;
    }
    return false;
  }));
  if (!safe.length) return [];
  const candidates = [...pinned, ...safe.flatMap(bucket => bucket.map(item => item.sample))];
  // 旧版本按批次时间保存的偏差可能有误。和实时查询一样，按阅读实测时间、偏差和原始编号重新排序。
  for (const hours of [24, 72]) {
    if (disputed.has(hours)) continue;
    const best = matchSnapshot(candidates, publishedAt, `${hours}h`, Infinity);
    if (!best?.precise) continue;
    const source = candidates.find(s => s.snapshotId === best.snapshotId && s.capturedAt === best.capturedAt && s.reads === best.value);
    checkpoints.push([contentId, hours, best.capturedAt, best.diff, best.snapshotId, JSON.stringify(source.metrics)]);
  }
  return safe;
}

export const store = {
  // 热点快照：每次选题研究抓到热点后落一份，趋势页对比最近两份。
  saveHotspotSnapshot(snapshot) {
    db.prepare('INSERT INTO hotspot_snapshots (id, data, created_at) VALUES (?, ?, ?)').run(snapshot.id, JSON.stringify(snapshot), snapshot.capturedAt ?? new Date().toISOString());
    // 快照滚动保留：只留最近 40 份，避免长期运行把库撑大。
    db.prepare(`DELETE FROM hotspot_snapshots WHERE id NOT IN (SELECT id FROM hotspot_snapshots ORDER BY created_at DESC LIMIT ${snapshotLimit})`).run();
    return snapshot;
  },
  hotspotSnapshots(limit = 10) {
    const safe = Math.max(1, Math.min(40, Number.parseInt(limit, 10) || 10));
    return db.prepare('SELECT data FROM hotspot_snapshots ORDER BY created_at DESC LIMIT ?').all(safe).map(row => JSON.parse(row.data));
  },
  topics: () => rows('topics'),
  getTopic(id) {
    const row = db.prepare('SELECT data FROM topics WHERE id = ?').get(id);
    return row ? JSON.parse(row.data) : null;
  },
  saveTopic(topic) {
    db.prepare('INSERT INTO topics (id, data, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(topic.id, JSON.stringify(topic), topic.createdAt ?? new Date().toISOString());
    return topic;
  },
  deleteTopic(id) {
    return db.prepare('DELETE FROM topics WHERE id = ?').run(id).changes > 0;
  },
  articles: () => rows('articles'),
  // 列表摘要：不带正文。列表页只需要标题、状态、时间戳和字数，
  // 正文只应该在打开编辑器时按 ID 读取。
  articleSummaries() {
    return db.prepare(`SELECT data FROM articles ORDER BY updated_at DESC`).all().map(row => articleSummary(JSON.parse(row.data)));
  },
  articleStatuses() {
    return db.prepare(`SELECT COALESCE(json_extract(data, '$.status'), '草稿') AS status, COUNT(*) AS count
      FROM articles GROUP BY status ORDER BY status`).all().map(row => ({ status: row.status, count: row.count }));
  },
  articlePage({ limit = 20, offset = 0, query = '', status = '' } = {}) {
    const safeLimit = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 20));
    const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
    const keyword = String(query ?? '').trim().toLowerCase();
    const wanted = String(status ?? '').trim();
    const filtered = rows('articles').filter(article => {
      if (wanted && wanted !== '全部' && wanted !== 'all' && article.status !== wanted) return false;
      if (!keyword) return true;
      return [article.title, article.digest, article.author, article.content]
        .some(value => typeof value === 'string' && value.toLowerCase().includes(keyword));
    });
    return {
      items: filtered.slice(safeOffset, safeOffset + safeLimit).map(articleSummary),
      total: filtered.length,
      limit: safeLimit,
      offset: safeOffset,
    };
  },
  getArticle(id) {
    const row = db.prepare('SELECT data FROM articles WHERE id = ?').get(id);
    return row ? JSON.parse(row.data) : null;
  },
  deleteArticle(id) {
    return db.prepare('DELETE FROM articles WHERE id = ?').run(id).changes > 0;
  },
  saveArticle(article) {
    const now = new Date().toISOString();
    const old = db.prepare('SELECT created_at FROM articles WHERE id = ?').get(article.id);
    const createdAt = old?.created_at ?? article.createdAt ?? now;
    const next = { ...article, createdAt, updatedAt: now };
    db.prepare('INSERT INTO articles (id, data, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').run(next.id, JSON.stringify(next), createdAt, now);
    return next;
  },
  workflows: () => rows('workflows'),
  // 任务摘要：列表页只显示状态、提示词和步数，正文级的 steps / inputSnapshot
  // 在打开任务详情时按 ID 单独读取。
  workflowSummaries() {
    return db.prepare(`SELECT data FROM workflows ORDER BY updated_at DESC`).all().map(row => {
      const workflow = JSON.parse(row.data);
      return {
        id: workflow.id,
        kind: workflow.kind ?? 'content_request',
        prompt: workflow.prompt ?? '',
        status: workflow.status ?? 'unknown',
        stepCount: Array.isArray(workflow.steps) ? workflow.steps.length : 0,
        articleId: workflow.result?.articleId ?? null,
        replayOf: workflow.replayOf ?? null,
        scheduledAt: workflow.scheduledAt ?? workflow.publication?.scheduledAt ?? null,
        publicationStatus: workflow.publication?.status ?? null,
        createdAt: workflow.createdAt ?? null,
        updatedAt: workflow.updatedAt ?? null,
      };
    });
  },
  scheduledWorkflows(nowIso = new Date().toISOString()) {
    const cutoff = Number.isFinite(Date.parse(nowIso)) ? new Date(Date.parse(nowIso)).toISOString() : new Date().toISOString();
    return db.prepare(`SELECT data FROM workflows
      WHERE json_extract(data, '$.status') = 'scheduled'
        AND json_extract(data, '$.publication.scheduledAt') IS NOT NULL
        AND json_extract(data, '$.publication.scheduledAt') <= ?
      ORDER BY json_extract(data, '$.publication.scheduledAt') ASC`).all(cutoff).map(row => JSON.parse(row.data));
  },
  // 自动核对：发布中/核对中/未知结果、带 publicationId、退避时间已到且未停用的工作流。
  // 没写 nextReconcileAt 的旧记录视作立即可查；超过上限停用后写 autoReconcileStopped，不再进队列。
  reconcilableWorkflows(nowIso = new Date().toISOString()) {
    const cutoff = Number.isFinite(Date.parse(nowIso)) ? new Date(Date.parse(nowIso)).toISOString() : new Date().toISOString();
    return db.prepare(`SELECT data FROM workflows
      WHERE json_extract(data, '$.status') IN ('publishing', 'reconciling', 'unknown')
        AND json_extract(data, '$.publication.publicationId') IS NOT NULL
        AND COALESCE(json_extract(data, '$.publication.autoReconcileStopped'), 0) = 0
        AND COALESCE(json_extract(data, '$.publication.nextReconcileAt'), '1970-01-01T00:00:00.000Z') <= ?
      ORDER BY COALESCE(json_extract(data, '$.publication.nextReconcileAt'), json_extract(data, '$.updated_at')) ASC`).all(cutoff).map(row => JSON.parse(row.data));
  },
  getWorkflow(id) {
    const row = db.prepare('SELECT data FROM workflows WHERE id = ?').get(id);
    return row ? JSON.parse(row.data) : null;
  },
  saveWorkflow(workflow) {
    const now = new Date().toISOString();
    const createdAt = workflow.createdAt ?? now;
    const next = { ...workflow, createdAt, updatedAt: now };
    db.prepare('INSERT INTO workflows (id, data, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').run(next.id, JSON.stringify(next), createdAt, now);
    return next;
  },
  addAudit(event) {
    db.prepare('INSERT INTO audit_events (id, data, created_at) VALUES (?, ?, ?)').run(event.id, JSON.stringify(event), event.createdAt);
  },
  audit: () => rows('audit_events'),
  appendLog(entry) {
    const record = {
      id: entry.id ?? randomUUID(),
      level: entry.level ?? 'info',
      source: entry.source ?? 'app',
      message: String(entry.message ?? '').slice(0, 500),
      detail: String(entry.detail ?? '').slice(0, 4000),
      createdAt: entry.createdAt ?? new Date().toISOString(),
    };
    db.prepare('INSERT INTO app_logs (id, level, source, message, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(record.id, record.level, record.source, record.message, record.detail, record.createdAt);
    return record;
  },
  logs({ limit = 200, level = '', query = '', before = '' } = {}) {
    const conditions = [];
    const params = [];
    if (level && level !== '全部' && level !== 'all') { conditions.push('level = ?'); params.push(level); }
    if (query) { conditions.push('(message LIKE ? OR source LIKE ? OR detail LIKE ?)'); const like = `%${query}%`; params.push(like, like, like); }
    if (before) { conditions.push('created_at < ?'); params.push(before); }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const safeLimit = Math.max(1, Math.min(1000, Number.parseInt(limit, 10) || 200));
    return db.prepare(`SELECT id, level, source, message, detail, created_at AS createdAt FROM app_logs ${where} ORDER BY created_at DESC LIMIT ${safeLimit}`).all(...params);
  },
  clearLogs() {
    return db.prepare('DELETE FROM app_logs').run().changes;
  },
  getSetting(key, fallback = null) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  },
  saveSetting(key, value) {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(key, JSON.stringify(value), now);
    return value;
  },
  deleteSetting(key) {
    return db.prepare('DELETE FROM settings WHERE key = ?').run(key).changes;
  },
  settings() {
    const result = {};
    for (const row of db.prepare('SELECT key, value FROM settings ORDER BY key').all()) {
      try { result[row.key] = JSON.parse(row.value); } catch { result[row.key] = row.value; }
    }
    return result;
  },
  databaseFile: dbPath,
  vacuumInto(targetPath) {
    if (typeof targetPath !== 'string' || !targetPath) throw new Error('备份目标路径无效');
    db.prepare('VACUUM INTO ?').run(targetPath);
    return targetPath;
  },
  replaceFromSqlite(sourcePath) {
    if (typeof sourcePath !== 'string' || !sourcePath) throw new Error('迁移数据库路径无效');
    const source = sourcePath.replaceAll("'", "''");
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`ATTACH DATABASE '${source}' AS migration`);
    let copiedTables = 0;
    try {
      db.exec('BEGIN IMMEDIATE');
      for (const table of migrationTables) {
        const sourceColumns = db.prepare(`PRAGMA migration.table_info(${quoteIdentifier(table)})`).all().map(row => row.name);
        if (!sourceColumns.length) {
          // 旧迁移包没有关键观测，不能保留上一账号的读数。
          if (table === 'wechat_evolution_checkpoints') db.exec('DELETE FROM wechat_evolution_checkpoints');
          continue;
        }
        const localColumns = new Set(db.prepare(`PRAGMA main.table_info(${quoteIdentifier(table)})`).all().map(row => row.name));
        const columns = sourceColumns.filter(name => localColumns.has(name));
        if (!columns.length) continue;
        db.exec(`DELETE FROM main.${quoteIdentifier(table)}`);
        const list = columns.map(quoteIdentifier).join(', ');
        db.prepare(`INSERT INTO main.${quoteIdentifier(table)} (${list}) SELECT ${list} FROM migration.${quoteIdentifier(table)}`).run();
        copiedTables += 1;
      }
      refreshPublicationPairs();
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* ignore rollback failure */ }
      throw error;
    } finally {
      try { db.exec('DETACH DATABASE migration'); } catch { /* ignore detach failure */ }
      db.exec('PRAGMA foreign_keys = ON');
    }
    return { copiedTables };
  },
  getIdempotent(key) {
    const row = db.prepare('SELECT key, scope, result, created_at FROM operation_keys WHERE key = ?').get(key);
    return row ? { key: row.key, scope: row.scope, result: JSON.parse(row.result), createdAt: row.created_at } : null;
  },
  saveIdempotent(key, scope, result) {
    const record = { key, scope, result, createdAt: new Date().toISOString() };
    db.prepare('INSERT INTO operation_keys (key, scope, result, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO NOTHING')
      .run(key, scope, JSON.stringify(result), record.createdAt);
    return record;
  },
  wechatContents({ accountId = '', pageType = '', query = '', limit = 100, offset = 0 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const clauses = [];
    const values = [];
    if (accountId) { clauses.push('account_id = ?'); values.push(accountId); }
    if (pageType) { clauses.push('page_type = ?'); values.push(pageType); }
    if (query) {
      clauses.push("(json_extract(data, '$.title') LIKE ? OR json_extract(data, '$.summary') LIKE ?)");
      values.push(`%${query}%`, `%${query}%`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`SELECT id, data, first_seen_at, last_seen_at FROM wechat_articles ${where} ORDER BY last_seen_at DESC`)
      .all(...values)
      .map(row => ({ ...JSON.parse(row.data), id: row.id, firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at }))
      .filter(item => isWechatArticleTitle(item.title)).slice(safeOffset, safeOffset + safeLimit);
  },
  // 数据台的一页文章：过滤条件与 wechatContents 一致，但不在这里截断，
  // 排序、总数和分页交给 server/wechat-data.js，MCP 与网页共用同一口径。
  wechatContentRecords({ accountId = '', pageType = '', query = '' } = {}) {
    const clauses = [];
    const values = [];
    if (accountId) { clauses.push('account_id = ?'); values.push(accountId); }
    if (pageType) { clauses.push('page_type = ?'); values.push(pageType); }
    if (query) {
      clauses.push("(json_extract(data, '$.title') LIKE ? OR json_extract(data, '$.summary') LIKE ? OR json_extract(data, '$.author') LIKE ?)");
      values.push(`%${query}%`, `%${query}%`, `%${query}%`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`SELECT id, data, first_seen_at, last_seen_at FROM wechat_articles ${where} ORDER BY last_seen_at DESC`)
      .all(...values)
      .map(row => ({ ...JSON.parse(row.data), id: row.id, firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at }))
      .filter(item => isWechatArticleTitle(item.title));
  },
  wechatContentById(id) {
    const requested = String(id ?? '');
    const row = db.prepare(`SELECT data, first_seen_at, last_seen_at FROM wechat_articles
      WHERE id=coalesce((SELECT linked_id FROM wechat_publication_pairs WHERE partial_id=?),?)`).get(requested, requested);
    // 已绑定的历史预测仍按原始编号核验。
    return row ? { ...JSON.parse(row.data), id: requested, firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at } : null;
  },
  wechatSnapshotCount() {
    return db.prepare('SELECT COUNT(*) AS count FROM wechat_content_snapshots').get()?.count ?? 0;
  },
  saveWechatDraft(draft) {
    const now = new Date().toISOString();
    const record = { ...draft, createdAt: draft.createdAt ?? now, updatedAt: now };
    db.prepare(`
      INSERT INTO wechat_drafts (media_id, data, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(media_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    `).run(record.mediaId, JSON.stringify(record), record.createdAt, now);
    return record;
  },
  wechatDrafts({ limit = 50, includeDeleted = false } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return db.prepare('SELECT data FROM wechat_drafts ORDER BY updated_at DESC LIMIT ?')
      .all(safeLimit)
      .map(row => JSON.parse(row.data))
      .filter(draft => includeDeleted || draft.status !== 'deleted');
  },
  getWechatDraft(mediaId) {
    const row = db.prepare('SELECT data FROM wechat_drafts WHERE media_id = ?').get(String(mediaId ?? ''));
    return row ? JSON.parse(row.data) : null;
  },
  markWechatDraftDeleted(mediaId) {
    const draft = this.getWechatDraft(mediaId);
    if (!draft) return null;
    return this.saveWechatDraft({ ...draft, status: 'deleted', deletedAt: new Date().toISOString() });
  },
  saveWechatSubmission(submission) {
    // 同一毫秒内的连续修改也应拥有不同的版本时间。
    const previous = Date.parse(submission.updatedAt ?? '');
    const now = new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString();
    const record = { ...submission, createdAt: submission.createdAt ?? now, updatedAt: now };
    db.prepare(`
      INSERT INTO wechat_submissions (id, status, data, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data, updated_at = excluded.updated_at
    `).run(record.id, record.status, JSON.stringify(record), record.createdAt, now);
    return record;
  },
  wechatSubmissions({ limit = 100, status = '' } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100));
    const rows = status
      ? db.prepare('SELECT data FROM wechat_submissions WHERE status = ? ORDER BY updated_at DESC LIMIT ?').all(String(status), safeLimit)
      : db.prepare('SELECT data FROM wechat_submissions ORDER BY updated_at DESC LIMIT ?').all(safeLimit);
    return rows.map(row => JSON.parse(row.data));
  },
  getWechatSubmission(id) {
    const row = db.prepare('SELECT data FROM wechat_submissions WHERE id = ?').get(String(id ?? ''));
    return row ? JSON.parse(row.data) : null;
  },
  evolutionSubmissions() {
    // 老投稿未绑定写前预测也有可用的审核意见。只取反馈和标题，不把这些稿件的正文带进决策。
    return db.prepare(`SELECT CASE WHEN json_type(data, '$.evolution')='object' THEN data ELSE
      json_object('id',id,'status',status,'reviewNote',json_extract(data,'$.reviewNote'),
        'reviewedAt',json_extract(data,'$.reviewedAt'),'updatedAt',updated_at,
        'article',json_object('title',json_extract(data,'$.article.title'))) END AS data
      FROM wechat_submissions WHERE json_type(data, '$.evolution')='object' OR status='rejected'
      ORDER BY updated_at DESC`).all().map(row => JSON.parse(row.data));
  },
  deleteWechatSubmission(id) {
    const existing = this.getWechatSubmission(id);
    if (!existing) return null;
    db.prepare('DELETE FROM wechat_submissions WHERE id = ?').run(String(id));
    return existing;
  },
  wechatSubmissionCounts() {
    const result = { pending: 0, uploaded: 0, rejected: 0 };
    for (const row of db.prepare('SELECT status, COUNT(*) AS count FROM wechat_submissions GROUP BY status').all()) {
      if (row.status in result) result[row.status] = row.count;
    }
    return result;
  },
  wechatDailyAnalytics() {
    // 逐条聚合，只读取标题与快照，不为每次采集重复加载文章的全部历史指标。
    function* snapshots() {
      const query = db.prepare(`SELECT coalesce(p.linked_id,s.content_id) AS content_id, s.data, s.captured_at, c.page_type,
        json_extract(c.data, '$.title') AS title
        FROM wechat_content_snapshots s JOIN wechat_contents c ON c.id = s.content_id
        LEFT JOIN wechat_publication_pairs p ON p.partial_id = s.content_id
        WHERE c.page_type <> 'drafts' ORDER BY s.captured_at, s.created_at`);
      for (const row of query.iterate()) {
        yield {
          metrics: JSON.parse(row.data).metrics, title: row.title,
          pageType: row.page_type, contentId: row.content_id, capturedAt: row.captured_at,
        };
      }
    }
    return aggregateWechatDays(snapshots());
  },
  /**
   * 采集快照按天整合（防止快照表随每小时采集无限增长）。
   * 对 cutoff 日之前的快照，按「文章 + 自然日」折叠：保留当天最后一条（当天最终累计读数），
   * 把当天其余快照的指标合并进来后淘汰。天级趋势本来就只取每天最后一条，整合后口径不变；
   * 已是每天一条的历史不会被再次改动（幂等）。cutoff 默认是今天，即只整合今天之前的历史。
   */
  compactWechatSnapshots({ before = null, timeZone = snapshotTimeZone, frozen = [] } = {}) {
    const cutoffDay = snapshotLocalDay(before ?? new Date(), timeZone);
    if (!cutoffDay) return { scanned: 0, kept: 0, deleted: 0, days: 0, cutoffDay: null };
    const rows = db.prepare(`SELECT id, content_id, data, captured_at
      FROM wechat_content_snapshots ORDER BY content_id, captured_at, created_at`).all();
    const byContent = new Map();
    for (const row of rows) {
      const day = snapshotLocalDay(row.captured_at, timeZone);
      if (!day) continue;
      const byDay = byContent.get(row.content_id) ?? new Map();
      const bucket = byDay.get(day) ?? [];
      bucket.push(row);
      byDay.set(day, bucket);
      byContent.set(row.content_id, byDay);
    }
    const updates = [];
    const drop = [];
    const checkpoints = [];
    let kept = 0;
    let days = 0;
    const published = new Map(db.prepare(`SELECT id, json_extract(data,'$.publishedAt') AS publishedAt FROM wechat_contents`)
      .all().map(row => [row.id, row.publishedAt]));
    const pins = new Map();
    const results = new Map();
    for (const row of frozen) {
      if (!row?.reliable || !row.targetArticleId || !Number.isFinite(row.actualReads) || row.actualReads < 0 || !Number.isFinite(Date.parse(row.capturedAt))) continue;
      if (!results.has(row.targetArticleId)) results.set(row.targetArticleId, []);
      results.get(row.targetArticleId).push(row);
    }
    for (const row of db.prepare('SELECT content_id, hours, captured_at, snapshot_id AS id, metrics FROM wechat_evolution_checkpoints').iterate()) {
      if (!pins.has(row.content_id)) pins.set(row.content_id, []);
      pins.get(row.content_id).push({ ...checkpointReading(row), hours: row.hours });
    }
    for (const [id, byDay] of byContent) {
      const buckets = planSnapshotCompaction(id, byDay, cutoffDay, published.get(id), pins.get(id) || [], checkpoints, results.get(id) || []);
      for (const bucket of buckets) {
        const merged = bucket.map(item => item.entry).reduce(mergeWechatContent);
        const keeper = bucket.at(-1).row;
        const { capturedAt, ...payload } = merged;
        // 日末可能只采到点赞。合并值仍归到实际提供阅读次数的原始快照。
        const reading = toEvolutionSnapshot(merged);
        const sources = bucket.map(item => item.sample)
          .filter(s => s.reads != null && s.capturedAt === reading.capturedAt && s.reads === reading.reads)
          .sort((a,b) => snapshotOrderKey(a) < snapshotOrderKey(b) ? -1 : snapshotOrderKey(a) > snapshotOrderKey(b) ? 1 : 0);
        payload.readSnapshotId = sources[0]?.snapshotId;
        updates.push({ id: keeper.id, data: JSON.stringify(payload), capturedAt: capturedAt ?? keeper.captured_at });
        for (const { row } of bucket.slice(0, -1)) drop.push(row.id);
        kept += 1;
        days += 1;
      }
    }
    if (!updates.length) return { scanned: rows.length, kept: 0, deleted: 0, days: 0, cutoffDay };
    const update = db.prepare('UPDATE wechat_content_snapshots SET data = ?, captured_at = ? WHERE id = ?');
    const remove = db.prepare('DELETE FROM wechat_content_snapshots WHERE id = ?');
    const pin = db.prepare(`INSERT INTO wechat_evolution_checkpoints(content_id,hours,captured_at,deviation_ms,snapshot_id,metrics)
      VALUES (?,?,?,?,?,?) ON CONFLICT(content_id,hours) DO UPDATE SET captured_at=excluded.captured_at,
      deviation_ms=excluded.deviation_ms, snapshot_id=excluded.snapshot_id, metrics=excluded.metrics`);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const sample of checkpoints) pin.run(...sample);
      for (const item of updates) update.run(item.data, item.capturedAt, item.id);
      for (const id of drop) remove.run(id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return { scanned: rows.length, kept, deleted: drop.length, days, cutoffDay };
  },
  topicResearchRuns() { return db.prepare('SELECT data FROM topic_research ORDER BY created_at DESC LIMIT 30').all().map(row=>JSON.parse(row.data)); },
  saveTopicResearch(run) { db.prepare('INSERT OR REPLACE INTO topic_research (id,data,created_at) VALUES (?,?,?)').run(run.id,JSON.stringify(run),run.createdAt); return run; },
  wechatResearchTitles() { return db.prepare('SELECT data FROM wechat_articles').all().map(row=>JSON.parse(row.data).title).filter(Boolean); },
  wechatResearchSnapshots() {
    return db.prepare(`SELECT coalesce(p.linked_id,s.content_id) AS content_id,s.data,s.captured_at,c.data AS content_data
      FROM wechat_content_snapshots s JOIN wechat_contents c ON c.id=s.content_id
      LEFT JOIN wechat_publication_pairs p ON p.partial_id=s.content_id ORDER BY s.captured_at,s.created_at`).all().map(row => {
      const { title, publishedAt, pageType } = JSON.parse(row.content_data);
      return { ...JSON.parse(row.data), title, publishedAt, pageType, contentId:row.content_id, capturedAt:row.captured_at };
    });
  },
  wechatSyncRuns({ limit = 50 } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return db.prepare('SELECT data FROM wechat_sync_runs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit).map(row => {
        const run = JSON.parse(row.data);
        for (const change of run.changes ?? []) {
          if (Array.isArray(change.metrics)) change.metrics = normalizeMetricChanges(change.metrics);
        }
        return run;
      });
  },
  wechatContentSnapshots(contentId, { limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    return db.prepare(`SELECT data, captured_at, created_at FROM wechat_content_snapshots
      WHERE content_id IN (SELECT content_id FROM wechat_article_sources WHERE article_id = ?)
      ORDER BY captured_at DESC, created_at DESC, id DESC LIMIT ?`)
      .all(contentId, safeLimit)
      .map(row => ({ ...JSON.parse(row.data), capturedAt: row.captured_at, createdAt: row.created_at }));
  },
  // 每篇只走一次 content_id 索引。批次时间可能在窗口外，必须按对应阅读指标的实测时间筛选。
  wechatEvolutionSnapshots(ids, windows) {
    const batches = new Map(ids.map(id => [id, []]));
    const ranges = new Map();
    for (const { id, start, end } of windows) {
      if (!batches.has(id)) continue;
      if (!ranges.has(id)) ranges.set(id, []);
      ranges.get(id).push([Date.parse(start), Date.parse(end)]);
    }
    if (!ranges.size) return batches;
    const args = JSON.stringify([...ranges.keys()]);
    const pins = db.prepare(`SELECT a.article_id AS content_id, captured_at, snapshot_id AS id, metrics
      FROM wechat_article_sources a JOIN wechat_evolution_checkpoints USING (content_id)
      WHERE a.article_id IN (SELECT value FROM json_each(?)) ORDER BY a.article_id, hours`);
    const query = db.prepare(`SELECT a.article_id AS content_id, captured_at, data, id
      FROM wechat_article_sources a JOIN wechat_content_snapshots USING (content_id)
      WHERE a.article_id IN (SELECT value FROM json_each(?)) ORDER BY a.article_id, captured_at DESC`);
    const seen = new Set(), saved = new Set();
    function add(id, { capturedAt, snapshotId, metrics, reads }, pinned, compacted) {
      const time = Date.parse(capturedAt);
      if (reads == null || !ranges.get(id).some(([start, end]) => time >= start && time <= end)) return;
      const observation = JSON.stringify([id, time, reads]);
      const key = JSON.stringify([snapshotId, observation]);
      if (seen.has(key) || (compacted && saved.has(observation))) return;
      if (pinned) saved.add(observation);
      seen.add(key);
      batches.get(id).push({ capturedAt, metrics, snapshotId });
    }
    for (const row of pins.iterate(args)) add(row.content_id, checkpointReading(row), true, false);
    for (const row of query.iterate(args)) {
      const data = JSON.parse(row.data);
      add(row.content_id, snapshotReading(row, data), false, Boolean(data.readSnapshotId));
    }
    for (const list of batches.values()) list.sort((a,b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
    return batches;
  },
  // 批量版：一次查回多个文章的快照，避免进化记忆按篇调用造成的 N+1。
  wechatContentSnapshotsBatch(contentIds, { limit = 100 } = {}) {
    const ids = [...new Set((Array.isArray(contentIds) ? contentIds : []).map(id => String(id ?? '')).filter(Boolean))];
    const result = new Map(ids.map(id => [id, []]));
    if (!ids.length) return result;
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const placeholders = ids.map(() => '?').join(',');
    const rows = db.prepare(`SELECT article_id AS content_id, data, captured_at, created_at FROM (
      SELECT a.article_id, data, captured_at, created_at,
        row_number() OVER (PARTITION BY a.article_id ORDER BY captured_at DESC, created_at DESC, id DESC) AS position
      FROM wechat_article_sources a JOIN wechat_content_snapshots USING (content_id) WHERE a.article_id IN (${placeholders})
    ) WHERE position <= ? ORDER BY article_id, position`).iterate(...ids, safeLimit);
    for (const row of rows) {
      const list = result.get(row.content_id);
      list.push({ ...JSON.parse(row.data), capturedAt: row.captured_at, createdAt: row.created_at });
    }
    return result;
  },
  saveWechatSync(normalizedPayload, runId, { audit = false, browser = false, capped = false, stalled = false, analysisTotal = 0 } = {}) {
    const createdAt = new Date().toISOString();
    const run = {
      id: runId,
      sourceUrl: normalizedPayload.sourceUrl,
      pageType: normalizedPayload.pageType,
      sourcePageTitle: normalizedPayload.sourcePageTitle,
      accountId: normalizedPayload.accountId,
      capturedAt: normalizedPayload.capturedAt,
      itemCount: normalizedPayload.items.length,
      status: 'succeeded',
      insertedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      changes: [],
      createdAt,
    };
    db.exec('BEGIN IMMEDIATE');
    try {
      const recordsByAlias = new Map();
      const removeFromIndex = record => {
        for (const key of record.aliases) recordsByAlias.get(key)?.delete(record);
      };
      const indexRecord = (record, observedAliases = []) => {
        record.aliases = new Set([record.identity_key, ...observedAliases, ...wechatContentIdentityKeys(normalizedPayload.accountId, record.data, record.data.pageType)]);
        for (const key of record.aliases) {
          if (!recordsByAlias.has(key)) recordsByAlias.set(key, new Set());
          recordsByAlias.get(key).add(record);
        }
      };
      const { accountId, pageType } = normalizedPayload;
      const records = db.prepare('SELECT id, identity_key, data, first_seen_at, last_seen_at FROM wechat_contents WHERE account_id = ?').all(accountId);
      for (const record of records) record.data = JSON.parse(record.data);
      const matchesByItem = pageType === 'published' ? publishedLinkMatches(normalizedPayload.items,
        records.map(r => r.data).filter(data => data.pageType === 'published')) : new Map();
      // 若先见到无链接卡片，原编号也可被随后出现的原文键命中。
      for (const record of records) {
        const linked = matchesByItem.get(record.data);
        indexRecord(record, linked ? [wechatContentIdentityKeys(accountId, linked, pageType)[0]] : []);
      }
      const itemsByIdentity = new Map();
      const aliasesByIdentity = new Map();
      for (const raw of normalizedPayload.items) {
        if (!isWechatArticleTitle(raw.title)) { run.skippedCount += 1; continue; }
        const linked = matchesByItem.get(raw);
        const item = linked ? { ...raw, url: linked.url, externalId: linked.externalId,
          identityKey: wechatContentIdentityKeys(accountId, linked, pageType)[0] } : raw;
        const aliases = aliasesByIdentity.get(item.identityKey) || new Set();
        for (const key of wechatContentIdentityKeys(accountId, raw, pageType)) aliases.add(key);
        aliasesByIdentity.set(item.identityKey, aliases);
        const previous = itemsByIdentity.get(item.identityKey);
        itemsByIdentity.set(item.identityKey, previous ? { ...mergeWechatContent(previous, item), identityKey: item.identityKey } : item);
        if (previous) run.skippedCount += 1;
      }
      run.itemCount = itemsByIdentity.size;
      const previousPairs = pairedArticles(accountId);
      const saved = new Map();
      for (const item of itemsByIdentity.values()) {
        const urlIdentity = wechatArticleIdentity(item.url);
        const matches = new Set(wechatContentIdentityKeys(normalizedPayload.accountId, item, normalizedPayload.pageType)
          .flatMap(key => [...(recordsByAlias.get(key) || [])])
          .filter(record => !urlIdentity || !wechatArticleIdentity(record.data.url) || wechatArticleIdentity(record.data.url) === urlIdentity));
        let candidates = [...matches].sort((left, right) => left.first_seen_at.localeCompare(right.first_seen_at));
        if (!urlIdentity && new Set(candidates.map(record => wechatArticleIdentity(record.data.url)).filter(Boolean)).size > 1) {
          // A reused DOM row ID without an article URL cannot identify one of several articles.
          candidates = candidates.filter(record => !wechatArticleIdentity(record.data.url));
        }
        let existing = candidates.find(record => record.identity_key === item.identityKey)
          || (urlIdentity && candidates.find(record => wechatArticleIdentity(record.data.url) === urlIdentity)) || candidates[0];
        const incomingData = {
          accountId: normalizedPayload.accountId,
          externalId: item.externalId || null,
          title: item.title,
          author: item.author,
          summary: item.summary,
          url: item.url,
          publishedAt: item.publishedAt,
          metrics: item.metrics,
          ...(pageType === 'published' && {
            observed: observedFields(item),
            observedMetrics: metricDefinitions.filter(({ id }) => latestMetricValue(item.metrics, id) !== null).map(({id}) => id),
          }),
          sourceUrl: normalizedPayload.sourceUrl,
          pageType: normalizedPayload.pageType,
          sourcePageTitle: normalizedPayload.sourcePageTitle,
          capturedAt: normalizedPayload.capturedAt,
        };
        let data = mergeWechatContent(existing?.data || {}, incomingData);
        let identityKey = wechatContentIdentityKeys(normalizedPayload.accountId, data, data.pageType)[0];
        // A partial observation may recover its URL from a legacy duplicate. Update
        // the canonical key's existing owner instead of moving the duplicate onto it.
        const canonicalOwner = [...(recordsByAlias.get(identityKey) || [])].find(record => record.identity_key === identityKey);
        if (canonicalOwner && canonicalOwner !== existing) {
          existing = canonicalOwner;
          data = mergeWechatContent(existing.data, incomingData);
          identityKey = wechatContentIdentityKeys(normalizedPayload.accountId, data, data.pageType)[0];
        }
        // Reuse one unambiguous identity without deleting pre-existing records or history.
        if (urlIdentity && !existing?.data.url && item.externalId) data.externalId = item.externalId;
        if (existing) removeFromIndex(existing);
        const id = existing?.id ?? randomUUID();
        const firstSeenAt = existing ? [existing.first_seen_at, normalizedPayload.capturedAt].sort()[0] : normalizedPayload.capturedAt;
        const lastSeenAt = existing ? [existing.last_seen_at, createdAt].sort().at(-1) : createdAt;
        db.prepare(`
          INSERT INTO wechat_contents (id, identity_key, account_id, page_type, source_url, data, first_seen_at, last_seen_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            identity_key = excluded.identity_key,
            account_id = excluded.account_id,
            page_type = excluded.page_type,
            source_url = excluded.source_url,
            data = excluded.data,
            first_seen_at = excluded.first_seen_at,
            last_seen_at = excluded.last_seen_at
        `).run(id, identityKey, normalizedPayload.accountId, data.pageType, data.sourceUrl, JSON.stringify(data), firstSeenAt, lastSeenAt);
        indexRecord({ id, identity_key: identityKey, data, first_seen_at: firstSeenAt, last_seen_at: lastSeenAt }, [...(existing?.aliases || []), ...(aliasesByIdentity.get(item.identityKey) || [])]);
        const snapshot = { metrics: item.metrics, title: item.title, summary: item.summary, publishedAt: item.publishedAt, capturedAt: normalizedPayload.capturedAt };
        const previousSnapshot = db.prepare('SELECT data, captured_at FROM wechat_content_snapshots WHERE content_id = ? AND run_id = ?').get(id, runId);
        const { capturedAt: snapshotCapturedAt, ...snapshotData } = previousSnapshot
          ? mergeWechatContent({ ...JSON.parse(previousSnapshot.data), capturedAt: previousSnapshot.captured_at }, snapshot)
          : snapshot;
        db.prepare(`INSERT INTO wechat_content_snapshots (id, content_id, run_id, data, captured_at, created_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(content_id, run_id) DO UPDATE SET data = excluded.data, captured_at = excluded.captured_at`)
          .run(randomUUID(), id, runId, JSON.stringify(snapshotData), snapshotCapturedAt, createdAt);
        if (saved.has(id)) {
          run.skippedCount += 1;
          run.itemCount -= 1;
          saved.get(id).data = data;
        } else saved.set(id, { previous: previousPairs.get(id) ?? existing?.data, data });
        if (pageType === 'published') saved.get(id).observed = observedFields(snapshotData);
      }
      if (pageType === 'published') {
        const observations = [...saved.values()].map(row => row.observed);
        run.coverage = Object.fromEntries(Object.keys(observedFields({})).map(key =>
          [key, observations.filter(fields => fields[key]).length]));
        run.shareCoverage = run.coverage.shares;
        run.undatedCount = run.itemCount - run.coverage.publishedAt;
        run.recoveredDates = 0;
        if (capped) run.capped = true;
        if (stalled) run.stalled = true;
        const required = browser ? Object.keys(coreFields) : ['publishedAt'];
        if (stalled || capped || required.some(key => run.coverage[key] < run.itemCount)
          || observations.some(o => !o.reads && !o.readers && !o.likes && !o.shares && !o.favorites && !o.recommenders && !o.commenters)) {
          run.status = 'partial';
        }
      }
      if (pageType === 'analytics' && analysisTotal) {
        run.analysisTotal = analysisTotal;
        if (run.itemCount < analysisTotal || normalizedPayload.items.some(item => item.metrics.length < 2)) run.status = 'partial';
      }
      refreshPublicationPairs(accountId);
      // 整批落库后才对比列表所见的前后值。旧库较新的读数也可能来自无链接行。
      const currentPairs = pairedArticles(accountId);
      for (const [contentId, { previous, data }] of saved) {
        const current = currentPairs.get(contentId) ?? data;
        if (pageType === 'published' && previous && !previous.publishedAt && current.publishedAt) run.recoveredDates++;
        const metrics = collectMetricChanges(previous?.metrics, current.metrics);
        if (!previous) run.insertedCount += 1;
        else if (metrics.length || (analysisTotal && current.metrics.some(metric => metric.period?.startsWith('post30d:')
          && !previous.metrics?.some(old => old.name === metric.name && old.period === metric.period && old.value === metric.value)))) {
          run.updatedCount += 1;
        }
        if (metrics.length && run.changes.length < MAX_RUN_CHANGES) {
          run.changes.push({ action: previous ? 'updated' : 'inserted', contentId,
            title: current.title || '', url: current.url || '', metrics });
        }
      }
      db.prepare('INSERT INTO wechat_sync_runs (id, data, created_at) VALUES (?, ?, ?)').run(runId, JSON.stringify(run), createdAt);
      if (audit) this.addAudit({
        id: randomUUID(), action: 'wechat.content_synced', actor: 'server-browser', targetId: runId,
        detail: `采集 ${run.itemCount} 条公众号内容`, createdAt,
      });
      db.exec('COMMIT');
      return run;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  },
};
