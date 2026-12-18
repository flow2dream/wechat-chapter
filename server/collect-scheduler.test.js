import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollectionScheduler } from './collect-scheduler.js';

function fakeCollector({ result = 'succeeded', error = '' } = {}) {
  let collection = { status: 'idle' };
  const calls = [];
  const collector = {
    calls,
    snapshot: () => ({ collection }),
    async startCollection({ pageType, days, limit, save }) {
      calls.push({ pageType, days, limit, save });
      collection = { status: 'running', pageType, items: 0, saved: 0 };
      collector.collectionTask = (async () => {
        if (result === 'succeeded') {
          await save({ items: [{ title: 'a' }, { title: 'b' }] });
          collection = { status: 'succeeded', pageType, items: 2, saved: 2 };
        } else {
          collection = { status: 'failed', pageType, items: 0, saved: 0, error };
        }
      })();
      return { collection };
    },
    async waitForCollection() {
      if (collector.collectionTask) await collector.collectionTask;
      return { ...collection };
    },
  };
  return collector;
}

test('hourly scheduler runs the collector and records the saved item count', async () => {
  const collector = fakeCollector();
  const saved = [];
  const scheduler = createCollectionScheduler({
    collector,
    save: async payload => saved.push(payload),
    intervalMinutes: 60,
    logger: null,
  });

  const result = await scheduler.run('test');

  assert.equal(result.skipped, false);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.itemCount, 2);
  assert.equal(collector.calls.length, 1);
  assert.equal(collector.calls[0].pageType, 'published');
  assert.equal(collector.calls[0].days, 4);
  assert.equal(collector.calls[0].limit, null);
  assert.equal(saved.length, 1);
  assert.equal(scheduler.status().lastRun.status, 'succeeded');
});

test('scheduler skips a tick while a collection is already running', async () => {
  const collector = fakeCollector();
  collector.snapshot = () => ({ collection: { status: 'running' } });
  const scheduler = createCollectionScheduler({
    collector,
    save: async () => {},
    intervalMinutes: 60,
    logger: null,
  });

  const result = await scheduler.run('test');

  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'running');
  assert.equal(collector.calls.length, 0);
  assert.equal(scheduler.status().lastRun.status, 'skipped');
});

test('scheduler records a failed collection without throwing', async () => {
  const collector = fakeCollector({ result: 'failed', error: '登录失效' });
  const warnings = [];
  const scheduler = createCollectionScheduler({
    collector,
    save: async () => {},
    intervalMinutes: 60,
    logger: { warn: (...args) => warnings.push(args) },
  });

  const result = await scheduler.run('test');

  assert.equal(result.status, 'failed');
  assert.equal(result.error, '登录失效');
  assert.equal(warnings.length, 1);
  assert.equal(scheduler.status().lastRun.error, '登录失效');
});

test('disabled scheduler does not run', async () => {
  const collector = fakeCollector();
  const scheduler = createCollectionScheduler({
    collector,
    save: async () => {},
    intervalMinutes: 0,
    logger: null,
  });

  const result = await scheduler.run('test');

  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'disabled');
  assert.equal(collector.calls.length, 0);
});

test('scheduler updates the interval and recalculates the next run', () => {
  const fixedNow = new Date('2026-12-01T00:00:00.000Z');
  const scheduler = createCollectionScheduler({
    collector: fakeCollector(),
    save: async () => {},
    intervalMinutes: 60,
    logger: null,
    now: () => fixedNow,
  });

  scheduler.start();
  assert.equal(scheduler.status().intervalMinutes, 60);
  assert.equal(scheduler.status().nextRunAt, '2026-12-01T01:00:00.000Z');

  const updated = scheduler.setIntervalMinutes(90);
  assert.equal(updated.intervalMinutes, 90);
  assert.equal(updated.nextRunAt, '2026-12-01T01:30:00.000Z');
  scheduler.stop();
  assert.equal(scheduler.status().nextRunAt, null);
  assert.throws(() => scheduler.setIntervalMinutes(-1), /大于等于 0/);
});

test('scheduler can be enabled from a disabled startup by setting an interval and starting', () => {
  const fixedNow = new Date('2026-12-01T00:00:00.000Z');
  const scheduler = createCollectionScheduler({
    collector: fakeCollector(),
    save: async () => {},
    intervalMinutes: 0,
    logger: null,
    now: () => fixedNow,
  });

  assert.equal(scheduler.status().enabled, false);
  scheduler.setIntervalMinutes(30);
  const started = scheduler.start();
  assert.equal(started.enabled, true);
  assert.equal(started.intervalMinutes, 30);
  assert.equal(started.nextRunAt, '2026-12-01T00:30:00.000Z');
  scheduler.stop();
});

test('scheduler can update collection days scope', async () => {
  const collector = fakeCollector();
  const scheduler = createCollectionScheduler({
    collector,
    save: async () => {},
    intervalMinutes: 60,
    days: 3,
    logger: null,
  });

  assert.equal(scheduler.status().days, 3);
  const updated = scheduler.setScope({ days: 7 });
  assert.equal(updated.days, 7);
  await scheduler.run('test');
  assert.equal(collector.calls[0].days, 7);
  assert.throws(() => scheduler.setScope({ days: 0 }), /1 到 3650/);
});

test('保存了部分数据时，定时任务保留覆盖率且不会谎报成功或失败', async () => {
  const collector = fakeCollector();
  collector.waitForCollection = async () => ({status:'partial',saved:2,result:{coverage:{publishedAt:0}}});
  const s=createCollectionScheduler({collector,save:async()=>{}, tiered:true});
  const result=await s.run();
  assert.equal(result.status,'partial');
  assert.equal(result.coverage.publishedAt,0);
  assert.equal(result.itemCount,2);
  assert.equal(collector.calls[0].days,31);
});
