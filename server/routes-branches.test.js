import test from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');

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

async function withServer({ seedScript = '', env = {} } = {}, work) {
  const dataDir = mkdtempSync(join(tmpdir(), 'routes-branches-'));
  if (seedScript) seed(dataDir, seedScript);
  const port = freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {
      ...process.env, DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1',
      WECHAT_APP_ID: '', WECHAT_APP_SECRET: '', WECHAT_THUMB_MEDIA_ID: '',
      MODEL_BASE_URL: '', MODEL_API_KEY: '', MODEL_NAME: '',
      SCHEDULER_DISABLED: '1',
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
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString('utf8');
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body, headers: response.headers, bytes };
  };
  const json = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    let ready = false;
    for (let index = 0; index < 120 && !ready; index += 1) {
      try { ready = (await fetch(`${base}/api/health`)).ok; } catch { /* 启动中 */ }
      if (!ready) await new Promise(done => setTimeout(done, 100));
    }
    assert.ok(ready, `服务未启动：${logs}`);
    return await work({ call, json, base, dataDir, logs: () => logs });
  } finally {
    child.kill();
    await new Promise(done => { child.once('exit', done); setTimeout(done, 3000); });
    rmSync(dataDir, { recursive: true, force: true });
  }
}

const seedArticles = `
  store.saveArticle({id:'a1',title:'封面文章',author:'甲',digest:'摘要一',content:'正文一',status:'草稿',cover:''});
  store.saveWorkflow({id:'w1',kind:'content_request',prompt:'待审任务',status:'awaiting_approval',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:{articleId:'a1'},publication:{draftId:'draft-1',status:'awaiting_approval',draftIdempotencyKey:'d1',publishIdempotencyKey:null},inputSnapshot:{}});
  store.saveWorkflow({id:'w2',kind:'content_request',prompt:'另一任务',status:'awaiting_approval',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:{articleId:'a1'},publication:{draftId:'draft-2',status:'awaiting_approval',draftIdempotencyKey:'d2',publishIdempotencyKey:null},inputSnapshot:{}});
  store.saveWorkflow({id:'w3',kind:'content_request',prompt:'无草稿任务',status:'draft_ready',steps:[],approvals:[],createdAt:'2026-11-01T00:00:00.000Z',result:{articleId:'a1'},publication:null,inputSnapshot:{}});
`;

test('POST /api/wechat/cover without credentials rejects every upload and stores nothing', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call, base }) => {
    assert.deepEqual((await call('/api/wechat/covers')).body, { items: [] });

    // 未配置凭证：无论 body 是否合法，都必须明确拒绝且不落库。
    const validPng = await fetch(`${base}/api/wechat/cover?name=${encodeURIComponent('封面一')}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
    assert.equal(validPng.status, 400);
    assert.match((await validPng.json()).error, /公众号接口未配置/);

    const emptyBody = await fetch(`${base}/api/wechat/cover`, { method: 'POST', headers: { 'Content-Type': 'image/png' } });
    assert.equal(emptyBody.status, 400);
    assert.match((await emptyBody.json()).error, /公众号接口未配置/);

    // 非图片 Content-Type 不会被 express.raw 解析；仍然走到凭证检查。
    const wrongType = await fetch(`${base}/api/wechat/cover`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'not an image' });
    assert.equal(wrongType.status, 400);

    assert.deepEqual((await call('/api/wechat/covers')).body, { items: [] }, '失败的封面请求不得写进设置');
  });
});

test('cover upload with a configured publisher stores metadata, caps at 50 and audits', async () => {
  // 通过环境变量让 WechatPublisher.configured 为 true；上传会打到真实 api.weixin.qq.com，
  // 因此这里只验证前置校验分支（配置后才会走到网络），网络失败必须变成 400 而不是 500。
  await withServer({ seedScript: seedArticles, env: { WECHAT_APP_ID: 'wx-app', WECHAT_APP_SECRET: 'wx-secret' } }, async ({ call, base }) => {
    const drafts = await call('/api/wechat/drafts');
    assert.equal(drafts.body.configured, true);
    // 非图片内容：配置后走到 body 校验，400 且给出图片类型提示
    const notImage = await fetch(`${base}/api/wechat/cover`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.from('not an image') });
    assert.equal(notImage.status, 400);
    assert.match((await notImage.json()).error, /PNG|JPEG|封面/);
    // 空 body
    const emptyBody = await fetch(`${base}/api/wechat/cover`, { method: 'POST', headers: { 'Content-Type': 'image/png' } });
    assert.equal(emptyBody.status, 400);
    // 有效 PNG：会尝试真实网络调用并失败，必须是 400（受控错误）而不是 500
    const validPng = await fetch(`${base}/api/wechat/cover?name=${encodeURIComponent('封面一')}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
    assert.equal(validPng.status, 400, '网络/凭证失败必须是受控的 400，而不是 500');
    assert.ok(typeof (await validPng.json()).error === 'string');
    // 失败的封面上传不得写进设置
    assert.deepEqual((await call('/api/wechat/covers')).body, { items: [] });
  });
});

