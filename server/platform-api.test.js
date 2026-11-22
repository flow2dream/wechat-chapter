import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return Number(execFileSync(process.execPath, ['--input-type=module', '--eval',
    "import {createServer} from 'node:net';const s=createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"], { encoding: 'utf8' }).trim());
}

// store 在 import 时就绑定 DATA_DIR，所以每个用例都在独立进程里写种子数据。
function seed(dataDir, script) {
  execFileSync(process.execPath, ['--input-type=module', '--eval', `import {store} from './server/store.js';\n${script}`], {
    cwd: projectRoot, env: { ...process.env, DATA_DIR: dataDir }, stdio: 'pipe',
  });
}

async function withServer({ seedScript = '', env = {} } = {}, work) {
  const dataDir = mkdtempSync(join(tmpdir(), 'platform-http-'));
  if (seedScript) seed(dataDir, seedScript);
  const port = freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {
      ...process.env, DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1',
      WECHAT_APP_ID: '', WECHAT_APP_SECRET: '', WECHAT_THUMB_MEDIA_ID: '',
      MODEL_BASE_URL: '', MODEL_API_KEY: '', MODEL_NAME: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const call = async (path, options = {}) => {
    const response = await fetch(base + path, options);
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body, headers: response.headers };
  };
  try {
    let ready = false;
    for (let index = 0; index < 100 && !ready; index += 1) {
      try { ready = (await fetch(`${base}/api/health`)).ok; } catch { /* server still booting */ }
      if (!ready) await new Promise(delay => setTimeout(delay, 100));
    }
    assert.ok(ready, `server did not start: ${logs}`);
    return await work({ call, base, dataDir, logs: () => logs });
  } finally {
    child.kill();
    await new Promise(done => { child.once('exit', done); setTimeout(done, 3000); });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const seedBasics = `
  store.saveTopic({id:'topic-1',title:'选题一',category:'工具',angle:'实践',status:'AI推荐',createdAt:'2026-11-01T00:00:00.000Z'});
  store.saveTopic({id:'topic-2',title:'选题二',category:'工具',angle:'实践',status:'AI推荐',createdAt:'2026-11-02T00:00:00.000Z'});
  store.saveArticle({id:'article-1',title:'Alpha 文章',author:'作者甲',digest:'摘要一',content:'正文一',status:'草稿'});
  store.saveArticle({id:'article-2',title:'Beta 文章',author:'作者乙',digest:'摘要二',content:'正文二',status:'待审核'});
  store.saveArticle({id:'article-3',title:'Gamma 文章',author:'作者丙',digest:'摘要三',content:'正文三',status:'草稿'});
  store.saveSetting('account',{name:'稿序实验室',type:'服务号',profile:'AI 实践'});
`;

test('APP_VERSION overrides package.json so a packaged service reports the real version', async () => {
  // 打包后服务从 app.asar.unpacked/server 启动，package.json 在 app.asar 内读不到；
  // 主进程注入 APP_VERSION，/api/health 必须如实返回它，而不是 unknown。
  await withServer({ env: { APP_VERSION: '1.2.0' } }, async ({ call }) => {
    const health = await call('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.version, '1.2.0');
  });
});

test('article and topic deletion return 404 for unknown ids and audit the removal', async () => {
  await withServer({ seedScript: seedBasics }, async ({ call }) => {
    const missingArticle = await call('/api/articles/does-not-exist', { method: 'DELETE' });
    assert.equal(missingArticle.status, 404);
    assert.match(missingArticle.body.error, /文章不存在/);
    const missingTopic = await call('/api/topics/does-not-exist', { method: 'DELETE' });
    assert.equal(missingTopic.status, 404);
    assert.match(missingTopic.body.error, /选题不存在/);

    const removedArticle = await call('/api/articles/article-1', { method: 'DELETE' });
    assert.equal(removedArticle.status, 200);
    assert.deepEqual(removedArticle.body, { ok: true });
    assert.equal((await call('/api/articles/article-1')).status, 404);

    const removedTopic = await call('/api/topics/topic-1', { method: 'DELETE' });
    assert.equal(removedTopic.status, 200);
    assert.deepEqual(removedTopic.body, { ok: true });

    const audit = (await call('/api/audit')).body;
    assert.ok(audit.some(item => item.action === 'article.deleted' && item.targetId === 'article-1'));
    assert.ok(audit.some(item => item.action === 'topic.deleted' && item.targetId === 'topic-1'));
    // 其余记录不受影响
    assert.equal((await call('/api/articles/article-2')).status, 200);
    assert.equal((await call('/api/topics')).body.length, 1);
  });
});

test('the paged article endpoint filters, counts and keeps the array endpoint intact', async () => {
  await withServer({ seedScript: seedBasics }, async ({ call }) => {
    // 既有数组返回必须保持不变：前端文章页的回退路径依赖它。
    const arrayResponse = await call('/api/articles');
    assert.ok(Array.isArray(arrayResponse.body));
    assert.equal(arrayResponse.body.length, 3);

    const firstPage = await call('/api/articles/page?limit=2&offset=0');
    assert.equal(firstPage.status, 200);
    assert.equal(firstPage.body.total, 3);
    assert.equal(firstPage.body.limit, 2);
    assert.equal(firstPage.body.offset, 0);
    assert.equal(firstPage.body.items.length, 2);
    assert.ok(!('total' in arrayResponse.body));

    const secondPage = await call('/api/articles/page?limit=2&offset=2');
    assert.equal(secondPage.body.items.length, 1);
    assert.equal(secondPage.body.total, 3);
    const ids = new Set([...firstPage.body.items, ...secondPage.body.items].map(item => item.id));
    assert.equal(ids.size, 3);

    const byStatus = await call('/api/articles/page?status=待审核');
    assert.deepEqual(byStatus.body.items.map(item => item.id), ['article-2']);
    assert.equal(byStatus.body.total, 1);

    const byQuery = await call('/api/articles/page?q=alpha');
    assert.equal(byQuery.body.total, 1);
    assert.equal(byQuery.body.items[0].id, 'article-1');

    const clamped = await call('/api/articles/page?limit=9999&offset=-5');
    assert.equal(clamped.body.limit, 100);
    assert.equal(clamped.body.offset, 0);
    assert.equal(clamped.body.total, 3);

    const empty = await call('/api/articles/page?q=没有任何匹配');
    assert.deepEqual(empty.body, { items: [], total: 0, limit: 20, offset: 0 });
  });
});

test('the JSON export downloads a full bundle with attachment headers', async () => {
  await withServer({ seedScript: seedBasics }, async ({ call }) => {
    const exported = await call('/api/export');
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type'), /application\/json/);
    assert.match(exported.headers.get('content-disposition'), /^attachment; filename="gaoxu-export-\d{4}-\d{2}-\d{2}\.json"$/);
    assert.equal(exported.body.version, '1');
    assert.ok(Number.isFinite(Date.parse(exported.body.exportedAt)));
    assert.equal(exported.body.articles.length, 3);
    assert.equal(exported.body.topics.length, 2);
    assert.deepEqual(Object.keys(exported.body).sort(), ['articles', 'exportedAt', 'settings', 'topicResearch', 'topics', 'version', 'wechatContents', 'workflows']);
    assert.equal(exported.body.settings.account.name, '稿序实验室');
    assert.deepEqual(exported.body.workflows, []);
    assert.deepEqual(exported.body.wechatContents, []);
    assert.deepEqual(exported.body.topicResearch, []);
  });
});

test('the SQLite backup downloads a readable copy and leaves no temp file behind', async () => {
  await withServer({ seedScript: seedBasics }, async ({ base, dataDir }) => {
    const before = readdirSync(tmpdir()).filter(name => name.startsWith('gaoxu-backup-'));
    const response = await fetch(base + '/api/backup');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/octet-stream');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="gaoxu-backup-\d{4}-\d{2}-\d{2}\.sqlite"$/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length > 0, '备份文件不能为空');
    assert.equal(Number(response.headers.get('content-length')), bytes.length);
    assert.equal(bytes.subarray(0, 15).toString('latin1'), 'SQLite format 3');

    // 下载到的字节必须是一个可打开且含用户数据的数据库副本。
    const copyPath = join(tmpdir(), `gaoxu-backup-verify-${Date.now()}.sqlite`);
    writeFileSync(copyPath, bytes);
    try {
      const copy = new DatabaseSync(copyPath);
      try {
        const titles = copy.prepare('SELECT data FROM articles').all().map(row => JSON.parse(row.data).title).sort();
        assert.deepEqual(titles, ['Alpha 文章', 'Beta 文章', 'Gamma 文章']);
        assert.equal(copy.prepare('SELECT COUNT(*) AS count FROM topics').get().count, 2);
      } finally { copy.close(); }
    } finally { rmSync(copyPath, { force: true }); }

    // 响应结束后临时副本目录已被清理，原库仍在。
    const after = readdirSync(tmpdir()).filter(name => name.startsWith('gaoxu-backup-'));
    assert.deepEqual(after, before);
    assert.ok(existsSync(join(dataDir, 'publisher.sqlite')));
  });
});

test('scheduled approval defers publishing, can be cancelled and is reported by the scheduler', async () => {
  const seedWorkflow = `
    store.saveArticle({id:'article-sched',title:'排期文章',author:'稿序编辑部',digest:'摘要',content:'## 实践 / 正文',status:'待审核'});
    store.saveWorkflow({id:'flow-sched',kind:'content_request',prompt:'排期任务',status:'awaiting_approval',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:{articleId:'article-sched'},publication:{draftId:'draft-sched',status:'awaiting_approval',draftIdempotencyKey:'d1',publishIdempotencyKey:null},inputSnapshot:{}});
    store.saveWorkflow({id:'flow-plain',kind:'content_request',prompt:'普通任务',status:'scheduled',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:null,publication:{draftId:'draft-plain',status:'scheduled',scheduledAt:'2099-01-01T00:00:00.000Z'},inputSnapshot:{}});
  `;
  await withServer({ seedScript: seedWorkflow, env: { SCHEDULER_DISABLED: '1' } }, async ({ call }) => {
    const future = new Date(Date.now() + 6 * 3600_000).toISOString();
    const scheduled = await call('/api/tasks/flow-sched/approval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', scheduledAt: future }),
    });
    assert.equal(scheduled.status, 200);
    assert.equal(scheduled.body.workflow.status, 'scheduled');
    assert.equal(scheduled.body.workflow.publication.status, 'scheduled');
    assert.equal(scheduled.body.workflow.publication.scheduledAt, future);
    assert.ok(scheduled.body.workflow.steps.some(step => step.name === '已排期'));
    // 契约要求 {workflow}，前端审批回调直接用响应体：两种读法都必须可用。
    assert.equal(scheduled.body.status, 'scheduled');
    assert.equal(scheduled.body.publication.scheduledAt, future);
    // 排期不得立即发布：草稿仍在，文章状态未变。
    assert.equal((await call('/api/articles/article-sched')).body.status, '待审核');
    const audit = (await call('/api/audit')).body;
    assert.ok(audit.some(item => item.action === 'publication.scheduled' && item.targetId === 'flow-sched'));

    const cancel = await call('/api/tasks/flow-sched/schedule/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.workflow.status, 'awaiting_approval');
    assert.equal(cancel.body.workflow.publication.scheduledAt, undefined);
    assert.equal(cancel.body.workflow.scheduledAt, undefined);
    assert.ok(cancel.body.workflow.steps.some(step => step.name === '取消排期'));
    assert.ok((await call('/api/audit')).body.some(item => item.action === 'publication.schedule_cancelled' && item.targetId === 'flow-sched'));

    // 再次取消（现在不在 scheduled）应被拒绝
    const again = await call('/api/tasks/flow-sched/schedule/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(again.status, 400);
    assert.match(again.body.error, /只有已排期/);

    // 非法时间与过去时间保持原有的立即发布语义（此处因公众号未配置而进入 unknown，不会变成 scheduled）
    const past = await call('/api/tasks/flow-sched/approval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', scheduledAt: '2020-01-01T00:00:00.000Z' }),
    });
    assert.equal(past.status, 200);
    assert.notEqual(past.body.status, 'scheduled');

    const invalid = await call('/api/tasks/flow-sched/approval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', scheduledAt: '不是时间' }),
    });
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.error, /格式无效/);

    const scheduler = await call('/api/scheduler');
    assert.equal(scheduler.status, 200);
    assert.equal(scheduler.body.running, false);
    assert.equal(scheduler.body.lastTickAt, null);
    assert.equal(scheduler.body.nextDueAt, '2099-01-01T00:00:00.000Z');
  });
});

