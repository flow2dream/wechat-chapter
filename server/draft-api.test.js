import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drawConceptPng } from './illustration.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return Number(execFileSync(process.execPath, ['--input-type=module', '--eval',
    "import {createServer} from 'node:net';const s=createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});"], { encoding: 'utf8' }).trim());
}

function readJson(request) {
  return new Promise((resolveBody, reject) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => { try { resolveBody(JSON.parse(body || '{}')); } catch (error) { reject(error); } });
    request.on('error', reject);
  });
}

async function withDraftServer(work, { thumbMediaId = 'thumb-test', env: envExtra = {} } = {}) {
  const draftBodies = [];
  let draftCount = 0;
  const wechat = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://local');
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/cgi-bin/token') return response.end(JSON.stringify({ access_token: 'test-token', expires_in: 7200 }));
    if (url.pathname === '/cgi-bin/draft/add') {
      const body = await readJson(request);
      draftBodies.push(body);
      draftCount += 1;
      return response.end(JSON.stringify({ media_id: `draft-test-${draftCount}` }));
    }
    if (url.pathname === '/cgi-bin/draft/delete') return response.end(JSON.stringify({ errcode: 0, errmsg: 'ok' }));
    if (url.pathname === '/cgi-bin/material/add_material') {
      request.resume();
      return response.end(JSON.stringify({ media_id: 'cover-test-1', url: 'http://mmbiz.qpic.cn/cover-test.png' }));
    }
    response.statusCode = 404;
    return response.end(JSON.stringify({ errcode: 404, errmsg: 'not found' }));
  });
  await new Promise(done => wechat.listen(0, '127.0.0.1', done));
  const wechatPort = wechat.address().port;

  const dataDir = mkdtempSync(join(tmpdir(), 'draft-api-'));
  const port = freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: projectRoot,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      WECHAT_APP_ID: 'wx-test',
      WECHAT_APP_SECRET: 'secret-test',
      WECHAT_THUMB_MEDIA_ID: thumbMediaId,
      WECHAT_API_BASE: `http://127.0.0.1:${wechatPort}`,
      WECHAT_BROWSER_PROBE_ON_START: 'false',
      WECHAT_COLLECT_INTERVAL_MINUTES: '0',
      ...envExtra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80 && !ready; attempt += 1) {
      try { ready = (await fetch(`${base}/api/health`)).ok; } catch { /* wait */ }
      if (!ready) await new Promise(done => setTimeout(done, 100));
    }
    assert.ok(ready, '数据服务未启动');
    await work({ base, draftBodies });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    await new Promise(done => wechat.close(done));
    rmSync(dataDir, { recursive: true, force: true });
  }
}

