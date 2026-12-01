import test from 'node:test';
import assert from 'node:assert/strict';
import { WechatPublisher } from './wechat-publisher.js';
import { createAgentService, recoverInterruptedWorkflows } from './agent.js';
import { drawConceptPng } from './illustration.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64');
const coverPng = drawConceptPng({ width: 400, height: 220, label: 'COVER' });
const jpeg = Buffer.concat([Buffer.from([255, 216, 255]), Buffer.from('jpeg-fixture-body')]);
const article = { title: '标题', author: '作者', digest: '摘要', content: '## 正文\n\n内容。' };

/** fetchImpl 只负责把请求映射成响应；断言在外面做。 */
function publisherWith(handler, options = {}) {
  const requests = [];
  const publisher = new WechatPublisher({
    appId: 'id', appSecret: 'secret', thumbMediaId: 'thumb',
    store: { getSetting: () => ({}) },
    fetchImpl: async (url, requestOptions = {}) => {
      requests.push({ url: String(url), options: requestOptions });
      return handler(new URL(String(url)), requestOptions);
    },
    ...options,
  });
  return { publisher, requests };
}
const ok = payload => ({ ok: true, status: 200, json: async () => payload });
const fail = (payload, status = 200) => ({ ok: status < 400, status, json: async () => payload });

test('validate requires credentials before touching the network', async () => {
  const bare = new WechatPublisher({ appId: '', appSecret: '' });
  await assert.rejects(bare.execute('validate', {}), /公众号接口未配置/);
  const { publisher, requests } = publisherWith(() => ok({ access_token: 't', expires_in: 7200 }));
  assert.deepEqual(await publisher.execute('validate', {}), { valid: true, mode: 'live' });
  assert.equal(requests.length, 1);
});

test('access_token failures surface the WeChat error message', async () => {
  const { publisher } = publisherWith(() => ok({ errcode: 40125, errmsg: 'invalid appsecret' }));
  await assert.rejects(publisher.execute('validate', {}), /invalid appsecret/);
  const http = publisherWith(() => fail({}, 500));
  await assert.rejects(http.publisher.execute('validate', {}), /获取公众号 access_token 失败（HTTP 500）/);
  // 缺 access_token 字段也是失败
  const empty = publisherWith(() => ok({ expires_in: 7200 }));
  await assert.rejects(empty.publisher.execute('validate', {}), /获取公众号 access_token 失败/);
});

test('access_token is cached until it nears expiry', async () => {
  let tokenCalls = 0;
  const { publisher } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) { tokenCalls += 1; return ok({ access_token: `t-${tokenCalls}`, expires_in: 7200 }); }
    return ok({ errcode: 0 });
  });
  await publisher.execute('deleteDraft', { mediaId: 'd1' });
  await publisher.execute('deleteDraft', { mediaId: 'd2' });
  assert.equal(tokenCalls, 1, '有效期内复用同一个 token');

  // expires_in 很短：每次都重新取
  tokenCalls = 0;
  const shortLived = publisherWith(url => {
    if (url.pathname.endsWith('/token')) { tokenCalls += 1; return ok({ access_token: `t-${tokenCalls}`, expires_in: 1 }); }
    return ok({ errcode: 0 });
  });
  await shortLived.publisher.execute('deleteDraft', { mediaId: 'd1' });
  await shortLived.publisher.execute('deleteDraft', { mediaId: 'd2' });
  assert.equal(tokenCalls, 2, 'expires_in 过短时不得复用');
});

test('concurrent refreshes share one token request (single-flight)', async () => {
  let tokenCalls = 0;
  const { publisher } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) {
      tokenCalls += 1;
      // 让第二个并发调用有机会也发起刷新：如果实现没有单飞，tokenCalls 会是 2。
      return new Promise(resolve => setTimeout(() => resolve(ok({ access_token: `t-${tokenCalls}`, expires_in: 7200 })), 20));
    }
    return ok({ errcode: 0 });
  });
  const [first, second] = await Promise.all([
    publisher.execute('deleteDraft', { mediaId: 'd1' }),
    publisher.execute('deleteDraft', { mediaId: 'd2' }),
  ]);
  assert.equal(tokenCalls, 1, '并发过期时只允许一次 token 刷新');
  assert.deepEqual(first, { ok: true, mediaId: 'd1', mode: 'live' });
  assert.deepEqual(second, { ok: true, mediaId: 'd2', mode: 'live' });
});

