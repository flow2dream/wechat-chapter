import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixture = `
  import assert from 'node:assert/strict';
  import { randomUUID } from 'node:crypto';
  import { store } from './server/store.js';
  import { validateWechatSyncPayload } from './server/wechat-sync.js';
  const accountId = 'account-incremental-test';
  const base = {
    sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg', pageType: 'published', sourcePageTitle: '发表记录', accountId,
    capturedAt: '2026-11-01T08:00:00.000Z',
    items: [{ externalId: 'dom-row-1', title: '持久化文章', author: '原作者', summary: '原摘要',
      url: 'https://mp.weixin.qq.com/s?__biz=account-a&mid=42&idx=1&sn=signature&scene=1',
      publishedAt: '2026-10-31T08:00:00.000Z', metrics: [{ name: '阅读人数', value: 10 }, { name: '点赞人数', value: 3 }] }],
  };
  const sync = payload => store.saveWechatSync(validateWechatSyncPayload(payload), randomUUID());
`;

function runInDatabase(dataDir, script) {
  return execFileSync(process.execPath, ['--input-type=module', '--eval', fixture + script], {
    cwd: projectRoot,
    env: { ...process.env, DATA_DIR: dataDir },
    stdio: 'pipe',
  }).toString();
}

function temporaryDatabase(work) {
  const dataDir = mkdtempSync(resolve(tmpdir(), 'wechat-incremental-store-'));
  try { work(dataDir); }
  finally { rmSync(dataDir, { recursive: true, force: true }); }
}

test('WeChat sync upserts current content and preserves each metrics snapshot', () => {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const dataDir = mkdtempSync(resolve(tmpdir(), 'wechat-sync-store-'));
  const script = `
    import assert from 'node:assert/strict';
    import { randomUUID } from 'node:crypto';
    import { store } from './server/store.js';
    import { validateWechatSyncPayload } from './server/wechat-sync.js';
    const accountId = 'account-test';
    const base = { sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg', pageType: 'published', sourcePageTitle: '已发表内容', accountId, items: [{ externalId: 'article-1', title: '标题', author: '作者', summary: '摘要', url: 'https://mp.weixin.qq.com/s/article-1', publishedAt: '2026-10-31T08:00:00.000Z', metrics: [{ name: 'read_count', value: 10, unit: 'views', period: 'lifetime' }] }] };
    const first = store.saveWechatSync(validateWechatSyncPayload({ ...base, capturedAt: '2026-11-01T08:00:00.000Z' }), randomUUID());
    const second = store.saveWechatSync(validateWechatSyncPayload({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', items: [{ ...base.items[0], metrics: [{ name: 'read_count', value: 18, unit: 'views', period: 'lifetime' }] }] }), randomUUID());
    const contents = store.wechatContents({ accountId });
    assert.equal(first.insertedCount, 1);
    assert.equal(first.status, 'succeeded');
    assert.equal(first.skippedCount, 0);
    assert.equal(second.insertedCount, 0);
    assert.equal(second.updatedCount, 1);
    assert.equal(first.changes.length, 1);
    assert.equal(first.changes[0].action, 'inserted');
    assert.equal(first.changes[0].metrics[0].label, '阅读量');
    assert.equal(first.changes[0].metrics[0].from, null);
    assert.equal(first.changes[0].metrics[0].to, 10);
    assert.equal(second.changes.length, 1);
    assert.equal(second.changes[0].action, 'updated');
    assert.equal(second.changes[0].title, '标题');
    assert.equal(second.changes[0].metrics[0].label, '阅读量');
    assert.equal(second.changes[0].metrics[0].from, 10);
    assert.equal(second.changes[0].metrics[0].to, 18);
    assert.equal(contents.length, 1);
    assert.equal(contents[0].metrics[0].value, 18);
    assert.equal(contents[0].sourcePageTitle, '已发表内容');
    assert.equal(store.wechatContentSnapshots(contents[0].id).length, 2);
    assert.equal(store.wechatSyncRuns({ limit: 5 }).length, 2);
    assert.equal(store.wechatSyncRuns({ limit: 5 })[0].changes[0].metrics[0].to, 18);
    const third = store.saveWechatSync(validateWechatSyncPayload({ ...base, capturedAt: '2026-11-01T10:00:00.000Z', items: [{ ...base.items[0], metrics: [{ name: 'read_count', value: 18, unit: 'views', period: 'lifetime' }] }] }), randomUUID());
    assert.equal(third.updatedCount, 0, 'same metrics should not count as updates');
    assert.equal(third.changes.length, 0);
  `;
  try {
    execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: projectRoot,
      env: { ...process.env, DATA_DIR: dataDir },
      stdio: 'pipe',
    });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('WeChat repeated collection updates stable article URLs and preserves missing fields and metrics', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    sync(base);
    const original = store.wechatContents({ accountId })[0];
    const result = sync({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', pageType: 'analytics', items: [{
      ...base.items[0], externalId: 'temporary-row-after-reload', author: '', summary: '', publishedAt: null,
      url: 'https://mp.weixin.qq.com/s?scene=99&sn=new-signature&idx=1&mid=42&__biz=account-a#tracking',
      metrics: [{ name: '阅读人数', value: 18 }],
    }] });
    const articles = store.wechatContents({ accountId });
    assert.equal(result.insertedCount, 0);
    assert.equal(result.updatedCount, 1);
    assert.equal(articles.length, 1);
    assert.equal(articles[0].id, original.id);
    assert.equal(articles[0].author, '原作者');
    assert.equal(articles[0].summary, '原摘要');
    assert.equal(articles[0].publishedAt, base.items[0].publishedAt);
    assert.equal(articles[0].pageType, 'published');
    assert.equal(articles[0].metrics.find(metric => metric.name === '阅读人数').value, 18);
    assert.equal(articles[0].metrics.find(metric => metric.name === '点赞人数').value, 3);
    assert.equal(store.wechatContentSnapshots(original.id).length, 2);
    assert.equal(store.wechatContentSnapshots(original.id)[1].metrics.find(metric => metric.name === '阅读人数').value, 10);
  `));
});

test('older WeChat imports preserve current data while recording the historical measurement', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    sync({ ...base, capturedAt: '2026-11-01T10:00:00.000Z', items: [{ ...base.items[0], title: '最新标题', metrics: [{ name: '阅读人数', value: 30 }] }] });
    sync({ ...base, capturedAt: '2026-11-01T07:00:00.000Z', items: [{ ...base.items[0], title: '旧标题', metrics: [{ name: '阅读人数', value: 8 }] }] });
    let article = store.wechatContents({ accountId })[0];
    assert.equal(article.title, '最新标题');
    assert.equal(article.capturedAt, '2026-11-01T10:00:00.000Z');
    assert.equal(article.metrics[0].value, 30);
    const snapshots = store.wechatContentSnapshots(article.id);
    assert.equal(snapshots.length, 2);
    assert.equal(snapshots[1].metrics[0].value, 8);
    sync({ ...base, capturedAt: '2026-11-01T11:00:00.000Z', items: [{ ...base.items[0], metrics: [{ name: '阅读人数', value: 28 }] }] });
    article = store.wechatContents({ accountId })[0];
    assert.equal(article.metrics[0].value, 28, 'newer corrections are accepted even if the count decreases');
  `));
});

