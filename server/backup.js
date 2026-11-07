import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dateStamp = (now = new Date()) => {
  const date = now instanceof Date ? now : new Date(now);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
};

/** 全量数据导出：给前端或用户留一份可读 JSON。 */
export function exportBundle(store, { now = new Date() } = {}) {
  const read = (name, fallback) => (typeof store[name] === 'function' ? store[name]() : fallback);
  return {
    version: '1',
    exportedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
    topics: read('topics', []),
    articles: read('articles', []),
    workflows: read('workflows', []),
    settings: read('settings', {}),
    wechatContents: read('wechatContents', []),
    topicResearch: read('topicResearchRuns', []),
  };
}

/**
 * 用 SQLite VACUUM INTO 复制数据库文件。返回临时文件路径与清理函数，
 * 调用方在把字节发完之后必须调用 cleanup。
 */
export function backupDatabase(store, { now = new Date() } = {}) {
  if (!store || typeof store.vacuumInto !== 'function') throw new Error('当前存储不支持数据库备份');
  const dir = mkdtempSync(join(tmpdir(), 'gaoxu-backup-'));
  const target = join(dir, `gaoxu-backup-${dateStamp(now)}.sqlite`);
  try {
    store.vacuumInto(target);
    const buffer = readFileSync(target);
    if (!buffer.length) throw new Error('备份文件为空');
    return {
      filename: `gaoxu-backup-${dateStamp(now)}.sqlite`,
      contentType: 'application/octet-stream',
      buffer,
      bytes: statSync(target).size,
      cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响响应 */ } },
    };
  } catch (error) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
}

export function exportFilename(now = new Date()) {
  return `gaoxu-export-${dateStamp(now)}.json`;
}

export function backupFilename(now = new Date()) {
  return `gaoxu-backup-${dateStamp(now)}.sqlite`;
}