test('a token-state error (40001) refreshes the token and retries once', async () => {
  let tokenCalls = 0;
  let draftCalls = 0;
  const tokens = ['stale-token', 'fresh-token'];
  const { publisher, requests } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) { tokenCalls += 1; return ok({ access_token: tokens[tokenCalls - 1] ?? 't', expires_in: 7200 }); }
    draftCalls += 1;
    // 第一次（旧 token）被微信判为失效；刷新后重试必须成功。
    if (draftCalls === 1) return ok({ errcode: 40001, errmsg: 'invalid credential / access_token expired' });
    return ok({ media_id: `draft-${draftCalls}` });
  });
  const result = await publisher.execute('createDraft', { article });
  assert.equal(result.draftId, 'draft-2', '40001 后必须用新 token 重试成功');
  assert.equal(tokenCalls, 2, '旧 token 失效后重新刷新一次');
  assert.equal(draftCalls, 2);
  const draftRequests = requests.filter(item => item.url.includes('draft/add')).map(item => String(new URL(item.url).searchParams.get('access_token')));
  assert.deepEqual(draftRequests, ['stale-token', 'fresh-token'], '重试必须携带刷新后的 token');
});

test('a 40001 retry that still fails surfaces the error and does not loop', async () => {
  let tokenCalls = 0;
  let draftCalls = 0;
  const { publisher } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) { tokenCalls += 1; return ok({ access_token: `t-${tokenCalls}`, expires_in: 7200 }); }
    draftCalls += 1;
    return ok({ errcode: 40001, errmsg: 'invalid credential / access_token expired' });
  });
  await assert.rejects(publisher.execute('createDraft', { article }), /invalid credential/);
  assert.equal(draftCalls, 2, '只重试一次，不无限循环');
  assert.equal(tokenCalls, 2);
});

test('non-token errors are not retried', async () => {
  let draftCalls = 0;
  const { publisher } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't', expires_in: 7200 });
    draftCalls += 1;
    return ok({ errcode: 40007, errmsg: 'invalid media_id' });
  });
  await assert.rejects(publisher.execute('createDraft', { article }), /invalid media_id/);
  assert.equal(draftCalls, 1, '非 token 类错误直接抛出');
});

test('createDraft rejects missing covers and propagates WeChat errors', async () => {
  const noCover = new WechatPublisher({ appId: 'id', appSecret: 'secret', thumbMediaId: '', fetchImpl: async () => ok({ access_token: 't' }) });
  await assert.rejects(noCover.execute('createDraft', { article }), /缺少草稿封面/);

  const { publisher } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ errcode: 40007, errmsg: 'invalid media_id' });
  });
  await assert.rejects(publisher.execute('createDraft', { article }), /invalid media_id/);

  // 返回成功但没有 media_id
  const noMedia = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ errcode: 0 });
  });
  await assert.rejects(noMedia.publisher.execute('createDraft', { article }), /未返回草稿 media_id/);

  // 正文图片上传：返回非 qpic.cn 域名 → 必须失败且保留原文
  const badImage = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    if (url.pathname.endsWith('/uploadimg')) return ok({ url: 'https://evil.example.com/x.png' });
    return ok({ media_id: 'm' });
  });
  const withMedia = { ...article, content: '![](/api/media/11111111-2222-3333-4444-555555555555/file)' };
  await assert.rejects(badImage.publisher.execute('createDraft', { article: withMedia }), /正文图片上传失败|EACCES|ENOENT|no such file|Cannot/i);
});

test('submitPublish and queryPublishStatus map WeChat responses', async () => {
  const missingPublishId = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ errcode: 0 });
  });
  await assert.rejects(missingPublishId.publisher.execute('submitPublish', { draftId: 'd' }), /未返回 publish_id/);

  const statuses = [[0, 'succeeded'], [1, 'publishing'], [2, 'failed'], [3, 'failed'], [4, 'failed'], [5, 'succeeded'], [6, 'failed'], [99, 'unknown']];
  for (const [publishStatus, expected] of statuses) {
    const { publisher } = publisherWith(url => {
      if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
      return ok({ publish_status: publishStatus, article_id: 'art-1' });
    });
    const result = await publisher.execute('queryPublishStatus', { publicationId: 'p1' });
    assert.equal(result.status, expected, `publish_status=${publishStatus}`);
    assert.equal(result.articleId, 'art-1');
  }

  // 成功后文章被删除（5）要带上说明
  const deletedAfter = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ publish_status: 5 });
  });
  const result = await deletedAfter.publisher.execute('queryPublishStatus', { publicationId: 'p1' });
  assert.equal(result.failReason, '发布成功后文章已被删除');
  // 显式 fail_reason 优先
  const explicit = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ publish_status: 2, fail_reason: '内容不合规' });
  });
  assert.equal((await explicit.publisher.execute('queryPublishStatus', { publicationId: 'p1' })).failReason, '内容不合规');
});

