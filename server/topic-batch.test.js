import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateBatchTopics } from './topic-batch.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return Number(execFileSync(process.execPath, ['--input-type=module', '--eval',
    "import {createServer} from 'node:net';const s=createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"], { encoding: 'utf8' }).trim());
}

// store 在 import 时绑定 DATA_DIR，因此种子数据在独立进程里写。
function seed(dataDir, script) {
  execFileSync(process.execPath, ['--input-type=module', '--eval', `import {store} from './server/store.js';\n${script}`], {
    cwd: projectRoot, env: { ...process.env, DATA_DIR: dataDir }, stdio: 'pipe',
  });
}

const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function withServer({ seedScript = '' } = {}, work) {
  const dataDir = mkdtempSync(join(tmpdir(), 'topic-batch-'));
  if (seedScript) seed(dataDir, seedScript);
  const port = freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {
      ...process.env, DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1',
      WECHAT_APP_ID: '', WECHAT_APP_SECRET: '', WECHAT_THUMB_MEDIA_ID: '',
      MODEL_BASE_URL: '', MODEL_API_KEY: '', MODEL_NAME: '',
      SCHEDULER_DISABLED: '1',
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
    return { status: response.status, body };
  };
  const topics = async () => Object.fromEntries((await call('/api/topics')).body.map(topic => [topic.id, topic]));
  const audit = async () => (await call('/api/audit')).body;
  try {
    let ready = false;
    for (let index = 0; index < 120 && !ready; index += 1) {
      try { ready = (await fetch(`${base}/api/health`)).ok; } catch { /* 启动中 */ }
      if (!ready) await new Promise(done => setTimeout(done, 100));
    }
    assert.ok(ready, `服务未启动：${logs}`);
    return await work({ call, json, base, dataDir, topics, audit, logs: () => logs });
  } finally {
    child.kill();
    await new Promise(done => { child.once('exit', done); setTimeout(done, 3000); });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const seedTopics = `
  store.saveTopic({id:'t1',title:'选题一',category:'增长',angle:'角度一',status:'待评估',createdAt:'2026-11-01T00:00:00.000Z'});
  store.saveTopic({id:'t2',title:'选题二',category:'增长',angle:'角度二',status:'待评估',createdAt:'2026-11-01T01:00:00.000Z'});
  store.saveTopic({id:'t3',title:'选题三',category:'产品',angle:'角度三',status:'待评估',createdAt:'2026-11-01T02:00:00.000Z'});
  store.saveTopic({id:'ignored-saved',title:'已忽略待恢复',category:'产品',angle:'角度四',status:'忽略',statusBeforeIgnore:'已收藏',createdAt:'2026-11-01T03:00:00.000Z'});
  store.saveTopic({id:'ignored-bare',title:'无来源状态',category:'产品',angle:'角度五',status:'忽略',createdAt:'2026-11-01T04:00:00.000Z'});
  store.saveTopic({id:'ignored-empty',title:'来源状态为空',category:'产品',angle:'角度六',status:'忽略',statusBeforeIgnore:'',createdAt:'2026-11-01T05:00:00.000Z'});
`;

test('batch collect marks every selected topic and writes a single summary audit', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, topics, audit }) => {
    const result = await call('/api/topics/batch', json({ action: 'collect', ids: ['t1', 't2'] }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { action: 'collect', updated: ['t1', 't2'], failed: [] });

    const after = await topics();
    assert.equal(after.t1.status, '已收藏');
    assert.equal(after.t2.status, '已收藏');
    assert.equal(after.t3.status, '待评估');

    const batched = (await audit()).filter(event => event.action.startsWith('topic.'));
    assert.equal(batched.length, 1, '批量操作只写一条汇总审计');
    assert.equal(batched[0].action, 'topic.batch_collect');
    assert.equal(batched[0].detail, '批量收藏 2 个选题');
    assert.equal(batched[0].targetId, 'batch');
    assert.equal(batched[0].actor, 'workspace-owner');
  });
});

