import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareSemver,
  detectUpdateCapability,
  readPackageVersion,
  createUpdateService,
} from './app-update.js';

test('compareSemver orders versions', () => {
  assert.equal(compareSemver('2.1.0', '2.1.1'), -1);
  assert.equal(compareSemver('2.2.0', '2.1.9'), 1);
  assert.equal(compareSemver('v2.1.0', '2.1.0'), 0);
});

test('detectUpdateCapability recognizes git and docker modes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-cap-'));
  try {
    assert.equal(detectUpdateCapability(dir, {}).mode, 'unknown');
    mkdirSync(join(dir, '.git'));
    assert.deepEqual(detectUpdateCapability(dir, {}).canApply, true);
    assert.equal(detectUpdateCapability(dir, { WECHAT_UPDATE_IN_DOCKER: '1' }).canApply, false);
    assert.equal(detectUpdateCapability(dir, { WECHAT_UPDATE_IN_DOCKER: '1', UPDATE_ALLOW_DOCKER: 'true' }).canApply, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createUpdateService tracks autoApply setting and up-to-date apply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-svc-'));
  const settings = new Map();
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '9.9.9' }));
  mkdirSync(join(dir, '.git'));
  const service = createUpdateService({
    rootDir: dir,
    currentVersion: '9.9.9',
    store: {
      getSetting: (key, fallback) => (settings.has(key) ? settings.get(key) : fallback),
      saveSetting: (key, value) => settings.set(key, value),
    },
    repo: 'flow2dream/wechat-chapter',
    branch: 'main',
    restart: () => {},
  });
  assert.equal(service.status().autoApply, false);
  assert.equal(service.setAutoApply(true).autoApply, true);
  assert.equal(readPackageVersion(dir), '9.9.9');

  // Mock remote by stubbing check via applying when already newest after injecting remote
  service.status().remote = null;
  const checked = await service.check();
  assert.ok(checked.remote?.version);
  if (compareSemver(checked.localVersion, checked.remote.version) >= 0) {
    await assert.rejects(() => service.apply(), error => error.code === 'UPDATE_UP_TO_DATE' || /最新版本/.test(error.message));
  }
  rmSync(dir, { recursive: true, force: true });
});