test('listDrafts clamps offset/count and normalises missing fields', async () => {
  const { publisher, requests } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ total_count: 5, item_count: 2, item: [{ media_id: 'm1', update_time: 1, content: { news: [{ title: '标题一' }] } }, { media_id: 'm2' }] });
  });
  const listed = await publisher.execute('listDrafts', { offset: -10, count: 999 });
  assert.equal(listed.offset, 0);
  assert.equal(listed.count, 20, 'count 上限 20');
  assert.deepEqual(listed.items, [
    { mediaId: 'm1', updateTime: 1, title: '标题一' },
    { mediaId: 'm2', updateTime: undefined, title: '' },
  ]);
  const batch = requests.find(item => item.url.includes('draft/batchget'));
  assert.match(batch.url, /offset=0/);
  assert.match(batch.url, /count=20/);

  // 空响应：total_count 回落到条目数
  const empty = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({});
  });
  const none = await empty.publisher.execute('listDrafts', {});
  assert.deepEqual(none.items, []);
  assert.equal(none.totalCount, 0);
});

test('deleteDraft validates media_id and reports success', async () => {
  const { publisher, requests } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ errcode: 0 });
  });
  await assert.rejects(publisher.execute('deleteDraft', {}), /media_id/);
  await assert.rejects(publisher.execute('deleteDraft', { mediaId: '   ' }), /media_id/);
  assert.deepEqual(await publisher.execute('deleteDraft', { mediaId: 'm1' }), { ok: true, mediaId: 'm1', mode: 'live' });
  const remove = requests.find(item => item.url.includes('draft/delete'));
  assert.deepEqual(JSON.parse(remove.options.body), { media_id: 'm1' });
});

test('uploadCover enforces size, magic bytes and WeChat acceptance', async () => {
  const { publisher, requests } = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ media_id: 'cover-1', url: 'http://mmbiz.qpic.cn/x' });
  });
  await assert.rejects(publisher.execute('uploadCover', { buffer: Buffer.alloc(0) }), /8MB 以内的 PNG\/JPEG/);
  await assert.rejects(publisher.execute('uploadCover', { buffer: Buffer.alloc(11) }), /8MB 以内的 PNG\/JPEG/);
  await assert.rejects(publisher.execute('uploadCover', { buffer: Buffer.from('this is not an image at all') }), /仅接受 PNG\/JPEG|仅支持 PNG\/JPEG/);
  await assert.rejects(publisher.execute('uploadCover', { buffer: Buffer.alloc(8 * 1024 * 1024 + 1) }), /8MB 以内/);
  await assert.rejects(publisher.execute('uploadCover', { buffer: png }), /封面过小/);
  await assert.rejects(publisher.execute('uploadCover', { buffer: jpeg }), /JPEG 图片损坏|封面过小/);

  const uploadedPng = await publisher.execute('uploadCover', { buffer: coverPng });
  assert.equal(uploadedPng.mediaId, 'cover-1');
  // http 一律升级到 https
  assert.equal(uploadedPng.url, 'https://mmbiz.qpic.cn/x');

  const formPosts = requests.filter(item => item.url.includes('add_material'));
  assert.equal(formPosts.length, 1);
  assert.ok(formPosts[0].options.body instanceof FormData);

  // 微信拒绝时必须把原因透出
  const rejected = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ errcode: 40004, errmsg: 'invalid file type' });
  });
  await assert.rejects(rejected.publisher.execute('uploadCover', { buffer: coverPng }), /invalid file type/);
  // 成功但缺 media_id 也是失败
  const noId = publisherWith(url => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    return ok({ errcode: 0 });
  });
  await assert.rejects(noId.publisher.execute('uploadCover', { buffer: coverPng }), /封面素材上传失败/);
});