test('RSS settings validate, deduplicate and cap the stored feeds', async () => {
  await withServer({ seedScript: seedBasics }, async ({ call }) => {
    assert.deepEqual((await call('/api/settings/rss')).body, { feeds: [] });

    const saved = await call('/api/settings/rss', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feeds: ['https://a.example.com/feed.xml', ' https://a.example.com/feed.xml ', 'https://b.example.com/atom'] }),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.feeds, ['https://a.example.com/feed.xml', 'https://b.example.com/atom']);
    assert.deepEqual((await call('/api/settings/rss')).body.feeds, saved.body.feeds);

    const rejected = await call('/api/settings/rss', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: ['file:///etc/passwd'] }),
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.error, /http/);
    // 校验失败不得写入
    assert.deepEqual((await call('/api/settings/rss')).body.feeds, saved.body.feeds);

    const tooMany = await call('/api/settings/rss', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feeds: Array.from({ length: 21 }, (_item, index) => `https://f${index}.example.com/rss`) }),
    });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error, /最多 20/);

    const cleared = await call('/api/settings/rss', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: [] }),
    });
    assert.deepEqual(cleared.body.feeds, []);
  });
});

test('the running scheduler publishes a due schedule end-to-end and audits a failed tick', async () => {
  const seedDue = `
    store.saveArticle({id:'article-due',title:'到期文章',author:'稿序编辑部',digest:'摘要',content:'正文',status:'待审核'});
    store.saveWorkflow({id:'flow-due',kind:'content_request',prompt:'到期排期',status:'scheduled',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:{articleId:'article-due'},publication:{draftId:'draft-due',status:'scheduled',scheduledAt:'2020-01-01T00:00:00.000Z',draftIdempotencyKey:'d1',publishIdempotencyKey:null},inputSnapshot:{}});
  `;
  // 真实调度器开启：启动立即 tick，必须补发停机期间错过的排期。
  await withServer({ seedScript: seedDue }, async ({ call }) => {
    let flow = null;
    for (let index = 0; index < 60; index += 1) {
      flow = (await call('/api/tasks/flow-due')).body;
      if (flow.status !== 'scheduled') break;
      await new Promise(delay => setTimeout(delay, 100));
    }
    assert.notEqual(flow.status, 'scheduled', '到期排期必须由调度器接手');
    assert.ok(flow.steps.some(step => step.name === '补发已到期排期'), '启动补发必须留下步骤记录');
    assert.ok(!flow.steps.some(step => step.name === '已排期' && step.status === 'waiting' && flow.status === 'scheduled'));

    const audit = (await call('/api/audit')).body;
    assert.ok(audit.some(item => item.action === 'publication.schedule_recovered' && item.targetId === 'flow-due'));
    // 公众号未配置：发布链路进入 unknown 而不是伪造成功。
    assert.ok(['unknown', 'failed'].includes(flow.status));

    const scheduler = await call('/api/scheduler');
    assert.equal(scheduler.body.running, true);
    assert.equal(scheduler.body.nextDueAt, null);
    assert.ok(scheduler.body.lastTickAt);
  });
});

