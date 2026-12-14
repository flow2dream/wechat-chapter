import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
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

test('migration package exports SQLite, media and evolution, then imports with a backup', t => {
  const root = mkdtempSync(join(tmpdir(), 'gaoxu-migration-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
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

test('历史库损坏、表结构不兼容或整本台账不可读时，在替换旧记忆前拒绝导入', t => {
  const root = mkdtempSync(join(tmpdir(), 'gaoxu-check-memory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'target');
  const target = createArticleEvolutionStore(dataDir);
  target.saveLatestAnalysis('原有复盘');
  const id = target.getMemory().reviews[0].id;
  const file = join(root, 'source.sqlite');
  fixtureDatabase(file);
  let replacements = 0;
  const store = { vacuumInto: to => copyFileSync(file, to), replaceFromSqlite() { replacements++; } };
  const cases = [
    ['history.sqlite', path => writeFileSync(path, 'broken')],
    ['history.sqlite', path => copyFileSync(file, path)],
    ['history.sqlite', path => {
      const db = new DatabaseSync(path);
      try { db.exec('ALTER TABLE reviews DROP COLUMN samples'); } finally { db.close(); }
    }],
    ['predictions.json', path => writeFileSync(path, '{"predictions":[],"archive":{}}')],
    ['hypotheses.json', path => writeFileSync(path, '{"hypotheses":[')],
  ];
  for (const [index, [name, corrupt]] of cases.entries()) {
    const input = join(root, `input-${index}`);
    const source = createArticleEvolutionStore(input);
    source.saveLatestAnalysis('无法完整读取的新复盘');
    corrupt(join(source.root(), name));
    const { buffer } = exportMigrationPackage({ store, dataDir: input });
    assert.throws(() => importMigrationPackage({ store, dataDir, buffer }), /进化记忆/, `${name} #${index}`);
    assert.equal(replacements, 0);
    assert.equal(target.review(id).markdown, '原有复盘');
    assert.equal(target.getMemory().latestAnalysis.trim(), '原有复盘');
  }
});

test('允许导入带有可隔离坏行的旧台账，保留原文并正常读取相邻记录', t => {
  const root = mkdtempSync(join(tmpdir(), 'gaoxu-legacy-memory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = createArticleEvolutionStore(join(root, 'input'));
  const text = JSON.stringify({ hypotheses: [null, { id:'ok', claim:'工具更新高于模型发布' }] });
  writeFileSync(join(source.root(), 'hypotheses.json'), text);
  const file = join(root, 'source.sqlite');
  fixtureDatabase(file);
  const store = { vacuumInto: to => copyFileSync(file, to), replaceFromSqlite() {} };
  const { buffer } = exportMigrationPackage({ store, dataDir: join(root, 'input') });
  const dataDir = join(root, 'target');
  importMigrationPackage({ store, dataDir, buffer });
  const target = createArticleEvolutionStore(dataDir);
  const memory = target.getMemory();
  assert.equal(memory.hypotheses[0].id, 'ok');
  assert.equal(memory.skippedRecords.hypotheses, 1);
  assert.equal(readFileSync(join(target.root(), 'hypotheses.json'), 'utf8'), text);
  assert.equal(existsSync(join(target.root(), 'history.sqlite')), false);
});

for (const stage of ['publisher.sqlite', 'article-media', 'article-evolution']) {
  test(`导入在 ${stage} 替换失败时保留原复盘、素材和数据库，随后可重试`, t => {
    const root = mkdtempSync(join(tmpdir(), 'gaoxu-recovery-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const input = join(root, 'input'), dataDir = join(root, 'output');
    const original = createArticleEvolutionStore(dataDir);
    original.saveLatestAnalysis('导入前的判断');
    const id = original.getMemory().reviews[0].id;
    createArticleEvolutionStore(input).saveLatestAnalysis('新的判断');
    for (const dir of [input, dataDir]) {
      mkdirSync(join(dir, 'article-media'));
      writeFileSync(join(dir, 'article-media', 'cover.png'), dir === input ? 'new' : 'old');
    }
    const file = join(root, 'source.sqlite');
    fixtureDatabase(file);
    const { buffer } = exportMigrationPackage({ store: { vacuumInto: to => copyFileSync(file, to) }, dataDir: input });
    let database = 'old', fail = true;
    const store = {
      vacuumInto(path) { writeFileSync(path, database); },
      replaceFromSqlite(path) {
        if (fail && stage === 'publisher.sqlite') throw new Error('模拟替换失败');
        database = readFileSync(path, 'utf8') === 'old' ? 'old' : 'new';
      },
    };
    const attempt = () => importMigrationPackage({ store, dataDir, buffer, now: new Date('2026-02-01') });
    const rename = fs.renameSync;
    const stub = t.mock.method(fs, 'renameSync', (from, to) => {
      if (fail && to === join(dataDir, stage)) {
        fail = false;
        throw new Error('模拟替换失败');
      }
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try { assert.throws(attempt, /模拟替换失败/); }
    finally { stub.mock.restore(); syncBuiltinESMExports(); }
    assert.equal(database, 'old');
    assert.equal(original.review(id)?.markdown, '导入前的判断');
    assert.equal(original.getMemory().latestAnalysis.trim(), '导入前的判断');
    assert.equal(readFileSync(join(dataDir, 'article-media', 'cover.png'), 'utf8'), 'old');
    fail = false;
    const { backupPath } = attempt();
    assert.equal(database, 'new');
    assert.equal(original.getMemory().latestAnalysis.trim(), '新的判断');
    assert.equal(createArticleEvolutionStore(backupPath).review(id).markdown, '导入前的判断');
    assert.equal(readFileSync(join(dataDir, 'article-media', 'cover.png'), 'utf8'), 'new');
  });
}

test('migration import accepts v1 packages without article-evolution', t => {
  const root = mkdtempSync(join(tmpdir(), 'gaoxu-migration-v1-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourceData = join(root, 'source');
  mkdirSync(join(sourceData, 'article-media'), { recursive: true });
  writeFileSync(join(sourceData, 'article-media', 'cover.png'), 'png-bytes');
  const sourceDb = join(root, 'source.sqlite');
  fixtureDatabase(sourceDb);

  const sourceStore = {
    vacuumInto(target) { copyFileSync(sourceDb, target); },
  };
  const pkg = exportMigrationPackage({ store: sourceStore, dataDir: sourceData, appVersion: 'test' });

  const work = mkdtempSync(join(root, 'gaoxu-repack-'));
  const zipFile = join(work, 'in.zip');
  writeFileSync(zipFile, pkg.buffer);
  if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', zipFile, '-C', work]);
  else execFileSync('unzip', ['-q', '-o', zipFile, '-d', work]);
  rmSync(join(work, 'article-evolution'), { recursive: true, force: true });
  const manifest = JSON.parse(readFileSync(join(work, 'manifest.json'), 'utf8'));
  manifest.version = 1;
  manifest.includes = ['publisher.sqlite', 'article-media'];
  delete manifest.counts.evolutionFiles;
  writeFileSync(join(work, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const outZip = join(work, 'v1.zip');
  const entries = ['publisher.sqlite', 'article-media', 'manifest.json', 'README.txt'];
  if (process.platform === 'win32') execFileSync('tar.exe', ['-a', '-cf', outZip, ...entries], { cwd: work });
  else execFileSync('zip', ['-r', '-q', outZip, ...entries], { cwd: work });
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