test('an unsupported publisher action is rejected explicitly', async () => {
  const { publisher } = publisherWith(() => ok({ access_token: 't' }));
  await assert.rejects(publisher.execute('launchRocket', {}), /Unsupported publisher action: launchRocket/);
});

test('createDraft renders styled articles and plain markdown without images', async () => {
  const bodies = [];
  const { publisher } = publisherWith((url, options) => {
    if (url.pathname.endsWith('/token')) return ok({ access_token: 't' });
    bodies.push(JSON.parse(options.body).articles[0]);
    return ok({ media_id: `draft-${bodies.length}` });
  });
  await publisher.execute('createDraft', { article: { ...article, styleId: 'magazine' } });
  await publisher.execute('createDraft', { article });
  assert.equal(bodies.length, 2);
  // 样式渲染与 markdown 转换都必须产出非空 HTML
  assert.ok(bodies[0].content.includes('<'));
  assert.ok(bodies[1].content.includes('<'));
  assert.ok(!bodies[1].content.includes('/api/media/'), '没有图片时不应出现本地图片地址');
  assert.equal(bodies[0].thumb_media_id, 'thumb');
});

// ── agent 分支 ─────────────────────────────────────────────────────────────
function memoryStore({ workflows = [], articles = [], topics = [], setting = null } = {}) {
  const flows = new Map(workflows.map(item => [item.id, structuredClone(item)]));
  const arts = new Map(articles.map(item => [item.id, structuredClone(item)]));
  const tops = new Map(topics.map(item => [item.id, structuredClone(item)]));
  const audits = [];
  const clone = value => (value === undefined ? value : structuredClone(value));
  return {
    audits,
    workflows: () => [...flows.values()].map(clone),
    getWorkflow: id => clone(flows.get(id)),
    saveWorkflow: workflow => { const next = { ...clone(workflow), updatedAt: new Date().toISOString() }; flows.set(next.id, next); return clone(next); },
    topics: () => [...tops.values()].map(clone),
    getTopic: id => clone(tops.get(id)),
    saveTopic: topic => { const next = clone(topic); tops.set(next.id, next); return clone(next); },
    getArticle: id => clone(arts.get(id)),
    saveArticle: item => { const next = { ...clone(item), updatedAt: new Date().toISOString() }; arts.set(next.id, next); return clone(next); },
    getSetting: (key, fallback = null) => (key === 'account' ? clone(setting) : fallback),
    saveSetting: () => {},
    addAudit: event => audits.push(clone(event)),
  };
}

const baseWorkflow = overrides => ({
  id: 'flow-1', kind: 'content_request', prompt: '写一篇效率文章', status: 'unknown', steps: [], approvals: [],
  createdAt: '2026-11-07T00:00:00.000Z',
  inputSnapshot: { articleOptions: {}, prompt: '写一篇效率文章', topicId: null, accountProfile: '' },
  result: { articleId: 'article-1' }, publication: null, ...overrides,
});

test('reconcile leaves non-hinted publications without a draft as a 400', async () => {
  const store = memoryStore({ workflows: [baseWorkflow({ id: 'flow-bare', status: 'unknown', publication: { status: 'unknown' } })] });
  let queries = 0;
  const agent = createAgentService({ registry: { invoke: async () => { queries += 1; return { status: 'succeeded' }; } }, store, modelGateway: {} });
  const result = await agent.reconcileTask('flow-bare');
  assert.equal(result.httpStatus, 400);
  assert.match(result.body.error, /没有可核对的发布记录/);
  assert.equal(queries, 0, '没有 publicationId 时绝不能查询外部接口');
  assert.equal(store.getWorkflow('flow-bare').status, 'unknown', '不得擅自改状态');
});

test('reconcile treats a query failure as 502/unknown and audits it', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-q', status: 'reconciling', publication: { draftId: 'd1', status: 'reconciling', publicationId: 'pub-1' } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({ registry: { invoke: async () => { throw new Error('公众号超时'); } }, store, modelGateway: {} });
  const result = await agent.reconcileTask('flow-q');
  assert.equal(result.httpStatus, 502);
  assert.match(result.body.error, /公众号超时/);
  assert.equal(result.body.workflow.status, 'unknown');
  assert.equal(result.body.workflow.publication.status, 'unknown');
  assert.equal(result.body.workflow.publication.checkedAt, result.body.workflow.publication.checkedAt);
  assert.ok(store.audits.some(item => item.action === 'publication.reconciled' && /查询失败/.test(item.detail)));
  // 查询失败不等于发布失败：文章状态不能被改写
  assert.equal(store.getArticle('article-1').status, '待审核');
});