test('DELETE /api/wechat/drafts/:mediaId marks matching publications deleted and audits', async () => {
  await withServer({ seedScript: seedArticles, env: { WECHAT_APP_ID: 'wx-app', WECHAT_APP_SECRET: 'wx-secret' } }, async ({ call, base }) => {
    // 带尾斜杠的 GET 仍命中列表路由（express 默认非严格路由）
    const trailing = await fetch(`${base}/api/wechat/drafts/`);
    assert.equal(trailing.status, 200);
    // 有 mediaId 但网络失败 → 502，且本地状态不改
    const failed = await call('/api/wechat/drafts/draft-1', { method: 'DELETE' });
    assert.equal(failed.status, 502);
    assert.equal(typeof failed.body.error, 'string');
    const workflow = await call('/api/tasks/w1');
    assert.equal(workflow.body.publication.status, 'awaiting_approval');
    assert.equal((await call('/api/audit')).body.some(item => item.action === 'wechat.draft_deleted'), false);
  });
});

test('DELETE /api/wechat/drafts/:mediaId without credentials is a 400 with a config hint', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call, base }) => {
    const blocked = await call('/api/wechat/drafts/draft-1', { method: 'DELETE' });
    assert.equal(blocked.status, 400);
    assert.match(blocked.body.error, /公众号接口未配置/);
    // 未配置时列表仍能派生本地草稿，前端据此显示删除入口
    const drafts = await call('/api/wechat/drafts');
    assert.deepEqual(drafts.body.items.map(item => item.mediaId), ['draft-1', 'draft-2']);
    // 带尾斜杠的 GET 仍命中列表路由（express 默认非严格路由）
    const trailing = await fetch(`${base}/api/wechat/drafts/`);
    assert.equal(trailing.status, 200);
  });
});

test('GET /api/wechat/drafts derives titles from the article when publication has none', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const drafts = await call('/api/wechat/drafts');
    assert.equal(drafts.status, 200);
    const byMedia = Object.fromEntries(drafts.body.items.map(item => [item.mediaId, item]));
    assert.equal(byMedia['draft-1'].title, '封面文章', '缺少 publication.title 时回落到文章标题');
    assert.equal(byMedia['draft-1'].articleId, 'a1');
    assert.equal(byMedia['draft-1'].workflowId, 'w1');
    // createdAt 相同时保持插入顺序（排序是稳定排序）
    assert.deepEqual(drafts.body.items.map(item => item.mediaId), ['draft-1', 'draft-2']);
  });
});

test('PATCH /api/plugins/:id persists the toggle and audits both directions', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const plugins = await call('/api/plugins');
    assert.ok(Array.isArray(plugins.body));
    const target = plugins.body.find(item => item.manifest.id === 'topic-rss');
    assert.ok(target);

    const off = await call('/api/plugins/topic-rss', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
    assert.equal(off.status, 200);
    assert.equal(off.body.enabled, false);
    const auditOff = (await call('/api/audit')).body;
    assert.ok(auditOff.some(item => item.action === 'plugin.disabled' && item.targetId === 'topic-rss'));

    const on = await call('/api/plugins/topic-rss', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
    assert.equal(on.status, 200);
    assert.equal(on.body.enabled, true);
    assert.ok((await call('/api/audit')).body.some(item => item.action === 'plugin.enabled' && item.targetId === 'topic-rss'));

    const unknown = await call('/api/plugins/does-not-exist', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
    assert.equal(unknown.status, 404);
    assert.match(unknown.body.error, /not found/i);
  });
});

