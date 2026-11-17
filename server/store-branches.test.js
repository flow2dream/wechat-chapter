import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupDatabase, backupFilename, exportBundle, exportFilename } from './backup.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sqliteMagic = 'SQLite format 3\0';

// store 在 import 时绑定 DATA_DIR，所以每个数据库用例都在独立进程里跑。
function inDatabase(script) {
  const dir = mkdtempSync(join(tmpdir(), 'store-branches-'));
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', `import {store} from './server/store.js';\n${script}`], {
      cwd: projectRoot, env: { ...process.env, DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    });
    return { output, dir };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const lastJson = output => JSON.parse(output.trim().split('\n').at(-1));

test('articlePage treats 全部/all/empty as no status filter and clamps pagination', () => {
  const { output } = inDatabase(`
    store.saveArticle({id:'a1',title:'Alpha 标题',author:'甲',digest:'摘要一',content:'正文一',status:'草稿'});
    store.saveArticle({id:'a2',title:'Beta 标题',author:'乙',digest:'摘要二',content:'正文二',status:'待审核'});
    store.saveArticle({id:'a3',title:'Gamma 标题',author:'丙',digest:'摘要三',content:'正文三',status:'已发布'});
    console.log(JSON.stringify({
      empty: store.articlePage().total,
      all: store.articlePage({status:'全部'}).total,
      allLower: store.articlePage({status:'all'}).total,
      unmatched: store.articlePage({status:'不存在的状态'}).total,
      // 关键词大小写不敏感，且能命中正文
      caseQuery: store.articlePage({query:'ALPHA'}).items.map(item=>item.id),
      bodyQuery: store.articlePage({query:'正文三'}).items.map(item=>item.id),
      // 分页参数一律收敛到合法区间
      limitZero: store.articlePage({limit:0}).limit,
      limitHuge: store.articlePage({limit:9999}).limit,
      limitText: store.articlePage({limit:'abc'}).limit,
      offsetNegative: store.articlePage({offset:-5}).offset,
      offsetText: store.articlePage({offset:'abc'}).offset,
      offsetBeyond: store.articlePage({offset:99}).items.length,
      sliced: store.articlePage({limit:1,offset:1}).items.map(item=>item.id),
    }));
  `);
  const result = lastJson(output);
  assert.equal(result.empty, 3);
  assert.equal(result.all, 3);
  assert.equal(result.allLower, 3);
  assert.equal(result.unmatched, 0);
  assert.deepEqual(result.caseQuery, ['a1']);
  assert.deepEqual(result.bodyQuery, ['a3']);
  assert.equal(result.limitZero, 20);
  assert.equal(result.limitHuge, 100);
  assert.equal(result.limitText, 20);
  assert.equal(result.offsetNegative, 0);
  assert.equal(result.offsetText, 0);
  assert.equal(result.offsetBeyond, 0);
  assert.equal(result.sliced.length, 1);
});

test('deleteTopic/deleteArticle report whether a row was actually removed', () => {
  const { output } = inDatabase(`
    store.saveTopic({id:'t1',title:'选题一',status:'AI推荐'});
    store.saveArticle({id:'a1',title:'文章一',status:'草稿'});
    console.log(JSON.stringify({
      topicOk: store.deleteTopic('t1'),
      topicAgain: store.deleteTopic('t1'),
      topicMissing: store.deleteTopic('never-existed'),
      articleOk: store.deleteArticle('a1'),
      articleAgain: store.deleteArticle('a1'),
      articleMissing: store.deleteArticle('never-existed'),
      topicsLeft: store.topics().length,
      articlesLeft: store.articles().length,
      getTopic: store.getTopic('t1'),
      getArticle: store.getArticle('a1'),
    }));
  `);
  const result = lastJson(output);
  assert.equal(result.topicOk, true);
  assert.equal(result.topicAgain, false);
  assert.equal(result.topicMissing, false);
  assert.equal(result.articleOk, true);
  assert.equal(result.articleAgain, false);
  assert.equal(result.articleMissing, false);
  assert.equal(result.topicsLeft, 0);
  assert.equal(result.articlesLeft, 0);
  // 删除后读取返回 null，而不是抛错。
  assert.equal(result.getTopic, null);
  assert.equal(result.getArticle, null);
});

