function boundedString(value, field, maxLength, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') throw new Error(`${field} must be a string`);
  const normalized = value.trim();
  if (normalized.length > maxLength || /[\r\n\0]/.test(normalized)) throw new Error(`${field} is invalid`);
  return normalized;
}

export function validateDesktopConfig(input, current = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('配置格式无效');
  const modelBaseUrl = boundedString(input.modelBaseUrl, 'MODEL_BASE_URL', 500, current.modelBaseUrl ?? '').replace(/\/$/, '');
  if (modelBaseUrl) {
    let parsed;
    try { parsed = new URL(modelBaseUrl); } catch { throw new Error('模型服务地址无效'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('模型服务地址必须是 HTTP(S) 地址');
  }
  const next = {
    modelBaseUrl,
    modelName: boundedString(input.modelName, 'MODEL_NAME', 160, current.modelName ?? ''),
    modelApiKey: input.clearModelApiKey ? '' : boundedString(input.modelApiKey, 'MODEL_API_KEY', 4096, current.modelApiKey ?? ''),
    wechatAppId: boundedString(input.wechatAppId, 'WECHAT_APP_ID', 160, current.wechatAppId ?? ''),
    wechatAppSecret: input.clearWechatAppSecret ? '' : boundedString(input.wechatAppSecret, 'WECHAT_APP_SECRET', 1024, current.wechatAppSecret ?? ''),
    wechatThumbMediaId: input.clearWechatThumbMediaId ? '' : boundedString(input.wechatThumbMediaId, 'WECHAT_THUMB_MEDIA_ID', 512, current.wechatThumbMediaId ?? ''),
  };
  if (input.modelApiKey === '' && current.modelApiKey && !input.clearModelApiKey) next.modelApiKey = current.modelApiKey;
  if (input.wechatAppSecret === '' && current.wechatAppSecret && !input.clearWechatAppSecret) next.wechatAppSecret = current.wechatAppSecret;
  if (input.wechatThumbMediaId === '' && current.wechatThumbMediaId && !input.clearWechatThumbMediaId) next.wechatThumbMediaId = current.wechatThumbMediaId;
  const modelHasAnyField = Boolean(next.modelBaseUrl || next.modelName || next.modelApiKey);
  if (modelHasAnyField && ![next.modelBaseUrl, next.modelName, next.modelApiKey].every(Boolean)) throw new Error('模型服务需要同时配置服务地址、模型名称和 API Key');
  if (['imageBaseUrl','imageModel','imageApiKey','clearImageApiKey'].some(key=>key in input||key in current)) {
    next.imageBaseUrl=boundedString(input.imageBaseUrl,'IMAGE_BASE_URL',500,current.imageBaseUrl??'').replace(/\/$/,'');
    next.imageModel=boundedString(input.imageModel,'IMAGE_MODEL',160,current.imageModel??'');
    next.imageApiKey=input.clearImageApiKey?'':boundedString(input.imageApiKey,'IMAGE_API_KEY',4096,current.imageApiKey??'');
    if(input.imageApiKey===''&&current.imageApiKey&&!input.clearImageApiKey)next.imageApiKey=current.imageApiKey;
    if(next.imageBaseUrl){let url;try{url=new URL(next.imageBaseUrl);}catch{throw new Error('图片服务地址无效');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('图片服务地址必须为 HTTP(S)');}
    const fields=[next.imageBaseUrl,next.imageModel,next.imageApiKey];
    if(fields.some(Boolean)&&!fields.every(Boolean))throw new Error('图片服务需要同时配置地址、模型名称和 API Key');
  }
  if (Boolean(next.wechatAppId) !== Boolean(next.wechatAppSecret)) throw new Error('微信公众号需要同时配置 AppID 和 AppSecret');
  return next;
}
