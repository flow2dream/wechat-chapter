/**
 * 文章写入时的字段归一化。
 *
 * 规则与 POST /api/articles 一致：标题、作者、摘要截断到上限，正文超长直接拒绝
 * （静默截断正文会丢内容，接口必须把问题说出来）。status 只接受文章库已知的状态，
 * 避免出现「垃圾状态」让筛选标签失配。
 */

/** 文章库已知状态。前端筛选标签与此保持一致。 */
export const articleStatuses = ['草稿', '待审核', '退回修改', '已发布'];

export const articleFieldLimits = {
  title: 64,
  author: 80,
  digest: 120,
  content: 100_000,
};

/** 字段中文名，用于错误提示。 */
const fieldLabels = { title: '标题', author: '作者', digest: '摘要', content: '正文' };

function boundedText(value, field) {
  const label = fieldLabels[field] ?? field;
  const limit = articleFieldLimits[field];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error(`文章${label}必须是文本`);
  return value.trim().slice(0, limit);
}

function assertContent(content) {
  if (typeof content !== 'string') throw new Error('文章正文必须是文本');
  if (content.length > articleFieldLimits.content) throw new Error(`文章正文超过 ${articleFieldLimits.content} 字上限，请拆分为多篇`);
  return content;
}

/**
 * 归一化新建文章的输入。调用方负责补齐服务端字段（id、status、topicId 等）。
 */
export function normalizeArticleInput(input = {}, { status = '草稿' } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('文章数据格式无效');
  if (status !== undefined && !articleStatuses.includes(status)) throw new Error(`文章状态无效：${status}`);
  const content = input.content === undefined || input.content === null ? '' : assertContent(input.content);
  return {
    title: boundedText(input.title, 'title'),
    author: boundedText(input.author, 'author'),
    digest: boundedText(input.digest, 'digest'),
    content,
    status: status ?? '草稿',
  };
}

/**
 * 归一化 PUT 的补丁。只接受白名单字段；未知字段一律忽略，
 * id / createdAt 这类真源字段不接受请求体覆盖。
 */
export function normalizeArticlePatch(current, body = {}) {
  if (!current || typeof current !== 'object') throw new Error('文章不存在');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('文章数据格式无效');
  const patch = {};
  for (const field of ['title', 'author', 'digest']) {
    if (!(field in body)) continue;
    patch[field] = boundedText(body[field], field);
  }
  if ('content' in body) patch.content = assertContent(body.content ?? '');
  if ('status' in body) {
    const status = body.status;
    if (!articleStatuses.includes(status)) throw new Error(`文章状态无效：${status}`);
    patch.status = status;
  }
  if ('cover' in body) {
    if (typeof body.cover !== 'string') throw new Error('封面素材 ID 必须是文本');
    patch.cover = body.cover.slice(0, 512);
  }
  if ('styleId' in body) {
    if (typeof body.styleId !== 'string') throw new Error('排版样式 ID 必须是文本');
    patch.styleId = body.styleId.slice(0, 40);
  }
  if ('media' in body) {
    if (!Array.isArray(body.media)) throw new Error('素材列表格式无效');
    patch.media = body.media.slice(0, 64);
  }
  if ('revisions' in body) {
    if (!Array.isArray(body.revisions)) throw new Error('修改记录格式无效');
    patch.revisions = body.revisions.slice(-5);
  }
  return patch;
}
