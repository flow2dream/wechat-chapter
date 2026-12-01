import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWechatCredentials, saveWechatCredentials, wechatCredentialPath } from './wechat-credentials.js';

test('公众号凭据写入独立文件并按 0600 保存，可再次读回', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-credentials-'));
  try {
    assert.equal(loadWechatCredentials(dir), null);
    const saved = saveWechatCredentials(dir, { appId: ' wx1234567890 ', appSecret: ' secret-value ' });
    assert.deepEqual(saved, { appId: 'wx1234567890', appSecret: 'secret-value' });
    assert.deepEqual(loadWechatCredentials(dir), { appId: 'wx1234567890', appSecret: 'secret-value' });
    const file = wechatCredentialPath(dir);
    const mode = (await stat(file)).mode & 0o777;
    assert.equal(mode.toString(8), '600');
    const raw = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(raw, { appId: 'wx1234567890', appSecret: 'secret-value' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('公众号凭据缺少 AppID 或 AppSecret 时拒绝写入', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-credentials-'));
  try {
    assert.throws(() => saveWechatCredentials(dir, { appId: '', appSecret: 'secret' }), /不能为空/);
    assert.throws(() => saveWechatCredentials(dir, { appId: 'wx1', appSecret: '  ' }), /不能为空/);
    assert.equal(loadWechatCredentials(dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
