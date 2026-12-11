import test from 'node:test';
import assert from 'node:assert/strict';
import { createDailyCompactionScheduler } from './compaction-scheduler.js';

// 2026-12-10T16:05:00Z = 2026-12-11 00:05 Asia/Shanghai
const at = iso => ({ now: () => new Date(iso) });

test('每日整合在凌晨目标时刻之前不触发，到点后触发一次', async () => {
  const calls = [];
  const early = createDailyCompactionScheduler({
    compact: async options => { calls.push(options); return { deleted: 3, cutoffDay: '2026-12-11' }; },
    hour: 0,
    minute: 10,
    now: () => new Date('2026-12-10T16:05:00.000Z'),
    logger: null,
  });
  assert.equal(early.due(), false);
  const skipped = await early.tick();
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'not-due');
  assert.equal(calls.length, 0);

  const due = createDailyCompactionScheduler({
    compact: async options => { calls.push(options); return { deleted: 3, cutoffDay: '2026-12-11' }; },
    hour: 0,
    minute: 10,
    now: () => new Date('2026-12-10T16:15:00.000Z'),
    logger: null,
  });
  assert.equal(due.due(), true);
  const result = await due.tick();
  assert.equal(result.skipped, false);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.deleted, 3);
  assert.equal(calls.length, 1);
  // 只折叠 8 天前的历史，给 24h / 72h 归一口径留出小时级快照。
  assert.equal(calls[0].before, '2026-12-02T16:15:00.000Z');
  assert.equal(due.status().retainDays, 8);
  // 同一天再次 tick 不再重复整合。
  const again = await due.tick();
  assert.equal(again.skipped, true);
  assert.equal(again.reason, 'not-due');
  assert.equal(calls.length, 1);
});

test('每日整合按本地自然日重置：跨到第二天后再次触发', async () => {
  let current = new Date('2026-12-10T16:15:00.000Z'); // 12-11 00:15
  let calls = 0;
  const scheduler = createDailyCompactionScheduler({
    compact: async () => { calls += 1; return { deleted: 1 }; },
    hour: 0,
    minute: 10,
    now: () => current,
    logger: null,
  });
  await scheduler.tick();
  assert.equal(calls, 1);
  current = new Date('2026-12-11T16:15:00.000Z'); // 12-12 00:15
  await scheduler.tick();
  assert.equal(calls, 2);
});

test('关闭时既不触发也不报错', async () => {
  let calls = 0;
  const scheduler = createDailyCompactionScheduler({
    compact: async () => { calls += 1; return { deleted: 0 }; },
    hour: 0,
    minute: 10,
    now: () => new Date('2026-12-10T16:15:00.000Z'),
    logger: null,
    enabled: false,
  });
  const result = await scheduler.tick();
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'disabled');
  assert.equal(calls, 0);
  assert.equal(scheduler.status().enabled, false);
});

test('整合失败只记录，不抛出，且不标记当天已完成', async () => {
  const warnings = [];
  const scheduler = createDailyCompactionScheduler({
    compact: async () => { throw new Error('数据库忙'); },
    hour: 0,
    minute: 10,
    now: () => new Date('2026-12-10T16:15:00.000Z'),
    logger: { warn: (...args) => warnings.push(args), info: () => {} },
  });
  const result = await scheduler.tick();
  assert.equal(result.status, 'failed');
  assert.equal(result.error, '数据库忙');
  assert.equal(warnings.length, 1);
  assert.equal(scheduler.status().lastRunDay, null);
  // 失败后仍视为到点，可在下一次 tick 重试。
  assert.equal(scheduler.due(), true);
});

test('参数非法时收敛到合法范围', () => {
  const scheduler = createDailyCompactionScheduler({
    compact: async () => ({}),
    hour: 99,
    minute: -5,
    logger: null,
  });
  const status = scheduler.status();
  assert.equal(status.hour, 23);
  assert.equal(status.minute, 0);
  assert.throws(() => createDailyCompactionScheduler({}), /compact 回调/);
});
