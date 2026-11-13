import { createHash } from 'node:crypto';
import { createContext, Script } from 'node:vm';

/**
 * 本机自定义文章增强插件。代码只拿到文章输入、选项、step/log 两个受控函数；
 * 沙箱禁用字符串代码生成，并显式移除 Node.js 全局、网络、文件系统和模型对象。
 * vm 用于限制本机插件的输入输出与执行时间，适合保存用户自己编写并确认的代码。
 */

export const customPluginsKey = 'plugins.custom';
const maxCodeLength = 40_000;
const maxOutputLength = 200_000;
const syncTimeoutMs = 500;
const totalTimeoutMs = 2_000;

const sampleArticle = {
  title: '示例文章',
  digest: '用于试运行自定义插件。',
  content: '## 示例章节\n\n这是一段用于验证插件的正文。',
  styleId: 'clean',
};

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
function cloneSafe(value, label = '数据') {
  const text = JSON.stringify(value ?? null, (key, current) => forbiddenKeys.has(key) ? undefined : current);
  if (typeof text !== 'string') throw new Error(`${label}包含不可序列化的值`);
  if (text.length > maxOutputLength) throw new Error(`${label}超过 200KB`);
  return JSON.parse(text, (key, current) => forbiddenKeys.has(key) ? undefined : current);
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

export function normalizeCustomPlugin(input, { existingId = null } = {}) {
  const name = text(input?.name).slice(0, 40);
  const description = text(input?.description, '本机自定义文章增强插件').slice(0, 160);
  const code = String(input?.code ?? '').slice(0, maxCodeLength + 1);
  if (name.length < 2) throw new Error('插件名称至少 2 个字符');
  if (!code.trim()) throw new Error('插件代码不能为空');
  if (code.length > maxCodeLength) throw new Error('插件代码不能超过 40000 字符');
  if (/\b(?:require|process|globalThis|global|fetch|import|eval|Function|constructor)\b/.test(code)) throw new Error('自定义插件禁止访问 require、process、globalThis、global、fetch、import、eval、Function 或 constructor');
  const id = existingId || `custom-${createHash('sha256').update(`${name}|${Date.now()}|${Math.random()}`).digest('hex').slice(0, 10)}`;
  if (!/^custom-[a-z0-9-]{1,40}$/.test(id)) throw new Error('自定义插件 ID 无效');
  return { id, name, description, code, version: '1.0.0', createdAt: input?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
}

function validateArticleOutput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('transform 必须返回文章对象');
  for (const key of ['title', 'digest', 'content']) {
    if (typeof value[key] !== 'string' || !value[key].trim()) throw new Error(`transform 返回的文章缺少 ${key}`);
  }
  if (value.title.length > 64 || value.digest.length > 120 || value.content.length > 100000) throw new Error('transform 返回的文章字段超长');
  return cloneSafe(value, '插件输出');
}

function timeout(ms, message) {
  return new Promise((_resolve, reject) => setTimeout(() => reject(new Error(message)), ms));
}

/** 编译并在受限上下文中运行 transform；返回经过 JSON 白名单清洗的文章对象。 */
export async function runCustomPlugin({ code, article = sampleArticle, options = {}, topic = null, step = null, log = null } = {}) {
  const source = String(code ?? '').slice(0, maxCodeLength + 1);
  if (!source.trim()) throw new Error('插件代码不能为空');
  if (source.length > maxCodeLength) throw new Error('插件代码不能超过 40000 字符');
  const logs = [];
  const safeLog = message => {
    if (logs.length < 20) logs.push(String(message ?? '').slice(0, 200));
    try { log?.(String(message ?? '').slice(0, 200)); } catch { /* 日志失败不影响插件 */ }
  };
  const input = cloneSafe({ article, options, topic }, '插件输入');
  const stepWrapper = async (name, action) => {
    safeLog(`步骤：${String(name ?? '').slice(0, 60)}`);
    if (typeof action === 'function') return action();
    if (typeof step === 'function') return step(String(name ?? '自定义步骤').slice(0, 60), async () => action);
    return action;
  };
  const sandbox = Object.create(null);
  Object.assign(sandbox, {
    __input: input,
    __context: Object.freeze({ step: stepWrapper, log: safeLog }),
    __result: undefined,
    console: Object.freeze({ log: safeLog, warn: safeLog, error: safeLog, info: safeLog }),
    require: undefined, process: undefined, global: undefined, globalThis: undefined,
    fetch: undefined, XMLHttpRequest: undefined, WebSocket: undefined, Buffer: undefined,
    setTimeout: undefined, setInterval: undefined, setImmediate: undefined,
  });
  const scriptText = `"use strict";\n${source}\nif (typeof transform !== "function") throw new Error("插件必须定义 async function transform(input, context)");\n__result = transform(__input, __context);`;
  let context, raw;
  try {
    const script = new Script(scriptText, { filename: 'custom-plugin.js', timeout: syncTimeoutMs });
    context = createContext(sandbox, { name: 'gaoxu-custom-plugin', codeGeneration: { strings: false, wasm: false } });
    raw = script.runInContext(context, { timeout: syncTimeoutMs });
  } catch (error) {
    throw new Error(`插件编译或运行失败：${error?.message ?? error}`);
  }
  const promise = Promise.resolve(raw);
  promise.catch(() => {});
  let result;
  try { result = await Promise.race([promise, timeout(totalTimeoutMs, '插件执行超过 2 秒')]); }
  catch (error) { throw new Error(`插件执行失败：${error?.message ?? error}`); }
  const articleOut = validateArticleOutput(result);
  return { article: articleOut, logs };
}

/** 用示例文章执行一次，保存插件前调用。 */
export async function testCustomPlugin(code) {
  const result = await runCustomPlugin({ code, article: sampleArticle, options: { styleId: 'clean' } });
  return { ...result, sample: sampleArticle };
}

export function customPluginManifest(record) {
  return {
    id: record.id, name: record.name, version: record.version || '1.0.0', apiVersion: '1',
    type: 'article-enhancer', description: record.description || '本机自定义文章增强插件',
    permissions: ['article.read', 'article.transform'], actions: ['transform'],
    events: ['article.generated'], configSchema: {}, order: 50,
    custom: true, source: 'workspace',
  };
}

export function createCustomPlugin(record, { logger = null } = {}) {
  return {
    manifest: customPluginManifest(record),
    enabled: true,
    execute: async (_action, input, ctx) => {
      const result = await runCustomPlugin({
        code: record.code,
        article: input?.article,
        options: input?.options,
        topic: input?.topic ?? null,
        step: ctx?.step ?? null,
        log: message => logger?.info?.('plugin', `${record.name} · ${message}`),
      });
      return result.article;
    },
  };
}

export function listCustomPlugins(store) {
  const records = store?.getSetting?.(customPluginsKey, []) ?? [];
  return Array.isArray(records) ? records.filter(item => item && /^custom-[a-z0-9-]{1,40}$/.test(item.id) && typeof item.code === 'string') : [];
}
export function saveCustomPlugins(store, records) {
  if (!Array.isArray(records) || records.length > 40) throw new Error('自定义插件数量超过上限');
  store?.saveSetting?.(customPluginsKey, records);
  return records;
}

export function registerCustomPlugins(registry, { store = null, logger = null } = {}) {
  const problems = [];
  for (const record of listCustomPlugins(store)) {
    try {
      if (!registry.has(record.id)) registry.register(createCustomPlugin(record, { logger }));
    } catch (error) { problems.push({ id: record.id, error: error.message }); }
  }
  return problems;
}
