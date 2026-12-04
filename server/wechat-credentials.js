// 公众号接口凭据：AES-256-GCM 后写入 DATA_DIR/wechat-credentials.json，权限 0600。
// 不写入 SQLite，因此迁移包不会带上 AppSecret；换机器后需要重新填写，或同时带走解密密钥。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decryptSecret, encryptSecret, openDataKeys, writeSecretFile } from './data-key.js';

const credentialFile = dataDir => join(dataDir, 'wechat-credentials.json');

function normalize(appId, appSecret) {
  return {
    appId: String(appId ?? '').trim(),
    appSecret: String(appSecret ?? '').trim(),
  };
}

export function loadWechatCredentials(dataDir, env = process.env) {
  const file = credentialFile(dataDir);
  if (!existsSync(file)) return null;
  let parsed;
  try { parsed = JSON.parse(readFileSync(file, 'utf8')); }
  catch { return null; }
  if (parsed?.enc) {
    const keys = openDataKeys(dataDir, env);
    for (let index = 0; index < keys.length; index += 1) {
      const opened = decryptSecret(parsed.enc, keys[index].key);
      const creds = opened ? normalize(opened.appId, opened.appSecret) : null;
      if (!creds?.appId || !creds.appSecret) continue;
      if (index > 0) saveWechatCredentials(dataDir, creds, env);
      return creds;
    }
    throw new Error('公众号凭据无法解密。请确认 APP_DATA_KEY 与加密时一致，或恢复 DATA_DIR/.app-data-key。');
  }
  const legacy = normalize(parsed?.appId, parsed?.appSecret);
  if (!legacy.appId || !legacy.appSecret) return null;
  saveWechatCredentials(dataDir, legacy, env);
  return legacy;
}

export function saveWechatCredentials(dataDir, { appId, appSecret } = {}, env = process.env) {
  const creds = normalize(appId, appSecret);
  if (!creds.appId || !creds.appSecret) throw new Error('AppID 和 AppSecret 都不能为空');
  const keys = openDataKeys(dataDir, env);
  writeSecretFile(credentialFile(dataDir), `${JSON.stringify({ v: 1, enc: encryptSecret(creds, keys[0].key) }, null, 2)}\n`);
  return creds;
}

export function wechatCredentialPath(dataDir) {
  return credentialFile(dataDir);
}
