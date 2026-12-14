// 数据迁移包：SQLite + 文章素材 + 写稿进化记忆 + manifest。
// 不包含 .env、访问密码、公众号密钥与解密钥匙、登录态和 Chromium 配置；这些需要在新机器重新配置或扫码登录。
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createArticleEvolutionStore } from './article-evolution.js';

export const MIGRATION_FORMAT = 'gaoxu-migration';
export const MIGRATION_VERSION = 2;
export const SUPPORTED_MIGRATION_VERSIONS = new Set([1, 2]);

const PACKAGE_DIRS = ['article-media', 'article-evolution'];
// Windows 自带的 bsdtar 支持 ZIP，也能保留无素材或无记忆的空目录。
const useBsdtar = process.platform === 'win32';

const dateStamp = (now = new Date()) => {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isFinite(date.getTime()) ? date.toISOString().replaceAll(':', '-').slice(0, 19) : new Date().toISOString().replaceAll(':', '-').slice(0, 19);
};

function countRows(databaseFile) {
  const db = new DatabaseSync(databaseFile);
  try {
    const count = table => db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()?.n ?? 0;
    return {
      articles: count('articles'),
      wechatContents: count('wechat_contents'),
      snapshots: count('wechat_content_snapshots'),
      syncRuns: count('wechat_sync_runs'),
      submissions: count('wechat_submissions'),
      drafts: count('wechat_drafts'),
    };
  } finally {
    db.close();
  }
}

function mediaFiles(directory) {
  if (!existsSync(directory)) return 0;
  return readdirSync(directory).filter(name => !name.endsWith('.json')).length;
}

function evolutionFiles(directory) {
  if (!existsSync(directory)) return 0;
  return readdirSync(directory).filter(name => !name.startsWith('.')).length;
}

function stageDirectory(sourceDir, stagingDir) {
  mkdirSync(stagingDir, { recursive: true });
  if (existsSync(sourceDir)) cpSync(sourceDir, stagingDir, { recursive: true });
}

function assertSafeArchive(archiveFile) {
  const output = useBsdtar ? execFileSync('tar.exe', ['-tf', archiveFile], { encoding: 'utf8' })
    : execFileSync('unzip', ['-Z1', archiveFile], { encoding: 'utf8' });
  const entries = output.split(/\r?\n/).filter(Boolean);
  if (!entries.length) throw new Error('迁移包为空');
  for (const entry of entries) {
    if (/^(?:[\\/]|[a-z]:)/i.test(entry) || entry.split(/[\\/]/).includes('..')) throw new Error(`迁移包包含非法路径：${entry}`);
  }
}

function extractArchive(archiveFile, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  if (useBsdtar) execFileSync('tar.exe', ['-xf', archiveFile, '-C', targetDir]);
  else execFileSync('unzip', ['-q', '-o', archiveFile, '-d', targetDir]);
}

function validateSourceDatabase(databaseFile) {
  if (!existsSync(databaseFile)) throw new Error('迁移包缺少 publisher.sqlite');
  const db = new DatabaseSync(databaseFile);
  try {
    const check = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    if (check !== 'ok') throw new Error(`迁移数据库校验失败：${check}`);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
    if (!tables.has('wechat_contents') || !tables.has('articles')) throw new Error('迁移包不是本应用的数据库');
  } finally {
    db.close();
  }
}

function assertNoSymlinks(directory) {
  for (const name of readdirSync(directory)) {
    const full = join(directory, name);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`迁移包包含符号链接：${name}`);
    if (stat.isDirectory()) assertNoSymlinks(full);
  }
}

/** 打包当前 SQLite、文章素材与写稿进化记忆，返回可直接下载的 zip 字节。 */
export function exportMigrationPackage({ store, dataDir, appVersion = 'unknown', now = new Date() } = {}) {
  if (!store || typeof store.vacuumInto !== 'function') throw new Error('当前存储不支持迁移导出');
  const workDir = mkdtempSync(join(tmpdir(), 'gaoxu-migration-export-'));
  const staging = join(workDir, 'package');
  try {
    mkdirSync(staging, { recursive: true });
    const databaseFile = join(staging, 'publisher.sqlite');
    store.vacuumInto(databaseFile);

    const sourceMedia = join(dataDir, 'article-media');
    const sourceEvolution = join(dataDir, 'article-evolution');
    stageDirectory(sourceMedia, join(staging, 'article-media'));
    stageDirectory(sourceEvolution, join(staging, 'article-evolution'));

    const manifest = {
      format: MIGRATION_FORMAT,
      version: MIGRATION_VERSION,
      exportedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
      appVersion,
      includes: ['publisher.sqlite', 'article-media', 'article-evolution'],
      excludes: ['.env', 'wechat-browser-profile', 'wechat-credentials.json', 'app-access.json', 'app-sessions.json', '.app-data-key'],
      counts: {
        ...countRows(databaseFile),
        mediaFiles: mediaFiles(sourceMedia),
        evolutionFiles: evolutionFiles(sourceEvolution),
      },
    };
    writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
    writeFileSync(join(staging, 'README.txt'), [
      '稿序公众号数据台 · 迁移包',
      '',
      '包含：SQLite 数据库、文章封面/正文图片及素材元数据、写稿进化记忆（近作快照与复盘）。',
      '不包含：.env、访问密码、网页登录令牌、加密后的公众号密钥、解密钥匙、公众号登录态、Chromium 配置、仓库内 skills/ 约定。',
      '',
      '迁移步骤：',
      '1. 在新服务器启动本服务，确认页面可以打开。',
      '2. 进入「设置与 MCP」→「数据迁移」，选择本 zip 导入。',
      '3. 迁移完成后刷新页面，并重新配置 .env；公众号后台需要重新扫码登录。',
      '',
      `导出时间：${manifest.exportedAt}`,
    ].join('\n'));
    const zipName = `gaoxu-migration-${dateStamp(now)}.zip`;
    const zipFile = join(workDir, zipName);
    if (useBsdtar) execFileSync('tar.exe', ['-a', '-cf', zipFile, ...readdirSync(staging)], { cwd: staging });
    else execFileSync('zip', ['-r', '-q', zipFile, '.'], { cwd: staging });
    const buffer = readFileSync(zipFile);
    if (!buffer.length) throw new Error('迁移包为空');
    return { filename: zipName, buffer, manifest, bytes: buffer.length };
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响下载 */ }
  }
}

