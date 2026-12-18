// MCP 工具：把公众号数据 API 映射成 Agent 可调用的查询，并提供投稿审核入口。
// 纯函数 + 注入 request，便于单测；实际 HTTP 由 createApiRequest 提供。
// 写操作：提交 / 修改 / 删除待审核投稿；用户通过后才写公众号草稿箱，不发布、不触发采集。
import { weights } from './editorial-memory.js';
import { analyzeWording } from './article-evolution.js';

const okText = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], isError: false });
const decisionFields = {
  decisionId:{ type:'string',description:'advice.decisions 中的 id' }, version:{ type:'string',description:'最新版本标识' },
  reason:{ type:'string',minLength:1,maxLength:300,description:'采用位置、跳过或复核的具体理由' },
};
const taskFields = {
  candidateId:{ type:'string', description:'本次采用的 wechat_save_candidates 事件 ID，标题须在备选中' },
  forecastPair:{ type:'object', additionalProperties:false, required:['predictionId','history','withHeat'],
    description:'对同稿同一 24h 目标，只看历史和加入热度时是否分别预计达标。需一并传 predictionIds 和 candidateId。',
    properties:{ predictionId:{type:'string'}, history:{type:'boolean'}, withHeat:{type:'boolean'} } },
  decisionLinks:{ type:'array',maxItems:12,description:'声明本稿实际采用或跳过的可执行决策。采用选题或写法试验时附题材与写前预测，有假设时同时填写 predictionLinks。检查项无需预测。',
    items:{ type:'object',additionalProperties:false,required:['decisionId','version','choice','reason'], properties:{ ...decisionFields,
      choice:{ type:'string',enum:['adopt','skip'] }, topic:{ type:'string' }, predictionIds:{ type:'array',maxItems:2,items:{ type:'string' } } } } },
  predictionIds: { type: 'array', items: { type: 'string' }, description: '本稿的写前预测 ID，可同时登记 24h 和 72h' },
  hypothesisIds: { type: 'array', items: { type: 'string' }, description: '本次投稿实际采用的假设 ID' },
  predictionLinks: { type: 'array', maxItems: 20, description: '每条预测只关联一个维度、写法和时点相符的假设。同稿同假设每个时点最多一条。无需重复填写两组 ID。',
    items: { type: 'object', properties: { predictionId: { type: 'string' }, hypothesisId: { type: 'string' } },
      required: ['predictionId','hypothesisId'], additionalProperties: false } },
};
const comparisonFields = {
  subject: { type: 'string', description: '主组，使用分组词表' },
  reference: { type: 'string', description: '对照组名称，baseline 为含主组的全体，非选题维度还可用 others 表示排除主组的同题材其他文章' },
  operator: { type: 'string', enum: ['gt', 'lt', 'gte', 'lte'], description: '高于、低于、不低于、不高于' },
  metric: { type: 'string', enum: ['reads', 'openRate', 'readers', 'shares', 'favorites', 'likes'], description: '仅阅读次数可自动判定' },
  minLift: { type: 'number', minimum: 0, maximum: 5, description: '高于或低于的最小相对差异，优先采用手填值，再取原文单一百分比，默认 0.1。不低于或不高于时是允许偏差，范围 0 到 1，默认 0。切换比较方式时重新指定。' },
  basis: { type: 'string', enum: ['24h', '72h'] },
};

const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.trunc(number))) : fallback;
};

async function submitDraftForReview(args, { request }) {
  let cover = String(args.cover ?? '').trim();
  const coverImageUrl = String(args.coverImageUrl ?? '').trim();
  const coverImageBase64 = String(args.coverImageBase64 ?? '').trim();
  if (!cover && (coverImageUrl || coverImageBase64)) {
    const uploaded = await request('POST', '/api/wechat/covers/import', {
      imageUrl: coverImageUrl || undefined,
      imageBase64: coverImageBase64 || undefined,
      name: `${String(args.title ?? '文章').slice(0, 40)}封面`,
    });
    cover = uploaded.mediaId || uploaded.localId || uploaded.coverId || uploaded.id || '';
  }
  if (!cover) {
    const error = new Error('提交待审核前必须提供封面：先调用 wechat_upload_cover，或传入 cover / coverImageUrl / coverImageBase64');
    error.action = '使用 wechat_upload_cover 上传封面，或在 wechat_submit_draft 传入 coverImageUrl/coverImageBase64';
    throw error;
  }
  const result = await request('POST', '/api/wechat/submissions', {
    title: String(args.title ?? ''),
    content: String(args.content ?? ''),
    author: String(args.author ?? ''),
    digest: String(args.digest ?? ''),
    rationale: String(args.rationale ?? ''),
    candidateId: args.candidateId, forecastPair: args.forecastPair,
    predictionIds: args.predictionIds,
    hypothesisIds: args.hypothesisIds,
    predictionLinks: args.predictionLinks,
    decisionLinks: args.decisionLinks,
    cover,
  });
  return okText({
    submissionId: result.submissionId,
    evolution: result.submission?.evolution,
    status: result.status,
    title: result.submission?.article?.title ?? String(args.title ?? ''),
    cover: result.submission?.article?.cover || cover,
    warnings: result.warnings ?? [],
    reviewUrl: result.reviewUrl,
    message: '已提交到网页待审核队列（已绑定封面）；用户通过后才会写入公众号草稿箱。',
  });
}