test('WeChat article updates survive application process restarts', () => {
  temporaryDatabase(dataDir => {
    runInDatabase(dataDir, `
      sync(base);
      store.saveSetting('test:original-wechat-id', store.wechatContents({ accountId })[0].id);
    `);
    runInDatabase(dataDir, `
      const existingId = store.getSetting('test:original-wechat-id');
      assert.equal(store.wechatContents({ accountId })[0].id, existingId);
      const result = sync({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', items: [{ ...base.items[0], metrics: [{ name: '阅读人数', value: 22 }] }] });
      assert.equal(result.insertedCount, 0);
      assert.equal(result.updatedCount, 1);
      assert.equal(store.wechatContents({ accountId }).length, 1);
      assert.equal(store.wechatContents({ accountId })[0].id, existingId);
      assert.equal(store.wechatContents({ accountId })[0].metrics.find(metric => metric.name === '阅读人数').value, 22);
      assert.equal(store.wechatContentSnapshots(existingId).length, 2);
    `);
  });
});

const publication = `
  import { listWechatArticles, wechatArticleDetail, wechatOverview, wechatDump } from './server/wechat-data.js';
  const title = '本地任务模式上线';
  const publishedAt = '2026-12-15T05:47:00.000Z';
  const url = 'https://mp.weixin.qq.com/s/local-tasks';
  const first = '2026-12-15T05:47:55.000Z', second = '2026-12-15T06:08:03.000Z';
  const partial = { title, publishedAt, url:'', externalId:['published',title,publishedAt].join('\\n') };
  const linked = { title, publishedAt, url, externalId:url };
  const reads = value => [{ name:'阅读量', value }];
  const save = (capturedAt, ...items) => sync({ ...base, capturedAt, items });
`;

