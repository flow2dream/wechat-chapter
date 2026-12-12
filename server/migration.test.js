import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createArticleEvolutionStore } from './article-evolution.js';
import { exportMigrationPackage, importMigrationPackage, MIGRATION_VERSION } from './migration.js';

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

test('migration package exports SQLite, media and evolution, then imports with a backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'gaoxu-migration-test-'));
  const sourceData = join(root, 'source');
  mkdirSync(join(sourceData, 'article-media'), { recursive: true });
  mkdirSync(join(sourceData, 'article-evolution'), { recursive: true });
  writeFileSync(join(sourceData, 'article-media', 'cover.png'), 'png-bytes');
  writeFileSync(join(sourceData, 'article-evolution', 'published-recent.json'), '{"items":[]}');
  writeFileSync(join(sourceData, 'article-evolution', 'latest-analysis.md'), '# analysis\n');
  const sourceDb = join(root, 'source.sqlite');
  fixtureDatabase(sourceDb);

  const sourceStore = {
    vacuumInto(target) { copyFileSync(sourceDb, target); },
  };
  const pkg = exportMigrationPackage({ store: sourceStore, dataDir: sourceData, appVersion: 'test' });
  assert.ok(pkg.buffer.length > 0);
  assert.equal(pkg.manifest.format, 'gaoxu-migration');
  assert.equal(pkg.manifest.version, MIGRATION_VERSION);
  assert.deepEqual(pkg.manifest.includes, ['publisher.sqlite', 'article-media', 'article-evolution']);
  assert.equal(pkg.manifest.counts.articles, 1);
  assert.equal(pkg.manifest.counts.mediaFiles, 1);
  assert.equal(pkg.manifest.counts.evolutionFiles, 2);

  const targetData = join(root, 'target');
  mkdirSync(join(targetData, 'article-evolution'), { recursive: true });
  writeFileSync(join(targetData, 'article-evolution', 'old.md'), 'old');
  let importedDb = '';
  const targetStore = {
    vacuumInto(target) { writeFileSync(target, 'backup'); },
    replaceFromSqlite(source) { importedDb = source; },
  };
  const result = importMigrationPackage({ store: targetStore, dataDir: targetData, buffer: pkg.buffer });

  assert.equal(result.ok, true);
  assert.ok(importedDb.endsWith('publisher.sqlite'));
  assert.equal(existsSync(join(targetData, 'article-media', 'cover.png')), true);
  assert.equal(existsSync(join(targetData, 'article-evolution', 'published-recent.json')), true);
  assert.equal(existsSync(join(targetData, 'article-evolution', 'latest-analysis.md')), true);
  assert.equal(existsSync(join(targetData, 'article-evolution', 'old.md')), false);
  assert.equal(existsSync(join(result.backupPath, 'publisher.sqlite')), true);
  assert.equal(existsSync(join(result.backupPath, 'article-evolution', 'old.md')), true);
});

test('导入迁移包后能回看独立复盘、按文章查询证据，并替换目标机器的旧记忆', t => {
  const root = mkdtempSync(join(tmpdir(), 'evolution-migration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root,'input');
  const output = join(root,'output');
  const source = createArticleEvolutionStore(dataDir);
  const target = createArticleEvolutionStore(output);
  source.savePublishedRecent({ items: [{ id: 'a', title: '已发表文章', reads: 15 }] });
  source.saveAnalysisBundle({ latestAnalysis: '完整复盘正文', points: [], apply: '' });
  const id = source.getMemory().reviews[0].id;
  target.saveLatestAnalysis('之前的复盘');
  const previous = target.getMemory().reviews[0].id;
  const file = join(root, 'publisher.sqlite');
  fixtureDatabase(file);
  const store = { vacuumInto(path) { copyFileSync(file, path); }, replaceFromSqlite() {} };
  const { buffer } = exportMigrationPackage({store, dataDir});
  const { backupPath } = importMigrationPackage({store, buffer, dataDir:output});
  assert.equal(target.review(id).markdown, '完整复盘正文');
  assert.equal(target.articleProfile('a').reviews[0].id, id);
  assert.equal(target.review(previous), null);
  assert.equal(createArticleEvolutionStore(backupPath).review(previous).markdown, '之前的复盘');
});

test('migration import accepts v1 packages without article-evolution', () => {
  const root = mkdtempSync(join(tmpdir(), 'gaoxu-migration-v1-'));
  const sourceData = join(root, 'source');
  mkdirSync(join(sourceData, 'article-media'), { recursive: true });
  writeFileSync(join(sourceData, 'article-media', 'cover.png'), 'png-bytes');
  const sourceDb = join(root, 'source.sqlite');
  fixtureDatabase(sourceDb);

  const sourceStore = {
    vacuumInto(target) { copyFileSync(sourceDb, target); },
  };
  const pkg = exportMigrationPackage({ store: sourceStore, dataDir: sourceData, appVersion: 'test' });

  const work = mkdtempSync(join(tmpdir(), 'gaoxu-repack-'));
  const zipFile = join(work, 'in.zip');
  writeFileSync(zipFile, pkg.buffer);
  execFileSync('unzip', ['-q', '-o', zipFile, '-d', work]);
  rmSync(join(work, 'article-evolution'), { recursive: true, force: true });
  const manifest = JSON.parse(readFileSync(join(work, 'manifest.json'), 'utf8'));
  manifest.version = 1;
  manifest.includes = ['publisher.sqlite', 'article-media'];
  delete manifest.counts.evolutionFiles;
  writeFileSync(join(work, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const outZip = join(work, 'v1.zip');
  execFileSync('zip', ['-r', '-q', outZip, 'publisher.sqlite', 'article-media', 'manifest.json', 'README.txt'], { cwd: work });
  const v1Buffer = readFileSync(outZip);

  const targetData = join(root, 'target');
  mkdirSync(join(targetData, 'article-evolution'), { recursive: true });
  writeFileSync(join(targetData, 'article-evolution', 'keep-me.md'), 'keep');
  const targetStore = {
    vacuumInto(target) { writeFileSync(target, 'backup'); },
    replaceFromSqlite() {},
  };
  const result = importMigrationPackage({ store: targetStore, dataDir: targetData, buffer: v1Buffer });
  assert.equal(result.ok, true);
  assert.equal(existsSync(join(targetData, 'article-media', 'cover.png')), true);
  assert.equal(readFileSync(join(targetData, 'article-evolution', 'keep-me.md'), 'utf8'), 'keep');
});
