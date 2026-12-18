// 公众号文章数据查询：网页、MCP 和导出共用同一套读取与统计口径。
import { coreFields, isShareMetric, metricDefinitions, metricSample, metricValue as latestMetricValue, shareConflict } from '../src/wechat-metrics.js';
import { uniqueWechatMetrics } from './wechat/collection.mjs';
import { publicationCutoff, readingPoints, readingRange, readingRangeSummary } from '../src/wechat-range.js';
export { metricFields, metricValue as latestMetricValue } from '../src/wechat-metrics.js';

// 分批采集或按日整合后，整行的时间和编号不一定属于最终选中的阅读指标。
export function toEvolutionSnapshot(snapshot) {
  const metric = metricSample(snapshot.metrics, 'reads');
  return {
    snapshotId: snapshot.readSnapshotId ?? snapshot.snapshotId,
    capturedAt: metric?.measuredAt || snapshot.capturedAt,
    reads: metric?.value ?? null,
    readers: latestMetricValue(snapshot.metrics, 'readers'),
  };
}

function articleMetrics(metrics) {
  return Object.fromEntries(metricDefinitions.map(({ id }) => [id, latestMetricValue(metrics, id)]));
}

const shareChangeFields = ['shareUnknown', 'shares', 'sharers'];

export function normalizeMetricChanges(metrics) {
  const share = shareChangeFields.map(field => metrics.find(metric => metric.field === field)).find(Boolean);
  if (!share) return metrics;
  return metrics.filter(metric => metric === share || !shareChangeFields.includes(metric.field))
    .map(metric => metric === share ? { ...metric, field: 'shares', label: '分享' } : metric);
}

/** 对比两次采集的展示指标，生成可读的增减明细。 */
export function collectMetricChanges(previousMetrics = [], nextMetrics = []) {
  const changes = [];
  for (const { id: field, label } of metricDefinitions) {
    const from = latestMetricValue(previousMetrics, field);
    const to = latestMetricValue(nextMetrics, field);
    if (to === null) {
      const candidates = shareConflict(nextMetrics, field);
      if (candidates && candidates.join() !== shareConflict(previousMetrics, field)?.join()) {
        changes.push({ field, label, from, to, conflict: true, candidates });
      }
      continue;
    }
    if (from === to) continue;
    changes.push({ field, label, from, to });
  }
  return changes;
}

function sum(values) {
  return values.length ? values.reduce((total, value) => total + value, 0) : null;
}

export function observedFields({ publishedAt, metrics }) {
  const fields = articleMetrics(metrics);
  return {
    publishedAt: Number.isFinite(Date.parse(publishedAt)), reads: fields.reads != null,
    likes: (fields.likers ?? fields.likes) != null, shares: fields.shares != null,
    readers: fields.readers != null, favorites: (fields.favoriters ?? fields.favorites) != null,
    recommenders: fields.recommenders != null, commenters: fields.commenters != null,
  };
}

export function toArticleCard(record) {
  const metrics = Array.isArray(record.metrics) ? uniqueWechatMetrics(record.metrics) : [];
  const measuredAt = {};
  const historical = [];
  for (const { id } of metricDefinitions) {
    const sample = metricSample(metrics, id);
    if (!sample) continue;
    measuredAt[id] = sample.measuredAt || null;
    // 每篇记录的最后一轮测量可能早于整批提交，不能用写库时间判断新旧。
    if (record.observedMetrics ? !record.observedMetrics.includes(id)
      : sample.measuredAt && Date.parse(sample.measuredAt) < Date.parse(record.capturedAt) - 300000) historical.push(id);
  }
  const observed = record.observed ?? observedFields(record);
  const missing = Object.keys(coreFields).filter(key => !observed[key]);
  const reports = metrics.filter(m => /^post30d:\d{4}-\d{2}-\d{2}$/.test(m.period)).sort((a,b) => b.period.localeCompare(a.period));
  const latestReport = reports.filter(m => m.period === reports[0].period).map(m => ({ ...m, period: null }));
  const post30d = reports.length ? { through: reports[0].period.slice(8),
    readers: latestMetricValue(latestReport, 'readers'), favoriters: latestMetricValue(latestReport, 'favoriters') } : null;
  return {
    id: record.id, measuredAt, historical, missing, post30d,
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
    ...articleMetrics(metrics),
    metricCount: metrics.length,
  };
}

