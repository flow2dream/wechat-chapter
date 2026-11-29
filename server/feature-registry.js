/**
 * Small registry for the application's fixed, internal capabilities.
 * Consumers deal in features. Legacy manifest definitions are adapted at the edge.
 */

const KIND_CAPABILITIES = {
  'article-generator': ['article.generate', 'model.use'],
  'article-enhancer': ['article.transform', 'model.use'],
  'topic-generator': ['topic.generate'],
  source: ['source.discover'],
  analyzer: ['content.validate'],
  publisher: ['publish.wechat'],
};

const ALLOWED_CONTEXT_KEYS = new Set([
  'step', 'log', 'model', 'readSnapshots', 'setEvidence', 'generateTopics',
]);

function copyList(value) {
  return Array.isArray(value) ? [...new Set(value.filter(item => typeof item === 'string' && item))] : [];
}

function normalizeDescriptor(input) {
  if (!input || typeof input !== 'object') throw new TypeError('Feature descriptor is required');
  const legacyManifest = input.manifest && typeof input.manifest === 'object' ? input.manifest : {};
  const id = input.id ?? legacyManifest.id;
  if (typeof id !== 'string' || !id.trim()) throw new Error('Feature requires id');
  if (typeof input.execute !== 'function') throw new Error(`Feature ${id} requires execute()`);
  const descriptor = {
    id,
    name: typeof input.name === 'string' && input.name ? input.name : (legacyManifest.name || id),
    version: typeof input.version === 'string' && input.version ? input.version : (legacyManifest.version || '1.0.0'),
    kind: typeof input.kind === 'string' && input.kind ? input.kind : (legacyManifest.type || 'internal'),
    capabilities: copyList(input.capabilities ?? legacyManifest.capabilities),
    actions: copyList(input.actions ?? legacyManifest.actions),
    permissions: copyList(input.permissions ?? legacyManifest.permissions),
    description: typeof input.description === 'string' ? input.description : (legacyManifest.description || ''),
    configured: (input.configured ?? legacyManifest.configured) !== false,
    enabled: (input.enabled ?? legacyManifest.enabled) !== false,
    execute: input.execute,
  };
  descriptor.manifest = {
    ...legacyManifest,
    id: descriptor.id,
    name: descriptor.name,
    version: descriptor.version,
    apiVersion: legacyManifest.apiVersion || '1',
    type: descriptor.kind,
    description: descriptor.description,
    capabilities: descriptor.capabilities,
    actions: descriptor.actions,
    permissions: descriptor.permissions,
    configured: descriptor.configured,
  };
  return descriptor;
}

function restrictedContext(source = {}, logger = null, feature = null) {
  const context = source && typeof source === 'object' ? source : {};
  const result = {};
  for (const key of ALLOWED_CONTEXT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(context, key)) result[key] = context[key];
  }
  if (typeof result.log !== 'function' && typeof logger?.info === 'function') {
    result.log = message => logger.info('feature', `${feature?.name ?? 'feature'} · ${message}`);
  }
  return Object.freeze(result);
}

function audit(store, action, feature, error = null) {
  const event = {
    action: error ? 'feature.invoke_failed' : 'feature.invoked',
    actor: 'agent',
    targetId: feature.id,
    detail: error ? `${feature.name} · ${action} 失败：${error.message ?? error}` : `${feature.name} · ${action}`,
    createdAt: new Date().toISOString(),
  };
  try {
    if (typeof store?.addAudit === 'function') store.addAudit(event);
    else if (typeof store?.audit === 'function') store.audit(event);
  } catch { /* audit failure must not change feature behavior */ }
}

function readIdempotent(store, key) {
  if (!store || !key) return null;
  if (typeof store.getIdempotent === 'function') return store.getIdempotent(key);
  if (typeof store.get === 'function') return store.get(key);
  return null;
}

function saveIdempotent(store, key, featureId, result) {
  if (!store || !key) return;
  if (typeof store.saveIdempotent === 'function') store.saveIdempotent(key, featureId, result);
  else if (typeof store.set === 'function') store.set(key, { featureId, result });
}

export class FeatureRegistry {
  #features = new Map();
  #store;
  #logger;

  constructor({ store = null, logger = null } = {}) {
    this.#store = store;
    this.#logger = logger;
  }

  register(feature) {
    const descriptor = normalizeDescriptor(feature);
    if (this.#features.has(descriptor.id)) throw new Error(`Feature already registered: ${descriptor.id}`);
    this.#features.set(descriptor.id, descriptor);
    return descriptor;
  }

  peek(id) {
    return this.#features.get(id) ?? null;
  }

  get(id) {
    const feature = this.#features.get(id);
    if (!feature || feature.enabled === false) throw new Error(`Feature unavailable: ${id}`);
    return feature;
  }

  setEnabled(id, enabled) {
    const feature = this.#features.get(id);
    if (!feature) throw new Error(`Feature not found: ${id}`);
    feature.enabled = Boolean(enabled);
    return feature;
  }

  list() {
    return [...this.#features.values()];
  }

  findByCapability(capability) {
    return this.list().filter(feature => feature.enabled !== false && feature.capabilities.includes(capability));
  }

  async invoke(id, action, input, context = {}) {
    // Also support invoke(id, input, context) for single-action features.
    let actualAction = action;
    let actualInput = input;
    let actualContext = context;
    if (typeof action !== 'string') {
      actualContext = input && typeof input === 'object' ? input : {};
      actualInput = action;
      actualAction = null;
    }
    const feature = this.get(id);
    if (actualAction && feature.actions.length && !feature.actions.includes(actualAction)) {
      throw new Error(`Action not declared: ${actualAction}`);
    }
    const key = actualContext?.idempotencyKey;
    const idempotent = actualContext?.idempotent === true && typeof key === 'string' && key.length > 0;
    if (idempotent) {
      const cached = readIdempotent(this.#store, key);
      if (cached) {
        audit(this.#store, actualAction ?? feature.actions[0] ?? 'execute', feature);
        return cached.result ?? cached;
      }
    }
    const actionName = actualAction ?? feature.actions[0] ?? 'execute';
    const safeContext = restrictedContext(actualContext, this.#logger, feature);
    try {
      const result = await feature.execute(actionName, actualInput, safeContext);
      if (idempotent && result !== undefined) saveIdempotent(this.#store, key, `${id}:${actionName}`, result);
      audit(this.#store, actionName, feature);
      return result;
    } catch (error) {
      audit(this.#store, actionName, feature, error);
      throw error;
    }
  }
}

export function adaptLegacyDefinitions(list = []) {
  if (!Array.isArray(list)) throw new TypeError('Legacy definitions must be an array');
  return list.map(definition => {
    const manifest = definition?.manifest ?? definition;
    const legacyExecute = definition?.execute;
    if (!manifest || typeof legacyExecute !== 'function') throw new Error('Legacy definition requires manifest and execute()');
    const kind = manifest.kind ?? manifest.type ?? 'internal';
    return normalizeDescriptor({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version ?? manifest.apiVersion ?? '1.0.0',
      kind,
      capabilities: manifest.capabilities ?? KIND_CAPABILITIES[kind] ?? [],
      actions: manifest.actions ?? [],
      configured: manifest.configured,
      execute: (action, input, context) => legacyExecute(action, input, context),
    });
  });
}

export { KIND_CAPABILITIES };
