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
    import { DatabaseSync } from 'node:sqlite';
    import { store } from './server/store.js';
    import { validateWechatSyncPayload } from './server/wechat-sync.js';
    import { latestMetricValue, toEvolutionSnapshot } from './server/wechat-data.js';
    import { hasObservationConflict, matchSnapshot } from './server/evolution-evidence.js';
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
    const compact = () => store.compactWechatSnapshots({before:'2026-11-09T00:00:00Z'});
    const timed = (id, hours = 24) => {
      const article = store.wechatContentById(id);
      const due = Date.parse(article.publishedAt) + hours * 3600000;
      const window = { id, start:new Date(due-3600000).toISOString(), end:new Date(due+3600000).toISOString() };
      const rows = store.wechatEvolutionSnapshots([id],[window,window]).get(id);
      const issues = {};
      const sample = matchSnapshot(rows.map(row=>({...row, reads:latestMetricValue(row.metrics,'reads')})),
        article.publishedAt, hours+'h', Date.parse('2026-11-10T00:00:00Z'), issues);
      return { rows, sample, issues };
    };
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

test('同刻冲突在整合和重复整合后仍阻止判定，72 小时结果不受影响', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-conflict-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('conflict', '冲突读数');
    for (const value of [10,18]) save('2026-10-31T08:00:00Z', [{...a,metrics:reads(value)}]);
    save('2026-10-31T13:00:00Z', [{...a,metrics:reads(55)}]);
    save('2026-11-02T08:00:00Z', [{...a,metrics:reads(65)}]);
    save('2026-11-02T13:00:00Z', [{...a,metrics:reads(75)}]);
    const id = store.wechatContents({accountId})[0].id;
    for (let i=0;i<3;i++) {
      const {sample,issues,rows} = timed(id);
      assert.equal(sample,null);
      assert.match(issues['24h'],/冲突/);
      assert.deepEqual(rows.map(r=>r.metrics[0].value).sort(), [10,18]);
      assert.equal(timed(id,72).sample.value,65);
      const result = compact();
      if (i) assert.equal(result.deleted,0);
    }
  `);
});

test('迟到的冲突与已固定的原始样本对照，跨自然日的两批读数也不能互相覆盖', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-late-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('late','迟到的分批采集');
    const measuredAt = '2026-10-31T08:00:00.000Z';
    save(measuredAt,[{...a,metrics:reads(10)}]);
    save('2026-10-31T13:00:00Z',[{...a,metrics:reads(55)}]);
    const id = store.wechatContents({accountId})[0].id;
    const first = timed(id).sample;
    assert.equal(compact().deleted,1);
    assert.deepEqual(timed(id).sample,first);
    save('2026-11-01T02:00:00Z',[{...a,metrics:[{name:'reads',value:18,measuredAt}]}]);
    save('2026-11-01T04:00:00Z',[{...a,metrics:reads(67)}]);
    for (let i=0;i<3;i++) {
      const {sample,issues,rows} = timed(id);
      assert.equal(sample,null);
      assert.match(issues['24h'],/冲突/);
      assert.ok(rows.some(row=>row.snapshotId===first.snapshotId));
      compact();
    }
  `);
});

test('跨日的单次补采和截止日以后的冲突都要核对，非争议时点仍可整理', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-single-day-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('single','跨日的冲突');
    const measuredAt = '2026-10-31T08:00:00.000Z';
    save(measuredAt,[{...a,metrics:reads(10)}]);
    save('2026-10-31T13:00:00Z',[{...a,metrics:reads(55)}]);
    save('2026-11-02T08:00:00Z',[{...a,metrics:reads(70)}]);
    save('2026-11-02T13:00:00Z',[{...a,metrics:reads(75)}]);
    save('2026-11-04T01:00:00Z',[{...a,metrics:[{name:'reads',value:18,measuredAt}]}]);
    const id = store.wechatContents({accountId})[0].id;
    const first = timed(id);
    assert.match(first.issues['24h'],/冲突/);
    const result = store.compactWechatSnapshots({before:'2026-11-04T00:00:00Z'});
    assert.equal(result.scanned,5);
    assert.equal(result.deleted,1);
    assert.deepEqual(timed(id),first);
    assert.equal(timed(id,72).sample.value,70);
    assert.equal(compact().deleted,0);
    assert.deepEqual(timed(id),first);
  `);
});

test('更近的精确读数不能消除冻结时刻的争议，重复整理后仍可追溯三次原始读数', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-pinned-conflict-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('pinned-conflict','已有争议的观测');
    const measuredAt = '2026-10-31T07:50:00.000Z';
    save(measuredAt,[{...a,metrics:reads(10)}]);
    save('2026-10-31T13:00:00Z',[{...a,metrics:reads(55)}]);
    const id = store.wechatContents({accountId})[0].id;
    const frozen = {...timed(id).sample, actualReads:10, reliable:true};
    assert.equal(compact().deleted,1);
    save('2026-11-01T02:00:00Z',[{...a,metrics:[{name:'reads',value:18,measuredAt}]}]);
    save('2026-11-01T04:00:00Z',[{...a,metrics:reads(67)}]);
    save('2026-11-03T02:00:00Z',[{...a,metrics:[{name:'reads',value:20,measuredAt:'2026-10-31T08:00:00Z'}]}]);
    save('2026-11-03T04:00:00Z',[{...a,metrics:reads(77)}]);
    for (let i=0;i<3;i++) {
      const {rows,sample,issues} = timed(id);
      assert.equal(sample.value,20);
      const snapshots = rows.map(toEvolutionSnapshot);
      assert.deepEqual(snapshots.map(s => s.reads).sort(),[10,18,20]);
      assert.ok(snapshots.some(s => s.snapshotId === frozen.snapshotId));
      assert.ok(hasObservationConflict({item:a,snapshots,issues},'24h',frozen,Infinity));
      compact();
    }
  `);
});

