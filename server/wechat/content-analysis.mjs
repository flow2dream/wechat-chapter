import { shanghaiDay, validDay } from '../../src/wechat-range.js';
import { parseWechatMetric } from '../../src/wechat-metric-names.js';

const normalize = text => String(text ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
const key = (title, day) => JSON.stringify([normalize(title), day]);

// 内容分析没有原文链接。只补充当天唯一、能回到已保存原文的文章，绝不新建一篇同名文章。
export function matchAnalysisRows(rows, articles) {
  const index = new Map();
  const duplicates = new Set();
  for (const article of articles) {
    if (article.accountId !== 'wechat-account' || article.pageType !== 'published' || !article.publishedAt) continue;
    const id = key(article.title, shanghaiDay(article.publishedAt));
    index.set(id, index.has(id) ? null : article);
  }
  const matches = new Map();
  for (const row of rows) {
    const id = key(row.title, row.day);
    if (matches.has(id)) duplicates.add(id);
    if (index.get(id)?.url) matches.set(id, { row, article: index.get(id) });
  }
  for (const id of duplicates) matches.delete(id);
  return [...matches.values()];
}

export function detailMetrics(detail, row, measuredAt) {
  if (!validDay(detail.through) || detail.through < row.day || detail.through > shanghaiDay(measuredAt)
      || !detail.titles.some(title => normalize(title) === normalize(row.title))) return [];
  const metrics = [];
  for (const [label, name] of [['阅读', '阅读人数'], ['收藏', '收藏人数']]) {
    const values = detail.lines.filter(line => line.startsWith(label + ' ')).map(line => line.slice(label.length + 1));
    if (values.length !== 1 || !values[0].endsWith('人')) continue;
    const metric = parseWechatMetric(name, values[0]);
    if (metric) metrics.push({ ...metric, period: 'post30d:' + detail.through, measuredAt });
  }
  return metrics;
}

// 仅打开后台当前列出的单篇「详情」，不把流量分析榜的区间值、占比或全号合计当作累计值。
export async function readContentAnalysis(page, articles) {
  const selector = '.table-td__title:visible';
  await page.locator(selector).first().waitFor({ state: 'visible', timeout: 8000 });
  const rows = await page.locator(selector).evaluateAll(nodes => nodes.slice(0, 10).map((node, index) => {
    const cell = node.closest('td');
    const date = cell?.querySelector('.table-td__post_ds')?.innerText?.match(/发表时间[：:]\s*(\d{4}\/\d{2}\/\d{2})/);
    return { title: node.innerText.trim(), day: date?.[1].replaceAll('/', '-'), index };
  }));
  const matches = matchAnalysisRows(rows, articles);
  const items = [];
  for (const { row, article } of matches) {
    const title = page.locator(selector).nth(row.index);
    if (normalize(await title.innerText()) !== normalize(row.title)) break;
    const action = title.locator('xpath=ancestor::tr[1]').locator('a.operate_link').filter({ hasText: /^详情$/ });
    if (await action.count() !== 1 || new URL(page.url()).origin !== 'https://mp.weixin.qq.com') continue;
    const href = await action.getAttribute('href');
    if (href && !/^javascript:\s*(?:;|void\(0\);?)?$/i.test(href)
      && new URL(href, page.url()).origin !== 'https://mp.weixin.qq.com') continue;
    let popup;
    try {
      const opened = page.waitForEvent('popup', { timeout: 5000 }).catch(() => null);
      await action.click({ timeout: 3500 });
      popup = await opened;
      if (!popup) break;
      await popup.locator('.bottom_data_tips').first().waitFor({ state: 'visible', timeout: 6000 });
      if (new URL(popup.url()).origin !== 'https://mp.weixin.qq.com') break;
      const detail = await popup.evaluate(() => {
        const text = document.body.innerText;
        const date = text.match(/仅统计发表后\s*30\s*天内的数据\s*页面数据更新至\s*(\d{4}\/\d{2}\/\d{2})/);
        return { through: date?.[1].replaceAll('/', '-'), titles: text.split(/\n/).filter(t => t.length <= 200).slice(0, 45),
          lines: [...document.querySelectorAll('.bottom_data_tips, .data_list')].filter(e => e.getBoundingClientRect().width)
            .map(e => e.innerText.trim().replace(/\s+/g, ' ')).filter(line => /^(阅读|收藏) /.test(line)) };
      });
      const metrics = detailMetrics(detail, row, new Date().toISOString());
      if (metrics.length) items.push({ title: article.title, publishedAt: article.publishedAt, url: article.url, metrics });
    } catch { break; } finally { await popup?.close().catch(() => {}); }
  }
  if (!items.length) throw new Error('没有可核实的单篇分析数据，请先采集已发表文章或导入公众号报表。');
  return { sourceUrl: 'https://mp.weixin.qq.com/misc/appmsganalysis', sourcePageTitle: '单篇内容分析',
    accountId: 'wechat-account', pageType: 'analytics', capturedAt: new Date().toISOString(), items,
    analysisTotal: rows.length, pageCount: 1 };
}