test('batch ignore remembers the previous status once and stays idempotent', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, topics, audit }) => {
    const first = await call('/api/topics/batch', json({ action: 'ignore', ids: ['t1', 'ignored-saved'] }));
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.updated, ['t1', 'ignored-saved']);

    let after = await topics();
    assert.equal(after.t1.status, '忽略');
    assert.equal(after.t1.statusBeforeIgnore, '待评估');
    // 已经是忽略状态的选题不能被自己的当前状态覆盖掉可恢复的原状态。
    assert.equal(after['ignored-saved'].statusBeforeIgnore, '已收藏');

    const second = await call('/api/topics/batch', json({ action: 'ignore', ids: ['t1'] }));
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.updated, ['t1']);
    after = await topics();
    assert.equal(after.t1.statusBeforeIgnore, '待评估');

    // 重复 collect 同样不报错（幂等）。
    const collect = await call('/api/topics/batch', json({ action: 'collect', ids: ['t1', 't1'] }));
    assert.equal(collect.status, 200);
    assert.equal((await topics()).t1.status, '已收藏');

    assert.equal((await audit()).filter(event => event.action === 'topic.batch_ignore').length, 2);
  });
});

test('batch restore returns each topic to its remembered status and clears the marker', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, topics }) => {
    const result = await call('/api/topics/batch', json({ action: 'restore', ids: ['ignored-saved', 'ignored-bare', 'ignored-empty'] }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.updated, ['ignored-saved', 'ignored-bare', 'ignored-empty']);

    const after = await topics();
    assert.equal(after['ignored-saved'].status, '已收藏');
    assert.equal(after['ignored-bare'].status, '待评估');
    assert.equal(after['ignored-empty'].status, '待评估');
    for (const id of ['ignored-saved', 'ignored-bare', 'ignored-empty']) {
      assert.equal(Object.hasOwn(after[id], 'statusBeforeIgnore'), false, `${id} 的恢复标记应被删除`);
    }
  });
});

test('batch delete removes topics physically and reports the second attempt as failed', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, topics }) => {
    const result = await call('/api/topics/batch', json({ action: 'delete', ids: ['t1', 't2'] }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.updated, ['t1', 't2']);
    assert.deepEqual(result.body.failed, []);

    const after = await topics();
    assert.equal(after.t1, undefined);
    assert.equal(after.t2, undefined);
    assert.ok(after.t3);

    const again = await call('/api/topics/batch', json({ action: 'delete', ids: ['t1', 't3'] }));
    assert.equal(again.status, 200);
    assert.deepEqual(again.body.updated, ['t3']);
    assert.deepEqual(again.body.failed, [{ id: 't1', reason: '选题不存在' }]);
  });
});

test('batch operations succeed partially and still apply the existing ids', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, topics }) => {
    const result = await call('/api/topics/batch', json({ action: 'collect', ids: ['t1', 'missing', 't2'] }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, {
      action: 'collect',
      updated: ['t1', 't2'],
      failed: [{ id: 'missing', reason: '选题不存在' }],
    });

    const after = await topics();
    assert.equal(after.t1.status, '已收藏');
    assert.equal(after.t2.status, '已收藏');

    // 全都失败时依然是 200 + updated=[]，前端可以只展示失败提示。
    const none = await call('/api/topics/batch', json({ action: 'collect', ids: ['missing-a', 'missing-b'] }));
    assert.equal(none.status, 200);
    assert.deepEqual(none.body.updated, []);
    assert.equal(none.body.failed.length, 2);
  });
});

