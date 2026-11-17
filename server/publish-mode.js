// 发布模式：auto 走完整发布链路；draft_only 只创建草稿，由人到公众号后台手动发布。
// 订阅号没有发布接口权限（48001），无论设置里存的是什么，一律按 draft_only 处理。
export function resolvePublishMode(account = {}) {
  if (account?.type === '订阅号') return 'draft_only';
  return account?.publishMode === 'draft_only' ? 'draft_only' : 'auto';
}
