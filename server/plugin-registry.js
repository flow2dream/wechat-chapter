export class PluginRegistry {
  #plugins = new Map();

  register(plugin) {
    if (!plugin?.manifest?.id || !plugin.manifest.apiVersion || typeof plugin.execute !== 'function') {
      throw new Error('Plugin requires manifest.id, manifest.apiVersion, and execute()');
    }
    if (this.#plugins.has(plugin.manifest.id)) throw new Error(`Plugin already registered: ${plugin.manifest.id}`);
    this.#plugins.set(plugin.manifest.id, { ...plugin, enabled: plugin.enabled !== false });
  }

  list() {
    return [...this.#plugins.values()].map(({ manifest, enabled }) => ({ manifest, enabled }));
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
    return plugin.execute(action, input, context);
  }
}

export function createBuiltInPlugins() {
  const registry = new PluginRegistry();
  registry.register({
    manifest: {
      id: 'topic-radar', name: '选题雷达', version: '1.0.0', apiVersion: '1', type: 'source',
      description: '从内置行业观察源聚合趋势线索', permissions: ['topic.write'], actions: ['discover'],
      events: ['topic.discovered'], configSchema: { keywords: { type: 'array' } },
    },
    execute: async (action, input, context) => ({ query: input.query, discoveredAt: context.now, provider: 'demo-source' }),
  });
  registry.register({
    manifest: {
      id: 'wechat-publisher', name: '微信公众号发布器', version: '1.0.0', apiVersion: '1', type: 'publisher',
      description: '草稿、发布和状态查询适配器；未配置凭据时使用演示模式',
      permissions: ['content.read', 'wechat.draft.write', 'wechat.publish', 'secret.read:wechat'],
      actions: ['validate', 'createDraft', 'submitPublish', 'queryPublishStatus'],
      events: ['publication.status_changed'], configSchema: { appId: { type: 'string', secret: false } },
    },
    execute: async (action, input, context) => {
      if (action === 'validate') return { valid: true, mode: 'demo', checkedAt: context.now };
      if (action === 'createDraft') return { draftId: `demo-${context.idempotencyKey.slice(0, 10)}`, mode: 'demo' };
      if (action === 'submitPublish') return { publicationId: `pub-${context.idempotencyKey.slice(0, 10)}`, status: 'accepted', mode: 'demo' };
      if (action === 'queryPublishStatus') return { status: input.status ?? 'succeeded', mode: 'demo' };
      throw new Error(`Unsupported publisher action: ${action}`);
    },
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
  return registry;
}