test('draft API uploads Markdown, strips remote images, records and deletes the draft', async () => {
  await withDraftServer(async ({ base, draftBodies }) => {
    const created = await fetch(`${base}/api/wechat/drafts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '测试草稿',
        author: '作者',
        digest: '摘要',
        content: '# 测试草稿\n\n正文段落。\n\n![外链](https://example.com/a.png)',
      }),
    });
    assert.equal(created.status, 201);
    const result = await created.json();
    assert.equal(result.mediaId, 'draft-test-1');
    assert.equal(result.warnings.length, 1);
    assert.equal(result.draft.status, 'draft');
    assert.equal(draftBodies.length, 1);
    assert.equal(draftBodies[0].articles[0].title, '测试草稿');
    assert.equal(draftBodies[0].articles[0].thumb_media_id, 'thumb-test');
    assert.ok(!draftBodies[0].articles[0].content.includes('example.com'));

    const listed = await (await fetch(`${base}/api/wechat/drafts`)).json();
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].mediaId, 'draft-test-1');
    assert.equal(listed.configured, true);
    assert.equal(listed.ready, true);

    const status = await (await fetch(`${base}/api/wechat/publisher`)).json();
    assert.equal(status.configured, true);
    assert.equal(status.thumbMediaIdConfigured, true);

    const removed = await fetch(`${base}/api/wechat/drafts/draft-test-1`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const after = await (await fetch(`${base}/api/wechat/drafts`)).json();
    assert.equal(after.items.length, 0);
  });
});

test('MCP 写前登记与投稿共用任务，拒稿移出待办，规则提议附可查的拒稿原因', async () => {
  await withDraftServer(async ({ base, draftBodies }) => {
    const call = async (name, args) => {
      const response = await fetch(`${base}/mcp`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      const { result } = await response.json();
      assert.equal(result.isError, false, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const { predictions: [prediction] } = await call('wechat_save_predictions', {
      predictions: [{ dimension: 'framework', claim: '本篇阅读高于基准', basis: '24h', baselineReads: 35 }],
    });
    const submission = await call('wechat_submit_draft', { title: '有写前计划的投稿', content: '正文内容',
      cover: 'thumb-test', predictionIds: [prediction.id] });
    assert.equal(submission.evolution.taskId, prediction.taskId);
    const brief = await call('wechat_get_evolution_memory', { view: 'brief', days: 30, basis: '24h' });
    assert.equal(brief.tasks[0].submission.status, 'pending');
    assert.equal(brief.predictionSummary.unlinkedCount, 0);
    const reject = await fetch(`${base}/api/wechat/submissions/${submission.submissionId}/reject`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: '缺少第一手材料' }),
    });
    assert.equal(reject.status, 200);
    const after = await call('wechat_get_evolution_memory', { view: 'brief' });
    assert.equal(after.tasks.length, 0);
    assert.equal(after.predictionSummary.metrics.rejected, 1);
    const { rule } = await call('wechat_propose_standing_rule', { text: '引用时请附一手材料', source: 'rejection', rejectionId: submission.submissionId, confidence: 1 });
    assert.equal(rule.status, 'proposed');
    assert.equal(rule.evidence.reason, '缺少第一手材料');
    const { memory } = await call('wechat_save_evolution_analysis', { latestAnalysis: '暂未取得有效观测', points: [], apply: '', days: 30, basis: '72h' });
    const review = await call('wechat_get_evolution_memory', { reviewId: memory.reviews[0].id });
    assert.equal(review.snapshot.basis, '72h');
    assert.equal(review.snapshot.days, 30);
    assert.equal(draftBodies.length, 0);
  });
});

test('HTTP MCP submits for review, then user approval writes the draft', async () => {
  await withDraftServer(async ({ base, draftBodies }) => {
    const submit = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: {
          name: 'wechat_submit_draft',
          arguments: {
            title: 'MCP 待审核',
            content: '# MCP 待审核\n\n由 Agent 提交。',
            cover: 'thumb-test',
          },
        },
      }),
    })).json();
    assert.equal(submit.result.isError, false);
    const submitted = JSON.parse(submit.result.content[0].text);
    assert.equal(submitted.status, 'pending');
    assert.ok(submitted.submissionId);
    assert.equal(submitted.cover, 'thumb-test');
    assert.equal(submitted.mediaId, undefined);
    assert.equal(draftBodies.length, 0);

    const noCover = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 11, method: 'tools/call',
        params: { name: 'wechat_submit_draft', arguments: { title: '无封面', content: '# 无封面\n\n正文' } },
      }),
    })).json();
    assert.equal(noCover.result.isError, true);
    assert.match(noCover.result.content[0].text, /必须提供封面/);

    const pending = await (await fetch(`${base}/api/wechat/submissions?status=pending`)).json();
    assert.equal(pending.items.length, 1);
    assert.equal(pending.items[0].article.title, 'MCP 待审核');
    assert.equal(pending.items[0].article.cover, 'thumb-test');
    assert.equal(pending.configured, true);
    assert.equal(pending.ready, true);

    const approved = await fetch(`${base}/api/wechat/submissions/${pending.items[0].id}/approve`, { method: 'POST' });
    assert.equal(approved.status, 200);
    const result = await approved.json();
    assert.equal(result.submission.status, 'uploaded');
    assert.equal(result.submission.mediaId, 'draft-test-1');
    assert.equal(draftBodies.length, 1);
    assert.equal(draftBodies[0].articles[0].title, 'MCP 待审核');
    assert.equal(draftBodies[0].articles[0].thumb_media_id, 'thumb-test');

    const list = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wechat_list_submissions', arguments: { status: 'uploaded' } } }),
    })).json();
    const listed = JSON.parse(list.result.content[0].text);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].title, 'MCP 待审核');
    assert.equal(listed.items[0].mediaId, 'draft-test-1');
    assert.equal(listed.items[0].article, undefined);
  });
});

test('rejecting an MCP submission never calls the WeChat draft API', async () => {
  await withDraftServer(async ({ base, draftBodies }) => {
    const created = await (await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '退回稿', content: '# 退回稿\n\n需要修改。' }),
    })).json();
    const rejected = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '标题需要调整' }),
    });
    assert.equal(rejected.status, 200);
    const result = await rejected.json();
    assert.equal(result.submission.status, 'rejected');
    assert.equal(result.submission.reviewNote, '标题需要调整');
    assert.equal(draftBodies.length, 0);
    const drafts = await (await fetch(`${base}/api/wechat/drafts`)).json();
    assert.equal(drafts.items.length, 0);
  });
});

test('uploading the first cover makes it the default and marks the publisher ready', async () => {
  await withDraftServer(async ({ base }) => {
    const before = await (await fetch(`${base}/api/wechat/publisher`)).json();
    assert.equal(before.configured, true);
    assert.equal(before.ready, false);
    assert.equal(before.thumbMediaIdConfigured, false);

    const png = drawConceptPng({ width: 400, height: 220, label: 'COVER' });
    const uploaded = await fetch(`${base}/api/wechat/cover?name=cover.png`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: png,
    });
    assert.equal(uploaded.status, 201);
    const cover = await uploaded.json();
    assert.equal(cover.mediaId, 'cover-test-1');
    assert.equal(cover.url, 'https://mmbiz.qpic.cn/cover-test.png');

    const after = await (await fetch(`${base}/api/wechat/publisher`)).json();
    assert.equal(after.ready, true);
    assert.equal(after.thumbMediaIdConfigured, true);
    assert.equal(after.covers.length, 1);
  }, { thumbMediaId: '' });
});

test('submission cover allows approval when no default cover is configured', async () => {
  await withDraftServer(async ({ base, draftBodies }) => {
    const created = await (await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '带封面投稿', content: '# 带封面投稿\n\n正文。', cover: 'cover-article-1' }),
    })).json();
    const approved = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/approve`, { method: 'POST' });
    assert.equal(approved.status, 200);
    const result = await approved.json();
    assert.equal(result.submission.status, 'uploaded');
    assert.equal(result.submission.mediaId, 'draft-test-1');
    assert.equal(draftBodies[0].articles[0].thumb_media_id, 'cover-article-1');
  }, { thumbMediaId: '' });
});

