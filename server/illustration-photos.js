import { createHash } from 'node:crypto';
import { importMediaFromUrl } from './article-media.js';

/**
 * 真实照片兜底：Bing 中文结果经常返回水印素材站、教程封面或完全跑偏的图，
 * 热点页又可能是脚本壳。这里使用已逐张目检的 Unsplash 实拍照片，按文章主题分类。
 */

const photoGroups = {
  shopping: {
    label: '家庭采购 / 家居 / 购物',
    ids: [
      'photo-1556742049-0cfed4f6a45d', // 桌面支付、两人查看手机与卡
      'photo-1542838132-92c53300491e', // 生鲜蔬果货架
      'photo-1555529669-e69e7aa0ba9a', // 购物袋
      'photo-1600585154340-be6161a56a0c', // 住宅外观
      'photo-1484154218962-a197022b5858', // 厨房
      'photo-1511895426328-dc8714191300', // 家庭剪影
      'photo-1556911220-bff31c812dba', // 家庭厨房台面
    ],
  },
  technology: {
    label: 'AI / 工具 / 软件界面',
    ids: [
      'photo-1516321318423-f06f85e504b3', // 手指指向笔记本屏幕
      'photo-1518770660439-4636190af475', // 电路板
      'photo-1485827404703-89b55fcc595e', // 机器人
      'photo-1498050108023-c5249f4df085', // 笔记本上的代码
      'photo-1551288049-bebda4e38f71', // 数据仪表盘
      'photo-1487058792275-0ad4aaf24ca7', // 屏幕代码
    ],
  },
  workplace: {
    label: '团队协作 / 工作流程',
    ids: [
      'photo-1556761175-b413da4baf72', // 开放式办公室讨论
      'photo-1522071820081-009f0129c71c', // 团队围桌使用笔记本
      'photo-1516321318423-f06f85e504b3',
      'photo-1498050108023-c5249f4df085',
    ],
  },
  general: {
    label: '真实场景',
    ids: [
      'photo-1523275335684-37898b6baf30', // 智能手表产品实拍
      'photo-1505740420928-5e560c06d30e', // 耳机产品实拍
      'photo-1556742049-0cfed4f6a45d',
      'photo-1511895426328-dc8714191300',
    ],
  },
};

function photoKey(id) { return `url:images.unsplash.com/${id}`; }

export function photoGroupFor(text = '') {
  const value = String(text || '');
  if (/采购|购物|家居|家庭|清单|订单|商品|购物车|比价|装修|厨房|外卖|食材|超市/.test(value)) return 'shopping';
  if (/协作|团队|工作|流程|办公|会议|清单|检查表|落地/.test(value)) return 'workplace';
  if (/DeepSeek|OpenClaw|Harness|MCP|Agent|API|模型|工具|调用|评测|代码|数据|界面|软件|算法|机器人|屏幕/.test(value)) return 'technology';
  return 'general';
}

/** 按主题选一张没有用过的真实照片；下载仍经过 HTTPS/8MB/PNG-JPEG 校验。 */
export async function findRealPhoto({ query = '', brief = '', title = '', usedKeys = new Set(), fetchImpl = fetch, importImpl = importMediaFromUrl, onTrace = null } = {}) {
  if (process.env.ILLUSTRATION_REAL_PHOTO_DISABLED === '1') return null;
  const theme = `${query} ${brief} ${title}`;
  const groupName = photoGroupFor(theme);
  const group = photoGroups[groupName];
  const hash = createHash('sha256').update(`${theme}|${usedKeys.size}`).digest();
  const start = hash[0] % group.ids.length;
  const ordered = [...group.ids.slice(start), ...group.ids.slice(0, start)];
  for (const id of ordered) {
    const key = photoKey(id);
    if (usedKeys.has(key)) continue;
    const url = `https://images.unsplash.com/${id}?w=960&h=540&fit=crop&auto=format&q=85`;
    try {
      const item = await importImpl(url, {
        name: '真实配图',
        caption: `真实照片：${String(query || group.label).slice(0, 80)}`,
        source: `Unsplash 实拍照片 · ${group.label} · 发布前请核实授权`,
        fetchImpl, timeoutMs: 12_000,
      });
      onTrace?.({ type: 'catalog-selected', page: 'https://unsplash.com/', pageHost: 'unsplash.com', imageUrl: url, title: group.label, reason: '主题匹配的真实实拍照片' });
      return {
        ...item,
        illustrationKey: key,
        illustrationOrigin: 'photo-catalog',
        illustrationRelevance: 0.7,
        illustrationQuery: String(query || ''),
        illustrationPage: 'https://unsplash.com/',
        illustrationPageHost: 'unsplash.com',
        illustrationImageUrl: url,
        illustrationModelReason: '主题匹配的真实实拍照片',
        illustrationKind: 'photo',
        illustrationLabel: group.label,
      };
    } catch (error) {
      onTrace?.({ type: 'catalog-failed', page: 'https://unsplash.com/', pageHost: 'unsplash.com', imageUrl: url, reason: error?.message || '真实照片下载失败' });
    }
  }
  return null;
}