test('batch rejects malformed ids and unknown actions without touching data', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, topics, audit }) => {
    const tooMany = Array.from({ length: 201 }, (_, index) => `t${index}`);
    const cases = [
      { action: 'collect', ids: 't1' },
      { action: 'collect', ids: [] },
      { action: 'collect', ids: tooMany },
      { action: 'collect', ids: [1] },
      { action: 'collect', ids: [''] },
      { action: 'collect', ids: ['   '] },
      { action: 'collect', ids: [null] },
      { action: 'collect' },
      { action: 'archive', ids: ['t1'] },
      { ids: ['t1'] },
    ];
    for (const body of cases) {
      const result = await call('/api/topics/batch', json(body));
      assert.equal(result.status, 400, `应拒绝 ${JSON.stringify(body)}`);
      assert.equal(typeof result.body.error, 'string');
    }
    assert.match((await call('/api/topics/batch', json({ action: 'collect', ids: tooMany }))).body.error, /200/);

    // 无 body（Content-Type 缺失）也不能 500。
    const noBody = await call('/api/topics/batch', { method: 'POST' });
    assert.equal(noBody.status, 400);

    assert.equal((await topics()).t1.status, '待评估');
    assert.equal((await audit()).filter(event => event.action.startsWith('topic.')).length, 0);
  });
});

test('batch generate creates one workflow per topic, keeps going after a missing id and audits once', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, audit }) => {
    const result = await call('/api/topics/batch/generate', json({
      ids: ['t1', 'missing', 't2'],
      articleOptions: { styleId: 'clean', generatorId: 'article-structured' },
    }));
    assert.equal(result.status, 202);
    assert.equal(result.body.created.length, 2);
    assert.deepEqual(result.body.created.map(item => item.topicId), ['t1', 't2']);
    for (const item of result.body.created) {
      assert.equal(typeof item.workflowId, 'string');
      assert.ok(item.workflowId.length > 0);
    }
    assert.equal(result.body.created[0].title, '选题一');
    assert.deepEqual(result.body.failed, [{ topicId: 'missing', reason: '选题不存在' }]);

    const tasks = (await call('/api/tasks')).body;
    assert.equal(tasks.length, 2);
    assert.deepEqual(tasks.map(task => task.topicId).sort(), ['t1', 't2']);
    assert.deepEqual(tasks.map(task => task.id).sort(), result.body.created.map(item => item.workflowId).sort());
    assert.match(tasks.find(task => task.topicId === 't1').prompt, /围绕「选题一」生成公众号文章/);

    const batched = (await audit()).filter(event => event.action === 'topic.batch_generated');
    assert.equal(batched.length, 1, '批量生成只写一条汇总审计');
    assert.equal(batched[0].detail, '批量创建 2 个写作任务');
    assert.equal(batched[0].targetId, 'batch');
    assert.equal(batched[0].actor, 'workspace-owner');
  });
});

test('batch generate enforces its smaller id limit and returns 202 with zero created for all-missing ids', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, audit }) => {
    const eleven = Array.from({ length: 11 }, (_, index) => `t${index}`);
    const rejected = await call('/api/topics/batch/generate', json({ ids: eleven }));
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.error, /10/);

    const empty = await call('/api/topics/batch/generate', json({ ids: ['missing'] }));
    assert.equal(empty.status, 202);
    assert.deepEqual(empty.body, { created: [], failed: [{ topicId: 'missing', reason: '选题不存在' }] });
    assert.equal((await call('/api/tasks')).body.length, 0);
    assert.equal((await audit()).filter(event => event.action === 'topic.batch_generated')[0].detail, '批量创建 0 个写作任务');
  });
});

test('batch generate validates article options before creating any task', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call }) => {
    const badStyle = await call('/api/topics/batch/generate', json({ ids: ['t1', 't2'], articleOptions: { styleId: 'not-a-style' } }));
    assert.equal(badStyle.status, 400);
    assert.match(badStyle.body.error, /文章样式不存在/);

    // content-quality 是分析插件，不是文章生成器。
    const badGenerator = await call('/api/topics/batch/generate', json({ ids: ['t1'], articleOptions: { generatorId: 'content-quality' } }));
    assert.equal(badGenerator.status, 400);
    assert.match(badGenerator.body.error, /生成器/);

    const badIds = await call('/api/topics/batch/generate', json({ ids: 't1' }));
    assert.equal(badIds.status, 400);

    // 校验失败必须在创建任何工作流之前返回。
    assert.equal((await call('/api/tasks')).body.length, 0);
  });
});

