import {validateArticleOptions,generateWithFeatures} from './article-pipeline.js';
import { normalizeCapabilities } from './plugin-context.js';
import { resolvePublishMode } from './publish-mode.js';
import { randomUUID } from 'node:crypto';

const visibleReason = topic => `依据「${topic.title}」的选题摘要和账号定位，采用「${topic.angle}」作为文章切入点，并围绕背景、实践和边界组织正文。`;
const runningWorkflowStatuses = ['planning', 'collecting', 'drafting', 'validating', 'publishing', 'reconciling'];
const reconcilableStatuses = ['publishing', 'reconciling', 'unknown'];
const publishableStatuses = ['awaiting_approval', 'publishing', 'reconciling'];
const interruptNotice = '应用重启，任务已中断，请复制参数重新运行';

// 自动核对退避：3、6、12、24、48 分钟；超过这个次数后留给用户手动重查。
const reconcileDelaysMs = [3, 6, 12, 24, 48].map(minutes => minutes * 60_000);
function nextReconcileAt(attempts, fromIso = new Date().toISOString()) {
  const delay = reconcileDelaysMs[Math.min(Math.max(attempts, 0), reconcileDelaysMs.length - 1)];
  return new Date(Date.parse(fromIso) + delay).toISOString();
}

// A workflow that was mid-run when the process died cannot resume: its in-memory
// continuation is gone. Mark it failed up front so the UI stops showing a live task.
export function recoverInterruptedWorkflows({ store, at = new Date().toISOString() } = {}) {
  const recovered = [];
  for (const workflow of store.workflows()) {
    if (!runningWorkflowStatuses.includes(workflow.status)) continue;
    for (const step of workflow.steps ?? []) {
      if (step.status !== 'running') continue;
      step.status = 'failed';
      step.detail = `${step.detail ?? ''}（失败：${interruptNotice}）`;
      step.updatedAt = at;
    }
    workflow.status = 'failed';
    workflow.steps = workflow.steps ?? [];
    workflow.steps.push({ id: randomUUID(), at, name: '应用重启', status: 'failed', detail: interruptNotice });
    store.saveWorkflow(workflow);
    store.addAudit({
      id: randomUUID(), action: 'workflow.interrupted', actor: 'agent', targetId: workflow.id,
      detail: interruptNotice, createdAt: at,
    });
    recovered.push(workflow.id);
  }
  return recovered;
}

