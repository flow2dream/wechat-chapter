import {articleStyles,styleSample,styleSamples} from './article-styles.js';
import {renderArticle} from './article-renderer.js';
import {saveMedia,listMedia,readMedia,importMediaFromUrl} from './article-media.js';
import {transformArticle,validateArticleOptions} from './article-pipeline.js';
import { createTopicResearch } from './topic-research.js';
import { normalizeRssFeeds } from './topic-plugins/index.js';
import { hotPlatforms, normalizeHotPlatformIds, defaultHotPlatformIds } from './hot-sources.js';
import { hotspotTrends } from './hot-trends.js';
import { generateBatchTopics } from './topic-batch.js';
import { createScheduler } from './scheduler.js';
import { backupDatabase, exportBundle, exportFilename } from './backup.js';
import { buildWechatPasteHtml, buildMarkdownExport, adaptArticleForPlatform, platformTargets, checkWechatHtmlIntegrity } from './export-formats.js';
import { detectAiTraces } from './ai-trace.js';
import { transcriptToDraft } from './transcript-import.js';
import { aiTraceChecks } from './ai-trace.js';
import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { store } from './store.js';
import { createBuiltInPlugins } from './plugin-registry.js';
import { createAgentService, recoverInterruptedWorkflows } from './agent.js';
import { resolvePublishMode } from './publish-mode.js';
import { ModelGateway } from './model-gateway.js';
import { WechatPublisher } from './wechat-publisher.js';
import { validateWechatSyncPayload } from './wechat-sync.js';
import { normalizeArticleInput, normalizeArticlePatch, articleStatuses } from './article-patch.js';
import { createLogger } from './app-logger.js';
import { builtInPluginSource } from './plugin-sources.js';
import { createCustomPlugin, customPluginManifest, listCustomPlugins, normalizeCustomPlugin, saveCustomPlugins, testCustomPlugin } from './custom-plugins.js';

const app = express();
const logger = createLogger({ store });
const wechatPublisher = new WechatPublisher({ store });
const plugins = createBuiltInPlugins({ publisher: wechatPublisher, store, logger });
for (const plugin of plugins.list()) {
  plugins.setEnabled(plugin.manifest.id, store.getSetting(`plugin:${plugin.manifest.id}`, plugin.enabled));
}
const modelGateway = new ModelGateway();
const topicResearch = createTopicResearch({store,modelGateway,registry:plugins,logger});
const agent = createAgentService({ registry: plugins, store, modelGateway });

// 排期发布：复用审批通过后的发布流程（agent.publishApproved 一旦由发布链路提供即自动改走它）。
function schedulingPublisher() {
  return async (workflow, { recovered = false } = {}) => {
    const current = store.getWorkflow(workflow.id);
    if (!current || current.status !== 'scheduled') return;
    const scheduledAt = current.publication?.scheduledAt ?? null;
    const at = new Date().toISOString();
    // 回到待审批再走一遍已导出的发布流程，避免重复实现提交/核对逻辑。
    current.status = 'awaiting_approval';
    current.publication = { ...(current.publication ?? {}), status: 'awaiting_approval', scheduledAt };
    current.steps.push({ id: randomUUID(), at, name: recovered ? '补发已到期排期' : '排期到期', status: 'completed', detail: recovered
      ? `应用停机期间错过排期（计划 ${scheduledAt}），已立即补发。`
      : `排期到期（计划 ${scheduledAt}），开始发布。` });
    store.saveWorkflow(current);
    store.addAudit({ id: randomUUID(), action: recovered ? 'publication.schedule_recovered' : 'publication.schedule_started', actor: 'scheduler', targetId: current.id, detail: scheduledAt ?? '', createdAt: at });
    try {
      if (typeof agent.publishApproved === 'function') return await agent.publishApproved(current.id);
      return await agent.approveTask(current.id, 'approve');
    } catch (error) {
      // 发布流程本身抛出时把任务放回排期，下一次 tick 会重试而不是停在待审批。
      const retry = store.getWorkflow(current.id);
      if (retry && retry.status === 'awaiting_approval') {
        retry.status = 'scheduled';
        retry.publication = { ...(retry.publication ?? {}), status: 'scheduled', scheduledAt };
        store.saveWorkflow(retry);
      }
      throw error;
    }
  };
}
// 自动核对：只按 publicationId 回查微信状态（agent.reconcileTask 只查不重发），
// 与人工点「重新查询发布状态」走同一条代码路径；actor 记为 scheduler 便于审计区分。
const schedulingReconciler = workflow => agent.reconcileTask(workflow.id, { actor: 'scheduler' });
const scheduler = createScheduler({ store, publishDue: schedulingPublisher(), reconcileDue: schedulingReconciler, intervalMs: Number(process.env.SCHEDULER_INTERVAL_MS ?? 30_000) });
const here = dirname(fileURLToPath(import.meta.url));
// 服务版本：界面与接口都暴露它，避免「装了新版但跑的是旧进程」这种误判。
// 打包后服务从 app.asar.unpacked/server 启动，package.json 在 app.asar 内，
// 相对路径读不到；主进程通过 APP_VERSION 注入 Electron 的 app.getVersion() 作为权威值。
const serviceVersion = (() => {
  const injected = String(process.env.APP_VERSION ?? '').trim();
  if (injected) return injected;
  try { return JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version ?? 'unknown'; }
  catch { return 'unknown'; }
})();
const port = Number(process.env.PORT ?? 3001);
const host = process.env.HOST ?? '127.0.0.1';
app.use(express.json({ limit: '2mb' }));
// 请求日志：记录方法、路径、状态码与耗时；不记录头信息与正文。
app.use((request, response, next) => {
  const startedAt = Date.now();
  response.on('finish', () => {
    if (!String(request.path ?? '').startsWith('/api')) return;
    if (request.path === '/api/logs') return; // 避免看日志本身产生日志
    logger.request({ method: request.method, path: request.path, status: response.statusCode, durationMs: Date.now() - startedAt });
  });
  next();
});

