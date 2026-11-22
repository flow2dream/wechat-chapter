#!/usr/bin/env node
/**
 * API 端到端验证：用真实 server 进程 + 临时 DATA_DIR + 随机端口跑一遍主链路。
 *
 * 外部依赖边界（不联网）：
 * - 模型服务：通过既有环境变量 MODEL_BASE_URL / MODEL_API_KEY / MODEL_NAME 注入本机假模型
 *   （OpenAI 兼容 /chat/completions，返回普通 JSON —— model-stream 支持非 SSE 响应）。
 * - 公众号接口：WECHAT_APP_ID/SECRET 保持为空，走「未配置」分支；发布链路必须明确失败，
 *   绝不伪造成功。真实公众号 API 不在本脚本覆盖范围（见 docs/verification-2026-11-07.md）。
 * - RSS 订阅源：本机假 RSS 服务，验证 topic-rss 插件的真实抓取 → 选题落库路径。
 * - 调度器：SCHEDULER_DISABLED=1 固定为关闭态，保证断言可重复；调度器的行为由
 *   server/scheduler.test.js 与 server/platform-api.test.js 覆盖。
 *
 * 用法：node scripts/e2e-api.mjs [--verbose]
 * 退出码：任一断言失败 → 1；全部通过 → 0。
 */
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const verbose = process.argv.includes('--verbose');

const results = [];
function record(name, status, detail = '') {
  results.push({ name, status, detail });
  if (status === 'passed') console.log(`PASS ${name}`);
  else console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
}
async function check(name, work) {
  try {
    await work();
    record(name, 'passed');
  } catch (error) {
    // 断言失败信息可能多行：压成单行再截断，既能定位又不刷屏。
    record(name, 'failed', String(error?.message ?? error).replace(/\s*\n\s*/g, ' | ').slice(0, 300));
  }
}
const pause = ms => new Promise(done => setTimeout(done, ms));

// ── 假服务：模型 ────────────────────────────────────────────────────────────
function startFakeModel() {
  const requests = [];
  // 每次选题请求换一个标题：批量用例要建 3 个选题，标题重复会被选题生成链路去重。
  let topicSequence = 0;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      // 假图片生成服务：返回一张本机可用的 PNG，验证配图插件确实会插图。
      if (String(request.url).endsWith('/images/generations')) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=' }] }));
        return;
      }
      // 模型列表接口：供设置页「获取可用模型」使用。
      if (String(request.url).endsWith('/models')) {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'e2e-model-a' }, { id: 'e2e-model-b' }, { id: 'e2e-model-a' }] }));
        return;
      }
      let payload = {};
      try { payload = JSON.parse(body || '{}'); } catch { /* 非 JSON 请求体直接忽略 */ }
      const system = payload.messages?.[0]?.content ?? '';
      requests.push({ path: request.url, system: system.slice(0, 40) });
      let output;
      if (system.includes('选题编辑')) {
        topicSequence += 1;
        output = {
          topics: [{
            title: `RSS 延伸：把订阅信息整理成选题 #${topicSequence}`,
            category: '内容创作', summary: '从订阅条目出发，整理出可执行的内容方向。', angle: '先列出条目，再收敛成一个可写的角度。',
            tags: ['RSS', '选题'], score: 88, reasoningSummary: '依据订阅条目一与账号定位。',
            hotspotIds: ['rss-1'], articleIds: ['rss-1'], verificationNotes: '订阅内容本身未核实，发布前需确认。',
          }],
        };
      } else if (system.includes('outline 字符串数组')) {
        output = { outline: ['从订阅问题开始', '给出可执行步骤'], imageBriefs: [], reasoningSummary: '先场景后方法。' };
      } else if (system.includes('微信公众号编辑')) {
        output = { title: '端到端验证文章', digest: '端到端验证摘要', content: '## 从问题开始\n\n这一段用于端到端验证。', reasoningSummary: '按背景与实践组织。' };
      } else {
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'unexpected prompt' } }));
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }));
    });
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, requests, base: `http://127.0.0.1:${server.address().port}` })));
}

// ── 假服务：RSS 订阅源 ──────────────────────────────────────────────────────
const RSS_FEED = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>端到端测试源</title><link>https://example.com/</link>
  <item><title>订阅条目一</title><link>https://example.com/posts/1</link><pubDate>Mon, 02 Nov 2026 01:00:00 GMT</pubDate><description>条目一的摘要。</description></item>
  <item><title>订阅条目二</title><link>https://example.com/posts/2</link><pubDate>Tue, 03 Nov 2026 01:00:00 GMT</pubDate><description>条目二的摘要。</description></item>
</channel></rss>`;

function startFakeFeed() {
  const server = http.createServer((request, response) => {
    if (request.url === '/feed.xml') {
      response.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
      response.end(RSS_FEED);
      return;
    }
    response.writeHead(404).end();
  });
  return new Promise(done => server.listen(0, '127.0.0.1', () => done({ server, url: `http://127.0.0.1:${server.address().port}/feed.xml` })));
}

async function freePort() {
  const probe = http.createServer();
  await new Promise(done => probe.listen(0, '127.0.0.1', done));
  const port = probe.address().port;
  await new Promise(done => probe.close(done));
  return port;
}

