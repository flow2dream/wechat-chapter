import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from './scheduler.js';

function memoryStore(workflows = []) {
  const flows = new Map(workflows.map(item => [item.id, structuredClone(item)]));
  const audits = [];
  const clone = value => (value === undefined ? value : structuredClone(value));
  return {
    audits,
    workflows: () => [...flows.values()].map(clone),
    getWorkflow: id => clone(flows.get(id)),
    saveWorkflow: workflow => { const next = clone(workflow); flows.set(next.id, next); return clone(next); },
    addAudit: event => { audits.push(clone(event)); },
    scheduledWorkflows(nowIso = new Date().toISOString()) {
      return [...flows.values()]
        .filter(flow => flow.status === 'scheduled' && Date.parse(flow.publication?.scheduledAt ?? '') <= Date.parse(nowIso))
        .sort((left, right) => String(left.publication.scheduledAt).localeCompare(String(right.publication.scheduledAt)))
        .map(clone);
    },
    flows,
  };
}

const scheduledFlow = (id, scheduledAt, status = 'scheduled') => ({
  id, kind: 'content_request', prompt: `排期任务 ${id}`, status, steps: [], approvals: [],
  createdAt: '2026-11-07T00:00:00.000Z', result: { articleId: `article-${id}` },
  publication: { draftId: `draft-${id}`, status, scheduledAt },
});

