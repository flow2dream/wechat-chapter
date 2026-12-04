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
