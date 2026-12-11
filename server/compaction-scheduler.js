// 每日快照整合调度：每天凌晨把各文章的采集快照按天折叠成一条，避免快照表随采集频率线性膨胀。
// 只负责「何时触发」，实际整合由传入的 compact 回调（store.compactWechatSnapshots）完成。
const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const DEFAULT_INTERVAL_MS = 10 * 60_000;
// 进化记忆按「发布后 24h / 72h」归一口径，需要保留近 7 天的小时级快照；
// 因此只折叠 8 天前的历史，留一天缓冲，避免 72h 读数被按天折叠后失真。
const DEFAULT_RETAIN_DAYS = 8;

function localClock(value, timeZone) {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return null;
  const map = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(time).map(part => [part.type, part.value]));
  return {
    day: `${map.year}-${map.month}-${map.day}`,
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
  };
}

function clamp(value, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : min;
}

export function createDailyCompactionScheduler({
  compact,
  hour = 0,
  minute = 10,
  timeZone = DEFAULT_TIME_ZONE,
  intervalMs = DEFAULT_INTERVAL_MS,
  retainDays = DEFAULT_RETAIN_DAYS,
  now = () => new Date(),
  logger = null,
  enabled = true,
} = {}) {
  if (typeof compact !== 'function') throw new Error('每日快照整合需要 compact 回调');

  const targetHour = clamp(hour, 0, 23);
  const targetMinute = clamp(minute, 0, 59);
  const targetMinutes = targetHour * 60 + targetMinute;
  const tickMs = Number(intervalMs) > 0 ? Number(intervalMs) : DEFAULT_INTERVAL_MS;
  const keepDays = Number.isFinite(Number(retainDays)) && Number(retainDays) >= 0
    ? Math.round(Number(retainDays))
    : DEFAULT_RETAIN_DAYS;

  let active = Boolean(enabled);
  let timer = null;
  let running = false;
  let lastRunDay = '';
  let lastRun = null;

  function status() {
    return {
      enabled: active,
      hour: targetHour,
      minute: targetMinute,
      timeZone,
      retainDays: keepDays,
      running,
      lastRunDay: lastRunDay || null,
      lastRun,
    };
  }

  function due(at = now()) {
    const clock = localClock(at, timeZone);
    if (!clock) return false;
    return clock.hour * 60 + clock.minute >= targetMinutes && lastRunDay !== clock.day;
  }

  async function run(reason = 'schedule') {
    if (!active) return { skipped: true, reason: 'disabled', ...status() };
    if (running) return { skipped: true, reason: 'running', ...status() };
    running = true;
    const startedAt = new Date(now()).toISOString();
    try {
      const cutoff = new Date(new Date(now()).getTime() - keepDays * 86400000).toISOString();
      const result = await compact({ timeZone, before: cutoff });
      // 整合成功才把当天标记为已完成；失败保留到点状态，便于下一轮重试。
      lastRunDay = localClock(now(), timeZone)?.day ?? lastRunDay;
      lastRun = {
        reason,
        status: 'succeeded',
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        ...result,
      };
      logger?.info?.('wechat', '采集快照已按天整合', `淘汰 ${result?.deleted ?? 0} 条 · ${result?.cutoffDay ?? ''}`);
    } catch (error) {
      lastRun = {
        reason,
        status: 'failed',
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        error: error?.message || String(error),
      };
      logger?.warn?.('wechat', '采集快照整合失败', lastRun.error);
    } finally {
      running = false;
    }
    return { skipped: false, ...lastRun, ...status(), lastRun };
  }

  async function tick(reason = 'schedule') {
    if (!active) return { skipped: true, reason: 'disabled' };
    if (!due()) return { skipped: true, reason: 'not-due' };
    return run(reason);
  }

  function start() {
    if (!active || timer) return status();
    timer = setInterval(() => { void tick('schedule').catch(() => {}); }, tickMs);
    timer.unref?.();
    // 启动先补一次：服务停机跨过凌晨时，昨天及更早的快照会在这一步补整合。
    queueMicrotask(() => { void tick('startup').catch(() => {}); });
    logger?.info?.('wechat', '每日快照整合已开启', `每天 ${String(targetHour).padStart(2, '0')}:${String(targetMinute).padStart(2, '0')} · ${timeZone}`);
    return status();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    return status();
  }

  return { start, stop, run, tick, due, status, get running() { return running; } };
}
