// Use only the current signed-in webContents URL. The resulting URL stays in
// the main process: never persist it or return it through IPC/logs.
export function wechatPublishedPageUrl(currentUrl) {
  try {
    const current = new URL(currentUrl);
    if (current.origin !== 'https://mp.weixin.qq.com' || current.username || current.password) return '';
    const token = current.searchParams.get('token');
    if (!/^\d{4,20}$/.test(token || '')) return '';
    const target = new URL('/cgi-bin/appmsgpublish', current.origin);
    target.search = new URLSearchParams({ sub: 'list', begin: '0', count: '10', token, lang: 'zh_CN' }).toString();
    return target.href;
  } catch { return ''; }
}

// Shared by navigation and readiness checks; never inspect session credentials.
function wechatNavigationDom() {
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const view = element.ownerDocument?.defaultView;
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 ||
        rect.left >= (view?.innerWidth ?? Infinity) || rect.top >= (view?.innerHeight ?? Infinity)) return false;
    for (let node = element; node; node = node.parentElement) {
      const style = view ? view.getComputedStyle(node) : getComputedStyle(node);
      if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0' ||
          node.hidden || node.inert || node.getAttribute('aria-hidden') === 'true') return false;
      if (node !== element && /hidden|clip|auto|scroll/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`)) {
        const parent = node.getBoundingClientRect();
        if (rect.right <= parent.left || rect.left >= parent.right || rect.bottom <= parent.top || rect.top >= parent.bottom) return false;
      }
    }
    return true;
  };
  const documents = [document];
  // Only accessible, visible same-origin frames. Cross-origin frames are ignored.
  for (let i = 0; i < documents.length && i < 10; i += 1) {
    for (const frame of documents[i].querySelectorAll('iframe,frame')) {
      try {
        if (visible(frame) && frame.contentDocument && !documents.includes(frame.contentDocument)) documents.push(frame.contentDocument);
      } catch { /* cross-origin */ }
    }
  }
  const query = selector => documents.flatMap(doc => [...doc.querySelectorAll(selector)]).filter(visible);
  return { clean, visible, documents, query };
}

// Only activate existing read-only navigation controls in the signed-in page.
function navigateWechatCollectionDom({ pageType, attemptedLabels }, dom) {
  const targets = {
    published: ['发表记录', '已发表', '已发表内容', '群发记录', '已群发', '已发送'],
    drafts: ['草稿箱', '草稿列表', '草稿管理'],
    analytics: ['图文分析', '内容分析', '图文数据', '数据分析'],
  };
  const parents = pageType === 'analytics'
    ? ['数据', '数据统计']
    : ['内容管理', '内容与互动', '内容'];
  const { clean, query } = dom;
  const safe = element => {
    if (element.disabled || element.getAttribute('aria-disabled') === 'true') return false;
    const href = element.getAttribute('href');
    if (!href || href.startsWith('#') || /^javascript:\s*(?:;|void\(0\);?)?$/i.test(href)) return true;
    try {
      const url = new URL(href, location.href);
      return url.protocol === 'https:' && url.hostname === 'mp.weixin.qq.com';
    } catch { return false; }
  };
  const controls = query('a,button,[role="button"],[role="tab"],[role="menuitem"],[class*="menu"]').filter(safe);
  const labels = element => [element.getAttribute('title'), element.getAttribute('aria-label'), element.innerText].map(clean);
  // A target click can trigger a slow route change. Never close its parent while waiting.
  if (targets[pageType].some(label => attemptedLabels.includes(label))) return { moved: false, stage: 'waiting_for_page' };
  for (const label of [...(targets[pageType] || targets.published), ...parents]) {
    if (attemptedLabels.includes(label)) continue;
    // Containers inherit their child's innerText but may have no click handler.
    // Prefer the actual titled link/span/button over its matching wrapper.
    const score = element => (clean(element.getAttribute('title')) === label ? 4 : 0) +
      (clean(element.getAttribute('aria-label')) === label ? 4 : 0) +
      (element.matches?.('a,button,[role="button"],[role="tab"],[role="menuitem"],.weui-desktop-menu__link') ? 2 : 0);
    const control = controls.filter(element => labels(element).includes(label)).sort((a, b) => score(b) - score(a))[0];
    if (!control) continue;
    if (parents.includes(label)) {
      if (control.getAttribute('aria-expanded') === 'true') continue;
      const folder = control.closest?.('.weui-desktop-menu__item');
      if (folder && !folder.classList.contains('menu-fold')) continue;
    }
    control.click();
    return { moved: true, label };
  }
  const globalLabel = '__expand_global_navigation__';
  if (!attemptedLabels.includes(globalLabel) && !parents.some(label => controls.some(el => labels(el).includes(label)))) {
    const semanticLabels = ['展开菜单', '打开菜单', '展开导航', '打开导航', '菜单', '导航', 'Open menu', 'Toggle navigation'];
    let toggle = controls.find(el => el.getAttribute('aria-expanded') !== 'true' && labels(el).some(label => semanticLabels.includes(label)));
    // Official WeChat common CSS names its compact header icon icon_top_menu.
    // Restrict this fallback to the small top-left control, never a sidebar container.
    toggle ||= query('.icon_top_menu').find(el => {
      const rect = el.getBoundingClientRect();
      return safe(el) && rect.left >= 0 && rect.left < 240 && rect.top >= 0 && rect.top < 160 && rect.width <= 160 && rect.height <= 96;
    });
    if (toggle) {
      toggle.click();
      return { moved: true, label: globalLabel };
    }
  }
  return { moved: false, stage: attemptedLabels.length ? 'waiting_for_menu' : 'menu_not_found' };
}

export function wechatCollectionNavigationScript(pageType, attemptedLabels = []) {
  if (!['published', 'drafts', 'analytics'].includes(pageType)) throw new Error('不支持的公众号采集类型');
  return `(${navigateWechatCollectionDom.toString()})(${JSON.stringify({ pageType, attemptedLabels })}, (${wechatNavigationDom.toString()})())`;
}

function readWechatCollectionPage(dom) {
  const { clean, query } = dom;
  const headings = query('h1,h2,[role="heading"],[aria-selected="true"],[aria-current="page"],[class*="page_title"],[class*="page-title"],[class*="panel__title"],[class*="tab"] .selected,[class*="menu"] .selected,.weui-desktop-menu__link_current')
    .map(element => clean(element.getAttribute('title') || element.innerText)).filter(Boolean).slice(0, 30);
  const tableHeaders = query('thead th,[role="columnheader"]')
    .map(element => clean(element.innerText)).filter(Boolean).slice(0, 50);
  return { title: clean(document.title), headings, tableHeaders };
}

export const WECHAT_COLLECTION_PAGE_STATE_SCRIPT = `(${readWechatCollectionPage.toString()})((${wechatNavigationDom.toString()})())`;
