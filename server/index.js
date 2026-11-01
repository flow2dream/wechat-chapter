import express from 'express';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { store } from './store.js';
import { createBuiltInPlugins } from './plugin-registry.js';
import { createAgentService } from './agent.js';
import { ModelGateway } from './model-gateway.js';

const app = express();
const plugins = createBuiltInPlugins();
for (const plugin of plugins.list()) {
  plugins.setEnabled(plugin.manifest.id, store.getSetting(`plugin:${plugin.manifest.id}`, plugin.enabled));
}
const modelGateway = new ModelGateway();
const agent = createAgentService({ registry: plugins, store, modelGateway });
const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3001);
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_request, response) => response.json({ ok: true, service: 'publisher-api', time: new Date().toISOString() }));

app.get('/api/overview', (_request, response) => {
  const topics = store.topics();
  const articles = store.articles();
  const workflows = store.workflows();
  response.json({
    stats: {
      topics: topics.length,
      articles: articles.length,
      pendingApproval: workflows.filter(item => item.status === 'awaiting_approval').length,
      published: workflows.filter(item => item.status === 'succeeded').length,
    },
    topics: topics.slice(0, 5),
    articles: articles.slice(0, 5),
    workflows: workflows.slice(0, 6),
    plugins: plugins.list(),
    model: { configured: modelGateway.configured, mode: modelGateway.configured ? 'configured' : 'demo' },
    account: store.getSetting('account', { name: '稿序实验室', type: '服务号', mode: 'demo', connected: false }),
  });
});

app.get('/api/topics', (_request, response) => response.json(store.topics()));
app.post('/api/topics/:id/ignore', (request, response) => {
  const topic = store.getTopic(request.params.id);
  if (!topic) return response.status(404).json({ error: '选题不存在' });
  topic.status = '忽略';
  store.saveTopic(topic);
  return response.json(topic);
});
app.post('/api/topics/:id/collect', (request, response) => {
  const topic = store.getTopic(request.params.id);
  if (!topic) return response.status(404).json({ error: '选题不存在' });
  topic.status = '已收藏';
  store.saveTopic(topic);
  store.addAudit({ id: randomUUID(), action: 'topic.collected', actor: 'workspace-owner', targetId: topic.id, detail: topic.title, createdAt: new Date().toISOString() });
  return response.json(topic);
});

app.get('/api/articles', (_request, response) => response.json(store.articles()));
app.post('/api/articles', (request, response) => {
  const title = String(request.body.title ?? '').trim().slice(0, 64);
  const article = store.saveArticle({
    id: randomUUID(), title: title || '未命名文章', author: String(request.body.author ?? '稿序编辑部').slice(0, 80),
    digest: String(request.body.digest ?? '').slice(0, 120), content: String(request.body.content ?? ''),
    status: '草稿', topicId: null, sourceReferences: [], cover: '',
  });
  store.addAudit({ id: randomUUID(), action: 'article.created', actor: 'workspace-owner', targetId: article.id, detail: article.title, createdAt: new Date().toISOString() });
  return response.status(201).json(article);
});
app.get('/api/articles/:id', (request, response) => {
  const article = store.getArticle(request.params.id);
  return article ? response.json(article) : response.status(404).json({ error: '文章不存在' });
});
app.put('/api/articles/:id', (request, response) => {
  const current = store.getArticle(request.params.id);
  if (!current) return response.status(404).json({ error: '文章不存在' });
  const allowed = ['title', 'author', 'digest', 'content', 'cover', 'status'];
  const updated = { ...current, ...Object.fromEntries(allowed.filter(key => key in request.body).map(key => [key, request.body[key]])) };
  const article = store.saveArticle(updated);
  store.addAudit({ id: randomUUID(), action: 'article.updated', actor: 'workspace-owner', targetId: article.id, detail: article.title, createdAt: new Date().toISOString() });
  return response.json(article);
});

app.post('/api/tasks', async (request, response) => {
  try {
    return response.status(201).json(await agent.createTask(request.body));
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});
app.get('/api/tasks', (_request, response) => response.json(store.workflows()));
app.get('/api/tasks/:id', (request, response) => {
  const workflow = store.getWorkflow(request.params.id);
  return workflow ? response.json(workflow) : response.status(404).json({ error: '任务不存在' });
});
app.post('/api/tasks/:id/approval', async (request, response) => {
  try {
    const workflow = await agent.approveTask(request.params.id, request.body.decision === 'reject' ? 'reject' : 'approve');
    return response.json(workflow);
  } catch (error) {
    return response.status(409).json({ error: error.message });
  }
});

app.get('/api/plugins', (_request, response) => response.json(plugins.list()));
app.patch('/api/plugins/:id', (request, response) => {
  try {
    const plugin = plugins.setEnabled(request.params.id, request.body.enabled);
    store.saveSetting(`plugin:${request.params.id}`, plugin.enabled);
    store.addAudit({ id: randomUUID(), action: `plugin.${plugin.enabled ? 'enabled' : 'disabled'}`, actor: 'workspace-owner', targetId: request.params.id, detail: plugin.manifest.name, createdAt: new Date().toISOString() });
    return response.json(plugin);
  } catch (error) {
    return response.status(404).json({ error: error.message });
  }
});

app.get('/api/settings/account', (_request, response) => response.json({
  ...store.getSetting('account', { name: '稿序实验室', type: '服务号', mode: 'demo', connected: false }),
  credentialConfigured: Boolean(process.env.WECHAT_APP_ID && process.env.WECHAT_APP_SECRET),
  modelConfigured: modelGateway.configured,
}));
app.put('/api/settings/account', (request, response) => {
  const current = store.getSetting('account', { name: '稿序实验室', type: '服务号', mode: 'demo', connected: false });
  const account = {
    ...current,
    name: String(request.body.name ?? current.name).slice(0, 80),
    type: ['服务号', '订阅号'].includes(request.body.type) ? request.body.type : current.type,
    profile: String(request.body.profile ?? '').slice(0, 500),
    releaseApprovalRequired: true,
  };
  store.saveSetting('account', account);
  store.addAudit({ id: randomUUID(), action: 'account.settings_updated', actor: 'workspace-owner', targetId: 'wechat-account', detail: account.name, createdAt: new Date().toISOString() });
  return response.json({ ...account, credentialConfigured: Boolean(process.env.WECHAT_APP_ID && process.env.WECHAT_APP_SECRET), modelConfigured: modelGateway.configured });
});

app.get('/api/audit', (_request, response) => response.json(store.audit().slice(0, 100)));

app.use(express.static(resolve(here, '../dist')));
app.get('/{*path}', (request, response, next) => {
  if (request.path.startsWith('/api/')) return next();
  return response.sendFile(resolve(here, '../dist/index.html'));
});
app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(500).json({ error: '服务器内部错误' });
});

app.listen(port, () => console.log(`Publisher API listening on http://localhost:${port}`));
