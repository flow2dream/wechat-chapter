import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decryptSecret, decodeDataKey, encryptSecret } from './data-key.js';

test('decodeDataKey accepts 32-byte base64url and hex', () => {
  const raw = randomBytes(32);
  assert.equal(decodeDataKey(raw.toString('base64url')).equals(raw), true);
  assert.equal(decodeDataKey(raw.toString('hex')).equals(raw), true);
  assert.throws(() => decodeDataKey('too-short'), /32 字节/);
});

test('encryptSecret round-trips and rejects a different key', () => {
  const key = randomBytes(32);
  const other = randomBytes(32);
  const blob = encryptSecret({ appSecret: 'secret-value' }, key);
  assert.equal(JSON.stringify(blob).includes('secret-value'), false);
  assert.deepEqual(decryptSecret(blob, key), { appSecret: 'secret-value' });
  assert.equal(decryptSecret(blob, other), null);
  assert.equal(decryptSecret({ ...blob, data: blob.data.slice(0, -2) }, key), null);
});