// 批量生成的行为级测试：直接调用可注入模块，用受控 createTask 观察并发度。
// 不再读 index.js 源码做文本断言——那既会误报（注释/字符串里出现关键字）
// 也会漏报（并发被搬进辅助函数后文本检查照样绿）。
function instrumentedBatch(topics, { delay = 20, failFor = [], workflowOf = input => ({ workflow: { id: `w-${input.topicId}` } }) } = {}) {
  const stats = { inFlight: 0, maxInFlight: 0, calls: [], finished: [] };
  const getTopic = id => topics[id] ?? null;
  const createTask = async input => {
    stats.inFlight += 1;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    stats.calls.push(input);
    try {
      await new Promise(done => setTimeout(done, delay));
      if (failFor.includes(input.topicId)) throw new Error('模型网关限流');
      return workflowOf(input);
    } finally {
      stats.inFlight -= 1;
      stats.finished.push(input.topicId);
    }
  };
  return { stats, deps: { getTopic, createTask } };
}

test('generateBatchTopics never has two createTask calls in flight and preserves ids order', async () => {
  const topics = { a: { id: 'a', title: '选题甲' }, b: { id: 'b', title: '选题乙' }, c: { id: 'c', title: '选题丙' } };
  const { stats, deps } = instrumentedBatch(topics);
  const result = await generateBatchTopics({ ids: ['a', 'b', 'c'], articleOptions: { styleId: 'clean' }, ...deps });

  // 真串行：任何时刻在飞的 createTask 都不超过 1 个。并发（Promise.all/reduce 版）会让这里变成 3。
  assert.equal(stats.maxInFlight, 1, '批量生成必须严格串行');
  assert.equal(stats.inFlight, 0);
  assert.deepEqual(stats.finished, ['a', 'b', 'c']);
  assert.deepEqual(result.created.map(item => item.topicId), ['a', 'b', 'c']);
  assert.deepEqual(result.created.map(item => item.workflowId), ['w-a', 'w-b', 'w-c']);
  assert.deepEqual(result.failed, []);
});

test('generateBatchTopics keeps going after one createTask throws and reports only that topic', async () => {
  const topics = { a: { id: 'a', title: '选题甲' }, b: { id: 'b', title: '选题乙' }, c: { id: 'c', title: '选题丙' } };
  const { stats, deps } = instrumentedBatch(topics, { failFor: ['b'] });
  const result = await generateBatchTopics({ ids: ['a', 'b', 'c'], articleOptions: {}, ...deps });

  assert.equal(stats.maxInFlight, 1, '失败重试也不能并发');
  assert.deepEqual(result.created.map(item => item.topicId), ['a', 'c']);
  assert.deepEqual(result.failed, [{ topicId: 'b', reason: '模型网关限流' }]);
  assert.equal(stats.calls.length, 3);
});

test('generateBatchTopics falls back across the workflowId shapes and skips missing topics', async () => {
  const topics = { a: { id: 'a', title: '选题甲' }, b: { id: 'b', title: '选题乙' } };
  const calls = [];
  const result = await generateBatchTopics({
    ids: ['missing', 'a', 'b'],
    articleOptions: { styleId: 'clean' },
    getTopic: id => topics[id] ?? null,
    // a 走嵌套 workflow.id，b 走扁平 id，两条都要落进 workflowId。
    createTask: async input => { calls.push(input); return input.topicId === 'a' ? { workflow: { id: 'nested-1' } } : { id: 'flat-2' }; },
  });
  assert.deepEqual(result.failed, [{ topicId: 'missing', reason: '选题不存在' }]);
  assert.deepEqual(result.created, [
    { topicId: 'a', workflowId: 'nested-1', title: '选题甲' },
    { topicId: 'b', workflowId: 'flat-2', title: '选题乙' },
  ]);
  // createTask 入参与原路由实现保持一致，选题缺失时根本不会被调用。
  assert.deepEqual(calls.map(call => call.topicId), ['a', 'b']);
  assert.deepEqual(calls[0], { prompt: '围绕「选题甲」生成公众号文章', topicId: 'a', articleOptions: { styleId: 'clean' } });
});

