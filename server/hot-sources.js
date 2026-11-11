/**
 * 多平台热搜聚合。
 *
 * 设计约定：
 * - 每个平台一个独立的抓取函数，互不影响。单平台失败只记 warning，不中断整体。
 * - 全部使用公开可访问的页面/接口，不绕过登录、不伪造 Cookie。
 * - 解析失败必须抛错（由调用方转成 warning），绝不返回模拟数据。
 * - 返回结构统一为 { id, title, rank, heat, url, platform, fetchedAt }，与既有热点形状一致，
 *   因此复用 topic-research.js 的引用校验（host-validate）无需改动。
 */

const defaultTimeoutMs = 15_000;
const userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 支持的热搜平台。顺序即聚合时的默认展示顺序。 */
export const hotPlatforms = [
  { id: 'weibo', name: '微博热搜', description: '微博实时热搜榜', homepage: 'https://s.weibo.com/top/summary' },
  { id: 'douyin', name: '抖音热榜', description: '抖音站内热点榜', homepage: 'https://www.douyin.com/hot' },
  { id: 'baidu', name: '百度热搜', description: '百度实时热搜榜', homepage: 'https://top.baidu.com/board?tab=realtime' },
];

export const defaultHotPlatformIds = ['weibo', 'douyin'];

function cleanText(value) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function toHeat(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? String(Math.round(number)) : '';
}

async function requestJson(url, { fetchImpl, headers = {}, timeoutMs = defaultTimeoutMs } = {}) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': userAgent, Accept: 'application/json, text/plain, */*', ...headers },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (!text.trim()) throw new Error('返回内容为空');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('返回内容不是有效 JSON（接口可能已变更）');
  }
}

/**
 * 微博实时热搜。`realtime` 数组里 realpos 为排名，num 为热度值。
 *
 * realtime 里混着付费推广位：这类行带 `is_ad: 1`、没有 realpos，夹在真实条目之间
 * 还会造成排名断层（实测出现 1、2、3、广告、4…）。推广位不是热搜条目，交给模型
 * 只会消耗预算并产生「蹭广告」的选题，所以在解析阶段就丢掉。
 */