test('MCP can update and delete a pending submission', async () => {
  await withDraftServer(async ({ base }) => {
    const created = await (await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '待改稿', content: '# 待改稿\n\n原文', cover: 'thumb-test', rationale: '初版' }),
    })).json();

    const updated = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 31, method: 'tools/call',
        params: {
          name: 'wechat_update_submission',
          arguments: {
            submissionId: created.submissionId,
            title: '已改稿',
            content: '# 已改稿\n\nAgent 改过',
            digest: '改后摘要',
          },
        },
      }),
    })).json();
    assert.equal(updated.result.isError, false, JSON.stringify(updated));
    const updatedPayload = JSON.parse(updated.result.content[0].text);
    assert.equal(updatedPayload.submissionId, created.submissionId);
    assert.equal(updatedPayload.title, '已改稿');
    assert.equal(updatedPayload.status, 'pending');

    const got = await (await fetch(`${base}/api/wechat/submissions/${created.submissionId}`)).json();
    assert.equal(got.article.title, '已改稿');
    assert.ok(got.article.content.includes('Agent 改过'));
    assert.equal(got.article.digest, '改后摘要');
    assert.equal(got.rationale, '初版');

    const deleted = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 32, method: 'tools/call',
        params: { name: 'wechat_delete_submission', arguments: { submissionId: created.submissionId } },
      }),
    })).json();
    assert.equal(deleted.result.isError, false, JSON.stringify(deleted));
    const deletedPayload = JSON.parse(deleted.result.content[0].text);
    assert.equal(deletedPayload.deleted, true);
    assert.equal(deletedPayload.submissionId, created.submissionId);

    const missing = await fetch(`${base}/api/wechat/submissions/${created.submissionId}`);
    assert.equal(missing.status, 404);

    const pending = await (await fetch(`${base}/api/wechat/submissions?status=pending`)).json();
    assert.equal((pending.items ?? []).some(item => item.id === created.submissionId), false);
  });
});

