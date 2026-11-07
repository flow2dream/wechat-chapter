import {renderArticle} from './article-renderer.js';
import {readMedia} from './article-media.js';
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
  constructor({ appId = process.env.WECHAT_APP_ID, appSecret = process.env.WECHAT_APP_SECRET, thumbMediaId = process.env.WECHAT_THUMB_MEDIA_ID, fetchImpl = fetch, store = null } = {}) {
    this.appId = appId;
    this.appSecret = appSecret;
    this.thumbMediaId = thumbMediaId;
    this.fetch = fetchImpl;
    this.store = store;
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

  async #get(endpoint, params = {}) {
    const url = new URL(`https://api.weixin.qq.com/cgi-bin/${endpoint}`);
    url.searchParams.set('access_token', await this.#accessToken());
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const response = await this.fetch(url, { signal: AbortSignal.timeout(30_000) });
    const payload = await response.json();
    if (!response.ok || payload.errcode) throw new Error(payload.errmsg || `微信公众号接口失败（HTTP ${response.status}）`);
    return payload;
  }

  // Comment permissions are account-level and optional: a missing setting keeps WeChat's default (closed).
  #commentOptions() {
    const account = this.store?.getSetting?.('account', {}) ?? {};
    const flag = value => (value === 1 || value === '1' ? 1 : 0);
    return { need_open_comment: flag(account.needOpenComment), only_fans_can_comment: flag(account.onlyFansCanComment) };
  }

  async execute(action, input) {
    if (action === 'validate') {
      this.#requireCredentials();
      await this.#accessToken();
      return { valid: true, mode: 'live' };
    }
    if (action === 'createDraft') {
      this.#requireCredentials();
      const { article } = input;
      const thumbMediaId = article.cover || this.thumbMediaId;
      if (!thumbMediaId) throw new Error('缺少草稿封面素材 ID；请设置 WECHAT_THUMB_MEDIA_ID');
      const { need_open_comment, only_fans_can_comment } = this.#commentOptions();
      const imageMap = new Map();
      for (const match of String(article.content).matchAll(/\/api\/media\/([a-f0-9-]{36})\/file/g)) {
        if(imageMap.has(match[0]))continue;
        const image=readMedia(match[1]);
        const url=new URL('https://api.weixin.qq.com/cgi-bin/media/uploadimg');
        url.searchParams.set('access_token',await this.#accessToken());
        const body=new FormData();body.append('media',new Blob([image.buffer],{type:image.mime}),image.id+(image.mime==='image/png'?'.png':'.jpg'));
        const response=await this.fetch(url,{method:'POST',body,signal:AbortSignal.timeout(30000)});
        const result=await response.json();
        if(!response.ok||result.errcode||!/^https?:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i.test(result.url||''))throw new Error(result.errmsg||'正文图片上传失败，原文已保留');
        imageMap.set(match[0],result.url.replace(/^http:/,'https:'));
      }
      const content=article.styleId||imageMap.size ? renderArticle(article,{resolveImage:url=>imageMap.get(url)||url}) : markdownToWechatHtml(article.content,article.title);
      const result = await this.#post('draft/add', {
        articles: [{
          title: article.title,
          author: article.author,
          digest: article.digest,
          content,
          content_source_url: '',
          thumb_media_id: thumbMediaId,
          need_open_comment,
          only_fans_can_comment,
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
    if (action === 'listDrafts') {
      this.#requireCredentials();
      const offset = Math.max(0, Number(input.offset ?? 0) || 0);
      const count = Math.max(1, Math.min(20, Number(input.count ?? 20) || 20));
      const result = await this.#get('draft/batchget', { offset, count });
      const items = (result.item ?? []).map(item => ({
        mediaId: item.media_id,
        updateTime: item.update_time,
        title: item.content?.news?.[0]?.title ?? '',
      }));
      return { items, totalCount: Number(result.total_count ?? items.length), itemCount: Number(result.item_count ?? items.length), offset, count, mode: 'live' };
    }
    if (action === 'deleteDraft') {
      this.#requireCredentials();
      const mediaId = String(input.mediaId ?? '').trim();
      if (!mediaId) throw new Error('缺少草稿 media_id');
      await this.#post('draft/delete', { media_id: mediaId });
      return { ok: true, mediaId, mode: 'live' };
    }
    if (action === 'uploadCover') {
      this.#requireCredentials();
      const buffer = input.buffer;
      if (!Buffer.isBuffer(buffer) || buffer.length < 12) throw new Error('封面须为 8MB 以内的 PNG/JPEG 图片');
      if (buffer.length > 8 * 1024 * 1024) throw new Error('封面须为 8MB 以内的 PNG/JPEG 图片');
      const isPng = buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const isJpeg = buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
      if (!isPng && !isJpeg) throw new Error('封面仅支持 PNG/JPEG 图片');
      const url = new URL('https://api.weixin.qq.com/cgi-bin/material/add_material');
      url.searchParams.set('access_token', await this.#accessToken());
      url.searchParams.set('type', 'image');
      const body = new FormData();
      body.append('media', new Blob([buffer], { type: isPng ? 'image/png' : 'image/jpeg' }), `cover.${isPng ? 'png' : 'jpg'}`);
      const response = await this.fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(60_000) });
      const result = await response.json();
      if (!response.ok || result.errcode || !result.media_id) throw new Error(result.errmsg || '封面素材上传失败');
      return { mediaId: result.media_id, url: String(result.url ?? '').replace(/^http:/, 'https:'), mode: 'live' };
    }
    throw new Error(`Unsupported publisher action: ${action}`);
  }
}

export { markdownToWechatHtml };
