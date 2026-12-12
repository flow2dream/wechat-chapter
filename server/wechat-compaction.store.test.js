import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function runInDatabase(dataDir, script) {
  const fixture = `
    import assert from 'node:assert/strict';
    import { randomUUID } from 'node:crypto';
    import { store } from './server/store.js';
    import { validateWechatSyncPayload } from './server/wechat-sync.js';
    const accountId = 'account-compact-test';
    const article = (id, title) => ({
      externalId: id, title, author: '作者', summary: '摘要',
      url: 'https://mp.weixin.qq.com/s/' + id,
      publishedAt: '2026-10-30T08:00:00.000Z',
    });
    const save = (capturedAt, items) => store.saveWechatSync(validateWechatSyncPayload({
      sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
      pageType: 'published', sourcePageTitle: '发表记录', accountId, capturedAt, items,
    }), randomUUID());
    const reads = value => [{ name: '阅读次数', value }];
  `;
  return execFileSync(process.execPath, ['--input-type=module', '--eval', fixture + script], {
    cwd: projectRoot,
    env: { ...process.env, DATA_DIR: dataDir },
    stdio: 'pipe',
  }).toString();
}

test('按天整合只保留每篇当天最后一条，且天级统计口径不变', () => {
  const dataDir = mkdtempSync(resolve(tmpdir(), 'wechat-compact-store-'));
  try {
    const output = runInDatabase(dataDir, `
      const a = article('a', '第一篇深度文章');
      const b = article('b', '第二篇深度文章');
      // 同一天三次采集，阅读次数为累计值 10 → 20 → 30。
      save('2026-11-01T00:00:00.000Z', [{ ...a, metrics: reads(10) }, { ...b, metrics: reads(5) }]);
      save('2026-11-01T04:00:00.000Z', [{ ...a, metrics: reads(20) }, { ...b, metrics: reads(6) }]);
      save('2026-11-01T12:00:00.000Z', [{ ...a, metrics: reads(30) }, { ...b, metrics: reads(7) }]);
      // 第二天再采一次（不属于本次整合范围）。
      save('2026-11-02T02:00:00.000Z', [{ ...a, metrics: reads(40) }, { ...b, metrics: reads(9) }]);

      const before = JSON.stringify(store.wechatDailyAnalytics());
      const countBefore = store.wechatSnapshotCount();

      const first = store.compactWechatSnapshots({ before: '2026-11-02T00:00:00.000Z' });
      const countAfter = store.wechatSnapshotCount();
      const after = JSON.stringify(store.wechatDailyAnalytics());

      assert.equal(countBefore, 8);
      assert.equal(first.days, 2, '两篇文章各整合一天');
      assert.equal(first.deleted, 4, '每篇当天淘汰两条');
      assert.equal(countAfter, 4, '每篇剩当天一条 + 次日一条');
      assert.equal(after, before, '整合前后天级统计完全一致');

      const contents = store.wechatContents({ accountId });
      const firstArticle = contents.find(item => item.title === '第一篇深度文章');
      const snapshots = store.wechatContentSnapshots(firstArticle.id);
      assert.equal(snapshots.length, 2);
      const dayOne = snapshots.find(snapshot => snapshot.capturedAt === '2026-11-01T12:00:00.000Z');
      assert.ok(dayOne, '保留当天最后一条快照');
      assert.equal(dayOne.metrics.find(metric => metric.name === '阅读次数').value, 30);

      const second = store.compactWechatSnapshots({ before: '2026-11-02T00:00:00.000Z' });
      assert.equal(second.deleted, 0, '再次整合幂等，不再删除');
      assert.equal(store.wechatDailyAnalytics().length, 2);
      console.log('ok');
    `);
    assert.match(output, /ok/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('按日整合后仍然能核验 24 和 72 小时的精确阅读，日末累计不覆盖旧值', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-pins-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('pinned', '保留精确读数');
    for (const day of ['2026-10-31', '2026-11-02']) {
      for (const [time,value] of [['07:50',0],['08:15',14],['13:00',55]]) {
        save(day+'T'+time+':00.000Z', [{ ...a, metrics: reads(value) }]);
      }
    }
    const id = store.wechatContents({accountId})[0].id;
    const windows = ['2026-10-31','2026-11-02'].map(day => ({id, start:day+'T07:00:00.000Z',end:day+'T09:00:00.000Z'}));
    const before = store.wechatEvolutionSnapshots([id],windows).get(id);
    assert.equal(store.compactWechatSnapshots({before:'2026-11-09T00:00:00Z'}).deleted,4);
    const after = store.wechatEvolutionSnapshots([id],windows).get(id);
    assert.deepEqual(after,before.filter(row=>row.metrics[0].value===0));
    assert.equal(after.length,2);
    assert.equal(store.wechatSnapshotCount(),2);
  `);
});

test('整合只动今天之前的历史，今天的快照原样保留', () => {
  const dataDir = mkdtempSync(resolve(tmpdir(), 'wechat-compact-today-'));
  try {
    const output = runInDatabase(dataDir, `
      const a = article('a', '今天还在采集的文章');
      // 2026-11-03T00:00:00Z 对应 Asia/Shanghai 的 2026-11-03 08:00，本地日仍是 11-03。
      save('2026-11-03T00:00:00.000Z', [{ ...a, metrics: reads(1) }]);
      save('2026-11-03T05:00:00.000Z', [{ ...a, metrics: reads(2) }]);
      const countBefore = store.wechatSnapshotCount();
      const result = store.compactWechatSnapshots({ before: '2026-11-03T00:00:00.000Z' });
      assert.equal(countBefore, 2);
      assert.equal(result.deleted, 0, 'cutoff 当天不整合');
      assert.equal(store.wechatSnapshotCount(), 2);
      console.log('ok');
    `);
    assert.match(output, /ok/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('批量快照接口按文章分组返回，limit 对每篇分别生效', () => {
  const dataDir = mkdtempSync(resolve(tmpdir(), 'wechat-compact-batch-'));
  try {
    const output = runInDatabase(dataDir, `
      const a = article('batch-a', '批量 A');
      const b = article('batch-b', '批量 B');
      save('2026-11-01T00:00:00.000Z', [{ ...a, metrics: reads(10) }, { ...b, metrics: reads(5) }]);
      save('2026-11-01T04:00:00.000Z', [{ ...a, metrics: reads(20) }]);
      const contents = store.wechatContents({ accountId });
      const idA = contents.find(item => item.title === '批量 A').id;
      const idB = contents.find(item => item.title === '批量 B').id;
      const batch = store.wechatContentSnapshotsBatch([idA, idB, 'missing', idA], { limit: 1 });
      assert.equal(batch.get(idA).length, 1, 'limit 按文章分别生效');
      assert.equal(batch.get(idA)[0].metrics.find(metric => metric.name === '阅读次数').value, 20, '保留最新一条');
      assert.equal(batch.get(idB).length, 1);
      assert.equal(batch.get('missing').length, 0);
      const earlier = store.wechatEvolutionSnapshots([idA, idB], [{ id: idA, start: '2026-10-31T22:00:00.000Z', end: '2026-11-01T01:00:00.000Z' }]);
      assert.equal(earlier.get(idA).length, 1);
      assert.equal(earlier.get(idA)[0].metrics[0].value, 10);
      assert.deepEqual(earlier.get(idB), []);
      console.log('ok');
    `);
    assert.match(output, /ok/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
