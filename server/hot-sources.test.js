import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseWeiboHotSearch, parseDouyinHotSearch, parseBaiduHotSearch,
  fetchMultiPlatformHotspots, normalizeHotPlatformIds, hotPlatforms, defaultHotPlatformIds,
} from './hot-sources.js';

const weiboPayload = { ok: 1, data: { realtime: [
  { word: '话题一', realpos: 1, num: 1056057 },
  { word: '话题二', realpos: 2, num: 900000 },
  { word: '', realpos: 3, num: 1 },
] } };

// 实测形状：推广位只有 is_ad，没有 realpos，夹在真实条目中间。
const weiboPayloadWithAds = { ok: 1, data: { realtime: [
  { word: '真实话题一', realpos: 1, num: 1589221 },
  { word: '京东11.11最后1天巅峰直降5折起', num: 635480, is_ad: 1, icon_desc: '大促' },
  { word: '真实话题二', realpos: 2, num: 880145 },
  { word: '路同行山河', num: 363303, is_ad: 1, icon_desc: '荐' },
  { word: '真实话题三', realpos: 3, num: 703904 },
] } };

const douyinPayload = { data: { word_list: [
  { word: '抖音话题一', position: 1, hot_value: 11667646 },
  { word: '抖音话题二', position: 2, hot_value: 9000000 },
] } };

const baiduHtml = `<html><!--s-data:${JSON.stringify({ data: { cards: [
  { component: 'hotList', content: [{ word: '百度话题一', index: 0, hotScore: '123', rawUrl: 'https://www.baidu.com/s?wd=1' }] },
] } })}--></html>`;

const okJson = payload => async () => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) });

test('微博热搜解析出排名、热度与可点击链接，并跳过空标题', () => {
  const items = parseWeiboHotSearch(weiboPayload, '2026-11-07T00:00:00.000Z');
  assert.equal(items.length, 2, '空标题应被跳过');
  assert.equal(items[0].title, '话题一');
  assert.equal(items[0].rank, 1);
  assert.equal(items[0].heat, '1056057');
  assert.equal(items[0].platform, '微博热搜');
  assert.equal(items[0].fetchedAt, '2026-11-07T00:00:00.000Z');
  assert.match(items[0].url, /^https:\/\/s\.weibo\.com\/weibo\?q=/);
});

test('微博热搜跳过付费推广位，排名不再断层', () => {
  const items = parseWeiboHotSearch(weiboPayloadWithAds);
  assert.equal(items.length, 3, '两个推广位必须被丢弃');
  assert.deepEqual(items.map(item => item.title), ['真实话题一', '真实话题二', '真实话题三']);
  assert.deepEqual(items.map(item => item.rank), [1, 2, 3], '丢掉推广位后排名连续');
  assert.ok(items.every(item => item.rank !== null), '真实条目都应有排名');
});

test('抖音热榜解析 position 与 hot_value', () => {  const items = parseDouyinHotSearch(douyinPayload);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, '抖音话题一');
  assert.equal(items[0].rank, 1);
  assert.equal(items[0].heat, '11667646');
  assert.match(items[0].url, /douyin\.com\/search/);
});

test('百度热搜仍可解析，保留原有能力', () => {
  const items = parseBaiduHotSearch(baiduHtml);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '百度话题一');
  assert.equal(items[0].url, 'https://www.baidu.com/s?wd=1');
});

test('平台页面结构变化时抛出明确错误，不返回模拟数据', () => {
  assert.throws(() => parseWeiboHotSearch({ data: {} }), /结构已变化/);
  assert.throws(() => parseDouyinHotSearch({ data: {} }), /结构已变化/);
  assert.throws(() => parseBaiduHotSearch('<html>no data</html>'), /结构已变化/);
  assert.throws(() => parseWeiboHotSearch({ data: { realtime: [] } }), /返回为空/);
});

test('多平台聚合串行合并，ID 全局唯一且带平台前缀', async () => {
  const result = await fetchMultiPlatformHotspots(['weibo', 'douyin'], {
    fetchImpl: async url => (String(url).includes('weibo') ? okJson(weiboPayload)() : okJson(douyinPayload)()),
  });
  assert.equal(result.warnings.length, 0);
  assert.equal(result.hotspots.length, 4);
  const ids = result.hotspots.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length, 'ID 必须唯一');
  assert.ok(ids.every(id => /^(weibo|douyin)-\d+$/.test(id)), 'ID 需带平台前缀');
  assert.deepEqual([...new Set(result.hotspots.map(item => item.platform))], ['微博热搜', '抖音热榜']);
});

test('单平台失败只进 warnings，其余平台照常返回', async () => {
  const result = await fetchMultiPlatformHotspots(['weibo', 'douyin'], {
    fetchImpl: async url => {
      if (String(url).includes('weibo')) return { ok: false, status: 403, text: async () => '' };
      return okJson(douyinPayload)();
    },
  });
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0].message, /微博热搜抓取失败.*403/);
  assert.equal(result.hotspots.length, 2, '抖音结果不受影响');
  assert.ok(result.hotspots.every(item => item.platform === '抖音热榜'));
});

test('全部平台失败时抛出聚合错误，避免上层拿到空列表继续跑模型', async () => {
  await assert.rejects(
    () => fetchMultiPlatformHotspots(['weibo', 'douyin'], {
      fetchImpl: async () => { throw new Error('network down'); },
    }),
    /所有热搜平台均抓取失败/,
  );
});

test('limitPerPlatform 限制单平台条数', async () => {
  const result = await fetchMultiPlatformHotspots(['douyin'], {
    fetchImpl: okJson(douyinPayload),
    limitPerPlatform: 1,
  });
  assert.equal(result.hotspots.length, 1);
});

test('不支持的平台直接报错，而不是静默忽略', async () => {
  await assert.rejects(() => fetchMultiPlatformHotspots(['kuaishou'], { fetchImpl: okJson({}) }), /不支持的热搜平台/);
});

test('平台选择规范化：去重、过滤未知、空输入回退默认', () => {
  assert.deepEqual(normalizeHotPlatformIds(['douyin', 'weibo', 'douyin']), ['douyin', 'weibo']);
  assert.deepEqual(normalizeHotPlatformIds(['weibo', 'kuaishou']), ['weibo']);
  assert.deepEqual(normalizeHotPlatformIds([]), [...defaultHotPlatformIds]);
  assert.deepEqual(normalizeHotPlatformIds(undefined), [...defaultHotPlatformIds]);
  assert.throws(() => normalizeHotPlatformIds([], { strict: true }), /至少选择一个/);
  assert.throws(() => normalizeHotPlatformIds(['kuaishou'], { strict: true }), /不支持的热搜平台/);
});

test('默认平台不含百度，且平台清单包含微博与抖音', () => {
  assert.equal(defaultHotPlatformIds.includes('baidu'), false, '默认不再使用百度热搜');
  const ids = hotPlatforms.map(item => item.id);
  assert.ok(ids.includes('weibo'));
  assert.ok(ids.includes('douyin'));
  for (const platform of hotPlatforms) {
    assert.ok(platform.name && platform.description, `${platform.id} 需要名称与说明`);
  }
});