test('13:47 首采没有原文，14:08 补齐链接时沿用编号并留下 0 → 1 两次采样', () => {
  temporaryDatabase(dataDir => {
    runInDatabase(dataDir, publication + `
      const firstRun = save(first, { ...partial, metrics:reads(0) });
      store.saveSetting('initial-id', firstRun.changes[0].contentId);
    `);
    runInDatabase(dataDir, publication + `
      const id = store.getSetting('initial-id');
      const run = save(second, { ...linked, metrics:reads(1) });
      assert.equal(run.insertedCount, 0);
      assert.equal(run.updatedCount, 1);
      assert.equal(run.changes[0].contentId, id);
      assert.deepEqual(run.changes[0].metrics, [{field:'reads',label:'阅读量',from:0,to:1}]);
      const page = listWechatArticles(store, {pageType:'published'});
      assert.equal(page.total, 1);
      assert.equal(page.items[0].url, url);
      assert.equal(page.items[0].id, id);
      assert.deepEqual(wechatArticleDetail(store,id).history.map(p=>p.reads), [0,1]);
    `);
    runInDatabase(dataDir, publication + `
      const run = save('2026-12-15T06:28:00Z', { ...partial, metrics:reads(3) });
      assert.equal(run.insertedCount,0);
      assert.equal(run.updatedCount,1);
      assert.equal(store.wechatContents().length,1);
      const id = store.getSetting('initial-id');
      assert.equal(store.wechatContentById(id).url,url);
      assert.equal(store.wechatContentById(id).externalId,url);
      assert.deepEqual(wechatArticleDetail(store,id).history.map(p=>p.reads),[0,1,3]);
    `);
  });
});

test('同轮卡片和表格先后顺序不影响链接、快照、指标和变更明细', () => {
  for (const reverse of [true, false]) temporaryDatabase(dataDir => runInDatabase(dataDir, publication + `
    const items = [{...partial,metrics:reads(7)},{...linked,metrics:[{name:'点赞人数',value:2}]}];
    const run = save(first, ...(${reverse} ? items.reverse() : items));
    assert.deepEqual([run.itemCount,run.insertedCount,run.skippedCount],[1,1,1]);
    assert.deepEqual(run.changes[0].metrics.map(m=>m.to),[7,2]);
    assert.equal(store.wechatContents()[0].url,url);
    assert.equal(store.wechatSnapshotCount(),1);
    assert.equal(store.wechatContentSnapshots(run.changes[0].contentId)[0].metrics.length,2);
  `));
});

test('分享按篇合并，同源冲突不进汇总，新采样能更正为零且不改旧快照', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, publication + `
    const initial = save(first, { ...partial, metrics: [{ name: '分享人数', value: 4 }, { name: '点赞人数', value: 3 }] },
      { ...linked, metrics: [{ name: '分享次数', value: 9 }, { name: '收藏人数', value: 2 }] });
    const id = initial.changes[0].contentId;
    const list = () => listWechatArticles(store);
    const detail = () => wechatArticleDetail(store, id);
    const card = list().items[0];
    assert.deepEqual([initial.shareCoverage, initial.itemCount], [1, 1]);
    assert.deepEqual([card.shares, card.likes, card.likers, card.favorites, card.favoriters], [9, null, 3, null, 2]);
    const next = save(second, { ...linked, metrics: [{ name: '分享人数', value: 5 }] });
    assert.deepEqual(next.changes[0].metrics, [{ field: 'shares', label: '分享', from: 9, to: 5 }]);
    assert.deepEqual(detail().history.map(point => point.shares), [9, 5]);
    assert.equal(list().items[0].shares, 5);
    const disputed = save('2026-12-15T06:28:03Z', { ...linked, metrics: [{ name: 'share_count', value: 10 }] },
      { ...partial, metrics: [{ name: '分享次数', value: 12 }] });
    assert.equal(disputed.updatedCount, 1);
    assert.equal(disputed.shareCoverage, 0);
    assert.deepEqual(disputed.changes[0].metrics[0].candidates, [10, 12]);
    assert.equal(disputed.changes[0].metrics[0].to, null);
    assert.equal(list().summary.shares.value, null);
    assert.equal(wechatOverview(store).metrics.shares.coverage, 0);
    assert.deepEqual(detail().snapshots[0].metrics[0].candidates, [10, 12]);
    const zero = save('2026-12-15T06:48:03Z', { ...linked, metrics: [{ name: '分享', value: 0 }] });
    assert.equal(zero.shareCoverage, 1);
    assert.equal(list().items[0].shares, 0);
    assert.deepEqual(detail().history.map(point => point.shares), [9, 5, null, 0]);
    assert.deepEqual(list().summary.shares, { field:'shares', label:'分享', value:0, coverage:1 });
  `));
});

