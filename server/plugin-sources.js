import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = dirname(fileURLToPath(import.meta.url));
const sourceByType = {
  'article-generator': 'article-plugins/index.js',
  'article-enhancer': 'article-plugins/index.js',
  'topic-generator': 'topic-plugins/index.js',
  source: 'topic-plugins/index.js',
  publisher: 'wechat-publisher.js',
  analyzer: 'plugin-registry.js',
};
const sourceById = {
  'topic-radar': 'plugin-registry.js',
  'content-quality': 'plugin-registry.js',
  'wechat-publisher': 'wechat-publisher.js',
};

function sourceFileFor(plugin) {
  return sourceById[plugin?.manifest?.id] || sourceByType[plugin?.manifest?.type] || 'plugin-registry.js';
}

/** 内置插件展示入口函数与完整实现文件；自定义插件由调用方直接返回保存的代码。 */
export function builtInPluginSource(plugin) {
  const relative = sourceFileFor(plugin);
  let fileCode = '';
  try { fileCode = readFileSync(join(serverDir, relative), 'utf8').slice(0, 300_000); }
  catch (error) { fileCode = `// 无法读取源文件：${error?.message ?? error}`; }
  return {
    id: plugin.manifest.id,
    name: plugin.manifest.name,
    version: plugin.manifest.version,
    sourceFile: `server/${relative}`,
    entryCode: typeof plugin.execute === 'function' ? plugin.execute.toString() : '',
    fileCode,
    language: 'javascript',
    readOnly: true,
  };
}