test('reconcile clears a previous hint once it can query again', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({
      id: 'flow-hint', status: 'unknown',
      publication: { draftId: 'd1', status: 'unknown', publicationId: 'pub-1' },
      reconcileHint: { message: '旧的提示', draftId: 'd1', at: '2026-11-06T00:00:00.000Z' },
    })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({ registry: { invoke: async () => ({ status: 'succeeded' }) }, store, modelGateway: {} });
  const result = await agent.reconcileTask('flow-hint');
  assert.equal(result.httpStatus, 200);
  assert.equal(result.body.workflow.reconcileHint, undefined, '成功后必须清掉旧的核对提示');
  assert.equal(store.getArticle('article-1').status, '已发布');
});

test('approveTask rejects workflows that are not awaiting approval and cancels on reject', async () => {
  const store = memoryStore({
    workflows: [
      baseWorkflow({ id: 'flow-failed', status: 'failed', publication: { draftId: 'd1', status: 'unknown' } }),
      baseWorkflow({ id: 'flow-review', status: 'awaiting_approval', publication: { draftId: 'd2', status: 'awaiting_approval', draftIdempotencyKey: 'a', publishIdempotencyKey: 'b' } }),
    ],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({ registry: { invoke: async () => ({ status: 'succeeded' }) }, store, modelGateway: {} });
  await assert.rejects(agent.approveTask('flow-failed', 'approve'), /任务当前不在待审批状态/);
  await assert.rejects(agent.approveTask('missing', 'approve'), /任务当前不在待审批状态/);

  const cancelled = await agent.approveTask('flow-review', 'reject');
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.publication.status, 'rejected');
  assert.equal(store.getArticle('article-1').status, '退回修改');
  assert.ok(cancelled.steps.some(step => step.name === '审批未通过'));
  assert.ok(store.audits.some(item => item.action === 'publication.reject'));
});

test('approveTask records an unresolved submission as unknown and never marks it published', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-throw', status: 'awaiting_approval', publication: { draftId: 'd1', status: 'awaiting_approval', draftIdempotencyKey: 'a', publishIdempotencyKey: 'b' } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({
    registry: { invoke: async (_id, action) => { if (action === 'submitPublish') throw new Error('网关超时'); return { status: 'succeeded' }; } },
    store, modelGateway: {},
  });
  const result = await agent.approveTask('flow-throw', 'approve');
  assert.equal(result.status, 'unknown');
  assert.equal(result.publication.status, 'unknown');
  assert.equal(store.getArticle('article-1').status, '待审核', '结果未知时绝不能标记为已发布');
  assert.ok(result.steps.some(step => step.name === '发布结果待确认'));
  assert.ok(result.steps.some(step => /提交结果不确定/.test(step.detail)));
});

