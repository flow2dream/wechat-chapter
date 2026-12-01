import {renderArticle} from './article-renderer.js';
import {extractLocalMediaId, readMedia} from './article-media.js';
import { ensureWechatCoverMediaId, listWechatCovers } from './wechat-covers.js';
import { createWechatError } from './wechat-errors.js';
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
  constructor({ appId = process.env.WECHAT_APP_ID, appSecret = process.env.WECHAT_APP_SECRET, thumbMediaId = process.env.WECHAT_THUMB_MEDIA_ID, apiBase = process.env.WECHAT_API_BASE ?? 'https://api.weixin.qq.com', fetchImpl = fetch, store = null } = {}) {
    this.appId = appId;
    this.apiBase = String(apiBase).replace(/\/$/, '');
    this.appSecret = appSecret;
    this.thumbMediaId = thumbMediaId || store?.getSetting?.('wechat.thumbMediaId', '') || '';
    this.fetch = fetchImpl;
    this.store = store;
    this.token = null;
    this.tokenExpiresAt = 0;
    // token 刷新单飞：并发请求共享同一个进行中的刷新 Promise，避免互相顶掉对方的 token。
    this.tokenInFlight = null;
  }

  get configured() {
    return Boolean(this.appId && this.appSecret);
  }

  setCredentials({ appId, appSecret } = {}) {
    this.appId = String(appId ?? '').trim();
    this.appSecret = String(appSecret ?? '').trim();
    this.#clearToken();
    return this;
  }

  get ready() {
    if (!this.configured) return false;
    if (this.thumbMediaId) return true;
    const covers = listWechatCovers(this.store);
    // 本机封面在写入草稿时会同步到微信，因此有 localId 也算就绪。
    return covers.some(item => item?.mediaId || item?.localId);
  }

  #requireCredentials() {
    if (!this.configured) throw new Error('公众号接口未配置；请在设置页保存 AppID 和 AppSecret');
  }

  // 微信侧 token 状态类错误：刷新 token 后重试一次即可恢复。
  static #tokenErrorCodes = new Set([40001, 40014, 41001, 42001]);
  #isTokenError(payload) {
    return Boolean(payload && WechatPublisher.#tokenErrorCodes.has(Number(payload.errcode)));
  }

  #clearToken() {
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  // 统一的 token 感知请求：第一次尝试返回 token 状态类错误（40001/40014/41001/42001）时
  // 清空缓存、刷新一次 token 再重试一遍同一请求，仍失败才把错误抛给调用方。
  // 并发场景里多个调用各自刷新 token 会互相顶掉对方，导致后续请求 40001；单飞 + 重试消除这一故障。
  async #tokenRequest(send) {
    const first = await send(await this.#accessToken());
    if (this.#isTokenError(first.payload)) {
      this.#clearToken();
      const second = await send(await this.#accessToken());
      return second;
    }
    return first;
  }

  async #accessToken() {
    this.#requireCredentials();
    // 提前 5 分钟视为过期：微信旧 token 保留 5 分钟宽限，跨进程或时钟偏差下比 60 秒更稳。
    if (this.token && this.tokenExpiresAt > Date.now() + 300_000) return this.token;
    if (this.tokenInFlight) return this.tokenInFlight;
    this.tokenInFlight = (async () => {
      const url = new URL(`${this.apiBase}/cgi-bin/token`);
      url.searchParams.set('grant_type', 'client_credential');
      url.searchParams.set('appid', this.appId);
      url.searchParams.set('secret', this.appSecret);
      const response = await this.fetch(url, { signal: AbortSignal.timeout(30_000) });
      const payload = await response.json();
      if (!response.ok || payload.errcode || !payload.access_token) throw createWechatError(payload, { status: response.status, fallback: '获取公众号 access_token 失败' });
      this.token = payload.access_token;
      this.tokenExpiresAt = Date.now() + Number(payload.expires_in ?? 7200) * 1000;
      return this.token;
    })();
    try {
      return await this.tokenInFlight;
    } catch (error) {
      // 刷新失败（含并发方一起失败）后清空 token，让下一次调用重新尝试而不是带着坏 token 走完有效期。
      this.#clearToken();
      throw error;
    } finally {
      this.tokenInFlight = null;
    }
  }

  async #post(endpoint, body) {
    const { response, payload } = await this.#tokenRequest(token => {
      const url = new URL(`${this.apiBase}/cgi-bin/${endpoint}`);
      url.searchParams.set('access_token', token);
      return this.#sendJson(url, body);
    });
    if (!response.ok || payload.errcode) throw createWechatError(payload, { status: response.status, fallback: '微信公众号接口失败' });
    return payload;
  }

  async #get(endpoint, params = {}) {
    const { response, payload } = await this.#tokenRequest(token => {
      const url = new URL(`${this.apiBase}/cgi-bin/${endpoint}`);
      url.searchParams.set('access_token', token);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
      return this.#send(url);
    });
    if (!response.ok || payload.errcode) throw createWechatError(payload, { status: response.status, fallback: '微信公众号接口失败' });
    return payload;
  }

  // 表单上传（uploadimg / add_material）也走 token 重试，路径与 JSON 接口一致。
  async #postForm(endpoint, token, formData, timeoutMs) {
    const url = new URL(`${this.apiBase}/cgi-bin/${endpoint}`);
    url.searchParams.set('access_token', token);
    const response = await this.fetch(url, { method: 'POST', body: formData, signal: AbortSignal.timeout(timeoutMs) });
    return { response, payload: await response.json() };
  }

  async #sendJson(url, body) {
    const response = await this.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify(body),
    });
    return { response, payload: await response.json() };
  }

  async #send(url) {
    const response = await this.fetch(url, { signal: AbortSignal.timeout(30_000) });
    return { response, payload: await response.json() };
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
      // 封面：文章指定 / 本机封面库 / 默认 thumb。本机封面会在这里同步成微信 media_id。
      const thumbMediaId = await ensureWechatCoverMediaId({
        store: this.store,
        publisher: this,
        coverRef: article.cover || this.thumbMediaId || '',
      });
      const { need_open_comment, only_fans_can_comment } = this.#commentOptions();
      // 外链图片在公众号正文里会被过滤，明确要求先导入素材库，避免静默丢图。
      for (const match of String(article.content).matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)|<img[^>]+src=["'](https?:\/\/[^"']+)["']/gi)) {
        const external = match[1] || match[2];
        if (/^https:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i.test(external)) continue;
        throw new Error(`正文包含外部图片：${external}。请先上传到本软件素材库，审核通过写入草稿时会自动转到微信。`);
      }
      const imageMap = new Map();
      const remember = (localPath, wechatUrl) => {
        imageMap.set(localPath, wechatUrl);
        if (localPath.endsWith('/file')) imageMap.set(localPath.replace(/\/file$/, ''), wechatUrl);
        else imageMap.set(`${localPath}/file`, wechatUrl);
      };
      // 同一张本地素材上传过就复用微信 URL，避免每次创建草稿重复上传。
      const imageCache = this.store?.getSetting?.('wechat.imageUrls', {}) ?? {};
      const cacheDirty = { value: false };
      for (const match of String(article.content).matchAll(/\/api\/media\/([a-f0-9-]{36})(?:\/file)?/g)) {
        const localPath = match[0];
        if (imageMap.has(localPath)) continue;
        const localId = match[1] || extractLocalMediaId(localPath);
        const image = readMedia(localId);
        const cacheKey = `${this.appId}:${image.id}`;
        const cached = imageCache?.[cacheKey];
        const wechatUrl = /^https:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i.test(cached || '') ? cached : null;
        if (wechatUrl) { remember(localPath, wechatUrl); continue; }
        const uploaded = await this.#tokenRequest(token => {
          const body = new FormData();
          body.append('media', new Blob([image.buffer], { type: image.mime }), image.id + (image.mime === 'image/png' ? '.png' : '.jpg'));
          return this.#postForm('media/uploadimg', token, body, 30000);
        }).then(({ response, payload }) => {
          if (!response.ok || payload.errcode || !/^https?:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i.test(payload.url || '')) {
            throw createWechatError(payload, { status: response.status, fallback: '正文图片上传失败，原文已保留' });
          }
          return payload.url.replace(/^http:/, 'https:');
        });
        remember(localPath, uploaded);
        if (this.store?.saveSetting && imageCache && typeof imageCache === 'object') {
          imageCache[cacheKey] = uploaded;
          cacheDirty.value = true;
        }
      }
      if (cacheDirty.value) this.store.saveSetting('wechat.imageUrls', imageCache);
      // 始终走 renderArticle，避免纯 qpic / 本地图被 markdownToWechatHtml 剥掉 img。
      const content = renderArticle(
        { ...article, styleId: article.styleId || 'clean' },
        {
          resolveImage: url => imageMap.get(url)
            || imageMap.get(url.replace(/\/file$/, ''))
            || imageMap.get(url.endsWith('/file') ? url : `${url}/file`)
            || url,
        },
      );
      if (/\/api\/media\/[a-f0-9-]{36}/i.test(content) || /图片尚未导入素材库/.test(content)) {
        throw new Error('正文仍有未同步到微信的图片；请确认图片已上传到本软件素材库后重试');
      }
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
      return { draftId: result.media_id, thumbMediaId, mode: 'live' };
    }
    if (action === 'submitPublish') {
      this.#requireCredentials();
      // 订阅号没有发布接口权限（微信返回 48001）：在提交前拦截，给出可执行的处置而不是让用户对着错误码猜。
      const accountType = this.store?.getSetting?.('account', {})?.type;
      if (accountType === '订阅号') {
        throw createWechatError({ errcode: 48001, errmsg: '订阅号不支持 API 发布' });
      }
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
      const { response, payload: result } = await this.#tokenRequest(token => {
        const url = new URL(`${this.apiBase}/cgi-bin/material/add_material`);
        url.searchParams.set('access_token', token);
        url.searchParams.set('type', 'image');
        const body = new FormData();
        body.append('media', new Blob([buffer], { type: isPng ? 'image/png' : 'image/jpeg' }), `cover.${isPng ? 'png' : 'jpg'}`);
        return this.fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(60_000) }).then(async sent => ({ response: sent, payload: await sent.json() }));
      });
      if (!response.ok || result.errcode || !result.media_id) throw createWechatError(result, { status: response.status, fallback: '封面素材上传失败' });
      return { mediaId: result.media_id, url: String(result.url ?? '').replace(/^http:/, 'https:'), mode: 'live' };
    }
    throw new Error(`Unsupported publisher action: ${action}`);
  }
}

export { markdownToWechatHtml };
