import { createHash } from 'node:crypto';
import { createContext, Script } from 'node:vm';

/**
 * 本机自定义插件运行时。代码只拿到文章输入、受控 step/log/model；沙箱禁用
 * 字符串代码生成，并显式移除 Node.js 全局、网络与文件系统对象。
 * vm 用于限制本机插件的输入输出与执行时间，适合保存用户自己编写并确认的代码。
 */

export const customPluginsKey = 'plugins.custom';
const maxCodeLength = 40_000;
const maxOutputLength = 200_000;
const syncTimeoutMs = 500;
const defaultTimeoutMs = 2_000;
const modelTimeoutMs = 120_000;
const customCapabilityWhitelist = new Set(['article.transform', 'content.validate', 'model.use']);

const sampleArticle = {
  title: '示例文章',
  digest: '用于验证插件执行。',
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

export function normalizeCustomCapabilities(input) {
  const values = Array.isArray(input) ? input : ['article.transform'];
  for (const item of values) {
    if (typeof item !== 'string' || !customCapabilityWhitelist.has(item)) throw new Error(`自定义插件能力不受支持：${String(item)}`);
  }
  const list = [...new Set(values)];
  if (!list.some(item => item === 'article.transform' || item === 'content.validate')) list.push('article.transform');
  return list;
}

export function normalizeCustomPlugin(input, { existingId = null } = {}) {
  const name = text(input?.name).slice(0, 40);
  const description = text(input?.description, '本机自定义文章增强插件').slice(0, 160);
  const code = String(input?.code ?? '').slice(0, maxCodeLength + 1);
  const capabilities = normalizeCustomCapabilities(input?.capabilities);
  if (name.length < 2) throw new Error('插件名称至少 2 个字符');
  if (!code.trim()) throw new Error('插件代码不能为空');
  if (code.length > maxCodeLength) throw new Error('插件代码不能超过 40000 字符');
  if (/\b(?:require|process|globalThis|global|fetch|import|eval|Function|constructor)\b/.test(code)) throw new Error('自定义插件禁止访问 require、process、globalThis、global、fetch、import、eval、Function 或 constructor');
  const id = existingId || `custom-${createHash('sha256').update(`${name}|${Date.now()}|${Math.random()}`).digest('hex').slice(0, 10)}`;
  if (!/^custom-[a-z0-9-]{1,40}$/.test(id)) throw new Error('自定义插件 ID 无效');
  return { id, name, description, code, capabilities, version: '1.0.0', createdAt: input?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
}

function validateArticleOutput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('transform 必须返回文章对象');
  for (const key of ['title', 'digest', 'content']) {
    if (typeof value[key] !== 'string' || !value[key].trim()) throw new Error(`transform 返回的文章缺少 ${key}`);
  }
  if (value.title.length > 64 || value.digest.length > 120 || value.content.length > 100000) throw new Error('transform 返回的文章字段超长');
  return cloneSafe(value, '插件输出');
}

function validateChecksOutput(value) {
  const cleaned = cloneSafe(value, '插件输出');
  if (!cleaned || typeof cleaned !== 'object' || Array.isArray(cleaned) || !Array.isArray(cleaned.checks)) {
    throw new Error('validate 必须返回 { checks: [...] }');
  }
  const statuses = new Set(['passed', 'warning', 'failed']);
  const checks = cleaned.checks.slice(0, 20).map(item => {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !statuses.has(item.status)) return null;
    return {
      name: item.name.trim().slice(0, 60) || '自定义检查',
      status: item.status,
      detail: String(item.detail ?? '').slice(0, 200),
    };
  }).filter(Boolean);
  return { checks };
}

function timeout(ms, message) {
  let timer;
  const promise = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return { promise, cancel: () => clearTimeout(timer) };
}

function modelFacade(model) {
  if (!model || typeof model !== 'object') return null;
  const names = ['generateArticle', 'planArticle', 'refineArticle'];
  const facade = {};
  for (const name of names) {
    if (typeof model[name] !== 'function') continue;
    facade[name] = async (...args) => {
      const safeArgs = cloneSafe(args, '模型输入');
      return cloneSafe(await model[name].apply(model, safeArgs), '模型输出');
    };
  }
  return Object.keys(facade).length ? Object.freeze(facade) : null;
}

