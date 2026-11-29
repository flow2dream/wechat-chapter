import { createArticlePlugins } from './article-plugins/index.js';
import { createTopicPlugins } from './topic-plugins/index.js';
import { WechatPublisher } from './wechat-publisher.js';
import { registerCustomPlugins } from './custom-plugins.js';
import { aiTraceChecks } from './ai-trace.js';
import { CAPABILITY_WHITELIST, assertActionPermission, auditPluginInvoke, createPluginContext, inferPermissions, normalizeCapabilities } from './plugin-context.js';

// Only externally visible side effects are deduplicated: repeated approvals must not
// create a second draft or submit the same article twice.
const idempotentActions = new Set(['createDraft', 'submitPublish']);

export class PluginRegistry {
  #plugins = new Map();
  #store;
  #logger;

  constructor({ store = null, logger = null } = {}) {
    this.#store = store;
    this.#logger = logger;
  }

  register(plugin) {
    if (!plugin?.manifest?.id || !plugin.manifest.apiVersion || typeof plugin.execute !== 'function') {
      throw new Error('Plugin requires manifest.id, manifest.apiVersion, and execute()');
    }
    if (plugin.manifest.capabilities !== undefined && (!Array.isArray(plugin.manifest.capabilities) || plugin.manifest.capabilities.some(item => typeof item !== 'string' || !CAPABILITY_WHITELIST.has(item)))) {
      throw new Error('Invalid plugin capabilities');
    }
    if (plugin.manifest.type === 'topic-generator') {
      const config = plugin.manifest.topicGeneration;
      if (plugin.manifest.apiVersion !== '1' || !plugin.manifest.actions?.includes('generate') || !config?.steps?.length || config.steps.length > 10 || typeof config.requiresHotspots !== 'boolean' || typeof config.requiresArticles !== 'boolean' || config.steps.some(step => typeof step.id !== 'string' || !step.id || step.id === 'host-validate' || typeof step.label !== 'string' || !step.label) || new Set(config.steps.map(step => step.id)).size !== config.steps.length) throw new Error('Invalid topic generator contract');
    }
    if (['article-generator','article-enhancer'].includes(plugin.manifest.type) && (plugin.manifest.apiVersion !== '1' || !plugin.manifest.actions?.includes(plugin.manifest.type === 'article-generator' ? 'generate' : 'transform'))) throw new Error('Invalid article plugin contract');
    if (this.#plugins.has(plugin.manifest.id)) throw new Error(`Plugin already registered: ${plugin.manifest.id}`);
    const capabilities = normalizeCapabilities(plugin.manifest.capabilities, plugin.manifest.type);
    const manifest = { ...plugin.manifest, capabilities, permissions: inferPermissions(plugin.manifest, capabilities) };
    this.#plugins.set(manifest.id, { ...plugin, manifest, enabled: plugin.enabled !== false });
  }

  list() {
    return [...this.#plugins.values()].map(({ manifest, enabled }) => ({ manifest, enabled }));
  }

  findByCapability(capability) {
    return [...this.#plugins.values()]
      .filter(plugin => plugin.enabled && plugin.manifest.capabilities.includes(capability))
      .sort((a, b) => (a.manifest.order || 0) - (b.manifest.order || 0));
  }

  has(id) {
    return this.#plugins.has(id);
  }

  peek(id) {
    return this.#plugins.get(id) ?? null;
  }

  unregister(id) {
    return this.#plugins.delete(id);
  }

  get(id) {
    const plugin = this.#plugins.get(id);
    if (!plugin || !plugin.enabled) throw new Error(`Plugin unavailable: ${id}`);
    return plugin;
  }

  setEnabled(id, enabled) {
    const plugin = this.#plugins.get(id);
    if (!plugin) throw new Error(`Plugin not found: ${id}`);
    plugin.enabled = Boolean(enabled);
    return { manifest: plugin.manifest, enabled: plugin.enabled };
  }

  async invoke(id, action, input, context) {
    const plugin = this.get(id);
    if (!plugin.manifest.actions.includes(action)) throw new Error(`Action not declared: ${action}`);
    assertActionPermission({ plugin, action });
    const key = context?.idempotencyKey;
    const caching = context?.idempotent === true && typeof key === 'string' && key !== '' && idempotentActions.has(action) && Boolean(this.#store);
    const pluginContext = createPluginContext({ plugin, base: context, logger: this.#logger, store: this.#store });
    try {
      if (caching) {
        const cached = this.#store.getIdempotent(key);
        if (cached) { auditPluginInvoke({ store: this.#store, plugin, action }); return cached.result; }
      }
      const result = await plugin.execute(action, input, pluginContext);
      if (caching && result !== undefined) this.#store.saveIdempotent(key, `${id}:${action}`, result);
      auditPluginInvoke({ store: this.#store, plugin, action });
      return result;
    } catch (error) {
      auditPluginInvoke({ store: this.#store, plugin, action, error });
      throw error;
    }
  }
}

export function createBuiltInPlugins({ publisher = new WechatPublisher(), hotSource, store = null, logger = null, fetchImpl = fetch, includeCustom = true } = {}) {
  const registry = new PluginRegistry({ store, logger });
  registry.register({
    manifest: {
      id: 'topic-radar', name: '选题雷达', version: '1.0.0', apiVersion: '1', type: 'source',
      description: '读取工作区选题及其来源信息', permissions: ['topic.read'], actions: ['discover'],
      events: ['topic.discovered'], configSchema: { keywords: { type: 'array' } },
    },
    execute: async (_action, input) => ({
      query: input.query,
      topicId: input.topic?.id ?? null,
      sourceReferences: input.topic?.sources ?? [],
      sourceCount: input.topic?.sources?.length ?? 0,
    }),
  });
  registry.register({
    manifest: {
      id: 'wechat-publisher', name: '微信公众号发布器', version: '1.0.0', apiVersion: '1', type: 'publisher',
      description: '通过微信公众号官方接口创建草稿、发布并查询状态',
      configured: publisher.configured && Boolean(publisher.thumbMediaId),
      permissions: ['content.read', 'wechat.draft.write', 'wechat.publish', 'wechat.draft.read', 'wechat.draft.delete', 'wechat.asset.write', 'secret.read:wechat'],
      actions: ['validate', 'createDraft', 'submitPublish', 'queryPublishStatus', 'listDrafts', 'deleteDraft', 'uploadCover'],
      events: ['publication.status_changed'], configSchema: { appId: { type: 'string', secret: false } },
    },
    execute: async (action, input, context) => publisher.execute(action, input, context),
  });
  registry.register({
    manifest: {
      id: 'content-quality', name: '内容质检', version: '1.0.0', apiVersion: '1', type: 'analyzer',
      description: '检查标题、摘要和文章结构', permissions: ['content.read'], actions: ['validate'],
      events: [], configSchema: {},
    },
    execute: async (_action, input) => ({
      checks: [
        { name: '标题长度', status: input.title?.length <= 64 ? 'passed' : 'warning', detail: `${input.title?.length ?? 0} 字` },
        { name: '摘要完整', status: input.digest?.trim() ? 'passed' : 'warning', detail: input.digest?.trim() ? '已填写' : '尚未填写' },
        { name: '正文结构', status: input.content?.includes('\n## ') ? 'passed' : 'warning', detail: input.content?.includes('\n## ') ? '包含分段标题' : '建议增加分段标题' },
      ],
    }),
  });
  registry.register({
    manifest: {
      id: 'ai-trace-check', name: 'AI 痕迹检测', version: '1.0.0', apiVersion: '1', type: 'analyzer',
      description: '本地启发式检测模板化句式、连接词密度与句长节奏，列出可疑片段供人工改写；不联网、不调用模型，也不代表任何第三方检测器结论。',
      permissions: ['content.read'], actions: ['validate'], events: [], configSchema: {},
    },
    execute: async (_action, input) => ({ checks: aiTraceChecks(input ?? {}) }),
  });
  for (const plugin of createTopicPlugins({hotSource, store})) registry.register(plugin);
  for (const plugin of createArticlePlugins({ store, logger, fetchImpl })) registry.register(plugin);
  if (includeCustom) registerCustomPlugins(registry, { store, logger });
  return registry;
}
