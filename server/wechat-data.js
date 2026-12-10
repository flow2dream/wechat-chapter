// 公众号文章数据查询：网页、MCP 和导出共用同一套读取与统计口径。
// 只看已经采集到本机的快照，不推断微信后台没有返回的数字。

export const metricFields = {
  reads: ['阅读次数', '阅读量', '浏览量', '图文阅读次数', '阅读', 'read_count', 'reads'],
  readers: ['阅读人数', '图文阅读人数', 'readers', 'read_user'],
  likes: ['点赞次数', '点赞数', '点赞', 'like_count', 'likes'],
  likers: ['点赞人数'],
  shares: ['分享次数', '分享数', '分享', 'share_count', 'shares'],
  sharers: ['分享人数', '转发人数'],
  favorites: ['收藏次数', '收藏数', '收藏', 'favorite_count', 'favorites'],
  favoriters: ['收藏人数'],
};

const CHANGE_METRIC_FIELDS = [
  ['reads', '阅读量'],
  ['readers', '阅读人数'],
  ['likes', '点赞'],
  ['shares', '分享'],
  ['favorites', '收藏'],
];

/** 对比两次采集的展示指标，生成可读的增减明细。 */
export function collectMetricChanges(previousMetrics = [], nextMetrics = []) {
  const changes = [];
  for (const [field, label] of CHANGE_METRIC_FIELDS) {
    const from = latestDisplayMetricValue(previousMetrics, field);
    const to = latestDisplayMetricValue(nextMetrics, field);
    if (to === null) continue;
    if (from === to) continue;
    changes.push({ field, label, from, to });
  }
  return changes;
}

const cumulativePeriods = new Set(['', 'total', '累计', '全部', 'lifetime', 'all']);
const metricUnits = new Set(['count', '次', '个', '人', 'views']);
const metricFallbacks = { likes: 'likers', shares: 'sharers', favorites: 'favoriters' };

export function latestMetricValue(metrics, field) {
  const names = metricFields[field] ?? [];
  if (!names.length) return null;
  const matches = (Array.isArray(metrics) ? metrics : []).filter(metric => names.includes(metric.name)
    && (!metric.period || cumulativePeriods.has(String(metric.period)))
    && (!metric.unit || metricUnits.has(String(metric.unit)))
    && typeof metric.value === 'number' && Number.isFinite(metric.value) && metric.value >= 0);
  if (!matches.length) return null;
  return [...matches].sort((left, right) => String(right.measuredAt ?? '').localeCompare(String(left.measuredAt ?? '')))[0].value;
}

function latestDisplayMetricValue(metrics, field) {
  const direct = latestMetricValue(metrics, field);
  if (direct !== null) return direct;
  const fallback = metricFallbacks[field];
  return fallback ? latestMetricValue(metrics, fallback) : null;
}

function numericValues(records, field) {
  return records.map(record => latestDisplayMetricValue(record.metrics, field)).filter(value => value !== null);
}

function sum(values) {
  return values.length ? values.reduce((total, value) => total + value, 0) : null;
}

export function toArticleCard(record) {
  const metrics = Array.isArray(record.metrics) ? record.metrics : [];
  return {
    id: record.id,
    accountId: record.accountId ?? '',
    pageType: record.pageType ?? '',
    title: record.title ?? '',
    author: record.author ?? '',
    summary: record.summary ?? '',
    url: record.url ?? '',
    publishedAt: record.publishedAt ?? null,
    capturedAt: record.capturedAt ?? record.lastSeenAt ?? null,
    firstSeenAt: record.firstSeenAt ?? null,
    lastSeenAt: record.lastSeenAt ?? record.capturedAt ?? null,
    reads: latestMetricValue(metrics, 'reads'),
    readers: latestMetricValue(metrics, 'readers'),
    likes: latestDisplayMetricValue(metrics, 'likes'),
    shares: latestDisplayMetricValue(metrics, 'shares'),
    favorites: latestDisplayMetricValue(metrics, 'favorites'),
    metricCount: metrics.length,
  };
}

function metricSummary(records, field, label) {
  const values = numericValues(records, field);
  return { field, label, value: sum(values), coverage: values.length };
}

const timeValue = value => {
  const time = Date.parse(value ?? '');
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
};

