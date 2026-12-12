import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Android 版本同步可重复执行，缺失任一版本字段时保留原文件', t => {
  const root = mkdtempSync(join(tmpdir(), 'app-version-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'src/app', 'android/app']) mkdirSync(join(root, dir), { recursive: true });
  const script = join(root, 'scripts/sync-android-version.mjs');
  const gradle = join(root, 'android/app/build.gradle');
  copyFileSync(new URL('../scripts/sync-android-version.mjs', import.meta.url), script);
  writeFileSync(join(root, 'src/app/version.json'), JSON.stringify({ version: '2.1.100' }));
  const run = () => spawnSync(process.execPath, [script], { encoding: 'utf8' });
  writeFileSync(gradle, '    versionCode 1 // Android\r\n    versionName "1.0"\r\n');
  for (let i = 0; i < 2; i++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(gradle, 'utf8'), '    versionCode 2001100 // Android\r\n    versionName "2.1.100"\r\n');
  }
  for (const partial of ['// versionName "1.0"\nversionCode 1', 'versionName "1.0"\n// versionCode 1']) {
    writeFileSync(gradle, partial);
    assert.equal(run().status, 1);
    assert.equal(readFileSync(gradle, 'utf8'), partial);
  }
});