test('旧采集器的通用分享计数立即可读，重新采集和整理保留正确读数', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, publication + `
    import { DatabaseSync } from 'node:sqlite';
    const initial = save(first, { ...linked, metrics: [{ name: '分享人数', value: 12 }] });
    const id = initial.changes[0].contentId;
    const legacy = new DatabaseSync(store.databaseFile);
    legacy.exec("UPDATE wechat_contents SET data=json_set(data,'$.metrics[0].unit','count')");
    legacy.exec("UPDATE wechat_content_snapshots SET data=json_set(data,'$.metrics[0].unit','count')");
    legacy.close();
    const detail = () => wechatArticleDetail(store, id);
    const original = detail().snapshots[0];
    assert.equal(wechatOverview(store).metrics.shares.value, 12);
    assert.equal(listWechatArticles(store).summary.shares.coverage, 1);
    assert.equal(detail().article.shares, 12);
    assert.equal(detail().metrics[0].name, '分享');
    save(second, { ...linked, metrics: [{ name: '分享人数', value: 4 }, { name: '分享次数', value: 9 }] });
    assert.equal(listWechatArticles(store).summary.shares.coverage, 1);
    assert.equal(wechatOverview(store).metrics.shares.value, 9);
    assert.deepEqual(detail().history.map(point => point.shares), [12, 9]);
    assert.deepEqual(detail().snapshots[1], original);
    assert.equal(store.compactWechatSnapshots({before: '2026-12-17'}).deleted, 1);
    assert.equal(detail().history[0].shares, 9);
  `));
});

test('旧导入、图标和采集日志统一显示分享，后续漏采不抹掉已有值或填充缺失快照', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, publication + `
    import { DatabaseSync } from 'node:sqlite';
    const imported = { ...base, sourceUrl:'https://mp.weixin.qq.com/', sourcePageTitle:'统计.xlsx' };
    const initial = sync({ ...imported, capturedAt: first, items: [{ ...linked, metrics: [{ name:'分享人数', value:4 }] }] });
    const id = initial.changes[0].contentId;
    const legacy = new DatabaseSync(store.databaseFile);
    legacy.exec("UPDATE wechat_contents SET data=json_set(data,'$.metrics[0].unit','count')");
    legacy.exec("UPDATE wechat_content_snapshots SET data=json_set(data,'$.metrics[0].unit','count')");
    const detail = () => wechatArticleDetail(store, id);
    assert.equal(listWechatArticles(store).summary.shares.value, 4);
    assert.equal(wechatOverview(store).metrics.shares.value, 4);
    assert.equal(detail().history[0].shares, 4);
    assert.equal(store.wechatContentSnapshotsBatch([id]).get(id)[0].metrics[0].unit, 'count');
    assert.equal(legacy.prepare("SELECT json_extract(data,'$.metrics[0].unit') unit FROM wechat_content_snapshots").get().unit, 'count');
    legacy.prepare("UPDATE wechat_sync_runs SET data=json_set(data,'$.changes[0].metrics',json(?))").run(JSON.stringify([
      { field:'sharers',label:'分享人数',from:1,to:3 }, { field:'shareUnknown',label:'分享（待核）',from:2,to:4 }
    ]));
    assert.deepEqual(store.wechatSyncRuns()[0].changes[0].metrics, [{ field:'shares',label:'分享',from:2,to:4 }]);
    save(second, { ...linked, metrics: [{ name:'分享', value:8 }] });
    assert.equal(detail().article.shares, 8);
    assert.deepEqual(detail().history.map(point => point.shares), [4, 8]);
    const third = '2026-12-15T07:00:00.000Z';
    save(third, { ...linked, metrics: [{ name:'分享人数', unit:'count', value:11 }] });
    const missing = sync({ ...imported, capturedAt: '2026-12-15T08:00:00.000Z', items: [{ ...linked, metrics: reads(22) }] });
    assert.equal(missing.shareCoverage, 0);
    assert.equal(detail().article.shares, 11);
    assert.deepEqual(detail().history.map(point => point.shares), [4, 8, 11, null]);
    legacy.close();
  `));
});

