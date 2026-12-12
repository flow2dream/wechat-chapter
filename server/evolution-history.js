// 与原有记忆目录一起迁移。每次同步事务都关闭连接，换机导入替换目录后不会读到旧库。
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createEvolutionHistory(root, now) {
  const file = () => join(root(), 'history.sqlite');
  const read = (fallback, fn) => {
    if (!existsSync(file())) return fallback;
    const db = new DatabaseSync(file(), { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  };
  function write(fn) {
    const db = new DatabaseSync(file());
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, created TEXT, digest TEXT, snapshot TEXT, evidence TEXT, markdown TEXT, samples TEXT, wording TEXT
      );
      CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS results (prediction TEXT, article TEXT, data TEXT, PRIMARY KEY(prediction,article));
      CREATE TABLE IF NOT EXISTS changes (created TEXT, kind TEXT, target TEXT, data TEXT);
      CREATE INDEX IF NOT EXISTS changes_target ON changes(kind,target);
      BEGIN IMMEDIATE;`);
      const value = fn(db);
      db.exec('COMMIT');
      return value;
    } finally { db.close(); }
  }
  const stamp = () => new Date(now()).toISOString();
  return {
    saveArticles(rows) {
      if (!rows.some(row => row.id)) return;
      write(db => {
        const upsert = db.prepare(`INSERT INTO articles(id,data) VALUES (?,?)
          ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE data<>excluded.data`);
        for (const item of rows) if (item.id) upsert.run(item.id, JSON.stringify(item));
      });
    },
    articles(ids) {
      if (!ids.length) return new Map();
      return read(new Map(), db => new Map(db.prepare(`SELECT id,data FROM articles WHERE id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify(ids)).map(row => [row.id, JSON.parse(row.data)])));
    },
    saveReview({ markdown, digest, snapshot, samples, evidence, wording = [], created }) {
      return write(db => {
        const previous = db.prepare('SELECT id,digest,snapshot,evidence,wording FROM reviews ORDER BY rowid DESC LIMIT 1').get();
        const facts = JSON.stringify(evidence);
        const phrases = JSON.stringify(wording);
        if (previous?.digest === digest && JSON.parse(previous.snapshot)?.fingerprint === snapshot?.fingerprint
          && JSON.parse(previous.snapshot)?.days === snapshot?.days && JSON.parse(previous.snapshot)?.basis === snapshot?.basis
          && previous.evidence === facts && previous.wording === phrases) return previous.id;
        const id = randomUUID();
        db.prepare('INSERT INTO reviews VALUES (?,?,?,?,?,?,?,?)').run(id, created || stamp(), digest,
          JSON.stringify(snapshot), facts, markdown, JSON.stringify(samples), phrases);
        return id;
      });
    },
    reviews() {
      return read([], db => db.prepare('SELECT id,created,snapshot,evidence FROM reviews ORDER BY rowid DESC').all()
        .map(row => ({ id: row.id, createdAt: row.created, snapshot: JSON.parse(row.snapshot), evidence: JSON.parse(row.evidence) })));
    },
    articleReviews(id) {
      return read([], db => db.prepare(`SELECT r.id,r.created AS createdAt FROM reviews r WHERE EXISTS (
        SELECT 1 FROM json_each(r.samples) b, json_each(b.value) s WHERE json_extract(s.value,'$.id')=?
      ) ORDER BY r.rowid DESC`).all(id));
    },
    review(id) {
      return read(null, db => {
        const row = db.prepare('SELECT * FROM reviews WHERE id=?').get(id);
        if (!row) return null;
        return { id, createdAt: row.created, markdown: row.markdown, snapshot: JSON.parse(row.snapshot),
          samples: JSON.parse(row.samples), evidence: JSON.parse(row.evidence), wording: JSON.parse(row.wording) };
      });
    },
    results() {
      return read(new Map(), db => new Map(db.prepare('SELECT prediction,article,data FROM results').all()
        .map(r => [JSON.stringify([r.prediction, r.article]), JSON.parse(r.data)])));
    },
    pinResults(predictions) {
      const ready = predictions.filter(p => p.evaluation?.reliable && p.evaluation.scope === 'article'
        && !p.evaluation.frozenAt && Date.parse(p.evaluation.dueAt) + 3600000 <= now());
      if (!ready.length) return;
      write(db => {
        const insert = db.prepare('INSERT OR IGNORE INTO results VALUES (?,?,?)');
        for (const p of ready) insert.run(p.id, p.targetArticleId, JSON.stringify({ ...p.evaluation, frozenAt: stamp() }));
      });
    },
    record(kind, entries) {
      if (!entries.length) return;
      write(db => {
        const insert = db.prepare('INSERT INTO changes VALUES (?,?,?,?)');
        for (const entry of entries) insert.run(stamp(), kind, entry.id, JSON.stringify(entry));
      });
    },
    changes(kind, id) {
      return read([], db => db.prepare('SELECT created,data FROM changes WHERE kind=? AND target=? ORDER BY rowid DESC')
        .all(kind, id).map(row => ({ at: row.created, ...JSON.parse(row.data) })));
    },
  };
}