// ── 真实服务进程 ────────────────────────────────────────────────────────────
async function startServer({ env = {} } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'gaoxu-e2e-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      WECHAT_APP_ID: '',
      WECHAT_APP_SECRET: '',
      WECHAT_THUMB_MEDIA_ID: '',
      MODEL_BASE_URL: '',
      MODEL_API_KEY: '',
      MODEL_NAME: '',
      SCHEDULER_DISABLED: '1',
      ILLUSTRATION_SEARCH_DISABLED: '1',
      ILLUSTRATION_QUERY_MODEL_DISABLED: '1',
      ILLUSTRATION_ALLOW_DRAWN: '1',
      ILLUSTRATION_REAL_PHOTO_DISABLED: '1',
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
    // 二进制响应（SQLite 备份）必须按字节读，按文本解码会把内容改坏。
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString('utf8');
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body, headers: response.headers, bytes };
  };
  const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  for (let index = 0; index < 120; index += 1) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* 仍在启动 */ }
    await pause(100);
  }
  return {
    dataDir, port, base, call, json,
    logs: () => logs,
    async stop() {
      child.kill();
      await new Promise(done => { child.once('exit', done); setTimeout(done, 3000); });
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function waitForTask(call, id, predicate, { attempts = 150, delay = 100 } = {}) {
  let workflow = null;
  for (let index = 0; index < attempts; index += 1) {
    workflow = (await call(`/api/tasks/${id}`)).body;
    if (predicate(workflow)) return workflow;
    await pause(delay);
  }
  return workflow;
}

async function waitForResearch(call, runId, { attempts = 150, delay = 100 } = {}) {
  let run = null;
  for (let index = 0; index < attempts; index += 1) {
    const runs = (await call('/api/topics/research')).body;
    run = Array.isArray(runs) ? runs.find(item => item.id === runId) : null;
    if (run && run.status !== 'running') return run;
    await pause(delay);
  }
  return run;
}

const backupTempDirs = () => readdirSync(tmpdir()).filter(name => name.startsWith('gaoxu-backup-'));

// ════════════════════════════════════════════════════════════════════════════
let server = null;
let model = null;
let feed = null;
try {
  model = await startFakeModel();
  feed = await startFakeFeed();
  server = await startServer({
    env: {
      MODEL_BASE_URL: model.base,
      MODEL_API_KEY: 'e2e-test-key',
      MODEL_NAME: 'e2e-fixture-model',
      IMAGE_BASE_URL: model.base,
      IMAGE_API_KEY: 'e2e-image-key',
      IMAGE_MODEL: 'e2e-image-fixture',
    },
  });
  const { call, json } = server;
  console.log(`# e2e-api: ${server.base}（临时数据目录 ${server.dataDir}，假模型 ${model.base}）`);

  // ── 1. health ────────────────────────────────────────────────────────────
  await check('GET /api/health 返回 ok', async () => {
    const health = await call('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.service, 'publisher-api');
    // 版本必须暴露：安装包与运行进程不一致时，界面和接口能一眼看出来。
    assert.match(String(health.body.version ?? ''), /^\d+\.\d+\.\d+$/);
    assert.ok(Number.isFinite(Date.parse(health.body.time)));
  });

  await check('GET /api/overview 报告模型已注入、公众号未配置', async () => {
    const overview = await call('/api/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.body.model.configured, true);
    assert.equal(overview.body.account.connected, false);
    assert.equal(overview.body.plugins.length > 0, true);
  });

  await check('GET /api/logs 记录运行日志，POST /api/model/models 列出可用模型', async () => {
    const listed = await call('/api/model/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.body.models, ['e2e-model-a', 'e2e-model-b'], '模型列表需去重并去掉空项');
    const logs = await call('/api/logs?limit=50');
    assert.equal(logs.status, 200);
    assert.ok(logs.body.items.length > 0, '应已记录接口调用日志');
    assert.ok(logs.body.items.every(item => ['info', 'warn', 'error'].includes(item.level)));
    const errors = await call('/api/logs?level=error');
    assert.ok(errors.body.items.every(item => item.level === 'error'));
    const cleared = await call('/api/logs', { method: 'DELETE' });
    assert.equal(cleared.body.ok, true);
    assert.equal((await call('/api/logs')).body.items.length, 0, '清空后不应残留日志');
  });

  await check('POST /api/media/import-url 校验外部图片地址，不写入非法素材', async () => {
    const empty = await call('/api/media/import-url', json({ url: '' }));
    assert.equal(empty.status, 400);
    assert.match(empty.body.error, /图片地址/);
    const httpUrl = await call('/api/media/import-url', json({ url: 'http://example.com/a.png' }));
    assert.equal(httpUrl.status, 400);
    assert.match(httpUrl.body.error, /https/);
    const local = await call('/api/media/import-url', json({ url: 'https://127.0.0.1/a.png' }));
    assert.equal(local.status, 400);
    assert.match(local.body.error, /本机或内网/);
  });

  // ── 2. 新建选题（经 RSS 插件真实抓取 → 引用校验 → 落库）─────────────────
  let createdTopicId = '';
  await check('PUT /api/settings/rss 写入订阅源并可读回', async () => {
    const saved = await call('/api/settings/rss', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: [feed.url, feed.url, 'http://second.example.com/feed'] }) });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.feeds, [feed.url, 'http://second.example.com/feed']);
    const read = await call('/api/settings/rss');
    assert.deepEqual(read.body.feeds, saved.body.feeds);
  });

  await check('POST /api/topics/discover 用 RSS 插件生成并落库选题', async () => {
    const started = await call('/api/topics/discover', json({ pluginId: 'topic-rss', start: '2026-11-01', end: '2026-11-05' }));
    assert.equal(started.status, 202);
    assert.ok(started.body.run?.id);
    const run = await waitForResearch(call, started.body.run.id);
    assert.equal(run.status, 'succeeded', `选题研究失败：${run?.error ?? '未知'}`);
    assert.ok(run.hotspots.length >= 2, 'RSS 条目应作为热点证据入库');
    assert.equal(run.warnings.some(text => text.includes('second.example.com')), true, '不可达订阅源需记录警告');
    assert.equal(run.topicIds.length, 1);
    assert.equal(run.modelAttempts?.length, 1, '每次模型调用必须落库');
    assert.equal(run.modelAttempts[0].ok, true);
    assert.ok(Number.isFinite(run.modelAttempts[0].durationMs));
    assert.ok((run.modelAttempts[0].modelOutput ?? '').includes('RSS 延伸'), '模型原始返回需落库');
    createdTopicId = run.topicIds[0];
    const topics = await call('/api/topics');
    const topic = topics.body.find(item => item.id === createdTopicId);
    assert.ok(topic, '选题必须写入选题库');
    assert.ok(topic.title.trim().length > 0, '生成标题不能为空');
    assert.ok(topic.title.length <= 100, '生成标题不超过 100 字');
    assert.equal(topic.title.includes('undefined'), false);
    assert.ok(Array.isArray(topic.evidence?.hotspots) && topic.evidence.hotspots.length > 0, '选题需保留热点引用');
    assert.ok(Array.isArray(topic.evidence?.articles) && topic.evidence.articles.length > 0, '选题需保留阅读样本引用');
    assert.match(topic.sources[0].label, /^RSS · /);
    assert.equal(model.requests.some(item => item.system.length > 0), true);
  });

  // ── 3. 新建文章 + 4. 更新文章 ────────────────────────────────────────────
  let createdArticleId = '';
  await check('POST /api/articles 新建草稿文章', async () => {
    const created = await call('/api/articles', json({ title: '端到端文章', author: '验证员', digest: '初始摘要', content: '## 初始\n\n初始正文。' }));
    assert.equal(created.status, 201);
    assert.equal(created.body.status, '草稿');
    assert.equal(created.body.title, '端到端文章');
    createdArticleId = created.body.id;
    assert.ok(createdArticleId);
  });

  await check('PUT /api/articles/:id 只更新白名单字段', async () => {
    const updated = await call(`/api/articles/${createdArticleId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '端到端文章（已更新）', content: '## 更新\n\n更新后的正文。', cover: 'cover-media-e2e', status: '待审核', id: 'hijack-id', createdAt: '1999-01-01T00:00:00.000Z' }) });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.title, '端到端文章（已更新）');
    assert.equal(updated.body.cover, 'cover-media-e2e');
    assert.equal(updated.body.status, '待审核');
    assert.equal(updated.body.id, createdArticleId, 'id 不可被请求体覆盖');
    assert.notEqual(updated.body.createdAt, '1999-01-01T00:00:00.000Z');
    const missing = await call('/api/articles/not-exist', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'x' }) });
    assert.equal(missing.status, 404);
    assert.match(missing.body.error, /文章不存在/);
  });

  // ── 5. 分页查询 ──────────────────────────────────────────────────────────
  await check('GET /api/articles/page 分页/过滤/计数正确且数组接口保持不变', async () => {
    for (let index = 0; index < 4; index += 1) {
      await call('/api/articles', json({ title: `分页文章 ${index}`, author: '验证员', digest: '摘要', content: '正文' }));
    }
    const all = await call('/api/articles');
    assert.ok(Array.isArray(all.body), '既有数组接口必须保持原样');
    const total = all.body.length;

    const first = await call('/api/articles/page?limit=2&offset=0');
    assert.equal(first.status, 200);
    assert.equal(first.body.total, total);
    assert.equal(first.body.limit, 2);
    assert.equal(first.body.offset, 0);
    assert.equal(first.body.items.length, 2);
    assert.equal('content' in first.body.items[0], false, '分页结果不得携带正文');

    const second = await call('/api/articles/page?limit=2&offset=2');
    assert.equal(second.body.items.length, 2);
    const ids = new Set([...first.body.items, ...second.body.items].map(item => item.id));
    assert.equal(ids.size, 4, '分页不得重复返回同一条记录');

    const byStatus = await call('/api/articles/page?status=待审核');
    assert.equal(byStatus.body.total, 1);
    assert.equal(byStatus.body.items[0].id, createdArticleId);

    const byQuery = await call('/api/articles/page?q=已更新');
    assert.equal(byQuery.body.total, 1);

    const clamped = await call('/api/articles/page?limit=9999&offset=-3');
    assert.equal(clamped.body.limit, 100);
    assert.equal(clamped.body.offset, 0);

    const empty = await call('/api/articles/page?q=完全不存在的关键词');
    assert.deepEqual(empty.body, { items: [], total: 0, limit: 20, offset: 0 });
  });

  await check('GET /api/articles/summary 只返回列表元数据并统计各状态数量', async () => {
    const summary = await call('/api/articles/summary');
    assert.equal(summary.status, 200);
    assert.ok(Array.isArray(summary.body.items));
    assert.equal(summary.body.items.length, (await call('/api/articles')).body.length);
    const item = summary.body.items.find(entry => entry.id === createdArticleId);
    assert.ok(item, '摘要必须包含刚更新的文章');
    assert.equal(item.status, '待审核');
    assert.equal(item.contentLength, '## 更新\n\n更新后的正文。'.length);
    assert.equal('content' in item, false, '摘要不得携带正文');
    const statusCount = summary.body.statuses.find(entry => entry.status === '待审核');
    assert.equal(statusCount.count, 1);
  });

  await check('PUT /api/articles/:id 拒绝非法状态与超长正文', async () => {
    const badStatus = await call(`/api/articles/${createdArticleId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: '审核中' }) });
    assert.equal(badStatus.status, 400);
    assert.match(badStatus.body.error, /文章状态无效/);
    const longContent = await call(`/api/articles/${createdArticleId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'x'.repeat(100_001) }) });
    assert.equal(longContent.status, 400);
    assert.match(longContent.body.error, /正文超过/);
    const unchanged = await call(`/api/articles/${createdArticleId}`);
    assert.equal(unchanged.body.status, '待审核');
    assert.equal(unchanged.body.content, '## 更新\n\n更新后的正文。');
  });

  await check('GET /api/tasks/summary 返回任务元数据且不含执行步骤', async () => {
    const summary = await call('/api/tasks/summary');
    assert.equal(summary.status, 200);
    assert.ok(Array.isArray(summary.body.items));
    assert.equal(summary.body.items.length, (await call('/api/tasks')).body.length);
    assert.equal('steps' in (summary.body.items[0] ?? {}), false, '任务摘要不得携带执行步骤');
    assert.equal('inputSnapshot' in (summary.body.items[0] ?? {}), false, '任务摘要不得携带输入快照');
    assert.equal(typeof summary.body.awaitingApproval, 'number');
  });

  // ── 6. 导出 JSON ─────────────────────────────────────────────────────────
  await check('GET /api/export 下载完整 JSON 备份包', async () => {
    const exported = await call('/api/export');
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type'), /application\/json/);
    assert.match(exported.headers.get('content-disposition'), /^attachment; filename="gaoxu-export-\d{4}-\d{2}-\d{2}\.json"$/);
    assert.deepEqual(Object.keys(exported.body).sort(), ['articles', 'exportedAt', 'settings', 'topicResearch', 'topics', 'version', 'wechatContents', 'workflows']);
    assert.equal(exported.body.version, '1');
    assert.equal(exported.body.articles.some(item => item.id === createdArticleId), true);
    assert.equal(exported.body.topics.some(item => item.id === createdTopicId), true);
    assert.equal(exported.body.settings['rss.feeds'].length, 2);
  });

  // ── 7. 备份 SQLite ───────────────────────────────────────────────────────
  await check('GET /api/backup 下载可读 SQLite 副本且清理临时目录', async () => {
    const before = backupTempDirs();
    const backup = await call('/api/backup');
    assert.equal(backup.status, 200);
    assert.equal(backup.headers.get('content-type'), 'application/octet-stream');
    assert.match(backup.headers.get('content-disposition'), /^attachment; filename="gaoxu-backup-\d{4}-\d{2}-\d{2}\.sqlite"$/);
    assert.equal(backup.bytes.subarray(0, 15).toString('latin1'), 'SQLite format 3');
    assert.equal(Number(backup.headers.get('content-length')), backup.bytes.length);
    await pause(150);
    assert.deepEqual(backupTempDirs(), before, '响应结束后必须删除临时副本目录');
  });

  // ── 8. 创建任务（注入假模型 → 真实生成；公众号未配置必须明确失败）────────
  let taskId = '';
  await check('POST /api/tasks 生成文章并把公众号未配置如实落在步骤里', async () => {
    const task = await call('/api/tasks', json({ prompt: '写一篇关于内容工作流的文章', articleOptions: { styleId: 'clean', generatorId: 'article-structured', enhancerIds: [], mediaIds: [], illustration: false } }));
    assert.equal(task.status, 202);
    taskId = task.body.workflow.id;
    const workflow = await waitForTask(call, taskId, item => ['draft_ready', 'failed', 'awaiting_approval', 'succeeded'].includes(item?.status));
    assert.equal(workflow.status, 'draft_ready', `任务状态异常：${workflow.status}；步骤：${JSON.stringify(workflow.steps?.slice(-2))}`);
    assert.equal(workflow.publication, null, '公众号未配置时不得伪造草稿');
    const draftStep = workflow.steps.find(step => step.name === '创建公众号草稿');
    assert.ok(draftStep, '必须有「创建公众号草稿」步骤');
    assert.equal(draftStep.status, 'waiting');
    assert.match(draftStep.detail, /公众号接口未配置/);
    assert.ok(workflow.result?.articleId);
    const illustrationStep = workflow.steps.find(step => step.name === '配图检查');
    assert.ok(illustrationStep, '任务需记录配图检查结果');
    assert.match(illustrationStep.detail, /本次未生成配图：未启用配图插件/);
    assert.equal(illustrationStep.output.imageCount, 0);
    const article = await call(`/api/articles/${workflow.result.articleId}`);
    assert.equal(article.status, 200);
    assert.equal(article.body.title, '端到端验证文章');
    // 任务列表摘要：有提示词和状态，但没有执行步骤和输入快照。
    const taskSummary = await call('/api/tasks/summary');
    assert.equal(taskSummary.status, 200);
    const summaryItem = taskSummary.body.items.find(item => item.id === taskId);
    assert.ok(summaryItem, '任务摘要必须包含刚创建的任务');
    assert.equal(summaryItem.prompt, '写一篇关于内容工作流的文章');
    assert.equal(summaryItem.status, 'draft_ready');
    assert.ok(Number.isFinite(summaryItem.stepCount));
    assert.equal('steps' in summaryItem, false, '任务摘要不得携带执行步骤');
    assert.equal('inputSnapshot' in summaryItem, false, '任务摘要不得携带输入快照');
  });

  // ── 8b. 未配置模型时必须明确失败（不伪造成功）───────────────────────────
  await check('未配置模型时创建任务明确失败并说明原因', async () => {
    const bare = await startServer();
    try {
      const task = await bare.call('/api/tasks', bare.json({ prompt: '没有模型也要跑一次' }));
      assert.equal(task.status, 202);
      const workflow = await waitForTask(bare.call, task.body.workflow.id, item => item?.status === 'failed');
      assert.equal(workflow.status, 'failed');
      const last = workflow.steps.at(-1);
      assert.equal(last.name, '任务失败');
      assert.match(last.detail, /尚未配置模型服务/);
      assert.equal(workflow.result, null);
      assert.equal(workflow.publication, null);
      const articles = await bare.call('/api/articles');
      assert.equal(articles.body.length, 0, '失败任务不得产出文章');
    } finally {
      await bare.stop();
    }
  });

  await check('启用 AI 配图后文章确实包含图片素材', async () => {
    const options = { styleId: 'clean', generatorId: 'article-structured', enhancerIds: ['article-imagegen'], mediaIds: [] };
    const task = await call('/api/tasks', json({ prompt: '写一篇带配图的文章', articleOptions: options }));
    assert.equal(task.status, 202);
    const workflow = await waitForTask(call, task.body.workflow.id, item => ['draft_ready', 'failed', 'awaiting_approval', 'succeeded'].includes(item?.status));
    assert.equal(workflow.status, 'draft_ready', `配图任务失败：${JSON.stringify(workflow.steps?.slice(-3))}`);
    const article = (await call(`/api/articles/${workflow.result.articleId}`)).body;
    assert.match(article.content, /!\[[^\]]*\]\(\/api\/media\//, '正文应插入本地图片');
    assert.equal(article.media?.length, 1, '素材数组应含生成的插图');
    const step = workflow.steps.find(item => item.name === '配图检查');
    assert.ok(step && step.output.imageCount === 1, '配图检查应统计到 1 张图');
    assert.match(step.detail, /正文含 1 张配图/);
  });

  await check('默认生成文章时自动配图（在线检索不可用则回落到图片服务）', async () => {
    const task = await call('/api/tasks', json({ prompt: '写一篇默认带配图的文章', articleOptions: { styleId: 'clean' } }));
    assert.equal(task.status, 202);
    const workflow = await waitForTask(call, task.body.workflow.id, item => ['draft_ready', 'failed', 'awaiting_approval', 'succeeded'].includes(item?.status));
    assert.equal(workflow.status, 'draft_ready', `默认配图任务失败：${JSON.stringify(workflow.steps?.slice(-3))}`);
    assert.ok(workflow.inputSnapshot.articleOptions.enhancerIds.includes('article-illustration'), '默认选项需落在任务快照里');
    const generated = (await call(`/api/articles/${workflow.result.articleId}`)).body;
    assert.match(generated.content, /!\[[^\]]*\]\(\/api\/media\//, '默认生成的文章应含图片');
    assert.ok(generated.media?.length >= 2, '公众号文章应有多张配图');
    assert.equal(new Set(generated.media.map(item => item.id)).size, generated.media.length, '同一篇文章不得重复用图');
    assert.equal(new Set(generated.media.map(item => item.illustrationKey)).size, generated.media.length, '配图键必须互不相同');
    assert.ok(generated.illustrationReport?.length >= 2, '需记录每个检索词与图片来源');
    const step = workflow.steps.find(item => item.name === '配图检查');
    assert.ok(step && step.output.imageCount >= 2, '配图检查应统计到多张图片');
    const searchStep = workflow.steps.find(item => item.name === '检索高相关配图');
    assert.ok(searchStep, '需留下配图检索步骤');
    assert.ok(Array.isArray(searchStep.output?.illustrationReport), '检索步骤需保留配图报告');
    assert.ok(Array.isArray(searchStep.output?.webPages), '检索步骤需保留候选网页');
    assert.ok(Array.isArray(searchStep.output?.searchPages), '检索步骤需保留搜索页');
    assert.match(searchStep.detail, /规划 \d+ 个配图位/);
    assert.ok(Array.isArray(generated.webPages) && Array.isArray(generated.searchPages), '文章需携带候选网页与搜索页');
  });

  // ── 9. 审批非法状态 → 400/409 ────────────────────────────────────────────
  await check('审批/排期在非法状态下返回 400 或 409', async () => {
    const invalid = await call(`/api/tasks/${taskId}/approval`, json({ decision: 'approve', scheduledAt: '不是时间' }));
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.error, /定时发布时间格式无效/);

    const past = await call(`/api/tasks/${taskId}/approval`, json({ decision: 'approve', scheduledAt: '2020-01-01T00:00:00.000Z' }));
    assert.equal(past.status, 409, '非待审批状态的任务不能被审批（过去时间走立即发布路径）');
    assert.match(past.body.error, /待审批/);

    const future = await call(`/api/tasks/${taskId}/approval`, json({ decision: 'approve', scheduledAt: new Date(Date.now() + 6 * 3600_000).toISOString() }));
    assert.equal(future.status, 409);
    assert.match(future.body.error, /待审批/);

    const cancel = await call(`/api/tasks/${taskId}/schedule/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(cancel.status, 400);
    assert.match(cancel.body.error, /只有已排期/);

    const missing = await call('/api/tasks/does-not-exist/approval', json({ decision: 'approve' }));
    assert.equal(missing.status, 409);
    assert.match(missing.body.error, /待审批/);
  });

  // ── 10. RSS 设置读写（含校验失败不落库）─────────────────────────────────
  await check('RSS 设置：非法地址被拒绝且不覆盖已有配置', async () => {
    const bad = await call('/api/settings/rss', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: ['ftp://example.com/feed'] }) });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /http/);
    const current = await call('/api/settings/rss');
    assert.equal(current.body.feeds.length, 2, '校验失败不得写入');

    const tooMany = await call('/api/settings/rss', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: Array.from({ length: 21 }, (_item, index) => `https://f${index}.example.com/rss`) }) });
    assert.equal(tooMany.status, 400);
    assert.match(tooMany.body.error, /最多 20/);

    const cleared = await call('/api/settings/rss', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: [] }) });
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.body.feeds, []);
  });

  // ── 11. 调度器状态 ───────────────────────────────────────────────────────
  await check('GET /api/scheduler 返回结构化状态', async () => {
    const scheduler = await call('/api/scheduler');
    assert.equal(scheduler.status, 200);
    assert.deepEqual(Object.keys(scheduler.body).sort(), ['lastTickAt', 'nextDueAt', 'running']);
    assert.equal(scheduler.body.running, false, 'SCHEDULER_DISABLED=1 时必须关闭');
    assert.equal(scheduler.body.lastTickAt, null);
    assert.equal(scheduler.body.nextDueAt, null);
  });

  // ── 11.5 导出 / AI 痕迹 / 热点趋势 / 字幕导入 ─────────────────────────────
  await check('GET /api/export/platforms 返回三个平台目标且字段完整', async () => {
    const platforms = await call('/api/export/platforms');
    assert.equal(platforms.status, 200);
    const ids = platforms.body.platforms.map(item => item.id);
    assert.deepEqual(ids.sort(), ['toutiao', 'xiaohongshu', 'zhihu']);
    for (const item of platforms.body.platforms) {
      assert.equal(typeof item.name, 'string');
      assert.ok(item.titleLimit > 0 && item.bodyLimit > 0);
    }
  });

  await check('公众号粘贴 HTML：内联样式、无 style 标签、外链图片明确拒绝', async () => {
    const ok = await call(`/api/articles/${createdArticleId}/export/wechat-html`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.match(ok.body.html, /<section[^>]*style="/);
    assert.doesNotMatch(ok.body.html, /<style[\s>]/);
    assert.equal(ok.body.integrity.ok, true);

    // 外链图片：200 + ok:false，不抛 500，前端据 problems 展示原因
    const withExternal = await call(`/api/articles/${createdArticleId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '## 图\n\n![x](https://cdn.example.com/a.png)' }) });
    assert.equal(withExternal.status, 200);
    const blocked = await call(`/api/articles/${createdArticleId}/export/wechat-html`);
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.ok, false);
    assert.equal(blocked.body.html, null);
    assert.ok(blocked.body.integrity.problems.some(item => item.level === 'error' && /外链图片/.test(item.message)));
    // 恢复正文，后续用例依赖原内容
    await call(`/api/articles/${createdArticleId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '## 更新\n\n更新后的正文。' }) });
  });

  await check('Markdown 导出带元数据头且文件名安全', async () => {
    const exported = await call(`/api/articles/${createdArticleId}/export/markdown`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type'), /text\/markdown/);
    assert.match(exported.body, /^# 端到端文章（已更新）/);
    assert.match(exported.body, /- 作者：验证员/);
    assert.ok(exported.body.includes('## 更新'));
    assert.equal(exported.status, 200);
  });

  await check('多平台文案适配：小红书压缩标题与正文，未知平台 400', async () => {
    const xhs = await call(`/api/articles/${createdArticleId}/export/platform?platform=xiaohongshu`);
    assert.equal(xhs.status, 200);
    assert.equal(xhs.body.platform, 'xiaohongshu');
    assert.ok(xhs.body.title.length <= 20);
    assert.ok(xhs.body.length <= 1000);
    assert.equal(typeof xhs.body.note, 'string');

    const toutiao = await call(`/api/articles/${createdArticleId}/export/platform?platform=toutiao`);
    assert.equal(toutiao.status, 200);
    assert.ok(toutiao.body.title.length <= 30);

    const bad = await call(`/api/articles/${createdArticleId}/export/platform?platform=weibo`);
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /不支持的平台/);
  });

  await check('POST /api/articles/:id/ai-trace 返回评分、命中与 checks', async () => {
    const clean = await call(`/api/articles/${createdArticleId}/ai-trace`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(clean.status, 200);
    assert.equal(clean.body.level, 'low');
    assert.equal(clean.body.score, 0);
    assert.ok(Array.isArray(clean.body.checks) && clean.body.checks.length >= 1);
    assert.equal(clean.body.checks.every(item => ['passed', 'warning', 'failed'].includes(item.status)), true);

    // 传入未保存的正文时按传入内容检测（编辑器即时检测路径）
    const aiLike = await call(`/api/articles/${createdArticleId}/ai-trace`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '在当今快速变化的时代，人工智能正在深刻改变我们的生活方式。\n\n首先，它提升了效率。其次，它改变了协作。最后，它重塑了人机关系。\n\n然而，值得注意的是，这种变革不是技术层面的，而是认知层面的革命。\n\n总而言之，未来，让我们拭目以待。' }) });
    assert.equal(aiLike.status, 200);
    assert.equal(aiLike.body.level, 'high');
    assert.ok(aiLike.body.hits.length >= 2);
    assert.ok(aiLike.body.hits.every(item => typeof item.excerpt === 'string'));

    const missing = await call('/api/articles/not-exist/ai-trace', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(missing.status, 404);
  });

  await check('GET /api/hots/trends 结构契约：快照/对比/说明字段齐备', async () => {
    // 前面的 RSS 选题研究已经写入快照，这里断言契约而不是「空库」。
    const trends = await call('/api/hots/trends');
    assert.equal(trends.status, 200);
    assert.ok(Array.isArray(trends.body.snapshots));
    assert.equal(typeof trends.body.note, 'string');
    assert.ok('latest' in trends.body && 'previous' in trends.body && 'groups' in trends.body);
    if (trends.body.snapshots.length) {
      const snapshot = trends.body.snapshots[0];
      assert.ok(Array.isArray(snapshot.hotspots) && snapshot.hotspots.length > 0);
      assert.equal(typeof snapshot.capturedAt, 'string');
      // RSS 条目没有名次：必须保持 null，不能被 Number(null) 变成第 0 名。
      const rss = snapshot.hotspots.filter(item => item.platform === 'RSS');
      assert.ok(rss.every(item => item.rank === null), 'RSS 条目的名次必须为 null');
    }
    // 快照不足两份时给出可执行的下一步说明
    if (trends.body.snapshots.length < 2) {
      assert.equal(trends.body.groups, null);
      assert.match(trends.body.note, /再生成一次|还没有热点快照/);
    }
  });

  await check('POST /api/import/transcript 字幕转草稿并按标点分段', async () => {
    const srt = '1\n00:00:01,000 --> 00:00:04,200\n今天聊聊启动性能优化\n\n2\n00:00:05,000 --> 00:00:09,000\n我们的冷启动从三秒二降到一秒一\n\n3\n00:00:12,000 --> 00:00:16,000\n关键是把图标字体库改成按需加载';
    const imported = await call('/api/import/transcript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: srt }) });
    assert.equal(imported.status, 201);
    assert.equal(imported.body.import.kind, 'subtitle');
    assert.equal(imported.body.article.status, '草稿');
    assert.match(imported.body.article.title, /口述整理/);
    assert.match(imported.body.article.content, /来源：字幕导入/);
    // 合并的字幕之间补了标点，句子不粘连
    assert.match(imported.body.article.content, /性能优化。我们的冷启动/);
    const saved = await call(`/api/articles/${imported.body.article.id}`);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.title, imported.body.article.title);
    // 清理，避免影响后续文章计数断言
    await call(`/api/articles/${imported.body.article.id}`, { method: 'DELETE' });

    const empty = await call('/api/import/transcript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: '  ' }) });
    assert.equal(empty.status, 400);
    assert.match(empty.body.error, /请粘贴/);

    const badCues = await call('/api/import/transcript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'a --> b\nnot a cue' }) });
    assert.equal(badCues.status, 400);
    assert.match(badCues.body.error, /时间轴/);
  });

  await check('AI 痕迹检测插件已注册为内置 analyzer', async () => {
    const plugins = await call('/api/plugins');
    const trace = plugins.body.find(item => item.manifest.id === 'ai-trace-check');
    assert.ok(trace, '需注册 ai-trace-check 插件');
    assert.equal(trace.manifest.type, 'analyzer');
    assert.equal(trace.manifest.capabilities.includes('content.validate'), true);
    assert.equal(trace.enabled, true);
  });

  // ── 12. 删除文章 / 删除选题 ──────────────────────────────────────────────
  await check('DELETE /api/articles/:id 删除并写审计', async () => {
    const removed = await call(`/api/articles/${createdArticleId}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { ok: true });
    const gone = await call(`/api/articles/${createdArticleId}`);
    assert.equal(gone.status, 404);
    const again = await call(`/api/articles/${createdArticleId}`, { method: 'DELETE' });
    assert.equal(again.status, 404);
    const audit = await call('/api/audit');
    assert.equal(audit.body.some(item => item.action === 'article.deleted' && item.targetId === createdArticleId), true);
  });

  await check('DELETE /api/topics/:id 删除并写审计', async () => {
    const removed = await call(`/api/topics/${createdTopicId}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { ok: true });
    const topics = await call('/api/topics');
    assert.equal(topics.body.some(item => item.id === createdTopicId), false);
    const again = await call(`/api/topics/${createdTopicId}`, { method: 'DELETE' });
    assert.equal(again.status, 404);
    assert.match(again.body.error, /选题不存在/);
    const audit = await call('/api/audit');
    assert.equal(audit.body.some(item => item.action === 'topic.deleted' && item.targetId === createdTopicId), true);
  });

  // ── 13. 公众号未配置相关的边界（不得伪造成功）────────────────────────────
  await check('公众号未配置时草稿/封面接口明确拒绝', async () => {
    const drafts = await call('/api/wechat/drafts');
    assert.equal(drafts.status, 200);
    assert.equal(drafts.body.configured, false);
    assert.deepEqual(drafts.body.items, []);

    const covers = await call('/api/wechat/covers');
    assert.deepEqual(covers.body, { items: [] });

    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
    const cover = await fetch(`${server.base}/api/wechat/cover?name=e2e`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
    assert.equal(cover.status, 400);
    assert.match((await cover.json()).error, /公众号接口未配置/);

    const remove = await call('/api/wechat/drafts/any-media-id', { method: 'DELETE' });
    assert.equal(remove.status, 400);
    assert.match(remove.body.error, /公众号接口未配置/);
  });

  await check('reconcile 在不可核对状态返回 400', async () => {
    const reconcile = await call(`/api/tasks/${taskId}/reconcile`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(reconcile.status, 400);
    assert.match(reconcile.body.error, /draft_ready/);
    const missing = await call('/api/tasks/does-not-exist/reconcile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(missing.status, 404);
  });

  await check('静态前端与未知 API 路径互不干扰', async () => {
    const unknownApi = await call('/api/no-such-endpoint');
    assert.equal(unknownApi.status, 404);
    const page = await call('/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
  });

  // ── 14. 批量选题：状态变更 / 部分失败 / 校验 / 删除 ─────────────────────
  // 走真实 RSS 插件建 3 个选题（标题由假模型递增，避免被标题去重拦下）。
  const batchIds = [];
  const batchTopicMap = async () => Object.fromEntries((await call('/api/topics')).body.map(topic => [topic.id, topic]));

  await check('批量 collect：建 3 个选题后一次收藏，列表状态变为已收藏', async () => {
    // 第 10 节的用例把 RSS 订阅清空了，这里重新写入同一个假订阅源。
    const feeds = await call('/api/settings/rss', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: [feed.url] }) });
    assert.equal(feeds.status, 200);
    for (let index = 0; index < 3; index += 1) {
      const started = await call('/api/topics/discover', json({ pluginId: 'topic-rss', start: '2026-11-01', end: '2026-11-05' }));
      assert.equal(started.status, 202);
      const run = await waitForResearch(call, started.body.run.id);
      assert.equal(run.status, 'succeeded', `第 ${index + 1} 个选题生成失败：${run?.error ?? '未知'}`);
      assert.equal(run.topicIds.length, 1);
      batchIds.push(run.topicIds[0]);
    }
    assert.equal(new Set(batchIds).size, 3, '3 个选题必须是不同记录');
    const before = await batchTopicMap();
    for (const id of batchIds) assert.equal(before[id]?.status, 'AI推荐');

    const collected = await call('/api/topics/batch', json({ action: 'collect', ids: batchIds }));
    assert.equal(collected.status, 200);
    assert.equal(collected.body.action, 'collect');
    assert.deepEqual(collected.body.updated, batchIds);
    assert.deepEqual(collected.body.failed, []);

    const after = await batchTopicMap();
    for (const id of batchIds) assert.equal(after[id]?.status, '已收藏');
  });

  await check('批量 ignore 记住原状态，restore 后回到「已收藏」而不是「待评估」', async () => {
    const ignored = await call('/api/topics/batch', json({ action: 'ignore', ids: batchIds }));
    assert.equal(ignored.status, 200);
    assert.deepEqual(ignored.body.updated, batchIds);
    assert.deepEqual(ignored.body.failed, []);

    const ignoredTopics = await batchTopicMap();
    for (const id of batchIds) {
      assert.equal(ignoredTopics[id].status, '忽略');
      // statusBeforeIgnore 必须存的是忽略前的真实状态。
      assert.equal(ignoredTopics[id].statusBeforeIgnore, '已收藏');
    }

    const restored = await call('/api/topics/batch', json({ action: 'restore', ids: batchIds }));
    assert.equal(restored.status, 200);
    assert.deepEqual(restored.body.updated, batchIds);

    const restoredTopics = await batchTopicMap();
    for (const id of batchIds) {
      // 反推 statusBeforeIgnore 已存：恢复后是原状态「已收藏」，不是默认的「待评估」。
      assert.equal(restoredTopics[id].status, '已收藏');
      assert.equal(Object.hasOwn(restoredTopics[id], 'statusBeforeIgnore'), false, `${id} 的恢复标记应被删除`);
    }
  });

  await check('批量部分失败：混入 1 个不存在 id 返回 updated=2 / failed=1 且其余照常生效', async () => {
    const result = await call('/api/topics/batch', json({ action: 'ignore', ids: [batchIds[0], 'missing-batch-topic', batchIds[1]] }));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.updated, [batchIds[0], batchIds[1]]);
    assert.deepEqual(result.body.failed, [{ id: 'missing-batch-topic', reason: '选题不存在' }]);

    const topics = await batchTopicMap();
    assert.equal(topics[batchIds[0]].status, '忽略');
    assert.equal(topics[batchIds[1]].status, '忽略');
    assert.equal(topics[batchIds[2]].status, '已收藏', '未选中的选题不受影响');

    // 复原，后面的 delete 断言仍从「已收藏」出发。
    const restored = await call('/api/topics/batch', json({ action: 'restore', ids: [batchIds[0], batchIds[1]] }));
    assert.equal(restored.status, 200);
  });

  await check('批量校验：ids=[] / 非数组 / 超 200 均 400 且不改数据', async () => {
    const tooMany = Array.from({ length: 201 }, (_item, index) => `batch-id-${index}`);
    const empty = await call('/api/topics/batch', json({ action: 'collect', ids: [] }));
    assert.equal(empty.status, 400);
    assert.match(empty.body.error, /选择/);

    const notArray = await call('/api/topics/batch', json({ action: 'collect', ids: batchIds[0] }));
    assert.equal(notArray.status, 400);
    assert.match(notArray.body.error, /选择/);

    const overLimit = await call('/api/topics/batch', json({ action: 'collect', ids: tooMany }));
    assert.equal(overLimit.status, 400);
    assert.match(overLimit.body.error, /200/);

    const unknownAction = await call('/api/topics/batch', json({ action: 'archive', ids: batchIds }));
    assert.equal(unknownAction.status, 400);
    assert.match(unknownAction.body.error, /不支持/);

    const topics = await batchTopicMap();
    for (const id of batchIds) assert.equal(topics[id].status, '已收藏', '校验失败不得修改数据');
  });

  await check('批量操作各写一条汇总审计（targetId=batch，actor=workspace-owner）', async () => {
    const audit = (await call('/api/audit')).body;
    for (const action of ['collect', 'ignore', 'restore']) {
      const events = audit.filter(item => item.action === `topic.batch_${action}`);
      assert.ok(events.length >= 1, `缺少 topic.batch_${action} 审计`);
      for (const event of events) {
        assert.equal(event.targetId, 'batch');
        assert.equal(event.actor, 'workspace-owner');
        assert.match(event.detail, /^批量/);
        assert.ok(Number.isFinite(Date.parse(event.createdAt)));
      }
    }
    // 一条批量请求只对应一条审计：3 个选题的 ignore 不能膨胀成 3 条以上。
    const ignoreEvents = audit.filter(item => item.action === 'topic.batch_ignore');
    assert.equal(ignoreEvents.length, 2, 'ignore 被调用两次就必须只有两条汇总审计');
  });

  await check('批量 delete：列表不再包含，重复删除记为 failed 而不是 500', async () => {
    const deleted = await call('/api/topics/batch', json({ action: 'delete', ids: batchIds }));
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body.updated, batchIds);
    assert.deepEqual(deleted.body.failed, []);

    const topics = await call('/api/topics');
    assert.equal(topics.body.some(item => batchIds.includes(item.id)), false, '列表不得再包含已删除的选题');

    const again = await call('/api/topics/batch', json({ action: 'delete', ids: batchIds }));
    assert.equal(again.status, 200);
    assert.deepEqual(again.body.updated, []);
    assert.equal(again.body.failed.length, 3);
    assert.ok(again.body.failed.every(item => item.reason === '选题不存在'));

    const audit = (await call('/api/audit')).body;
    // 审计按时间倒序返回：第一条 delete 审计是「批量删除 0 个」，用 detail 定位而不是下标。
    const deleteEvents = audit.filter(item => item.action === 'topic.batch_delete');
    assert.equal(deleteEvents.length, 2);
    const removedEvent = deleteEvents.find(item => item.detail === '批量删除 3 个选题');
    assert.ok(removedEvent, `批量删除审计缺少成功记录：${JSON.stringify(deleteEvents.map(item => item.detail))}`);
    assert.equal(removedEvent.targetId, 'batch');
    assert.equal(removedEvent.actor, 'workspace-owner');
  });

  // ── 15. 批量生成：上限 / 参数预校验 / 未配模型也照常建任务 ────────────────
  await check('批量 generate：超限与非法参数 400 且零任务，未配模型仍建任务并落对 topicId', async () => {
    // 独立数据目录：先用配好假模型的服务建 2 个选题，再换一个「未配置模型」的服务验证生成分支。
    const sharedDataDir = mkdtempSync(join(tmpdir(), 'gaoxu-e2e-batch-'));
    let seeded = null;
    let bare = null;
    try {
      seeded = await startServer({ env: { DATA_DIR: sharedDataDir, MODEL_BASE_URL: model.base, MODEL_API_KEY: 'e2e-test-key', MODEL_NAME: 'e2e-fixture-model' } });
      await seeded.call('/api/settings/rss', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feeds: [feed.url] }) });
      const ids = [];
      for (let index = 0; index < 2; index += 1) {
        const started = await seeded.call('/api/topics/discover', seeded.json({ pluginId: 'topic-rss', start: '2026-11-01', end: '2026-11-05' }));
        assert.equal(started.status, 202);
        const run = await waitForResearch(seeded.call, started.body.run.id);
        assert.equal(run.status, 'succeeded', `批量生成用例的选题 ${index + 1} 生成失败：${run?.error ?? '未知'}`);
        ids.push(run.topicIds[0]);
      }
      await seeded.stop();
      seeded = null;
      bare = await startServer({ env: { DATA_DIR: sharedDataDir } });

      const eleven = Array.from({ length: 11 }, (_item, index) => `batch-generate-${index}`);
      const overLimit = await bare.call('/api/topics/batch/generate', bare.json({ ids: eleven }));
      assert.equal(overLimit.status, 400);
      assert.match(overLimit.body.error, /10/);

      const badOptions = await bare.call('/api/topics/batch/generate', bare.json({ ids, articleOptions: { styleId: 'not-a-style' } }));
      assert.equal(badOptions.status, 400);
      assert.match(badOptions.body.error, /文章样式不存在/);
      assert.equal((await bare.call('/api/tasks')).body.length, 0, '参数非法时不得创建任何任务');

      const invalidIds = await bare.call('/api/topics/batch/generate', bare.json({ ids: [] }));
      assert.equal(invalidIds.status, 400);

      const started = await bare.call('/api/topics/batch/generate', bare.json({ ids, articleOptions: { styleId: 'clean', generatorId: 'article-structured' } }));
      assert.equal(started.status, 202);
      assert.deepEqual(started.body.created.map(item => item.topicId), ids);
      assert.deepEqual(started.body.failed, []);
      for (const item of started.body.created) {
        assert.equal(typeof item.workflowId, 'string');
        assert.ok(item.workflowId.length > 0);
        const workflow = await bare.call(`/api/tasks/${item.workflowId}`);
        assert.equal(workflow.status, 200);
        assert.equal(workflow.body.topicId, item.topicId, '任务必须绑定到对应选题');
        assert.equal(workflow.body.inputSnapshot.topicId, item.topicId);
        assert.equal(workflow.body.inputSnapshot.articleOptions.styleId, 'clean');
      }

      // 未配模型：任务在后台如实失败，不伪造文章；这里只确认工作流已经开始执行。
      const failed = await waitForTask(bare.call, started.body.created[0].workflowId, item => item?.status === 'failed');
      assert.equal(failed.status, 'failed');
      assert.match(failed.steps.at(-1).detail, /尚未配置模型服务/);
      assert.equal(failed.result, null);
      assert.equal((await bare.call('/api/articles')).body.length, 0, '失败任务不得产出文章');
    } finally {
      if (seeded) await seeded.stop().catch(() => {});
      if (bare) await bare.stop().catch(() => {});
      rmSync(sharedDataDir, { recursive: true, force: true });
    }
  });

  await check('插件源码查看与自定义插件试运行、注册、启停、删除', async () => {
    const source = await call('/api/plugins/article-structured/source');
    assert.equal(source.status, 200);
    assert.equal(source.body.readOnly, true);
    assert.equal(source.body.sharedModule, undefined);
    assert.equal(source.body.fileCode, undefined);
    assert.equal(source.body.moduleFile, undefined);
    assert.equal(source.body.relatedFiles, undefined);
    assert.match(source.body.sourceFile, /article-plugins/);
    assert.match(source.body.snippetCode, /article-structured/);
    assert.ok(source.body.snippetStartLine > 1, '专属片段应保留源文件行号');
    assert.ok(source.body.snippetEndLine >= source.body.snippetStartLine);
    assert.match(source.body.entryCode, /generateArticle/);

    const humanize = await call('/api/plugins/article-humanize/source');
    assert.equal(humanize.status, 200);
    assert.match(humanize.body.snippetCode, /article-humanize/);
    assert.notEqual(source.body.snippetCode, humanize.body.snippetCode, '不同插件的专属片段应不同');
    assert.notEqual(source.body.snippetStartLine, humanize.body.snippetStartLine);
    const publisher = await call('/api/plugins/wechat-publisher/source');
    assert.equal(publisher.status, 200);
    assert.match(publisher.body.sourceFile, /plugin-registry\.js/);
    assert.equal(publisher.body.moduleFile, undefined);
    assert.match(publisher.body.snippetCode, /wechat-publisher/);

    const rejected = await call('/api/plugins/custom/validate', json({ code: 'async function transform(){ return process; }' }));
    assert.equal(rejected.status, 400);
    const code = String.raw`async function transform(input, context) {
      context.log('自定义插件已执行');
      return { ...input.article, content: input.article.content + '\n\n> E2E 自定义段落' };
    }

    async function validate(input, context) {
      return { checks: [{ name: 'E2E 检查', status: 'passed', detail: input.article.title }] };
    }`;
    const validated = await call('/api/plugins/custom/validate', json({ code, capabilities: ['article.transform', 'content.validate'] }));
    assert.equal(validated.status, 200);
    assert.match(validated.body.article.content, /E2E 自定义段落/);
    assert.equal(validated.body.checks.length, 1);
    assert.equal(validated.body.checks[0].name, 'E2E 检查');
    const created = await call('/api/plugins/custom', json({ name: 'E2E 段落增强', description: '在正文末尾加入一段示例说明', code, capabilities: ['article.transform', 'content.validate'] }));
    assert.equal(created.status, 201);
    const id = created.body.record.id;
    assert.match(id, /^custom-/);
    assert.deepEqual(created.body.record.capabilities, ['article.transform', 'content.validate']);
    try {
      const listed = await call('/api/plugins');
      const plugin = listed.body.find(item => item.manifest.id === id);
      assert.equal(plugin?.manifest?.custom, true);
      assert.deepEqual(plugin.manifest.capabilities, ['article.transform', 'content.validate']);
      assert.deepEqual(plugin.manifest.actions, ['transform', 'validate']);
      const customSource = await call(`/api/plugins/${id}/source`);
      assert.equal(customSource.body.readOnly, false);
      assert.equal(customSource.body.sharedModule, undefined);
      assert.equal(customSource.body.snippetStartLine, 1);
      assert.match(customSource.body.snippetCode, /transform/);
      assert.match(customSource.body.entryCode, /validate/);
      assert.deepEqual(customSource.body.manifest.capabilities, ['article.transform', 'content.validate']);
      const transformed = await call('/api/article-tools/transform', json({
        pluginId: id, options: { styleId: 'clean' },
        article: { title: '插件测试', digest: '摘要', content: '## 正文\n\n原文。' },
      }));
      assert.equal(transformed.status, 200);
      assert.match(transformed.body.content, /E2E 自定义段落/);
      const disabled = await call(`/api/plugins/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
      assert.equal(disabled.status, 200);
      assert.equal(disabled.body.enabled, false);
      const blocked = await call('/api/article-tools/transform', json({
        pluginId: id, options: { styleId: 'clean' },
        article: { title: '插件测试', digest: '摘要', content: '## 正文\n\n原文。' },
      }));
      assert.equal(blocked.status, 400);
      const updated = await call(`/api/plugins/custom/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'E2E 段落增强 v2', description: '更新后的自定义插件', code, capabilities: ['article.transform', 'content.validate'] }) });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.plugin.manifest.name, 'E2E 段落增强 v2');
      assert.deepEqual(updated.body.plugin.manifest.capabilities, ['article.transform', 'content.validate']);
    } finally {
      await call(`/api/plugins/custom/${id}`, { method: 'DELETE' });
    }
    const afterDelete = await call('/api/plugins');
    assert.equal(afterDelete.body.some(item => item.manifest.id === id), false);
  });

  if (verbose) {
    console.log(`\n# 假模型收到 ${model.requests.length} 次请求`);
    console.log(`# 服务端日志：\n${server.logs().trim() || '（无输出）'}`);
  }
} catch (error) {
  record('e2e 启动/收尾', 'failed', String(error?.message ?? error));
  console.error(error);
} finally {
  if (server) await server.stop().catch(() => {});
  feed?.server?.close();
  model?.server?.close();
}

const passed = results.filter(item => item.status === 'passed').length;
const failed = results.filter(item => item.status === 'failed').length;
console.log(`\n# 汇总：${results.length} 项断言，${passed} 通过，${failed} 失败`);
if (failed > 0) {
  console.log('# 失败清单：');
  for (const item of results.filter(entry => entry.status === 'failed')) console.log(`#   - ${item.name}: ${item.detail}`);
  process.exitCode = 1;
}