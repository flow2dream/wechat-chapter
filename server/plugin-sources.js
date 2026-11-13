import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = dirname(fileURLToPath(import.meta.url));

// 插件定义所在文件：同一个工厂文件里可以同时定义多个插件。
const definitionByType = {
  'article-generator': 'article-plugins/index.js',
  'article-enhancer': 'article-plugins/index.js',
  'topic-generator': 'topic-plugins/index.js',
  source: 'plugin-registry.js',
  publisher: 'plugin-registry.js',
  analyzer: 'plugin-registry.js',
};
const definitionById = {
  'topic-radar': 'plugin-registry.js',
  'content-quality': 'plugin-registry.js',
  'wechat-publisher': 'plugin-registry.js',
};

function definitionFileFor(plugin) {
  return definitionById[plugin?.manifest?.id] || definitionByType[plugin?.manifest?.type] || 'plugin-registry.js';
}

function readSource(relative) {
  try { return readFileSync(join(serverDir, relative), 'utf8').slice(0, 300_000); }
  catch (error) { return `// 无法读取源文件：${error.message}`; }
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function anchorLine(lines, id) {
  const escaped = escapeRegExp(id);
  const patterns = [
    new RegExp(`manifest\\(['"]${escaped}['"]`),
    new RegExp(`id\\s*:\\s*['"]${escaped}['"]`),
    new RegExp(`['"]${escaped}['"]`),
  ];
  for (const pattern of patterns) {
    const index = lines.findIndex(line => pattern.test(line));
    if (index >= 0) return index;
  }
  return -1;
}

function findPreviousLine(lines, from, predicate, limit = 12) {
  for (let index = from; index >= Math.max(0, from - limit); index -= 1) {
    if (predicate(lines[index] || '')) return index;
  }
  return from;
}

function findNextLine(lines, from, predicate, limit = 240) {
  for (let index = from; index < Math.min(lines.length, from + limit); index += 1) {
    if (predicate(lines[index] || '')) return index;
  }
  return -1;
}

function snippetRange(lines, id, relative) {
  const anchor = anchorLine(lines, id);
  if (anchor < 0) return null;

  if (relative.startsWith('article-plugins/')) {
    const start = anchor;
    const boundary = findNextLine(lines, start + 1, line => /^\s*\{manifest\s*:/.test(line) || /^\s*\];\s*\}/.test(line));
    const end = boundary < 0 ? Math.min(lines.length - 1, start + 120) : boundary - 1;
    return { start, end };
  }

  if (relative.startsWith('topic-plugins/')) {
    const start = findPreviousLine(lines, anchor, line => /^\s*\{\s*$/.test(line), 8);
    const indent = /^\s*/.exec(lines[start] || '')[0];
    const boundary = findNextLine(lines, start + 1, line => line.startsWith(`${indent}},`) || /^\s*\];\s*$/.test(line));
    const end = boundary < 0 ? Math.min(lines.length - 1, start + 120) : /^\s*\];\s*$/.test(lines[boundary] || '') ? boundary - 1 : boundary;
    return { start, end };
  }

  if (relative === 'plugin-registry.js') {
    const start = findPreviousLine(lines, anchor, line => /^\s*registry\.register\(\{\s*$/.test(line), 8);
    const end = findNextLine(lines, start + 1, line => /^\s*\}\);\s*$/.test(line), 40);
    return { start, end: end < 0 ? Math.min(lines.length - 1, start + 20) : end };
  }

  return { start: Math.max(0, anchor - 4), end: Math.min(lines.length - 1, anchor + 40) };
}

function pluginSnippet(fileCode, id, relative) {
  const lines = fileCode.replace(/\r\n/g, '\n').split('\n');
  const range = snippetRange(lines, id, relative);
  if (!range) {
    return { snippetCode: `// 未在定义文件中定位到插件 ${id} 的实现`, snippetStartLine: 1, snippetEndLine: 1 };
  }
  const start = Math.max(0, range.start);
  const end = Math.max(start, range.end);
  return {
    snippetCode: lines.slice(start, end + 1).join('\n'),
    snippetStartLine: start + 1,
    snippetEndLine: end + 1,
  };
}

/** 内置插件只返回插件自身代码与运行时入口；共享实现文件不再暴露给界面。 */
export function builtInPluginSource(plugin) {
  const definitionRelative = definitionFileFor(plugin);
  const definitionCode = readSource(definitionRelative);
  const snippet = pluginSnippet(definitionCode, plugin.manifest.id, definitionRelative);
  return {
    id: plugin.manifest.id,
    name: plugin.manifest.name,
    version: plugin.manifest.version,
    sourceFile: `server/${definitionRelative}`,
    snippetFile: `server/${definitionRelative}`,
    ...snippet,
    entryCode: typeof plugin.execute === 'function' ? plugin.execute.toString() : '',
    language: 'javascript',
    readOnly: true,
  };
}