test('a handled schedule leaves the queue so it is never submitted twice', async () => {
  const seedOnce = `
    store.saveWorkflow({id:'flow-once',kind:'content_request',prompt:'只发一次',status:'scheduled',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:null,publication:{draftId:'draft-once',status:'scheduled',scheduledAt:'2020-01-01T00:00:00.000Z',draftIdempotencyKey:'d1',publishIdempotencyKey:'p1'},inputSnapshot:{}});
  `;
  await withServer({ seedScript: seedOnce, env: { SCHEDULER_INTERVAL_MS: '120' } }, async ({ call }) => {
    let flow = null;
    for (let index = 0; index < 60; index += 1) {
      flow = (await call('/api/tasks/flow-once')).body;
      if (flow.status !== 'scheduled') break;
      await new Promise(delay => setTimeout(delay, 100));
    }
    assert.notEqual(flow.status, 'scheduled');
    // 对接下来的若干轮 tick 都不应再产生“排期开始/补发”记录：任务已离开 scheduled。
    const startedBefore = (await call('/api/audit')).body
      .filter(item => ['publication.schedule_started', 'publication.schedule_recovered'].includes(item.action)).length;
    await new Promise(delay => setTimeout(delay, 500));
    const startedAfter = (await call('/api/audit')).body
      .filter(item => ['publication.schedule_started', 'publication.schedule_recovered'].includes(item.action)).length;
    assert.equal(startedAfter, startedBefore, '已处理的排期不能被重复提交');
    assert.equal((await call('/api/health')).status, 200);
  });
});