test('uploaded submissions can be reopened to pending or deleted with remote draft cleanup', async () => {
  await withDraftServer(async ({ base }) => {
    const created = await (await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '已入库可退回', content: '# 已入库\n\n正文', cover: 'thumb-test' }),
    })).json();
    const approved = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/approve`, { method: 'POST' });
    assert.equal(approved.status, 200);
    const approvedBody = await approved.json();
    assert.equal(approvedBody.submission.status, 'uploaded');
    assert.ok(approvedBody.submission.mediaId);

    const reopened = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/reopen`, { method: 'POST' });
    assert.equal(reopened.status, 200);
    const reopenBody = await reopened.json();
    assert.equal(reopenBody.submission.status, 'pending');
    assert.equal(reopenBody.submission.mediaId, '');
    assert.equal(reopenBody.draftDeleted, true);

    const approvedAgain = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/approve`, { method: 'POST' });
    assert.equal(approvedAgain.status, 200);
    const deleted = await fetch(`${base}/api/wechat/submissions/${created.submissionId}`, { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    const deletedBody = await deleted.json();
    assert.equal(deletedBody.deleted, true);
    assert.equal(deletedBody.draftDeleted, true);
    assert.equal((await fetch(`${base}/api/wechat/submissions/${created.submissionId}`)).status, 404);
  });
});

test('rejected submissions can be reopened to pending', async () => {
  await withDraftServer(async ({ base }) => {
    const created = await (await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '拒后再开', content: '# 正文', cover: 'thumb-test' }),
    })).json();
    const rejected = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '点错了' }),
    });
    assert.equal(rejected.status, 200);
    const reopened = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/reopen`, { method: 'POST' });
    assert.equal(reopened.status, 200);
    const body = await reopened.json();
    assert.equal(body.submission.status, 'pending');
    assert.equal(body.submission.reviewNote, '');
  });
});

test('editing a pending submission changes the approved draft content', async () => {
  await withDraftServer(async ({ base, draftBodies }) => {
    const created = await (await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '待改标题', content: '# 旧正文', rationale: '**初始选题说明**\n\n热点和账号数据。' }),
    })).json();
    assert.equal(created.submission.rationale, '**初始选题说明**\n\n热点和账号数据。');
    const edited = await fetch(`${base}/api/wechat/submissions/${created.submissionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '改后标题', content: '# 改后正文\n\n审核页直接编辑。', digest: '改后摘要', expectedUpdatedAt: created.submission.updatedAt }),
    });
    assert.equal(edited.status, 200);
    const result = await edited.json();
    assert.equal(result.submission.article.title, '改后标题');
    assert.equal(result.submission.article.digest, '改后摘要');
    assert.notEqual(result.submission.updatedAt, created.submission.updatedAt);
    for (const [method, suffix] of [['PATCH', ''], ['POST', '/approve']]) {
      const stale = await fetch(`${base}/api/wechat/submissions/${created.submissionId}${suffix}`, {
        method, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '旧窗口的标题', expectedUpdatedAt: created.submission.updatedAt }),
      });
      assert.equal(stale.status, 409);
      assert.match((await stale.json()).error, /新版本/);
    }
    assert.equal(draftBodies.length, 0);
    assert.equal(result.submission.rationale, '**初始选题说明**\n\n热点和账号数据。');

    const rationaleEdited = await (await fetch(`${base}/api/wechat/submissions/${created.submissionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rationale: '**改后选题说明**\n\n只进入审核页。', cover: 'thumb-test' }),
    })).json();
    assert.equal(rationaleEdited.submission.rationale, '**改后选题说明**\n\n只进入审核页。');
    assert.ok(!rationaleEdited.submission.article.content.includes('改后选题说明'));
    assert.equal(rationaleEdited.submission.article.cover, 'thumb-test');

    const approved = await fetch(`${base}/api/wechat/submissions/${created.submissionId}/approve`, { method: 'POST' });
    assert.equal(approved.status, 200);
    assert.equal(draftBodies.length, 1);
    assert.equal(draftBodies[0].articles[0].title, '改后标题');
    assert.ok(draftBodies[0].articles[0].content.includes('审核页直接编辑'));
  });
});

test('submission accepts 2400+ Chinese characters with code fences', async () => {
  await withDraftServer(async ({ base }) => {
    const chunks = ['## 背景\n\n'];
    while ([...chunks.join('')].length < 2400) {
      chunks.push('这是一段用于模拟公众号正文的汉字内容，用来确认投稿接口不会在两千字附近误拒绝。');
      chunks.push('\n\n```js\nconst sample = 1;\n```\n\n');
    }
    const content = chunks.join('');
    assert.ok([...content].length >= 2400);
    const created = await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '长正文投稿',
        author: 'BANG',
        content,
        cover: 'cover-long-1',
        rationale: '验证 1800–2400 汉字投稿不被请求体上限误伤',
      }),
    });
    assert.equal(created.status, 201);
    const result = await created.json();
    assert.equal(result.status, 'pending');
    assert.ok(result.submission.article.content.length >= 2400);
  });
});