test('同名冲突、不同账号、作者、时间、页面和缺失时间不能通过标题串联', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, publication + `
    const other = {...linked,url:url+'-other', externalId:'another-link'};
    const ambiguous = save(first, {...partial,metrics:reads(7)}, {...linked,metrics:reads(3)}, {...other,metrics:reads(2)});
    assert.equal(ambiguous.itemCount,3);
    save(second, {...partial,metrics:reads(8)});
    const values = Object.fromEntries(listWechatArticles(store).items.map(i=>[i.url,i.reads]));
    assert.deepEqual(values,{[url]:3,[other.url]:2,'':8});
    for (const [index,patch] of [{author:'作者乙'},{publishedAt:'2026-12-15T05:48:00Z'},{publishedAt:null},
      {title:'标题不同'},{publishedAt:'2026-12-14T16:00:00Z'},{pageType:'drafts'},{pageType:'analytics'}].entries()) {
      const accountId='test-'+index;
      const left={...partial, author:'作者甲'};
      if (index===2 || index===4) left.publishedAt=patch.publishedAt;
      sync({...base,accountId,items:[left]});
      sync({...base,accountId,pageType:patch.pageType||'published',items:[{...linked,...patch}]});
      assert.equal(store.wechatContents({accountId}).length,2,'case '+index);
    }
    sync({...base,accountId:'left',items:[partial]});
    sync({...base,accountId:'right',items:[linked]});
    assert.equal(store.wechatContents({accountId:'left'})[0].url,undefined);
    assert.equal(store.wechatContents({accountId:'right'})[0].url,url);
  `));
});

test('旧库分裂的两条记录在启动和迁移后合并查询，保留两套编号、原始快照与定时读数', () => {
  temporaryDatabase(dataDir => {
    runInDatabase(dataDir, publication + `
      import { DatabaseSync } from 'node:sqlite';
      const a = save(first,{...partial,author:'原作者',metrics:reads(0)}).changes[0].contentId;
      const b = save(second,{...linked,title:'临时占位',metrics:reads(1)}).changes[0].contentId;
      const legacy = new DatabaseSync(store.databaseFile);
      legacy.prepare("UPDATE wechat_contents SET data=json_set(data,'$.title',?) WHERE id=?").run(title,b);
      legacy.prepare("UPDATE wechat_content_snapshots SET data=json_set(data,'$.title',?) WHERE content_id=?").run(title,b);
      legacy.prepare('INSERT INTO wechat_evolution_checkpoints VALUES(?,?,?,?,?,?)').run(a,24,'2026-12-16T05:47:00.000Z',0,'pin',JSON.stringify(reads(12)));
      legacy.close();
      store.saveSetting('ids',[a,b]);
      store.vacuumInto(process.env.DATA_DIR+'/legacy.sqlite');
    `);
    runInDatabase(dataDir, publication + `
      import { DatabaseSync } from 'node:sqlite';
      const [a,b]=store.getSetting('ids');
      const inspect = () => {
        const page=listWechatArticles(store,{query:'原作者',limit:1});
        assert.equal(page.total,1);
        assert.equal(page.items[0].id,b);
        assert.equal(page.items[0].url,url);
        assert.equal(page.items[0].firstSeenAt,first);
        assert.equal(store.wechatContents({offset:1}).length,0);
        assert.equal(wechatOverview(store).publishedArticles,1);
        assert.deepEqual(store.wechatDailyAnalytics()[0].cumulative.reads,{value:1,coverage:1});
        assert.deepEqual(store.wechatResearchTitles(),[title]);
        assert.deepEqual(store.wechatResearchSnapshots().map(row=>row.contentId),[b,b]);
        assert.deepEqual(wechatDump(store).wechatSnapshots.map(row=>row.contentId),[b,b]);
        const batch=store.wechatContentSnapshotsBatch([a,b],{limit:1});
        const windows=[a,b].map(id=>({id,start:first,end:'2026-12-16T06:00:00Z'}));
        const observed=store.wechatEvolutionSnapshots([a,b],windows);
        for (const id of [a,b]) {
          const detail=wechatArticleDetail(store,id);
          assert.equal(detail.article.id,id);
          assert.deepEqual(detail.history.map(s=>s.reads),[0,1]);
          assert.deepEqual(batch.get(id).map(s=>s.capturedAt),[second]);
          assert.deepEqual(observed.get(id).map(s=>s.metrics[0].value),[0,1,12]);
        }
        const db=new DatabaseSync(store.databaseFile,{readOnly:true});
        assert.equal(db.prepare('SELECT count(*) n FROM wechat_contents').get().n,2);
        assert.equal(db.prepare('SELECT count(distinct content_id) n FROM wechat_content_snapshots').get().n,2);
        db.close();
      };
      inspect();
      const run = save('2026-12-15T06:28:00Z',{...partial,metrics:reads(3)});
      assert.equal(run.changes[0].contentId,b);
      assert.deepEqual(wechatArticleDetail(store,a).history.map(s=>s.reads),[0,1,3]);
      save('2026-12-15T06:48:00Z',{...linked,externalId:'other',url:url+'-other',metrics:reads(4)});
      assert.equal(store.wechatContents().length,3,'出现歧义时不再自动归并旧记录');
      store.replaceFromSqlite(process.env.DATA_DIR+'/legacy.sqlite');
      inspect();
      // 无链接行是最新一次观测：模拟旧版本的反向分裂和较早的回补。
      const legacy=new DatabaseSync(store.databaseFile);
      legacy.prepare("UPDATE wechat_contents SET data=json_set(data,'$.capturedAt',?,'$.metrics[0].measuredAt',?,'$.metrics[0].value',5) WHERE id=?")
        .run('2026-12-15T06:18:00.000Z','2026-12-15T06:18:00.000Z',a);
      legacy.prepare("UPDATE wechat_content_snapshots SET captured_at=?, data=json_set(data,'$.metrics[0].measuredAt',?,'$.metrics[0].value',5) WHERE content_id=?")
        .run('2026-12-15T06:18:00.000Z','2026-12-15T06:18:00.000Z',a);
      legacy.close();
      store.vacuumInto(process.env.DATA_DIR+'/reverse.sqlite');
      store.replaceFromSqlite(process.env.DATA_DIR+'/reverse.sqlite');
      const late=save('2026-12-15T06:10:00Z',{...linked,metrics:reads(4)});
      assert.equal(late.updatedCount,0);
      assert.equal(listWechatArticles(store).summary.reads.value,5);
      const correction=save('2026-12-15T06:28:00Z',{...linked,metrics:reads(3)});
      assert.deepEqual(correction.changes[0].metrics.map(m=>[m.from,m.to]),[[5,3]]);
      assert.deepEqual(wechatArticleDetail(store,a).history.map(s=>s.reads),[1,4,5,3]);
    `);
  });
});

