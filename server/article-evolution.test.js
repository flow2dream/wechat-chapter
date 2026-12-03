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
    assert.throws(() => store.savePublishedRecent({}), /items/);
    assert.throws(() => store.saveLatestAnalysis('  '), /不能为空/);
    assert.throws(() => store.appendEvolutionLog(''), /不能为空/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
