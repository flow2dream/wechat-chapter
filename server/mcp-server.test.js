import test from 'node:test';
import assert from 'node:assert/strict';
import { createMcpServer } from './mcp-server.js';
import { createApiRequest, mcpTools } from './mcp-tools.js';

const names = mcpTools.map(tool => tool.name).sort();

test('initialize negotiates the protocol version and advertises tools', async () => {
  const server = createMcpServer({ tools: mcpTools, version: '2.0.0', instructions: '只读数据' });
  const response = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } } });
  assert.equal(response.result.protocolVersion, '2025-06-18');
  assert.equal(response.result.serverInfo.name, 'wechat-data');
  assert.equal(response.result.serverInfo.version, '2.0.0');
  assert.equal(response.result.instructions, '只读数据');
  assert.ok(response.result.capabilities.tools, '必须声明 tools 能力');
});

test('initialize falls back to a supported version for unknown requests', async () => {
  const server = createMcpServer({ tools: mcpTools, version: '2.0.0' });
  const response = await server.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
  assert.equal(response.result.protocolVersion, '2024-11-05');
});

test('tools/list exposes WeChat data tools and the draft upload tool', async () => {
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.deepEqual(response.result.tools.map(tool => tool.name).sort(), names);
  assert.deepEqual(names, [
    'wechat_analyze_wording', 'wechat_delete_submission', 'wechat_get_account', 'wechat_get_article', 'wechat_get_editorial', 'wechat_get_evolution_memory', 'wechat_get_skill', 'wechat_get_submission', 'wechat_list_articles', 'wechat_list_covers',
    'wechat_list_drafts', 'wechat_list_rejected_feedback', 'wechat_list_skills', 'wechat_list_submissions', 'wechat_list_sync_runs', 'wechat_overview',
    'wechat_propose_standing_rule', 'wechat_publisher_status', 'wechat_save_article_features', 'wechat_save_candidates', 'wechat_save_evolution_analysis', 'wechat_save_hypotheses', 'wechat_save_predictions', 'wechat_save_published_memory', 'wechat_submit_draft', 'wechat_top_articles', 'wechat_trend',
    'wechat_update_submission', 'wechat_upload_cover', 'wechat_upload_draft', 'wechat_upload_image',
  ]);
  for (const tool of response.result.tools) {
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} 必须有对象入参`);
    assert.ok(tool.description.length > 10, `${tool.name} 需要给 Agent 可读的说明`);
  }
});

test('unknown methods and notifications are handled per JSON-RPC', async () => {
  const server = createMcpServer({ tools: mcpTools });
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const unknown = await server.handle({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
  assert.equal(unknown.error.code, -32601);
});

test('list_articles maps filters to the REST query', async () => {
  const calls = [];
  const request = async (method, path) => {
    calls.push({ method, path });
    return { total: 1, items: [{ id: 'a-1', title: '文章', reads: 10 }] };
  };
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'wechat_list_articles', arguments: { query: 'AI', sort: 'reads', minReads: 5, limit: 500 } },
  }, { request });
  assert.equal(response.result.isError, false);
  const data = JSON.parse(response.result.content[0].text);
  assert.equal(data.total, 1);
  assert.equal(calls[0].method, 'GET');
  const url = new URL(calls[0].path, 'http://local');
  assert.equal(url.pathname, '/api/wechat/articles');
  assert.equal(url.searchParams.get('q'), 'AI');
  assert.equal(url.searchParams.get('sort'), 'reads');
  assert.equal(url.searchParams.get('minReads'), '5');
  assert.equal(url.searchParams.get('limit'), '200', 'limit 上限收敛到 200');
});

test('get_article encodes the id and carries the history limit', async () => {
  const calls = [];
  const request = async (method, path) => { calls.push({ method, path }); return { article: { id: 'a/1' } }; };
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'wechat_get_article', arguments: { articleId: 'a/1', historyLimit: 999 } },
  }, { request });
  assert.equal(response.result.isError, false);
  assert.equal(calls[0].path, '/api/wechat/articles/a%2F1?historyLimit=200');
});

test('tool failures carry errcode and action back to the agent', async () => {
  const request = async () => {
    const error = new Error('文章不存在或尚未采集');
    error.errcode = 404;
    error.action = '先用 wechat_list_articles 查找文章 ID';
    throw error;
  };
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({
    jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'wechat_get_article', arguments: { articleId: 'missing' } },
  }, { request });
  assert.equal(response.result.isError, true);
  const payload = JSON.parse(response.result.content[0].text);
  assert.equal(payload.errcode, 404);
  assert.match(payload.action, /wechat_list_articles/);
});

test('unknown tool names are reported instead of crashing', async () => {
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  assert.equal(response.result.isError, true);
  assert.match(JSON.parse(response.result.content[0].text).error, /未知工具/);
});

test('rejected feedback tools return original article and review note', async () => {
  const rejected = {
    id: 'sub-1',
    status: 'rejected',
    reviewNote: '标题党，且缺少可核实来源',
    rationale: '想蹭机器人热点',
    createdAt: '2026-12-02T01:00:00.000Z',
    reviewedAt: '2026-12-02T02:00:00.000Z',
    article: {
      title: '机器人爆了',
      author: 'BANG',
      digest: '摘要',
      content: '## 开头\n\n正文内容',
      cover: 'cover-1',
    },
  };
  const calls = [];
  const request = async (method, path) => {
    calls.push({ method, path });
    if (path.startsWith('/api/wechat/submissions?')) {
      return { items: [rejected], counts: { pending: 0, uploaded: 0, rejected: 1 } };
    }
    if (path === '/api/wechat/submissions/sub-1') return rejected;
    throw new Error(`unexpected ${method} ${path}`);
  };
  const server = createMcpServer({ tools: mcpTools });

  const listed = await server.handle({
    jsonrpc: '2.0', id: 20, method: 'tools/call',
    params: { name: 'wechat_list_rejected_feedback', arguments: { limit: 3 } },
  }, { request });
  assert.equal(listed.result.isError, false);
  const listedPayload = JSON.parse(listed.result.content[0].text);
  assert.equal(listedPayload.items[0].id, 'sub-1');
  assert.equal(listedPayload.items[0].reviewNote, '标题党，且缺少可核实来源');
  assert.equal(listedPayload.items[0].article.content, '## 开头\n\n正文内容');
  assert.match(calls[0].path, /status=rejected/);

  const got = await server.handle({
    jsonrpc: '2.0', id: 21, method: 'tools/call',
    params: { name: 'wechat_get_submission', arguments: { submissionId: 'sub-1' } },
  }, { request });
  const gotPayload = JSON.parse(got.result.content[0].text);
  assert.equal(gotPayload.feedback.rejected, true);
  assert.match(gotPayload.feedback.reason, /标题党/);
  assert.equal(gotPayload.article.title, '机器人爆了');
});

test('evolution memory tools read and write published snapshots', async () => {
  const calls = [];
  const memory = {
    path: 'DATA_DIR/article-evolution',
    publishedRecent: null,
    latestAnalysis: '',
    evolutionLog: '',
  };
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'GET' && path === '/api/wechat/evolution') return memory;
    if (method === 'PUT' && path === '/api/wechat/evolution/published-recent') {
      memory.publishedRecent = { syncedAt: body.syncedAt, items: body.items, baseline: body.baseline ?? {}, source: body.source };
      return { ok: true, publishedRecent: memory.publishedRecent };
    }
    if (method === 'PUT' && path === '/api/wechat/evolution/analysis') {
      memory.latestAnalysis = body.latestAnalysis;
      memory.evolutionLog = (body.points ?? []).join('\n');
      memory.apply = body.apply;
      return { ok: true, memory };
    }
    if (method === 'PUT' && path === '/api/wechat/evolution/features') {
      memory.features = body.items;
      return { ok: true, features: body.items, memory };
    }
    if (method === 'PUT' && path === '/api/wechat/evolution/hypotheses') {
      memory.hypotheses = body.hypotheses;
      return { ok: true, hypotheses: body.hypotheses, memory };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const server = createMcpServer({ tools: mcpTools });

  const got = await server.handle({
    jsonrpc: '2.0', id: 30, method: 'tools/call',
    params: { name: 'wechat_get_evolution_memory', arguments: {} },
  }, { request });
  assert.equal(JSON.parse(got.result.content[0].text).path, 'DATA_DIR/article-evolution');

  const saved = await server.handle({
    jsonrpc: '2.0', id: 31, method: 'tools/call',
    params: {
      name: 'wechat_save_published_memory',
      arguments: { syncedAt: 'now', source: 'test', items: [{ id: 'a1', title: 'T', likes: 0 }] },
    },
  }, { request });
  assert.equal(JSON.parse(saved.result.content[0].text).publishedRecent.items[0].id, 'a1');

  const analyzed = await server.handle({
    jsonrpc: '2.0', id: 32, method: 'tools/call',
    params: {
      name: 'wechat_save_evolution_analysis',
      arguments: {
        latestAnalysis: '# 复盘',
        points: [
          '《样例》「标题带日期」日期写成了年份，本篇改成今天的时刻',
          '《样例》「开篇给数字」数字没有主体，本篇写清是谁的数字',
          '《样例》「结尾写步骤」步骤是空话，本篇写成一个可点击动作',
        ],
        apply: '标题用今天的发布',
      },
    },
  }, { request });
  const analyzedPayload = JSON.parse(analyzed.result.content[0].text);
  assert.match(analyzedPayload.memory.latestAnalysis, /复盘/);
  assert.match(analyzedPayload.memory.evolutionLog, /标题带日期/);
  assert.equal(calls.at(-1).body.apply, '标题用今天的发布');
  assert.equal(calls.at(-1).body.points.length, 3);

  const features = await server.handle({
    jsonrpc: '2.0', id: 33, method: 'tools/call',
    params: {
      name: 'wechat_save_article_features',
      arguments: { items: [{ id: 'a1', topic: '工具更新', framework: '问题-方案-清单' }] },
    },
  }, { request });
  assert.equal(JSON.parse(features.result.content[0].text).features[0].topic, '工具更新');

  const hypotheses = await server.handle({
    jsonrpc: '2.0', id: 34, method: 'tools/call',
    params: {
      name: 'wechat_save_hypotheses',
      arguments: { hypotheses: [{ dimension: 'topic', claim: '工具更新比案例复盘阅读更高', status: 'supported', evidenceArticleIds: ['a1'] }] },
    },
  }, { request });
  assert.equal(JSON.parse(hypotheses.result.content[0].text).hypotheses[0].status, 'supported');

  assert.deepEqual(calls.map(call => `${call.method} ${call.path}`), [
    'GET /api/wechat/evolution',
    'PUT /api/wechat/evolution/published-recent',
    'PUT /api/wechat/evolution/analysis',
    'PUT /api/wechat/evolution/features',
    'PUT /api/wechat/evolution/hypotheses',
  ]);
});

test('wechat_get_skill and wechat_list_skills map to skills API', async () => {
  const calls = [];
  const request = async (method, path) => {
    calls.push({ method, path });
    if (path === '/api/skills') return { items: [{ id: 'wechat-article', revision: '2026-12-04T00:00:00.000Z' }] };
    if (path === '/api/skills/wechat-article') {
      return { id: 'wechat-article', path: 'SKILL.md', revision: '2026-12-04T00:00:00.000Z', content: '# skill', body: '# skill' };
    }
    if (path === '/api/skills/wechat-article?path=references%2Fexamples.md') {
      return { id: 'wechat-article', path: 'references/examples.md', content: 'examples' };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const server = createMcpServer({ tools: mcpTools });

  const listed = await server.handle({
    jsonrpc: '2.0', id: 40, method: 'tools/call',
    params: { name: 'wechat_list_skills', arguments: {} },
  }, { request });
  assert.equal(JSON.parse(listed.result.content[0].text).items[0].id, 'wechat-article');

  const main = await server.handle({
    jsonrpc: '2.0', id: 41, method: 'tools/call',
    params: { name: 'wechat_get_skill', arguments: {} },
  }, { request });
  assert.equal(JSON.parse(main.result.content[0].text).path, 'SKILL.md');

  const ref = await server.handle({
    jsonrpc: '2.0', id: 42, method: 'tools/call',
    params: { name: 'wechat_get_skill', arguments: { path: 'references/examples.md' } },
  }, { request });
  assert.equal(JSON.parse(ref.result.content[0].text).path, 'references/examples.md');
  assert.deepEqual(calls.map(call => call.path), [
    '/api/skills',
    '/api/skills/wechat-article',
    '/api/skills/wechat-article?path=references%2Fexamples.md',
  ]);
});

test('createApiRequest surfaces server error fields and parses JSON', async () => {
  const okFetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) });
  const request = createApiRequest({ baseUrl: 'http://127.0.0.1:3001', fetchImpl: okFetch });
  assert.deepEqual(await request('GET', '/api/wechat/articles'), { items: [] });

  const failFetch = async () => ({
    ok: false, status: 404,
    json: async () => ({ error: '文章不存在', errcode: 404, action: '检查文章 ID' }),
  });
  const failing = createApiRequest({ baseUrl: 'http://127.0.0.1:3001', fetchImpl: failFetch });
  await assert.rejects(failing('GET', '/api/wechat/articles/none'), error => {
    assert.equal(error.message, '文章不存在');
    assert.equal(error.errcode, 404);
    assert.equal(error.action, '检查文章 ID');
    return true;
  });
});

test('prediction and wording tools are wired', async () => {
  const calls = [];
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    if (method === 'PUT' && path === '/api/wechat/evolution/predictions') {
      return { ok: true, predictions: body.predictions };
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const server = createMcpServer({ tools: mcpTools });
  const saved = await server.handle({
    jsonrpc: '2.0', id: 40, method: 'tools/call',
    params: { name: 'wechat_save_predictions', arguments: { predictions: [{ dimension: 'topic', claim: '工具更新阅读更高', expectedLift: 0.2 }] } },
  }, { request });
  assert.equal(JSON.parse(saved.result.content[0].text).predictions[0].claim, '工具更新阅读更高');
  const wording = await server.handle({
    jsonrpc: '2.0', id: 41, method: 'tools/call',
    params: { name: 'wechat_analyze_wording', arguments: { text: '与此同时，不难发现这个方向值得关注。' } },
  }, { request });
  const wordingPayload = JSON.parse(wording.result.content[0].text);
  assert.ok(wordingPayload.aiSmell >= 0);
  assert.ok(wordingPayload.issues.some(issue => issue.code === 'TRANSITIONS'));
  assert.deepEqual(calls.map(call => `${call.method} ${call.path}`), ['PUT /api/wechat/evolution/predictions']);
});

test('复盘允许零条观察，规则提议保留假设范围并始终待确认', async () => {
  const server = createMcpServer({ tools: mcpTools });
  const calls = [];
  const request = async (method, path, body) => {
    calls.push({ method, path, body: JSON.parse(JSON.stringify(body)) });
    return { ok: true };
  };
  const call = async (name, args) => {
    const result = await server.handle({ jsonrpc:'2.0', id:50, method:'tools/call', params:{ name, arguments:args } }, { request });
    assert.equal(result.result.isError, false);
  };
  const scope = { days:30, basis:'72h', topic:'企业应用' };
  const review = { latestAnalysis:'没有足够样本', points:[], ...scope,
    hypotheses:[{ id:'existing',status:'pending' },{ dimension:'topic',claim:'企业应用高于工具更新' }] };
  await call('wechat_save_evolution_analysis', review);
  const proposal = { text:'企业应用优先说明适用条件', hypothesisId:'existing', ...scope };
  await call('wechat_propose_standing_rule', proposal);
  assert.deepEqual(calls, [
    { method:'PUT', path:'/api/wechat/evolution/analysis', body:review },
    { method:'POST', path:'/api/wechat/evolution/standing-rules', body:{ ...proposal, source:'repeated', propose:true, actor:'agent' } },
  ]);
  const schema = mcpTools.find(tool => tool.name === 'wechat_save_evolution_analysis').inputSchema;
  assert.deepEqual(schema.required, ['latestAnalysis','points']);
  assert.deepEqual(schema.properties.hypotheses.items.anyOf.map(option => option.required), [['id','status'],['dimension','claim']]);
});

test('Agent 复核、历史查询和两种投稿工具分别传递决策版本、意向与实际采用', async () => {
  const server = createMcpServer({tools:mcpTools});
  const calls = [];
  const request = async (method,path,body) => { calls.push({method,path,body}); return {status:'pending',submissionId:'one'}; };
  const call = async (name,args) => {
    const result = await server.handle({jsonrpc:'2.0',id:55,method:'tools/call',params:{name,arguments:args}},{request});
    assert.equal(result.result.isError,false);
  };
  const base = {decisionId:'decision',version:'revision',reason:'第一段已核对单位'};
  const decisionFeedback = [{...base,action:'try'}];
  const decisionLinks = [{...base,choice:'adopt'}];
  await call('wechat_get_evolution_memory',{decisionId:base.decisionId});
  assert.equal(calls[0].path,'/api/wechat/evolution/decisions/decision/history');
  await call('wechat_save_evolution_analysis',{latestAnalysis:'计划核实',points:[],decisionFeedback});
  assert.deepEqual(calls[1].body.decisionFeedback,decisionFeedback);
  for (const name of ['wechat_submit_draft','wechat_upload_draft']) {
    await call(name,{title:'文稿',content:'计量对象',cover:'cover',decisionLinks});
    assert.deepEqual(calls.at(-1).body.decisionLinks,decisionLinks);
  }
});