test('saveArticle keeps the original createdAt on update and refreshes updatedAt', () => {
  const { output } = inDatabase(`
    store.saveArticle({id:'a1',title:'第一版',status:'草稿',createdAt:'2026-01-01T00:00:00.000Z'});
    const first=store.getArticle('a1');
    store.saveArticle({...first,title:'第二版',createdAt:'2030-12-31T00:00:00.000Z'});
    const second=store.getArticle('a1');
    console.log(JSON.stringify({firstCreatedAt:first.createdAt,secondCreatedAt:second.createdAt,title:second.title,updatedAtParses:Number.isFinite(Date.parse(second.updatedAt))}));
  `);
  const result = lastJson(output);
  assert.equal(result.firstCreatedAt, '2026-01-01T00:00:00.000Z');
  // 数据库里的 created_at 是唯一真源，请求体不能改写它。
  assert.equal(result.secondCreatedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(result.title, '第二版');
  assert.equal(result.updatedAtParses, true);
});

test('scheduledWorkflows returns only due scheduled workflows ordered by scheduledAt', () => {
  const { output } = inDatabase(`
    store.saveWorkflow({id:'w-late',status:'scheduled',publication:{scheduledAt:'2020-12-02T00:00:00.000Z'}});
    store.saveWorkflow({id:'w-early',status:'scheduled',publication:{scheduledAt:'2020-12-01T00:00:00.000Z'}});
    store.saveWorkflow({id:'w-equal',status:'scheduled',publication:{scheduledAt:'2020-12-01T12:00:00.000Z'}});
    // 以下都不应进结果：无排期时间、状态不是 scheduled、历史排期但状态已变
    store.saveWorkflow({id:'w-noschedule',status:'scheduled',publication:{}});
    store.saveWorkflow({id:'w-awaiting',status:'awaiting_approval',publication:{scheduledAt:'2020-01-01T00:00:00.000Z'}});
    store.saveWorkflow({id:'w-done',status:'succeeded',publication:{scheduledAt:'2020-01-01T00:00:00.000Z'}});
    // 未来排期：只应出现在足够靠后的 cutoff 里，永远不进“当下”的结果。
    store.saveWorkflow({id:'w-future',status:'scheduled',publication:{scheduledAt:'2099-01-01T00:00:00.000Z'}});
    console.log(JSON.stringify({
      due: store.scheduledWorkflows('2020-12-01T12:00:00.000Z').map(item=>item.id),
      earlier: store.scheduledWorkflows('2020-12-01T00:00:00.000Z').map(item=>item.id),
      none: store.scheduledWorkflows('2019-01-01T00:00:00.000Z').map(item=>item.id),
      farFuture: store.scheduledWorkflows('2100-01-01T00:00:00.000Z').map(item=>item.id),
      // 非法时间回落到当下：过去的排期算到期，2099 年的不算。
      invalidHasPast: store.scheduledWorkflows('not-a-date').some(item=>item.id==='w-early'),
      invalidHasFuture: store.scheduledWorkflows('not-a-date').some(item=>item.id==='w-future'),
    }));
  `);
  const result = lastJson(output);
  assert.deepEqual(result.due, ['w-early', 'w-equal'], '按 scheduledAt 升序，且只取已到期的');
  assert.deepEqual(result.earlier, ['w-early']);
  assert.deepEqual(result.none, []);
  assert.deepEqual(result.farFuture, ['w-early', 'w-equal', 'w-late', 'w-future']);
  assert.equal(result.invalidHasPast, true);
  assert.equal(result.invalidHasFuture, false, '非法 cutoff 回落到当下，未来排期不应被提前执行');
});

test('reconcilableWorkflows returns only due uncertain publications with an id', () => {
  const { output } = inDatabase(`
    store.saveWorkflow({id:'w-due',status:'unknown',publication:{publicationId:'p1',nextReconcileAt:'2020-12-01T06:00:00.000Z'}});
    store.saveWorkflow({id:'w-later',status:'unknown',publication:{publicationId:'p2',nextReconcileAt:'2020-12-02T00:00:00.000Z'}});
    // 没写 nextReconcileAt 的旧记录：视为立即可查
    store.saveWorkflow({id:'w-legacy',status:'unknown',publication:{publicationId:'p3'}});
    // 以下都不应进结果：没发布记录、状态已落定、状态不允许核对
    store.saveWorkflow({id:'w-nopub',status:'unknown',publication:{nextReconcileAt:'2020-01-01T00:00:00.000Z'}});
    store.saveWorkflow({id:'w-done',status:'succeeded',publication:{publicationId:'p4',nextReconcileAt:'2020-01-01T00:00:00.000Z'}});
    store.saveWorkflow({id:'w-awaiting',status:'awaiting_approval',publication:{publicationId:'p5',nextReconcileAt:'2020-01-01T00:00:00.000Z'}});
    // 超过尝试上限已停用自动核对（nextReconcileAt 已被清掉）
    store.saveWorkflow({id:'w-stopped',status:'unknown',publication:{publicationId:'p6',autoReconcileStopped:true,reconcileAttempts:6}});
    console.log(JSON.stringify({
      now: store.reconcilableWorkflows('2020-12-01T12:00:00.000Z').map(item=>item.id),
      early: store.reconcilableWorkflows('2020-12-01T00:00:00.000Z').map(item=>item.id),
    }));
    store.saveWorkflow({id:'w-pub',status:'publishing',publication:{publicationId:'p7',nextReconcileAt:'2020-12-01T06:00:00.000Z'}});
    console.log(JSON.stringify(store.reconcilableWorkflows('2020-12-01T12:00:00.000Z').map(item=>item.id)));
  `);
  const lines = output.trim().split('\n');
  const result = JSON.parse(lines.at(-2));
  const publishing = JSON.parse(lines.at(-1));
  assert.ok(result.now.includes('w-due') && result.now.includes('w-legacy'), '到期与未写退避时间的都进入核对队列');
  assert.ok(!result.now.includes('w-later') && !result.now.includes('w-nopub') && !result.now.includes('w-done') && !result.now.includes('w-awaiting') && !result.now.includes('w-stopped'), '未到期、无发布记录、已落定与已停用的都不进队列');
  assert.deepEqual(result.early, ['w-legacy'], '退避时间未到时只查未写退避时间的旧记录');
  assert.ok(publishing.includes('w-pub'), 'publishing 状态同样可以被安排核对');
});

test('getWorkflow returns null for unknown ids and saveWorkflow defaults createdAt', () => {
  const { output } = inDatabase(`
    const missing=store.getWorkflow('nope');
    const saved=store.saveWorkflow({id:'w1',status:'draft_ready'});
    const reread=store.getWorkflow('w1');
    store.addAudit({id:'audit-1',action:'test.event',actor:'tester',targetId:'w1',detail:'细节',createdAt:'2026-11-07T01:00:00.000Z'});
    const audits=store.audit();
    console.log(JSON.stringify({missing,createdAt:saved.createdAt,defaulted:Number.isFinite(Date.parse(saved.createdAt)),rereadStatus:reread.status,audits}));
  `);
  const result = lastJson(output);
  assert.equal(result.missing, null);
  assert.equal(result.defaulted, true, '缺少 createdAt 时落库时间');
  assert.equal(result.rereadStatus, 'draft_ready');
  assert.deepEqual(result.audits, [{ id: 'audit-1', action: 'test.event', actor: 'tester', targetId: 'w1', detail: '细节', createdAt: '2026-11-07T01:00:00.000Z' }]);
});

test('getSetting returns the fallback for unknown keys and settings() round-trips JSON', () => {
  const { output, dir } = inDatabase(`
    store.saveSetting('rss.feeds',['https://a.example.com/f']);
    store.saveSetting('account',{name:'稿序',needOpenComment:1});
    console.log(JSON.stringify({missingFallback:store.getSetting('nope','fallback'),missingNull:store.getSetting('nope'),feeds:store.getSetting('rss.feeds',[]),account:store.getSetting('account'),keys:Object.keys(store.settings()).sort(),file:store.databaseFile}));
  `);
  const result = lastJson(output);
  assert.equal(result.missingFallback, 'fallback');
  assert.equal(result.missingNull, null);
  assert.deepEqual(result.feeds, ['https://a.example.com/f']);
  assert.deepEqual(result.account, { name: '稿序', needOpenComment: 1 });
  assert.ok(result.keys.includes('rss.feeds'));
  assert.ok(result.keys.includes('account'));
  assert.ok(result.file.startsWith(dir), 'databaseFile 应指向 DATA_DIR');
});

test('vacuumInto rejects invalid targets and writes a readable copy for a valid one', () => {
  const target = join(tmpdir(), `store-vacuum-${process.pid}-${Date.now()}.sqlite`);
  try {
    const { output } = inDatabase(`
      import {statSync} from 'node:fs';
      store.saveArticle({id:'a1',title:'备份文章',status:'草稿'});
      const errors={};
      for(const [key,value] of [['empty',''],['null',null],['number',42],['undefined',undefined]]){
        try{store.vacuumInto(value);errors[key]='no-error';}catch(error){errors[key]=error.message;}
      }
      const written=store.vacuumInto(${JSON.stringify(target)});
      console.log(JSON.stringify({errors,written,size:statSync(${JSON.stringify(target)}).size}));
    `);
    const result = lastJson(output);
    assert.equal(result.errors.empty, '备份目标路径无效');
    assert.equal(result.errors.null, '备份目标路径无效');
    assert.equal(result.errors.number, '备份目标路径无效');
    assert.equal(result.errors.undefined, '备份目标路径无效');
    assert.equal(result.written, target);
    assert.ok(result.size > 0);
    assert.equal(readFileSync(target).subarray(0, 15).toString('latin1'), 'SQLite format 3');
  } finally {
    rmSync(target, { force: true });
  }
});

test('getIdempotent returns null for unknown keys and keeps the first result per key', () => {
  const { output } = inDatabase(`
    const before=store.getIdempotent('missing-key');
    const first=store.saveIdempotent('k1','wechat-publisher:createDraft',{draftId:'draft-1'});
    const second=store.saveIdempotent('k1','wechat-publisher:submitPublish',{publicationId:'pub-2'});
    const stored=store.getIdempotent('k1');
    console.log(JSON.stringify({before,firstScope:first.scope,secondScope:second.scope,stored}));
  `);
  const result = lastJson(output);
  assert.equal(result.before, null);
  assert.equal(result.firstScope, 'wechat-publisher:createDraft');
  // ON CONFLICT DO NOTHING：同键只认首个结果；返回的 record 不代表已经落库。
  assert.equal(result.secondScope, 'wechat-publisher:submitPublish');
  assert.equal(result.stored.scope, 'wechat-publisher:createDraft');
  assert.deepEqual(result.stored.result, { draftId: 'draft-1' });
  assert.equal(typeof result.stored.createdAt, 'string');
});

test('wechatContents folds empty filters away and clamps limit/offset', () => {
  const { output } = inDatabase(`
    import {validateWechatSyncPayload} from './server/wechat-sync.js';
    const payload=validateWechatSyncPayload({
      sourceUrl:'https://mp.weixin.qq.com/', pageType:'published', sourcePageTitle:'发表记录',
      accountId:'acc-1', capturedAt:'2026-11-03T00:00:00.000Z',
      items:[
        {title:'第一篇',summary:'摘要一',url:'https://mp.weixin.qq.com/s/one',metrics:[{name:'阅读人数',value:10}]},
        {title:'第二篇',summary:'摘要二',url:'https://mp.weixin.qq.com/s/two',metrics:[{name:'阅读人数',value:20}]},
        {title:'第三篇',summary:'摘要三',url:'https://mp.weixin.qq.com/s/three',metrics:[{name:'阅读人数',value:30}]},
      ],
    });
    store.saveWechatSync(payload,'run-1');
    const drafts=validateWechatSyncPayload({
      sourceUrl:'https://mp.weixin.qq.com/', pageType:'drafts', accountId:'acc-2', capturedAt:'2026-11-03T00:00:00.000Z',
      items:[{title:'草稿一',summary:'草稿摘要',url:'https://mp.weixin.qq.com/s/draft',metrics:[]}],
    });
    store.saveWechatSync(drafts,'run-2');
    console.log(JSON.stringify({
      all: store.wechatContents().length,
      byAccount: store.wechatContents({accountId:'acc-1'}).length,
      byPageType: store.wechatContents({pageType:'drafts'}).length,
      byQuery: store.wechatContents({query:'第二篇'}).length,
      bySummary: store.wechatContents({query:'摘要三'}).length,
      limitClampHigh: store.wechatContents({limit:9999}).length,
      limitClampLow: store.wechatContents({limit:0}).length,
      offsetBeyond: store.wechatContents({offset:99}).length,
      accountMiss: store.wechatContents({accountId:'nobody'}).length,
      // 标题是界面噪音（如「已删除」）时不进入常规查询面
      noiseFiltered: store.wechatContents({query:'已删除'}).length,
    }));
  `);
  const result = lastJson(output);
  assert.equal(result.all, 4);
  assert.equal(result.byAccount, 3);
  assert.equal(result.byPageType, 1);
  assert.equal(result.byQuery, 1);
  assert.equal(result.bySummary, 1);
  // limit=0 回落到默认 100，而不是返回空列表。
  assert.equal(result.limitClampHigh, 4);
  assert.equal(result.limitClampLow, 4);
  assert.equal(result.offsetBeyond, 0);
  assert.equal(result.accountMiss, 0);
  assert.equal(result.noiseFiltered, 0);
});

test('backup filenames are date-stamped and fall back to today on invalid input', () => {
  const at = new Date('2026-11-07T10:20:30.000Z');
  assert.equal(exportFilename(at), 'gaoxu-export-2026-11-07.json');
  assert.equal(backupFilename(at), 'gaoxu-backup-2026-11-07.sqlite');
  assert.match(exportFilename('not-a-date'), /^gaoxu-export-\d{4}-\d{2}-\d{2}\.json$/);
  assert.match(backupFilename(null), /^gaoxu-backup-\d{4}-\d{2}-\d{2}\.sqlite$/);
});

test('exportBundle falls back to empty collections for stores without the readers', () => {
  const bundle = exportBundle({}, { now: new Date('2026-11-07T10:20:30.000Z') });
  assert.equal(bundle.version, '1');
  assert.equal(bundle.exportedAt, '2026-11-07T10:20:30.000Z');
  assert.deepEqual(Object.keys(bundle).sort(), ['articles', 'exportedAt', 'settings', 'topicResearch', 'topics', 'version', 'wechatContents', 'workflows']);
  assert.deepEqual(bundle.topics, []);
  assert.deepEqual(bundle.settings, {});
  assert.deepEqual(bundle.topicResearch, []);
});

test('backupDatabase copies through store.vacuumInto and cleans up even when it throws', async () => {
  const before = readdirSync(tmpdir()).filter(name => name.startsWith('gaoxu-backup-'));

  assert.throws(() => backupDatabase({}), /当前存储不支持数据库备份/);
  assert.throws(() => backupDatabase(null), /当前存储不支持数据库备份/);

  // vacuumInto 抛错：错误向上传递，临时目录必须被清掉。
  assert.throws(() => backupDatabase({ vacuumInto: () => { throw new Error('磁盘已满'); } }), /磁盘已满/);

  // vacuumInto 写出空文件：必须当作失败，而不是发一个 0 字节的“备份”。
  assert.throws(() => backupDatabase({ vacuumInto: target => writeFileSync(target, '') }), /备份文件为空/);

  // 正常路径：字节来自 vacuumInto 的目标文件，cleanup 之后临时目录消失。
  const payload = `${sqliteMagic}fixture-bytes`;
  const backup = backupDatabase({ vacuumInto: target => writeFileSync(target, payload) }, { now: new Date('2026-11-07T10:20:30.000Z') });
  assert.equal(backup.filename, 'gaoxu-backup-2026-11-07.sqlite');
  assert.equal(backup.contentType, 'application/octet-stream');
  assert.equal(backup.bytes, Buffer.byteLength(payload));
  assert.equal(backup.buffer.toString('latin1'), payload);
  const during = readdirSync(tmpdir()).filter(name => name.startsWith('gaoxu-backup-'));
  assert.equal(during.length, before.length + 1, '备份期间应有一个临时目录');
  backup.cleanup();
  await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(readdirSync(tmpdir()).filter(name => name.startsWith('gaoxu-backup-')), before);
  // cleanup 可以重复调用而不抛错。
  backup.cleanup();
});

test('backupDatabase rejects an empty copy instead of returning zero bytes', () => {
  // 空文件必须报错：0 字节的“备份”对用户是误导。
  assert.throws(() => backupDatabase({ vacuumInto: target => writeFileSync(target, Buffer.alloc(0)) }), /备份文件为空/);
  assert.equal(statSync(tmpdir()).isDirectory(), true);
});
test('app logs append, filter, cap and clear', () => {
  const { output } = inDatabase(`
    store.appendLog({level:'info',source:'http',message:'GET /api/a → 200',detail:'耗时 5ms'});
    store.appendLog({level:'error',source:'model',message:'模型调用失败',detail:'HTTP 500'});
    store.appendLog({level:'info',source:'topic',message:'选题生成完成',detail:''});
    console.log(JSON.stringify({
      all: store.logs({limit:10}).length,
      errors: store.logs({level:'error'}).map(item => item.message),
      search: store.logs({query:'选题'}).map(item => item.message),
      sourceSearch: store.logs({query:'model'}).length,
      capped: store.logs({limit:9999}).length,
      levelText: store.logs({level:'全部'}).length,
      cleared: store.clearLogs(),
      after: store.logs({limit:10}).length,
    }));
  `);
  const result = lastJson(output);
  assert.equal(result.all, 3);
  assert.deepEqual(result.errors, ['模型调用失败']);
  assert.deepEqual(result.search, ['选题生成完成']);
  assert.equal(result.sourceSearch, 1);
  assert.equal(result.capped, 3);
  assert.equal(result.levelText, 3);
  assert.equal(result.cleared, 3);
  assert.equal(result.after, 0);
});
