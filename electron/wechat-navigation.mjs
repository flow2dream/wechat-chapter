// Only activate existing read-only navigation controls in the signed-in page.
function navigateWechatCollectionDom({ pageType, attemptedLabels }) {
  const targets = {
    published: ['发表记录', '已发表', '已发表内容', '群发记录', '已群发', '已发送'],
    drafts: ['草稿箱', '草稿列表', '草稿管理'],
    analytics: ['图文分析', '内容分析', '图文数据', '数据分析'],
  };
  const parents = pageType === 'analytics'
    ? ['数据', '数据统计']
    : ['内容管理', '内容与互动', '内容'];
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const controls = [...document.querySelectorAll('a,button,[role="button"],[role="tab"],[role="menuitem"],[class*="menu"]')]
    .filter(visible).filter(element => {
      if (element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
      const href = element.getAttribute('href');
      if (!href || href === '#' || href.startsWith('#')) return true;
      try {
        const url = new URL(href, location.href);
        return url.protocol === 'https:' && url.hostname === 'mp.weixin.qq.com';
      } catch { return false; }
    });
  for (const label of [...(targets[pageType] || targets.published), ...parents]) {
    if (attemptedLabels.includes(label)) continue;
    const control = controls.find(element => (element.innerText || element.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() === label);
    if (!control) continue;
    control.click();
    return { moved: true, label };
  }
  return { moved: false };
}

export function wechatCollectionNavigationScript(pageType, attemptedLabels = []) {
  if (!['published', 'drafts', 'analytics'].includes(pageType)) throw new Error('不支持的公众号采集类型');
  return `(${navigateWechatCollectionDom.toString()})(${JSON.stringify({ pageType, attemptedLabels })})`;
}

export const WECHAT_COLLECTION_PAGE_STATE_SCRIPT = `(() => {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const clean = value => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 200);
  const headings = [...document.querySelectorAll('h1,h2,[role="heading"],[aria-selected="true"],[aria-current="page"],[class*="page_title"],[class*="page-title"],[class*="panel__title"],[class*="tab"] .selected,[class*="menu"] .selected')]
    .filter(visible).map(element => clean(element.innerText)).filter(Boolean).slice(0, 30);
  const tableHeaders = [...document.querySelectorAll('thead th,[role="columnheader"]')]
    .filter(visible).map(element => clean(element.innerText)).filter(Boolean).slice(0, 50);
  return { title: clean(document.title), headings, tableHeaders };
})()`;
