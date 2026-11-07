const envKeys = {
  IMAGE_BASE_URL: 'imageBaseUrl',
  IMAGE_MODEL: 'imageModel',
  IMAGE_API_KEY: 'imageApiKey',
  MODEL_BASE_URL: 'modelBaseUrl',
  MODEL_NAME: 'modelName',
  MODEL_API_KEY: 'modelApiKey',
  WECHAT_APP_ID: 'wechatAppId',
  WECHAT_APP_SECRET: 'wechatAppSecret',
  WECHAT_THUMB_MEDIA_ID: 'wechatThumbMediaId',
};

export function parseDesktopEnv(text) {
  if (typeof text !== 'string') throw new Error('环境配置文件必须是文本');
  const output = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (!match || !envKeys[match[1]]) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    if (/[\r\n\0]/.test(value) || value.length > 4096) throw new Error(`${match[1]} 的值无效`);
    output[envKeys[match[1]]] = value;
  }
  if (!Object.keys(output).length) throw new Error('所选文件没有可导入的模型或公众号配置项');
  return output;
}