test('recoverInterruptedWorkflows ignores terminal states and returns ids', () => {
  const store = memoryStore({ workflows: [
    baseWorkflow({ id: 'a', status: 'planning', steps: [{ id: 's', status: 'running', name: '规划', detail: '进行中' }] }),
    baseWorkflow({ id: 'b', status: 'validating', steps: [{ id: 's', status: 'completed', name: '质检', detail: '完成' }] }),
    baseWorkflow({ id: 'c', status: 'succeeded', steps: [] }),
    baseWorkflow({ id: 'd', status: 'failed', steps: [] }),
    baseWorkflow({ id: 'e', status: 'cancelled', steps: [] }),
    baseWorkflow({ id: 'f', status: 'draft_ready', steps: [] }),
  ] });
  const recovered = recoverInterruptedWorkflows({ store, at: '2026-11-07T09:00:00.000Z' });
  assert.deepEqual(recovered.sort(), ['a', 'b']);
  // validating 没有 running step：仍然要标失败并追加记录，避免任务永远显示运行中
  assert.equal(store.getWorkflow('b').status, 'failed');
  assert.equal(store.getWorkflow('b').steps.at(-1).name, '应用重启');
  assert.equal(store.getWorkflow('b').steps[0].status, 'completed', '已完成步骤不得被改写');
  assert.equal(store.getWorkflow('c').status, 'succeeded');
  assert.equal(store.audits.filter(item => item.action === 'workflow.interrupted').length, 2);
});
test('createDraft falls back to an uploaded cover and rejects external images explicitly', async () => {
  const requests = [];
  const publisher = new WechatPublisher({
    appId: 'id', appSecret: 'secret', thumbMediaId: '',
    store: { getSetting: (key, fallback) => key === 'wechat.covers' ? [{ mediaId: 'cover-from-library' }] : fallback, saveSetting: () => {} },
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), body: options.body });
      const route = new URL(String(url)).pathname;
      if (route.endsWith('/token')) return ok({ access_token: 't' });
      if (route.endsWith('/draft/add')) return ok({ media_id: 'draft' });
      return ok({});
    },
  });
  const result = await publisher.execute('createDraft', { article });
  assert.equal(result.draftId, 'draft');
  const draft = requests.find(item => item.url.includes('/draft/add'));
  assert.equal(JSON.parse(draft.body).articles[0].thumb_media_id, 'cover-from-library');
  await assert.rejects(
    publisher.execute('createDraft', { article: { ...article, content: '![外部图](https://cdn.example.com/a.png)' } }),
    /正文包含外部图片.*本软件素材库/,
  );
  // 普通超链接不在图片拦截范围内。
  const withLink = await publisher.execute('createDraft', { article: { ...article, content: '[参考资料](https://example.com/doc)' } });
  assert.equal(withLink.draftId, 'draft');
});

test('正文图片复用已上传的微信 URL，首次上传会写入缓存', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { saveMedia } = await import('./article-media.js');
  const previous = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'publisher-image-cache-'));
  process.env.DATA_DIR = dir;
  try {
    const image = saveMedia(png, { name: '插图' });
    const cache = {};
    const saved = [];
    let uploads = 0;
    let draftBody;
    const publisher = new WechatPublisher({
      appId: 'id', appSecret: 'secret', thumbMediaId: 'cover',
      store: { getSetting: (key, fallback) => key === 'wechat.imageUrls' ? cache : fallback, saveSetting: (key, value) => saved.push({ key, value }) },
      fetchImpl: async (url, options) => {
        const route = new URL(String(url)).pathname;
        if (route.endsWith('/token')) return ok({ access_token: 't' });
        if (route.endsWith('/uploadimg')) { uploads += 1; return ok({ url: 'http://mmbiz.qpic.cn/demo/cached' }); }
        draftBody = JSON.parse(options.body);
        return ok({ media_id: 'draft' });
      },
    });
    const draftArticle = { ...article, styleId: 'clean', content: `![说明](${image.url})` };
    await publisher.execute('createDraft', { article: draftArticle });
    assert.equal(uploads, 1);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].value[`id:${image.id}`], 'https://mmbiz.qpic.cn/demo/cached');
    assert.match(draftBody.articles[0].content, /https:\/\/mmbiz\.qpic\.cn\/demo\/cached/);
    await publisher.execute('createDraft', { article: draftArticle });
    assert.equal(uploads, 1, '第二次创建草稿复用缓存，不再上传同一张图');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous;
  }
});

test('createDraft 同步无 /file 后缀的本机图，并保留已有 qpic 图与 thumbMediaId', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { saveMedia } = await import('./article-media.js');
  const previous = process.env.DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'publisher-image-nofile-'));
  process.env.DATA_DIR = dir;
  try {
    const image = saveMedia(png, { name: '插图' });
    let uploads = 0;
    let draftBody;
    const { publisher } = publisherWith((url, options) => {
      const route = url.pathname;
      if (route.endsWith('/token')) return ok({ access_token: 't' });
      if (route.endsWith('/uploadimg')) { uploads += 1; return ok({ url: 'https://mmbiz.qpic.cn/demo/new' }); }
      draftBody = JSON.parse(options.body);
      return ok({ media_id: 'draft-keep' });
    });
    const localOnly = await publisher.execute('createDraft', {
      article: { ...article, content: `前言\n\n![说明](/api/media/${image.id})\n\n结尾` },
    });
    assert.equal(localOnly.draftId, 'draft-keep');
    assert.equal(localOnly.thumbMediaId, 'thumb');
    assert.equal(uploads, 1);
    assert.match(draftBody.articles[0].content, /https:\/\/mmbiz\.qpic\.cn\/demo\/new/);
    assert.doesNotMatch(draftBody.articles[0].content, /\/api\/media\//);

    const qpicOnly = await publisher.execute('createDraft', {
      article: { ...article, content: '已有图\n\n![旧图](https://mmbiz.qpic.cn/mmbiz_jpg/already.png)\n\n文字' },
    });
    assert.equal(qpicOnly.draftId, 'draft-keep');
    assert.equal(uploads, 1, 'qpic 图不再重复上传');
    assert.match(draftBody.articles[0].content, /https:\/\/mmbiz\.qpic\.cn\/mmbiz_jpg\/already\.png/);
    assert.match(draftBody.articles[0].content, /<img /i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous;
  }
});

