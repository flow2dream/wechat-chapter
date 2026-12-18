// 页面脚本由 Playwright 注入到公众号后台页面，只读取当前可见 DOM。
// 不包含 token、Cookie 或账号凭据。

import { createWechatMetricParser, metricDefinitions } from '../../src/wechat-metric-names.js';

function extractWechatPage({ inferWechatMetricName, parseWechatCardMetric, isShareArrow }) {
  const visible = element => {
    if (element.closest?.('nav,header,footer,aside,[role="navigation"],[role="menu"],[role="menubar"],[role="contentinfo"],.weui-desktop-menu')) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  const cleanLines = value => String(value || '').split(/\n+/).map(line => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).slice(0, 50);
  // 发表记录的时间在整批图文的外层，内部可能有隐藏表格。只向下传本批时间，
  // 指标仍在各篇卡片内读取，避免同一批次多篇文章的计数串到一起。
  const publicationTimes = new WeakMap();
  const batchSelector = '.publish_hover_content,.weui-desktop-mass__content';
  const articleSelector = 'a[href^="https://mp.weixin.qq.com/s/"],a[href^="https://mp.weixin.qq.com/s?"]';
  const publicationTime = link => {
    const batch = link.closest(batchSelector);
    if (!batch) return '';
    if (!publicationTimes.has(batch)) {
      const times = [...batch.querySelectorAll('.weui-desktop-mass__time')]
        .filter(node => visible(node) && node.closest(batchSelector) === batch);
      publicationTimes.set(batch, times.length === 1 ? clean(times[0].innerText) : '');
    }
    return publicationTimes.get(batch);
  };
  const readLink = link => ({ text: clean(link.innerText), href: link.href,
    publicationTime: link.matches(articleSelector) ? publicationTime(link) : '' });
  const tables = [...document.querySelectorAll('table')].filter(visible).slice(0, 10).map(table => {
    const headers = [...table.querySelectorAll('thead th')].filter(visible).map(cell => clean(cell.innerText));
    const rows = [...table.querySelectorAll('tbody tr')].filter(visible).slice(0, 200).map(row => {
      const cells = [...row.querySelectorAll('th,td')].filter(visible);
      const links = [...row.querySelectorAll('a[href]')].filter(visible).map(readLink);
      return {
        cells: cells.map(cell => clean(cell.innerText)),
        links,
        rowId: clean(row.getAttribute('data-media-id') || row.getAttribute('data-id') || row.id),
      };
    }).filter(row => row.cells.some(Boolean));
    return { headers, rows };
  }).filter(table => table.rows.length);
  const grids = [...document.querySelectorAll('[role="grid"],[role="table"]')].filter(visible).slice(0, 10).map(grid => {
    const headers = [...grid.querySelectorAll('[role="columnheader"]')].filter(visible).map(cell => clean(cell.innerText));
    const rows = [...grid.querySelectorAll('[role="row"]')].filter(row => visible(row) && !row.querySelector('[role="columnheader"]')).slice(0, 200).map(row => {
      const cells = [...row.querySelectorAll('[role="gridcell"],[role="cell"]')].filter(visible);
      const links = [...row.querySelectorAll('a[href]')].filter(visible).map(readLink);
      return { cells: cells.length ? cells.map(cell => clean(cell.innerText)) : clean(row.innerText).split(/\n+/), links, rowId: clean(row.getAttribute('data-id') || row.getAttribute('data-row-key') || row.id) };
    }).filter(row => row.cells.some(Boolean));
    return { headers, rows };
  }).filter(grid => grid.rows.length);
  let pendingShares = false;
  const readMetricHints = card => {
    const nodes = [card, ...card.querySelectorAll('span,div,p,strong,em,[aria-label],[title],[data-stat-name],[data-metric],[data-name],[data-type],[class],svg')].filter(visible);
    const readCounter = element => {
      const text = clean(element.nodeType === Node.TEXT_NODE ? element.textContent : element.innerText);
      if (!text || text.length > 70) return null;
      if (element.childNodes.length > 1 && [...element.childNodes].filter(child =>
        /\d/.test(child.nodeType === Node.TEXT_NODE ? child.textContent : child.innerText)).length > 1) return null;
      return /^([^0-9]*?)[：:\s]*(\d[\d,，.]*(?:\s*[万亿])?\s*[人次个]?)$/.exec(text);
    };
    const readHints = node => {
      const attributes = ['aria-label', 'title', 'data-stat-name', 'data-metric', 'data-name', 'data-type']
        .map(key => node.getAttribute(key)).filter(Boolean);
      const icons = [...node.classList];
      if (node.localName === 'svg') {
        const symbol = node.querySelector('use');
        if (symbol) icons.push((symbol.getAttribute('href') || symbol.getAttribute('xlink:href') || '').split('#').at(-1));
      }
      return { attributes, icons };
    };
    const adjacentCounter = node => {
      let next = node.nextSibling;
      while (next && (next.nodeType === Node.COMMENT_NODE || (next.nodeType === Node.TEXT_NODE && !next.textContent.trim()))) next = next.nextSibling;
      if (!next) return node;
      if (next.nodeType === Node.ELEMENT_NODE) {
        const { attributes, icons } = readHints(next);
        if (!visible(next) || [...attributes, ...icons].some(inferWechatMetricName) || next.matches('i,svg') || next.querySelector('i,svg,[title],[aria-label]')) return null;
      }
      const parts = readCounter(next);
      if (/^\s*[%％]/.test(next.nextSibling?.textContent ?? '')) return null;
      return parts && !parts[1] ? next : node;
    };
    const counters = new Map();
    let hasShareArrow = false;
    for (const node of nodes) {
      if (node.closest('h1,h2,h3,h4')) continue;
      const link = node.closest('a[href]');
      if (link && /^https:\/\/mp\.weixin\.qq\.com\/s[/?]/.test(link.href)) continue;
      const { attributes, icons } = readHints(node);
      const hints = [...attributes, ...icons];
      hasShareArrow ||= hints.some(isShareArrow);
      const standalone = node !== card && !clean(node.innerText) && hints.some(inferWechatMetricName);
      let current = standalone ? adjacentCounter(node) : node;
      if (standalone && current !== node) {
        const preceding = node.previousElementSibling;
        if (preceding && visible(preceding) && /分享|转发/.test(preceding.innerText) && !/\d/.test(preceding.innerText)) attributes.push(clean(preceding.innerText));
      }
      for (let depth = 0; current && depth < 6 && card.contains(current); depth += 1, current = current.parentElement) {
        let parts = readCounter(current);
        if (!parts) continue;
        while (current !== card && current.parentElement !== card) {
          const outer = readCounter(current.parentElement);
          if (!outer || outer[2].replace(/\s*[人次个]$/, '') !== parts[2].replace(/\s*[人次个]$/, '')) break;
          if (outer[1] && !/分享|转发/.test(outer[1]) && !inferWechatMetricName(outer[1])) break;
          current = current.parentElement;
          parts = outer;
        }
        if (parts[1] && !inferWechatMetricName(parts[1])) break;
        const surrounding = current.parentElement !== card && clean(current.parentElement?.innerText);
        if (surrounding && /^[^0-9]*[0-9.,，]+\s*[%％]$/.test(surrounding)) break;
        const counter = counters.get(current) || { attributes: [], icons: [], input: parts[2] };
        if (parts[1]) counter.attributes.push(parts[1]);
        counter.attributes.push(...attributes);
        counter.icons.push(...icons);
        counters.set(current, counter);
        break;
      }
    }
    const found = new Map();
    const arrowPeriods = new Set();
    for (const { attributes, icons, input } of counters.values()) {
      const metric = parseWechatCardMetric(attributes, icons, input, hasShareArrow);
      if (!metric) continue;
      if (metric.arrow) arrowPeriods.add(metric.period);
      found.set(JSON.stringify(metric), metric);
    }
    const metrics = [...found.values()].filter(metric => metric.arrow || !metric.name.startsWith('分享') || !arrowPeriods.has(metric.period))
      .map(({ arrow, ...metric }) => metric);
    if (hasShareArrow && !metrics.some(metric => metric.name.startsWith('分享'))) pendingShares = true;
    return metrics;
  };
  const cards = [...document.querySelectorAll('article,li,[role="listitem"],[class*="list-item"],[class*="item-row"],[class*="content-item"],[class*="published-item"],[class*="draft-item"]')]
    .filter(card => visible(card) && !card.closest('table,[role="grid"],[role="table"]')).slice(0, 500).map(card => {
      const text = cleanLines(card.innerText);
      const links = [...card.querySelectorAll('a[href]')].filter(visible).map(readLink);
      return { headers: [], rows: [{ cells: text, links, metricHints: readMetricHints(card), rowId: clean(card.getAttribute('data-media-id') || card.getAttribute('data-id') || card.id) }] };
    }).filter(card => {
      const row = card.rows[0];
      return row.cells.some(Boolean) && (row.links.some(link => /^https:\/\/mp\.weixin\.qq\.com\/s(?:\/|\?)/.test(link.href)) || row.rowId || row.metricHints.length || /阅读(?:人数|次数)|分享(?:人数|次数)|收藏|点赞|在看/.test(row.cells.join(' ')));
    });
  const dateLike = line => /^(?:今天|昨天|前天|(?:星期|周)[一二三四五六日天])(?:[ ]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?$|^(?:(?:20[0-9]{2})[-/.年])?[0-9]{1,2}[-/.月][0-9]{1,2}日?(?:[ ]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?$/.test(line);
  const statusLike = line => /^(已发表|已群发|已发送|已发布|发布成功|群发成功|草稿|发布失败|审核中|待发布)$/.test(line);
  const dateToken = line => String(line || '').match(/^(?:今天|昨天|前天|(?:星期|周)[一二三四五六日天])(?:[ ]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?$|^(?:20[0-9]{2}[-/.年][0-9]{1,2}[-/.月][0-9]{1,2}日?|[0-9]{1,2}月[0-9]{1,2}日)(?:[ ]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?$/)?.[0] || '';
  const candidateTitle = lines => lines.map(line => line
    .replace(/^(?:今天|昨天|前天|(?:星期|周)[一二三四五六日天])(?:[ ]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?[ ]*/, '')
    .replace(/^(?:(?:20[0-9]{2}[-/.年])?[0-9]{1,2}[-/.月][0-9]{1,2}日?)(?:[ ]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?[ ]*/, '')
    .replace(/^(已发表|已群发|已发送|已发布|草稿)[ ]*/, '')
    .trim()).find(line => line.length >= 2 && line.length <= 200 && !dateLike(line) && !statusLike(line)
      && !/^[0-9][0-9,.]*[ ]*万?$/.test(line) && !/^发表了[ ]*[0-9]+[ ]*次文章$/.test(line)
      && !/^(?:[0-2]?[0-9]):[0-5][0-9](?::[0-5][0-9])?$/.test(line)
      && !/^(全部|文章|图文|置顶|搜索|编辑|预览|数据统计|内容管理|文章管理|互动管理|素材库|已删除|账号设置|公众号内容|公众号后台|关于腾讯|规则中心|腾讯客服|首页|公众号)$/.test(line)
      && !/^(收起|展开|关闭|删除|编辑|复制|预览|更多|查看)$/i.test(line)
      && !/(copyright|all rights reserved|版权所有|关于腾讯|服务协议|规则中心|腾讯客服|侵权投诉|反馈官号|上传日志)/i.test(line)
      ) || '';
  const genericCandidates = [...document.querySelectorAll('div')].filter(visible).slice(0, 2500).map(element => {
    if (element.closest('table,[role="grid"],[role="table"]')) return null;
    if ([...element.querySelectorAll('table,[role="grid"],[role="table"]')].some(visible)) return null;
    const lines = cleanLines(element.innerText);
    if (!lines.length || lines.length > 30) return null;
    const title = candidateTitle(lines);
    const dateLabels = lines.map(dateToken).filter(Boolean);
    if (dateLabels.length > 1) return null;
    const dateLabel = dateLabels[0] || '';
    const hasStatus = lines.some(line => statusLike(line) || line.split(' ').some(statusLike));
    const links = [...element.querySelectorAll('a[href]')].filter(visible).map(readLink);
    const rowId = clean(element.getAttribute('data-media-id') || element.getAttribute('data-id') || element.getAttribute('data-row-key') || element.id);
    const hasArticleLink = links.some(link => {
      try {
        const url = new URL(link.href);
        return url.protocol === 'https:' && url.hostname === 'mp.weixin.qq.com' && (url.pathname === '/s' || url.pathname.startsWith('/s/'));
      } catch { return false; }
    });
    if (!title || (!hasArticleLink && !dateLabel && !hasStatus && !element.hasAttribute('data-media-id'))) return null;
    const metricHints = readMetricHints(element);
    const draftIdentity = element.hasAttribute('data-media-id');
    if (!hasArticleLink && !metricHints.length && !draftIdentity) return null;
    let depth = 0;
    for (let node = element; node && node !== document.body && depth < 100; node = node.parentElement) depth += 1;
    return { element, depth, row: { title, dateLabel, cells: lines, links, rowId, metricHints } };
  }).filter(Boolean);
  const genericByIdentity = new Map();
  const candidateScore = candidate => Math.min(candidate.row.metricHints.length, 10) * 1000 + candidate.depth;
  for (const candidate of genericCandidates) {
    // A list container may contain metrics belonging to several articles.
    if (genericCandidates.some(child => child !== candidate && candidate.element.contains(child.element) && child.row.title !== candidate.row.title)) continue;
    const key = (candidate.row.links.find(link => link.href.startsWith('https://mp.weixin.qq.com/s'))?.href || '') + '|' + candidate.row.title + '|' + candidate.row.dateLabel;
    const current = genericByIdentity.get(key);
    if (!current || candidateScore(candidate) > candidateScore(current)) {
      genericByIdentity.set(key, candidate);
    }
  }
  const genericCards = [...genericByIdentity.values()].map(({ row }) => ({ headers: [], rows: [row] }));
  const roleRows = [...document.querySelectorAll('[role="row"]')].filter(visible).slice(0, 500).map(row => {
    if (row.closest('[role="grid"],[role="table"],table')) return null;
    const cells = [...row.querySelectorAll('[role="gridcell"],[role="cell"]')].filter(visible).map(cell => clean(cell.innerText));
    const links = [...row.querySelectorAll('a[href]')].filter(visible).map(readLink);
    const content = cells.length ? cells : cleanLines(row.innerText);
    return { headers: [], rows: [{ cells: content, links, metricHints: readMetricHints(row), rowId: clean(row.getAttribute('data-id') || row.getAttribute('data-row-key') || row.id) }] };
  }).filter(Boolean).filter(group => {
    const row = group.rows[0];
    return row.cells.some(Boolean) && (row.links.length || row.rowId || row.metricHints.length || /阅读(?:人数|次数)|分享(?:人数|次数)|收藏|点赞|在看/.test(row.cells.join(' ')));
  });
  const headings = [...document.querySelectorAll('h1,h2,[role="heading"]')].filter(visible).map(node => clean(node.innerText)).filter(Boolean).slice(0, 30);
  const bodyText = clean(document.body?.innerText).slice(0, 5000);
  const articleRows = [...cards, ...genericCards, ...roleRows];
  if (articleRows.length && !articleRows.some(group => group.rows[0].metricHints.some(metric => metric.name.startsWith('分享')))) pendingShares = true;
  const pendingPublication = [...document.querySelectorAll('.publish_hover_content a.weui-desktop-mass-appmsg__title')]
    .some(link => visible(link) && !publicationTime(link));
  const pendingCounters = articleRows.some(({ rows: [row] }) => {
    if (!row.links.some(link => link.publicationTime)) return false;
    const names = row.metricHints.map(metric => metric.name);
    return ['阅读', '点赞', '分享'].some(prefix => !names.some(name => name.startsWith(prefix)));
  });
  return { title: clean(document.title), headings, pendingPublication, pendingCounters, url: location.href, capturedAt: new Date().toISOString(), tables: [...tables, ...grids, ...articleRows].slice(0, 500), bodyText, pendingShares };
}

export const WECHAT_EXTRACTOR_SCRIPT = `(${extractWechatPage.toString()})((${createWechatMetricParser.toString()})(${JSON.stringify(metricDefinitions)}))`;

export const WECHAT_LIST_ADVANCE_SCRIPT = "(() => {\n  const visible = element => {\n    const rect = element.getBoundingClientRect();\n    const style = getComputedStyle(element);\n    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';\n  };\n  const clean = value => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 120);\n  const dateLike = text => /(?:今天|昨天|(?:20[0-9]{2}[-/.年])?[0-9]{1,2}[-/.月][0-9]{1,2}日?|[0-9]{1,2}月[0-9]{1,2}日)/.test(text);\n  const statusLike = text => /已发表|已群发|已发送|已发布|草稿|发布成功/.test(text);\n  const titleLike = text => text.length >= 2 && text.length <= 200\n    && !/^(全部|文章|图文|置顶|搜索|编辑|预览|数据统计|内容管理|文章管理|互动管理|素材库|已删除|账号设置|公众号内容|公众号后台|关于腾讯|规则中心|腾讯客服)$/.test(text)\n    && !/^(收起|展开|关闭|删除|编辑|复制|预览|更多|查看)$/i.test(text)\n    && !/版权|copyright|all rights reserved|服务协议|侵权投诉|上传日志|首页/i.test(text);\n  const articleNodes = [...document.querySelectorAll('article,li,[role=\"listitem\"],[class*=\"list-item\"],[class*=\"item-row\"],[class*=\"content-item\"],[class*=\"published-item\"],[class*=\"draft-item\"],div')]\n    .filter(visible).filter(element => {\n      const lines = String(element.innerText || '').split(/\\n+/).map(line => line.replace(/[ \\t]+/g, ' ').trim()).filter(Boolean);\n      if (!lines.length || lines.length > 12) return false;\n      const links = [...element.querySelectorAll('a[href]')];\n      const hasArticleLink = links.some(link => {\n        try { const url = new URL(link.href); return url.protocol === 'https:' && url.hostname === 'mp.weixin.qq.com' && (url.pathname === '/s' || url.pathname.startsWith('/s/')); }\n        catch { return false; }\n      });\n      return lines.some(dateLike) && lines.some(statusLike) && lines.some(titleLike) || hasArticleLink;\n    });\n  const roots = [...new Set([document.scrollingElement, ...articleNodes.flatMap(article => {\n    const parents = [];\n    for (let node = article.parentElement; node && node !== document.body; node = node.parentElement) parents.push(node);\n    return parents;\n  })].filter(Boolean))];\n  const scrollables = roots.filter(element => {\n    if (!visible(element)) return false;\n    return element.clientHeight > 100 && element.scrollHeight > element.clientHeight + 24;\n  }).map(element => {\n    const count = articleNodes.filter(article => element.contains(article)).length;\n    const ratio = Math.min(40, element.scrollHeight / Math.max(1, element.clientHeight));\n    const isDocumentScroller = element === document.scrollingElement || element === document.documentElement || element === document.body;\n    return { element, count, isDocumentScroller, score: count * 100 + ratio - (isDocumentScroller ? 5 : 0) };\n  }).filter(candidate => candidate.count > 0).sort((left, right) => right.score - left.score);\n  const candidate = scrollables[0];\n  if (candidate) {\n    const element = candidate.element;\n    const maxScroll = element.scrollHeight - element.clientHeight;\n    if (element.scrollTop + 12 < maxScroll) {\n      const previous = element.scrollTop;\n      element.scrollTop = Math.min(maxScroll, previous + Math.max(180, Math.floor(element.clientHeight * 0.75)));\n      if (element.scrollTop > previous) return { moved: true, kind: 'scroll', before: previous, after: element.scrollTop, max: maxScroll };\n    }\n    if (candidate.isDocumentScroller && window.scrollY + 12 < document.documentElement.scrollHeight - window.innerHeight) {\n      const previous = window.scrollY;\n      window.scrollBy({ top: Math.max(180, Math.floor(window.innerHeight * 0.75)), behavior: 'instant' });\n      if (window.scrollY > previous) return { moved: true, kind: 'scroll', before: previous, after: window.scrollY, max: document.documentElement.scrollHeight - window.innerHeight };\n    }\n  }\n  const nextPage = [...document.querySelectorAll('button,a,[role=\"button\"]')].filter(visible).find(control => {\n    const className = typeof control.className === 'string' ? control.className : control.className?.baseVal || '';\n    const label = clean(control.getAttribute('aria-label') || control.getAttribute('title') || control.innerText);\n    const isNext = /下一页|下一篇|next page/i.test(label) || (/next/i.test(className) && /(page|pagination|pager)/i.test(className));\n    const disabled = control.disabled || control.getAttribute('aria-disabled') === 'true' || /disabled/i.test(className);\n    return isNext && !disabled;\n  });\n  if (nextPage) {\n    nextPage.click();\n    return { moved: true, kind: 'page' };\n  }\n  return { moved: false, kind: 'end' };\n})()";
