import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore } from './article-evolution.js';

test('article evolution store writes published snapshot and analysis on data disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-'));
  try {
    const store = createArticleEvolutionStore(dir);
    const empty = store.getMemory();
    assert.equal(empty.publishedRecent, null);
    assert.equal(empty.latestAnalysis, '');
    assert.equal(empty.evolutionLog, '');

    const published = store.savePublishedRecent({
      syncedAt: '2026-12-03 16:40 Asia/Shanghai',
      source: 'test',
      baseline: { medianReads: 10 },
      items: [{ id: 'a1', title: '低阅读样例', readers: 2, likes: 0 }],
    });
    assert.equal(published.items.length, 1);
    assert.equal(published.items[0].title, '低阅读样例');

    store.saveAnalysisBundle({
      latestAnalysis: '# 近作表现复盘\n- 偏低：《低阅读样例》\n## 本轮进化要点\n1. 标题带时效\n2. 开篇给事实\n3. 结尾 3 步',
      logEntry: '## 2026-12-03 16:40\n### 进化要点\n1. 标题带时效',
    });

    const memory = store.getMemory();
    assert.equal(memory.publishedRecent.items[0].id, 'a1');
    assert.match(memory.latestAnalysis, /本轮进化要点/);
    assert.match(memory.evolutionLog, /2026-12-03 16:40/);

    store.appendEvolutionLog('## 2026-12-04 10:00\n### 进化要点\n1. 更具体的场景');
    const again = store.getMemory();
    assert.match(again.evolutionLog, /2026-12-03 16:40/);
    assert.match(again.evolutionLog, /2026-12-04 10:00/);

    const disk = readFileSync(join(dir, 'article-evolution', 'published-recent.json'), 'utf8');
    assert.match(disk, /低阅读样例/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('article evolution store rejects empty analysis and missing items', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-bad-'));
  try {
    const store = createArticleEvolutionStore(dir);
    assert.throws(() => store.savePublishedRecent({}), /items|fromLive/);
    assert.throws(() => store.saveLatestAnalysis('  '), /不能为空/);
    assert.throws(() => store.appendEvolutionLog(''), /不能为空/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save and get refresh metrics from live published list', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-live-'));
  try {
    const live = {
      items: [
        { id: 'id-new', title: '最新一篇', publishedAt: '2026-12-05T01:00:00.000Z', url: 'https://mp.weixin.qq.com/s/a', reads: 120, likes: 3, shares: 1, favorites: 0, readers: 90 },
        { id: 'id-old', title: '稍早一篇', publishedAt: '2026-12-04T01:00:00.000Z', url: 'https://mp.weixin.qq.com/s/b', reads: 40, likes: 1, shares: 0, favorites: 0, readers: 30 },
      ],
    };
    const store = createArticleEvolutionStore(dir, {
      listPublished: ({ limit = 10 } = {}) => ({ items: live.items.slice(0, limit) }),
    });

    const saved = store.savePublishedRecent({
      syncedAt: 'stale-time',
      source: 'agent-stale',
      baseline: { medianReads: 40 },
      items: [
        { id: 'id-new', title: '最新一篇', reads: 3, likes: 0, note: '标题可执行' },
        { id: 'wrong-id', title: '稍早一篇', reads: 1, likes: 0 },
      ],
    });
    assert.equal(saved.items[0].reads, 120);
    assert.equal(saved.items[0].likes, 3);
    assert.equal(saved.items[0].note, '标题可执行');
    assert.equal(saved.items[1].id, 'id-old');
    assert.equal(saved.items[1].reads, 40);
    assert.ok(saved.liveRefreshedAt);

    // Agent later reads memory after metrics grow in live SQLite
    live.items[0].reads = 200;
    const memory = store.getMemory();
    assert.equal(memory.publishedRecent.items[0].reads, 200);
    assert.equal(memory.publishedRecent.items[0].note, '标题可执行');
    assert.ok(memory.publishedRecent.liveRefreshedAt);

    const refreshed = store.refreshPublishedFromLive({ limit: 10 });
    assert.equal(refreshed.items.length, 2);
    assert.equal(refreshed.items[0].reads, 200);
    assert.equal(refreshed.items[0].note, '标题可执行');
    assert.equal(refreshed.baseline.medianReads, 40);
    assert.match(refreshed.source, /after-collect|live/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fromLive builds snapshot from current articles and keeps notes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-fromlive-'));
  try {
    const store = createArticleEvolutionStore(dir, {
      listPublished: () => ({
        items: [
          { id: 'a', title: 'A', publishedAt: '2026-12-05T00:00:00.000Z', reads: 10, likes: 1 },
          { id: 'b', title: 'B', publishedAt: '2026-12-04T00:00:00.000Z', reads: 5, likes: 0 },
        ],
      }),
    });
    const saved = store.savePublishedRecent({
      fromLive: true,
      items: [{ id: 'a', title: 'A', note: '保留点评' }],
      baseline: { top: 'A' },
    });
    assert.equal(saved.items.length, 2);
    assert.equal(saved.items[0].reads, 10);
    assert.equal(saved.items[0].note, '保留点评');
    assert.equal(saved.baseline.top, 'A');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
