// 公众号接口凭据：只保存在 DATA_DIR 下的独立文件，权限 0600。
// 不写入 SQLite，因此迁移包不会带上 AppSecret；换机器后需要重新填写。
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const credentialFile = dataDir => join(dataDir, 'wechat-credentials.json');

export function loadWechatCredentials(dataDir) {
  const file = credentialFile(dataDir);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const appId = String(parsed?.appId ?? '').trim();
    const appSecret = String(parsed?.appSecret ?? '').trim();
    return appId && appSecret ? { appId, appSecret } : null;
  } catch {
    return null;
  }
}

export function saveWechatCredentials(dataDir, { appId, appSecret } = {}) {
  const normalizedAppId = String(appId ?? '').trim();
  const normalizedSecret = String(appSecret ?? '').trim();
  if (!normalizedAppId || !normalizedSecret) throw new Error('AppID 和 AppSecret 都不能为空');
  mkdirSync(dataDir, { recursive: true });
  const file = credentialFile(dataDir);
  writeFileSync(file, JSON.stringify({ appId: normalizedAppId, appSecret: normalizedSecret }, null, 2), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* 文件系统不支持权限位时忽略 */ }
  return { appId: normalizedAppId, appSecret: normalizedSecret };
}

export function wechatCredentialPath(dataDir) {
  return credentialFile(dataDir);
}