const sorters = {
  reads: (left, right) => (right.reads ?? right.readers ?? -1) - (left.reads ?? left.readers ?? -1)
    || timeValue(right.publishedAt) - timeValue(left.publishedAt),
  title: (left, right) => String(left.title).localeCompare(String(right.title), 'zh-CN')
    || String(right.id).localeCompare(String(left.id)),
  // 无发布时间的沉底；同日再按采集时间，避免刷新后顺序乱跳。
  published: (left, right) => timeValue(right.publishedAt) - timeValue(left.publishedAt)
    || timeValue(right.lastSeenAt) - timeValue(left.lastSeenAt),
  captured: (left, right) => timeValue(right.lastSeenAt) - timeValue(left.lastSeenAt)
    || timeValue(right.publishedAt) - timeValue(left.publishedAt),
};

export function listWechatArticles(store, { query = '', pageType = '', accountId = '', sort = 'published', minReads = 0, limit = 20, offset = 0, days = 0 } = {}) {
  const records = store.wechatContentRecords({
    accountId: String(accountId ?? '').slice(0, 128),
    pageType: ['published', 'drafts', 'analytics'].includes(pageType) ? pageType : '',
    query: String(query ?? '').trim().slice(0, 200),
  });
  const all = records.map(toArticleCard);
  // days > 0 时只保留最近 N 天发布的文章（无发布时间的沉底，不会进入窗口）。
  const windowDays = Math.max(0, Math.min(3650, Number(days) || 0));
  const windowed = windowDays > 0
    ? all.filter(item => timeValue(item.publishedAt) >= Date.now() - windowDays * 86400000)
    : all;
  const visible = minReads > 0 ? windowed.filter(item => (item.reads ?? item.readers ?? 0) >= minReads) : windowed;
  const visibleIds = new Set(visible.map(item => item.id));
  const filtered = records.filter(record => visibleIds.has(record.id));
  const sorter = sorters[sort] ?? sorters.published;
  const sorted = [...visible].sort((left, right) => sorter(left, right) || String(right.id).localeCompare(String(left.id)));
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 20));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const published = filtered.filter(item => item.pageType !== 'drafts');
  return {
    total: filtered.length,
    limit: safeLimit,
    offset: safeOffset,
    sort: sorters[sort] ? sort : 'published',
    summary: {
      articles: filtered.length,
      publishedArticles: published.length,
      reads: metricSummary(published, 'reads', '阅读量'),
      readers: metricSummary(published, 'readers', '阅读人数'),
      likes: metricSummary(published, 'likes', '点赞'),
      shares: metricSummary(published, 'shares', '分享'),
      favorites: metricSummary(published, 'favorites', '收藏'),
    },
    items: sorted.slice(safeOffset, safeOffset + safeLimit),
  };
}

export function wechatOverview(store, { days = 30 } = {}) {
  const records = store.wechatContentRecords();
  const published = records.filter(record => record.pageType !== 'drafts');
  const cards = published.map(toArticleCard);
  const runLimit = 1;
  const runs = store.wechatSyncRuns({ limit: runLimit });
  const accountMap = new Map();
  for (const record of records) {
    const key = record.accountId || 'wechat-account';
    const current = accountMap.get(key) ?? { accountId: key, articles: 0, reads: 0, readers: 0, lastSeenAt: null };
    current.articles += 1;
    current.reads += latestMetricValue(record.metrics, 'reads') ?? 0;
    current.readers += latestMetricValue(record.metrics, 'readers') ?? 0;
    const capturedAt = record.capturedAt ?? record.lastSeenAt;
    if (!current.lastSeenAt || String(capturedAt) > current.lastSeenAt) current.lastSeenAt = capturedAt;
    accountMap.set(key, current);
  }
  const latestCapturedAt = (runs[0]?.capturedAt ?? runs[0]?.createdAt)
    ?? records.reduce((latest, record) => {
      const value = record.capturedAt ?? record.lastSeenAt ?? '';
      return value > latest ? value : latest;
    }, '');
  const since = Date.now() - Math.max(1, Math.min(3650, Number(days) || 30)) * 86400000;
  const recent = cards.filter(card => Number.isFinite(Date.parse(card.publishedAt)) && Date.parse(card.publishedAt) >= since);
  const trend = dailyTrend(store, { days });
  return {
    totalArticles: records.length,
    publishedArticles: published.length,
    draftArticles: records.length - published.length,
    latestCapturedAt: latestCapturedAt || null,
    snapshots: store.wechatSnapshotCount(),
    metrics: {
      reads: metricSummary(published, 'reads', '阅读量'),
      readers: metricSummary(published, 'readers', '阅读人数'),
      likes: metricSummary(published, 'likes', '点赞'),
      shares: metricSummary(published, 'shares', '分享'),
      favorites: metricSummary(published, 'favorites', '收藏'),
    },
    recent: {
      days: Number(days) || 30,
      articles: recent.length,
      reads: sum(recent.map(card => card.reads).filter(value => value !== null)) ?? 0,
    },
    accounts: [...accountMap.values()].sort((left, right) => right.articles - left.articles),
    sync: {
      runs: store.wechatSyncRuns({ limit: 5 }),
      lastRun: runs[0] ?? null,
    },
    trendPoints: trend.points,
    trendSummary: {
      days: trend.points.length,
      dailyReads: trend.totals.dailyReads,
      dailyReaders: trend.totals.dailyReaders,
      cumulativeReads: trend.totals.cumulativeReads,
      cumulativeReaders: trend.totals.cumulativeReaders,
    },
    generatedAt: new Date().toISOString(),
    note: '阅读量为各篇文章累计阅读之和；数据来自本机已采集快照，微信后台统计存在更新延迟。',
  };
}