test('WeChat legacy row identities upgrade in place without deleting stored history', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    import { createHash } from 'node:crypto';
    import { DatabaseSync } from 'node:sqlite';
    import { resolve } from 'node:path';
    sync(base);
    const original = store.wechatContents({ accountId })[0];
    const legacy = new DatabaseSync(resolve(process.env.DATA_DIR, 'publisher.sqlite'));
    legacy.prepare('UPDATE wechat_contents SET identity_key = ? WHERE id = ?').run(createHash('sha256').update(accountId + '\\n' + base.items[0].externalId).digest('hex'), original.id);
    legacy.close();
    const result = sync({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', items: [{ ...base.items[0], externalId: 'different-dom-id', url: 'https://mp.weixin.qq.com/s?mid=42&idx=1&__biz=account-a&scene=999' }] });
    assert.equal(result.insertedCount, 0);
    assert.equal(result.updatedCount, 0, 'identity/url refresh without metric change is not counted as 更新');
    assert.equal(store.wechatContents({ accountId }).length, 1);
    assert.equal(store.wechatContents({ accountId })[0].id, original.id);
    assert.equal(store.wechatContentSnapshots(original.id).length, 2);
  `));
});

test('duplicate observations in one WeChat collection are saved once with combined visible metrics', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    const result = sync({ ...base, items: [
      base.items[0],
      { ...base.items[0], externalId: 'dom-row-2', metrics: [{ name: '分享人数', value: 2 }] },
      { ...base.items[0], url: '', metrics: [{ name: '收藏人数', value: 1 }] },
    ] });
    const articles = store.wechatContents({ accountId });
    assert.equal(articles.length, 1);
    assert.equal(result.itemCount, 1);
    assert.equal(result.insertedCount, 1);
    assert.equal(result.updatedCount, 0);
    assert.equal(result.skippedCount, 2);
    assert.equal(articles[0].metrics.length, 4);
    assert.equal(store.wechatContentSnapshots(articles[0].id).length, 1);
    assert.equal(store.wechatContentSnapshots(articles[0].id)[0].metrics.length, 4);
  `));
});

