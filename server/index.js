import {articleStyles,styleSample} from './article-styles.js';
import {renderArticle} from './article-renderer.js';
import {saveMedia,listMedia,readMedia} from './article-media.js';
import {transformArticle,validateArticleOptions} from './article-pipeline.js';
import { createTopicResearch } from './topic-research.js';
import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { store } from './store.js';
import { createBuiltInPlugins } from './plugin-registry.js';
import { createAgentService } from './agent.js';
import { ModelGateway } from './model-gateway.js';
import { WechatPublisher } from './wechat-publisher.js';
import { validateWechatSyncPayload } from './wechat-sync.js';

const app = express();
const wechatPublisher = new WechatPublisher();
const plugins = createBuiltInPlugins({ publisher: wechatPublisher });
for (const plugin of plugins.list()) {
  plugins.setEnabled(plugin.manifest.id, store.getSetting(`plugin:${plugin.manifest.id}`, plugin.enabled));
}
const modelGateway = new ModelGateway();
const topicResearch = createTopicResearch({store,modelGateway,registry:plugins});
const agent = createAgentService({ registry: plugins, store, modelGateway });
const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';
app.use(express.json({ limit: '2mb' }));

app.get('/api/article-options', (_req,res)=>res.json({styles:articleStyles,sample:styleSample,plugins:plugins.list().filter(p=>p.manifest.type.startsWith('article-'))}));
app.post('/api/article-preview',(req,res)=>{try{res.json({html:renderArticle(req.body)});}catch(e){res.status(400).json({error:e.message});}});
app.get('/api/media',(_req,res)=>res.json(listMedia()));
app.post('/api/media',express.raw({type:['image/png','image/jpeg'],limit:'8mb'}),(req,res)=>{
 try{res.status(201).json(saveMedia(req.body,{name:req.query.name,caption:req.query.caption,source:req.query.source}));}catch(e){res.status(400).json({error:e.message});}
});
app.get('/api/media/:id/file',(req,res)=>{try{const media=readMedia(req.params.id);res.set('Content-Type',media.mime).set('X-Content-Type-Options','nosniff').send(media.buffer);}catch{res.status(404).end();}});
app.post('/api/article-tools/transform',async(req,res)=>{
 try{
  const options=validateArticleOptions({...req.body.options,enhancerIds:[req.body.pluginId]},plugins,false);
  const result=await transformArticle({article:req.body.article,pluginId:req.body.pluginId,options,registry:plugins,model:modelGateway,step:async(_name,fn)=>fn()});
  res.json(result);
 }catch(e){res.status(400).json({error:e.message});}
});

app.get('/api/health', (_request, response) => response.json({ ok: true, service: 'publisher-api', time: new Date().toISOString() }));

app.get('/api/overview', (_request, response) => {
  const topics = store.topics();
  const articles = store.articles();
  const workflows = store.workflows();
  response.json({
    stats: {
      topics: topics.filter(item => !['忽略', '已收藏'].includes(item.status)).length,
      articles: articles.filter(item => ['待审核', '草稿', '退回修改'].includes(item.status)).length,
      pendingApproval: workflows.filter(item => item.status === 'awaiting_approval').length,
      published: articles.filter(item => item.status === '已发布').length,
    },
    topics: topics.slice(0, 5),
    articles: articles.slice(0, 5),
    workflows: workflows.slice(0, 6),
    plugins: plugins.list(),
    model: { configured: modelGateway.configured, mode: modelGateway.configured ? 'developer' : 'unconfigured' },
    account: { ...store.getSetting('account', { name: '稿序实验室', type: '服务号' }), mode: wechatPublisher.ready ? 'live' : 'developer', connected: wechatPublisher.ready },
  });
});

app.get('/api/topics', (_request, response) => response.json(store.topics()));
app.get('/api/topics/generators', (_request,response)=>response.json(plugins.list().filter(item=>item.manifest.type==='topic-generator')));
app.get('/api/topics/research', (_request,response)=>response.json(store.topicResearchRuns()));
app.post('/api/topics/discover', (request,response)=>{
  try { return response.status(202).json({run:topicResearch.start(request.body)}); }
  catch(error){ return response.status(400).json({error:error.message}); }
});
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
    id: randomUUID(), title, author: String(request.body.author ?? '稿序编辑部').slice(0, 80),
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

app.get('/api/wechat/content', (request, response) => {
  const limit = Math.min(500, Math.max(1, Number.parseInt(request.query.limit, 10) || 100));
  const offset = Math.max(0, Number.parseInt(request.query.offset, 10) || 0);
  const query = String(request.query.q ?? '').trim().slice(0, 200);
  const accountId = String(request.query.accountId ?? '').trim().slice(0, 128);
  const pageType = String(request.query.pageType ?? '').trim().slice(0, 80);
  return response.json({ items: store.wechatContents({ accountId, pageType, query, limit, offset }), limit, offset });
});
app.get('/api/wechat/daily', (_request, response) => response.json(store.wechatDailyAnalytics()));