test('scheduler publishes only workflows whose scheduled time has arrived', async () => {
  const store = memoryStore([
    scheduledFlow('due-1', '2026-11-07T09:00:00.000Z'),
    scheduledFlow('later', '2026-11-07T11:00:00.000Z'),
    { ...scheduledFlow('plain', null), status: 'awaiting_approval', publication: { draftId: 'draft-plain', status: 'awaiting_approval' } },
  ]);
  const published = [];
  const scheduler = createScheduler({
    store, publishDue: async workflow => { published.push(workflow.id); }, disabled: true,
    now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const result = await scheduler.tick({ recovered: false });
  assert.deepEqual(published, ['due-1']);
  assert.equal(result.processed, 1);
  assert.equal(result.failed, 0);
  assert.equal(scheduler.status().lastTickAt, '2026-11-07T10:00:00.000Z');
});

test('scheduler recovers schedules missed while the app was down on the first tick', async () => {
  const store = memoryStore([scheduledFlow('missed', '2026-11-06T09:00:00.000Z')]);
  const seen = [];
  const scheduler = createScheduler({
    store, publishDue: async (workflow, context) => { seen.push({ id: workflow.id, recovered: context.recovered, at: context.at }); },
    disabled: true, now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const result = await scheduler.tick({ recovered: true });
  assert.equal(result.recovered, true);
  assert.deepEqual(seen, [{ id: 'missed', recovered: true, at: '2026-11-07T10:00:00.000Z' }]);
  assert.equal(result.processed, 1);
});

test('a failing publish is captured as scheduler.tick_failed instead of crashing the process', async () => {
  const store = memoryStore([scheduledFlow('broken', '2026-11-07T09:00:00.000Z')]);
  const scheduler = createScheduler({
    store, publishDue: async () => { throw new Error('公众号接口超时'); }, disabled: true,
    now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const result = await scheduler.tick();
  assert.equal(result.failed, 1);
  assert.equal(result.processed, 0);
  const failure = store.audits.find(item => item.action === 'scheduler.tick_failed');
  assert.match(failure.detail, /公众号接口超时/);
  assert.equal(failure.targetId, 'broken');
});

test('a failing store read is audited and does not escape the tick', async () => {
  const audits = [];
  const store = {
    workflows: () => [],
    scheduledWorkflows: () => { throw new Error('数据库被锁定'); },
    addAudit: event => audits.push(event),
  };
  const scheduler = createScheduler({ store, publishDue: async () => {}, disabled: true });
  const result = await scheduler.tick();
  assert.equal(result.failed, 1);
  assert.match(result.error, /数据库被锁定/);
  assert.equal(audits.at(-1).action, 'scheduler.tick_failed');
});

test('scheduler reports nextDueAt from pending schedules and honours the disabled switch', async () => {
  const store = memoryStore([
    scheduledFlow('a', '2026-11-07T12:00:00.000Z'),
    scheduledFlow('b', '2026-11-07T11:00:00.000Z'),
  ]);
  const running = createScheduler({ store, publishDue: async () => {}, disabled: true });
  assert.equal(running.status().nextDueAt, '2026-11-07T11:00:00.000Z');
  assert.equal(running.status().running, false);

  const previous = process.env.SCHEDULER_DISABLED;
  const off = createScheduler({ store, publishDue: async () => {}, intervalMs: 5 });
  try {
    process.env.SCHEDULER_DISABLED = '1';
    assert.deepEqual(off.start(), { running: false, disabled: true });
    assert.equal(off.status().running, false);
  } finally {
    if (previous === undefined) delete process.env.SCHEDULER_DISABLED; else process.env.SCHEDULER_DISABLED = previous;
    off.stop();
  }
});

test('scheduler ticks immediately on start and then on the interval', async () => {
  const store = memoryStore([scheduledFlow('tick-1', '2026-11-07T09:00:00.000Z')]);
  const published = [];
  const scheduler = createScheduler({
    store, publishDue: async workflow => { published.push(workflow.id); }, intervalMs: 10,
    now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const previous = process.env.SCHEDULER_DISABLED;
  try {
    delete process.env.SCHEDULER_DISABLED;
    assert.deepEqual(scheduler.start(), { running: true, disabled: false });
    for (let index = 0; index < 40 && published.length === 0; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(published, ['tick-1']);
    assert.equal(scheduler.status().running, true);
  } finally {
    scheduler.stop();
    if (previous === undefined) delete process.env.SCHEDULER_DISABLED; else process.env.SCHEDULER_DISABLED = previous;
  }
});

test('overlapping ticks cannot double-publish the same workflow', async () => {
  const store = memoryStore([scheduledFlow('once', '2026-11-07T09:00:00.000Z')]);
  let calls = 0;
  const scheduler = createScheduler({
    store,
    publishDue: async () => { calls += 1; await new Promise(resolve => setTimeout(resolve, 20)); },
    disabled: true,
    now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const [first, second] = await Promise.all([scheduler.tick(), scheduler.tick()]);
  assert.ok(first.skipped || second.skipped);
  assert.equal(calls, 1);
});
// 自动核对用的工作流：结果未定、带发布记录与退避时间。
const uncertainFlow = (id, nextReconcileAt, status = 'unknown') => ({
  id, kind: 'content_request', prompt: `未定任务 ${id}`, status, steps: [], approvals: [],
  createdAt: '2026-11-07T00:00:00.000Z', result: { articleId: `article-${id}` },
  publication: { draftId: `draft-${id}`, publicationId: `pub-${id}`, status, ...(nextReconcileAt ? { nextReconcileAt } : {}) },
});

test('scheduler reconciles due uncertain workflows and skips those still backing off', async () => {
  const store = memoryStore([
    uncertainFlow('due-1', '2026-11-07T09:30:00.000Z'),
    uncertainFlow('backing-off', '2026-11-07T10:30:00.000Z'),
    uncertainFlow('legacy', null), // 旧记录没写退避时间：立即可查
    { ...uncertainFlow('settled', '2026-11-07T09:00:00.000Z'), status: 'succeeded' },
    (() => { const noId = uncertainFlow('draft-only', null, 'publishing'); delete noId.publication.publicationId; return noId; })(), // 没有 publicationId：不能自动核对
  ]);
  delete store.scheduledWorkflows; // 走 workflows() 回退分支，同时验证 fallback 路径
  const reconciled = [];
  const scheduler = createScheduler({
    store, publishDue: async () => {}, reconcileDue: async workflow => { reconciled.push(workflow.id); },
    disabled: true, now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const result = await scheduler.tick({ recovered: false });
  assert.deepEqual(reconciled.sort(), ['due-1', 'legacy'], '只核对退避已到或未写退避时间的未定任务');
  assert.equal(result.reconciled, 2);
  assert.equal(result.failed, 0);
});

test('scheduler reconcile failures are audited without crashing the tick', async () => {
  const store = memoryStore([uncertainFlow('broken', '2026-11-07T09:00:00.000Z')]);
  const scheduler = createScheduler({
    store, publishDue: async () => {}, reconcileDue: async () => { throw new Error('查询接口不可用'); },
    disabled: true, now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const result = await scheduler.tick({ recovered: false });
  assert.equal(result.reconciled, 0);
  assert.equal(result.failed, 1);
  assert.ok(store.audits.some(event => event.action === 'scheduler.reconcile_failed' && /查询接口不可用/.test(event.detail)));
});

test('overlapping ticks cannot double-reconcile the same workflow', async () => {
  const store = memoryStore([uncertainFlow('once-more', '2026-11-07T09:00:00.000Z')]);
  let calls = 0;
  const scheduler = createScheduler({
    store,
    publishDue: async () => {},
    reconcileDue: async () => { calls += 1; await new Promise(resolve => setTimeout(resolve, 20)); },
    disabled: true,
    now: () => new Date('2026-11-07T10:00:00.000Z'),
  });
  const [first, second] = await Promise.all([scheduler.tick(), scheduler.tick()]);
  assert.ok(first.skipped || second.skipped);
  assert.equal(calls, 1);
});