/** 编译并在受限上下文中运行 transform / validate；返回经过 JSON 白名单清洗的结果。 */
export async function runCustomPlugin({ code, action = 'transform', capabilities: inputCapabilities, article = sampleArticle, options = {}, topic = null, step = null, log = null, model = null } = {}) {
  const source = String(code ?? '').slice(0, maxCodeLength + 1);
  const capabilities = normalizeCustomCapabilities(inputCapabilities);
  if (!source.trim()) throw new Error('插件代码不能为空');
  if (source.length > maxCodeLength) throw new Error('插件代码不能超过 40000 字符');
  if (/\b(?:require|process|globalThis|global|fetch|import|eval|Function|constructor)\b/.test(source)) throw new Error('自定义插件禁止访问 require、process、globalThis、global、fetch、import、eval、Function 或 constructor');
  const entry = action === 'validate' ? 'validate' : 'transform';
  const required = entry === 'validate' ? 'content.validate' : 'article.transform';
  if (!capabilities.includes(required)) throw new Error(`插件未声明能力 ${required}`);
  const logs = [];
  const safeLog = message => {
    if (logs.length < 20) logs.push(String(message ?? '').slice(0, 200));
    try { log?.(String(message ?? '').slice(0, 200)); } catch { /* 日志失败不影响插件 */ }
  };
  const input = cloneSafe({ article, options, topic }, '插件输入');
  const stepWrapper = async (name, actionValue) => {
    safeLog(`步骤：${String(name ?? '').slice(0, 60)}`);
    if (typeof actionValue === 'function') return actionValue();
    if (typeof step === 'function') return step(String(name ?? '自定义步骤').slice(0, 60), async () => actionValue);
    return actionValue;
  };
  const contextValue = Object.freeze({ step: stepWrapper, log: safeLog, ...(capabilities.includes('model.use') && modelFacade(model) ? { model: modelFacade(model) } : {}) });
  const sandbox = Object.create(null);
  Object.assign(sandbox, {
    __input: input,
    __context: contextValue,
    __result: undefined,
    console: Object.freeze({ log: safeLog, warn: safeLog, error: safeLog, info: safeLog }),
    require: undefined, process: undefined, global: undefined, globalThis: undefined,
    fetch: undefined, XMLHttpRequest: undefined, WebSocket: undefined, Buffer: undefined,
    setTimeout: undefined, setInterval: undefined, setImmediate: undefined,
  });
  const scriptText = `"use strict";\n${source}\nif (typeof ${entry} !== "function") throw new Error("插件必须定义 async function ${entry}(input, context)");\n__result = ${entry}(__input, __context);`;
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
  const budget = capabilities.includes('model.use') ? modelTimeoutMs : defaultTimeoutMs;
  const limit = timeout(budget, `插件执行超过 ${budget === modelTimeoutMs ? 120 : 2} 秒`);
  let result;
  try { result = await Promise.race([promise, limit.promise]); }
  catch (error) { throw new Error(`插件执行失败：${error?.message ?? error}`); }
  finally { limit.cancel(); }
  if (entry === 'validate') return { checks: validateChecksOutput(result).checks, logs };
  return { article: validateArticleOutput(result), logs };
}

function stubModel() {
  return Object.freeze({
    generateArticle: async () => cloneSafe(sampleArticle),
    planArticle: async () => ({ outline: ['示例大纲'], imageBriefs: [], reasoningSummary: '试运行模型桩' }),
    refineArticle: async article => cloneSafe(article ?? sampleArticle),
  });
}

/** 用示例文章按声明能力试运行；保存前调用，模型能力使用本机无网络桩。 */
export async function testCustomPlugin(code, capabilities) {
  const list = normalizeCustomCapabilities(capabilities);
  const model = stubModel();
  let article = cloneSafe(sampleArticle);
  let checks = [];
  let logs = [];
  if (list.includes('article.transform')) {
    const transformed = await runCustomPlugin({ code, action: 'transform', capabilities: list, article, options: { styleId: 'clean' }, model });
    article = transformed.article;
    logs = [...logs, ...transformed.logs];
  }
  if (list.includes('content.validate')) {
    const validated = await runCustomPlugin({ code, action: 'validate', capabilities: list, article, options: { styleId: 'clean' }, model });
    checks = validated.checks;
    logs = [...logs, ...validated.logs];
  }
  return { article, checks, logs, sample: sampleArticle, capabilities: list };
}

export function customPluginManifest(record) {
  const capabilities = normalizeCustomCapabilities(record?.capabilities);
  const actions = [];
  const permissions = [];
  const events = [];
  if (capabilities.includes('article.transform')) {
    actions.push('transform');
    permissions.push('article.read', 'article.transform');
    events.push('article.generated');
  }
  if (capabilities.includes('content.validate')) {
    actions.push('validate');
    permissions.push('content.read');
    events.push('content.validated');
  }
  if (capabilities.includes('model.use')) permissions.push('model.generate');
  return {
    id: record.id, name: record.name, version: record.version || '1.0.0', apiVersion: '1',
    type: capabilities.includes('article.transform') ? 'article-enhancer' : 'analyzer',
    description: record.description || '本机自定义插件', capabilities,
    permissions: [...new Set(permissions)], actions, events,
    configSchema: {}, order: 50, custom: true, source: 'workspace',
  };
}

export function createCustomPlugin(record, { logger = null } = {}) {
  const capabilities = normalizeCustomCapabilities(record?.capabilities);
  const manifest = customPluginManifest({ ...record, capabilities });
  return {
    manifest,
    enabled: true,
    execute: async (action, input, ctx) => {
      const article = input?.article ?? input ?? sampleArticle;
      const options = input?.options ?? {};
      const topic = input?.topic ?? null;
      const result = await runCustomPlugin({
        code: record.code, action, capabilities, article, options, topic,
        step: ctx?.step ?? null,
        log: typeof ctx?.log === 'function' ? ctx.log : message => logger?.info?.('plugin', `${record.name} · ${message}`),
        model: ctx?.model ?? null,
      });
      return action === 'validate' ? { checks: result.checks } : result.article;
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
