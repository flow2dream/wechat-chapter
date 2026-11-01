import { randomUUID } from 'node:crypto';

const sampleBodies = [
  '过去几年里，我们习惯把 AI 当作一个更聪明的搜索框。输入问题，得到答案，任务就结束了。但真正的变化，正在发生在问答之后。\n\n## 从回答问题到推进任务\n\n新的工作方式不再是“问一次、答一次”，而是把目标交给助手，让它收集信息、形成草稿、检查结果，再把需要人判断的部分交回来。人依然负责方向和判断，机器负责重复的整理与执行。\n\n## 自动化需要边界\n\n任务越长，错误就越可能被放大。因此每一步都应该留下输入、结果和依据。涉及外部发布、付款或删除的动作，需要清晰的权限和确认机制。自动化的价值，不是让人退出流程，而是让人把注意力放在真正重要的选择上。\n\n## 从一个小流程开始\n\n可以先挑选一个频繁、规则清楚、失败后容易恢复的流程。记录当前耗时，定义什么叫完成，再逐步把检索、整理和校验交给工具。\n\n当 AI 进入工作流，最重要的问题已经从“它会不会回答”变成“我们能否看清它做了什么，并在关键时刻接过控制权”。',
  '很多团队都想搭建内容知识库，却容易从工具选型开始，最后得到一个没人维护的文件夹。更轻量的办法，是从正在发生的内容工作开始。\n\n## 先收集工作中已经产生的资料\n\n选题来源、采访记录、文章链接、读者问题和数据复盘，本来就散落在日常流程里。先让这些信息能以统一字段进入一个地方，不需要一开始就追求复杂标签体系。\n\n## 让资料连接到内容结果\n\n每篇文章保留选题来源、核心判断、素材引用和发布效果。下次找选题时，不只看到一个标题，也能看见过去讨论过什么、哪些角度已经写过。\n\n## 知识库的价值在复用\n\n如果团队能在几分钟内找到旧资料、避免重复劳动，并从反馈里找到新问题，知识库就已经开始发挥作用。先建立可持续的小闭环，再决定是否需要更强的搜索和自动化能力。',
];