// 复用已经解析过的卡片，列表与概览都按同一组字段统计。
function summarizeCards(cards) {
  return Object.fromEntries(metricDefinitions.map(({ id: field, label }) => {
    const values = cards.map(card => card[field]).filter(Number.isFinite);
    return [field, { field, label, value: sum(values), coverage: values.length }];
  }));
}

const timeValue = value => {
  const time = Date.parse(value ?? '');
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
};

const sorters = {
  reads: (left, right) => (right.reads ?? -1) - (left.reads ?? -1)
    || timeValue(right.publishedAt) - timeValue(left.publishedAt),
  readers: (left, right) => (right.readers ?? -1) - (left.readers ?? -1)
    || timeValue(right.publishedAt) - timeValue(left.publishedAt),
  title: (left, right) => String(left.title).localeCompare(String(right.title), 'zh-CN')
    || String(right.id).localeCompare(String(left.id)),
  // 仅列表排序回退到首次发现时间。时间窗和进化记忆仍然只认真实发布时间。
  published: (left, right) => timeValue(right.publishedAt || right.firstSeenAt) - timeValue(left.publishedAt || left.firstSeenAt)
    || timeValue(right.firstSeenAt) - timeValue(left.firstSeenAt),
  firstSeen: (left, right) => timeValue(right.firstSeenAt) - timeValue(left.firstSeenAt),
  likers: (left, right) => (right.likers ?? -1) - (left.likers ?? -1),
  likes: (left, right) => (right.likes ?? -1) - (left.likes ?? -1),
  shares: (left, right) => (right.shares ?? -1) - (left.shares ?? -1),
  captured: (left, right) => timeValue(right.lastSeenAt) - timeValue(left.lastSeenAt)
    || timeValue(right.publishedAt) - timeValue(left.publishedAt),
};

export function listWechatArticles(store, { query = '', pageType = '', accountId = '', sort = 'published', minReads = 0, requireReads = false, incomplete = false, limit = 20, offset = 0, days = 0 } = {}) {
  const records = store.wechatContentRecords({
    accountId: String(accountId ?? '').slice(0, 128),
    pageType: ['published', 'drafts', 'analytics'].includes(pageType) ? pageType : '',
    query: String(query ?? '').trim().slice(0, 200),
  });
  const windowDays = Math.max(0, Math.min(3650, Math.trunc(days) || 0));
  const now = Date.now();
  const since = windowDays ? publicationCutoff(windowDays, now) : null;
  const filtered = [];
  for (const record of records) {
    const time = timeValue(record.publishedAt);
    if (since !== null && (time < since || time > now)) continue;
    const card = toArticleCard(record);
    if (incomplete && !card.missing.length) continue;
    if ((requireReads || minReads > 0) && (card.reads === null || card.reads < minReads)) continue;
    filtered.push(card);
  }
  const order = Object.hasOwn(sorters, sort) ? sort : 'published';
  const sorter = sorters[order];
  filtered.sort((left, right) => sorter(left, right) || String(right.id).localeCompare(String(left.id)));
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 20));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const published = filtered.filter(item => item.pageType !== 'drafts');
  return {
    total: filtered.length,
    limit: safeLimit,
    offset: safeOffset,
    sort: order,
    summary: {
      articles: filtered.length,
      incomplete: published.filter(card => card.missing.length).length,
      undated: published.filter(card => !card.publishedAt).length,
      historical: Object.fromEntries(metricDefinitions.map(({id}) => [id, published.filter(c => c.historical.includes(id)).length])),
      publishedArticles: published.length,
      ...summarizeCards(published),
    },
    items: filtered.slice(safeOffset, safeOffset + safeLimit),
  };
}

