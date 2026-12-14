import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArticleEvolutionStore, analyzeWording } from './article-evolution.js';

// 固定“当前时刻”，让“最近 7 天”的判定不随真实日期漂移。
const FIXED_NOW = Date.parse('2026-12-06T00:00:00.000Z');
const isoDaysAgo = daysAgo => new Date(FIXED_NOW - daysAgo * 86400000).toISOString();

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
    assert.equal(published.baseline.publishedCount, 1);
    assert.equal(published.baseline.medianReads, null);
    assert.equal(published.baseline.medianReaders, 2);
    assert.equal(published.baseline.medianLikes, 0);
    assert.equal(published.baseline.medianReads === 10, false);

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
        { id: 'id-new', title: '最新一篇', publishedAt: isoDaysAgo(1), url: 'https://mp.weixin.qq.com/s/a', reads: 120, likes: 3, shares: 1, favorites: 0, readers: 90 },
        { id: 'id-old', title: '稍早一篇', publishedAt: isoDaysAgo(2), url: 'https://mp.weixin.qq.com/s/b', reads: 40, likes: 1, shares: 0, favorites: 0, readers: 30 },
      ],
    };
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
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
    assert.equal(saved.baseline.medianReads, 80);
    assert.equal(saved.baseline.publishedCount, 2);
    assert.equal(saved.items[1].id, 'id-old');
    assert.equal(saved.items[1].reads, 40);
    assert.ok(saved.liveRefreshedAt);

    // Agent later reads memory after metrics grow in live SQLite
    live.items[0].reads = 200;
    const memory = store.getMemory();
    assert.equal(memory.publishedRecent.items[0].reads, 200);
    assert.equal(memory.publishedRecent.items[0].note, '标题可执行');
    assert.equal(memory.publishedRecent.baseline.medianReads, 120);
    assert.equal(memory.publishedRecent.baseline.medianLikes, 2);
    assert.ok(memory.publishedRecent.liveRefreshedAt);

    const refreshed = store.refreshPublishedFromLive({ days: 7 });
    assert.equal(refreshed.items.length, 2);
    assert.equal(refreshed.items[0].reads, 200);
    assert.equal(refreshed.items[0].note, '标题可执行');
    assert.equal(refreshed.baseline.publishedCount, 2);
    assert.equal(refreshed.baseline.medianReads, 120);
    assert.equal(refreshed.baseline.medianLikes, 2);
    assert.match(refreshed.source, /after-collect|live/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fromLive builds snapshot from current articles and keeps notes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-fromlive-'));
  try {
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({
        items: [
          { id: 'a', title: 'A', publishedAt: isoDaysAgo(1), reads: 10, likes: 1 },
          { id: 'b', title: 'B', publishedAt: isoDaysAgo(2), reads: 5, likes: 0 },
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
    assert.equal(saved.baseline.publishedCount, 2);
    assert.equal(saved.baseline.medianReads, 8);
    assert.equal(saved.baseline.medianLikes, 1);
    assert.equal(saved.baseline.top, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fromLive 二次写入只传部分文章时，未覆盖文章的已有 note 不被擦除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-fromlive-merge-'));
  try {
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({
        items: [
          { id: 'a', title: 'A', publishedAt: isoDaysAgo(1), reads: 10, likes: 1 },
          { id: 'b', title: 'B', publishedAt: isoDaysAgo(2), reads: 5, likes: 0 },
        ],
      }),
    });

    // 第 1 轮：a、b 都带 note 写入，均已打标（note 非空即解析出 topic）。
    store.savePublishedRecent({
      fromLive: true,
      items: [
        { id: 'a', title: 'A', note: 'topic:工具更新' },
        { id: 'b', title: 'B', note: 'topic:模型发布' },
      ],
    });
    let memory = store.getMemory();
    assert.equal(memory.cohorts.featureCoverage.missingNote, 0);
    let featB = memory.features.find(f => f.id === 'b');
    assert.equal(featB.source, 'note');
    assert.ok(featB.topic);

    // 第 2 轮：Agent 只回传了 a（更新 note），漏传 b。
    // 旧实现会把 b 的 note 擦空 → b 变成“AI 未打标”；修复后应保留旧 note。
    store.savePublishedRecent({
      fromLive: true,
      items: [{ id: 'a', title: 'A', note: 'topic:开源项目' }],
    });
    memory = store.getMemory();
    const featA = memory.features.find(f => f.id === 'a');
    featB = memory.features.find(f => f.id === 'b');
    assert.equal(featA.note, 'topic:开源项目'); // 新值覆盖旧值
    assert.equal(featB.note, 'topic:模型发布'); // 未被擦除
    assert.equal(featB.source, 'note');          // 仍是 note 解析，而非 none
    assert.ok(featB.topic);                       // 仍算已打标
    assert.equal(memory.cohorts.featureCoverage.missingNote, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('近作快照只取最近 7 天，窗外旧作会被剔除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-window-'));
  try {
    const live = {
      items: [
        { id: 'in1', title: '窗口内1天', publishedAt: isoDaysAgo(1), reads: 100 },
        { id: 'in6', title: '窗口内6天', publishedAt: isoDaysAgo(6), reads: 60 },
        { id: 'out8', title: '窗外8天', publishedAt: isoDaysAgo(8), reads: 999 },
      ],
    };
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: ({ limit = 10 } = {}) => ({ items: live.items.slice(0, limit) }),
    });

    // fromLive：只保留最近 7 天内的两篇
    const fromLive = store.savePublishedRecent({ fromLive: true, baseline: {} });
    assert.equal(fromLive.windowDays, 7);
    assert.equal(fromLive.items.length, 2);
    assert.equal(fromLive.baseline.publishedCount, 2);
    assert.equal(fromLive.baseline.medianReads, 80);
    assert.equal(fromLive.baseline.medianLikes, null);
    assert.deepEqual(fromLive.items.map(item => item.id).sort(), ['in1', 'in6']);

    // 显式传入含窗外旧作的 items：写入时锚定到 7 天窗口，窗外旧作被剔除，窗口内全部保留并刷新指标
    const saved = store.savePublishedRecent({
      days: 7,
      items: [
        { id: 'out8', title: '窗外8天', reads: 1, note: '应被剔除' },
        { id: 'in6', title: '窗口内6天', reads: 2, note: '保留点评' },
      ],
    });
    const ids = saved.items.map(item => item.id);
    assert.deepEqual(ids.sort(), ['in1', 'in6']);
    const in6 = saved.items.find(item => item.id === 'in6');
    assert.equal(in6.reads, 60); // 被本机最新采集覆盖，而非传入的 2
    assert.equal(in6.note, '保留点评');

    // 读取时同样按 7 天窗口刷新
    live.items[0].reads = 150;
    const memory = store.getMemory();
    assert.equal(memory.publishedRecent.items.length, 2);
    assert.equal(memory.publishedRecent.items.find(item => item.id === 'in1').reads, 150);
    assert.equal(memory.publishedRecent.baseline.medianReads, 105);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('进化日志只保留最近 12 轮，同一标题重复写入会替换最后一轮', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-log-cap-'));
  try {
    const store = createArticleEvolutionStore(dir);
    for (let index = 1; index <= 13; index += 1) {
      const day = String(index).padStart(2, '0');
      store.appendEvolutionLog(`## 2026-11-${day} 10:00\n### 进化要点\n1. 第${index}条`);
    }
    const text = store.getMemory().evolutionLog;
    assert.equal(store.getMemory().evolutionLogLimit, 12);
    assert.equal((text.match(/^## /gm) || []).length, 12);
    assert.equal(text.includes('第1条'), false);
    assert.match(text, /第2条/);
    assert.match(text, /第13条/);

    store.appendEvolutionLog('## 2026-11-13 10:00\n### 进化要点\n1. 替换后的第13条');
    const replaced = store.getMemory().evolutionLog;
    assert.equal((replaced.match(/^## /gm) || []).length, 12);
    assert.match(replaced, /替换后的第13条/);
    assert.equal(replaced.includes('1. 第13条'), false);
    const disk = readFileSync(join(dir, 'article-evolution', 'evolution-log.md'), 'utf8');
    assert.equal(disk, replaced);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('旧的单行进化日志在读取时收成最近 12 节', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-legacy-log-'));
  try {
    const store = createArticleEvolutionStore(dir);
    const lines = Array.from({ length: 13 }, (_, index) => {
      const day = String(index + 1).padStart(2, '0');
      return `2026-11-${day} 10:00 | 55篇/2595 | 3条: 旧${index + 1}`;
    });
    writeFileSync(join(store.root(), 'evolution-log.md'), `${lines.join('\n')}\n`, 'utf8');
    const memory = store.getMemory();
    assert.equal((memory.evolutionLog.match(/^## /gm) || []).length, 12);
    assert.match(memory.evolutionLog, /## 2026-11-02 10:00/);
    assert.equal(/2026-11-01/.test(memory.evolutionLog), false);
    assert.equal(/旧1(?!\d)/.test(memory.evolutionLog), false);
    assert.match(memory.evolutionLog, /旧13/);
    const disk = readFileSync(join(dir, 'article-evolution', 'evolution-log.md'), 'utf8');
    assert.equal(disk, `${lines.join('\n')}\n`, '只读预览不覆盖旧日志');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('points 生成的日志使用当前近作中位数，重复保存不追加', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-points-'));
  try {
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({
        items: [
          { id: 'id-new', title: '最新一篇', publishedAt: isoDaysAgo(1), reads: 120, likes: 3 },
          { id: 'id-old', title: '稍早一篇', publishedAt: isoDaysAgo(2), reads: 40, likes: 1 },
        ],
      }),
    });
    store.savePublishedRecent({ fromLive: true, baseline: { publishedCount: 55, accountReaders: 2595 } });
    const saved = store.saveAnalysisBundle({
      latestAnalysis: '# 近作表现复盘\n偏低的是稍早一篇，因为标题没有时间。',
      points: [
        '《稍早一篇》「标题没有写出今天」这句像公告，本篇改成带时刻的事实',
        '《稍早一篇》「开篇先讲背景」背景句太满，本篇第一句直接写发生了什么',
        '《最新一篇》「读者可以自行体会」收束太空，本篇改成读者今晚能做的一个动作',
      ],
      apply: '标题用今天的发布，开篇先写阅读差距',
      logEntry: '2026-12-06 08:00 | 55篇/2595 | 3条: 不要采用',
    });
    assert.equal(saved.log.replaced, false);
    assert.match(saved.memory.evolutionLog, /## 2026-12-06 08:00/);
    assert.match(saved.memory.evolutionLog, /近 7 天 2 篇；阅读中位 80；点赞中位 2/);
    assert.match(saved.memory.evolutionLog, /### 措辞观察/);
    assert.match(saved.memory.evolutionLog, /1\. 《稍早一篇》/);
    assert.match(saved.memory.evolutionLog, /标题用今天的发布/);
    assert.equal(saved.memory.evolutionLog.includes('55篇'), false);
    assert.equal(saved.memory.evolutionLog.includes('2595'), false);
    assert.equal(saved.memory.evolutionLog.includes('不要采用'), false);
    assert.equal(saved.memory.publishedRecent.baseline.accountReaders, undefined);

    store.saveAnalysisBundle({
      latestAnalysis: '# 近作表现复盘\n同一分钟重试。',
      points: [
        '《稍早一篇》「值得关注」这四个字没有事实，本篇删掉判断',
        '《稍早一篇》「不难发现差异很大」套话，本篇改成两个具体数字',
        '《最新一篇》「这意味着机会」判断句，本篇改成读者能做的一步',
      ],
      apply: '重试后的落实',
    });
    const again = store.getMemory().evolutionLog;
    assert.equal((again.match(/^## /gm) || []).length, 1);
    assert.match(again, /重试后的落实/);
    assert.equal(again.includes('标题用今天的发布'), false);

    assert.throws(() => store.saveAnalysisBundle({
      latestAnalysis: '# 复盘',
      points: ['只有一条'],
      apply: '落实',
    }), /近作标题/);
    assert.match(store.getMemory().latestAnalysis, /同一分钟重试/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('不同写法的进化日志会整理成同一结构', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-format-'));
  try {
    const store = createArticleEvolutionStore(dir);
    const raw = [
      '## 2026-12-03 22:15',
      '### 样本摘要',
      '- 近 10 篇，阅读人数中位 4',
      '### 原因',
      '- 标题是名词堆叠',
      '### 进化要点',
      '1. 选题带一个动作',
      '2. 标题动作在前',
      '3. 给验收标准',
      '### 本轮将如何落实',
      '- 选题：用决策模型替换判断',
      '',
      '2026-12-05 10:30 | 55篇/2595 | 快讯型停在1-5阅读 | 3条:开篇给今晚能做什么/只走一条路径/主动点出会撞的墙 | 下一篇 抖音CLI',
      '',
      '## 2026-12-08 13:05 午后档（第十轮执行）\\n- 近 7 天 20 篇，中位 9.5\\n- 新增进化要点：①对象是读者手上已有的东西；②标题一个动作或一个数字；③三条动作至少两条十分钟内可完成。\\n',
    ].join('\n');
    writeFileSync(join(store.root(), 'evolution-log.md'), `${raw}\n`, 'utf8');
    const memory = store.getMemory();
    const entries = memory.evolutionLog.trim().split(/\n(?=## )/);
    assert.equal(entries.length, 3);
    for (const entry of entries) {
      assert.match(entry, /### 样本摘要\n- /);
      assert.match(entry, /### 措辞观察\n(?:- —|\d+\. )/);
      assert.match(entry, /### 本轮将如何落实\n- /);
      assert.equal(entry.includes('\\n'), false);
    }
    assert.match(entries[0], /标题是名词堆叠/);
    assert.match(entries[0], /1\. 选题带一个动作/);
    assert.match(entries[1], /1\. 开篇给今晚能做什么/);
    assert.match(entries[1], /3\. 主动点出会撞的墙/);
    assert.match(entries[1], /下一篇 抖音CLI/);
    assert.match(entries[2], /## 2026-12-08 13:05\n/);
    assert.match(entries[2], /午后档（第十轮执行）/);
    assert.match(entries[2], /1\. 对象是读者手上已有的东西/);
    assert.match(entries[2], /3\. 三条动作至少两条十分钟内可完成/);
    const again = store.getMemory().evolutionLog;
    assert.equal(again, memory.evolutionLog);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('结构化 note 解析成选题/框架，并按 24h 阅读做 cohort 统计', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-cohorts-'));
  try {
    const items = [
      { id: 'a1', title: '工具更新 A', publishedAt: isoDaysAgo(3), reads: 900, note: '选题:工具更新；角度:普通用户能用什么；框架:问题-方案-清单；开篇:具体冲突；结尾:3 步动作' },
      { id: 'a2', title: '工具更新 B', publishedAt: isoDaysAgo(2), reads: 300, note: '选题:工具更新；角度:谁受影响；框架:问题-方案-清单' },
      { id: 'a3', title: '案例复盘 C', publishedAt: isoDaysAgo(1), reads: 200, note: '选题:案例复盘；框架:案例-拆解-复用' },
    ];
    const reads24 = { a1: 800, a2: 250, a3: 180 };
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: ({ days }) => ({
        items: items.filter(item => Date.parse(item.publishedAt) >= FIXED_NOW - days * 86400000),
      }),
      listSnapshots: id => [{
        capturedAt: new Date(Date.parse(items.find(item => item.id === id).publishedAt) + 24 * 3600000).toISOString(),
        reads: reads24[id],
      }],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(memory.cohorts.coverage.total, 3);
    assert.equal(memory.cohorts.coverage.at24h, 3);
    assert.equal(memory.cohorts.basis, '24h');
    assert.equal(memory.cohorts.basisCount, 3);
    assert.equal(memory.publishedRecent.baseline.basis, 'total');
    const topic = memory.cohorts.dimensions.topic.groups.find(group => group.value === '工具更新');
    assert.equal(topic.count, 2);
    assert.equal(topic.medianReads, 525);
    assert.equal(topic.reliable, false);
    const subjects = memory.cohorts.dimensions.framework.groups.map(group => group.value).sort();
    assert.deepEqual(subjects, ['案例-拆解-复用', '问题-方案-清单']);
    assert.equal(memory.features.find(feature => feature.id === 'a1').topic, '工具更新');
    assert.equal(memory.features.find(feature => feature.id === 'a1').source, 'note');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('手写特征按 id 合并，不会覆盖其他文章的纠正', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-features-'));
  try {
    const items = [
      { id: 'a1', title: '工具更新 A', publishedAt: isoDaysAgo(2), reads: 300, note: '选题:工具更新；框架:问题-方案-清单' },
      { id: 'a3', title: '案例复盘 C', publishedAt: isoDaysAgo(1), reads: 200, note: '选题:案例复盘；框架:案例-拆解-复用' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    store.saveArticleFeatures([{ id: 'a3', topic: '行业政策', framework: '时间线-影响-动作', confidence: 1 }]);
    store.saveArticleFeatures([{ id: 'a1', topic: '方法效率' }]);
    store.saveArticleFeatures([{ id: 'a3', angle: '亲测上手' }]);
    const memory = store.getMemory();
    const a3 = memory.features.find(item => item.id === 'a3');
    const a1 = memory.features.find(item => item.id === 'a1');
    assert.equal(a3.topic, '行业政策');
    assert.equal(a3.framework, '时间线-影响-动作');
    assert.equal(a3.angle, '亲测体验');
    assert.equal(a3.confidence, 1);
    assert.equal(a1.topic, '方法效率');
    assert.equal(a1.source, 'manual');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cohort 只用一个指标口径，不用旧文累计阅读和新文 24h 混算', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-basis-'));
  try {
    const items = [
      { id: 'n1', title: '新文 1', publishedAt: isoDaysAgo(1), reads: 120, note: '选题:工具更新' },
      { id: 'n2', title: '新文 2', publishedAt: isoDaysAgo(2), reads: 100, note: '选题:工具更新' },
      { id: 'o1', title: '旧文 1', publishedAt: isoDaysAgo(5), reads: 900, note: '选题:工具更新' },
      { id: 'o2', title: '旧文 2', publishedAt: isoDaysAgo(6), reads: 700, note: '选题:工具更新' },
      { id: 'o3', title: '旧文 3', publishedAt: isoDaysAgo(6.25), reads: 500, note: '选题:工具更新' },
    ];
    const snapshotReads = { n1: 80, n2: 60 };
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: id => snapshotReads[id] == null ? [] : [{
        capturedAt: new Date(Date.parse(items.find(item => item.id === id).publishedAt) + 24 * 3600000).toISOString(),
        reads: snapshotReads[id],
      }],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(memory.cohorts.basis, 'total');
    assert.equal(memory.cohorts.basisCount, 3);
    const topic = memory.cohorts.dimensions.topic.groups[0];
    assert.equal(topic.count, 3);
    // 只按累计口径算中位：900 / 700 / 500 → 700；新文的 24h 80 / 60 不混进来
    assert.equal(topic.medianReads, 700);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cohort 忽略没有阅读数的文章，不抬高样本可靠性', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-null-'));
  try {
    const items = [
      { id: 'a1', title: '有数据 1', publishedAt: isoDaysAgo(1), reads: 900, note: '选题:工具更新' },
      { id: 'a2', title: '有数据 2', publishedAt: isoDaysAgo(2), reads: 300, note: '选题:工具更新' },
      { id: 'a3', title: '无数据', publishedAt: isoDaysAgo(3), reads: null, note: '选题:工具更新' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(memory.cohorts.basis, 'total');
    assert.equal(memory.cohorts.coverage.unknown, 1);
    const topic = memory.cohorts.dimensions.topic.groups[0];
    assert.equal(topic.count, 2);
    assert.equal(topic.reliable, false);
    assert.equal(topic.medianReads, 600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('假设台账按 id 或同 claim 合并，状态可更新也可删除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-hypotheses-'));
  try {
    const store = createArticleEvolutionStore(dir, { now: () => FIXED_NOW });
    const first = store.saveHypotheses([{
      dimension: 'topic',
      claim: '工具更新比案例复盘的阅读中位更高',
      evidenceArticleIds: ['a1', 'a2'],
      confidence: 0.6,
    }]);
    assert.equal(first.length, 1);
    assert.equal(first[0].status, 'pending');
    const id = first[0].id;

    const partial = store.saveHypotheses([{
      id,
      dimension: 'topic',
      claim: '工具更新比案例复盘的阅读中位更高',
      status: 'supported',
    }]);
    const partialOne = partial.find(hypothesis => hypothesis.id === id);
    assert.equal(partialOne.status, 'supported');
    assert.deepEqual(partialOne.evidenceArticleIds, ['a1', 'a2']);
    assert.equal(partialOne.confidence, 0.6);

    const updated = store.saveHypotheses([{
      id,
      dimension: 'topic',
      claim: '工具更新比案例复盘的阅读中位更高',
      status: 'supported',
      evidenceArticleIds: ['a1', 'a2', 'a3'],
    }]);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].status, 'supported');
    assert.equal(updated[0].evidenceArticleIds.length, 3);

    store.saveHypotheses([{ dimension: 'framework', claim: '问题-方案-清单的结尾动作带来更多收藏' }]);
    store.saveHypotheses([{ dimension: 'framework', claim: '问题-方案-清单的结尾动作带来更多收藏', status: 'supported' }]);
    const opening = store.saveHypotheses([{ dimension: 'opening', claim: '具体冲突开篇比事实陈述阅读更高' }]);
    assert.ok(opening.some(hypothesis => hypothesis.dimension === 'opening'));
    assert.equal(store.getMemory().hypotheses.length, 3);

    store.deleteHypothesis(id);
    assert.equal(store.getMemory().hypotheses.length, 2);
    assert.throws(() => store.saveHypotheses([{ dimension: 'topic', claim: '短' }]), /4 到 240 字/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('选题和框架的自由文本会收成受控词表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-taxonomy-'));
  try {
    const items = [
      { id: 't1', title: 'A', publishedAt: isoDaysAgo(1), reads: 300, note: '选题:AI 编程工具更新；框架:问题 — 方案 — 清单' },
      { id: 't2', title: 'B', publishedAt: isoDaysAgo(2), reads: 200, note: '选题:工具升级；框架:问题-方案-清单' },
      { id: 't3', title: 'C', publishedAt: isoDaysAgo(3), reads: 100, note: '选题:随便写点什么；框架:故事-冲突-转折' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(memory.features.find(feature => feature.id === 't1').topic, '工具更新');
    assert.equal(memory.features.find(feature => feature.id === 't2').topic, '工具更新');
    assert.equal(memory.features.find(feature => feature.id === 't3').topic, '其他');
    assert.equal(memory.features.find(feature => feature.id === 't1').framework, '问题-方案-清单');
    assert.equal(memory.features.find(feature => feature.id === 't3').framework, '其他');
    const topic = memory.cohorts.dimensions.topic.groups.find(group => group.value === '工具更新');
    assert.equal(topic.count, 2);
    assert.ok(memory.cohorts.taxonomy.topics.includes('工具更新'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('有 pending 假设时，保存复盘必须带回 hypotheses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-gate-'));
  try {
    const store = createArticleEvolutionStore(dir, { now: () => FIXED_NOW });
    store.saveHypotheses([{ dimension: 'topic', claim: '工具更新比案例复盘阅读更高', status: 'pending' }]);
    const bundle = {
      latestAnalysis: '# 近作表现复盘\n- 本轮结论',
      points: [
        '《样例 A》「这意味着新阶段」先下判断，本篇改成具体发布事实',
        '《样例 B》「不难发现」没有主体，本篇写清是谁',
        '《样例 C》「值得注意的是」转折空，本篇接一个动作',
      ],
      apply: '开篇改成发布事实',
    };
    assert.throws(() => store.saveAnalysisBundle(bundle), /待验证假设/);
    const result = store.saveAnalysisBundle({
      ...bundle,
      hypotheses: [{ dimension: 'topic', claim: '工具更新比案例复盘阅读更高', status: 'supported' }],
    });
    assert.equal(result.hypotheses[0].status, 'supported');
    assert.match(store.getMemory().latestAnalysis, /本轮结论/);
    assert.equal(store.getMemory().hypotheses[0].status, 'supported');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('全局记忆长期保留，重复的措辞观察会被拒绝', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-rules-'));
  try {
    const store = createArticleEvolutionStore(dir, { now: () => FIXED_NOW });
    // 文字说明和置信度不代替作者确认。
    const auto = store.addStandingRule({
      text: '少用「这意味着」「不难发现」这类先下判断的句子',
      source: 'repeated',
      sourceNote: '连续三篇开篇',
      propose: true,
    });
    assert.equal(auto.status, 'proposed');
    assert.equal(auto.autoActive, false);
    assert.equal(auto.promotedBy, 'agent');
    assert.equal(auto.promotedAt, null);
    assert.ok(auto.decisionId);
    const afterAuto = store.getMemory();
    assert.equal(afterAuto.standingRules[0].status, 'proposed');
    assert.equal(afterAuto.decisions[0].action, 'proposed');
    assert.equal(afterAuto.decisions[0].actor, 'ai');
    const human = store.addStandingRule({ text: '开篇第一句写带主体和时间的事实', source: 'human' });
    assert.equal(human.status, 'active');
    assert.equal(human.source, 'human');
    assert.throws(() => store.addStandingRule({ text: '开篇第一句写带主体和时间的事实', source: 'human' }), /相近的全局记忆/);
    assert.throws(() => store.saveAnalysisBundle({
      latestAnalysis: '# 复盘',
      points: [
        '《样例》「这意味着机会来了」开篇第一句写带主体和时间的事实',
        '《样例》「不难发现」判断句，本篇改成产品名和时刻',
        '《样例》「值得注意的是」空转，本篇直接写发布了什么',
      ],
      apply: '开篇换成事实句',
    }), /全局记忆重复/);
    assert.throws(() => store.saveAnalysisBundle({
      latestAnalysis: '# 复盘',
      points: [
        '《样例》「读者可以自己体会一下」结尾给三步',
        '《样例》「另一句原文在这里」只是换了个说法',
        '《样例》「第三句也是原文」还是同一类问题',
      ],
      apply: '落实',
    }), /已经规定的结构/);
    const saved = store.saveAnalysisBundle({
      latestAnalysis: '# 复盘\n这句像模板。',
      points: [
        '《样例》「这意味着机会来了」判断开头，本篇改成今天谁发布了什么',
        '《样例》「不难发现」四个字没有新信息，本篇删掉',
        '《样例》「值得注意的是」转折是空的，本篇接具体数字',
      ],
      apply: '开篇改成发布事实',
    });
    assert.equal(saved.memory.standingRules.length, 2);
    assert.match(saved.memory.evolutionLog, /判断开头/);
    store.deleteStandingRule(human.id);
    assert.equal(store.getMemory().standingRules.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Agent 低置信提议保持待确认，人工撤回 AI 自动生效的规则会留痕', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-autonomy-'));
  try {
    const store = createArticleEvolutionStore(dir, { now: () => FIXED_NOW });
    // 低置信 → 不自动生效，保持 proposed 等人确认。
    const weak = store.addStandingRule({ text: '标题尽量短一点', source: 'repeated', sourceNote: '只出现一轮', propose: true, confidence: 0.3 });
    assert.equal(weak.status, 'proposed');
    assert.equal(weak.autoActive, false);
    assert.equal(store.getMemory().decisions[0].action, 'proposed');
    const auto = store.addStandingRule({ text: '不要在正文出现制作说明', source: 'rejection', sourceNote: '拒稿：含 AI 生成字样', propose: true, confidence: 1 });
    assert.equal(auto.status, 'proposed');
    assert.equal(auto.autoActive, false);
    // 兼容旧库中已经生效的提议，保留原始决定并允许撤回。
    const old = store.getMemory();
    Object.assign(old.standingRules[0], { autoActive: true, status: 'active' });
    old.decisions[0].action = 'auto_active';
    writeFileSync(join(store.root(), 'standing-rules.json'), JSON.stringify({ rules: old.standingRules }));
    writeFileSync(join(store.root(), 'decisions.json'), JSON.stringify({ decisions: old.decisions }));
    // 人工一键撤回 → 规则被停用，原决策标为已覆盖，并多一条 human 覆盖记录。
    const before = store.getMemory();
    const decision = before.decisions.find(item => item.action === 'auto_active');
    assert.ok(decision);
    const result = store.overrideDecision(decision.id, 'human');
    assert.equal(result.overridden, true);
    const rule = result.memory.standingRules.find(item => item.id === auto.id);
    assert.equal(rule.status, 'disabled');
    const after = store.getMemory();
    const marked = after.decisions.find(item => item.id === decision.id);
    assert.equal(marked.overridden, true);
    assert.ok(after.decisions.some(item => item.actor === 'human' && item.overrides === decision.id));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pending 假设会和 cohort 比对，给出 AI 建议状态与 aiSuggestions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-suggest-'));
  try {
    const items = [
      { id: 'h1', title: '工具更新一', publishedAt: isoDaysAgo(1), reads: 1000, note: '选题:工具更新；框架:问题-方案-清单' },
      { id: 'h2', title: '工具更新二', publishedAt: isoDaysAgo(2), reads: 900, note: '选题:工具更新；框架:问题-方案-清单' },
      { id: 'h3', title: '工具更新三', publishedAt: isoDaysAgo(3), reads: 800, note: '选题:工具更新；框架:问题-方案-清单' },
      { id: 'l1', title: '案例复盘一', publishedAt: isoDaysAgo(4), reads: 100, note: '选题:案例复盘' },
      { id: 'l2', title: '案例复盘二', publishedAt: isoDaysAgo(5), reads: 50, note: '选题:案例复盘' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    store.saveHypotheses([{ dimension: 'topic', claim: '工具更新的阅读更高', status: 'pending' }]);
    const memory = store.getMemory();
    const hypothesis = memory.hypotheses[0];
    assert.ok(hypothesis.cohortEvidence);
    assert.equal(hypothesis.cohortEvidence.dimension, 'topic');
    assert.equal(hypothesis.cohortEvidence.value, '工具更新');
    assert.equal(hypothesis.cohortEvidence.reliable, true);
    assert.equal(hypothesis.cohortEvidence.suggestedStatus, 'supported');
    assert.equal(memory.aiSuggestions.pendingCount, 1);
    assert.equal(memory.aiSuggestions.suggestedCount, 1);
    assert.equal(memory.aiSuggestions.suggestedSupported, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('标题句式/图文/强调从 note 解析成受控值，并进入 cohort', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-struct-'));
  try {
    const items = [
      { id: 's1', title: 'A', publishedAt: isoDaysAgo(1), reads: 300, note: '选题:工具更新；标题句式:问句式；配图:无；强调:密集' },
      { id: 's2', title: 'B', publishedAt: isoDaysAgo(2), reads: 200, note: '选题:模型发布；标题句式:数字式；配图:3张；强调:少量' },
      { id: 's3', title: 'C', publishedAt: isoDaysAgo(3), reads: 100, note: '选题:案例复盘；标题句式:对比式；配图:2图；强调:无' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    const s1 = memory.features.find(feature => feature.id === 's1');
    assert.equal(s1.titleStyle, '问句式');
    assert.equal(s1.visual, '无图');
    assert.equal(s1.emphasis, '密集强调');
    assert.equal(memory.features.find(feature => feature.id === 's2').visual, '3图+');
    assert.ok(memory.cohorts.taxonomy.titleStyles.includes('问句式'));
    assert.ok(memory.cohorts.taxonomy.visuals.includes('无图'));
    assert.equal(memory.cohorts.dimensions.visual.groups.find(group => group.value === '无图').count, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('note 覆盖率暴露缺失篇目，低覆盖维度不下结论', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-coverage-'));
  try {
    const items = [
      { id: 'c1', title: 'A', publishedAt: isoDaysAgo(1), reads: 300, note: '选题:工具更新' },
      { id: 'c2', title: 'B', publishedAt: isoDaysAgo(2), reads: 200 },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(memory.cohorts.featureCoverage.total, 2);
    assert.equal(memory.cohorts.featureCoverage.missingNote, 1);
    assert.equal(memory.cohorts.featureCoverage.byDimension.topic, 0.5);
    assert.equal(memory.cohorts.dimensions.topic.coverage, 0.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('写前预测按 cohort 判定命中/未中，并可显式解决', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-predict-'));
  try {
    const items = [
      { id: 'p1', title: '工具更新一', publishedAt: isoDaysAgo(1), reads: 1000, note: '选题:工具更新' },
      { id: 'p2', title: '工具更新二', publishedAt: isoDaysAgo(2), reads: 900, note: '选题:工具更新' },
      { id: 'p3', title: '工具更新三', publishedAt: isoDaysAgo(3), reads: 800, note: '选题:工具更新' },
      { id: 'p4', title: '案例复盘一', publishedAt: isoDaysAgo(4), reads: 100, note: '选题:案例复盘' },
      { id: 'p5', title: '案例复盘二', publishedAt: isoDaysAgo(5), reads: 50, note: '选题:案例复盘' },
      { id: 'p6', title: '案例复盘三', publishedAt: isoDaysAgo(6), reads: 30, note: '选题:案例复盘' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const saved = store.savePredictions([
      { dimension: 'topic', claim: '工具更新的阅读更高', expectedLift: 0.1 },
      { dimension: 'topic', claim: '案例复盘的阅读更高', expectedLift: 0.1 },
    ]);
    assert.equal(saved.length, 2);
    const memory = store.getMemory();
    const hit = memory.predictions.find(item => item.claim.includes('工具更新'));
    const miss = memory.predictions.find(item => item.claim.includes('案例复盘'));
    assert.equal(hit.evaluation.suggestedStatus, 'confirmed');
    assert.equal(miss.evaluation.suggestedStatus, 'missed');
    assert.equal(memory.predictionSummary.pendingCount, 2);
    assert.equal(memory.predictionSummary.suggestedConfirmed, 1);
    assert.equal(memory.predictionSummary.suggestedMissed, 1);
    const resolved = store.resolvePrediction(hit.id, 'confirmed');
    assert.equal(resolved.status, 'confirmed');
    assert.ok(resolved.resolvedAt);
    assert.throws(() => store.resolvePrediction(hit.id, 'weird'), /pending \/ confirmed \/ missed/);
    store.deletePrediction(hit.id);
    assert.equal(store.getMemory().predictions.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('非 fromLive 只回传部分文章时，未覆盖文章的 note 不被擦除', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-partial-note-'));
  try {
    const live = {
      items: [
        { id: 'a', title: 'A', publishedAt: isoDaysAgo(1), reads: 10, likes: 1 },
        { id: 'b', title: 'B', publishedAt: isoDaysAgo(2), reads: 5, likes: 0 },
      ],
    };
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items: live.items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({
      fromLive: true,
      items: [
        { id: 'a', title: 'A', note: 'topic:工具更新' },
        { id: 'b', title: 'B', note: 'topic:模型发布' },
      ],
    });

    // 不带 fromLive，只回传 a：旧实现会把 b 的 note 擦空。
    const saved = store.savePublishedRecent({ items: [{ id: 'a', title: 'A', note: 'topic:开源项目' }] });
    const featA = saved.items.find(item => item.id === 'a');
    const featB = saved.items.find(item => item.id === 'b');
    assert.equal(featA.note, 'topic:开源项目');
    assert.equal(featB.note, 'topic:模型发布');
    assert.equal(store.getMemory().cohorts.featureCoverage.missingNote, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AI 提议的规则确认 / 删除 / 撤回都会写入决策日志', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-rule-lifecycle-'));
  try {
    const store = createArticleEvolutionStore(dir, { now: () => FIXED_NOW });

    // 低置信提议：状态 proposed，但归因仍是 Agent，UI 才能标「AI 提议」。
    const weak = store.addStandingRule({ text: '标题尽量短一点', source: 'repeated', sourceNote: '只出现一轮', propose: true, confidence: 0.3 });
    assert.equal(weak.status, 'proposed');
    assert.equal(weak.promotedBy, 'agent');
    const proposed = store.getMemory().decisions.find(item => item.action === 'proposed' && item.target.id === weak.id);
    assert.ok(proposed);

    // 人工确认生效 → 追加一条 actor=human 的 confirmed 决策。
    store.updateStandingRule(weak.id, { status: 'active' }, 'human');
    let memory = store.getMemory();
    assert.equal(memory.standingRules.find(item => item.id === weak.id).status, 'active');
    assert.ok(memory.decisions.some(item => item.action === 'confirmed' && item.actor === 'human' && item.target.id === weak.id));

    // 删除待确认提议 → 原决策标为已覆盖，不留幽灵记录。
    const weak2 = store.addStandingRule({ text: '每段不超过四行', source: 'repeated', sourceNote: '只出现一轮', propose: true, confidence: 0.2 });
    const proposed2 = store.getMemory().decisions.find(item => item.action === 'proposed' && item.target.id === weak2.id);
    store.deleteStandingRule(weak2.id, 'human');
    memory = store.getMemory();
    assert.equal(memory.decisions.find(item => item.id === proposed2.id).overridden, true);
    assert.ok(memory.decisions.some(item => item.actor === 'human' && item.overrides === proposed2.id));

    // 从「AI 决策」页撤回待确认提议 → 规则删除，决策同样标为已覆盖。
    const weak3 = store.addStandingRule({ text: '开头不要用问句', source: 'rejection', sourceNote: '拒稿：问句开头', propose: true, confidence: 0.2 });
    const proposed3 = store.getMemory().decisions.find(item => item.action === 'proposed' && item.target.id === weak3.id);
    const result = store.overrideDecision(proposed3.id, 'human');
    assert.equal(result.overridden, true);
    assert.equal(result.memory.standingRules.some(item => item.id === weak3.id), false);
    assert.equal(result.memory.decisions.find(item => item.id === proposed3.id).overridden, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('假设研判识别否定语义，不会把「没有提升」判成 supported', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-negation-'));
  try {
    const items = [
      { id: 't1', title: '工具更新一', publishedAt: isoDaysAgo(1), reads: 1000, note: '选题:工具更新' },
      { id: 't2', title: '工具更新二', publishedAt: isoDaysAgo(2), reads: 900, note: '选题:工具更新' },
      { id: 't3', title: '工具更新三', publishedAt: isoDaysAgo(3), reads: 800, note: '选题:工具更新' },
      { id: 'c1', title: '案例复盘一', publishedAt: isoDaysAgo(4), reads: 100, note: '选题:案例复盘' },
      { id: 'c2', title: '案例复盘二', publishedAt: isoDaysAgo(5), reads: 50, note: '选题:案例复盘' },
      { id: 'c3', title: '案例复盘三', publishedAt: isoDaysAgo(6), reads: 30, note: '选题:案例复盘' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    store.saveHypotheses([
      { dimension: 'topic', claim: '工具更新并没有提升阅读', status: 'pending' },
      { dimension: 'topic', claim: '案例复盘阅读下降', status: 'pending' },
    ]);
    const memory = store.getMemory();
    const negated = memory.hypotheses.find(item => item.claim.includes('工具更新'));
    const downward = memory.hypotheses.find(item => item.claim.includes('案例复盘'));
    assert.equal(negated.cohortEvidence.lift > 0, true);
    assert.equal(negated.cohortEvidence.suggestedStatus, 'pending');
    assert.equal(negated.cohortEvidence.blocker, 'condition');
    assert.equal(negated.cohortEvidence.reliable, false);
    assert.equal(negated.track.support + negated.track.against, 0);
    assert.equal(downward.cohortEvidence.lift < 0, true);
    assert.equal(downward.cohortEvidence.suggestedStatus, 'supported');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('写前预测按 claim 方向判定，写「会下降」不再被当成上涨预测', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-predict-direction-'));
  try {
    const items = [
      { id: 't1', title: '工具更新一', publishedAt: isoDaysAgo(1), reads: 1000, note: '选题:工具更新' },
      { id: 't2', title: '工具更新二', publishedAt: isoDaysAgo(2), reads: 900, note: '选题:工具更新' },
      { id: 't3', title: '工具更新三', publishedAt: isoDaysAgo(3), reads: 800, note: '选题:工具更新' },
      { id: 'c1', title: '案例复盘一', publishedAt: isoDaysAgo(4), reads: 100, note: '选题:案例复盘' },
      { id: 'c2', title: '案例复盘二', publishedAt: isoDaysAgo(5), reads: 50, note: '选题:案例复盘' },
      { id: 'c3', title: '案例复盘三', publishedAt: isoDaysAgo(6), reads: 30, note: '选题:案例复盘' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    store.savePredictions([
      { dimension: 'topic', claim: '案例复盘阅读下降', expectedLift: 0.1 },
      { dimension: 'topic', claim: '工具更新阅读下降', expectedLift: 0.1 },
    ]);
    const memory = store.getMemory();
    const hit = memory.predictions.find(item => item.claim.includes('案例复盘'));
    const miss = memory.predictions.find(item => item.claim.includes('工具更新'));
    assert.equal(hit.evaluation.suggestedStatus, 'confirmed');
    assert.equal(miss.evaluation.suggestedStatus, 'missed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('未配置 listPublished 时重复写入同一篇不会产生重复条目', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-dedupe-'));
  try {
    const store = createArticleEvolutionStore(dir);
    store.savePublishedRecent({ items: [{ id: 'x', title: 'X', reads: 1 }] });
    const saved = store.savePublishedRecent({ items: [{ id: 'x', title: 'X', reads: 2 }] });
    assert.equal(saved.items.length, 1);
    assert.equal(saved.items[0].reads, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('去 AI 味分析给出可数硬指标与问题清单', () => {
  const clean = analyzeWording('模型今天更新了。我先试了三个功能。第二个最有用。');
  assert.equal(clean.transitions.length, 0);
  assert.equal(clean.verdict, 'low');
  assert.ok(clean.issues.some(issue => issue.code === 'NO_EMPHASIS'));
  const smelly = analyzeWording('与此同时，不难发现这个方向值得关注。\n\n值得注意的是，在一定程度上这是一次升级。');
  assert.ok(smelly.aiSmell > clean.aiSmell);
  assert.ok(smelly.issues.some(issue => issue.code === 'TRANSITIONS'));
  assert.ok(smelly.issues.some(issue => issue.code === 'HEDGES'));
  // 单个换行是段内换行，只有空行才算新段落。
  assert.equal(analyzeWording('第一句。\n第二句。').paragraphs, 1);
  assert.equal(analyzeWording('第一段。\n\n第二段。').paragraphs, 2);
});

test('coverage 分母是全部近作，而不是缩小后的 cohort 子集', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-coverage-denom-'));
  try {
    const items = [
      { id: 'n1', title: '有 24h 快照 1', publishedAt: isoDaysAgo(1), reads: 120, note: '选题:工具更新' },
      { id: 'n2', title: '有 24h 快照 2', publishedAt: isoDaysAgo(2), reads: 110, note: '选题:工具更新' },
      { id: 'o1', title: '累计口径 1', publishedAt: isoDaysAgo(4), reads: 900 },
      { id: 'o2', title: '累计口径 2', publishedAt: isoDaysAgo(5), reads: 700 },
      { id: 'o3', title: '累计口径 3', publishedAt: isoDaysAgo(6), reads: 500, note: '选题:工具更新' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: id => (['n1', 'n2'].includes(id) ? [{
        capturedAt: new Date(Date.parse(items.find(item => item.id === id).publishedAt) + 24 * 3600000).toISOString(),
        reads: 100,
      }] : []),
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(memory.cohorts.basis, 'total');
    assert.equal(memory.cohorts.basisCount, 3);
    // 全部 5 篇里有 3 篇打了 topic 标签；分母是 5，而不是 cohort 子集的 3。
    assert.equal(memory.cohorts.coverage.total, 5);
    assert.equal(memory.cohorts.dimensions.topic.coverage, 0.6);
    assert.equal(memory.cohorts.featureCoverage.byDimension.topic, 0.6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('「待定」不算已打标，不抬 confidence 与覆盖率', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-pending-value-'));
  try {
    const note = '选题:待定；角度:待定；框架:待定；开篇:待定；结尾:待定；标题句式:待定；配图:待定；强调:待定';
    const items = [{ id: 'd1', title: '全部待定', publishedAt: isoDaysAgo(1), reads: 100, note }];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title }) => ({ id, title, note })) });
    const memory = store.getMemory();
    const feature = memory.features.find(item => item.id === 'd1');
    assert.equal(feature.confidence, 0);
    assert.equal(feature.source, 'none');
    assert.equal(memory.cohorts.coverage.featured, 0);
    assert.equal(memory.cohorts.featureCoverage.byDimension.topic, 0);
    assert.equal(memory.cohorts.dimensions.topic.coverage, 0);
    store.saveArticleFeatures([{ id: 'd1', title: '全部待定', topic: '待定' }]);
    assert.equal(store.getMemory().features.find(item => item.id === 'd1').confidence, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('角度 / 开篇 / 结尾自由文本收成受控词表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-text-taxonomy-'));
  try {
    const items = [
      { id: 'x1', title: 'A', publishedAt: isoDaysAgo(1), reads: 300, note: '选题:工具更新；角度:亲测体验；开篇:冲突开场；结尾:行动清单' },
      { id: 'x2', title: 'B', publishedAt: isoDaysAgo(2), reads: 200, note: '选题:工具更新；角度:对比评测；开篇:数字 3；结尾:号召关注' },
      { id: 'x3', title: 'C', publishedAt: isoDaysAgo(3), reads: 100, note: '选题:工具更新；角度:教程方法；开篇:提问；结尾:预告下篇' },
    ];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => [],
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(memory.features.find(item => item.id === 'x2').opening, '数字开场');
    assert.equal(memory.features.find(item => item.id === 'x3').opening, '提问开场');
    assert.equal(memory.features.find(item => item.id === 'x3').ending, '预告下篇');
    for (const value of ['angles', 'openings', 'endings']) {
      assert.ok(Array.isArray(memory.cohorts.taxonomy[value]));
    }
    assert.ok(memory.cohorts.taxonomy.angles.includes('亲测体验'));
    assert.ok(memory.cohorts.taxonomy.openings.includes('数字开场'));
    assert.ok(memory.cohorts.taxonomy.endings.includes('行动清单'));
    const topics = memory.cohorts.dimensions.angle.groups.map(group => group.value).sort();
    assert.deepEqual(topics, ['亲测体验', '对比评测', '教程方法']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('近作数据未变时 updatedAt.publishedRecent 不再每次 GET 变化', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-updated-at-'));
  try {
    let clock = FIXED_NOW;
    const live = { items: [{ id: 'u1', title: 'U1', publishedAt: isoDaysAgo(1), reads: 10 }] };
    const store = createArticleEvolutionStore(dir, {
      now: () => clock,
      listPublished: () => ({ items: live.items }),
    });
    store.savePublishedRecent({ fromLive: true, days: 7 });
    clock += 60_000;
    const first = store.getMemory().updatedAt.publishedRecent;
    clock += 60_000;
    const second = store.getMemory().updatedAt.publishedRecent;
    assert.equal(second, first);
    // 指标真的变化时才顶新刷新时间。
    live.items[0].reads = 11;
    clock += 60_000;
    assert.notEqual(store.getMemory().updatedAt.publishedRecent, second);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('显式传不存在的 id 返回 NOT_FOUND，而不是悄悄新建', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-not-found-'));
  try {
    const store = createArticleEvolutionStore(dir, { now: () => FIXED_NOW });
    assert.throws(() => store.saveHypotheses([{ id: 'missing', status: 'supported' }]),
      error => error.code === 'HYPOTHESIS_NOT_FOUND');
    assert.throws(() => store.savePredictions([{ id: 'missing', status: 'confirmed' }]),
      error => error.code === 'PREDICTION_NOT_FOUND');
    assert.throws(() => store.resolvePrediction('missing', 'confirmed'),
      error => error.code === 'PREDICTION_NOT_FOUND');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('批量快照接口只查一次，避免逐篇查询', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-batch-snapshots-'));
  try {
    const items = [
      { id: 'b1', title: 'B1', publishedAt: isoDaysAgo(1), reads: 100, note: '选题:工具更新' },
      { id: 'b2', title: 'B2', publishedAt: isoDaysAgo(2), reads: 80, note: '选题:工具更新' },
      { id: 'b3', title: 'B3', publishedAt: isoDaysAgo(3), reads: 60, note: '选题:工具更新' },
    ];
    const calls = [];
    const store = createArticleEvolutionStore(dir, {
      now: () => FIXED_NOW,
      listPublished: () => ({ items }),
      listSnapshots: () => { throw new Error('不应逐篇查询快照'); },
      listSnapshotsBatch: ids => {
        calls.push(ids);
        const reads = { b1: 90, b2: 70, b3: 50 };
        return new Map(ids.map(id => [id, [{
          capturedAt: new Date(Date.parse(items.find(item => item.id === id).publishedAt) + 24 * 3600000).toISOString(),
          reads: reads[id],
        }]]));
      },
    });
    store.savePublishedRecent({ fromLive: true, days: 7, items: items.map(({ id, title, note }) => ({ id, title, note })) });
    const memory = store.getMemory();
    assert.equal(calls.length, 1);
    assert.equal(memory.cohorts.basis, '24h');
    assert.equal(memory.cohorts.coverage.at24h, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('进化写入合并成一次变更通知，退订后不再接收', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-evolution-events-'));
  try {
    const store = createArticleEvolutionStore(dir, { now: () => FIXED_NOW });
    const events = [];
    const unsubscribe = store.subscribe(event => events.push(event));
    store.saveLatestAnalysis('# 本轮复盘\n内容');
    store.addStandingRule({ text: '直接写事实，不写空泛判断', source: 'human' });
    assert.equal(events.length, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].areas.sort(), ['latestAnalysis', 'standingRules']);
    assert.ok(events[0].at);
    unsubscribe();
    store.saveLatestAnalysis('# 下一轮复盘\n内容');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
