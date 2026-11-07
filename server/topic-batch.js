/**
 * 批量生成写作任务的核心循环。
 *
 * 全部依赖（存取选题、创建任务）由调用方注入，不 import store / agent，
 * 因此可以在单测里直接观察「同时有多少个 createTask 在飞」——
 * 串行性是硬要求（createTask 一调用就占用模型网关），只能靠行为断言守住，
 * 源码文本检查既会误报（注释里出现关键字）也会漏报（并发被搬进辅助函数）。
 *
 * @param {{ids: string[], articleOptions: object, getTopic: (id: string) => object|null, createTask: (input: object) => Promise<any>}} params
 * @returns {Promise<{created: Array<{topicId: string, workflowId: string|null, title: string}>, failed: Array<{topicId: string, reason: string}>}>}
 */
export async function generateBatchTopics({ ids, articleOptions, getTopic, createTask }) {
  const created = [];
  const failed = [];
  // 逐条 await：任何时候最多只有一个 createTask 处于未完成状态。
  for (const id of ids) {
    const topic = getTopic(id);
    if (!topic) { failed.push({ topicId: id, reason: '选题不存在' }); continue; }
    try {
      const result = await createTask({ prompt: `围绕「${topic.title}」生成公众号文章`, topicId: topic.id, articleOptions });
      created.push({ topicId: topic.id, workflowId: result?.workflow?.id ?? result?.id ?? null, title: topic.title });
    } catch (error) {
      failed.push({ topicId: id, reason: error.message || '创建写作任务失败' });
    }
  }
  return { created, failed };
}