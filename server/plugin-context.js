import { randomUUID } from 'node:crypto';

const capabilityWhitelist = new Set([
  'article.generate', 'article.transform', 'topic.generate', 'source.discover',
  'content.validate', 'publish.wechat', 'model.use',
]);
const capabilitiesByType = {
  'article-generator': ['article.generate', 'model.use'],
  'article-enhancer': ['article.transform', 'model.use'],
  'topic-generator': ['topic.generate'],
  source: ['source.discover'],
  publisher: ['publish.wechat'],
  analyzer: ['content.validate'],
};
const actionPermissions = {
  generate: 'model.generate',
  transform: 'article.transform',
  validate: 'content.read',
  discover: 'topic.read',
  createDraft: 'wechat.draft.write',
  submitPublish: 'wechat.publish',
  queryPublishStatus: 'wechat.publish',
  listDrafts: 'wechat.draft.read',
  deleteDraft: 'wechat.draft.delete',
  uploadCover: 'wechat.asset.write',
};
const permissionByCapability = {
  'article.generate': ['model.generate'],
  'article.transform': ['article.read', 'article.transform'],
  'topic.generate': ['model.generate', 'wechat.metrics.read'],
  'source.discover': ['topic.read'],
  'content.validate': ['content.read'],
  'publish.wechat': ['content.read', 'wechat.draft.write', 'wechat.publish', 'wechat.draft.read', 'wechat.draft.delete', 'wechat.asset.write', 'secret.read:wechat'],
  'model.use': ['model.generate'],
};

export const CAPABILITIES_BY_TYPE = capabilitiesByType;
export const CAPABILITY_WHITELIST = capabilityWhitelist;
export const ACTION_PERMISSIONS = actionPermissions;

export function normalizeCapabilities(input, type = '') {
  const values = Array.isArray(input) ? input : capabilitiesByType[type] || [];
  const list = [...new Set(values.filter(item => typeof item === 'string' && capabilityWhitelist.has(item)))];
  if (list.includes('model.use') && !list.some(item => ['article.generate', 'article.transform', 'topic.generate', 'content.validate'].includes(item))) {
    list.push('article.transform');
  }
  return list;
}

export function inferPermissions(manifest = {}, capabilities = normalizeCapabilities(manifest.capabilities, manifest.type)) {
  const declared = Array.isArray(manifest.permissions)
    ? [...new Set(manifest.permissions.filter(item => typeof item === 'string' && item))]
    : [];
  if (declared.length) return declared;
  const values = [...capabilities.flatMap(capability => permissionByCapability[capability] || [])];
  for (const action of manifest.actions || []) {
    if (actionPermissions[action] && !values.includes(actionPermissions[action])) values.push(actionPermissions[action]);
  }
  return [...new Set(values.filter(item => typeof item === 'string' && item))];
}

function modelFacade(model) {
  if (!model || typeof model !== 'object') return null;
  // articleJson 供内置配图/检索筛选使用；generateTopics 等更宽能力仍不暴露。
  const allowed = ['generateArticle', 'planArticle', 'refineArticle', 'articleJson'];
  const facade = {};
  for (const name of allowed) {
    if (typeof model[name] === 'function') facade[name] = (...args) => model[name](...args);
  }
  return Object.keys(facade).length ? Object.freeze(facade) : null;
}

function safeLog(logger, plugin, base, message) {
  const text = `${plugin.manifest.name} · ${String(message ?? '').slice(0, 300)}`;
  if (typeof base?.log === 'function') { base.log(text); return; }
  try { logger?.info?.('plugin', text); } catch { /* 日志失败不影响插件 */ }
}

function safeAudit(store, action, plugin, suffix = '') {
  if (typeof store?.addAudit !== 'function' || typeof store?.audit !== 'function') return;
  try {
    store.addAudit({
      id: randomUUID(), action: `plugin.${action}`, actor: 'agent',
      targetId: plugin.manifest.id, detail: `${plugin.manifest.name} · ${suffix}`.slice(0, 300),
      createdAt: new Date().toISOString(),
    });
  } catch { /* 审计失败不影响插件 */ }
}

export function requiredPermission(action, manifest, capabilities) {
  if (actionPermissions[action]) return actionPermissions[action];
  if (action === 'transform' && capabilities.includes('content.validate')) return 'content.read';
  return null;
}

export function assertActionPermission({ plugin, action }) {
  const manifest = plugin.manifest;
  const capabilities = normalizeCapabilities(manifest.capabilities, manifest.type);
  const permissions = inferPermissions(manifest, capabilities);
  const required = [requiredPermission(action, manifest, capabilities)];
  if (capabilities.includes('model.use')) required.push('model.generate');
  for (const permission of required.filter(Boolean)) {
    if (!permissions.includes(permission)) {
      throw new Error(`插件 ${manifest.id} 未声明执行 action ${action} 所需权限 ${permission}`);
    }
  }
}

/**
 * 统一构造插件 execute 可见的上下文。base 中的通用宿主值保留，敏感能力按声明筛选。
 */
export function createPluginContext({ plugin, base = {}, logger = null, store = null } = {}) {
  if (!plugin?.manifest) throw new Error('createPluginContext 需要插件 manifest');
  const capabilities = normalizeCapabilities(plugin.manifest.capabilities, plugin.manifest.type);
  const source = base && typeof base === 'object' ? base : {};
  const context = { ...source };
  const baseStep = typeof source.step === 'function' ? source.step : null;
  const baseLog = typeof source.log === 'function' ? source.log : null;
  const sourceModel = source.model;
  const facade = capabilities.includes('model.use') ? modelFacade(sourceModel) : null;
  for (const key of ['step', 'log', 'model']) delete context[key];
  Object.defineProperties(context, {
    step: {
      value: async (name, action) => {
        if (baseStep) return baseStep(name, action);
        if (typeof action === 'function') return action();
        return action;
      },
      enumerable: false, configurable: true, writable: true,
    },
    log: {
      value: message => safeLog(logger, plugin, { log: baseLog }, message),
      enumerable: false, configurable: true, writable: true,
    },
  });
  if (facade) {
    Object.defineProperty(context, 'model', { value: facade, enumerable: false, configurable: true, writable: true });
  }
  return context;
}

export function auditPluginInvoke({ store, plugin, action, error = null }) {
  safeAudit(store, error ? 'invoke_failed' : 'invoked', plugin, error ? `${action} 失败：${error.message ?? error}` : action);
}