app.get('/api/article-options', (_req,res)=>res.json({styles:articleStyles,sample:styleSample,samples:styleSamples,plugins:plugins.list().filter(p=>p.manifest.type.startsWith('article-'))}));
// sample=创作工作室的样式示例（带版头）；phone=文章编辑器的手机预览（只显示正文）。
app.post('/api/article-preview',(req,res)=>{try{
 const mode=String(req.body?.previewMode||'sample');
 res.json({html:renderArticle(req.body,{preview:mode==='sample'})});
}catch(e){res.status(400).json({error:e.message});}});
app.get('/api/media',(_req,res)=>res.json(listMedia()));
app.post('/api/media',express.raw({type:['image/png','image/jpeg'],limit:'8mb'}),(req,res)=>{
 try{res.status(201).json(saveMedia(req.body,{name:req.query.name,caption:req.query.caption,source:req.query.source}));}catch(e){res.status(400).json({error:e.message});}
});
// 外部图片转存为本地素材：公众号正文随后会通过 media/uploadimg 上传到微信。
app.post('/api/media/import-url',async(req,res)=>{
 try{
  const raw=String(req.body?.url??'').trim().slice(0,1000);
  const item=await importMediaFromUrl(raw,{name:String(req.body?.name||'网络图片').slice(0,100),caption:String(req.body?.caption||'').slice(0,300)});
  store.addAudit({id:randomUUID(),action:'media.imported',actor:'workspace-owner',targetId:item.id,detail:raw,createdAt:new Date().toISOString()});
  logger.info('media','导入外部图片',`${item.name} · ${item.size} 字节`);
  res.status(201).json(item);
 }catch(e){res.status(400).json({error:e.message});}
});
app.get('/api/media/:id/file',(req,res)=>{try{const media=readMedia(req.params.id);res.set('Content-Type',media.mime).set('X-Content-Type-Options','nosniff').send(media.buffer);}catch{res.status(404).end();}});
app.post('/api/article-tools/transform',async(req,res)=>{
 try{
  const options=validateArticleOptions({...req.body.options,enhancerIds:[req.body.pluginId]},plugins,false);
  const result=await transformArticle({article:req.body.article,pluginId:req.body.pluginId,options,registry:plugins,model:modelGateway,step:async(_name,fn)=>fn()});
  res.json(result);
 }catch(e){res.status(400).json({error:e.message});}
});

app.get('/api/health', (_request, response) => response.json({ ok: true, service: 'publisher-api', version: serviceVersion, time: new Date().toISOString() }));

// 日志页数据：按级别与关键词过滤，默认最近 200 条。
app.get('/api/logs', (request, response) => {
  const limit = Math.min(1000, Math.max(1, Number.parseInt(request.query.limit, 10) || 200));
  const level = String(request.query.level ?? '').trim().slice(0, 20);
  const query = String(request.query.q ?? '').trim().slice(0, 200);
  const before = String(request.query.before ?? '').trim().slice(0, 40);
  return response.json({ items: store.logs({ limit, level, query, before }) });
});
app.delete('/api/logs', (_request, response) => {
  // 清空后不写日志，否则「刚清空就多出一条」会让人以为没清干净。
  const removed = store.clearLogs();
  return response.json({ ok: true, removed });
});