export const mcpTools = [
  {
    name: 'wechat_overview',
    description: '读取公众号数据总览：已采集文章数、阅读/点赞/分享/收藏汇总与覆盖率、最近采集时间、账号列表和最近同步记录。shares 按篇汇总分享，每篇只取一个值。',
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
    description: '分页查询公众号文章的标题、发布时间和最新累计指标。shares 是分享，对应发表记录中分享箭头旁的数字。可按关键词、内容类型、阅读量筛选，并按阅读量、发布时间或采集时间排序。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '标题、摘要或作者关键词' },
        pageType: { type: 'string', enum: ['published', 'drafts', 'analytics'], description: '内容类型：已发表、草稿箱、数据分析；不填则全部' },
        sort: { type: 'string', enum: ['reads', 'readers', 'published', 'firstSeen', 'captured', 'likers', 'likes', 'shares', 'title'], default: 'published', description: '按阅读、发表、首采、最近采集、点赞人数、点赞次数、分享或标题排序；缺发表时间仅排序时按首采时间' },
        incomplete: { type: 'boolean', description: '仅显示本轮缺少核心字段的文章' },
        minReads: { type: 'integer', minimum: 0, description: '按阅读次数筛选，0 表示不限。阅读人数单独统计。' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 20, description: '每页条数' },
        offset: { type: 'integer', minimum: 0, default: 0, description: '偏移量' },
        days: { type: 'integer', minimum: 0, maximum: 3650, default: 0, description: '只返回最近 N 天发布的文章；0 表示全部历史' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const params = new URLSearchParams({
        limit: String(clamp(args.limit, 1, 200, 20)),
        offset: String(clamp(args.offset, 0, 1_000_000, 0)),
        sort: ['reads', 'readers', 'published', 'firstSeen', 'captured', 'likers', 'likes', 'shares', 'title'].includes(args.sort) ? args.sort : 'published',
      });
      if (args.query) params.set('q', String(args.query).slice(0, 200));
      if (args.pageType) params.set('pageType', String(args.pageType));
      if (args.incomplete) params.set('incomplete', '1');
      if (Number(args.minReads) > 0) params.set('minReads', String(clamp(args.minReads, 0, 1_000_000_000, 0)));
      if (Number(args.days) > 0) params.set('days', String(clamp(args.days, 0, 3650, 0)));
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
    description: '以最新数据日为截止日查询最近 N 个上海自然日，也可指定日期。daily 按有数据的日期合计，estimatedCoverage 是根据连续快照估算阅读次数的篇数。cumulative 取各指标末次有效值。人数未跨文章或日期去重，缺失为 null。',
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
    description: '在指定发表时间范围内，按阅读次数返回有读数的已发表文章，阅读人数不参与排名。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 10, description: '返回条数' },
        days: { type: 'integer', minimum: 0, maximum: 3650, default: 0, description: '只统计最近 N 天发布的文章；0 表示全部' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const days = clamp(args.days, 0, 3650, 0);
      const params = new URLSearchParams({
        sort: 'reads', pageType: 'published', requireReads: '1', days: String(days),
        limit: String(clamp(args.limit, 1, 100, 10)), offset: '0',
      });
      const result = await request('GET', `/api/wechat/articles?${params}`);
      return okText({ ...result, windowDays: days });
    },
  },
  {
    name: 'wechat_list_covers',
    description: '列出本软件封面库：可复用的封面 id / localId / mediaId、名称、是否已同步微信。提交待审核前可先查看；写入草稿箱时投稿必须绑定封面。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, { request }) => {
      const result = await request('GET', '/api/wechat/covers');
      return okText({
        items: result.items ?? [],
        defaultMediaId: result.defaultMediaId ?? '',
        configured: result.configured,
        ready: result.ready,
      });
    },
  },
  {
    name: 'wechat_upload_cover',
    description: '由 Agent 上传封面到本软件封面库（PNG/JPEG，建议 900×500，至少约 200×170；禁止 1×1 占位图）。提供 imageUrl（https）或 imageBase64（可含 data:image/...;base64, 前缀）之一。返回 coverId / mediaId / localId，随后在 wechat_submit_draft 的 cover 字段填入其中任一 ID。用户审核通过写入草稿箱时会同步到微信永久素材。',
    inputSchema: {
      type: 'object',
      properties: {
        imageUrl: { type: 'string', description: '公开 https 封面地址（PNG/JPEG，≤8MB，建议 900×500）' },
        imageBase64: { type: 'string', description: '封面 PNG/JPEG 的 base64；也可传 data URL；不要用 1×1 占位图' },
        name: { type: 'string', description: '封面名称，可省略' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const result = await request('POST', '/api/wechat/covers/import', {
        imageUrl: args.imageUrl ? String(args.imageUrl) : undefined,
        imageBase64: args.imageBase64 ? String(args.imageBase64) : undefined,
        name: String(args.name ?? '封面').slice(0, 100),
      });
      return okText({
        coverId: result.coverId || result.id,
        id: result.id,
        localId: result.localId,
        mediaId: result.mediaId,
        url: result.localUrl || result.url,
        name: result.name,
        warning: result.warning || '',
        message: '封面已上传到本软件；请把 coverId 或 mediaId 填入 wechat_submit_draft.cover。',
      });
    },
  },
  {
    name: 'wechat_upload_image',
    description: '由 Agent 上传正文插图到本软件素材库。提供 imageUrl 或 imageBase64 之一。返回 url 与 markdown，可直接插入文章 content；用户通过审核写入草稿箱时会自动转到微信图床。',
    inputSchema: {
      type: 'object',
      properties: {
        imageUrl: { type: 'string', description: '公开 https 图片地址（PNG/JPEG，≤8MB）' },
        imageBase64: { type: 'string', description: 'PNG/JPEG 的 base64；也可传 data URL' },
        name: { type: 'string', description: '图片名称' },
        caption: { type: 'string', description: '可选说明文字' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const result = await request('POST', '/api/media/import', {
        imageUrl: args.imageUrl ? String(args.imageUrl) : undefined,
        imageBase64: args.imageBase64 ? String(args.imageBase64) : undefined,
        name: String(args.name ?? '图片').slice(0, 100),
        caption: String(args.caption ?? '').slice(0, 300),
      });
      return okText({
        id: result.id,
        url: result.url,
        markdown: result.markdown,
        name: result.name,
        message: '图片已上传；把 markdown 插入正文，或用 url 自行拼 Markdown。',
      });
    },
  },
  {
    name: 'wechat_submit_draft',
    description: '把生成好的文章提交到「待审核」队列，不会直接写入公众号草稿箱。正文使用 Markdown；外链图片会被跳过。封面必填：优先先 wechat_upload_cover 再填 cover（ID）；也可 coverImageUrl / coverImageBase64（提交时自动上传，但大图 base64 不要与长正文塞进同一次调用）。正文服务端上限 100000 字符，资讯讲清事实即可，无最低字数。可附 rationale。用户在网页「待审核」通过后才会写入公众号草稿箱。返回 submissionId 和 reviewUrl，不要重复提交同一篇。',
    inputSchema: {
      type: 'object',
      properties: {
        ...taskFields,
        title: { type: 'string', description: '文章标题，1-64 字' },
        content: { type: 'string', description: 'Markdown 正文，不能为空；服务端上限 100000 字符；正文插图请先 wechat_upload_image' },
        author: { type: 'string', description: '作者名，可省略' },
        digest: { type: 'string', description: '摘要，最多 120 字' },
        rationale: { type: 'string', description: '可选：选题说明（Markdown），解释为什么选这个题、依据哪些热点和账号数据、来源链接；会显示在待审核页，不写入公众号正文' },
        cover: { type: 'string', description: '已有封面 ID（coverId / localId / mediaId）。与 coverImageUrl、coverImageBase64 三选一' },
        coverImageUrl: { type: 'string', description: '提交时自动上传为封面的 https 图片地址（建议 900×500）' },
        coverImageBase64: { type: 'string', description: '提交时自动上传为封面的 PNG/JPEG base64（建议 900×500，禁止占位小图）' },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
    handler: submitDraftForReview,
  },
  {
    name: 'wechat_upload_draft',
    description: '兼容旧名称：行为已改为提交到「待审核」队列，不再直接写入公众号草稿箱。新调用请优先使用 wechat_submit_draft。封面规则与 wechat_submit_draft 相同。',
    inputSchema: {
      type: 'object',
      properties: {
        ...taskFields,
        title: { type: 'string', description: '文章标题，1-64 字' },
        content: { type: 'string', description: 'Markdown 正文，不能为空；最多 100000 字符' },
        author: { type: 'string', description: '作者名，可省略' },
        digest: { type: 'string', description: '摘要，最多 120 字' },
        rationale: { type: 'string', description: '可选：选题说明（Markdown）' },
        cover: { type: 'string', description: '已有封面 ID。与 coverImageUrl、coverImageBase64 三选一' },
        coverImageUrl: { type: 'string', description: '提交时自动上传为封面的 https 图片地址（建议 900×500）' },
        coverImageBase64: { type: 'string', description: '提交时自动上传为封面的 PNG/JPEG base64（建议 900×500，禁止占位小图）' },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
    handler: submitDraftForReview,
  },
  {
    name: 'wechat_list_submissions',
    description: '查看 MCP 提交的文章审核状态：pending 待审核、uploaded 已入草稿箱、rejected 已拒绝。返回标题、提交时间、字符数、mediaId 和审核备注，不返回完整正文。若要学习拒稿：status=rejected 后，用 wechat_get_submission 或 wechat_list_rejected_feedback 拉取原文与拒绝理由。',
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
    name: 'wechat_get_submission',
    description: '按 submissionId 读取单篇投稿的完整内容：标题、作者、摘要、Markdown 正文、选题说明 rationale、封面、状态、拒绝理由 reviewNote。写下一篇前，应用它复盘 rejected 稿件，对照拒绝理由改进选题与写法，不要原样重提同一篇。',
    inputSchema: {
      type: 'object',
      properties: {
        submissionId: { type: 'string', description: '投稿 ID，来自 wechat_submit_draft / wechat_list_submissions / wechat_list_rejected_feedback' },
      },
      required: ['submissionId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const id = String(args.submissionId ?? '').trim();
      if (!id) {
        const error = new Error('缺少 submissionId');
        error.action = '先用 wechat_list_submissions 或 wechat_list_rejected_feedback 找到投稿 ID';
        throw error;
      }
      const submission = await request('GET', `/api/wechat/submissions/${encodeURIComponent(id)}`);
      const article = submission.article ?? {};
      return okText({
        id: submission.id,
        status: submission.status,
        reviewNote: submission.reviewNote ?? '',
        rationale: submission.rationale ?? '',
        evolution: submission.evolution,
        createdAt: submission.createdAt,
        reviewedAt: submission.reviewedAt ?? null,
        mediaId: submission.mediaId ?? '',
        lastError: submission.lastError ?? '',
        warnings: submission.warnings ?? [],
        article: {
          title: article.title ?? '',
          author: article.author ?? '',
          digest: article.digest ?? '',
          content: article.content ?? '',
          cover: article.cover ?? '',
        },
        feedback: submission.status === 'rejected'
          ? {
            rejected: true,
            reason: submission.reviewNote || '（审核未填写拒绝理由）',
            guidance: '根据拒绝理由改写后再 wechat_submit_draft 提交新稿；不要重复提交同一 submissionId。也可 wechat_delete_submission 清掉旧拒稿。',
          }
          : {
            rejected: false,
            reason: '',
            guidance: submission.status === 'pending'
              ? '仍在待审核；可用 wechat_update_submission 就地修改，或 wechat_delete_submission 删除后重提。不要另开一篇重复投稿，除非用户要求重写。'
              : '已通过并写入草稿箱；可用 wechat_list_drafts 查看。已入库稿不能用本工具改删。',
          },
      });
    },
  },
  {
    name: 'wechat_update_submission',
    description: '修改仍在「待审核」(pending) 的投稿：可改 title / content / author / digest / rationale / cover。只改需要的字段，未传字段保持原值。已入草稿箱或已拒绝的不能改（拒稿请改写后 wechat_submit_draft 新稿）。优先先 wechat_upload_cover 再填 cover；也可用 coverImageUrl / coverImageBase64。返回更新后的投稿摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        submissionId: { type: 'string', description: '待修改的投稿 ID（pending）' },
        expectedUpdatedAt: { type: 'string', description: '可传入已读取投稿的 updatedAt，若有更新则保留新版本并提示重新读取。' },
        title: { type: 'string', description: '新标题；不传则保持原标题' },
        content: { type: 'string', description: '新 Markdown 正文；不传则保持原文' },
        author: { type: 'string', description: '新作者；不传则保持原作者' },
        digest: { type: 'string', description: '新摘要（≤120 字）；不传则保持原摘要' },
        rationale: { type: 'string', description: '新选题说明；不传则保持原说明' },
        cover: { type: 'string', description: '已有封面 ID。与 coverImageUrl、coverImageBase64 三选一用于换封面' },
        coverImageUrl: { type: 'string', description: '换封面时自动上传的 https 图片地址' },
        coverImageBase64: { type: 'string', description: '换封面时自动上传的 PNG/JPEG base64' },
      },
      required: ['submissionId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const id = String(args.submissionId ?? '').trim();
      if (!id) {
        const error = new Error('缺少 submissionId');
        error.action = '先用 wechat_list_submissions(status=pending) 找到要改的投稿 ID';
        throw error;
      }
      const patch = { source: 'mcp' };
      for (const key of ['title', 'content', 'author', 'digest', 'rationale', 'expectedUpdatedAt']) {
        if (args[key] !== undefined) patch[key] = String(args[key] ?? '');
      }
      let cover = args.cover === undefined ? undefined : String(args.cover ?? '').trim();
      const coverImageUrl = String(args.coverImageUrl ?? '').trim();
      const coverImageBase64 = String(args.coverImageBase64 ?? '').trim();
      if (!cover && (coverImageUrl || coverImageBase64)) {
        const uploaded = await request('POST', '/api/wechat/covers/import', {
          imageUrl: coverImageUrl || undefined,
          imageBase64: coverImageBase64 || undefined,
          name: `${String(args.title ?? '文章').slice(0, 40)}封面`,
        });
        cover = uploaded.mediaId || uploaded.localId || uploaded.coverId || uploaded.id || '';
      }
      if (cover !== undefined) patch.cover = cover;
      if (Object.keys(patch).length <= 1) {
        const error = new Error('没有可更新的字段：请至少传 title / content / author / digest / rationale / cover 之一');
        error.action = '补上要改的字段后再调用 wechat_update_submission';
        throw error;
      }
      const result = await request('PATCH', `/api/wechat/submissions/${encodeURIComponent(id)}`, patch);
      const submission = result.submission ?? result;
      const article = submission.article ?? {};
      return okText({
        submissionId: submission.id,
        status: submission.status,
        title: article.title ?? '',
        author: article.author ?? '',
        digest: article.digest ?? '',
        cover: article.cover ?? '',
        contentLength: String(article.content ?? '').length,
        rationale: submission.rationale ?? '',
        warnings: submission.warnings ?? [],
        updatedAt: submission.updatedAt,
        message: '待审核投稿已更新；用户通过后才会写入公众号草稿箱。',
      });
    },
  },
  {
    name: 'wechat_delete_submission',
    description: '从审核队列删除一篇投稿（pending / rejected / uploaded 均可）。若已写入公众号草稿箱，会尽量同步删除微信侧草稿。删除后不可恢复，需重写请再 wechat_submit_draft。',
    inputSchema: {
      type: 'object',
      properties: {
        submissionId: { type: 'string', description: '要删除的投稿 ID' },
      },
      required: ['submissionId'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const id = String(args.submissionId ?? '').trim();
      if (!id) {
        const error = new Error('缺少 submissionId');
        error.action = '先用 wechat_list_submissions 找到要删的投稿 ID';
        throw error;
      }
      const result = await request('DELETE', `/api/wechat/submissions/${encodeURIComponent(id)}?source=mcp`);
      return okText({
        deleted: true,
        submissionId: result.id,
        status: result.status,
        title: result.title ?? '',
        message: '已从审核队列删除；如需重发请 wechat_submit_draft 提交新稿。',
      });
    },
  },
  {
    name: 'wechat_list_rejected_feedback',
    description: '列出最近被拒绝的投稿，并返回每篇原文（Markdown）、选题说明与拒绝理由，供 Agent 复盘进化。写稿前优先调用；对照拒绝理由调整选题、标题、结构与措辞后再提交新稿。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5, description: '最多返回多少条拒稿反馈，默认 5' },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const limit = clamp(args.limit, 1, 20, 5);
      const result = await request('GET', `/api/wechat/submissions?${new URLSearchParams({
        status: 'rejected',
        limit: String(limit),
      }).toString()}`);
      const items = (result.items ?? []).map(submission => {
        const article = submission.article ?? {};
        return {
          id: submission.id,
          status: 'rejected',
          reviewNote: submission.reviewNote || '（审核未填写拒绝理由）',
          rationale: submission.rationale ?? '',
          createdAt: submission.createdAt,
          reviewedAt: submission.reviewedAt ?? null,
          article: {
            title: article.title ?? '',
            author: article.author ?? '',
            digest: article.digest ?? '',
            content: article.content ?? '',
            cover: article.cover ?? '',
          },
          contentLength: String(article.content ?? '').length,
        };
      });
      return okText({
        items,
        count: items.length,
        counts: result.counts ?? {},
        message: items.length
          ? '以下为最近拒稿原文与理由；请吸收反馈后再提交新稿，勿复用旧 submissionId。'
          : '暂无被拒绝的投稿。',
      });
    },
  },
  {
    name: 'wechat_list_skills',
    description: '列出线上写稿 Skill 包（id、名称、描述、revision、文件列表）。不要求本机安装 skills/；写稿前用 wechat_get_skill 拉取正文。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, { request }) => okText(await request('GET', '/api/skills')),
  },
  {
    name: 'wechat_get_skill',
    description: '经 MCP 读取线上最新写稿 Skill。每次写公众号文章前必须先调用（默认 skillId=wechat-article，返回 SKILL.md + revision）。需要 examples/sources/voice/evolution 细则时再传 path=references/xxx.md。拉取失败则停止写稿，不要用过期的本机副本继续。',
    inputSchema: {
      type: 'object',
      properties: {
        skillId: { type: 'string', default: 'wechat-article', description: 'Skill id，默认 wechat-article' },
        path: {
          type: 'string',
          description: '省略或 SKILL.md：返回主文档；references/evolution.md | examples.md | sources.md | voice.md：只返回该参考文件',
        },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => {
      const skillId = String(args.skillId ?? 'wechat-article').trim() || 'wechat-article';
      const path = String(args.path ?? '').trim();
      const query = path ? `?path=${encodeURIComponent(path)}` : '';
      try {
        return okText(await request('GET', `/api/skills/${encodeURIComponent(skillId)}${query}`));
      } catch (error) {
        error.action = '检查 MCP 连接与访问密码；恢复前停止写稿，勿改用本机旧 Skill 副本';
        throw error;
      }
    },
  },
  {
    name:'wechat_get_editorial',
    description:'读取本号近期选题、7/14/30 天读者兴趣及 24h 样本。传 view=history 看标题修改和两种预测对照。热搜由本地 Agent 自行查证。',
    inputSchema:{ type:'object', additionalProperties:false, properties:{view:{type:'string',enum:['topics','history']}} },
    handler:async (args,{request}) => {
      const { articles, summary, ...board } = await request('GET','/api/wechat/evolution/editorial');
      return okText(args.view === 'history' ? { articles, summary } : board);
    },
  },
  {
    name:'wechat_save_candidates',
    description:'保存一轮候选事件。每项含一手来源、已知的披露时间、备选标题（首条为评分标题）、取舍和评分。可用 signals 附本地已核实的热度线索，历史引用使用 samples 中的 articleIds。无依据时对应评分留空。',
    inputSchema:{ type:'object', additionalProperties:false, required:['items'], properties:{
      items:{type:'array',minItems:1,maxItems:10,items:{type:'object',additionalProperties:false,
        required:['event','sourceUrl','sourceTitle','titles','reason','scores'],properties:{
          event:{type:'string'}, sourceUrl:{type:'string'}, sourceTitle:{type:'string'}, disclosedAt:{type:'string'},
          titles:{type:'array',minItems:1,maxItems:5,items:{type:'string'}}, reason:{type:'string'},
          signals:{type:'array',maxItems:8,items:{type:'object',additionalProperties:false,
            required:['platform','title','url','observedAt'], properties:{platform:{type:'string'},title:{type:'string'},url:{type:'string'},
              observedAt:{type:'string'},rank:{type:'integer',minimum:1},previousAt:{type:'string'},previousRank:{type:'integer',minimum:1}}}},
          articleIds:{type:'array',items:{type:'string'}},
          scores:{type:'object',additionalProperties:false,required:['news','headline'],
            properties:Object.fromEntries(Object.entries(weights).map(([name,maximum])=>[name,{type:'number',minimum:0,maximum}]))},
        } } },
    } },
    handler:async (args,{request}) => okText(await request('POST','/api/wechat/evolution/editorial/candidates',args)),
  },
  {
    name: 'wechat_get_evolution_memory',
    description: '写稿前带 topic 读取建议。advice.decisions 提供 actions、holds 和 gaps，decisionCenter.items 含依据和执行稿。传 decisionId 可回看版本。仅遵守 applicable=true 的作者偏好，同题材数据策略仅供参考。advice.outcomes 是投稿与实测同时出现的结果。features 提供 8 维标签，cohorts.samples 与 articleIds 对照。hypotheses[].track.topics 分题材列独立轮次和反例。预测比较首次冻结 originalResult 与当前 evaluation。简报中 bindingIssues 为关联异常，observationIssues 为观测冲突，conditionIssues 为条件无法核验。异常和暂定观测不计入当前成绩。可传 predictionId 单查更正记录。',
    inputSchema: { type: 'object', properties: {
      view: { type: 'string', enum: ['brief', 'full'], description: 'brief 为写稿建议、反例、待办和有效规则' },
      topic: { type: 'string', description: '按当前选题筛选策略' }, days: { type: 'integer', enum: [7,30,90] },
      basis: { type: 'string', enum: ['24h','72h'] }, reviewId: { type: 'string' }, articleId: { type: 'string' }, predictionId: { type: 'string' },
      decisionId: { type:'string', description:'按 ID 取该决策的版本、执行稿与反馈' },
    }, additionalProperties: false },
    handler: async (args, { request }) => {
      const base = '/api/wechat/evolution';
      if (args.decisionId) return okText(await request('GET',`${base}/decisions/${encodeURIComponent(args.decisionId)}/history`));
      if (args.reviewId) return okText(await request('GET', `${base}/reviews/${encodeURIComponent(args.reviewId)}`));
      if (args.articleId) return okText(await request('GET', `${base}/articles/${encodeURIComponent(args.articleId)}`));
      if (args.predictionId) return okText(await request('GET', `${base}/predictions/${encodeURIComponent(args.predictionId)}/changes`));
      const query = new URLSearchParams();
      for (const key of ['view','topic','days','basis']) if (args[key]) query.set(key, String(args[key]));
      return okText(await request('GET', query.size ? `${base}?${query}` : base));
    },
  },
  {
    name: 'wechat_save_published_memory',
    description: '写入近作快照到 DATA_DIR/article-evolution/published-recent.json。默认取最近 7 天发布的文章；服务端用本机最新采集覆盖指标，并按这份名单重算阅读/点赞中位数。items 只用于附 note。优先 fromLive=true。不要传账号总篇数或总阅读量。',
    inputSchema: {
      type: 'object',
      properties: {
        syncedAt: { type: 'string', description: '同步时刻，建议带 Asia/Shanghai' },
        source: { type: 'string', description: '数据来源说明，如 wechat_list_articles pageType=published sort=published days=7' },
        days: { type: 'integer', minimum: 1, maximum: 3650, default: 7, description: '近作时间窗：只保留最近 N 天发布的文章，默认 7' },
        baseline: { type: 'object', description: '已忽略。对照基准由服务端按最近 days 天的近作重算', additionalProperties: true },
        fromLive: { type: 'boolean', description: 'true 时忽略陈旧指标，直接按本机最近 days 天已发表文章生成快照；items 仅用于附 note' },
        items: {
          type: 'array',
          description: '每批每篇只提交一次，优先用已发表文章 id 更新 note。标题必须在近作中有唯一匹配，同名稿按编号区分。未提交的备注保留，传空字符串可清空。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              publishedAt: { type: ['string', 'null'] },
              url: { type: 'string' },
              reads: { type: ['number', 'null'] },
              readers: { type: ['number', 'null'] },
              likes: { type: ['number', 'null'] },
              shares: { type: ['number', 'null'] },
              favorites: { type: ['number', 'null'] },
              note: { type: 'string' },
            },
            additionalProperties: true,
          },
        },
      },
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('PUT', '/api/wechat/evolution/published-recent', {
      syncedAt: args.syncedAt,
      source: args.source,
      days: clamp(args.days, 1, 3650, 7),
      baseline: args.baseline ?? {},
      fromLive: Boolean(args.fromLive),
      items: args.items,
    })),
  },
  {
    name: 'wechat_save_evolution_analysis',
    description: '保存完整复盘版本、取样和各假设证据。points 写 0 到 3 条可核实的措辞观察，无新发现传空数组。有 pending 假设时须同时传 hypotheses。',
    inputSchema: {
      type: 'object',
      properties: {
        latestAnalysis: { type: 'string', description: '完整的本轮复盘 Markdown（覆盖写入，原因和对照写在这里）' },
        decisionFeedback:{ type:'array',maxItems:12,description:'写稿 Agent 对现有决策的复核意见。仅记录意向，实际采用在投稿时声明。',
          items:{ type:'object',additionalProperties:false,required:['decisionId','version','action','reason'],
            properties:{ ...decisionFields,action:{ type:'string',enum:['try','skip','recheck'] } } } },
        days: { type: 'integer', enum: [7,30,90] }, basis: { type: 'string', enum: ['24h','72h'] }, topic: { type: 'string' },
        points: {
          type: 'array',
          minItems: 0,
          maxItems: 3,
          items: { type: 'string' },
          description: '每条带《近作标题》和「原文一句」，写清问题与改法。没有新发现传 []',
        },
        apply: { type: 'string', description: '说明本轮如何应用措辞观察。points 为空时可省略。' },
        hypotheses: {
          type: 'array',
          description: '每条已有的待验证假设都需返回一次 id 和 status，可继续 pending。新假设传 dimension 和 claim，默认 pending。',
          items: {
            type: 'object',
            anyOf: [{ required: ['id', 'status'] }, { required: ['dimension', 'claim'] }],
            properties: {
              id: { type: 'string', description: '已有假设的 id；新假设留空' },
              ...comparisonFields,
              dimension: { type: 'string', enum: ['topic', 'framework', 'angle', 'opening', 'ending', 'titleStyle', 'visual', 'emphasis', 'wording'] },
              claim: { type: 'string', description: '4-240 字的可验证判断' },
              status: { type: 'string', enum: ['pending', 'supported', 'rejected'] },
              evidenceArticleIds: { type: 'array', items: { type: 'string' } },
              confidence: { type: 'number', description: '0-1' },
              nextCheckAt: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
        logEntry: { type: 'string', description: '仅兼容旧调用。传入 points 时忽略，不要再用它写长文或账号总阅读量' },
      },
      required: ['latestAnalysis', 'points'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('PUT', '/api/wechat/evolution/analysis', {
      latestAnalysis: args.latestAnalysis,
      decisionFeedback: args.decisionFeedback,
      days: args.days, basis: args.basis, topic: args.topic,
      points: args.points,
      apply: args.apply,
      hypotheses: args.hypotheses,
      logEntry: args.logEntry,
    })),
  },
  {
    name: 'wechat_propose_standing_rule',
    description: '提议长期写作规则，附拒稿或假设 ID 供核实。核对已有偏好，数据策略至少需要两轮独立支持。AI 提议均待人工确认，评分不改变状态。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '可以对照正文检查的一句话，200 字以内' },
        source: { type: 'string', enum: ['rejection', 'repeated'], description: 'rejection=来自拒稿理由；repeated=同一措辞连续出现' },
        sourceNote: { type: 'string', description: '来源说明，例如拒稿标题或近作标题、出现轮次' },
        confidence: { type: 'number', minimum: 0, maximum: 1, description: '提议者的主观评分' },
        rejectionId: { type: 'string' }, hypothesisId: { type: 'string' }, topic: { type: 'string', description: '仅限独立验证的题材' },
        days: { type: 'integer', enum: [7,30,90], description: '关联假设的验证天数' },
        basis: { type: 'string', enum: ['24h','72h'], description: '须与假设的观测时点一致' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('POST', '/api/wechat/evolution/standing-rules', {
      text: args.text,
      source: args.source ?? 'repeated',
      sourceNote: args.sourceNote,
      confidence: args.confidence,
      rejectionId: args.rejectionId, hypothesisId: args.hypothesisId, topic: args.topic,
      actor: 'agent',
      days: args.days, basis: args.basis,
      propose: true,
    })),
  },
  {
    name: 'wechat_save_article_features',
    description: '写入每篇文章的结构化标签，覆盖 note 解析结果。维度：选题 topic、角度 angle、框架 framework、开篇 opening、结尾 ending，以及三条可量化结构特征：标题句式 titleStyle（问句式/数字式/对比式/悬念式/直述式）、配图 visual（无图/1-2图/3图+）、强调 emphasis（无强调/少量强调/密集强调）。写稿前用它纠正自动解析不准的标签；之后 cohorts 统计会按这些标签分组。',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: '优先按已发表文章 id 更新，每批每篇只提交一次。旧标签只在标题唯一时合并，同名稿须按 id 区分，保留作者已修正的字段。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              topic: { type: 'string', description: '选题取 cohorts.taxonomy.topics 中的值。硬件与采购、平台规则、权限与默认值、办公集成和定价与账单分别统计。' },
              angle: { type: 'string', description: '切入角度，如 普通用户能用什么' },
              framework: { type: 'string', description: '框架，如 问题-方案-清单' },
              opening: { type: 'string', description: '开篇方式，如 具体冲突' },
              ending: { type: 'string', description: '结尾动作，如 3 步动作' },
              titleStyle: { type: 'string', description: '标题句式：问句式 / 数字式 / 对比式 / 悬念式 / 直述式' },
              visual: { type: 'string', description: '配图密度：无图 / 1-2图 / 3图+' },
              emphasis: { type: 'string', description: '强调密度：无强调 / 少量强调 / 密集强调' },
              confidence: { type: 'number', description: '0-1，人工标注可写 1' },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['items'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('PUT', '/api/wechat/evolution/features', { items: args.items, actor: 'agent' })),
  },
  {
    name: 'wechat_save_hypotheses',
    description: '写入跨轮假设台账。dimension 可用 topic、framework、angle、opening、ending、titleStyle、visual、emphasis 或 wording。claim 用 4 到 240 字写出判断。自动分组按阅读次数中位数比较，只用相对幅度。允许相等时写“不超过”或“不低于”。“不一定更高”等含糊否定不参与验证。指定次数请登记单篇定时预测。每批每条假设只提交一次。按 id 或同维度唯一的同名判断更新，遇到同名记录请指定 id。',
    inputSchema: {
      type: 'object',
      properties: {
        hypotheses: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '已有假设的 id；新假设留空' },
              ...comparisonFields,
              dimension: { type: 'string', enum: ['topic', 'framework', 'angle', 'opening', 'ending', 'titleStyle', 'visual', 'emphasis', 'wording'] },
              claim: { type: 'string', description: '4-240 字的可验证判断' },
              status: { type: 'string', enum: ['pending', 'supported', 'rejected'] },
              evidenceArticleIds: { type: 'array', items: { type: 'string' } },
              confidence: { type: 'number', description: '0-1' },
              nextCheckAt: { type: 'string' },
            },
            anyOf: [{ required: ['id'] }, { required: ['dimension', 'claim'] }],
            additionalProperties: false,
          },
        },
      },
      required: ['hypotheses'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('PUT', '/api/wechat/evolution/hypotheses', { hypotheses: args.hypotheses })),
  },
  {
    name: 'wechat_save_predictions',
    description: '写稿前登记 24h 或 72h 的单篇阅读次数预测并固定基准。核对返回的 baselineReads 和 targetReads，缺少基准无法自动计分且不能事后补写。发布后用 id 和 targetArticleId 关联文章，再看 evaluation。未到期或缺乏快照时保留 pending。evidenceArticleIds 仅记录参考文章。每批每条预测只提交一次。同一判断有多轮时按 id 更新，另一篇沿用同一判断时指定 newRound:true。',
    inputSchema: {
      type: 'object',
      properties: {
        predictions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '已有预测的 id；新预测留空' },
              dimension: { type: 'string', enum: ['topic', 'framework', 'angle', 'opening', 'ending', 'titleStyle', 'visual', 'emphasis'] },
              claim: { type: 'string', description: '4-240 字，每条只写一个时点和目标，例如「工具更新 24h 阅读高于基准 20%」。允许相等时用「不超过」或「不低于基准 100 次」。不支持含糊否定、「基准的 80%」或绝对次数差。' },
              operator: { type: 'string', enum: ['gt','gte','lt','lte'], description: '高于、不低于、低于、不高于。登记后不可变。' },
              expectedLift: { type: 'number', minimum: 0, maximum: 5, description: '相对基准的目标幅度，0.2 表示 20%。定时预测默认读取原文百分比，无百分比取 0。' },
              basis: { type: 'string', enum: ['24h', '72h'], description: '发布后观测时点。也可在 claim 里写明。' },
              baselineReads: { type: 'number', exclusiveMinimum: 0, description: '登记时同一时间口径的阅读中位数。省略时从同口径至少 3 篇的读数计算。' },
              targetArticleId: { type: 'string', description: '预测对应的本次已发表文章 ID。核实后按 id 补录，空字符串解除关联。conditionIssues 中的旧预测仅允许单独解除关联、人工核对或归档。' },
              newRound: { type: 'boolean', description: '相同判断用于另一篇文章时另建一条预测' },
              status: { type: 'string', enum: ['pending', 'confirmed', 'missed'] },
              reason: { type: 'string', description: '初次人工判定、改判、退回待验证、更正或解除关联时必须填写本次依据。投稿归属冲突、待审核或已拒稿不能标记命中或未中。' },
              evidenceArticleIds: { type: 'array', items: { type: 'string' } },
              note: { type: 'string', description: '一句话说明这次预测的依据' },
            },
            anyOf: [{ required: ['id'] }, { required: ['dimension', 'claim'] }],
            additionalProperties: false,
          },
        },
      },
      required: ['predictions'],
      additionalProperties: false,
    },
    handler: async (args, { request }) => okText(await request('PUT', '/api/wechat/evolution/predictions', { predictions: args.predictions, actor: 'agent' })),
  },
  {
    name: 'wechat_analyze_wording',
    description: '提交前自检正文的「AI 味」：返回句数、平均句长、40 字以上长句比例、AI 过渡词（与此同时/不难发现/值得注意的是…）、hedging 与强调标记数量，以及 0-100 的 aiSmell 和 issues 清单。只做确定性统计，不改稿；把 issues 当成修改清单。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要检查的正文（Markdown 或纯文本）' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    handler: async (args) => okText(analyzeWording(String(args.text ?? ''))),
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
    const resolvedHeaders = typeof headers === 'function' ? headers() : headers;
    const response = await fetchImpl(url, {
      method,
      headers: { ...resolvedHeaders, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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