test('large JSON body that exceeded the old 2mb cap still submits under 16mb', async () => {
  await withDraftServer(async ({ base }) => {
    // ~2.5MiB raw → ~3.3MiB base64，旧版 express.json(2mb) 会顶满并变成不透明 500。
    const bulky = Buffer.alloc(2_500_000, 7).toString('base64');
    assert.ok(bulky.length > 2 * 1024 * 1024);
    const created = await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '大请求体投稿',
        content: `# 大请求体\n\n${'测'.repeat(3200)}`,
        cover: 'cover-bulky-1',
        digest: bulky.slice(0, 120),
        rationale: bulky,
      }),
    });
    const bodyText = await created.text();
    assert.equal(created.status, 201, bodyText);
    const result = JSON.parse(bodyText);
    assert.equal(result.status, 'pending');
    assert.ok(result.submission.article.content.includes('测'.repeat(20)));
  });
});

test('oversized JSON body returns clear 413 instead of opaque 500', async () => {
  await withDraftServer(async ({ base }) => {
    const bulky = Buffer.alloc(800_000, 9).toString('base64');
    assert.ok(bulky.length > 512 * 1024);
    const created = await fetch(`${base}/api/wechat/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '超限投稿',
        content: '# 超限\n\n正文',
        cover: 'cover-oversize-1',
        rationale: bulky,
      }),
    });
    assert.equal(created.status, 413);
    const result = await created.json();
    assert.equal(result.code, 'PAYLOAD_TOO_LARGE');
    assert.match(String(result.error || ''), /请求体过大|16MB|wechat_upload_cover/);
  }, { env: { JSON_BODY_LIMIT: '512kb' } });
});

test('MCP can upload a cover by base64 and bind it when submitting', async () => {
  const png = drawConceptPng({ width: 400, height: 220, label: 'AGENT' });
  await withDraftServer(async ({ base }) => {
    const uploaded = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 21, method: 'tools/call',
        params: {
          name: 'wechat_upload_cover',
          arguments: { name: 'Agent封面', imageBase64: png.toString('base64') },
        },
      }),
    })).json();
    assert.equal(uploaded.result.isError, false);
    const cover = JSON.parse(uploaded.result.content[0].text);
    assert.ok(cover.coverId || cover.mediaId || cover.localId);

    const submitted = await (await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 22, method: 'tools/call',
        params: {
          name: 'wechat_submit_draft',
          arguments: {
            title: 'Agent带封面',
            content: '# Agent带封面\n\n正文',
            coverImageBase64: `data:image/png;base64,${png.toString('base64')}`,
          },
        },
      }),
    })).json();
    assert.equal(submitted.result.isError, false);
    const payload = JSON.parse(submitted.result.content[0].text);
    assert.equal(payload.status, 'pending');
    assert.ok(payload.cover);

    const listed = await (await fetch(`${base}/api/wechat/covers`)).json();
    assert.ok((listed.items ?? []).length >= 1);
  }, { thumbMediaId: '' });
});

test('evolution SSE pushes compact change events after a memory write', async () => {
  await withDraftServer(async ({ base }) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`${base}/api/wechat/evolution/events`, { signal: controller.signal });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/event-stream/);
      assert.equal(response.headers.get('x-accel-buffering'), 'no');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const connected = await reader.read();
      text += decoder.decode(connected.value, { stream: true });
      assert.match(text, /: connected/);

      const saved = await fetch(`${base}/api/wechat/evolution/standing-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '测试 SSE 变更通知规则', source: 'human' }),
      });
      assert.equal(saved.status, 201);
      const deadline = Date.now() + 3000;
      while (!text.includes('standingRules') && Date.now() < deadline) {
        const next = await reader.read();
        if (next.done) break;
        text += decoder.decode(next.value, { stream: true });
      }
      assert.match(text, /"type":"changed"/);
      assert.match(text, /"standingRules"/);
      assert.doesNotMatch(text, /"cohorts"/);
      await reader.cancel();
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  });
});
