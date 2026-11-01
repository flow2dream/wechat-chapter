import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDesktopEnv } from './desktop-env.mjs';

test('desktop env import keeps only supported model and WeChat settings', () => {
  const values = parseDesktopEnv([
    '# settings',
    'MODEL_BASE_URL=https://relay.example/v1',
    'MODEL_NAME="model-a"',
    'MODEL_API_KEY=private-key # comment',
    'WECHAT_APP_ID=wx-example',
    "WECHAT_APP_SECRET='secret-value'",
    'WECHAT_THUMB_MEDIA_ID=cover-id',
    'DATABASE_URL=ignored',
  ].join('\n'));
  assert.deepEqual(values, {
    modelBaseUrl: 'https://relay.example/v1',
    modelName: 'model-a',
    modelApiKey: 'private-key',
    wechatAppId: 'wx-example',
    wechatAppSecret: 'secret-value',
    wechatThumbMediaId: 'cover-id',
  });
});

test('desktop env import rejects files without supported keys', () => {
  assert.throws(() => parseDesktopEnv('# no supported config\nDATABASE_URL=x'), /没有可导入/);
});
