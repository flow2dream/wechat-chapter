import test from 'node:test';
import assert from 'node:assert/strict';
import { createMcpServer } from './mcp-server.js';
import { createApiRequest, mcpTools } from './mcp-tools.js';

function fakeApi(handler) {
  const calls = [];
  const request = async (method, path, body) => {
    calls.push({ method, path, body });
    return handler(method, path, body);
  };
  return { calls, request };
}

test('initialize negotiates the protocol version and advertises tools', async () => {
  const { request } = fakeApi(async () => ({}));
  const server = createMcpServer({ tools: mcpTools, version: '1.2.3' });
  const response = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } } }, { request });
  assert.equal(response.result.protocolVersion, '2025-06-18');
  assert.equal(response.result.serverInfo.name, 'gaoxu-wechat');
  assert.equal(response.result.serverInfo.version, '1.2.3');
  assert.ok(response.result.capabilities.tools, '必须声明 tools 能力');
});

test('initialize falls back to a supported version for unknown requests', async () => {
  const server = createMcpServer({ tools: mcpTools, version: '1.2.3' });
  const response = await server.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } });
  assert.equal(response.result.protocolVersion, '2024-11-05');
});

test('tools/list returns every tool with a JSON schema', async () => {
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const names = response.result.tools.map(tool => tool.name);
  assert.deepEqual(names.sort(), [
    'gaoxu_approve_task', 'gaoxu_cancel_schedule', 'gaoxu_create_task', 'gaoxu_get_account',
    'gaoxu_get_article', 'gaoxu_get_task', 'gaoxu_list_articles', 'gaoxu_list_tasks',
    'gaoxu_list_topics', 'gaoxu_reconcile_task',
  ]);
  for (const tool of response.result.tools) {
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} 必须有对象入参`);
    assert.ok(tool.description.length > 10, `${tool.name} 需要给 Agent 可读的说明`);
  }
  const create = response.result.tools.find(tool => tool.name === 'gaoxu_create_task');
  assert.deepEqual(create.inputSchema.anyOf, [{ required: ['prompt'] }, { required: ['topicId'] }]);
});

test('unknown methods and notifications are handled per JSON-RPC', async () => {
  const server = createMcpServer({ tools: mcpTools });
  const notification = await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notification, null, '通知不应有响应');
  const unknown = await server.handle({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
  assert.equal(unknown.error.code, -32601);
});

test('create_task maps arguments to the REST contract and returns JSON text', async () => {
  const { calls, request } = fakeApi(async (method, path) => {
    assert.equal(method, 'POST');
    assert.equal(path, '/api/tasks');
    return { workflow: { id: 'w-1', status: 'created' } };
  });
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'gaoxu_create_task', arguments: { prompt: '写一篇日报', articleOptions: { styleId: 'clean' } } },
  }, { request });
  assert.equal(response.result.isError, false);
  assert.deepEqual(JSON.parse(response.result.content[0].text), { workflow: { id: 'w-1', status: 'created' } });
  assert.equal(calls[0].body.prompt, '写一篇日报');
  assert.deepEqual(calls[0].body.articleOptions, { styleId: 'clean' });
});

test('get_task hides step payloads unless asked', async () => {
  const workflow = {
    id: 'w-2', prompt: '任务', status: 'awaiting_approval', createdAt: '2026-11-01T00:00:00.000Z',
    steps: [{ name: '创建草稿', status: 'completed', at: '2026-11-01T00:01:00.000Z', detail: 'ok', input: { big: 'payload' }, output: { media: 'id' } }],
    publication: { draftId: 'd-2', status: 'awaiting_approval' }, result: { articleId: 'a-2' },
  };
  const server = createMcpServer({ tools: mcpTools });
  const lean = await server.handle({
    jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'gaoxu_get_task', arguments: { taskId: 'w-2' } },
  }, { request: async () => workflow });
  const leanTask = JSON.parse(lean.result.content[0].text);
  assert.equal(leanTask.steps[0].input, undefined, '默认不返回步骤原始输入');
  assert.equal(leanTask.steps[0].output, undefined, '默认不返回步骤原始输出');
  assert.equal(leanTask.publication.draftId, 'd-2');

  const detailed = await server.handle({
    jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'gaoxu_get_task', arguments: { taskId: 'w-2', includeStepDetails: true } },
  }, { request: async () => workflow });
  const detailedTask = JSON.parse(detailed.result.content[0].text);
  assert.deepEqual(detailedTask.steps[0].input, { big: 'payload' });
});

test('tool failures carry errcode and action back to the agent', async () => {
  const request = async () => {
    const error = new Error('当前账号为仅草稿模式，不能设置定时发布');
    error.errcode = 48001;
    error.action = '改为仅生成草稿，到公众号后台手动发布';
    throw error;
  };
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({
    jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'gaoxu_approve_task', arguments: { taskId: 'w-3' } },
  }, { request });
  assert.equal(response.result.isError, true);
  const payload = JSON.parse(response.result.content[0].text);
  assert.equal(payload.errcode, 48001);
  assert.match(payload.action, /后台手动发布/);
});

test('unknown tool names are reported instead of crashing', async () => {
  const server = createMcpServer({ tools: mcpTools });
  const response = await server.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  assert.equal(response.result.isError, true);
  assert.match(JSON.parse(response.result.content[0].text).error, /未知工具/);
});

test('createApiRequest surfaces server error fields and parses JSON', async () => {
  const okFetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) });
  const request = createApiRequest({ baseUrl: 'http://127.0.0.1:3001', fetchImpl: okFetch });
  assert.deepEqual(await request('GET', '/api/topics'), { items: [] });

  const failFetch = async () => ({
    ok: false, status: 409,
    json: async () => ({ error: '任务当前不在待审批状态', errcode: 88001, action: '到后台确认是否已发布' }),
  });
  const failing = createApiRequest({ baseUrl: 'http://127.0.0.1:3001', fetchImpl: failFetch });
  await assert.rejects(failing('POST', '/api/tasks/w/approval', {}), error => {
    assert.equal(error.message, '任务当前不在待审批状态');
    assert.equal(error.errcode, 88001);
    assert.equal(error.action, '到后台确认是否已发布');
    return true;
  });
});