test('WeChat identity upgrades preserve pre-existing duplicate records and their history', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    import { DatabaseSync } from 'node:sqlite';
    import { resolve } from 'node:path';
    sync(base);
    const original = store.wechatContents({ accountId })[0];
    const legacy = new DatabaseSync(resolve(process.env.DATA_DIR, 'publisher.sqlite'));
    legacy.prepare('INSERT INTO wechat_contents (id, identity_key, account_id, page_type, source_url, data, first_seen_at, last_seen_at) SELECT ?, ?, account_id, page_type, source_url, data, first_seen_at, last_seen_at FROM wechat_contents WHERE id = ?').run('legacy-duplicate', 'legacy-key', original.id);
    legacy.prepare('INSERT INTO wechat_content_snapshots (id, content_id, run_id, data, captured_at, created_at) SELECT ?, ?, ?, data, captured_at, created_at FROM wechat_content_snapshots WHERE content_id = ?').run('legacy-snapshot', 'legacy-duplicate', 'legacy-run', original.id);
    legacy.close();
    const result = sync({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', items: [{ ...base.items[0], externalId: 'updated-row', metrics: [{ name: '阅读人数', value: 20 }] }] });
    assert.equal(result.insertedCount, 0);
    assert.equal(result.updatedCount, 1);
    assert.equal(store.wechatContents({ accountId }).length, 2);
    assert.equal(store.wechatContentSnapshots(original.id).length, 2);
    assert.equal(store.wechatContentSnapshots('legacy-duplicate').length, 1);
    assert.equal(store.wechatContentSnapshots('legacy-duplicate')[0].metrics[0].value, 10);
  `));
});

test('a failed WeChat sync transaction rolls back both content updates and snapshots', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    store.saveWechatSync(validateWechatSyncPayload(base), 'existing-run');
    const original = store.wechatContents({ accountId })[0];
    assert.throws(() => store.saveWechatSync(validateWechatSyncPayload({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', items: [{ ...base.items[0], metrics: [{ name: '阅读人数', value: 99 }] }] }), 'existing-run'), /UNIQUE constraint failed/);
    const article = store.wechatContents({ accountId })[0];
    assert.equal(article.id, original.id);
    assert.equal(article.metrics.find(metric => metric.name === '阅读人数').value, 10);
    assert.equal(store.wechatContentSnapshots(article.id).length, 1);
    assert.equal(store.wechatContentSnapshots(article.id)[0].metrics[0].value, 10);
    assert.equal(store.wechatSyncRuns().length, 1);
  `));
});

test('a WeChat observation without URL updates the canonical owner instead of an older duplicate', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    import { DatabaseSync } from 'node:sqlite';
    import { resolve } from 'node:path';
    sync(base);
    const original = store.wechatContents({ accountId })[0];
    const legacy = new DatabaseSync(resolve(process.env.DATA_DIR, 'publisher.sqlite'));
    legacy.prepare('INSERT INTO wechat_contents (id, identity_key, account_id, page_type, source_url, data, first_seen_at, last_seen_at) SELECT ?, ?, account_id, page_type, source_url, data, ?, last_seen_at FROM wechat_contents WHERE id = ?').run('earlier-legacy-duplicate', 'earlier-legacy-key', '2026-10-01T08:00:00.000Z', original.id);
    legacy.prepare('INSERT INTO wechat_content_snapshots (id, content_id, run_id, data, captured_at, created_at) SELECT ?, ?, ?, data, captured_at, created_at FROM wechat_content_snapshots WHERE content_id = ?').run('earlier-legacy-snapshot', 'earlier-legacy-duplicate', 'earlier-legacy-run', original.id);
    legacy.close();
    const result = sync({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', items: [{ ...base.items[0], url: '', metrics: [{ name: '阅读人数', value: 25 }] }] });
    assert.equal(result.insertedCount, 0);
    assert.equal(result.updatedCount, 1);
    const articles = store.wechatContents({ accountId });
    assert.equal(articles.length, 2);
    assert.equal(articles.find(article => article.id === original.id).metrics.find(metric => metric.name === '阅读人数').value, 25);
    assert.equal(articles.find(article => article.id === 'earlier-legacy-duplicate').metrics.find(metric => metric.name === '阅读人数').value, 10);
    assert.equal(store.wechatContentSnapshots(original.id).length, 2);
    assert.equal(store.wechatContentSnapshots('earlier-legacy-duplicate').length, 1);
  `));
});

test('interface records are skipped on save and legacy noise is filtered before pagination', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    const noise = ['收起', '互动管理', '素材库', '已删除', 'Copyright © 2012-2026 Tencent. All Rights Reserved.'];
    const run = sync({...base, items:[...base.items, ...noise.map(title=>({title,metrics:[]}))]});
    assert.equal(run.insertedCount,1);
    assert.equal(run.skippedCount,5);
    const { DatabaseSync } = await import('node:sqlite');
    const { resolve } = await import('node:path');
    const legacy = new DatabaseSync(resolve(process.env.DATA_DIR,'publisher.sqlite'));
    legacy.prepare('INSERT INTO wechat_contents (id,identity_key,account_id,page_type,source_url,data,first_seen_at,last_seen_at) VALUES (?,?,?,?,?,?,?,?)').run('noise','noise',accountId,'published','',JSON.stringify({title:'收起',pageType:'published',metrics:[]}),'2026-11-02','2026-11-02');
    legacy.close();
    assert.deepEqual(store.wechatContents({accountId,limit:1}).map(item=>item.title),['持久化文章']);
    assert.equal(store.wechatContents({accountId,query:'收起'}).length,0);
  `));
});

