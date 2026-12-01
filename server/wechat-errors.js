// 微信侧常见错误码 → 错误含义 + 用户能直接执行的处置动作。
// message 只说明发生了什么，action 说明下一步做什么；errmsg 原样保留，便于排查。
// 40164 的 action 需要当前出口 IP：优先从微信返回的 errmsg 中提取，取不到时给通用指引。
const errors = {
  '-1': { message: '微信系统繁忙', action: '等待几十秒后重试；连续出现时暂停批量操作。', retryable: true },
  40001: { message: 'AppSecret 错误或 access_token 无效', action: '在设置页核对 AppSecret 与公众号后台是否一致；刚重置过 AppSecret 的需要重新保存。', retryable: true },
  40002: { message: '凭证类型不正确', action: '检查请求使用的 grant_type，当前实现固定为 client_credential。' },
  40003: { message: 'OpenID 不正确', action: '核对调用参数中的 OpenID。' },
  40005: { message: '文件类型不被支持', action: '图片使用 PNG/JPEG，且不超过 10MB。' },
  40007: { message: 'media_id 不正确', action: '重新上传素材获取新的 media_id；草稿被删除后原 media_id 失效。' },
  40009: { message: '图片超过大小限制', action: '压缩到 10MB 以内后重新上传。' },
  40013: { message: 'AppID 不正确', action: '核对设置页填写的 AppID，应以 wx 开头且为 18 位。' },
  40014: { message: 'access_token 不正确', action: '系统会自动刷新 token 后重试；仍失败时检查 AppSecret。', retryable: true },
  40113: { message: '封面/图片文件类型不被微信接受', action: '换一张真实封面图（建议 900×500 的 JPG/PNG，不要用 1×1 占位图），在待审核页重新选定后重试。' },
  40125: { message: 'AppSecret 格式不正确', action: 'AppSecret 为 32 位字母数字组合，重新复制并检查首尾空格。' },
  40155: { message: '正文包含未报备的外部链接', action: '删除正文中的外部域名链接，或先用「从链接导入」转为本地素材。' },
  40164: {
    message: '当前网络 IP 不在公众号 IP 白名单',
    action: ({ ip }) => ip
      ? `把 ${ip} 加入公众号后台「设置与开发 → 基本配置 → IP 白名单」，保存后等 1 分钟再重试；换网络后 IP 会变化，需要重新添加。`
      : '在公众号后台「设置与开发 → 基本配置 → IP 白名单」添加当前网络的公网 IP；换网络后 IP 会变化，需要重新添加。',
  },
  41001: { message: '请求缺少 access_token', action: '系统自动刷新 token 后重试；仍失败时检查凭据配置。', retryable: true },
  42001: { message: 'access_token 已过期', action: '系统自动刷新 token 后重试，无需手动处理。', retryable: true },
  43002: { message: '请求方法不正确', action: '该接口要求 POST，检查调用方式。' },
  44001: { message: '上传的素材为空', action: '检查本地文件是否存在且不为空。' },
  45001: { message: '素材体积超过限制', action: '图片压到 10MB 以内；封面建议 900×500。' },
  45002: { message: '内容长度超过限制', action: '精简正文，公众号正文上限约 20000 字。' },
  45009: { message: '接口调用超过频率限制', action: '微信侧每日调用有上限（token 2000 次、图片素材 500 次、草稿 2000 次），等次日恢复或减少重试。', retryable: true },
  46001: { message: '素材不存在', action: '重新上传素材，或删除本地记录后重建草稿。' },
  47001: { message: '请求内容格式错误', action: '检查正文 HTML 是否完整、JSON 字段类型是否正确。' },
  48001: { message: '公众号未获得该接口权限', action: '订阅号不能调用发布接口。在设置页把发布模式改为「仅生成草稿」，到公众号后台草稿箱手动发布。' },
  61004: { message: 'access_token 无效', action: '系统自动刷新 token 后重试；仍失败时重新保存 AppSecret。', retryable: true },
  88000: { message: '草稿没有发布权限', action: '确认公众号类型支持发布接口；订阅号只能手动发布。' },
  88001: { message: '草稿已发布，不能重复发布', action: '到公众号后台确认是否已发布；重复提交不会产生第二篇。' },
  88002: { message: '草稿已被删除', action: '重新创建草稿后再发布。' },
  88004: { message: '草稿正文内容不合法', action: '移除正文中的 script 标签和未报备的外部链接后重新创建草稿。' },
  88005: { message: '发布需要管理员确认', action: '登录公众号后台完成管理员确认后重试。' },
  88016: { message: '草稿标题超过限制', action: '标题控制在 64 字以内。' },
  88017: { message: '草稿正文超过限制', action: '正文控制在 20000 字以内。' },
  88018: { message: '草稿封面不可用', action: '重新上传 PNG/JPEG 封面（900×500），再创建草稿。' },
  88019: { message: '草稿摘要超过限制', action: '摘要控制在 120 字以内。' },
  88020: { message: '草稿作者超过限制', action: '作者名控制在 8 个字以内。' },
  88022: { message: '草稿原文链接不可用', action: '清空原文链接，或改用已报备的域名。' },
};

const ipv4Pattern = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;

// 把微信返回的 {errcode, errmsg} 翻译成结构化描述；未知错误码原样返回 errmsg。
export function describeWechatError(payload = {}) {
  const rawCode = payload?.errcode;
  const errcode = rawCode === undefined || rawCode === null || rawCode === '' ? null : Number(rawCode);
  const known = errcode !== null && Number.isFinite(errcode) ? errors[errcode] : null;
  const errmsg = String(payload?.errmsg ?? '');
  const ip = errmsg.match(ipv4Pattern)?.[0] ?? '';
  const action = typeof known?.action === 'function' ? known.action({ ip, errmsg }) : (known?.action ?? '');
  return {
    errcode: Number.isFinite(errcode) ? errcode : null,
    message: known?.message ?? errmsg,
    errmsg,
    action,
    retryable: Boolean(known?.retryable),
  };
}

// 抛给上层的错误对象：message 面向人，errcode/action/retryable 供界面和审计使用。
export function createWechatError(payload = {}, { status = 0, fallback = '' } = {}) {
  const info = describeWechatError(payload);
  const meaning = info.message || fallback || `微信公众号接口失败（HTTP ${status}）`;
  const codeTag = info.errcode === null ? '' : `[${info.errcode}] `;
  // 没有错误码时把 HTTP 状态带上；有错误码时消息已经足够具体，不再重复状态。
  const httpNote = info.errcode === null && status ? `（HTTP ${status}）` : '';
  const detail = info.errmsg && info.errmsg !== meaning ? `：${info.errmsg}` : '';
  const error = new Error(`${codeTag}${meaning}${httpNote}${detail}`);
  error.errcode = info.errcode;
  error.action = info.action;
  error.retryable = info.retryable;
  error.errmsg = info.errmsg;
  return error;
}
