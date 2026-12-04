import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWechatCredentials, saveWechatCredentials, wechatCredentialPath } from './wechat-credentials.js';

const key = () => randomBytes(32).toString('base64url');

test('公众号凭据加密写入独立文件并按 0600 保存，可再次读回', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-credentials-'));
  try {
    assert.equal(loadWechatCredentials(dir, {}), null);
    const saved = saveWechatCredentials(dir, { appId: ' wx1234567890 ', appSecret: ' secret-value ' }, {});
    assert.deepEqual(saved, { appId: 'wx1234567890', appSecret: 'secret-value' });
    assert.deepEqual(loadWechatCredentials(dir, {}), { appId: 'wx1234567890', appSecret: 'secret-value' });
    const file = wechatCredentialPath(dir);
    const mode = (await stat(file)).mode & 0o777;
    assert.equal(mode.toString(8), '600');
    const raw = await readFile(file, 'utf8');
    assert.equal(raw.includes('secret-value'), false);
    assert.equal(raw.includes('wx1234567890'), false);
    assert.match(raw, /aes-256-gcm/);
    const keyMode = (await stat(join(dir, '.app-data-key'))).mode & 0o777;
    assert.equal(keyMode.toString(8), '600');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('旧的明文凭据文件会在读取时改成密文', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-credentials-'));
  try {
    await writeFile(join(dir, 'wechat-credentials.json'), JSON.stringify({
      appId: 'wx1234567890',
      appSecret: 'secret-value',
    }));
    assert.deepEqual(loadWechatCredentials(dir, {}), { appId: 'wx1234567890', appSecret: 'secret-value' });
    const raw = await readFile(join(dir, 'wechat-credentials.json'), 'utf8');
    assert.equal(raw.includes('secret-value'), false);
    assert.equal(raw.includes('wx1234567890'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('密钥不一致时拒绝解密，避免把凭据当成未配置', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-credentials-'));
  try {
    saveWechatCredentials(dir, { appId: 'wx1', appSecret: 'secret-value' }, { APP_DATA_KEY: key() });
    assert.throws(
      () => loadWechatCredentials(dir, { APP_DATA_KEY: key() }),
      /无法解密/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('公众号凭据缺少 AppID 或 AppSecret 时拒绝写入', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-credentials-'));
  try {
    assert.throws(() => saveWechatCredentials(dir, { appId: '', appSecret: 'secret' }, {}), /不能为空/);
    assert.throws(() => saveWechatCredentials(dir, { appId: 'wx1', appSecret: '  ' }, {}), /不能为空/);
    assert.equal(loadWechatCredentials(dir, {}), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
