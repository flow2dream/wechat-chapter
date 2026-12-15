// 与原有记忆目录一起迁移。每次同步事务都关闭连接，换机导入替换目录后不会读到旧库。
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { sampleFingerprint, targetReads } from './evolution-evidence.js';
import { replayReview } from './evolution-tracks.js';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
function parse(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

const text = value => value == null || typeof value === 'string';
const numeric = value => value == null || Number.isFinite(value);
const timestamp = value => value == null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
const snapshotId = value => text(value) || Number.isSafeInteger(value);
const ids = value => value == null || (Array.isArray(value) && value.every(id => typeof id === 'string'));
const bases = ['24h', '72h', 'total'];
export const analysisDigest = markdown => createHash('sha256').update(markdown.trim()).digest('hex');
function validArticle([id, data]) {
  return object(data) && typeof id === 'string' && id && data.id === id && [data.title, data.note, data.url].every(text)
    && timestamp(data.publishedAt) && [data.reads, data.readers, data.likes, data.favorites, data.shares].every(n => numeric(n) && (n == null || n >= 0));
}

function validSamples(group) {
  return Array.isArray(group) && group.every(s => object(s) && typeof s.id === 'string' && text(s.title)
    && Number.isFinite(s.reads) && s.reads >= 0 && timestamp(s.publishedAt) && timestamp(s.capturedAt)
    && numeric(s.ageHours) && snapshotId(s.snapshotId)
    && object(s.tags) && Object.values(s.tags).every(text));
}

export function validSnapshotHeader(snapshot) {
  if (!object(snapshot) || !bases.includes(snapshot.basis) || !Number.isInteger(snapshot.count) || snapshot.count < 0
    || !numeric(snapshot.baseline) || (snapshot.days != null && !(Number.isInteger(snapshot.days) && snapshot.days > 0))
    || (snapshot.truncated !== undefined && typeof snapshot.truncated !== 'boolean')
    || ((snapshot.incompleteList !== undefined || snapshot.incompleteBases !== undefined) && (
      typeof snapshot.incompleteList !== 'boolean' || !Array.isArray(snapshot.incompleteBases)
      || !snapshot.incompleteBases.every(k => bases.includes(k)) || (snapshot.requestedDays > snapshot.days && !snapshot.incompleteList)
      || snapshot.truncated !== (snapshot.incompleteList || snapshot.incompleteBases.includes(snapshot.basis))))
    || (snapshot.requestedDays !== undefined && (!Number.isInteger(snapshot.requestedDays) || snapshot.requestedDays < snapshot.days
      || (snapshot.requestedDays > snapshot.days && !snapshot.truncated)))
    || (snapshot.fingerprints !== undefined && (!object(snapshot.fingerprints) || snapshot.fingerprints[snapshot.basis] !== snapshot.fingerprint
      || !Object.entries(snapshot.fingerprints).every(([key, value]) => bases.includes(key) && typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))))
    || (snapshot.source != null && !['saved','markdown'].includes(snapshot.source)) || !timestamp(snapshot.at)
    || (snapshot.count ? !(snapshot.baseline >= 0 && snapshot.baseline != null) : snapshot.baseline != null)) return false;
  return snapshot.source === 'markdown' ? !snapshot.fingerprint : typeof snapshot.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(snapshot.fingerprint);
}

