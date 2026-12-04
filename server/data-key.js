// 落盘机密的密钥与 AES-256-GCM。
// 优先使用环境变量 APP_DATA_KEY（不在 DATA_DIR 里）；否则在数据目录生成 .app-data-key。
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const AAD = Buffer.from('wechat-data-console:v1');

export function keyFilePath(dataDir, env = process.env) {
  const custom = String(env.APP_DATA_KEY_FILE ?? '').trim();
  if (custom) return custom;
  return join(dataDir, '.app-data-key');
}

export function decodeDataKey(text) {
  const raw = String(text ?? '').trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) {
    const hex = Buffer.from(raw, 'hex');
    if (hex.length === 32) return hex;
  }
  const decoded = Buffer.from(raw, raw.includes('+') || raw.includes('/') ? 'base64' : 'base64url');
  if (decoded.length !== 32) {
    throw new Error('APP_DATA_KEY 必须是 32 字节，可用 base64 或 64 位十六进制');
  }
  return decoded;
}

export function writeSecretFile(file, contents) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* 部分文件系统没有权限位 */ }
}

export function dataKeyStatus(dataDir, env = process.env) {
  if (String(env.APP_DATA_KEY ?? '').trim()) return { source: 'env' };
  const file = keyFilePath(dataDir, env);
  return { source: existsSync(file) ? 'file' : 'absent', file };
}

/** 加密时用第一把钥匙。环境变量优先；没有时才读取或创建数据目录里的钥匙文件。 */
export function openDataKeys(dataDir, env = process.env) {
  const keys = [];
  const fromEnv = String(env.APP_DATA_KEY ?? '').trim();
  if (fromEnv) keys.push({ id: 'env', key: decodeDataKey(fromEnv) });
  const file = keyFilePath(dataDir, env);
  if (!fromEnv) {
    if (!existsSync(file)) writeSecretFile(file, `${randomBytes(32).toString('base64url')}\n`);
    keys.push({ id: 'file', key: decodeDataKey(readFileSync(file, 'utf8')) });
  } else if (existsSync(file)) {
    try {
      const leftover = decodeDataKey(readFileSync(file, 'utf8'));
      if (!leftover.equals(keys[0].key)) keys.push({ id: 'file', key: leftover });
    } catch { /* 残留钥匙读不出来时只使用环境变量 */ }
  }
  return keys;
}

export function encryptSecret(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return {
    alg: 'aes-256-gcm',
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    data: data.toString('base64url'),
  };
}

export function decryptSecret(blob, key) {
  try {
    if (!blob || blob.alg !== 'aes-256-gcm' || !blob.iv || !blob.tag || !blob.data) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64url'));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(blob.data, 'base64url')),
      decipher.final(),
    ]);
    return JSON.parse(plaintext.toString('utf8'));
  } catch {
    return null;
  }
}