test('更近读数先完成整理，后续批次对已冻结时刻的更正仍能被发现', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-separated-pins-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('late-correction','分批补采的文章');
    const measuredAt = '2026-10-31T07:50:00.000Z';
    save(measuredAt,[{...a,metrics:reads(10)}]);
    save('2026-10-31T13:00:00Z',[{...a,metrics:reads(55)}]);
    const id = store.wechatContents({accountId})[0].id;
    const frozen = {...timed(id).sample, targetArticleId:id, actualReads:10, reliable:true, basis:'24h'};
    const run = () => store.compactWechatSnapshots({before:'2026-11-09T00:00:00Z',frozen:[frozen]});
    assert.equal(run().deleted,1);
    save('2026-11-01T02:00:00Z',[{...a,metrics:[{name:'reads',value:20,measuredAt:'2026-10-31T08:00:00Z'}]}]);
    save('2026-11-01T04:00:00Z',[{...a,metrics:reads(67)}]);
    assert.equal(run().deleted,1);
    assert.equal(timed(id).sample.value,20);
    save('2026-11-03T02:00:00Z',[{...a,metrics:[{name:'reads',value:18,measuredAt}]}]);
    save('2026-11-03T04:00:00Z',[{...a,metrics:reads(77)}]);
    save('2026-11-02T08:00:00Z',[{...a,metrics:reads(68)}]);
    save('2026-11-02T13:00:00Z',[{...a,metrics:reads(73)}]);
    const before = store.wechatDailyAnalytics();
    for (let i=0;i<2;i++) {
      run();
      const {rows,sample,issues} = timed(id);
      assert.equal(sample.value,20);
      assert.ok(hasObservationConflict({item:a,snapshots:rows.map(toEvolutionSnapshot),issues},'24h',frozen,Infinity));
      assert.equal(timed(id,72).sample.value,68);
      assert.deepEqual(store.wechatDailyAnalytics(),before);
    }
  `);
});

test('只固定一小时内的读数，用唯一的快照发布时间补缺，时间矛盾或全缺时保留原始读数', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-missing-published-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('fallback','原文时间缺失');
    const b = article('unknown','时间未知');
    const c = article('ambiguous','时间不同');
    const d = article('approx','只有近似读数');
    save('2026-10-31T07:00:00Z',[{...a,metrics:reads(10)}, {...b,publishedAt:null,metrics:reads(11)}, {...c,metrics:reads(12)}]);
    save('2026-10-31T09:00:01Z',[{...d,metrics:reads(13)}]);
    save('2026-10-31T13:00:00Z',[{...a,publishedAt:null,metrics:reads(50)}, {...b,publishedAt:null,metrics:reads(51)},
      {...c,publishedAt:'2026-10-30T05:00:00Z',metrics:reads(52)}, {...d,metrics:reads(53)}]);
    const find = item => store.wechatContents({accountId}).find(r=>r.title===item.title).id;
    const db = new DatabaseSync(store.databaseFile);
    try {
      for (const item of [a,c]) db.prepare("UPDATE wechat_contents SET data=json_remove(data,'$.publishedAt') WHERE id=?").run(find(item));
      compact();
      const pins = db.prepare('SELECT * FROM wechat_evolution_checkpoints').all();
      assert.deepEqual(pins.map(p=>[p.content_id,p.hours,p.deviation_ms,JSON.parse(p.metrics)[0].value]), [[find(a),24,3600000,10]]);
      assert.deepEqual([a,b,c,d].map(item=>store.wechatContentSnapshots(find(item)).length),[1,2,2,1]);
      assert.equal(compact().deleted,0);
    } finally { db.close(); }
  `);
});

test('按阅读次数的实测时刻选取零值和同义列，忽略同批旧读数、人数和日增量，保留原始编号', t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'wechat-measured-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runInDatabase(dir, `
    const a = article('split','分批采集的文章');
    const measuredAt = '2026-10-31T08:00:00.000Z';
    const stale = {name:'阅读次数',value:13,measuredAt:'2026-10-31T06:00:00Z'};
    save(measuredAt,[{...a,metrics:[stale,{name:'点赞次数',value:2}]}]);
    const id = store.wechatContents({accountId})[0].id;
    assert.equal(timed(id).sample,null);
    const metrics = [stale,{name:'图文阅读次数',value:0,measuredAt},
      {name:'reads',value:34,measuredAt},{name:'阅读次数',value:8,period:'day'}, {name:'阅读人数',value:5}];
    for (let i=0;i<4;i++) save('2026-11-01T02:00:00Z',[{...a,publishedAt:null,metrics}]);
    save('2026-11-01T04:00:00Z',[{...a,metrics:[{name:'点赞次数',value:5}]}]);
    const before = timed(id);
    assert.equal(before.rows.length,4);
    assert.equal(before.sample.capturedAt,measuredAt);
    assert.equal(before.sample.value,0);
    assert.equal(before.sample.snapshotId,before.rows.map(row=>row.snapshotId).sort()[0]);
    assert.equal(compact().deleted,4);
    assert.deepEqual(timed(id).sample,before.sample);
    assert.equal(timed(id).rows.length,1);
    assert.equal(compact().deleted,0);
    assert.deepEqual(timed(id).sample,before.sample);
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