function validSnapshot(snapshot, samples) {
  if (snapshot === null) return Array.isArray(samples);
  if (!validSnapshotHeader(snapshot)) return false;
  // 旧 Markdown 只有摘要，没有可回放的分组。
  if (Array.isArray(samples)) return !snapshot.fingerprints;
  const group = samples[snapshot.basis];
  if (!group || group.length !== snapshot.count || sampleFingerprint(group) !== snapshot.fingerprint) return false;
  const values = group.map(r => r.reads).sort((a,b) => a - b);
  const middle = Math.floor(values.length / 2);
  const baseline = values.length ? (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2 : null;
  if (!Object.hasOwn(snapshot, 'fingerprints')) return snapshot.baseline === baseline || (baseline != null && snapshot.baseline === Math.round(baseline));
  if (baseline !== snapshot.baseline) return false;
  const hashes = snapshot.fingerprints;
  return object(hashes) && Object.keys(hashes).length === Object.keys(samples).length
    && Object.entries(samples).every(([basis, rows]) => hashes[basis] === (basis === snapshot.basis ? snapshot.fingerprint : sampleFingerprint(rows)));
}

function decodeReview(row) {
  const snapshot = parse(row.snapshot), samples = parse(row.samples), evidence = parse(row.evidence);
  const wording = parse(row.wording);
  const complete = (object(samples) || (Array.isArray(samples) && !samples.length))
    && Object.entries(samples).every(([basis, group]) => bases.includes(basis) && validSamples(group)) && validSnapshot(snapshot, samples);
  const checked = Array.isArray(evidence) ? evidence.filter(e => object(e) && typeof e.id === 'string' && typeof e.claim === 'string'
    && bases.includes(e.basis) && ['supported','rejected','pending'].includes(e.verdict)
    && [e.dimension, e.value, e.reference, e.topic, e.reason, e.status, e.definition, e.operator, e.metric, e.referenceMode].every(text)
    && [e.threshold, e.count, e.referenceCount, e.medianReads, e.baseline, e.lift, e.matchedLift].every(numeric)
    && ids(e.articleIds) && ids(e.referenceArticleIds)
    && (!Object.hasOwn(e, 'readings') ? !snapshot?.fingerprints : Array.isArray(e.readings) && e.readings.every(r => object(r)
      && typeof r.id === 'string' && Number.isFinite(r.reads) && r.reads >= 0 && timestamp(r.capturedAt) && timestamp(r.publishedAt)
      && snapshotId(r.snapshotId) && text(r.topic) && text(r.label)))) : [];
  const validEvidence = Array.isArray(evidence) && (!evidence.length || checked.length > 0);
  const validWording = (Array.isArray(wording) && !wording.length) || (object(wording) && text(wording.apply)
    && Array.isArray(wording.items) && wording.items.every(w => object(w) && typeof w.point === 'string' && text(w.verification) && text(w.articleId)));
  const intact = typeof row.markdown === 'string' && row.digest === analysisDigest(row.markdown);
  const invalid = !intact || !complete || !validEvidence || !validWording || !Number.isFinite(Date.parse(row.created));
  return { id: row.id, digest: row.digest, createdAt: row.created, snapshot: complete ? snapshot : null, invalid,
    invalidEvidence: validEvidence && checked.length !== evidence.length, evidence: checked,
    samples: complete ? samples : {}, wording: validWording && object(wording) ? wording : {} };
}

// 首次结果按插入顺序确定。保留坏记录所在的位置，避免更正后的成绩顶替原始成绩。
function frozenResult(row, now, prediction) {
  const ev = parse(row.data);
  const invalid = { invalidResult: true, scope: 'article', targetArticleId: row.article, reliable: false, suggestedStatus: 'pending' };
  if (!object(ev) || !['24h','72h'].includes(ev.basis) || ![ev.title,ev.dueAt,ev.capturedAt,ev.frozenAt,ev.publishedAt,ev.boundAt,ev.reason,ev.baselineSource].every(text)
    || !numeric(ev.ageHours) || !numeric(ev.lift) || !snapshotId(ev.snapshotId)
    || ![ev.baseline, ev.expectedLift, ev.actualReads, ev.threshold].every(Number.isFinite)) return invalid;
  const due = Date.parse(ev?.dueAt), captured = Date.parse(ev?.capturedAt), frozen = Date.parse(ev?.frozenAt);
  const published = due - parseInt(ev?.basis, 10) * 3600000;
  const version = ev?.ruleVersion ?? 1;
  const lift = ev?.expectedLift;
  const validGoal = version === 2 ? ['gt','gte','lt','lte'].includes(ev.operator)
    && ev.direction === (ev.operator.startsWith('g') ? 1 : -1)
    && ev.threshold === targetReads({ ...ev, baselineReads: ev.baseline })
    : version === 1 && !ev?.operator && ev?.threshold === (ev?.direction === 1
      ? Math.ceil(ev.baseline * (1 + lift) - 1e-9) : Math.floor(ev?.baseline * (1 - lift) + 1e-9));
  const matches = !prediction || (prediction.basis === ev?.basis && prediction.baselineReads === ev?.baseline
    && prediction.expectedLift === lift && (prediction.ruleVersion ?? 1) === version && Date.parse(prediction.createdAt) <= published
    && (version === 1 || (prediction.operator === ev.operator && prediction.targetReads === ev.threshold)));
  const hit = ev?.direction === 1 ? ev.actualReads >= ev.threshold : ev?.actualReads <= ev?.threshold;
  if (ev?.scope === 'article' && ev.reliable === true && ev.targetArticleId === row.article && ['24h','72h'].includes(ev.basis)
    && validGoal && matches && Number.isFinite(lift) && lift >= 0 && lift <= (ev.direction === 1 ? 5 : 1)
    && [1,-1].includes(ev.direction) && Number.isFinite(ev.baseline) && ev.baseline > 0
    && Number.isFinite(ev.actualReads) && ev.actualReads >= 0 && Number.isFinite(ev.threshold) && ev.threshold >= 0
    && ev.suggestedStatus === (hit ? 'confirmed' : 'missed') && Math.abs(captured - due) <= 3600000
    && frozen >= due + 3600000 && frozen <= now && ((!ev.publishedAt && version === 1) || Date.parse(ev.publishedAt) === published)
    && (!ev.boundAt || (Date.parse(ev.boundAt) >= published && Date.parse(ev.boundAt) <= frozen))) {
    return { ...ev, binding: !ev.boundAt ? 'unknown' : Date.parse(ev.boundAt) >= due ? 'late' : 'before' };
  }
  return invalid;
}

export function createEvolutionHistory(root, now) {
  const file = () => join(root(), 'history.sqlite');
  let active = null;
  const read = (fallback, fn) => {
    if (active) return fn(active);
    if (!existsSync(file())) return fallback;
    const db = new DatabaseSync(file(), { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  };
  // 联动保存期间的读取（包括首次成绩冻结）必须看得见本轮尚未提交的变更。
  function write(fn, restoreFiles) {
    if (active) return fn(active);
    const db = new DatabaseSync(file());
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY, created TEXT, digest TEXT, snapshot TEXT, evidence TEXT, markdown TEXT, samples TEXT, wording TEXT
      );
      CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS results (prediction TEXT, article TEXT, data TEXT, PRIMARY KEY(prediction,article));
      CREATE TABLE IF NOT EXISTS changes (created TEXT, kind TEXT, target TEXT, data TEXT);
      CREATE INDEX IF NOT EXISTS changes_target ON changes(kind,target);
      CREATE TABLE IF NOT EXISTS decision_events (seq INTEGER PRIMARY KEY, target TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS decision_target ON decision_events(target,seq);
      BEGIN IMMEDIATE;`);
      active = db;
      const value = fn(db);
      db.exec('COMMIT');
      return value;
    } catch (error) {
      // 释放写锁前恢复文件，防止后续写入被本次回滚覆盖。
      try { restoreFiles?.(); }
      catch (restoreError) { throw new AggregateError([error, restoreError], '保存失败，部分记忆文件需要从备份恢复'); }
      finally { if (db.isTransaction) db.exec('ROLLBACK'); }
      throw error;
    } finally { active = null; db.close(); }
  }
  const stamp = () => new Date(now()).toISOString();
  function replayRows(db, records) {
    const rows = Array.from(records, decodeReview);
    // 老版样本没有 publishedAt，只按相同文章 ID 回查一次历史档案，不从显示用的 ageHours 反推。
    const legacy = rows.filter(r => r.evidence.some(e => !e.readings)).flatMap(r => Object.values(r.samples).flat()).filter(s => s.id && !s.publishedAt);
    if (legacy.length) {
      const dates = new Map(db.prepare(`SELECT id,data FROM articles
        WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...new Set(legacy.map(s => s.id))]))
        .map(item => [item.id, parse(item.data)]).filter(validArticle).map(([id, data]) => [id, data.publishedAt]));
      for (const item of legacy) item.publishedAt = dates.get(item.id);
    }
    const at = now();
    return rows.map(row => replayReview(row, at));
  }
  return {
    transaction: write,
    // 旧版尚未创建历史库时无需补建。已有库必须能按当前列顺序写入，且能按主键去重。
    validateForImport() {
      read(null, db => {
        if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('history.sqlite 完整性检查失败');
        const schema = {
          reviews: ['id created digest snapshot evidence markdown samples wording', 'id'],
          articles: ['id data', 'id'],
          results: ['prediction article data', 'prediction article'],
          changes: ['created kind target data', ''],
        };
        const columns = db.prepare('SELECT name, pk FROM pragma_table_info(?) ORDER BY cid');
        if (columns.all('decision_events').length) schema.decision_events = ['seq target data', 'seq'];
        for (const [table, [names, key]] of Object.entries(schema)) {
          const rows = columns.all(table);
          const primary = rows.filter(r => r.pk).sort((a, b) => a.pk - b.pk).map(r => r.name).join(' ');
          if (primary !== key || rows.map(r => r.name).join(' ') !== names) throw new Error(`history.sqlite 中的 ${table} 表结构不兼容`);
        }
      });
    },
    // 老版迁移包没有决策表。平时只读每项的最新版本，按需回看某项的完整变更。
    decisionRows(id) {
      return read([], db => {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_events'").get()) return [];
        const entries = id ? db.prepare('SELECT target,data FROM decision_events WHERE target=? ORDER BY seq DESC').all(id)
          : db.prepare('SELECT target,data FROM decision_events WHERE seq IN (SELECT MAX(seq) FROM decision_events GROUP BY target)').all();
        return entries.map(r => ({ target:r.target, record:parse(r.data) }));
      });
    },
    recordDecisions(items) {
      if (!items.length) return;
      write(db => {
        const insert = db.prepare('INSERT INTO decision_events(target,data) VALUES (?,?)');
        for (const item of items) insert.run(item.id, JSON.stringify(item));
      });
    },
    saveArticles(rows) {
      if (!rows.some(row => row?.id)) return;
      write(db => {
        const upsert = db.prepare(`INSERT INTO articles(id,data) VALUES (?,?)
          ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE data<>excluded.data`);
        for (const item of rows) if (item?.id) upsert.run(item.id, JSON.stringify(item));
      });
    },
    articles(ids) {
      if (!ids.length) return new Map();
      return read(new Map(), db => new Map(db.prepare(`SELECT id,data FROM articles WHERE id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify(ids)).map(row => [row.id, parse(row.data)]).filter(validArticle)));
    },
    articleTitles() {
      return read([], db => db.prepare('SELECT id,data FROM articles').all()
        .map(row => [row.id,parse(row.data)]).filter(validArticle).map(([id,row]) => ({ id, title:row.title })));
    },
    saveReview({ markdown, digest, snapshot, samples, evidence, wording = [], created }) {
      return write(db => {
        const previous = db.prepare('SELECT * FROM reviews ORDER BY rowid DESC LIMIT 1').get();
        const facts = JSON.stringify(evidence);
        const phrases = JSON.stringify(wording);
        const observations = JSON.stringify(samples);
        const before = parse(previous?.snapshot);
        if (previous?.digest === digest && !decodeReview(previous).invalid && before?.fingerprint === snapshot?.fingerprint
          && before?.days === snapshot?.days && before?.basis === snapshot?.basis && before?.truncated === snapshot?.truncated
          && before?.requestedDays === snapshot?.requestedDays && before?.incompleteList === snapshot?.incompleteList
          && JSON.stringify(before?.incompleteBases) === JSON.stringify(snapshot?.incompleteBases) && previous.samples === observations
          && previous.evidence === facts && previous.wording === phrases) return { id: previous.id, snapshot: before };
        const id = randomUUID();
        db.prepare('INSERT INTO reviews VALUES (?,?,?,?,?,?,?,?)').run(id, created || stamp(), digest,
          JSON.stringify(snapshot), facts, markdown, observations, phrases);
        return { id, snapshot };
      });
    },
    reviews() {
      return read([], db => replayRows(db, db.prepare('SELECT * FROM reviews ORDER BY rowid DESC').iterate()));
    },
    articleReviews(id) {
      return read([], db => db.prepare(`SELECT r.id,r.created AS createdAt FROM reviews r WHERE EXISTS (
        SELECT 1 FROM json_tree(CASE WHEN json_valid(r.samples) THEN r.samples END) s WHERE s.key='id' AND s.value=?
      ) ORDER BY r.rowid DESC`).all(id));
    },
    review(id) {
      return read(null, db => {
        const row = db.prepare('SELECT * FROM reviews WHERE id=?').get(id);
        if (!row) return null;
        return { ...replayRows(db, [row])[0], markdown: typeof row.markdown === 'string' ? row.markdown : '' };
      });
    },
    results(predictions = []) {
      const known = new Map(predictions.map(p => [p.id, p]));
      return read(new Map(), db => new Map(db.prepare('SELECT prediction,article,data FROM results ORDER BY rowid').all()
        .map(r => [JSON.stringify([r.prediction, r.article]), frozenResult(r, now(), known.get(r.prediction))])));
    },
    pinResults(predictions) {
      const ready = predictions.filter(p => p.evaluation?.reliable && p.evaluation.scope === 'article'
        && !p.evaluation.frozenAt && Date.parse(p.evaluation.dueAt) + 3600000 <= now());
      if (!ready.length) return false;
      write(db => {
        const insert = db.prepare('INSERT OR IGNORE INTO results VALUES (?,?,?)');
        for (const p of ready) insert.run(p.id, p.targetArticleId, JSON.stringify({ ...p.evaluation, frozenAt: stamp(), provisional: false }));
      });
      return true;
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
        .all(kind, id).map(row => {
          const data = parse(row.data);
          const valid = data?.id === id && timestamp(row.created) && (kind !== 'prediction' || (
            [data.previous, data.targetArticleId, data.reason].every(text) && timestamp(data.boundAt)
            && ['human','agent','ai'].includes(data.actor) && ['pending','confirmed','missed'].includes(data.status)
            && (data.previousStatus == null || ['pending','confirmed','missed'].includes(data.previousStatus))
            && (data.action == null || data.action === 'archive')));
          return valid ? { ...data, at: row.created } : { at: row.created, invalid: true };
        }));
    },
  };
}