export function createAgentService({ registry, store, modelGateway }) {
  function appendStep(workflow, step) {
    workflow.steps.push({ id: randomUUID(), at: new Date().toISOString(), ...step });
    return store.saveWorkflow(workflow);
  }

  async function createTask(input) {
    const query = String(input.prompt ?? '').trim();
    const topic = input.topicId ? store.getTopic(input.topicId) : null;
    if (!query && !topic) throw new Error('请描述任务，或先选择一个选题');
    const now = new Date().toISOString();
    const workflow = store.saveWorkflow({
      id: randomUUID(), kind: topic ? 'topic_to_draft' : 'content_request', prompt: query || `围绕「${topic.title}」生成公众号文章`,
      topicId: topic?.id ?? null, status: 'created', steps: [], approvals: [], createdAt: now,
      result: null, publication: null,
    });
    appendStep(workflow, { name: '接收任务', status: 'completed', detail: '已创建持久化工作流' });
    workflow.status = 'planning';
    appendStep(workflow, { name: '规划执行步骤', status: 'completed', detail: '检索选题 → 生成文章 → 质量检查 → 创建草稿 → 等待发布审批' });
    workflow.status = 'collecting';
    let selectedTopic = topic;
    if (!selectedTopic) {
      const candidates = store.topics().filter(item => item.status !== '忽略');
      selectedTopic = candidates.find(item => query.toLowerCase().includes(item.category.toLowerCase()) || query.toLowerCase().includes(item.title.toLowerCase().slice(0, 5))) ?? candidates[0];
    }
    const discovery = await registry.invoke('topic-radar', 'discover', { query }, { now: new Date().toISOString(), workflowId: workflow.id, idempotencyKey: randomUUID() });
    appendStep(workflow, { name: '发现并匹配选题', status: 'completed', detail: `已选中「${selectedTopic.title}」`, output: discovery });
    workflow.status = 'drafting';
    const generated = await modelGateway?.generateArticle(selectedTopic, store.getSetting('account')?.profile ?? '');
    const title = generated?.title ?? selectedTopic.title;
    const body = generated?.content ?? sampleBodies[selectedTopic.id.endsWith('2') ? 1 : 0];
    const article = store.saveArticle({
      id: randomUUID(), title, author: '稿序编辑部', digest: generated?.digest ?? selectedTopic.summary,
      content: `# ${title}\n\n${body}`, topicId: selectedTopic.id, status: '待审核', cover: '', sourceReferences: selectedTopic.sources,
    });
    appendStep(workflow, { name: '生成文章初稿', status: 'completed', detail: `已生成约 ${article.content.length} 字初稿 · ${generated?.provider ?? '本地演示生成器'}`, articleId: article.id });
    workflow.status = 'validating';
    const quality = await registry.invoke('content-quality', 'validate', article, { now: new Date().toISOString(), workflowId: workflow.id, idempotencyKey: randomUUID() });
    appendStep(workflow, { name: '执行内容质检', status: 'completed', detail: `${quality.checks.filter(check => check.status === 'passed').length} 项通过，${quality.checks.filter(check => check.status === 'warning').length} 项建议`, output: quality });
    const idem = randomUUID();
    const draft = await registry.invoke('wechat-publisher', 'createDraft', { article }, { now: new Date().toISOString(), workflowId: workflow.id, idempotencyKey: idem });
    workflow.status = 'awaiting_approval';
    workflow.result = { articleId: article.id, topicId: selectedTopic.id, quality };
    workflow.publication = { draftId: draft.draftId, mode: draft.mode, status: 'awaiting_approval', draftIdempotencyKey: idem, publishIdempotencyKey: null };
    appendStep(workflow, { name: '创建公众号草稿', status: 'completed', detail: `已创建草稿 ${draft.draftId}，当前为演示适配器`, output: draft });
    appendStep(workflow, { name: '等待发布审批', status: 'waiting', detail: '正式发布前需由你确认' });
    store.addAudit({ id: randomUUID(), action: 'workflow.created', actor: 'workspace-owner', targetId: workflow.id, detail: workflow.prompt, createdAt: new Date().toISOString() });
    return { workflow: store.getWorkflow(workflow.id), article };
  }

  async function approveTask(id, decision) {
    const workflow = store.getWorkflow(id);
    if (!workflow || workflow.status !== 'awaiting_approval') throw new Error('任务当前不在待审批状态');
    const approval = { id: randomUUID(), decision, actor: 'workspace-owner', at: new Date().toISOString() };
    workflow.approvals.push(approval);
    if (decision === 'reject') {
      workflow.status = 'cancelled';
      workflow.publication.status = 'rejected';
      workflow.steps.push({ id: randomUUID(), at: approval.at, name: '审批未通过', status: 'completed', detail: '文章已退回，未提交正式发布' });
    } else {
      workflow.status = 'publishing';
      workflow.steps.push({ id: randomUUID(), at: approval.at, name: '审批通过', status: 'completed', detail: '审批记录已写入审计日志' });
      workflow.publication.publishIdempotencyKey ??= randomUUID();
      store.saveWorkflow(workflow);
      const idempotencyKey = workflow.publication.publishIdempotencyKey;
      try {
        const result = await registry.invoke('wechat-publisher', 'submitPublish', { articleId: workflow.result.articleId }, { now: approval.at, workflowId: id, idempotencyKey });
        workflow.status = 'reconciling';
        workflow.publication = { ...workflow.publication, publicationId: result.publicationId, status: result.status };
        workflow.steps.push({ id: randomUUID(), at: new Date().toISOString(), name: '提交正式发布', status: 'completed', detail: `平台已受理 ${result.publicationId}（${result.mode}）` });
        const status = await registry.invoke('wechat-publisher', 'queryPublishStatus', { status: 'succeeded', publicationId: result.publicationId }, { now: new Date().toISOString(), workflowId: id, idempotencyKey: randomUUID() });
        workflow.status = status.status === 'succeeded' ? 'succeeded' : 'unknown';
        workflow.publication.status = status.status;
        workflow.steps.push({ id: randomUUID(), at: new Date().toISOString(), name: '核对发布状态', status: workflow.status === 'succeeded' ? 'completed' : 'waiting', detail: workflow.status === 'succeeded' ? '演示发布已完成' : '需要继续查询确认' });
      } catch (error) {
        workflow.status = 'unknown';
        workflow.publication.status = 'unknown';
        workflow.steps.push({ id: randomUUID(), at: new Date().toISOString(), name: '发布结果待确认', status: 'waiting', detail: error.message });
      }
    }
    store.saveWorkflow(workflow);
    store.addAudit({ id: randomUUID(), action: `publication.${decision}`, actor: approval.actor, targetId: id, detail: workflow.publication.status, createdAt: approval.at });
    return workflow;
  }

  return { createTask, approveTask };
}