/** 导入迁移包：校验、备份当前数据、替换 SQLite / article-media / article-evolution。 */
export function importMigrationPackage({ store, dataDir, buffer, now = new Date() } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('迁移包为空');
  if (!store || typeof store.replaceFromSqlite !== 'function') throw new Error('当前存储不支持迁移导入');
  const workDir = mkdtempSync(join(tmpdir(), 'gaoxu-migration-import-'));
  const archiveFile = join(workDir, 'package.zip');
  const extractDir = join(workDir, 'extract');
  try {
    writeFileSync(archiveFile, buffer);
    assertSafeArchive(archiveFile);
    extractArchive(archiveFile, extractDir);
    assertNoSymlinks(extractDir);
    const manifestFile = join(extractDir, 'manifest.json');
    if (!existsSync(manifestFile)) throw new Error('迁移包缺少 manifest.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const packageVersion = Number(manifest.version);
    if (manifest.format !== MIGRATION_FORMAT || !SUPPORTED_MIGRATION_VERSIONS.has(packageVersion)) {
      throw new Error('迁移包格式或版本不兼容');
    }
    const sourceDatabase = join(extractDir, 'publisher.sqlite');
    validateSourceDatabase(sourceDatabase);
    const sourceMedia = join(extractDir, 'article-media');
    if (!existsSync(sourceMedia) || !lstatSync(sourceMedia).isDirectory()) throw new Error('迁移包缺少 article-media');
    const sourceEvolution = join(extractDir, 'article-evolution');
    const hasEvolution = existsSync(sourceEvolution) && lstatSync(sourceEvolution).isDirectory();
    if (packageVersion >= 2 && !hasEvolution) throw new Error('迁移包缺少 article-evolution');
    if (hasEvolution) {
      try {
        const expected = manifest.counts?.evolutionFiles;
        if (Number.isInteger(expected) && evolutionFiles(sourceEvolution) < expected) throw new Error('记忆文件数量少于迁移包清单');
        createArticleEvolutionStore(extractDir).validateForImport();
      } catch (cause) {
        throw new Error(`迁移包的进化记忆校验失败，已保留现有数据。${cause instanceof SyntaxError ? '台账 JSON 不完整' : cause.message}`, { cause });
      }
    }

    const backups = join(dataDir, '.migration-backups');
    mkdirSync(backups, { recursive: true });
    const backupDir = mkdtempSync(join(backups, `${dateStamp(now)}-`));
    store.vacuumInto(join(backupDir, 'publisher.sqlite'));
    // 先把新文件备齐到同一文件系统。仅撤销完成的移动，不能动尚未备份的目录或旧包未提供的记忆。
    const names = hasEvolution ? PACKAGE_DIRS : ['article-media'];
    const incoming = join(backupDir, '.incoming');
    mkdirSync(incoming);
    const moves = [];
    function move(from, to) {
      renameSync(from, to);
      moves.push({ from, to });
    }
    try {
      for (const name of names) cpSync(join(extractDir, name), join(incoming, name), { recursive: true });
      for (const name of names) {
        const current = join(dataDir, name);
        if (existsSync(current)) move(current, join(backupDir, name));
        move(join(incoming, name), current);
      }
      // replaceFromSqlite 在自身事务内提交或回滚。最后提交，避免目录替换失败时再次覆盖数据库。
      store.replaceFromSqlite(sourceDatabase);
    } catch (error) {
      const failures = [];
      for (const { from, to } of moves.reverse()) {
        try { renameSync(to, from); } catch (failure) { failures.push(failure); }
      }
      if (failures.length) throw new AggregateError([error, ...failures], `导入失败，部分目录未能恢复，请核对备份 ${backupDir}`);
      throw error;
    } finally {
      try { rmSync(incoming, { recursive: true, force: true }); } catch { /* 余下的待导入文件不影响原件 */ }
    }

    return {
      ok: true,
      importedAt: new Date().toISOString(),
      manifest,
      backupPath: backupDir,
    };
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export function migrationFilename(now = new Date()) {
  return `gaoxu-migration-${dateStamp(now)}.zip`;
}