test('saved RSS feeds reach the plugin: an empty feed list fails research with the documented message', async () => {
  await withServer({ seedScript: seedBasics }, async ({ call }) => {
    // 未配置订阅源时，topic-rss 必须明确失败而不是伪造选题。
    const started = await call('/api/topics/discover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId: 'topic-rss', start: '2026-11-01', end: '2026-11-02' }),
    });
    assert.equal(started.status, 202);
    const runId = started.body.run.id;

    let run = null;
    for (let index = 0; index < 60; index += 1) {
      run = (await call('/api/topics/research')).body.find(item => item.id === runId);
      if (run && run.status !== 'running') break;
      await new Promise(delay => setTimeout(delay, 100));
    }
    assert.equal(run.status, 'failed');
    assert.equal(run.error, '未配置 RSS 订阅源，请在设置中填写');
    assert.deepEqual(run.topicIds, []);

    // 保存订阅源后，插件读到的是同一份设置（不再报“未配置”）。
    const saved = await call('/api/settings/rss', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feeds: ['https://127.0.0.1:9/never-reachable.xml'] }),
    });
    assert.equal(saved.status, 200);
    const second = await call('/api/topics/discover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId: 'topic-rss', start: '2026-11-01', end: '2026-11-02' }),
    });
    let retry = null;
    for (let index = 0; index < 120; index += 1) {
      retry = (await call('/api/topics/research')).body.find(item => item.id === second.body.run.id);
      if (retry && retry.status !== 'running') break;
      await new Promise(delay => setTimeout(delay, 100));
    }
    assert.equal(retry.status, 'failed');
    // 关键在于错误已从“未配置”变成“抓取失败”，说明设置真正注入到了插件。
    assert.notEqual(retry.error, '未配置 RSS 订阅源，请在设置中填写');
    assert.match(retry.error, /抓取失败/);
  });
});