export function wechatOverview(store, { days = 30, includeTrend = true } = {}) {
  const records = store.wechatContentRecords();
  const cards = records.filter(record => record.pageType !== 'drafts').map(toArticleCard);
  const runs = store.wechatSyncRuns({ limit: 5 });
  const accountMap = new Map();
  for (const record of cards) {
    const key = record.accountId || 'wechat-account';
    const current = accountMap.get(key) ?? { accountId: key, articles: 0, reads: null, readers: null, lastSeenAt: null };
    current.articles += 1;
    if (record.reads !== null) current.reads = (current.reads ?? 0) + record.reads;
    if (record.readers !== null) current.readers = (current.readers ?? 0) + record.readers;
    const capturedAt = record.capturedAt ?? record.lastSeenAt;
    if (!current.lastSeenAt || String(capturedAt) > current.lastSeenAt) current.lastSeenAt = capturedAt;
    accountMap.set(key, current);
  }
  const latestCapturedAt = (runs[0]?.capturedAt ?? runs[0]?.createdAt)
    ?? records.reduce((latest, record) => {
      const value = record.capturedAt ?? record.lastSeenAt ?? '';
      return value > latest ? value : latest;
    }, '');
  const now = Date.now();
  const windowDays = Math.max(1, Math.min(3650, Math.trunc(days) || 30));
  const since = publicationCutoff(windowDays, now);
  const recent = cards.filter(card => {
    const time = timeValue(card.publishedAt);
    return time >= since && time <= now;
  });
  // Web 自行拉取可切换区间的完整趋势，轻量轮询无需重复扫描所有快照。
  const trend = includeTrend ? dailyTrend(store, { days: windowDays }) : null;
  return {
    totalArticles: records.length,
    publishedArticles: cards.length,
    draftArticles: records.length - cards.length,
    latestCapturedAt: latestCapturedAt || null,
    snapshots: store.wechatSnapshotCount(),
    metrics: summarizeCards(cards),
    recent: {
      days: windowDays,
      articles: recent.length,
      reads: sum(recent.map(card => card.reads).filter(Number.isFinite)),
    },
    accounts: [...accountMap.values()].sort((left, right) => right.articles - left.articles),
    sync: {
      runs,
      lastRun: runs[0] ?? null,
    },
    ...(trend && { trendPoints: trend.points, trendSummary: { days: trend.points.length, ...trend.totals } }),
    generatedAt: new Date().toISOString(),
    note: '按篇汇总最新累计指标，人数未跨文章去重。分享取发表记录中分享箭头旁的数字，每篇只计一次。微信后台统计可能延迟。',
  };
}

export function dailyTrend(store, { days = 0, startDate = '', endDate = '', metric = 'reads' } = {}) {
  const all = store.wechatDailyAnalytics();
  const safeMetric = ['reads', 'readers'].includes(metric) ? metric : 'reads';
  let points = all;
  if (startDate || endDate) {
    points = points.filter(point => (!startDate || point.day >= startDate) && (!endDate || point.day <= endDate));
  } else if (Number(days) > 0) {
    points = readingRange(all, Math.min(3650, Math.trunc(days))).days;
  }
  const summary = (mode, field) => readingRangeSummary(readingPoints(points, mode, field), mode);
  const totals = {
    dailyReads: summary('daily', 'reads'),
    dailyReaders: summary('daily', 'readers'),
    cumulativeReads: summary('cumulative', 'reads'),
    cumulativeReaders: summary('cumulative', 'readers'),
  };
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
    note: '趋势以最新数据日为截止日。日阅读量优先采用实际统计，仅在连续两天有累计快照时估算差值，estimatedCoverage 表示估算篇数。日合计只加有数据的日期，人数未去重，累计取区间各指标末次有效值。',
  };
}

export function wechatArticleDetail(store, id, { snapshotLimit = 60 } = {}) {
  const record = store.wechatContentById(id);
  if (!record) return null;
  const card = toArticleCard(record);
  const snapshots = store.wechatContentSnapshots(id, { limit: snapshotLimit });
  const history = snapshots.map(snapshot => ({
    capturedAt: snapshot.capturedAt,
    ...articleMetrics(snapshot.metrics),
  })).reverse();
  return {
    article: card,
    metrics: uniqueWechatMetrics(record.metrics ?? []).map(metric => isShareMetric(metric)
      ? { ...metric, name: '分享', unit: 'count' } : metric),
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
