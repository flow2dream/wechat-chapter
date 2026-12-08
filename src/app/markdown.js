import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { resolveApiUrl } from '../lib/api-base.js';

const sanitizeHtml = html => DOMPurify.sanitize(html, {
  ADD_ATTR: ['target'],
  ADD_TAGS: ['img'],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|\/api\/media\/|data:image\/)/i,
});

/** 把稿件 Markdown 收成可安全插入的 HTML。相对素材地址改成线上接口。 */
export function renderMarkdownHtml(markdown) {
  const source = String(markdown || '').trim();
  if (!source) return '';
  let html = '';
  try { html = marked.parse(source, { gfm: true, breaks: true }); }
  catch { return ''; }
  html = String(html).replace(/<input\b([^>]*)>/gi, (match, attrs) => {
    if (!/\btype\s*=\s*["']?checkbox["']?/i.test(attrs)) return match;
    const checked = /\bchecked\b/i.test(attrs);
    return `<span class="md-task-box${checked ? ' is-checked' : ''}" aria-hidden="true"></span>`;
  });
  html = sanitizeHtml(html);
  return html.replace(/(\s(?:src|href)=")(\/[^"]*)(")/g, (_, prefix, path, suffix) => `${prefix}${resolveApiUrl(path)}${suffix}`);
}