test('an unresolved submission schedules automatic reconciliation with a backoff', async () => {
  // 提交成功但首次状态查询仍是中间态：进入 unknown，并安排 3 分钟后自动核对。
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-mid', status: 'awaiting_approval', publication: { draftId: 'd1', status: 'awaiting_approval', draftIdempotencyKey: 'a', publishIdempotencyKey: 'b' } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({
    registry: { invoke: async (_id, action) => {
      if (action === 'submitPublish') return { publicationId: 'pub-1', status: 'accepted' };
      return { status: 'publishing' };
    } },
    store, modelGateway: {},
  });
  const result = await agent.approveTask('flow-mid', 'approve');
  assert.equal(result.status, 'unknown');
  assert.equal(result.publication.publicationId, 'pub-1');
  assert.equal(result.publication.reconcileAttempts, 0);
  assert.ok(result.publication.nextReconcileAt, '未定结果必须安排自动核对时间');
  assert.ok(result.steps.some(step => step.name === '核对发布状态' && /已安排自动核对/.test(step.detail)));

  // 自动核对仍然查不到定论：推进退避，计次 +1，时间推后。
  const second = await agent.reconcileTask('flow-mid', { actor: 'scheduler' });
  assert.equal(second.httpStatus, 200);
  const after = store.getWorkflow('flow-mid');
  assert.equal(after.status, 'unknown');
  assert.equal(after.publication.reconcileAttempts, 1);
  assert.ok(Date.parse(after.publication.nextReconcileAt) > Date.parse(result.publication.nextReconcileAt), '退避时间必须比上一轮更晚');
  assert.ok(store.audits.some(event => event.action === 'publication.reconciled' && event.actor === 'scheduler'), '自动核对的审计要能和人工核对区分');
});

test('a submission that throws after acceptance still schedules reconciliation by publish id', async () => {
  // 提交抛错但 publicationId 已写入：只查不重发，同样安排自动核对。
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-throw-sched', status: 'awaiting_approval', publication: { draftId: 'd1', status: 'awaiting_approval', draftIdempotencyKey: 'a', publishIdempotencyKey: 'b', publicationId: 'pub-x' } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({
    registry: { invoke: async (_id, action) => { if (action === 'submitPublish') throw new Error('网关超时'); return { status: 'succeeded' }; } },
    store, modelGateway: {},
  });
  const result = await agent.approveTask('flow-throw-sched', 'approve');
  assert.equal(result.status, 'unknown');
  assert.ok(result.publication.nextReconcileAt, '已有 publicationId 的未知结果也要安排自动核对');
  assert.equal(result.publication.reconcileAttempts, 0);
});

test('repeated unknown results stop automatic reconciliation after the retry cap', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-cap', status: 'unknown', publication: { draftId: 'd1', status: 'unknown', publicationId: 'pub-cap', reconcileAttempts: 5 } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({
    registry: { invoke: async () => ({ status: 'publishing' }) },
    store, modelGateway: {},
  });
  const result = await agent.reconcileTask('flow-cap');
  assert.equal(result.httpStatus, 200);
  const after = store.getWorkflow('flow-cap');
  assert.equal(after.publication.autoReconcileStopped, true);
  assert.equal(after.publication.nextReconcileAt, undefined, '停用后不得再排队自动核对');
  assert.ok(after.steps.some(step => step.name === '自动核对已停止' && /不再自动查询/.test(step.detail)), '停用必须留下明确说明');
});