// 读取模型服务提供的可用模型列表，供设置页一键选择。
app.post('/api/model/models', async (request, response) => {
  const body = request.body ?? {};
  const baseUrl = String(body.baseUrl || process.env.MODEL_BASE_URL || '').trim().replace(/\/$/, '');
  const apiKey = String(body.apiKey || process.env.MODEL_API_KEY || '').trim();
  if (!baseUrl) return response.status(400).json({ error: '请先填写模型服务地址' });
  let parsed;
  try { parsed = new URL(baseUrl); } catch { return response.status(400).json({ error: '模型服务地址无效' }); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return response.status(400).json({ error: '模型服务地址必须是 HTTP(S) 地址' });
  if (!apiKey) return response.status(400).json({ error: '缺少模型 API Key，请先填写或保存密钥' });
  try {
    const upstream = await fetch(`${baseUrl}/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
    if (!upstream.ok) throw new Error(`模型服务返回 HTTP ${upstream.status}`);
    const payload = await upstream.json();
    const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
    const models = rows.map(item => (typeof item === 'string' ? item : item?.id)).filter(id => typeof id === 'string' && id.trim()).map(id => id.trim());
    const unique = [...new Set(models)];
    if (!unique.length) throw new Error('模型服务没有返回可用模型');
    logger.info('model', '读取可用模型', `${baseUrl} · ${unique.length} 个`);
    return response.json({ models: unique, baseUrl });
  } catch (error) {
    logger.warn('model', '读取可用模型失败', `${baseUrl} · ${error.message}`);
    return response.status(502).json({ error: `获取模型列表失败：${error.message}` });
  }
});

app.get('/api/overview', (_request, response) => {
  const topics = store.topics();
  const articles = store.articleSummaries();
  const workflows = store.workflowSummaries();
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
const batchTopicLimit = 200;
const batchGenerateLimit = 10;
const batchActionLabels = { collect: '收藏', ignore: '忽略', restore: '恢复', delete: '删除' };

// 批量接口共用的 ids 校验：数组、非空、有上限、每项是非空字符串。
function batchTopicIds(rawIds, limit) {
  if (!Array.isArray(rawIds) || rawIds.length === 0) throw new Error('请选择要批量操作的选题');
  if (rawIds.length > limit) throw new Error(`一次最多处理 ${limit} 个选题`);
  if (rawIds.some(id => typeof id !== 'string' || id.trim() === '')) throw new Error('选题 ID 无效');
  return rawIds;
}

// 批量操作只写一条汇总审计，避免 200 条批量记录把审计流冲掉。
function auditTopicBatch(action, detail) {
  store.addAudit({ id: randomUUID(), action, actor: 'workspace-owner', targetId: 'batch', detail, createdAt: new Date().toISOString() });
}

app.post('/api/topics/batch', (request, response) => {
  const action = String(request.body?.action ?? '');
  let ids;
  try { ids = batchTopicIds(request.body?.ids, batchTopicLimit); }
  catch (error) { return response.status(400).json({ error: error.message }); }
  if (!Object.hasOwn(batchActionLabels, action)) return response.status(400).json({ error: '不支持的批量操作' });

  const updated = [];
  const failed = [];
  for (const id of ids) {
    const topic = store.getTopic(id);
    // 部分失败：不存在的 id 计入 failed，其余照常处理，整体仍返回 200。
    if (!topic) { failed.push({ id, reason: '选题不存在' }); continue; }
    if (action === 'delete') {
      store.deleteTopic(topic.id);
      updated.push(id);
      continue;
    }
    if (action === 'collect') topic.status = '已收藏';
    if (action === 'ignore') {
      if (topic.status !== '忽略') topic.statusBeforeIgnore = topic.status || '待评估';
      topic.status = '忽略';
    }
    if (action === 'restore') {
      topic.status = topic.statusBeforeIgnore || '待评估';
      delete topic.statusBeforeIgnore;
    }
    store.saveTopic(topic);
    updated.push(id);
  }

  auditTopicBatch(`topic.batch_${action}`, `批量${batchActionLabels[action]} ${updated.length} 个选题`);
  return response.json({ action, updated, failed });
});

app.post('/api/topics/batch/generate', async (request, response) => {
  let ids;
  try { ids = batchTopicIds(request.body?.ids, batchGenerateLimit); }
  catch (error) { return response.status(400).json({ error: error.message }); }
  let articleOptions;
  try { articleOptions = validateArticleOptions(request.body?.articleOptions, plugins); }
  catch (error) { return response.status(400).json({ error: error.message }); }

  // 串行启动由 generateBatchTopics 保证（并有其行为级单测）：createTask 会立即占用模型网关。
  const { created, failed } = await generateBatchTopics({
    ids,
    articleOptions,
    getTopic: id => store.getTopic(id),
    createTask: input => agent.createTask(input),
  });

  auditTopicBatch('topic.batch_generated', `批量创建 ${created.length} 个写作任务`);
  return response.status(202).json({ created, failed });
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
app.delete('/api/topics/:id', (request, response) => {
  const topic = store.getTopic(request.params.id);
  if (!topic) return response.status(404).json({ error: '选题不存在' });
  store.deleteTopic(topic.id);
  store.addAudit({ id: randomUUID(), action: 'topic.deleted', actor: 'workspace-owner', targetId: topic.id, detail: topic.title, createdAt: new Date().toISOString() });
  return response.json({ ok: true });
});

app.get('/api/articles', (_request, response) => response.json(store.articles()));// 列表摘要：文章库和工作台轮询只需要元数据，正文按 ID 单独读取。
app.get('/api/articles/summary', (_request, response) => response.json({
  items: store.articleSummaries(),
  statuses: store.articleStatuses(),
}));
app.get('/api/articles/page', (request, response) => {
  const limit = Math.min(100, Math.max(1, Number.parseInt(request.query.limit, 10) || 20));
  const offset = Math.max(0, Number.parseInt(request.query.offset, 10) || 0);
  const query = String(request.query.q ?? '').trim().slice(0, 200);
  const status = String(request.query.status ?? '').trim().slice(0, 40);
  return response.json(store.articlePage({ limit, offset, query, status }));
});
app.post('/api/articles', (request, response) => {
  try {
    const fields = normalizeArticleInput({ author: '稿序编辑部', ...(request.body ?? {}) }, { status: '草稿' });
    const article = store.saveArticle({
      id: randomUUID(), ...fields, topicId: null, sourceReferences: [], cover: '',
    });
    store.addAudit({ id: randomUUID(), action: 'article.created', actor: 'workspace-owner', targetId: article.id, detail: article.title, createdAt: new Date().toISOString() });
    return response.status(201).json(article);
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});
app.get('/api/articles/:id', (request, response) => {
  const article = store.getArticle(request.params.id);
  return article ? response.json(article) : response.status(404).json({ error: '文章不存在' });
});
app.delete('/api/articles/:id', (request, response) => {
  const article = store.getArticle(request.params.id);
  if (!article) return response.status(404).json({ error: '文章不存在' });
  store.deleteArticle(article.id);
  store.addAudit({ id: randomUUID(), action: 'article.deleted', actor: 'workspace-owner', targetId: article.id, detail: article.title, createdAt: new Date().toISOString() });
  return response.json({ ok: true });
});

// ===== 导出与多平台适配 =====

// 热点趋势：对比最近两次选题研究抓取的热点快照。
app.get('/api/hots/trends', (_request, response) => response.json(hotspotTrends(store)));

// 可导出的多平台目标清单。
app.get('/api/export/platforms', (_request, response) => response.json({ platforms: platformTargets }));

// 粘贴公众号 HTML：渲染内联样式 HTML + 完整性校验结果；不做下载文件，前端复制到剪贴板。
app.get('/api/articles/:id/export/wechat-html', (request, response) => {
  const article = store.getArticle(request.params.id);
  if (!article) return response.status(404).json({ error: '文章不存在' });
  try {
    const result = buildWechatPasteHtml(article);
    store.addAudit({ id: randomUUID(), action: 'article.exported_html', actor: 'workspace-owner', targetId: article.id, detail: article.title, createdAt: new Date().toISOString() });
    return response.json(result);
  } catch (error) {
    // 校验不通过（外链图片等）：200 + ok:false，前端展示校验问题而不是笼统报错。
    const integrity = checkWechatHtmlIntegrity(article);
    return response.json({ ok: false, html: null, integrity, warning: '', error: error.message });
  }
});

// 导出 Markdown 文件下载。
app.get('/api/articles/:id/export/markdown', (request, response) => {
  const article = store.getArticle(request.params.id);
  if (!article) return response.status(404).json({ error: '文章不存在' });
  const markdown = buildMarkdownExport(article);
  const safeTitle = (article.title || '未命名文章').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60);
  response.set('Content-Type', 'text/markdown; charset=utf-8');
  response.set('Content-Disposition', `attachment; filename="${encodeURIComponent(safeTitle)}.md"`);
  store.addAudit({ id: randomUUID(), action: 'article.exported_markdown', actor: 'workspace-owner', targetId: article.id, detail: article.title, createdAt: new Date().toISOString() });
  return response.send(markdown);
});

// 多平台文案适配：只生成可复制的平台文案，不自动发布。
app.get('/api/articles/:id/export/platform', (request, response) => {
  const article = store.getArticle(request.params.id);
  if (!article) return response.status(404).json({ error: '文章不存在' });
  const platform = String(request.query.platform ?? '').trim();
  try {
    const adapted = adaptArticleForPlatform(article, platform);
    store.addAudit({ id: randomUUID(), action: 'article.exported_platform', actor: 'workspace-owner', targetId: article.id, detail: `${adapted.platformName} · ${article.title}`, createdAt: new Date().toISOString() });
    return response.json(adapted);
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});

// 单篇 AI 痕迹检测：编辑器工具栏入口，返回评分与命中明细。
app.post('/api/articles/:id/ai-trace', (request, response) => {
  const stored = store.getArticle(request.params.id);
  if (!stored) return response.status(404).json({ error: '文章不存在' });
  // 允许对未保存的编辑内容即时检测：body 带完整文章字段时优先使用。
  const article = request.body && (request.body.content ?? request.body.title) ? { ...stored, ...request.body } : stored;
  const result = detectAiTraces(article);
  return response.json({ ...result, checks: aiTraceChecks(article) });
});

// 字幕 / 讲稿导入：SRT、WebVTT 或纯文本口述稿 → 文章库草稿。
app.post('/api/import/transcript', (request, response) => {
  try {
    const draft = transcriptToDraft({
      source: request.body?.source,
      title: String(request.body?.title ?? '').slice(0, 64),
      author: '稿序编辑部',
    });
    const fields = normalizeArticleInput({ title: draft.title, digest: draft.digest, content: draft.content, author: draft.author }, { status: '草稿' });
    const article = store.saveArticle({ id: randomUUID(), ...fields, topicId: null, sourceReferences: [], cover: '' });
    store.addAudit({ id: randomUUID(), action: 'article.imported_transcript', actor: 'workspace-owner', targetId: article.id, detail: `${draft.kind === 'subtitle' ? '字幕' : '讲稿'}导入 · ${draft.paragraphCount} 段`, createdAt: new Date().toISOString() });
    logger.info('media', '字幕/讲稿导入', `${draft.kind === 'subtitle' ? '字幕' : '讲稿'} · ${draft.paragraphCount} 段${draft.durationLabel ? ` · ${draft.durationLabel}` : ''}`);
    return response.status(201).json({ article, import: { kind: draft.kind, paragraphCount: draft.paragraphCount, durationLabel: draft.durationLabel } });
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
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

function draftRecords() {
  return store.workflows()
    .filter(workflow => workflow.publication?.draftId)
    .map(workflow => ({
      mediaId: workflow.publication.draftId,
      title: workflow.publication.title ?? store.getArticle(workflow.result?.articleId)?.title ?? workflow.prompt ?? '',
      articleId: workflow.result?.articleId ?? null,
      workflowId: workflow.id,
      createdAt: workflow.publication.createdAt ?? workflow.createdAt,
      status: workflow.publication.status ?? 'unknown',
    }))
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
}

app.get('/api/wechat/drafts', (_request, response) => {
  response.json({ items: draftRecords(), configured: wechatPublisher.configured });
});

app.get('/api/wechat/covers', (_request, response) => {
  response.json({ items: store.getSetting('wechat.covers', []) });
});

app.post('/api/wechat/cover', express.raw({ type: ['image/png', 'image/jpeg'], limit: '8mb' }), async (request, response) => {
  if (!wechatPublisher.configured) return response.status(400).json({ error: '公众号接口未配置；请设置 WECHAT_APP_ID 和 WECHAT_APP_SECRET' });
  if (!Buffer.isBuffer(request.body) || request.body.length === 0) return response.status(400).json({ error: '请上传 PNG 或 JPEG 封面图片' });
  try {
    const uploaded = await wechatPublisher.execute('uploadCover', { buffer: request.body });
    const cover = { mediaId: uploaded.mediaId, url: uploaded.url, name: String(request.query.name ?? '').slice(0, 100), createdAt: new Date().toISOString() };
    const covers = [...store.getSetting('wechat.covers', []).filter(item => item.mediaId !== cover.mediaId), cover].slice(-50);
    store.saveSetting('wechat.covers', covers);
    store.addAudit({ id: randomUUID(), action: 'wechat.cover_uploaded', actor: 'workspace-owner', targetId: cover.mediaId, detail: cover.name, createdAt: cover.createdAt });
    return response.status(201).json({ mediaId: cover.mediaId, url: cover.url, name: cover.name });
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});

app.delete('/api/wechat/drafts/:mediaId', async (request, response) => {
  if (!wechatPublisher.configured) return response.status(400).json({ error: '公众号接口未配置，无法删除草稿；请设置 WECHAT_APP_ID 和 WECHAT_APP_SECRET' });
  const mediaId = String(request.params.mediaId ?? '').trim();
  if (!mediaId) return response.status(400).json({ error: '缺少草稿 media_id' });
  try {
    await wechatPublisher.execute('deleteDraft', { mediaId });
  } catch (error) {
    return response.status(502).json({ error: error.message });
  }
  const now = new Date().toISOString();
  for (const workflow of store.workflows()) {
    if (workflow.publication?.draftId !== mediaId) continue;
    workflow.publication = { ...workflow.publication, status: 'deleted', deletedAt: now };
    store.saveWorkflow(workflow);
    store.addAudit({ id: randomUUID(), action: 'wechat.draft_deleted', actor: 'workspace-owner', targetId: workflow.id, detail: mediaId, createdAt: now });
  }
  return response.json({ ok: true });
});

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
  let patch;
  try {
    patch = normalizeArticlePatch(current, request.body ?? {});
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
  const article = store.saveArticle({ ...current, ...patch });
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
// 任务列表摘要：不含 steps / inputSnapshot / publication 明细，
// 打开任务详情时按 ID 单独读取完整记录。
app.get('/api/tasks/summary', (_request, response) => response.json({
  items: store.workflowSummaries(),
  awaitingApproval: store.workflowSummaries().filter(item => item.status === 'awaiting_approval').length,
}));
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
app.post('/api/tasks/:id/reconcile', async (request, response) => {
  const result = await agent.reconcileTask(request.params.id);
  return response.status(result.httpStatus).json(result.body);
});
app.post('/api/tasks/:id/approval', async (request, response) => {
  const decision = request.body.decision === 'reject' ? 'reject' : 'approve';
  const rawScheduledAt = request.body.scheduledAt;
  // 只有未来的合法时间才进入排期；空值、过去或非法时间保持原有的立即发布行为。
  const scheduledAt = typeof rawScheduledAt === 'string' && rawScheduledAt.trim() ? rawScheduledAt.trim() : '';
  if (decision === 'approve' && scheduledAt) {
    const at = Date.parse(scheduledAt);
    if (!Number.isFinite(at)) return response.status(400).json({ error: '定时发布时间格式无效，请使用 ISO 时间' });
    if (at > Date.now()) {
      // 仅草稿模式没有可调用的发布接口，排期到点也无法发布，直接拒绝而不是排进队列。
      if (resolvePublishMode(store.getSetting('account', {})) === 'draft_only') {
        return response.status(409).json({ error: '当前账号为仅草稿模式，不能设置定时发布；请确认草稿后到公众号后台手动发布。' });
      }
      const workflow = store.getWorkflow(request.params.id);
      if (!workflow || workflow.status !== 'awaiting_approval') return response.status(409).json({ error: '任务当前不在待审批状态' });
      const iso = new Date(at).toISOString();
      workflow.status = 'scheduled';
      workflow.scheduledAt = iso;
      workflow.publication = { ...(workflow.publication ?? {}), status: 'scheduled', scheduledAt: iso };
      workflow.approvals = workflow.approvals ?? [];
      workflow.approvals.push({ id: randomUUID(), decision: 'schedule', actor: 'workspace-owner', at: new Date().toISOString(), scheduledAt: iso });
      workflow.steps.push({ id: randomUUID(), at: new Date().toISOString(), name: '已排期', status: 'waiting', detail: `已排期至 ${iso}，到期后由定时发布服务提交公众号发布。` });
      store.saveWorkflow(workflow);
      store.addAudit({ id: randomUUID(), action: 'publication.scheduled', actor: 'workspace-owner', targetId: workflow.id, detail: iso, createdAt: new Date().toISOString() });
      const saved = store.getWorkflow(workflow.id);
      // 契约要求返回 {workflow}；前端审批回调直接使用整个响应体，因此同时展开任务字段。
      return response.json({ ...saved, workflow: saved });
    }
  }
  try {
    const workflow = await agent.approveTask(request.params.id, decision);
    return response.json(workflow);
  } catch (error) {
    // 带上 errcode 与处置建议：前端直接展示 action，用户知道下一步该做什么。
    return response.status(409).json({ error: error.message, errcode: error.errcode ?? null, action: error.action ?? '' });
  }
});

app.post('/api/tasks/:id/schedule/cancel', (request, response) => {
  const workflow = store.getWorkflow(request.params.id);
  if (!workflow) return response.status(404).json({ error: '任务不存在' });
  if (workflow.status !== 'scheduled') return response.status(400).json({ error: `任务当前状态为「${workflow.status}」，只有已排期的任务可以取消排期` });
  const at = new Date().toISOString();
  const previous = workflow.publication?.scheduledAt ?? workflow.scheduledAt ?? null;
  workflow.status = 'awaiting_approval';
  delete workflow.scheduledAt;
  workflow.publication = { ...(workflow.publication ?? {}), status: 'awaiting_approval' };
  delete workflow.publication.scheduledAt;
  workflow.steps.push({ id: randomUUID(), at, name: '取消排期', status: 'completed', detail: `已取消原定 ${previous ?? '未记录'} 的定时发布，任务回到待审批。` });
  store.saveWorkflow(workflow);
  store.addAudit({ id: randomUUID(), action: 'publication.schedule_cancelled', actor: 'workspace-owner', targetId: workflow.id, detail: previous ?? '', createdAt: at });
  return response.json({ workflow: store.getWorkflow(workflow.id) });
});

app.get('/api/scheduler', (_request, response) => response.json(scheduler.status()));

app.get('/api/plugins', (_request, response) => response.json(plugins.list()));
app.get('/api/plugins/:id/source', (request, response) => {
  const id = String(request.params.id || '');
  const record = listCustomPlugins(store).find(item => item.id === id);
  if (record) {
    const lines = String(record.code || '').split('\n');
    return response.json({
      id: record.id, name: record.name, version: record.version || '1.0.0',
      sourceFile: '本机自定义插件 · SQLite settings', snippetFile: '本机自定义插件 · SQLite settings',
      snippetCode: record.code, snippetStartLine: 1, snippetEndLine: lines.length,
      entryCode: record.code, language: 'javascript', readOnly: false,
      manifest: customPluginManifest(record),
    });
  }
  const plugin = plugins.peek(id);
  if (!plugin) return response.status(404).json({ error: `插件不存在：${id}` });
  return response.json(builtInPluginSource(plugin));
});
app.post('/api/plugins/custom/validate', async (request, response) => {
  try {
    const candidate = normalizeCustomPlugin({ name: '试运行', ...request.body, code: request.body?.code });
    const result = await testCustomPlugin(candidate.code, candidate.capabilities);
    return response.json({ ok: true, ...result });
  } catch (error) { return response.status(400).json({ error: error.message }); }
});
app.post('/api/plugins/custom', async (request, response) => {
  try {
    const record = normalizeCustomPlugin(request.body);
    if (plugins.has(record.id)) return response.status(409).json({ error: `插件已存在：${record.id}` });
    await testCustomPlugin(record.code, record.capabilities);
    saveCustomPlugins(store, [...listCustomPlugins(store), record]);
    plugins.register(createCustomPlugin(record, { logger }));
    store.saveSetting(`plugin:${record.id}`, true);
    store.addAudit({ id: randomUUID(), action: 'plugin.custom_created', actor: 'workspace-owner', targetId: record.id, detail: record.name, createdAt: new Date().toISOString() });
    logger?.info?.('plugin', '自定义插件已保存', `${record.name} · ${record.id}`);
    return response.status(201).json({ plugin: { manifest: customPluginManifest(record), enabled: true }, record });
  } catch (error) { return response.status(400).json({ error: error.message }); }
});
app.put('/api/plugins/custom/:id', async (request, response) => {
  try {
    const id = String(request.params.id || '');
    if (!id.startsWith('custom-')) return response.status(400).json({ error: '内置插件代码只读' });
    const records = listCustomPlugins(store);
    const index = records.findIndex(item => item.id === id);
    if (index < 0) return response.status(404).json({ error: `自定义插件不存在：${id}` });
    const previous = records[index];
    const wasEnabled = plugins.peek(id)?.enabled ?? Boolean(store.getSetting(`plugin:${id}`, true));
    const record = normalizeCustomPlugin({ ...previous, ...request.body, id }, { existingId: id });
    await testCustomPlugin(record.code, record.capabilities);
    const next = records.slice(); next[index] = record; saveCustomPlugins(store, next);
    plugins.unregister(id);
    const plugin = createCustomPlugin(record, { logger });
    plugin.enabled = wasEnabled;
    plugins.register(plugin);
    store.addAudit({ id: randomUUID(), action: 'plugin.custom_updated', actor: 'workspace-owner', targetId: id, detail: record.name, createdAt: new Date().toISOString() });
    return response.json({ plugin: { manifest: customPluginManifest(record), enabled: wasEnabled }, record });
  } catch (error) { return response.status(400).json({ error: error.message }); }
});
app.delete('/api/plugins/custom/:id', (request, response) => {
  const id = String(request.params.id || '');
  if (!id.startsWith('custom-')) return response.status(400).json({ error: '内置插件不可删除' });
  const records = listCustomPlugins(store);
  if (!records.some(item => item.id === id)) return response.status(404).json({ error: `自定义插件不存在：${id}` });
  plugins.unregister(id);
  saveCustomPlugins(store, records.filter(item => item.id !== id));
  store.deleteSetting(`plugin:${id}`);
  store.addAudit({ id: randomUUID(), action: 'plugin.custom_deleted', actor: 'workspace-owner', targetId: id, detail: id, createdAt: new Date().toISOString() });
  return response.json({ ok: true, id });
});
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

app.get('/api/settings/account', (_request, response) => {
  const account = store.getSetting('account', { name: '稿序实验室', type: '服务号' });
  return response.json({
    ...account,
    publishMode: resolvePublishMode(account),
    mode: wechatPublisher.ready ? 'live' : 'developer',
    connected: wechatPublisher.ready,
    credentialConfigured: wechatPublisher.configured,
    coverConfigured: Boolean(wechatPublisher.thumbMediaId),
    publisherReady: wechatPublisher.ready,
    modelConfigured: modelGateway.configured,
  });
});
app.put('/api/settings/account', (request, response) => {
  const current = store.getSetting('account', { name: '稿序实验室', type: '服务号' });
  const flag = (value, fallback) => (value === 0 || value === 1 || value === '0' || value === '1' ? Number(value) : fallback);
  const account = {
    ...current,
    name: String(request.body.name ?? current.name).slice(0, 80),
    type: ['服务号', '订阅号'].includes(request.body.type) ? request.body.type : current.type,
    publishMode: ['auto', 'draft_only'].includes(request.body.publishMode) ? request.body.publishMode : (current.publishMode === 'draft_only' ? 'draft_only' : 'auto'),
    profile: String(request.body.profile ?? '').slice(0, 500),
    needOpenComment: flag(request.body.needOpenComment, current.needOpenComment ?? 0),
    onlyFansCanComment: flag(request.body.onlyFansCanComment, current.onlyFansCanComment ?? 0),
    releaseApprovalRequired: true,
  };
  // 订阅号没有发布接口权限，存下来的模式也归一为仅草稿，避免设置页与实际行为不一致。
  account.publishMode = resolvePublishMode(account);
  store.saveSetting('account', account);
  store.addAudit({ id: randomUUID(), action: 'account.settings_updated', actor: 'workspace-owner', targetId: 'wechat-account', detail: `${account.name} · ${account.type} · ${account.publishMode}`, createdAt: new Date().toISOString() });
  return response.json({ ...account, publishMode: resolvePublishMode(account), mode: wechatPublisher.ready ? 'live' : 'developer', connected: wechatPublisher.ready, credentialConfigured: wechatPublisher.configured, coverConfigured: Boolean(wechatPublisher.thumbMediaId), publisherReady: wechatPublisher.ready, modelConfigured: modelGateway.configured });
});

app.get('/api/audit', (_request, response) => response.json(store.audit().slice(0, 100)));

app.get('/api/settings/hot-platforms', (_request, response) => response.json({
  platforms: hotPlatforms,
  selected: normalizeHotPlatformIds(store.getSetting('hot.platforms', defaultHotPlatformIds)),
  defaults: defaultHotPlatformIds,
}));
app.put('/api/settings/hot-platforms', (request, response) => {
  try {
    const selected = normalizeHotPlatformIds(request.body?.platforms ?? [], { strict: true });
    store.saveSetting('hot.platforms', selected);
    store.addAudit({ id: randomUUID(), action: 'hot.platforms_updated', actor: 'workspace-owner', targetId: 'hot-platforms', detail: selected.join(','), createdAt: new Date().toISOString() });
    return response.json({ platforms: hotPlatforms, selected, defaults: defaultHotPlatformIds });
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});

app.get('/api/settings/rss', (_request, response) => response.json({ feeds: normalizeRssFeeds(store.getSetting('rss.feeds', [])) }));
app.put('/api/settings/rss', (request, response) => {
  try {
    const feeds = normalizeRssFeeds(request.body?.feeds ?? [], { strict: true });
    store.saveSetting('rss.feeds', feeds);
    store.addAudit({ id: randomUUID(), action: 'rss.feeds_updated', actor: 'workspace-owner', targetId: 'rss', detail: `${feeds.length} 个订阅源`, createdAt: new Date().toISOString() });
    return response.json({ feeds });
  } catch (error) {
    return response.status(400).json({ error: error.message });
  }
});

app.get('/api/export', (_request, response) => {
  try {
    const bundle = exportBundle(store);
    response.set('Content-Type', 'application/json; charset=utf-8');
    response.set('Content-Disposition', `attachment; filename="${exportFilename(new Date(bundle.exportedAt))}"`);
    return response.send(JSON.stringify(bundle, null, 2));
  } catch (error) {
    return response.status(500).json({ error: `导出失败：${error.message}` });
  }
});

app.get('/api/backup', (_request, response) => {
  let backup;
  try {
    backup = backupDatabase(store);
  } catch (error) {
    return response.status(500).json({ error: `备份失败：${error.message}` });
  }
  // 临时副本在响应发完之后删除，避免把用户数据留在系统临时目录。
  response.set('Content-Type', 'application/octet-stream');
  response.set('Content-Disposition', `attachment; filename="${backup.filename}"`);
  response.set('Content-Length', String(backup.bytes));
  return response.send(backup.buffer).once('finish', () => { backup.cleanup?.(); }).once('close', () => { backup.cleanup?.(); });
});

app.use(express.static(resolve(here, '../dist')));
app.get('/{*path}', (request, response, next) => {
  if (request.path.startsWith('/api/')) return next();
  return response.sendFile(resolve(here, '../dist/index.html'));
});
app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(500).json({ error: '服务器内部错误' });
});

// A restart cannot resume in-flight tasks, so mark them failed before accepting requests.
recoverInterruptedWorkflows({ store });
app.listen(port, host, () => console.log(`Publisher API listening on http://${host}:${port}`));
// 启动立即 tick 一次：停机期间错过的排期在这里补发。SCHEDULER_DISABLED=1 供测试关闭。
if (process.env.SCHEDULER_DISABLED !== '1') scheduler.start();
