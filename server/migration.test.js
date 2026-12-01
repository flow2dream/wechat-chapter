import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exportMigrationPackage, importMigrationPackage } from './migration.js';

function fixtureDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE articles (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE wechat_contents (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE wechat_content_snapshots (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE wechat_sync_runs (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE wechat_submissions (id TEXT PRIMARY KEY, data TEXT);
    CREATE TABLE wechat_drafts (media_id TEXT PRIMARY KEY, data TEXT);
    INSERT INTO articles VALUES ('a1', '{}');
    INSERT INTO wechat_contents VALUES ('c1', '{}');
  `);
  db.close();
}

test('migration package exports SQLite and media, then imports with a backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'gaoxu-migration-test-'));
  const sourceData = join(root, 'source');
  mkdirSync(join(sourceData, 'article-media'), { recursive: true });
  writeFileSync(join(sourceData, 'article-media', 'cover.png'), 'png-bytes');
  const sourceDb = join(root, 'source.sqlite');
  fixtureDatabase(sourceDb);

  const sourceStore = {
    vacuumInto(target) { copyFileSync(sourceDb, target); },
  };
  const pkg = exportMigrationPackage({ store: sourceStore, dataDir: sourceData, appVersion: 'test' });
  assert.ok(pkg.buffer.length > 0);
  assert.equal(pkg.manifest.format, 'gaoxu-migration');
  assert.equal(pkg.manifest.counts.articles, 1);
  assert.equal(pkg.manifest.counts.mediaFiles, 1);

  const targetData = join(root, 'target');
  mkdirSync(targetData, { recursive: true });
  let importedDb = '';
  const targetStore = {
    vacuumInto(target) { writeFileSync(target, 'backup'); },
    replaceFromSqlite(source) { importedDb = source; },
  };
  const result = importMigrationPackage({ store: targetStore, dataDir: targetData, buffer: pkg.buffer });

  assert.equal(result.ok, true);
  assert.ok(importedDb.endsWith('publisher.sqlite'));
  assert.equal(existsSync(join(targetData, 'article-media', 'cover.png')), true);
  assert.equal(existsSync(join(result.backupPath, 'publisher.sqlite')), true);
});
