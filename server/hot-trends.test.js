import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { saveHotspotSnapshot, hotspotTrends } from './hot-trends.js';

function memoryStore() {
  const snapshots = [];
  return {
    snapshots,
    saveHotspotSnapshot(snapshot) { snapshots.unshift(snapshot); },
    hotspotSnapshots(limit = 10) { return snapshots.slice(0, limit); },
  };
}

const hotA = [
  { id: 'weibo-1', title: '台风路径更新', rank: 1, platform: '微博热搜', heat: '900000', url: 'https://s.weibo.com/weibo?q=%E5%8F%B0%E9%A3%8E' },
  { id: 'weibo-2', title: '新手机发布', rank: 2, platform: '微博热搜', heat: '800000', url: 'https://s.weibo.com/weibo?q=%E6%89%8B%E6%9C%BA' },
  { id: 'weibo-3', title: '球队夺冠', rank: 3, platform: '微博热搜', heat: '700000', url: 'https://s.weibo.com/weibo?q=%E5%A4%BA%E5%86%A0' },
];
const hotB = [
  { id: 'weibo-1', title: '台风路径更新', rank: 2, platform: '微博热搜', heat: '850000', url: 'https://s.weibo.com/weibo?q=%E5%8F%B0%E9%A3%8E' },
  { id: 'weibo-2', title: '新手机发布', rank: 1, platform: '微博热搜', heat: '950000', url: 'https://s.weibo.com/weibo?q=%E6%89%8B%E6%9C%BA' },
  { id: 'weibo-4', title: '电影节开幕', rank: 4, platform: '微博热搜', heat: '500000', url: 'https://s.weibo.com/weibo?q=%E7%94%B5%E5%BD%B1%E8%8A%82' },
];

test('saveHotspotSnapshot stores capped hotspot list with metadata', () => {
  const store = memoryStore();
  const snapshot = saveHotspotSnapshot({ store, hotspots: hotA, researchId: 'r1', pluginId: 'topic-hot-reading' });
  assert.ok(snapshot.id);
  assert.equal(snapshot.hotspots.length, 3);
  assert.equal(snapshot.researchId, 'r1');
  assert.equal(store.snapshots.length, 1);
  // 空热点不落快照
  assert.equal(saveHotspotSnapshot({ store, hotspots: [] }), null);
  assert.equal(store.snapshots.length, 1);
  // 缺 store 时安全返回 null（host 回调不崩）
  assert.equal(saveHotspotSnapshot({ hotspots: hotA }), null);
});

test('hotspotTrends explains missing snapshots', () => {
  const report = hotspotTrends(memoryStore());
  assert.equal(report.groups, null);
  assert.match(report.note, /还没有热点快照/);
});

test('hotspotTrends with one snapshot notes comparison needs a second', () => {
  const store = memoryStore();
  saveHotspotSnapshot({ store, hotspots: hotA });
  const report = hotspotTrends(store);
  assert.equal(report.groups, null);
  assert.match(report.note, /只有 1 份快照/);
  assert.ok(report.latest.hotspots.length === 3);
});

test('hotspotTrends classifies new, rising, falling and steady', () => {
  const store = memoryStore();
  saveHotspotSnapshot({ store, hotspots: hotA });
  saveHotspotSnapshot({ store, hotspots: hotB });
  const report = hotspotTrends(store);
  // 快照按时间倒序：最新是 hotB
  assert.equal(report.latest.hotspots.length, 3);
  const titles = {
    rising: report.groups.rising.map(item => item.title),
    falling: report.groups.falling.map(item => item.title),
    steady: report.groups.steady.map(item => item.title),
    new: report.groups.new.map(item => item.title),
  };
  assert.deepEqual(titles.rising, ['新手机发布']); // 2 → 1
  assert.deepEqual(titles.falling, ['台风路径更新']); // 1 → 2
  assert.deepEqual(titles.steady, []); // 球队夺冠 从榜单消失，不进 steady
  assert.deepEqual(titles.new, ['电影节开幕']); // 新上榜
  assert.equal(report.summary.newCount, 1);
  assert.equal(report.summary.risingCount, 1);
  assert.equal(report.summary.fallingCount, 1);
  assert.match(report.note, /新上榜 1、上升 1、下降 1/);
});

test('rank-null hotspots join presence comparison without crashing', () => {
  const store = memoryStore();
  const nullRank = [
    { id: 'rss-1', title: 'RSS 条目一', rank: null, platform: 'RSS', heat: '', url: 'https://example.com/1' },
    { id: 'rss-2', title: 'RSS 条目二', rank: null, platform: 'RSS', heat: '', url: 'https://example.com/2' },
  ];
  saveHotspotSnapshot({ store, hotspots: nullRank });
  saveHotspotSnapshot({ store, hotspots: [nullRank[0]] });
  const report = hotspotTrends(store);
  assert.deepEqual(report.groups.new, []); // 都在上一份里
  assert.equal(report.groups.steady.length, 1);
  // 第二次只留了条目一，条目二属于消失，不参与四组
  assert.ok(!report.groups.falling.some(item => item.title === 'RSS 条目二'));
});

test('null rank from RSS is stored as null, not rank 0', () => {
  const store = memoryStore();
  // Number(null) === 0：不判空就会被当成第 0 名，趋势对比时把 RSS 条目误判成上升。
  const snapshot = saveHotspotSnapshot({ store, hotspots: [
    { id: 'rss-1', title: 'RSS 条目一', rank: null, platform: 'RSS', heat: '', url: 'https://example.com/1' },
    { id: 'rss-2', title: 'RSS 条目二', rank: undefined, platform: 'RSS', heat: '', url: 'https://example.com/2' },
    { id: 'rss-3', title: 'RSS 条目三', rank: '', platform: 'RSS', heat: '', url: 'https://example.com/3' },
    { id: 'weibo-1', title: '微博条目', rank: 3, platform: '微博热搜', heat: '9', url: 'https://s.weibo.com/1' },
  ] });
  assert.equal(snapshot.hotspots[0].rank, null);
  assert.equal(snapshot.hotspots[1].rank, null);
  assert.equal(snapshot.hotspots[2].rank, null);
  assert.equal(snapshot.hotspots[3].rank, 3, '真实名次照常保留');
});

test('trend ids are unique across rapid saves', () => {
  const ids = new Set();
  for (let index = 0; index < 50; index += 1) {
    const snapshot = saveHotspotSnapshot({ store: memoryStore(), hotspots: hotA });
    ids.add(snapshot.id);
  }
  assert.equal(ids.size, 50);
});