test('the scheduler automatically reconciles an uncertain publication end-to-end', async () => {
  // 发布已提交（有 publicationId）但结果未知：退避时间已过，调度器必须只查不重发，把结果落定。
  const seedUnknown = `
    store.saveArticle({id:'article-unknown',title:'未定文章',author:'稿序编辑部',digest:'摘要',content:'正文',status:'待审核'});
    store.saveWorkflow({id:'flow-unknown',kind:'content_request',prompt:'未定任务',status:'unknown',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:{articleId:'article-unknown'},publication:{draftId:'draft-unknown',status:'unknown',publicationId:'pub-unknown',reconcileAttempts:0,nextReconcileAt:'2020-01-01T00:00:00.000Z',draftIdempotencyKey:'d1',publishIdempotencyKey:'p1'},inputSnapshot:{}});
  `;
  await withServer({ seedScript: seedUnknown, env: { SCHEDULER_INTERVAL_MS: '100' } }, async ({ call }) => {
    let flow = null;
    for (let index = 0; index < 60; index += 1) {
      flow = (await call('/api/tasks/flow-unknown')).body;
      // 公众号未配置时 queryPublishStatus 会失败：状态保持 unknown，但必须推进退避并留下核对记录。
      const attempts = flow?.publication?.reconcileAttempts ?? 0;
      if (attempts >= 1) break;
      await new Promise(delay => setTimeout(delay, 100));
    }
    assert.ok((flow?.publication?.reconcileAttempts ?? 0) >= 1, '调度器必须自动核对结果未知的任务');
    const audits = (await call('/api/audit')).body;
    const reconciles = audits.filter(item => item.action === 'publication.reconciled');
    assert.ok(reconciles.length >= 1, '自动核对必须写审计');
    assert.ok(reconciles.some(item => item.actor === 'scheduler'), '审计 actor 必须是 scheduler');
    // 只查不重发：不允许出现第二次提交。
    const publishes = audits.filter(item => item.action === 'publication.approve');
    assert.equal(publishes.length, 0, '自动核对不得触发新的提交发布');
    assert.equal((await call('/api/health')).status, 200);
  });
});