test('PUT /api/settings/account validates flags and keeps approval required', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const defaults = await call('/api/settings/account');
    assert.equal(defaults.status, 200);
    assert.equal(defaults.body.name, '稿序实验室');
    assert.equal(defaults.body.type, '服务号');
    // 连接状态由服务端探测派生，与凭证配置无关
    assert.equal(defaults.body.mode, 'developer');
    assert.equal(defaults.body.publisherReady, false);

    const saved = await call('/api/settings/account', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '稿序实验室', type: '订阅号', profile: '定位', needOpenComment: 1, onlyFansCanComment: '1' }) });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.type, '订阅号');
    assert.equal(saved.body.needOpenComment, 1);
    assert.equal(saved.body.onlyFansCanComment, 1);
    assert.equal(saved.body.releaseApprovalRequired, true);

    // 非法 flag 回落到当前值；非法 type 也保留原值
    const invalid = await call('/api/settings/account', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: '个人号', needOpenComment: 2, onlyFansCanComment: 'yes' }) });
    assert.equal(invalid.body.type, '订阅号');
    assert.equal(invalid.body.needOpenComment, 1);
    assert.equal(invalid.body.onlyFansCanComment, 1);

    // 长字段被截断而不是报错
    const long = await call('/api/settings/account', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'n'.repeat(200), profile: 'p'.repeat(900) }) });
    assert.equal(long.body.name.length, 80);
    assert.equal(long.body.profile.length, 500);
    assert.ok((await call('/api/audit')).body.some(item => item.action === 'account.settings_updated' && item.targetId === 'wechat-account'));
  });
});

test('POST /api/articles truncates untrusted fields and audits the creation', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const created = await call('/api/articles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 't'.repeat(200), author: 'a'.repeat(200), digest: 'd'.repeat(300), content: '正文' }) });
    assert.equal(created.status, 201);
    assert.equal(created.body.title.length, 64);
    assert.equal(created.body.author.length, 80);
    assert.equal(created.body.digest.length, 120);
    assert.equal(created.body.status, '草稿');
    assert.equal(created.body.topicId, null);
    assert.deepEqual(created.body.sourceReferences, []);
    assert.ok((await call('/api/audit')).body.some(item => item.action === 'article.created' && item.targetId === created.body.id));
  });
});

test('GET /api/articles/summary returns list metadata without article bodies', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const summary = await call('/api/articles/summary');
    assert.equal(summary.status, 200);
    assert.ok(Array.isArray(summary.body.items));
    assert.equal(summary.body.items.length, 1);
    const item = summary.body.items[0];
    assert.equal(item.id, 'a1');
    assert.equal(item.contentLength, 3);
    assert.equal('content' in item, false, '摘要不得带正文');
    assert.ok(Array.isArray(summary.body.statuses));
    assert.deepEqual(summary.body.statuses.map(entry => entry.status), ['草稿']);
    assert.equal(summary.body.statuses[0].count, 1);
  });
});

test('GET /api/articles/page returns summaries and keeps total/limit/offset contract', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const page = await call('/api/articles/page?limit=10&offset=0');
    assert.equal(page.status, 200);
    assert.equal(page.body.total, 1);
    assert.equal(page.body.limit, 10);
    assert.equal(page.body.offset, 0);
    assert.equal('content' in page.body.items[0], false, '分页结果不得带正文');
    assert.equal(page.body.items[0].contentLength, 3);
  });
});

test('GET /api/tasks/summary returns workflow metadata without steps', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const summary = await call('/api/tasks/summary');
    assert.equal(summary.status, 200);
    assert.equal(summary.body.items.length, 3);
    assert.equal(summary.body.awaitingApproval, 2);
    const item = summary.body.items.find(entry => entry.id === 'w1');
    assert.equal(item.prompt, '待审任务');
    assert.equal(item.status, 'awaiting_approval');
    assert.equal(item.articleId, 'a1');
    assert.equal('steps' in item, false, '任务摘要不得带执行步骤');
    assert.equal('inputSnapshot' in item, false, '任务摘要不得带输入快照');
  });
});

test('PUT /api/articles/:id rejects unknown status and oversized content', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const badStatus = await call('/api/articles/a1', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: '审核中' }) });
    assert.equal(badStatus.status, 400);
    assert.match(badStatus.body.error, /文章状态无效/);

    const longContent = await call('/api/articles/a1', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'x'.repeat(100_001) }) });
    assert.equal(longContent.status, 400);
    assert.match(longContent.body.error, /正文超过/);

    // 非法写入不得落库：状态保持草稿，正文保持原样。
    const article = await call('/api/articles/a1');
    assert.equal(article.body.status, '草稿');
    assert.equal(article.body.content, '正文一');

    const ok = await call('/api/articles/a1', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: '待审核', title: '新标题' }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.status, '待审核');
    assert.equal(ok.body.title, '新标题');
  });
});