export function createAgentService({ registry, store, modelGateway }) {
  function persistStep(workflow, step) {
    workflow.steps.push({ id: randomUUID(), at: new Date().toISOString(), ...step });
    return store.saveWorkflow(workflow);
  }

  function publishMode() {
    return resolvePublishMode(store.getSetting?.('account', {}) ?? {});
  }

  function updateStep(workflow, stepId, patch) {
    const step = workflow.steps.find(item => item.id === stepId);
    if (step) Object.assign(step, patch, { updatedAt: new Date().toISOString() });
    return store.saveWorkflow(workflow);
  }

  function beginStep(workflow, name, detail, input = null) {
    const step = { id: randomUUID(), at: new Date().toISOString(), name, status: 'running', detail, input };
    workflow.steps.push(step);
    store.saveWorkflow(workflow);
    return step;
  }

  function failWorkflow(id, error) {
    const workflow = store.getWorkflow(id);
    if (!workflow || ['succeeded', 'failed', 'cancelled', 'draft_ready'].includes(workflow.status)) return;
    for (const step of workflow.steps) {
      if (step.status === 'running') {
        step.status = 'failed';
        step.detail = `${step.detail}（失败：${error.message || '执行失败'}）`;
      }
    }
    workflow.status = 'failed';
    persistStep(workflow, { name: '任务失败', status: 'failed', detail: error.message || '执行失败' });
    store.addAudit({ id: randomUUID(), action: 'workflow.failed', actor: 'agent', targetId: id, detail: workflow.steps.at(-1).detail, createdAt: new Date().toISOString() });
  }

  function capabilityPlugins(capability) {
    let plugins = [];
    if (typeof registry?.findByCapability === 'function') {
      plugins = registry.findByCapability(capability) || [];
    } else if (typeof registry?.list === 'function') {
      plugins = (registry.list() || []).filter(item => {
        const caps = normalizeCapabilities(item?.manifest?.capabilities, item?.manifest?.type);
        return item?.enabled !== false && caps.includes(capability);
      });
    } else {
      plugins = [{ manifest: { id: `capability:${capability}`, name: capability, actions: [], capabilities: [capability], order: 0 }, enabled: true }];
    }
    return [...plugins]
      .filter(plugin => plugin?.enabled !== false)
      .sort((a, b) => (a.manifest?.order || 0) - (b.manifest?.order || 0));
  }

  function sanitizeChecks(value) {
    const list = Array.isArray(value?.checks) ? value.checks : Array.isArray(value) ? value : [];
    const statuses = new Set(['passed', 'warning', 'failed']);
    return list.slice(0, 20).map(item => {
      if (!item || typeof item !== 'object' || typeof item.name !== 'string' || !statuses.has(item.status)) return null;
      return {
        name: item.name.trim().slice(0, 60) || '自定义检查',
        status: item.status,
        detail: String(item.detail ?? '').slice(0, 200),
      };
    }).filter(Boolean);
  }

  function publisherPlugin(preferredId = null) {
    if (preferredId) {
      try {
        if (typeof registry?.get === 'function') return registry.get(preferredId);
        if (typeof registry?.peek === 'function') {
          const plugin = registry.peek(preferredId);
          if (plugin) return plugin;
        }
      } catch {}
    }
    const plugins = capabilityPlugins('publish.wechat');
    return plugins.find(plugin => (plugin.manifest?.actions || []).includes('createDraft')) || plugins[0] || {
      manifest: { id: 'capability:publish.wechat', name: 'publish.wechat', actions: ['createDraft', 'submitPublish', 'queryPublishStatus'] },
      enabled: true,
    };
  }

  function publisherId(workflow = null) {
    return workflow?.publication?.pluginId || publisherPlugin().manifest.id;
  }


  async function executeTask(id) {
    const workflow = store.getWorkflow(id);
    if (!workflow) return;
    try {
      const sources = capabilityPlugins('source.discover');
      const analyzers = capabilityPlugins('content.validate');
      const publisher = publisherPlugin();
      const plan = [
        sources[0] ? `匹配选题（${sources[0].manifest.name}）` : '匹配选题',
        '生成文章初稿',
        analyzers.length ? `执行内容质检（${analyzers.map(item => item.manifest.name).join('、')}）` : '执行内容质检',
        `创建公众号草稿（${publisher.manifest.name}）`,
        '等待人工审批',
      ];
      workflow.status = 'planning';
      persistStep(workflow, {
        name: '规划执行步骤', status: 'completed', detail: '本次任务将匹配选题、生成初稿、检查内容并尝试创建公众号草稿。',
        plan,
      });

      workflow.status = 'collecting';
      let selectedTopic = workflow.inputSnapshot.topicId ? store.getTopic(workflow.inputSnapshot.topicId) : null;
      if (!selectedTopic) {
        const candidates = store.topics().filter(item => item.status !== '忽略');
        selectedTopic = candidates.find(item => workflow.prompt.toLowerCase().includes(item.category.toLowerCase()) || workflow.prompt.toLowerCase().includes(item.title.toLowerCase().slice(0, 5))) ?? candidates[0];
        if (!selectedTopic) {
          const [suggestion] = await modelGateway.generateTopics({
            prompt: workflow.prompt,
            profile: workflow.inputSnapshot.accountProfile,
            existingTitles: store.topics().map(item => item.title),
          });
          if (!suggestion) throw new Error('模型没有生成可用选题，请调整任务描述后重试');
          selectedTopic = store.saveTopic({ id: randomUUID(), ...suggestion });
        }
      }
      if (!selectedTopic) throw new Error('没有可用选题');

      const discoveryStep = beginStep(workflow, '匹配选题', '正在将任务与工作区选题库匹配。', { query: workflow.prompt, requestedTopicId: selectedTopic.id });
      let sourceResult = null;
      let lastSourceError = null;
      for (const plugin of sources) {
        try {
          const result = await registry.invoke(plugin.manifest.id, 'discover', { query: workflow.prompt, topic: selectedTopic }, { now: new Date().toISOString(), workflowId: id, idempotencyKey: randomUUID(), model: modelGateway });
          if (Number.isFinite(result?.sourceCount)) { sourceResult = result; break; }
        } catch (error) {
          lastSourceError = error;
        }
      }
      if (!sourceResult) {
        sourceResult = {
          query: workflow.prompt,
          topicId: selectedTopic.id,
          sourceReferences: selectedTopic.sources ?? [],
          sourceCount: selectedTopic.sources?.length ?? 0,
          ...(lastSourceError ? { fallbackReason: String(lastSourceError.message || lastSourceError).slice(0, 200) } : {}),
        };
      }
      updateStep(workflow, discoveryStep.id, {
        status: 'completed', detail: `选中「${selectedTopic.title}」，匹配度 ${selectedTopic.score ?? '未评分'}。`,
        output: { topic: selectedTopic, sourceResult }, reasoningSummary: `任务意图与「${selectedTopic.category}」方向相符；建议角度是：${selectedTopic.angle}`,
      });

      workflow.status = 'drafting';
      const accountProfile = workflow.inputSnapshot.accountProfile ?? '';
      const articleId = randomUUID();
      let article;
      const step = async (name, action) => {
        const record = beginStep(workflow, name, '正在执行文章插件。');
        try {
          const result = await action();
          const output = result?.outline ? result
            : result?.illustrationReport ? {title:result?.title, illustrationReport:result.illustrationReport, illustrationPlan:result.illustrationPlan, webPages:result.webPages, searchPages:result.searchPages, trace:result.trace}
              : {title:result?.title, model:result?.model};
          updateStep(workflow, record.id, {status:'completed', detail:result?.illustrationSummary||'已完成', reasoningSummary:result?.reasoningSummary, output, articleId:article?.id});
          return result;
        } catch(error) { updateStep(workflow,record.id,{status:'failed',detail:error.message}); throw error; }
      };
      await generateWithFeatures({topic:selectedTopic,profile:accountProfile,
        options:{...workflow.inputSnapshot.articleOptions,prompt:workflow.prompt},registry,model:modelGateway,step,
        onDraft:generated=>{
          article=store.saveArticle({...generated,id:articleId,author:'稿序编辑部',topicId:selectedTopic.id,status:'草稿',cover:'',sourceReferences:selectedTopic.sources??[]});
          workflow.result={articleId,topicId:selectedTopic.id,model:generated.model,provider:generated.provider,generator:generated.generator,enhancers:generated.enhancers};
          store.saveWorkflow(workflow);
        }});

      // 配图结果写进任务步骤：没有图片时明确说明原因，避免用户以为生成失败。
      const illustrationStep = beginStep(workflow, '配图检查', '正在核对正文图片。', { articleId: article.id });
      const imageCount = (String(article.content ?? '').match(/!\[[^\]]*\]\(/g) ?? []).length;
      updateStep(workflow, illustrationStep.id, {
        status: 'completed',
        detail: imageCount ? `正文含 ${imageCount} 张配图，已存入本机素材库。` : '本次未生成配图：未启用配图插件，也没有选择图片素材。',
        output: { imageCount, enhancers: (article.enhancers ?? []).map(item => item.id) },
      });

      workflow.status = 'validating';
      const mergedChecks = [];
      if (!analyzers.length) {
        const validationStep = beginStep(workflow, '执行内容质检', '正在检查标题、摘要和正文结构。', { articleId: article.id });
        workflow.result.quality = { checks: [] };
        updateStep(workflow, validationStep.id, { status: 'completed', detail: '0 项通过，0 项建议。', output: { checks: [] } });
      } else {
        for (const [index, plugin] of analyzers.entries()) {
          const stepName = index === 0 ? '执行内容质检' : `内容质检 · ${plugin.manifest.name}`;
          const validationStep = beginStep(workflow, stepName, '正在检查标题、摘要和正文结构。', { articleId: article.id, pluginId: plugin.manifest.id });
          const actions = plugin.manifest.actions || [];
          let raw;
          if (actions.includes('validate') || !actions.length) {
            raw = await registry.invoke(plugin.manifest.id, 'validate', article, { now: new Date().toISOString(), workflowId: id, idempotencyKey: randomUUID(), model: modelGateway });
          } else if (actions.includes('transform')) {
            raw = await registry.invoke(plugin.manifest.id, 'transform', { article, options: workflow.inputSnapshot.articleOptions || {}, topic: selectedTopic }, { now: new Date().toISOString(), workflowId: id, idempotencyKey: randomUUID(), model: modelGateway });
          } else {
            raw = { checks: [] };
          }
          const checks = sanitizeChecks(raw);
          mergedChecks.push(...checks);
          updateStep(workflow, validationStep.id, {
            status: 'completed',
            detail: `${checks.filter(check => check.status === 'passed').length} 项通过，${checks.filter(check => check.status !== 'passed').length} 项建议。`,
            output: { checks },
          });
        }
        workflow.result.quality = { checks: mergedChecks };
      }

      const draftKey = randomUUID();
      const draftStep = beginStep(workflow, '创建公众号草稿', '正在请求微信公众号接口创建草稿。', { articleId: article.id, adapter: publisher.manifest.id });
      try {
        const draft = await registry.invoke(publisher.manifest.id, 'createDraft', { article }, { now: new Date().toISOString(), workflowId: id, idempotencyKey: draftKey, idempotent: true, model: modelGateway });
        if (publishMode() === 'draft_only') {
          // 仅草稿模式：发布接口不参与，草稿创建即为本次任务的终点。
          workflow.status = 'draft_ready';
          workflow.publication = { draftId: draft.draftId, status: 'draft_only', draftIdempotencyKey: draftKey, publishIdempotencyKey: null, pluginId: publisher.manifest.id };
          store.saveArticle({ ...article, status: '待审核' });
          updateStep(workflow, draftStep.id, { status: 'completed', detail: `微信公众号草稿已创建：${draft.draftId}。`, output: draft });
          persistStep(workflow, { name: '仅草稿模式', status: 'completed', detail: '当前账号为仅草稿模式：不调用公众号发布接口。登录公众号后台 → 草稿箱，找到这篇草稿确认后手动发布。' });
          store.addAudit({ id: randomUUID(), action: 'workflow.draft_only', actor: 'agent', targetId: id, detail: `${article.title} · ${draft.draftId}`, createdAt: new Date().toISOString() });
        } else {
          workflow.status = 'awaiting_approval';
          workflow.publication = { draftId: draft.draftId, status: 'awaiting_approval', draftIdempotencyKey: draftKey, publishIdempotencyKey: null, pluginId: publisher.manifest.id };
          store.saveArticle({ ...article, status: '待审核' });
          updateStep(workflow, draftStep.id, { status: 'completed', detail: `微信公众号草稿已创建：${draft.draftId}。`, output: draft });
          persistStep(workflow, { name: '等待发布审批', status: 'waiting', detail: '公众号草稿已创建，正式发布前需要人工确认。' });
          store.addAudit({ id: randomUUID(), action: 'workflow.awaiting_approval', actor: 'agent', targetId: id, detail: article.title, createdAt: new Date().toISOString() });
        }
      } catch (error) {
        workflow.status = 'draft_ready';
        workflow.publication = null;
        updateStep(workflow, draftStep.id, { status: 'waiting', detail: `文章已保存到文章库；公众号草稿未创建：${error.message}` });
        persistStep(workflow, { name: '文章草稿已生成', status: 'completed', detail: '文章已保存到文章库，可继续编辑。公众号接口配置完成后再创建发布草稿。' });
        store.addAudit({ id: randomUUID(), action: 'workflow.draft_ready', actor: 'agent', targetId: id, detail: article.title, createdAt: new Date().toISOString() });
      }
    } catch (error) {
      failWorkflow(id, error);
    }
  }

  async function createTask(input) {
    const query = String(input.prompt ?? '').trim();
    const topic = input.topicId ? store.getTopic(input.topicId) : null;
    if (!query && !topic) throw new Error('请描述任务，或先选择一个选题');
    if (input.topicId && !topic) throw new Error('选题不存在或已被删除');
    const articleOptions = validateArticleOptions(input.articleOptions,registry);
    const now = new Date().toISOString();
    const workflow = store.saveWorkflow({
      id: randomUUID(), kind: topic ? 'topic_to_draft' : 'content_request', prompt: query || `围绕「${topic.title}」生成公众号文章`,
      topicId: topic?.id ?? null, status: 'created', steps: [], approvals: [], createdAt: now,
      inputSnapshot: { articleOptions, prompt: query, topicId: topic?.id ?? null, accountProfile: input.accountProfile ?? store.getSetting('account')?.profile ?? '' },
      replayOf: input.replayOf ?? null, result: null, publication: null,
    });
    persistStep(workflow, { name: '接收任务', status: 'completed', detail: workflow.replayOf ? '已从历史任务复制参数并创建新运行记录。' : '已创建持久化工作流。', input: workflow.inputSnapshot });
    store.addAudit({ id: randomUUID(), action: 'workflow.created', actor: 'workspace-owner', targetId: workflow.id, detail: workflow.prompt, createdAt: now });
    void executeTask(workflow.id);
    return { workflow: store.getWorkflow(workflow.id) };
  }

  async function replayTask(id) {
    const original = store.getWorkflow(id);
    if (!original) throw new Error('任务不存在');
    return createTask({
      prompt: original.inputSnapshot?.prompt ?? original.prompt,
      topicId: original.inputSnapshot?.topicId ?? original.topicId,
      accountProfile: original.inputSnapshot?.accountProfile ?? '',
      articleOptions: original.inputSnapshot?.articleOptions,
      replayOf: original.id,
    });
  }

  // Approval has already been decided when this runs: it never appends an approvals
  // record, so an automated scheduled release cannot fabricate human approval.
  async function publishFlow(workflow, { actor = 'workspace-owner', at = new Date().toISOString(), detailPrefix = '' } = {}) {
    const id = workflow.id;
    // 仅草稿模式不调用发布接口：审批/排期到这里就结束，草稿留在公众号后台由人手动发布。
    if (publishMode() === 'draft_only') {
      workflow.status = 'draft_ready';
      workflow.publication = { ...(workflow.publication ?? {}), status: 'draft_only' };
      persistStep(workflow, { name: '仅草稿模式', status: 'completed', detail: '当前账号为仅草稿模式，没有提交发布。登录公众号后台 → 草稿箱，找到该草稿确认后手动发布。' });
      store.addAudit({ id: randomUUID(), action: 'publication.draft_only', actor, targetId: id, detail: workflow.publication.draftId ?? '', createdAt: at });
      return store.getWorkflow(id);
    }
    workflow.status = 'publishing';
    workflow.publication.publishIdempotencyKey ??= randomUUID();
    store.saveWorkflow(workflow);
    persistStep(workflow, { name: '审批通过', status: 'completed', detail: detailPrefix ? `${detailPrefix}，正在提交发布动作。` : '审批决定已记录，正在提交发布动作。' });
    const idempotencyKey = workflow.publication.publishIdempotencyKey;
    const publishStep = beginStep(workflow, '提交正式发布', '正在调用微信公众号接口。', { draftId: workflow.publication.draftId, idempotencyKey });
    try {
      const channelId = publisherId(workflow);
      const result = await registry.invoke(channelId, 'submitPublish', { draftId: workflow.publication.draftId }, { now: at, workflowId: id, idempotencyKey, idempotent: true, model: modelGateway });
      workflow.status = 'reconciling';
      workflow.publication = { ...workflow.publication, publicationId: result.publicationId, status: result.status, pluginId: channelId };
      updateStep(workflow, publishStep.id, { status: 'completed', detail: `微信公众号已受理 ${result.publicationId}。`, output: result });
      const status = await registry.invoke(channelId, 'queryPublishStatus', { publicationId: result.publicationId }, { now: new Date().toISOString(), workflowId: id, idempotencyKey: randomUUID(), model: modelGateway });
      workflow.status = status.status === 'succeeded' ? 'succeeded' : 'unknown';
      workflow.publication.status = status.status;
      if (workflow.status === 'unknown') {
        // 提交已受理但结果未定：安排自动核对，第一次在 3 分钟后。
        workflow.publication.reconcileAttempts = 0;
        workflow.publication.nextReconcileAt = nextReconcileAt(0);
      }
      if (workflow.status === 'succeeded' && workflow.result?.articleId) {
        const article = store.getArticle(workflow.result.articleId);
        if (article) store.saveArticle({ ...article, status: '已发布' });
      }
      persistStep(workflow, { name: '核对发布状态', status: workflow.status === 'succeeded' ? 'completed' : 'waiting', detail: workflow.status === 'succeeded' ? '微信公众号状态查询确认发布完成。' : '发布结果还不能确定，已安排自动核对。', output: status });
    } catch (error) {
      if (Number.isFinite(Number(error?.errcode))) {
        // 微信返回明确错误码＝请求没有被受理：可以安全地标失败，不需要自动核对。
        workflow.status = 'failed';
        workflow.publication = {
          ...(workflow.publication ?? {}),
          status: 'failed',
          lastError: { errcode: Number(error.errcode), message: error.message, action: error.action ?? '' },
        };
        updateStep(workflow, publishStep.id, { status: 'failed', detail: `公众号拒绝了发布请求：${error.message}${error.action ? `；${error.action}` : ''}` });
        persistStep(workflow, { name: '发布被拒绝', status: 'failed', detail: error.action || '公众号返回明确错误，处理后重新发布。' });
      } else {
        workflow.status = 'unknown';
        workflow.publication.status = 'unknown';
        updateStep(workflow, publishStep.id, { status: 'waiting', detail: `提交结果不确定：${error.message}。请先查询状态，避免重复发布。` });
        persistStep(workflow, { name: '发布结果待确认', status: 'waiting', detail: '微信公众号未返回确定结果；当前不会自动重复提交。' });
        // 提交失败但结果未知：只要有 publicationId 就安排自动核对（只查不重发）。
        if (workflow.publication?.publicationId) {
          workflow.publication.reconcileAttempts = 0;
          workflow.publication.nextReconcileAt = nextReconcileAt(0);
        }
      }
    }
    store.saveWorkflow(workflow);
    store.addAudit({ id: randomUUID(), action: 'publication.approve', actor, targetId: id, detail: detailPrefix ? `${detailPrefix}：${workflow.publication.status}` : workflow.publication.status, createdAt: at });
    return store.getWorkflow(id);
  }

  async function approveTask(id, decision) {
    const workflow = store.getWorkflow(id);
    if (!workflow || workflow.status !== 'awaiting_approval') throw new Error('任务当前不在待审批状态');
    const approval = { id: randomUUID(), decision, actor: 'workspace-owner', at: new Date().toISOString() };
    workflow.approvals.push(approval);
    if (decision === 'reject') {
      workflow.status = 'cancelled';
      workflow.publication.status = 'rejected';
      if (workflow.result?.articleId) {
        const article = store.getArticle(workflow.result.articleId);
        if (article) store.saveArticle({ ...article, status: '退回修改' });
      }
      persistStep(workflow, { name: '审批未通过', status: 'completed', detail: '文章已退回，未提交正式发布。' });
      store.saveWorkflow(workflow);
      store.addAudit({ id: randomUUID(), action: 'publication.reject', actor: approval.actor, targetId: id, detail: workflow.publication.status, createdAt: approval.at });
      return store.getWorkflow(id);
    }
    return publishFlow(workflow, { actor: approval.actor, at: approval.at });
  }

  // Scheduled release entry point: the scheduler already waited for the due time, so this
  // must not record a human approval or grow workflow.approvals on every retry.
  async function publishApproved(id) {
    const workflow = store.getWorkflow(id);
    if (!workflow) throw new Error('任务不存在');
    if (!publishableStatuses.includes(workflow.status)) throw new Error(`任务当前状态为「${workflow.status}」，只有待审批、发布中或核对中的任务可以执行排期发布`);
    if (!workflow.publication?.draftId) throw new Error('任务没有可发布的公众号草稿');
    return publishFlow(workflow, { actor: 'scheduler', detailPrefix: '排期自动发布' });
  }

  // actor：手动核对为 workspace-owner，调度器自动核对为 scheduler；审计里可区分。
  async function reconcileTask(id, { actor = 'workspace-owner' } = {}) {
    const workflow = store.getWorkflow(id);
    if (!workflow) return { httpStatus: 404, body: { error: '任务不存在' } };
    if (!reconcilableStatuses.includes(workflow.status)) {
      return { httpStatus: 400, body: { error: `任务当前状态为「${workflow.status}」，只有发布中、核对中或发布结果未知的任务可以核对发布状态` } };
    }
    const publication = workflow.publication ?? null;
    if (!publication?.publicationId) {
      if (publication?.draftId) {
        // The draft still exists in WeChat; re-submitting automatically could publish twice.
        workflow.reconcileHint = {
          message: '草稿仍在，可人工重新提交发布',
          draftId: publication.draftId,
          at: new Date().toISOString(),
        };
        store.saveWorkflow(workflow);
        return { httpStatus: 409, body: { error: '草稿仍在，可人工重新提交发布', workflow: store.getWorkflow(id) } };
      }
      return { httpStatus: 400, body: { error: `任务当前状态为「${workflow.status}」，但没有可核对的发布记录` } };
    }
    const at = new Date().toISOString();
    let status;
    try {
      status = await registry.invoke(publisherId(workflow), 'queryPublishStatus', { publicationId: publication.publicationId }, { now: at, workflowId: id, idempotencyKey: randomUUID(), model: modelGateway });
    } catch (error) {
      workflow.status = 'unknown';
      workflow.publication = { ...publication, status: 'unknown', checkedAt: at };
      applyReconcileBackoff(workflow, at);
      store.saveWorkflow(workflow);
      persistStep(workflow, { name: '核对发布状态', status: 'waiting', detail: `公众号状态查询失败：${error.message}；当前不会自动重复提交。` });
      store.addAudit({ id: randomUUID(), action: 'publication.reconciled', actor, targetId: id, detail: `查询失败：${error.message}`, createdAt: at });
      return { httpStatus: 502, body: { error: `查询发布状态失败：${error.message}`, workflow: store.getWorkflow(id) } };
    }
    const nextStatus = status.status === 'succeeded' || status.status === 'failed' ? status.status : 'unknown';
    workflow.status = nextStatus;
    workflow.publication = { ...publication, status: status.status, checkedAt: at };
    delete workflow.reconcileHint;
    if (nextStatus === 'unknown') applyReconcileBackoff(workflow, at);
    else {
      // 结果落定：清掉自动核对安排。
      delete workflow.publication.nextReconcileAt;
      delete workflow.publication.reconcileAttempts;
    }
    persistStep(workflow, {
      name: '核对发布状态',
      status: nextStatus === 'succeeded' ? 'completed' : nextStatus === 'failed' ? 'failed' : 'waiting',
      detail: nextStatus === 'succeeded' ? '公众号状态查询确认发布完成。' : nextStatus === 'failed' ? `公众号确认发布失败：${status.failReason ?? '未返回原因'}。` : '发布结果仍不能确定，可稍后再次核对。',
      output: status,
    });
    if (nextStatus === 'succeeded' && workflow.result?.articleId) {
      const article = store.getArticle(workflow.result.articleId);
      if (article && article.status !== '已发布') store.saveArticle({ ...article, status: '已发布' });
    }
    store.saveWorkflow(workflow);
    store.addAudit({ id: randomUUID(), action: 'publication.reconciled', actor, targetId: id, detail: status.status, createdAt: at });
    return { httpStatus: 200, body: { workflow: store.getWorkflow(id) } };
  }

  // 查询失败或仍无定论时推进退避；超过尝试上限后停掉自动核对，留一句明确说明。
  function applyReconcileBackoff(workflow, at) {
    const attempts = Number(workflow.publication?.reconcileAttempts ?? 0) + 1;
    if (attempts > reconcileDelaysMs.length) {
      delete workflow.publication.nextReconcileAt;
      workflow.publication.reconcileAttempts = attempts;
      workflow.publication.autoReconcileStopped = true;
      persistStep(workflow, {
        name: '自动核对已停止',
        status: 'waiting',
        detail: `已自动核对 ${reconcileDelaysMs.length} 次仍未确认发布结果，不再自动查询。请在任务页点「重新查询发布状态」人工核对。`,
      });
      return;
    }
    workflow.publication.reconcileAttempts = attempts;
    workflow.publication.nextReconcileAt = nextReconcileAt(attempts, at);
  }

  return { createTask, approveTask, replayTask, reconcileTask, publishApproved };
}
