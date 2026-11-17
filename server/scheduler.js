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
 * 排期发布 + 自动核对调度器。每轮 tick 做两件事：
 * 1. 把到期的 scheduled 工作流交给 publishDue 处理；
 * 2. 把退避时间已到、结果未定（publishing/reconciling/unknown 且有 publicationId）的工作流交给 reconcileDue 处理。
 * publishDue(workflow, { recovered, at }) / reconcileDue(workflow, { at }) 由调用方实现；
 * 单次 tick 的任何异常都会被记录为审计事件，不会让进程崩溃。
 */
export function createScheduler({
  store,
  publishDue,
  reconcileDue = null,
  intervalMs = defaultIntervalMs,
  now = () => new Date(),
  disabled = undefined,
  logger = console,
} = {}) {
  if (!store) throw new Error('scheduler 需要 store');
  if (typeof publishDue !== 'function') throw new Error('scheduler 需要 publishDue 函数');
  if (reconcileDue !== null && typeof reconcileDue !== 'function') throw new Error('scheduler 的 reconcileDue 必须是函数');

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

  function dueReconciles(atIso) {
    if (!reconcileDue) return [];
    if (typeof store.reconcilableWorkflows === 'function') return store.reconcilableWorkflows(atIso);
    const workflows = typeof store.workflows === 'function' ? store.workflows() : [];
    const due = Date.parse(atIso);
    return workflows.filter(workflow => ['publishing', 'reconciling', 'unknown'].includes(workflow?.status)
      && workflow?.publication?.publicationId
      && !workflow.publication.autoReconcileStopped
      // 没写 nextReconcileAt 的旧记录视作立即可查，与 store 的 SQL 语义一致。
      && (workflow.publication.nextReconcileAt ?? '') <= atIso
      && (!workflow.publication.nextReconcileAt || (Number.isFinite(Date.parse(workflow.publication.nextReconcileAt)) && Date.parse(workflow.publication.nextReconcileAt) <= due)));
  }

  async function tick({ recovered = false } = {}) {
    if (ticking) return { skipped: true, at: lastTickAt };
    ticking = true;
    const at = tickTimestamp(now);
    lastTickAt = at;
    const result = { at, recovered, processed: 0, reconciled: 0, failed: 0 };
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
      // 自动核对：只按 publish_id 查询，绝不重新提交发布。
      for (const workflow of dueReconciles(at)) {
        if (!workflow?.id || inFlight.has(workflow.id)) continue;
        inFlight.add(workflow.id);
        try {
          await reconcileDue(workflow, { at });
          result.reconciled += 1;
        } catch (error) {
          result.failed += 1;
          audit('scheduler.reconcile_failed', `自动核对失败（${workflow.id.slice(0, 8)}）：${error?.message ?? error}`, workflow.id);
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