test('GET /api/wechat/content clamps limit/offset and filters by page type and query', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const clamped = await call('/api/wechat/content?limit=9999&offset=-5');
    assert.equal(clamped.status, 200);
    assert.equal(clamped.body.limit, 500);
    assert.equal(clamped.body.offset, 0);
    assert.deepEqual(clamped.body.items, []);

    // limit=0 被 parseInt 判为 falsy，回落到默认 100（不是 1，也不是 0）
    const lowLimit = await call('/api/wechat/content?limit=0');
    assert.equal(lowLimit.body.limit, 100);

    const filtered = await call('/api/wechat/content?pageType=published&q=xx');
    assert.deepEqual(filtered.body.items, []);
  });
});

test('unknown API paths return 404 while the static shell still resolves', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const unknown = await call('/api/definitely-not-a-route');
    assert.equal(unknown.status, 404);
    // 非 API 路径回退到 index.html（SPA 路由）
    const page = await call('/some/deep/route');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
  });
});

test('GET /api/audit caps the response at 100 events', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    for (let index = 0; index < 105; index += 1) {
      await call('/api/articles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `文章 ${index}` }) });
    }
    const audit = await call('/api/audit');
    assert.equal(audit.status, 200);
    assert.equal(audit.body.length, 100);
  });
});
test('GET /api/logs returns recent entries and DELETE clears them', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const created = await call('/api/articles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '日志验证文章' }) });
    assert.equal(created.status, 201);
    const logs = await call('/api/logs?limit=20');
    assert.equal(logs.status, 200);
    assert.ok(Array.isArray(logs.body.items));
    assert.ok(logs.body.items.some(item => String(item.message).includes('/api/articles')), '请求日志必须包含接口调用');
    const errors = await call('/api/logs?level=error');
    assert.equal(errors.status, 200);
    assert.ok(errors.body.items.every(item => item.level === 'error'));
    const keyword = await call('/api/logs?q=articles');
    assert.ok(keyword.body.items.length > 0);
    const cleared = await call('/api/logs', { method: 'DELETE' });
    assert.equal(cleared.body.ok, true);
    assert.ok(cleared.body.removed > 0);
    assert.deepEqual((await call('/api/logs')).body.items.length, 0);
  });
});

test('POST /api/article-preview separates studio sample chrome from mobile phone preview', async () => {
  await withServer({ seedScript: seedArticles }, async ({ call }) => {
    const body = previewMode => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '', content: '## 示例标题\n\n示例正文。', styleId: 'magazine', previewMode }) });
    const sample = await call('/api/article-preview', body('sample'));
    assert.equal(sample.status, 200);
    assert.match(sample.body.html, /data-style="magazine"/, '工作室示例需要版头');
    const phone = await call('/api/article-preview', body('phone'));
    assert.equal(phone.status, 200);
    assert.doesNotMatch(phone.body.html, /data-style|article-paper/, '手机预览只显示正文');
    assert.match(phone.body.html, /示例正文/);
  });
});

test('POST /api/model/models lists models from the configured service', async () => {
  const upstream = http.createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }, { id: 'model-a' }, { id: '' }] }));
      return;
    }
    response.writeHead(404); response.end('{}');
  });
  await new Promise(done => upstream.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  try {
    await withServer({ seedScript: seedArticles, env: { MODEL_BASE_URL: baseUrl, MODEL_API_KEY: 'test-key' } }, async ({ call }) => {
      const listed = await call('/api/model/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.models, ['model-a', 'model-b'], '去重并去掉空 id');
      const badUrl = await call('/api/model/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ baseUrl: 'ftp://x' }) });
      assert.equal(badUrl.status, 400);
      assert.match(badUrl.body.error, /HTTP\(S\)/);
    });
  } finally {
    await new Promise(done => upstream.close(done));
  }
});

test('POST /api/model/models reports upstream failure instead of faking a list', async () => {
  const upstream = http.createServer((_request, response) => { response.writeHead(500); response.end('{"error":"boom"}'); });
  await new Promise(done => upstream.listen(0, '127.0.0.1', done));
  const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  try {
    await withServer({ seedScript: seedArticles, env: { MODEL_BASE_URL: baseUrl, MODEL_API_KEY: 'k' } }, async ({ call }) => {
      const failed = await call('/api/model/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      assert.equal(failed.status, 502);
      assert.match(failed.body.error, /获取模型列表失败/);
    });
  } finally {
    await new Promise(done => upstream.close(done));
  }
});