app.get('/api/wechat/sync-runs', (request, response) => {
  const limit = Math.min(200, Math.max(1, Number.parseInt(request.query.limit, 10) || 50));
  return response.json(store.wechatSyncRuns({ limit }));
});
app.get('/api/wechat/content/:id/snapshots', (request, response) => {
  const limit = Math.min(500, Math.max(1, Number.parseInt(request.query.limit, 10) || 100));
  return response.json(store.wechatContentSnapshots(request.params.id, { limit }));
});
app.post('/api/wechat/sync', (request, response) => {
  const expectedToken = process.env.WECHAT_DESKTOP_BRIDGE_TOKEN ?? '';
  const providedToken = request.get('X-Desktop-Bridge-Token') ?? '';
  if (!expectedToken || expectedToken.length !== providedToken.length || !timingSafeEqual(Buffer.from(expectedToken), Buffer.from(providedToken))) {
    return response.status(403).json({ error: '桌面同步桥接未授权' });
  }
  const remoteAddress = request.socket.remoteAddress ?? '';
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress)) {
    return response.status(403).json({ error: '公众号同步只允许来自本机桌面应用' });
  }
  try {
    const payload = validateWechatSyncPayload(request.body);
    const runId = randomUUID();
    const run = store.saveWechatSync(payload, runId);
    store.addAudit({ id: randomUUID(), action: 'wechat.content_synced', actor: 'desktop-bridge', targetId: runId, detail: `采集 ${run.itemCount} 条公众号内容`, createdAt: run.createdAt });
    return response.status(201).json(run);
  } catch (error) {
    return response.status(400).json({ error: error.message || '公众号同步数据无效' });
  }
});
app.put('/api/articles/:id', (request, response) => {
  const current = store.getArticle(request.params.id);
  if (!current) return response.status(404).json({ error: '文章不存在' });
  const allowed = ['title', 'author', 'digest', 'content', 'cover', 'status', 'styleId', 'media', 'revisions'];
  const updated = { ...current, ...Object.fromEntries(allowed.filter(key => key in request.body).map(key => [key, request.body[key]])) };
  const article = store.saveArticle(updated);
  store.addAudit({ id: randomUUID(), action: 'article.updated', actor: 'workspace-owner', targetId: article.id, detail: article.title, createdAt: new Date().toISOString() });
  return response.json(article);
});

app.post('/api/tasks', async (request, response) => {
  try {
    return response.status(202).json(await agent.createTask(request.body));
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});
app.get('/api/tasks', (_request, response) => response.json(store.workflows()));
app.get('/api/tasks/:id', (request, response) => {
  const workflow = store.getWorkflow(request.params.id);
  return workflow ? response.json(workflow) : response.status(404).json({ error: '任务不存在' });
});
app.post('/api/tasks/:id/replay', async (request, response) => {
  try {
    return response.status(202).json(await agent.replayTask(request.params.id));
  } catch (error) {
    return response.status(404).json({ error: error.message });
  }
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
  ...store.getSetting('account', { name: '稿序实验室', type: '服务号' }),
  mode: wechatPublisher.ready ? 'live' : 'developer',
  connected: wechatPublisher.ready,
  credentialConfigured: wechatPublisher.configured,
  coverConfigured: Boolean(wechatPublisher.thumbMediaId),
  publisherReady: wechatPublisher.ready,
  modelConfigured: modelGateway.configured,
}));
app.put('/api/settings/account', (request, response) => {
  const current = store.getSetting('account', { name: '稿序实验室', type: '服务号' });
  const account = {
    ...current,
    name: String(request.body.name ?? current.name).slice(0, 80),
    type: ['服务号', '订阅号'].includes(request.body.type) ? request.body.type : current.type,
    profile: String(request.body.profile ?? '').slice(0, 500),
    releaseApprovalRequired: true,
  };
  store.saveSetting('account', account);
  store.addAudit({ id: randomUUID(), action: 'account.settings_updated', actor: 'workspace-owner', targetId: 'wechat-account', detail: account.name, createdAt: new Date().toISOString() });
  return response.json({ ...account, mode: wechatPublisher.ready ? 'live' : 'developer', connected: wechatPublisher.ready, credentialConfigured: wechatPublisher.configured, coverConfigured: Boolean(wechatPublisher.thumbMediaId), publisherReady: wechatPublisher.ready, modelConfigured: modelGateway.configured });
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

app.listen(port, host, () => console.log(`Publisher API listening on http://${host}:${port}`));