test('subscription accounts are normalized to draft-only and cannot be scheduled', async () => {
  const seedWorkflow = `
    store.saveArticle({id:'article-sub',title:'订阅号文章',author:'稿序编辑部',digest:'摘要',content:'## 实践 / 正文',status:'待审核'});
    store.saveWorkflow({id:'flow-sub',kind:'content_request',prompt:'订阅号任务',status:'awaiting_approval',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:{articleId:'article-sub'},publication:{draftId:'draft-sub',status:'awaiting_approval',draftIdempotencyKey:'d1',publishIdempotencyKey:null},inputSnapshot:{}});
  `;
  await withServer({ seedScript: seedWorkflow, env: { SCHEDULER_DISABLED: '1' } }, async ({ call }) => {
    // 显式要求 auto，但账号类型是订阅号：保存结果必须归一为 draft_only。
    const saved = await call('/api/settings/account', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '订阅号测试', type: '订阅号', publishMode: 'auto' }),
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.publishMode, 'draft_only');
    assert.equal((await call('/api/settings/account')).body.publishMode, 'draft_only');

    const future = new Date(Date.now() + 6 * 3600_000).toISOString();
    const scheduled = await call('/api/tasks/flow-sub/approval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve', scheduledAt: future }),
    });
    assert.equal(scheduled.status, 409);
    assert.match(scheduled.body.error, /仅草稿模式/);

    // 直接确认：不调用微信接口，任务停在草稿已生成。
    const approved = await call('/api/tasks/flow-sub/approval', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, 'draft_ready');
    assert.equal(approved.body.publication.status, 'draft_only');
    assert.ok(approved.body.steps.some(step => step.name === '仅草稿模式'));
    const audit = (await call('/api/audit')).body;
    assert.ok(audit.some(item => item.action === 'publication.draft_only' && item.targetId === 'flow-sub'));
    assert.ok(!audit.some(item => item.action === 'publication.approve' && item.targetId === 'flow-sub'), '仅草稿模式不应产生发布审计');
  });
});
