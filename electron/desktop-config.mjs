const desktopConfigKeys = ['imageBaseUrl', 'imageModel', 'imageApiKey', 'modelBaseUrl', 'modelName', 'modelApiKey', 'wechatAppId', 'wechatAppSecret', 'wechatThumbMediaId'];

/**
 * 合并已保存的桌面配置。
 *
 * 关键约定：读取失败不得阻止应用启动。钥匙串不可用、配置文件损坏或由另一份签名
 * 写入而无法解密时，降级为「使用环境变量配置 + 警告」，让用户仍能进设置页修复；
 * 只有在保存时（需要真正加密）才拒绝并明确报错。
 */
export function mergeSavedDesktopConfig(base, { encrypted, encryptionAvailable, decryptString } = {}) {
  if (!encrypted) return { config: { ...base }, warning: '' };
  if (!encryptionAvailable) {
    return {
      config: { ...base },
      warning: '系统安全存储（钥匙串）当前不可用，已跳过本机保存的接口配置，本次启动使用环境变量或空配置。解锁钥匙串后重启应用即可恢复；期间保存的配置需要重新填写。',
    };
  }
  let saved;
  try { saved = JSON.parse(decryptString(encrypted)); }
  catch {
    return {
      config: { ...base },
      warning: '已保存的桌面配置无法解密（可能是更换应用签名或配置损坏），已跳过；请在设置页重新保存接口配置。',
    };
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return { config: { ...base }, warning: '已保存的桌面配置格式无效，已跳过；请在设置页重新保存接口配置。' };
  }
  const config = { ...base };
  for (const key of desktopConfigKeys) {
    if (typeof saved[key] === 'string') config[key] = saved[key];
  }
  return { config, warning: '' };
}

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
