import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';

marked.setOptions({ gfm: true, breaks: true });

function markdownToWechatHtml(markdown, articleTitle = '') {
  const source = stripArticleTitle(markdown, articleTitle);
  const rendered = marked.parse(source);
  return sanitizeHtml(rendered, {
    allowedTags: ['p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'a', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr'],
    allowedAttributes: { a: ['href', 'target', 'rel'] },
    allowedSchemes: ['http', 'https'],
    allowedSchemesByTag: { a: ['http', 'https'] },
  });
}

function stripArticleTitle(markdown, articleTitle) {
  const source = String(markdown ?? '');
  const heading = source.match(/^#\s+([^\r\n]+)\s*\r?\n+/);
  return heading && articleTitle && heading[1].trim() === articleTitle.trim()
    ? source.slice(heading[0].length)
    : source;
}

export class WechatPublisher {
  constructor({ appId = process.env.WECHAT_APP_ID, appSecret = process.env.WECHAT_APP_SECRET, thumbMediaId = process.env.WECHAT_THUMB_MEDIA_ID, fetchImpl = fetch } = {}) {
    this.appId = appId;
    this.appSecret = appSecret;
    this.thumbMediaId = thumbMediaId;
    this.fetch = fetchImpl;
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  get configured() {
    return Boolean(this.appId && this.appSecret);
  }

  get ready() {
    return this.configured && Boolean(this.thumbMediaId);
  }

  #requireCredentials() {
    if (!this.configured) throw new Error('公众号接口未配置；请设置 WECHAT_APP_ID 和 WECHAT_APP_SECRET');
  }

  async #accessToken() {
    this.#requireCredentials();
    if (this.token && this.tokenExpiresAt > Date.now() + 60_000) return this.token;
    const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
    url.searchParams.set('grant_type', 'client_credential');
    url.searchParams.set('appid', this.appId);
    url.searchParams.set('secret', this.appSecret);
    const response = await this.fetch(url, { signal: AbortSignal.timeout(30_000) });
    const payload = await response.json();
    if (!response.ok || payload.errcode || !payload.access_token) throw new Error(payload.errmsg || `获取公众号 access_token 失败（HTTP ${response.status}）`);
    this.token = payload.access_token;
    this.tokenExpiresAt = Date.now() + Number(payload.expires_in ?? 7200) * 1000;
    return this.token;
  }

  async #post(endpoint, body) {
    const url = new URL(`https://api.weixin.qq.com/cgi-bin/${endpoint}`);
    url.searchParams.set('access_token', await this.#accessToken());
    const response = await this.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok || payload.errcode) throw new Error(payload.errmsg || `微信公众号接口失败（HTTP ${response.status}）`);
    return payload;
  }

  async execute(action, input) {
    if (action === 'validate') {
      this.#requireCredentials();
      await this.#accessToken();
      return { valid: true, mode: 'live' };
    }
    if (action === 'createDraft') {
      this.#requireCredentials();
      if (!this.thumbMediaId) throw new Error('缺少草稿封面素材 ID；请设置 WECHAT_THUMB_MEDIA_ID');
      const { article } = input;
      const result = await this.#post('draft/add', {
        articles: [{
          title: article.title,
          author: article.author,
          digest: article.digest,
          content: markdownToWechatHtml(article.content, article.title),
          content_source_url: '',
          thumb_media_id: this.thumbMediaId,
          need_open_comment: 0,
          only_fans_can_comment: 0,
        }],
      });
      if (!result.media_id) throw new Error('微信公众号未返回草稿 media_id');
      return { draftId: result.media_id, mode: 'live' };
    }
    if (action === 'submitPublish') {
      this.#requireCredentials();
      const result = await this.#post('freepublish/submit', { media_id: input.draftId });
      if (!result.publish_id) throw new Error('微信公众号未返回 publish_id');
      return { publicationId: result.publish_id, status: 'accepted', mode: 'live' };
    }
    if (action === 'queryPublishStatus') {
      this.#requireCredentials();
      const result = await this.#post('freepublish/get', { publish_id: input.publicationId });
      const publishStatus = Number(result.publish_status);
      const status = ({ 0: 'succeeded', 1: 'publishing', 2: 'failed', 3: 'failed', 4: 'failed', 5: 'succeeded', 6: 'failed' })[publishStatus] ?? 'unknown';
      return {
        status,
        mode: 'live',
        articleId: result.article_id ?? null,
        failReason: result.fail_reason ?? (publishStatus === 5 ? '发布成功后文章已被删除' : null),
      };
    }
    throw new Error(`Unsupported publisher action: ${action}`);
  }
}

export { markdownToWechatHtml };
