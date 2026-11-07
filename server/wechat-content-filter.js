// Exact interface labels, not keyword matching against article subjects.
const interfaceTitle = /^(?:首页|全部|全部文章|文章|图文|置顶|搜索|编辑|预览|数据统计|数据分析|内容管理|文章管理|互动管理|素材库|账号设置|公众号内容|公众号后台|草稿箱|收起|展开|关闭|删除|复制|更多|查看|已删除|已发表|已群发|已发送|已发布|发布成功|群发成功|草稿|发布失败|审核中|待发布|原创|已修改|关于腾讯|规则中心|腾讯客服|服务协议|侵权投诉|反馈官号|上传日志|阅读人数|阅读次数|点赞人数|分享人数|收藏人数)$/;
export function isWechatArticleTitle(value) {
  const title = String(value ?? '').replace(/\s+/g, ' ').trim();
  return Boolean(title && !interfaceTitle.test(title)
    && !/^(?:copyright\s*©?|版权所有|all rights reserved)/i.test(title)
    && !/^发表了\s*\d+\s*次文章$/.test(title)
    && !/^[\d,.]+\s*万?$/.test(title));
}
