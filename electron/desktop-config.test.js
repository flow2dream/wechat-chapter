import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDesktopConfig, mergeSavedDesktopConfig } from './desktop-config.mjs';

const existing = {
  modelBaseUrl: 'https://relay.example/v1',
  modelName: 'model-a',
  modelApiKey: 'existing-model-key',
  wechatAppId: 'wx-existing',
  wechatAppSecret: 'existing-wechat-secret',
  wechatThumbMediaId: 'cover-id',
};

test('desktop settings preserve blank secrets and media IDs and allow explicit clearing', () => {
  const preserved = validateDesktopConfig({ modelBaseUrl: existing.modelBaseUrl, modelName: existing.modelName, wechatAppId: existing.wechatAppId }, existing);
  assert.equal(preserved.modelApiKey, existing.modelApiKey);
  assert.equal(preserved.wechatAppSecret, existing.wechatAppSecret);
  assert.equal(preserved.wechatThumbMediaId, existing.wechatThumbMediaId);
  const cleared = validateDesktopConfig({ clearModelApiKey: true, clearWechatAppSecret: true, clearWechatThumbMediaId: true, modelBaseUrl: '', modelName: '', wechatAppId: '' }, existing);
  assert.equal(cleared.modelApiKey, '');
  assert.equal(cleared.wechatAppSecret, '');
  assert.equal(cleared.wechatThumbMediaId, '');
});

test('desktop settings require complete model and WeChat credential pairs', () => {
  assert.throws(() => validateDesktopConfig({ modelBaseUrl: 'https://relay.example/v1', modelName: 'model-a', modelApiKey: '' }, { ...existing, modelApiKey: '' }), /需要同时配置/);
  assert.throws(() => validateDesktopConfig({ wechatAppId: 'wx-id', wechatAppSecret: '' }, { ...existing, wechatAppSecret: '' }), /需要同时配置 AppID/);
});

test('desktop settings reject credential-bearing URLs and invalid values', () => {
  assert.throws(() => validateDesktopConfig({ modelBaseUrl: 'https://user:pass@relay.example/v1' }, existing), /必须是 HTTP/);
  assert.throws(() => validateDesktopConfig({ modelName: 'bad\nvalue' }, existing), /invalid/);
});

test('desktop settings preserve the existing API key when the input is left blank', () => {
  const next = validateDesktopConfig({ modelBaseUrl: existing.modelBaseUrl, modelName: existing.modelName, modelApiKey: '' }, existing);
  assert.equal(next.modelApiKey, existing.modelApiKey);
});

test('image service is optional, preserves its encrypted secret and validates complete settings',()=>{
 const image={imageBaseUrl:'https://images.example/v1',imageModel:'illustration',imageApiKey:'private'};
 assert.equal(validateDesktopConfig({imageApiKey:''},image).imageApiKey,'private');
 assert.throws(()=>validateDesktopConfig({imageBaseUrl:'https://images.example/v1'}),/图片服务/);
 assert.throws(()=>validateDesktopConfig({...image,imageBaseUrl:'file:///tmp'}),/HTTP/);
 const cleared=validateDesktopConfig({imageBaseUrl:'',imageModel:'',clearImageApiKey:true},image);assert.equal(cleared.imageApiKey,'');
});

test('saved config load degrades to a warning instead of failing app startup', () => {
  const base = { modelBaseUrl: '', modelName: '', modelApiKey: '' };

  // 没有已保存文件：静默使用传入的基配置。
  const none = mergeSavedDesktopConfig(base, { encrypted: null });
  assert.deepEqual(none, { config: base, warning: '' });

  // 钥匙串不可用：不得抛错，返回警告并保留基配置（用户仍能进设置页修复）。
  const locked = mergeSavedDesktopConfig(base, { encrypted: Buffer.from('x'), encryptionAvailable: false });
  assert.deepEqual(locked.config, base);
  assert.match(locked.warning, /钥匙串/);

  // 配置无法解密（换签名/损坏）：同样降级而不是中断启动。
  const broken = mergeSavedDesktopConfig(base, { encrypted: Buffer.from('x'), encryptionAvailable: true, decryptString: () => { throw new Error('bad decrypt'); } });
  assert.deepEqual(broken.config, base);
  assert.match(broken.warning, /无法解密/);

  // 解密结果不是对象：视为格式无效。
  const malformed = mergeSavedDesktopConfig(base, { encrypted: Buffer.from('x'), encryptionAvailable: true, decryptString: () => '[]' });
  assert.deepEqual(malformed.config, base);
  assert.match(malformed.warning, /格式无效/);
});

test('saved config load merges known string fields and ignores unknown keys', () => {
  const base = { modelBaseUrl: '', modelName: '', modelApiKey: '', unknown: 'keep' };
  const saved = JSON.stringify({ modelBaseUrl: 'https://relay.example/v1', modelName: 'model-a', modelApiKey: 'k', injected: '<script>' });
  const merged = mergeSavedDesktopConfig(base, { encrypted: Buffer.from('x'), encryptionAvailable: true, decryptString: () => saved });
  assert.equal(merged.warning, '');
  assert.equal(merged.config.modelBaseUrl, 'https://relay.example/v1');
  assert.equal(merged.config.modelName, 'model-a');
  assert.equal(merged.config.modelApiKey, 'k');
  assert.equal(merged.config.injected, undefined);
  assert.equal(merged.config.unknown, 'keep');
  assert.notEqual(merged.config, base, '不得修改调用方传入的对象');
});
