// MCP 工具：把公众号数据 API 映射成 Agent 可调用的查询，并提供投稿审核入口。
// 纯函数 + 注入 request，便于单测；实际 HTTP 由 createApiRequest 提供。
// 写操作只有「提交到待审核队列」；用户通过后才写公众号草稿箱，不发布、不改文章、不触发采集。

const okText = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });

const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.trunc(number))) : fallback;
};

export const mcpTools = [
  {
    name: 'wechat_overview',
    description: '读取公众号数据总览：已采集文章数、阅读/点赞/分享/收藏汇总与覆盖率、最近采集时间、账号列表和最近同步记录。回答「公众号整体数据怎么样」时先调用它。',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 3650, default: 30, description: '统计最近 N 天发布的文章，默认 30' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('GET', `/api/overview?days=${clamp(args.days, 1, 3650, 30)}`)),
  },
  {
    name: 'wechat_list_articles',
    description: '分页查询已采集的公众号文章，返回标题、发布时间、阅读/点赞/分享/收藏等最新累计指标。可按关键词、内容类型、阅读量筛选，并按阅读量、发布时间或采集时间排序。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '标题、摘要或作者关键词' },
        pageType: { type: 'string', enum: ['published', 'drafts', 'analytics'], description: '内容类型：已发表、草稿箱、数据分析；不填则全部' },
        sort: { type: 'string', enum: ['reads', 'published', 'captured', 'title'], default: 'published', description: '排序：阅读量、发布时间、采集时间或标题；默认最近发表' },
        minReads: { type: 'integer', minimum: 0, description: '只返回阅读次数（无次数时用阅读人数）不低于该值的文章' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 20, description: '每页条数' },
        offset: { type: 'integer', minimum: 0, default: 0, description: '偏移量' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const params = new URLSearchParams({
        limit: String(clamp(args.limit, 1, 200, 20)),
        offset: String(clamp(args.offset, 0, 1_000_000, 0)),
        sort: ['reads', 'published', 'captured', 'title'].includes(args.sort) ? args.sort : 'published',
      });
      if (args.query) params.set('q', String(args.query).slice(0, 200));
      if (args.pageType) params.set('pageType', String(args.pageType));
      if (Number(args.minReads) > 0) params.set('minReads', String(clamp(args.minReads, 0, 1_000_000_000, 0)));
      return okText(await request('GET', `/api/wechat/articles?${params.toString()}`));
    },
  },
  {
    name: 'wechat_get_article',
    description: '按文章 ID 读取一篇文章的完整信息：全部采集指标、逐次采集快照和指标历史。先用 wechat_list_articles 拿到 ID。',
    inputSchema: {
      type: 'object',
      properties: {
        articleId: { type: 'string', description: '文章 ID，来自 wechat_list_articles 的 items[].id' },
        historyLimit: { type: 'integer', minimum: 1, maximum: 200, default: 60, description: '最多返回多少条历史快照' },
      },
      required: ['articleId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request(
      'GET',
      `/api/wechat/articles/${encodeURIComponent(String(args.articleId))}?historyLimit=${clamp(args.historyLimit, 1, 200, 60)}`,
    )),
  },
  {
    name: 'wechat_trend',
    description: '读取按天聚合的阅读趋势。daily 是当天日数据，cumulative 是当天各篇最后一次累计读数之和；人数未跨文章去重。可按最近 N 天或起止日期查询。',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 0, maximum: 3650, default: 30, description: '最近 N 天；0 表示全部历史' },
        startDate: { type: 'string', description: '开始日期 YYYY-MM-DD；与 days 二选一' },
        endDate: { type: 'string', description: '结束日期 YYYY-MM-DD' },
        metric: { type: 'string', enum: ['reads', 'readers'], default: 'reads', description: '关注阅读次数还是阅读人数' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const params = new URLSearchParams({ days: String(clamp(args.days, 0, 3650, 30)) });
      if (args.startDate) params.set('startDate', String(args.startDate));
      if (args.endDate) params.set('endDate', String(args.endDate));
      params.set('metric', args.metric === 'readers' ? 'readers' : 'reads');
      return okText(await request('GET', `/api/wechat/trend?${params.toString()}`));
    },
  },
  {
    name: 'wechat_list_sync_runs',
    description: '查看最近的采集记录：采集页面、新增/更新条数和采集时间。用于确认数据是否最新。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 20, description: '最多返回多少条' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('GET', `/api/wechat/sync-runs?limit=${clamp(args.limit, 1, 200, 20)}`)),
  },
  {
    name: 'wechat_get_account',
    description: '读取本地配置的公众号名称、类型与账号定位，用于理解数据属于哪个账号。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, { request }) => okText(await request('GET', '/api/settings/account')),
  },
  {
    name: 'wechat_top_articles',
    description: '按阅读量取阅读最高的文章，等价于 wechat_list_articles 的阅读量排序快捷方式。适合回答「哪几篇阅读最高」。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 10, description: '返回条数' },
        days: { type: 'integer', minimum: 0, maximum: 3650, default: 0, description: '只统计最近 N 天发布的文章；0 表示全部' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const params = new URLSearchParams({ sort: 'reads', limit: String(clamp(args.limit, 1, 100, 10)), offset: '0' });
      const result = await request('GET', `/api/wechat/articles?${params.toString()}`);
      const days = clamp(args.days, 0, 3650, 0);
      if (!days) return okText(result);
      const cutoff = Date.now() - days * 86400000;
      const items = (result.items ?? []).filter(item => Number.isFinite(Date.parse(item.publishedAt)) && Date.parse(item.publishedAt) >= cutoff);
      return okText({ ...result, items, total: items.length, windowDays: days });
    },
  },
  {
    name: 'wechat_submit_draft',
    description: '把生成好的文章提交到「待审核」队列，不会直接写入公众号草稿箱。正文使用 Markdown；可附 rationale 说明选题依据，审核页会单独展示。外链图片会被跳过并在 warnings 中返回。用户需要在网页「待审核」页预览、编辑并通过后，文章才会写入公众号草稿箱。返回 submissionId 和 reviewUrl，不要重复提交同一篇。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '文章标题，1-64 字' },
        content: { type: 'string', description: 'Markdown 正文，不能为空；最多 100000 字符' },
        author: { type: 'string', description: '作者名，可省略' },
        digest: { type: 'string', description: '摘要，最多 120 字' },
        rationale: { type: 'string', description: '可选：选题说明（Markdown），解释为什么选这个题、依据哪些热点和账号数据、来源链接；会显示在待审核页，不写入公众号正文' },
        cover: { type: 'string', description: '可选：已上传到公众号素材库的封面 media_id；不填则使用默认封面' },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const result = await request('POST', '/api/wechat/submissions', {
        title: String(args.title ?? ''),
        content: String(args.content ?? ''),
        author: String(args.author ?? ''),
        digest: String(args.digest ?? ''),
        rationale: String(args.rationale ?? ''),
        cover: String(args.cover ?? ''),
      });
      return okText({
        submissionId: result.submissionId,
        status: result.status,
        title: result.submission?.article?.title ?? String(args.title ?? ''),
        warnings: result.warnings ?? [],
        reviewUrl: result.reviewUrl,
        message: '已提交到网页待审核队列；用户通过后才会写入公众号草稿箱。',
      });
    },
  },
  {
    name: 'wechat_upload_draft',
    description: '兼容旧名称：行为已改为提交到「待审核」队列，不再直接写入公众号草稿箱。新调用请优先使用 wechat_submit_draft。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '文章标题，1-64 字' },
        content: { type: 'string', description: 'Markdown 正文，不能为空；最多 100000 字符' },
        author: { type: 'string', description: '作者名，可省略' },
        digest: { type: 'string', description: '摘要，最多 120 字' },
        rationale: { type: 'string', description: '可选：选题说明（Markdown），解释为什么选这个题、依据哪些热点和账号数据、来源链接；会显示在待审核页，不写入公众号正文' },
        cover: { type: 'string', description: '可选：已上传到公众号素材库的封面 media_id；不填则使用默认封面' },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const result = await request('POST', '/api/wechat/submissions', {
        title: String(args.title ?? ''),
        content: String(args.content ?? ''),
        author: String(args.author ?? ''),
        digest: String(args.digest ?? ''),
        rationale: String(args.rationale ?? ''),
        cover: String(args.cover ?? ''),
      });
      return okText({
        submissionId: result.submissionId,
        status: result.status,
        title: result.submission?.article?.title ?? String(args.title ?? ''),
        warnings: result.warnings ?? [],
        reviewUrl: result.reviewUrl,
        message: '已提交到网页待审核队列；用户通过后才会写入公众号草稿箱。',
      });
    },
  },
  {
    name: 'wechat_list_submissions',
    description: '查看 MCP 提交的文章审核状态：pending 待审核、uploaded 已入草稿箱、rejected 已拒绝。返回标题、提交时间、字符数、mediaId 和审核备注，不返回完整正文。',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'uploaded', 'rejected'], description: '按状态筛选；不填返回全部' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: '最多返回多少条' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const params = new URLSearchParams({ limit: String(clamp(args.limit, 1, 100, 20)) });
      if (['pending', 'uploaded', 'rejected'].includes(args.status)) params.set('status', args.status);
      const result = await request('GET', `/api/wechat/submissions?${params.toString()}`);
      const items = (result.items ?? []).map(({ article, ...submission }) => ({
        ...submission,
        title: article?.title ?? '',
        author: article?.author ?? '',
        digest: article?.digest ?? '',
        contentLength: article?.content?.length ?? 0,
      }));
      return okText({ ...result, items });
    },
  },
  {
    name: 'wechat_list_drafts',
    description: '列出已通过审核并写入公众号草稿箱的文章记录：标题、mediaId、上传时间、状态和跳过的外链图片数量。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: '最多返回多少条' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const result = await request('GET', '/api/wechat/drafts');
      const items = (result.items ?? []).slice(0, clamp(args.limit, 1, 100, 20)).map(({ content: _content, ...draft }) => draft);
      return okText({ ...result, items });
    },
  },
  {
    name: 'wechat_publisher_status',
    description: '检查公众号草稿接口是否可用：AppID/AppSecret 是否配置、封面上传是否就绪、最近上传的草稿。上传前可先调用。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, { request }) => {
      const result = await request('GET', '/api/wechat/publisher');
      return okText({ ...result, drafts: (result.drafts ?? []).map(({ content: _content, ...draft }) => draft) });
    },
  },
];

// HTTP 客户端：非 2xx 响应转成带 errcode/action 的错误，工具层原样回给 Agent。
export function createApiRequest({ baseUrl, fetchImpl = fetch, timeoutMs = 60_000, headers = {} } = {}) {
  if (!baseUrl) throw new Error('createApiRequest 需要 baseUrl');
  return async function request(method, path, body) {
    const url = new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
    const response = await fetchImpl(url, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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
