import { randomUUID } from 'node:crypto';

const defaultIntervalMs = 30_000;

function tickTimestamp(now) {
  try {
    const value = now();
    const parsed = value instanceof Date ? value : new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  } catch {
    // Fall through to the wall clock so a broken injected clock cannot stop the scheduler.
  }
  return new Date().toISOString();
}

/**
 * 排期发布调度器：定时把到期的 scheduled 工作流交给 publishDue 处理。
 * publishDue(workflow, { recovered, at }) 由调用方实现真正的发布动作；
 * 单次 tick 的任何异常都会被记录为审计事件，不会让进程崩溃。
 */
export function createScheduler({
  store,
  publishDue,
  intervalMs = defaultIntervalMs,
  now = () => new Date(),
  disabled = undefined,
  logger = console,
} = {}) {
  if (!store) throw new Error('scheduler 需要 store');
  if (typeof publishDue !== 'function') throw new Error('scheduler 需要 publishDue 函数');

  let timer = null;
  let running = false;
  let ticking = false;
  let lastTickAt = null;
  const inFlight = new Set();

  const isDisabled = () => (disabled === undefined ? process.env.SCHEDULER_DISABLED === '1' : Boolean(disabled));

  function audit(action, detail, targetId = 'scheduler') {
    try {
      store.addAudit?.({ id: randomUUID(), action, actor: 'scheduler', targetId, detail: String(detail).slice(0, 500), createdAt: new Date().toISOString() });
    } catch (error) {
      logger?.warn?.(`scheduler audit failed: ${error?.message ?? error}`);
    }
  }

  function dueWorkflows(atIso) {
    if (typeof store.scheduledWorkflows === 'function') return store.scheduledWorkflows(atIso);
    const workflows = typeof store.workflows === 'function' ? store.workflows() : [];
    return workflows.filter(workflow => workflow?.status === 'scheduled'
      && Number.isFinite(Date.parse(workflow?.publication?.scheduledAt ?? ''))
      && Date.parse(workflow.publication.scheduledAt) <= Date.parse(atIso));
  }

  async function tick({ recovered = false } = {}) {
    if (ticking) return { skipped: true, at: lastTickAt };
    ticking = true;
    const at = tickTimestamp(now);
    lastTickAt = at;
    const result = { at, recovered, processed: 0, failed: 0 };
    try {
      const due = dueWorkflows(at);
      for (const workflow of due) {
        if (!workflow?.id || inFlight.has(workflow.id)) continue;
        inFlight.add(workflow.id);
        try {
          await publishDue(workflow, { recovered, at });
          result.processed += 1;
        } catch (error) {
          result.failed += 1;
          audit('scheduler.tick_failed', `排期发布失败（${workflow.id.slice(0, 8)}）：${error?.message ?? error}`, workflow.id);
        } finally {
          inFlight.delete(workflow.id);
        }
      }
    } catch (error) {
      result.failed += 1;
      result.error = error?.message ?? String(error);
      audit('scheduler.tick_failed', result.error);
    } finally {
      ticking = false;
    }
    return result;
  }

  function start() {
    if (isDisabled()) return { running: false, disabled: true };
    if (running) return { running: true };
    running = true;
    // 启动立即 tick 一次：应用停机期间错过的排期会在这一步补发。
    void tick({ recovered: true });
    timer = setInterval(() => { void tick({ recovered: false }); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    return { running: true, disabled: false };
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    running = false;
    return { running: false };
  }

  function nextDueAt() {
    const workflows = typeof store.workflows === 'function' ? store.workflows() : [];
    const pending = workflows
      .filter(workflow => workflow?.status === 'scheduled' && Number.isFinite(Date.parse(workflow?.publication?.scheduledAt ?? '')))
      .map(workflow => new Date(workflow.publication.scheduledAt).toISOString())
      .sort();
    return pending[0] ?? null;
  }

  function status() {
    return { running, lastTickAt, nextDueAt: nextDueAt() };
  }

  return { start, stop, tick, status, nextDueAt, get running() { return running; } };
}