test('a settled reconcile result clears the automatic schedule', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-ok', status: 'unknown', publication: { draftId: 'd1', status: 'unknown', publicationId: 'pub-ok', nextReconcileAt: '2026-11-07T10:00:00.000Z', reconcileAttempts: 2 } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({
    registry: { invoke: async () => ({ status: 'succeeded' }) },
    store, modelGateway: {},
  });
  const result = await agent.reconcileTask('flow-ok');
  assert.equal(result.httpStatus, 200);
  const after = store.getWorkflow('flow-ok');
  assert.equal(after.status, 'succeeded');
  assert.equal(after.publication.nextReconcileAt, undefined, '结果落定后自动核对安排必须清除');
  assert.equal(after.publication.reconcileAttempts, undefined);
  assert.equal(store.getArticle('article-1').status, '已发布');
});

test('subscription accounts are blocked from submitPublish with 48001 guidance', async () => {
  const { publisher, requests } = publisherWith(() => ok({}), { store: { getSetting: () => ({ type: '订阅号' }) } });
  await assert.rejects(
    publisher.execute('submitPublish', { draftId: 'draft-1' }),
    error => {
      assert.equal(error.errcode, 48001);
      assert.match(error.action, /仅生成草稿/);
      return true;
    },
  );
  assert.equal(requests.length, 0, '订阅号在提交前就被拦住，不应发起网络请求');
});

test('draft-only accounts finish at draft_ready without calling the publish API', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-draft-only', status: 'awaiting_approval', publication: { draftId: 'd1', status: 'awaiting_approval', draftIdempotencyKey: 'a', publishIdempotencyKey: 'b' } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
    setting: { type: '服务号', publishMode: 'draft_only' },
  });
  let submits = 0;
  const agent = createAgentService({
    registry: { invoke: async (_id, action) => { if (action === 'submitPublish') submits += 1; return { status: 'succeeded' }; } },
    store, modelGateway: {},
  });
  const result = await agent.approveTask('flow-draft-only', 'approve');
  assert.equal(result.status, 'draft_ready');
  assert.equal(result.publication.status, 'draft_only');
  assert.equal(submits, 0, '仅草稿模式不能提交发布');
  assert.ok(result.steps.some(step => step.name === '仅草稿模式' && /草稿箱/.test(step.detail)), '必须告诉用户去后台手动发布');
  assert.ok(store.audits.some(event => event.action === 'publication.draft_only'));
  assert.equal(result.publication.nextReconcileAt, undefined, '仅草稿模式不会产生待核对状态');
});

test('subscription accounts are draft-only even when the stored mode says auto', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-sub', status: 'awaiting_approval', publication: { draftId: 'd1', status: 'awaiting_approval', draftIdempotencyKey: 'a', publishIdempotencyKey: 'b' } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
    setting: { type: '订阅号', publishMode: 'auto' },
  });
  let submits = 0;
  const agent = createAgentService({
    registry: { invoke: async () => { submits += 1; return { status: 'succeeded' }; } },
    store, modelGateway: {},
  });
  const result = await agent.approveTask('flow-sub', 'approve');
  assert.equal(result.status, 'draft_ready');
  assert.equal(submits, 0);
});

test('a WeChat error code marks the publication failed instead of unknown', async () => {
  const store = memoryStore({
    workflows: [baseWorkflow({ id: 'flow-rejected', status: 'awaiting_approval', publication: { draftId: 'd1', status: 'awaiting_approval', draftIdempotencyKey: 'a', publishIdempotencyKey: 'b' } })],
    articles: [{ id: 'article-1', status: '待审核', title: 't' }],
  });
  const agent = createAgentService({
    registry: { invoke: async (_id, action) => {
      if (action === 'submitPublish') {
        // 微信明确拒绝：带 errcode 的错误不应该被当成「结果未知」排队自动核对。
        const error = new Error('[48001] 公众号未获得该接口权限');
        error.errcode = 48001;
        error.action = '订阅号不能调用发布接口，请在设置页改为仅生成草稿';
        throw error;
      }
      return { status: 'succeeded' };
    } },
    store, modelGateway: {},
  });
  const result = await agent.approveTask('flow-rejected', 'approve');
  assert.equal(result.status, 'failed');
  assert.equal(result.publication.status, 'failed');
  assert.equal(result.publication.lastError.errcode, 48001);
  assert.match(result.steps.at(-1).detail, /订阅号不能调用发布接口/);
  assert.equal(result.publication.nextReconcileAt, undefined, '明确拒绝不需要自动核对');
  assert.ok(store.audits.some(event => event.action === 'publication.approve'));
});