test('repeated generateBatchTopics calls do not leak state into each other', async () => {
  const topics = { a: { id: 'a', title: '选题甲' }, b: { id: 'b', title: '选题乙' } };
  const first = instrumentedBatch(topics, { delay: 5 });
  const firstRun = await generateBatchTopics({ ids: ['a', 'missing'], articleOptions: {}, ...first.deps });
  assert.deepEqual(firstRun.created.map(item => item.topicId), ['a']);
  assert.deepEqual(firstRun.failed, [{ topicId: 'missing', reason: '选题不存在' }]);

  // 第二次调用用全新的受控依赖，结果里不能残留上一次的 created / failed。
  const second = instrumentedBatch(topics, { delay: 5 });
  const secondRun = await generateBatchTopics({ ids: ['b'], articleOptions: {}, ...second.deps });
  assert.deepEqual(secondRun.created.map(item => item.topicId), ['b']);
  assert.deepEqual(secondRun.failed, []);
  assert.equal(second.stats.calls.length, 1);
  assert.equal(first.stats.inFlight, 0);
  assert.equal(second.stats.inFlight, 0);

  // 同一个受控依赖连续调用两次：计数归零，仍然串行。
  const reused = instrumentedBatch(topics, { delay: 5 });
  await generateBatchTopics({ ids: ['a'], articleOptions: {}, ...reused.deps });
  await generateBatchTopics({ ids: ['a', 'b'], articleOptions: {}, ...reused.deps });
  assert.equal(reused.stats.maxInFlight, 1);
  assert.equal(reused.stats.inFlight, 0);
  assert.deepEqual(reused.stats.finished, ['a', 'a', 'b']);
});

// ── 分支补齐：审计 / 上限边界 / 默认参数 / 直接调用的兜底分支 ──────────────

test('每个批量操作都只写一条带动作名的汇总审计', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call, audit }) => {
    const collect = await call('/api/topics/batch', json({ action: 'collect', ids: ['t1', 't2'] }));
    assert.equal(collect.status, 200);
    const ignore = await call('/api/topics/batch', json({ action: 'ignore', ids: ['t1'] }));
    assert.equal(ignore.status, 200);
    const restore = await call('/api/topics/batch', json({ action: 'restore', ids: ['t1'] }));
    assert.equal(restore.status, 200);
    const remove = await call('/api/topics/batch', json({ action: 'delete', ids: ['t3'] }));
    assert.equal(remove.status, 200);

    const events = (await audit()).filter(event => event.action.startsWith('topic.batch_'));
    assert.equal(events.length, 4, '每次批量调用只应写一条审计');
    const byAction = Object.fromEntries(events.map(event => [event.action, event]));
    assert.deepEqual(Object.keys(byAction).sort(), [
      'topic.batch_collect', 'topic.batch_delete', 'topic.batch_ignore', 'topic.batch_restore',
    ]);
    assert.equal(byAction['topic.batch_collect'].detail, '批量收藏 2 个选题');
    assert.equal(byAction['topic.batch_ignore'].detail, '批量忽略 1 个选题');
    assert.equal(byAction['topic.batch_restore'].detail, '批量恢复 1 个选题');
    assert.equal(byAction['topic.batch_delete'].detail, '批量删除 1 个选题');
    for (const event of events) {
      assert.equal(event.targetId, 'batch');
      assert.equal(event.actor, 'workspace-owner');
      assert.equal(typeof event.id, 'string');
      assert.ok(event.id.length > 0);
      assert.ok(Number.isFinite(Date.parse(event.createdAt)));
    }
  });
});