test('daily analytics reads persisted snapshots and merges repeated same-day collection', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    sync(base);
    sync({...base,capturedAt:'2026-11-01T09:00:00.000Z',items:[{...base.items[0],metrics:[{name:'阅读人数',value:18}]}]});
    const days=store.wechatDailyAnalytics();
    assert.equal(days.length,1);
    assert.equal(days[0].day,'2026-11-01');
    assert.deepEqual(days[0].cumulative.readers,{value:18,coverage:1});
    assert.deepEqual(days[0].daily,{});
  `));
});

test('topic research records and input snapshot queries persist independently of topics',()=>{
 temporaryDatabase(dataDir=>runInDatabase(dataDir,`
  sync(base);
  const records=store.wechatResearchSnapshots();
  assert.equal(records.length,1);
  assert.equal(records[0].title,'持久化文章');
  assert.equal(records[0].metrics[0].value,10);
  const run={id:'research-record',status:'running',createdAt:'2026-11-02T00:00:00Z',steps:[],hotspots:[]};
  store.saveTopicResearch(run);store.saveTopicResearch({...run,status:'failed',error:'测试失败'});
  assert.equal(store.topicResearchRuns().length,1);
  assert.equal(store.topicResearchRuns()[0].error,'测试失败');
 `));
});

test('部分采集不覆盖实测，补齐后原编号、旧快照、零值和各轮覆盖率保持独立', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    import {listWechatArticles} from './server/wechat-data.js';
    const save = (h, publishedAt, metrics) => store.saveWechatSync(validateWechatSyncPayload({ ...base,
      capturedAt: '2026-11-01T'+h+':00:00Z', items: [{...base.items[0],publishedAt,metrics}] }),randomUUID(),{browser:true});
    const sample = [{name:'阅读量',value:2},{name:'点赞人数',value:0},{name:'分享',value:0}];
    const first = save('08',null,sample);
    const id = store.wechatContentRecords()[0].id;
    assert.equal(first.status,'partial');
    assert.equal(first.coverage.publishedAt,0);
    const dated = save('09',base.items[0].publishedAt,sample);
    assert.equal(dated.status,'succeeded'); assert.equal(dated.recoveredDates,1);
    assert.equal(dated.coverage.shares,1); assert.equal(dated.coverage.likes,1);
    assert.equal(listWechatArticles(store,{incomplete:true}).total,0);
    const empty=save('10',null,[]);
    assert.equal(empty.status,'partial');assert.equal(empty.coverage.reads,0);assert.equal(empty.undatedCount,1);
    const [card]=listWechatArticles(store,{incomplete:true}).items;
    assert.equal(card.id,id);assert.equal(card.publishedAt,base.items[0].publishedAt);assert.equal(card.shares,0);
    assert.equal(card.measuredAt.shares,'2026-11-01T09:00:00.000Z');assert.ok(card.historical.includes('shares'));
    assert.deepEqual(store.wechatContentSnapshots(id).map(s=>s.metrics.length),[0,3,3]);
    assert.equal(store.wechatContentSnapshots(id)[2].publishedAt,null);
    assert.equal(store.wechatSyncRuns().find(r=>r.id===empty.id).coverage.publishedAt,0);
  `));
});

test('补采单篇分析只更新原文的独立统计，不改变发表时间和本轮累计值覆盖', () => {
  temporaryDatabase(dataDir => runInDatabase(dataDir, `
    import { listWechatArticles } from './server/wechat-data.js';
    sync(base);
    const original = store.wechatContentRecords()[0];
    const metrics = [{ name: '阅读人数', value: 21 }, { name: '收藏人数', value: 0 }]
      .map(metric => ({ ...metric, period: 'post30d:2026-10-31', unit: '人' }));
    const report = validateWechatSyncPayload({ ...base, pageType: 'analytics', capturedAt: '2026-11-01T09:00:00Z',
      items: [{ title: original.title, url: original.url, publishedAt: '2026-10-30T16:00:00Z', metrics }] });
    const saveReport = () => store.saveWechatSync(report, randomUUID(), { browser: true, analysisTotal: 2 });
    const run = saveReport();
    assert.equal(run.status, 'partial');
    assert.equal(run.updatedCount, 1);
    assert.equal(saveReport().updatedCount, 0);
    const list = listWechatArticles(store, { pageType: 'published' });
    assert.equal(list.total, 1);
    const [card] = list.items;
    assert.equal(card.id, original.id);
    assert.equal(card.publishedAt, original.publishedAt);
    assert.equal(card.readers, 10);
    assert.equal(card.favoriters, null);
    assert.equal(card.likers, 3);
    assert.deepEqual(card.post30d, { through: '2026-10-31', readers: 21, favoriters: 0 });
    assert.deepEqual(card.missing, ['reads', 'shares']);
    assert.deepEqual(card.historical, []);
  `));
});
