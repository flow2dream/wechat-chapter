// 定时采集：服务运行期间按固定间隔触发公众号后台采集。
// 采集器本身负责登录态、翻页和保存；这里只负责调度、防重入和记录最近一次结果。
import { normalizeCollectionDays, normalizeCollectionLimit, scheduledHours } from './wechat/collection.mjs';

const DEFAULT_INTERVAL_MINUTES = 60;
const DEFAULT_PAGE_TYPE = 'published';
/** 最近四个自然日包含发布满 72 小时的时刻。 */
export const DEFAULT_COLLECT_DAYS = 4;

function timestamp(now) {
  return now().toISOString();
}

export function createCollectionScheduler({
  collector,
  save,
  intervalMinutes = DEFAULT_INTERVAL_MINUTES,
  pageType = DEFAULT_PAGE_TYPE,
  days = DEFAULT_COLLECT_DAYS,
  limit = null,
  resolveOptions = null,
  logger = null,
  now = () => new Date(),
  enabled = true,
  runOnStart = false,
  tiered = false,
  tierHistory = {},
  saveTiers = null,
} = {}) {
  if (!collector || typeof collector.startCollection !== 'function') {
    throw new Error('定时采集需要 collector.startCollection');
  }
  if (typeof save !== 'function') throw new Error('定时采集需要 save 回调');

  const minutes = Number(intervalMinutes);
  let intervalMs = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60_000) : 0;
  let active = Boolean(enabled) && intervalMs > 0;
  let started = false;
  let timer = null;
  let running = false;
  let lastRun = null;
  let nextRunAt = null;
  let collectDays = days;
  let collectLimit = limit;

  function getStatus() {
    return {
      enabled: active,
      intervalMinutes: intervalMs ? intervalMs / 60_000 : 0,
      pageType,
      days: collectDays,
      tiered,
      limit: collectLimit,
      running,
      lastRun,
      nextRunAt,
    };
  }

  function remember(run) {
    lastRun = { ...run, finishedAt: run.finishedAt ?? timestamp(now) };
    return lastRun;
  }

  async function run(reason = 'schedule') {
    if (!active) return { skipped: true, reason: 'disabled', ...getStatus() };
    if (running) return { skipped: true, reason: 'running', ...getStatus() };
    if (collector.snapshot?.().collection?.status === 'running') {
      remember({ reason, status: 'skipped', error: '已有采集任务正在运行', startedAt: timestamp(now) });
      logger?.warn?.('wechat', '定时采集跳过', '已有采集任务正在运行');
      return { skipped: true, reason: 'running', ...getStatus() };
    }

    running = true;
    const startedAt = timestamp(now);
    try {
      const options = typeof resolveOptions === 'function'
        ? resolveOptions({ pageType, days: collectDays, limit: collectLimit })
        : { pageType, days: collectDays, limit: collectLimit };
      if (tiered && pageType === 'published' && options.days != null && options.limit == null) {
        options.hours = scheduledHours(tierHistory, now().getTime());
        options.days = Math.ceil(options.hours / 24) + 1;
      }
      await collector.startCollection({ ...options, save });
      const collection = typeof collector.waitForCollection === 'function'
        ? await collector.waitForCollection()
        : collector.snapshot?.().collection;
      if (options.hours && ['succeeded', 'partial'].includes(collection?.status)) {
        for (const horizon of [72, 168, 720]) {
          if (horizon <= options.hours) tierHistory[horizon] = Date.parse(startedAt);
        }
        saveTiers?.(tierHistory);
      }
      const result = remember({
        reason,
        status: ['succeeded', 'partial'].includes(collection?.status) ? collection.status : 'failed',
        coverage: collection?.result?.coverage,
        startedAt,
        finishedAt: timestamp(now),
        itemCount: collection?.saved ?? collection?.items ?? 0,
        pageType: collection?.pageType ?? pageType,
        error: ['succeeded', 'partial'].includes(collection?.status) ? '' : (collection?.error || '采集未完成'),
      });
      if (result.status === 'succeeded') {
        logger?.info?.('wechat', '定时采集完成', `${result.itemCount} 篇 · ${result.pageType}`);
      } else if (result.status === 'partial') {
        logger?.warn?.('wechat', '定时采集部分完成', JSON.stringify(result.coverage));
      } else {
        logger?.warn?.('wechat', '定时采集失败', result.error);
      }
      return { skipped: false, ...result, ...getStatus(), lastRun: result };
    } catch (error) {
      const result = remember({
        reason,
        status: 'failed',
        startedAt,
        finishedAt: timestamp(now),
        itemCount: 0,
        pageType,
        error: error?.message || String(error),
      });
      logger?.warn?.('wechat', '定时采集失败', result.error);
      return { skipped: false, ...result, ...getStatus(), lastRun: result };
    } finally {
      running = false;
    }
  }

  function scheduleNext() {
    if (!active) return;
    timer = setTimeout(async () => {
      timer = null;
      await run('schedule');
      scheduleNext();
    }, intervalMs);
    timer.unref?.();
    nextRunAt = new Date(now().getTime() + intervalMs).toISOString();
  }

  function setIntervalMinutes(value) {
    const nextMinutes = Number(value);
    if (!Number.isFinite(nextMinutes) || nextMinutes < 0) throw new Error('采集间隔必须是大于等于 0 的分钟数');
    intervalMs = nextMinutes > 0 ? Math.round(nextMinutes * 60_000) : 0;
    active = intervalMs > 0;
    if (timer) clearTimeout(timer);
    timer = null;
    nextRunAt = null;
    if (started && active) scheduleNext();
    logger?.info?.('wechat', active ? '定时采集间隔已更新' : '定时采集已关闭', active ? `每 ${intervalMs / 60_000} 分钟` : '间隔为 0');
    return getStatus();
  }

  function setScope(scope = {}) {
    if ('tiered' in scope) tiered = scope.tiered === true;
    if ('days' in scope) {
      collectDays = normalizeCollectionDays(scope.days);
    }
    if ('limit' in scope) {
      collectLimit = normalizeCollectionLimit(scope.limit);
    }
    logger?.info?.('wechat', '定时采集范围已更新', `最近 ${collectDays ?? '全部'} 天 · 篇数 ${collectLimit ?? '不限'}`);
    return getStatus();
  }

  function start() {
    if (!active || timer) return getStatus();
    started = true;
    if (runOnStart) {
      queueMicrotask(() => { run('startup').catch(() => {}); });
    }
    scheduleNext();
    logger?.info?.('wechat', '定时采集已开启', `每 ${intervalMs / 60_000} 分钟 · ${pageType}`);
    return getStatus();
  }

  function stop() {
    started = false;
    if (timer) clearTimeout(timer);
    timer = null;
    nextRunAt = null;
    return getStatus();
  }

  return { start, stop, run, setIntervalMinutes, setScope, status: getStatus };
}
