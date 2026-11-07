import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDesktopConfig } from './desktop-config.mjs';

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
