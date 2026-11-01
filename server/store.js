import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = resolve(process.env.DATA_DIR ?? 'data', 'publisher.sqlite');
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS topics (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit_events (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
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
  CREATE TABLE IF NOT EXISTS wechat_sync_runs (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

const staticTopicMigration = 'migration:remove_static_topics';
if (!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(staticTopicMigration)) {
  for (const id of ['topic-01', 'topic-02', 'topic-03', 'topic-04', 'topic-05']) {
    db.prepare('DELETE FROM topics WHERE id = ?').run(id);
  }
  db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(staticTopicMigration, 'true', new Date().toISOString());
}

function rows(table, order = 'created_at DESC') {
  return db.prepare(`SELECT data FROM ${table} ORDER BY ${order}`).all().map(row => JSON.parse(row.data));
}

export const store = {
  topics: () => rows('topics'),
  getTopic(id) {
    const row = db.prepare('SELECT data FROM topics WHERE id = ?').get(id);
    return row ? JSON.parse(row.data) : null;
  },
  saveTopic(topic) {
    db.prepare('INSERT INTO topics (id, data, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(topic.id, JSON.stringify(topic), topic.createdAt ?? new Date().toISOString());
    return topic;
  },
  articles: () => rows('articles'),
  getArticle(id) {
    const row = db.prepare('SELECT data FROM articles WHERE id = ?').get(id);
    return row ? JSON.parse(row.data) : null;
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
  getSetting(key, fallback = null) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  },
  saveSetting(key, value) {
    const now = new Date().toISOString();
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(key, JSON.stringify(value), now);
    return value;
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
    return db.prepare(`SELECT id, data, first_seen_at, last_seen_at FROM wechat_contents ${where} ORDER BY last_seen_at DESC LIMIT ? OFFSET ?`)
      .all(...values, safeLimit, safeOffset)
      .map(row => ({ ...JSON.parse(row.data), id: row.id, firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at }));
  },
  wechatSyncRuns({ limit = 50 } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return db.prepare('SELECT data FROM wechat_sync_runs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit).map(row => JSON.parse(row.data));
  },
  wechatContentSnapshots(contentId, { limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    return db.prepare(`SELECT data, captured_at, created_at FROM wechat_content_snapshots
      WHERE content_id = ? ORDER BY captured_at DESC LIMIT ?`)
      .all(contentId, safeLimit)
      .map(row => ({ ...JSON.parse(row.data), capturedAt: row.captured_at, createdAt: row.created_at }));
  },
  saveWechatSync(normalizedPayload, runId) {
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
      createdAt,
    };
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of normalizedPayload.items) {
        const existing = db.prepare('SELECT id FROM wechat_contents WHERE identity_key = ?').get(item.identityKey);
        const id = existing?.id ?? randomUUID();
        const data = {
          accountId: normalizedPayload.accountId,
          externalId: item.externalId || null,
          title: item.title,
          author: item.author,
          summary: item.summary,
          url: item.url,
          publishedAt: item.publishedAt,
          metrics: item.metrics,
          sourceUrl: normalizedPayload.sourceUrl,
          pageType: normalizedPayload.pageType,
          sourcePageTitle: normalizedPayload.sourcePageTitle,
          capturedAt: normalizedPayload.capturedAt,
        };
        db.prepare(`
          INSERT INTO wechat_contents (id, identity_key, account_id, page_type, source_url, data, first_seen_at, last_seen_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(identity_key) DO UPDATE SET
            account_id = excluded.account_id,
            page_type = excluded.page_type,
            source_url = excluded.source_url,
            data = excluded.data,
            last_seen_at = excluded.last_seen_at
        `).run(id, item.identityKey, normalizedPayload.accountId, normalizedPayload.pageType, normalizedPayload.sourceUrl, JSON.stringify(data), existing ? createdAt : normalizedPayload.capturedAt, createdAt);
        db.prepare('INSERT INTO wechat_content_snapshots (id, content_id, run_id, data, captured_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(randomUUID(), id, runId, JSON.stringify({ metrics: item.metrics, title: item.title, summary: item.summary, publishedAt: item.publishedAt }), normalizedPayload.capturedAt, createdAt);
        if (existing) run.updatedCount += 1;
        else run.insertedCount += 1;
      }
      db.prepare('INSERT INTO wechat_sync_runs (id, data, created_at) VALUES (?, ?, ?)').run(runId, JSON.stringify(run), createdAt);
      db.exec('COMMIT');
      return run;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  },
};