export function parseWeiboHotSearch(payload, fetchedAt = new Date().toISOString()) {
  const rows = payload?.data?.realtime;
  if (!Array.isArray(rows)) throw new Error('微博热搜结构已变化，未读取到 realtime 列表');
  const results = [];
  for (const row of rows) {
    if (row?.is_ad) continue;
    const title = cleanText(row?.word || row?.note);
    if (!title || title.startsWith('#') && title.endsWith('#') && title.length < 3) continue;
    const rank = Number.isFinite(Number(row?.realpos)) ? Number(row.realpos) : null;
    const search = encodeURIComponent(title.replace(/^#|#$/g, ''));
    results.push({
      id: `weibo-${results.length + 1}`,
      title: title.slice(0, 180),
      rank,
      heat: toHeat(row?.num),
      url: `https://s.weibo.com/weibo?q=${search}`,
      platform: '微博热搜',
      fetchedAt,
    });
  }
  if (!results.length) throw new Error('微博热搜返回为空');
  return results;
}

/** 抖音热榜。word_list 里 position 为排名，hot_value 为热度值。 */
export function parseDouyinHotSearch(payload, fetchedAt = new Date().toISOString()) {
  const rows = payload?.data?.word_list;
  if (!Array.isArray(rows)) throw new Error('抖音热榜结构已变化，未读取到 word_list 列表');
  const results = [];
  for (const row of rows) {
    const title = cleanText(row?.word);
    if (!title) continue;
    const rank = Number.isFinite(Number(row?.position)) ? Number(row.position) : null;
    results.push({
      id: `douyin-${results.length + 1}`,
      title: title.slice(0, 180),
      rank,
      heat: toHeat(row?.hot_value),
      url: `https://www.douyin.com/search/${encodeURIComponent(title)}`,
      platform: '抖音热榜',
      fetchedAt,
    });
  }
  if (!results.length) throw new Error('抖音热榜返回为空');
  return results;
}

/** 百度热搜：页面内嵌 `<!--s-data:{...}-->`，取 hotList 卡片的条目。 */
export function parseBaiduHotSearch(html, fetchedAt = new Date().toISOString()) {
  const match = String(html).match(/<!--s-data:([\s\S]*?)-->/);
  if (!match) throw new Error('百度热搜页面结构已变化，未读取到热榜数据');
  const cards = JSON.parse(match[1]).data?.cards || [];
  const rows = cards.flatMap(card => card.component === 'hotList' ? card.content || [] : []);
  const results = [];
  for (const row of rows) {
    const title = cleanText(row?.word || row?.query);
    if (!title) continue;
    let url = '';
    try { url = new URL(row?.rawUrl || row?.url).href; } catch { url = ''; }
    results.push({
      id: `baidu-${results.length + 1}`,
      title: title.slice(0, 180),
      rank: Number.isFinite(Number(row?.index)) ? Number(row.index) : null,
      heat: toHeat(row?.hotScore),
      url,
      platform: '百度热搜',
      fetchedAt,
    });
  }
  if (!results.length) throw new Error('百度热搜返回为空');
  return results;
}

const fetchers = {
  weibo: ({ fetchImpl, timeoutMs }) => requestJson('https://weibo.com/ajax/side/hotSearch', {
    fetchImpl, timeoutMs, headers: { Referer: 'https://weibo.com/hot/search' },
  }).then(payload => parseWeiboHotSearch(payload)),

  douyin: ({ fetchImpl, timeoutMs }) => requestJson('https://www.douyin.com/aweme/v1/web/hot/search/list/', {
    fetchImpl, timeoutMs, headers: { Referer: 'https://www.douyin.com/' },
  }).then(payload => parseDouyinHotSearch(payload)),

  baidu: async ({ fetchImpl, timeoutMs }) => {
    const response = await fetchImpl('https://top.baidu.com/board?tab=realtime', {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': userAgent },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseBaiduHotSearch(await response.text());
  },
};

/**
 * 聚合多个平台的热搜。
 *
 * @returns {{ hotspots: Array, warnings: Array<{platform: string, message: string}> }}
 *   - 单平台失败只进 warnings，其余平台照常返回。
 *   - 全部失败才抛出，避免上层拿到空列表继续跑模型。
 */
export async function fetchMultiPlatformHotspots(platformIds = defaultHotPlatformIds, {
  fetchImpl = fetch,
  timeoutMs = defaultTimeoutMs,
  // 单平台 10 条：多平台聚合后总量可控。实测送入模型的热点 JSON 超过约 10KB
  // 会让上游网关 504（40 条 ≈ 10KB 已触发），10 条/平台 × 2 平台 ≈ 5KB 稳定。
  limitPerPlatform = 10,
} = {}) {
  const requested = Array.isArray(platformIds) && platformIds.length ? platformIds : defaultHotPlatformIds;
  const unknown = requested.filter(id => !fetchers[id]);
  if (unknown.length) throw new Error(`不支持的热搜平台：${unknown.join('、')}`);

  const warnings = [];
  const hotspots = [];
  // 串行抓取：平台接口对并发敏感，且单次生成不需要抢时间。
  for (const id of requested) {
    const platformName = hotPlatforms.find(item => item.id === id)?.name ?? id;
    try {
      const items = await fetchers[id]({ fetchImpl, timeoutMs });
      for (const item of items.slice(0, limitPerPlatform)) {
        hotspots.push({ ...item, id: `${id}-${hotspots.length + 1}` });
      }
    } catch (error) {
      warnings.push({ platform: id, message: `${platformName}抓取失败：${error?.message ?? '未知错误'}` });
    }
  }

  if (!hotspots.length) {
    const detail = warnings.map(item => item.message).join('；');
    throw new Error(`所有热搜平台均抓取失败${detail ? `：${detail}` : ''}。请检查网络后重试，或改用 RSS 订阅源选题。`);
  }
  return { hotspots, warnings };
}

/** 校验并规范化平台 ID 列表（设置页与插件共用）。 */
export function normalizeHotPlatformIds(input, { strict = false } = {}) {
  if (input === undefined || input === null) return [...defaultHotPlatformIds];
  const raw = Array.isArray(input) ? input : [input];
  const valid = new Set(hotPlatforms.map(item => item.id));
  const seen = new Set();
  const result = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !value.trim()) {
      if (strict) throw new Error('热搜平台标识无效');
      continue;
    }
    const id = value.trim();
    if (!valid.has(id)) {
      if (strict) throw new Error(`不支持的热搜平台：${id}`);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  if (strict && !result.length) throw new Error('至少选择一个热搜平台');
  return result.length ? result : [...defaultHotPlatformIds];
}
