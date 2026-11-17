// MCP 工具定义：把稿序现有 REST 接口映射成 Agent 可调用的工具。
// 纯函数 + 注入 request，方便单测；实际 HTTP 由 createApiRequest 提供。

const okText = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });

function pickTopic(topic) {
  return {
    id: topic.id,
    title: topic.title,
    category: topic.category,
    status: topic.status,
    score: topic.score ?? null,
    angle: topic.angle ?? '',
    sources: Array.isArray(topic.sources) ? topic.sources.length : 0,
    createdAt: topic.createdAt ?? null,
  };
}

function pickSummary(item) {
  return {
    id: item.id,
    prompt: item.prompt,
    status: item.status,
    kind: item.kind,
    updatedAt: item.updatedAt ?? item.createdAt ?? null,
    draftId: item.publication?.draftId ?? null,
    scheduledAt: item.publication?.scheduledAt ?? item.scheduledAt ?? null,
  };
}

function pickTask(workflow, includeStepDetails) {
  const steps = Array.isArray(workflow.steps)
    ? workflow.steps.map(step => ({
      name: step.name,
      status: step.status,
      at: step.at ?? null,
      detail: step.detail ?? '',
      ...(includeStepDetails ? { input: step.input ?? null, output: step.output ?? null } : {}),
    }))
    : [];
  return {
    id: workflow.id,
    prompt: workflow.prompt,
    status: workflow.status,
    kind: workflow.kind,
    createdAt: workflow.createdAt,
    updatedAt: workflow.updatedAt ?? null,
    result: workflow.result ?? null,
    publication: workflow.publication ?? null,
    steps,
    approvals: workflow.approvals ?? [],
  };
}

export const mcpTools = [
  {
    name: 'gaoxu_list_topics',
    description: '列出选题库中的选题。写文章前先看选题，挑一个用 gaoxu_create_task 生成文章。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: '最多返回多少条，默认 20' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const topics = await request('GET', '/api/topics');
      const limit = Math.min(100, Math.max(1, Number(args.limit ?? 20)));
      return okText({ total: Array.isArray(topics) ? topics.length : 0, items: (topics ?? []).slice(0, limit).map(pickTopic) });
    },
  },
  {
    name: 'gaoxu_create_task',
    description: '创建一个内容任务：匹配选题 → 生成文章 → 质检 → 创建公众号草稿。立即返回任务 ID，用 gaoxu_get_task 轮询进度。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '任务描述，例如「写一篇关于 AI Agent 日报的文章」' },
        topicId: { type: 'string', description: '选题 ID；提供后直接围绕该选题写作，prompt 可省略' },
        articleOptions: {
          type: 'object',
          description: '与网页端一致的写作参数，例如 {"styleId":"clean","wordCount":1200}',
          additionalProperties: true,
        },
      },
      anyOf: [{ required: ['prompt'] }, { required: ['topicId'] }],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('POST', '/api/tasks', {
      prompt: args.prompt ?? '',
      topicId: args.topicId ?? null,
      articleOptions: args.articleOptions ?? {},
    })),
  },
  {
    name: 'gaoxu_list_tasks',
    description: '按状态查看任务列表，最多返回 10 条。用 gaoxu_get_task 读取完整执行过程。',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: '只保留该状态的任务，例如 awaiting_approval、draft_ready、succeeded、failed、unknown、scheduled' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: '最多返回多少条' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const summary = await request('GET', '/api/tasks/summary');
      const items = (summary?.items ?? [])
        .filter(item => !args.status || item.status === args.status)
        .slice(0, Math.min(50, Math.max(1, Number(args.limit ?? 10))));
      return okText({ awaitingApproval: summary?.awaitingApproval ?? 0, items: items.map(pickSummary) });
    },
  },
  {
    name: 'gaoxu_get_task',
    description: '读取任务的完整状态、每一步结果、草稿与发布记录。轮询时用它判断任务是否结束。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务 ID' },
        includeStepDetails: { type: 'boolean', default: false, description: '是否返回每一步的原始输入和输出（数据量大，默认关闭）' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(pickTask(
      await request('GET', `/api/tasks/${encodeURIComponent(String(args.taskId))}`),
      Boolean(args.includeStepDetails),
    )),
  },
  {
    name: 'gaoxu_approve_task',
    description: '审批任务：approve 表示确认（自动发布模式会立即提交公众号，仅草稿模式则结束在草稿箱）；reject 退回文章。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务 ID' },
        decision: { type: 'string', enum: ['approve', 'reject'], default: 'approve', description: '审批决定' },
        scheduledAt: { type: 'string', description: '可选的 ISO 时间；只有自动发布模式且时间在未来时才进入定时发布' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const body = { decision: args.decision === 'reject' ? 'reject' : 'approve' };
      if (args.scheduledAt) body.scheduledAt = args.scheduledAt;
      return okText(await request('POST', `/api/tasks/${encodeURIComponent(String(args.taskId))}/approval`, body));
    },
  },
  {
    name: 'gaoxu_reconcile_task',
    description: '发布结果未知时回查微信真实状态（只查不重发）。',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string', description: '任务 ID' } },
      required: ['taskId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('POST', `/api/tasks/${encodeURIComponent(String(args.taskId))}/reconcile`, {})),
  },
  {
    name: 'gaoxu_cancel_schedule',
    description: '取消定时发布，把任务放回待审批并清掉计划时间。',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string', description: '任务 ID' } },
      required: ['taskId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('POST', `/api/tasks/${encodeURIComponent(String(args.taskId))}/schedule/cancel`, {})),
  },
  {
    name: 'gaoxu_list_articles',
    description: '分页查询文章库，可按状态和关键词过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '标题或正文关键词' },
        status: { type: 'string', description: '文章状态，例如 草稿、待审核、已发布' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: '每页条数' },
        offset: { type: 'integer', minimum: 0, default: 0, description: '偏移量' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const params = new URLSearchParams();
      params.set('limit', String(Math.min(100, Math.max(1, Number(args.limit ?? 20)))));
      params.set('offset', String(Math.max(0, Number(args.offset ?? 0))));
      if (args.query) params.set('q', String(args.query));
      if (args.status) params.set('status', String(args.status));
      return okText(await request('GET', `/api/articles/page?${params.toString()}`));
    },
  },
  {
    name: 'gaoxu_get_article',
    description: '按 ID 读取文章完整内容。',
    inputSchema: {
      type: 'object',
      properties: { articleId: { type: 'string', description: '文章 ID' } },
      required: ['articleId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('GET', `/api/articles/${encodeURIComponent(String(args.articleId))}`)),
  },
  {
    name: 'gaoxu_get_account',
    description: '读取公众号账号配置：名称、类型、发布模式（auto/draft_only）、接口与封面是否就绪。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, { request }) => okText(await request('GET', '/api/settings/account')),
  },
];

// HTTP 客户端：非 2xx 响应转成带 errcode/action 的错误，工具层原样回给 Agent。
export function createApiRequest({ baseUrl, fetchImpl = fetch, timeoutMs = 60_000 } = {}) {
  if (!baseUrl) throw new Error('createApiRequest 需要 baseUrl');
  return async function request(method, path, body) {
    const url = new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
    const response = await fetchImpl(url, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(payload?.error ?? `请求失败（HTTP ${response.status}）`);
      error.errcode = payload?.errcode ?? null;
      error.action = payload?.action ?? '';
      throw error;
    }
    return payload;
  };
}