test('批量上限取边界值：200 条可接受，201 条拒绝；生成 10 条可接受，11 条拒绝', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call }) => {
    const max200 = Array.from({ length: 200 }, (_item, index) => `limit-${index}`);
    const accepted = await call('/api/topics/batch', json({ action: 'collect', ids: max200 }));
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.body.updated, []);
    assert.equal(accepted.body.failed.length, 200);
    assert.equal(accepted.body.failed.every(item => item.reason === '选题不存在'), true);

    const over200 = await call('/api/topics/batch', json({ action: 'collect', ids: [...max200, 'limit-extra'] }));
    assert.equal(over200.status, 400);
    assert.equal(over200.body.error, '一次最多处理 200 个选题');

    const max10 = Array.from({ length: 10 }, (_item, index) => `generate-limit-${index}`);
    const ten = await call('/api/topics/batch/generate', json({ ids: max10 }));
    assert.equal(ten.status, 202);
    assert.deepEqual(ten.body.created, []);
    assert.equal(ten.body.failed.length, 10);
    assert.equal((await call('/api/tasks')).body.length, 0, '全部选题不存在时不得创建任务');

    const eleven = await call('/api/topics/batch/generate', json({ ids: [...max10, 'generate-limit-extra'] }));
    assert.equal(eleven.status, 400);
    assert.equal(eleven.body.error, '一次最多处理 10 个选题');
  });
});

test('批量校验的错误文案指向具体规则，且 ids 规则先于 action 规则', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call }) => {
    const tooMany = Array.from({ length: 201 }, (_item, index) => `id-${index}`);
    const cases = [
      [{ action: 'collect', ids: [] }, '请选择要批量操作的选题'],
      [{ action: 'collect', ids: 't1' }, '请选择要批量操作的选题'],
      [{ action: 'collect', ids: [1] }, '选题 ID 无效'],
      [{ action: 'collect', ids: ['  '] }, '选题 ID 无效'],
      [{ action: 'collect', ids: tooMany }, '一次最多处理 200 个选题'],
      [{ action: 'archive', ids: ['t1'] }, '不支持的批量操作'],
      // 未知 action 也先跑 ids 校验，避免把「空选择」报成「不支持的批量操作」。
      [{ action: 'archive', ids: [] }, '请选择要批量操作的选题'],
    ];
    for (const [body, message] of cases) {
      const result = await call('/api/topics/batch', json(body));
      assert.equal(result.status, 400, `应拒绝 ${JSON.stringify(body)}`);
      assert.equal(result.body.error, message, `${JSON.stringify(body)} 的错误文案应指向具体规则`);
    }
  });
});

test('批量生成在未传 articleOptions 时套用默认样式与默认生成器', async () => {
  await withServer({ seedScript: seedTopics }, async ({ call }) => {
    const result = await call('/api/topics/batch/generate', json({ ids: ['t1'] }));
    assert.equal(result.status, 202);
    assert.equal(result.body.created.length, 1);
    assert.deepEqual(result.body.failed, []);

    const tasks = (await call('/api/tasks')).body;
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].kind, 'topic_to_draft');
    assert.equal(tasks[0].topicId, 't1');
    assert.equal(tasks[0].inputSnapshot.topicId, 't1');
    assert.deepEqual(tasks[0].inputSnapshot.articleOptions, {
      styleId: 'clean', generatorId: 'article-structured', enhancerIds: ['article-illustration'], mediaIds: [], allowDrawn: false,
    });
  });
});

test('generateBatchTopics 面对空选择不读取选题也不调用 createTask', async () => {
  let createTaskCalls = 0;
  const result = await generateBatchTopics({
    ids: [],
    articleOptions: {},
    getTopic: () => { throw new Error('空选择不应读取选题'); },
    createTask: async () => { createTaskCalls += 1; },
  });
  assert.deepEqual(result, { created: [], failed: [] });
  assert.equal(createTaskCalls, 0);
});

test('generateBatchTopics 对无消息异常回退到通用原因，对缺失返回值落 null workflowId', async () => {
  const topics = { a: { id: 'a', title: '选题甲' }, b: { id: 'b', title: '选题乙' } };
  const result = await generateBatchTopics({
    ids: ['a', 'b'],
    articleOptions: {},
    getTopic: id => topics[id] ?? null,
    createTask: async input => {
      if (input.topicId === 'a') throw new Error('');
      return undefined;
    },
  });
  assert.deepEqual(result.failed, [{ topicId: 'a', reason: '创建写作任务失败' }]);
  assert.deepEqual(result.created, [{ topicId: 'b', workflowId: null, title: '选题乙' }]);
});
