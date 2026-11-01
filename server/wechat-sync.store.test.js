import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

test('WeChat sync upserts current content and preserves each metrics snapshot', () => {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const dataDir = mkdtempSync(resolve(tmpdir(), 'wechat-sync-store-'));
  const script = `
    import assert from 'node:assert/strict';
    import { randomUUID } from 'node:crypto';
    import { store } from './server/store.js';
    import { validateWechatSyncPayload } from './server/wechat-sync.js';
    const accountId = 'account-test';
    const base = { sourceUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg', pageType: 'published', sourcePageTitle: '已发表内容', accountId, items: [{ externalId: 'article-1', title: '标题', author: '作者', summary: '摘要', url: 'https://mp.weixin.qq.com/s/article-1', publishedAt: '2026-10-31T08:00:00.000Z', metrics: [{ name: 'read_count', value: 10, unit: 'views', period: 'lifetime' }] }] };
    const first = store.saveWechatSync(validateWechatSyncPayload({ ...base, capturedAt: '2026-11-01T08:00:00.000Z' }), randomUUID());
    const second = store.saveWechatSync(validateWechatSyncPayload({ ...base, capturedAt: '2026-11-01T09:00:00.000Z', items: [{ ...base.items[0], metrics: [{ name: 'read_count', value: 18, unit: 'views', period: 'lifetime' }] }] }), randomUUID());
    const contents = store.wechatContents({ accountId });
    assert.equal(first.insertedCount, 1);
    assert.equal(first.status, 'succeeded');
    assert.equal(first.skippedCount, 0);
    assert.equal(second.insertedCount, 0);
    assert.equal(second.updatedCount, 1);
    assert.equal(contents.length, 1);
    assert.equal(contents[0].metrics[0].value, 18);
    assert.equal(contents[0].sourcePageTitle, '已发表内容');
    assert.equal(store.wechatContentSnapshots(contents[0].id).length, 2);
    assert.equal(store.wechatSyncRuns({ limit: 5 }).length, 2);
  `;
  try {
    execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: projectRoot,
      env: { ...process.env, DATA_DIR: dataDir },
      stdio: 'pipe',
    });
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