export function dailyTrend(store, { days = 0, startDate = '', endDate = '', metric = 'reads' } = {}) {
  const all = store.wechatDailyAnalytics();
  const safeMetric = ['reads', 'readers'].includes(metric) ? metric : 'reads';
  let points = all;
  if (startDate || endDate) {
    points = points.filter(point => (!startDate || point.day >= startDate) && (!endDate || point.day <= endDate));
  } else if (Number(days) > 0) {
    const cutoff = new Date(Date.now() - Number(days) * 86400000).toISOString().slice(0, 10);
    points = points.filter(point => point.day >= cutoff);
  }
  const totals = points.reduce((result, point) => {
    result.dailyReads += point.daily.reads?.value ?? 0;
    result.dailyReaders += point.daily.readers?.value ?? 0;
    result.cumulativeReads += point.cumulative.reads?.value ?? 0;
    result.cumulativeReaders += point.cumulative.readers?.value ?? 0;
    return result;
  }, { dailyReads: 0, dailyReaders: 0, cumulativeReads: 0, cumulativeReaders: 0 });
  return {
    metric: safeMetric,
    range: {
      start: points[0]?.day ?? null,
      end: points.at(-1)?.day ?? null,
      days: points.length,
    },
    points: points.map(point => ({
      day: point.day,
      daily: point.daily,
      cumulative: point.cumulative,
    })),
    totals,
    note: '当天数据只使用带统计日期的日数据；累计数据是当天各篇最后一次累计读数之和，不能当作当天新增。',
  };
}

export function wechatArticleDetail(store, id, { snapshotLimit = 60 } = {}) {
  const record = store.wechatContentById(id);
  if (!record) return null;
  const card = toArticleCard(record);
  const snapshots = store.wechatContentSnapshots(id, { limit: snapshotLimit });
  const history = snapshots.map(snapshot => ({
    capturedAt: snapshot.capturedAt,
    reads: latestMetricValue(snapshot.metrics, 'reads'),
    readers: latestMetricValue(snapshot.metrics, 'readers'),
    likes: latestMetricValue(snapshot.metrics, 'likes'),
    shares: latestMetricValue(snapshot.metrics, 'shares'),
    favorites: latestMetricValue(snapshot.metrics, 'favorites'),
  })).reverse();
  return {
    article: card,
    metrics: Array.isArray(record.metrics) ? record.metrics : [],
    history,
    snapshots: snapshots.slice(0, snapshotLimit),
  };
}

export function wechatDump(store) {
  const records = store.wechatContentRecords();
  return {
    wechatContents: records,
    wechatSnapshots: records.flatMap(record => store.wechatContentSnapshots(record.id, { limit: 500 }).map(snapshot => ({ contentId: record.id, ...snapshot }))),
    wechatSyncRuns: store.wechatSyncRuns({ limit: 200 }),
  };
}
