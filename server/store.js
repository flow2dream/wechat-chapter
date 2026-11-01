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
`);

const seeds = [
  { id: 'topic-01', title: 'AI 助手进入工作流：从问答工具到协作伙伴', category: '人工智能', score: 94, status: '推荐', angle: '聚焦真实工作流中的人机分工，比较效率提升与校验成本。', summary: '企业开始把生成式 AI 接入日常工作流程，价值重心从单轮问答转向任务协作。', sources: [{ label: '行业观察', url: 'https://example.com/ai-workflow', age: '2 小时前' }], tags: ['AI', '效率工具'], reading: '6 分钟', createdAt: '2026-11-01T08:00:00+08:00' },
  { id: 'topic-02', title: '小团队如何建立轻量内容知识库', category: '内容运营', score: 88, status: '推荐', angle: '给出从选题、素材到复盘的最小知识库搭建方法。', summary: '小团队不必先建设复杂系统，关键是让素材、文章和效果数据能互相找到。', sources: [{ label: '运营笔记', url: 'https://example.com/content-library', age: '昨天' }], tags: ['运营', '知识管理'], reading: '5 分钟', createdAt: '2026-11-01T07:30:00+08:00' },
  { id: 'topic-03', title: '多模态模型在品牌内容生产中的新用法', category: '人工智能', score: 82, status: '待评估', angle: '用一个品牌活动案例串联图文、短视频和审核流程。', summary: '多模态能力让内容生产从单一文本生成扩展到视觉与文案协同。', sources: [{ label: '产品更新', url: 'https://example.com/multimodal-brand', age: '昨天' }], tags: ['多模态', '品牌'], reading: '7 分钟', createdAt: '2026-10-31T18:00:00+08:00' },
  { id: 'topic-04', title: '把用户反馈转成下一篇文章的选题', category: '增长策略', score: 76, status: '待评估', angle: '拆解如何从评论、客服问答和搜索词中归纳内容需求。', summary: '读者主动提出的问题，可以成为更具体、更有长期价值的内容线索。', sources: [{ label: '增长案例', url: 'https://example.com/reader-feedback', age: '2 天前' }], tags: ['增长', '用户研究'], reading: '4 分钟', createdAt: '2026-10-31T15:20:00+08:00' },
  { id: 'topic-05', title: '生成式搜索改变品牌内容的发现方式', category: '数字营销', score: 72, status: '待评估', angle: '讨论品牌如何提升内容的可信度、结构化程度和可引用性。', summary: '新的搜索入口正在改变用户找到品牌内容的路径。', sources: [{ label: '趋势报告', url: 'https://example.com/ai-search', age: '3 天前' }], tags: ['搜索', '营销'], reading: '6 分钟', createdAt: '2026-10-30T11:00:00+08:00' },
];

for (const topic of seeds) {
  db.prepare('INSERT OR IGNORE INTO topics (id, data, created_at) VALUES (?, ?, ?)').run(topic.id, JSON.stringify(topic), topic.createdAt);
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
};
