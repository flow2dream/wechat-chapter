import {marked} from 'marked';
import sanitizeHtml from 'sanitize-html';
import {getArticleStyle} from './article-styles.js';
export function renderArticle(article,{resolveImage=url=>url,preview=false}={}) {
 const style=getArticleStyle(article.styleId);const previewMode=article.previewMode||'phone';let content=String(article.content||'');
 const heading=content.match(/^#\s+([^\r\n]+)\s*\r?\n+/);if(heading&&heading[1].trim()===article.title?.trim())content=content.slice(heading[0].length);
 const styles={p:`margin:16px 0;line-height:${style.id==='story'?'2.1':'1.9'};font-size:16px;color:#37443c`,h1:'font-size:24px;line-height:1.5;margin:28px 0 18px',h2:`font-size:20px;line-height:1.6;margin:30px 0 16px;color:${style.color};${style.id==='magazine'?'border-bottom:1px solid '+style.color+';padding-bottom:12px':'border-left:4px solid '+style.color+';padding-left:12px'}`,h3:`font-size:17px;line-height:1.7;color:${style.color};margin:22px 0 12px`,blockquote:`margin:20px 0;padding:8px 18px;background:${style.background};border-left:3px solid ${style.color};color:#617467`,strong:`color:${style.color};font-weight:700`,ul:'padding-left:24px;line-height:1.9',ol:'padding-left:24px;line-height:1.9',li:'margin:8px 0;line-height:1.9',table:'border-collapse:collapse;width:100%;font-size:13px;margin:20px 0',th:`border:1px solid #dce4de;padding:10px;background:${style.background};text-align:left`,td:'border:1px solid #dce4de;padding:10px;line-height:1.7',pre:'background:#f3f5f3;padding:16px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px',code:'font-family:monospace;background:#f3f5f3',hr:'border:0;border-top:1px solid #e2e8e3;margin:28px 0',img:'width:100%;height:auto;display:block;margin:24px auto;border-radius:8px',a:`color:${style.color};text-decoration:underline`};
 if(style.id==='story'){styles.h2='font-size:19px;text-align:center;margin:36px 0 22px;color:'+style.color;styles.blockquote='margin:28px 16px;padding:12px 0;border-top:1px solid #dce0d5;border-bottom:1px solid #dce0d5;font-style:italic';}
 if(style.id==='tutorial'){styles.h2+=';background:'+style.background+';padding:12px';styles.li+=';padding:6px 10px;background:'+style.background;}
 if(style.id==='analysis'){styles.blockquote+=';border-top:2px solid '+style.color+';border-left:0';styles.th+=';font-weight:700';}
 if(style.id==='news'){styles.h2+=';border-left:0;border-bottom:2px solid '+style.color+';padding:0 0 10px';}
 if(style.id==='magazine'){styles.h2+=';font-size:24px;letter-spacing:1px';styles.img+=';border-radius:0';styles.p+=';margin:22px 0';}
 const html=sanitizeHtml(marked.parse(content,{gfm:true,breaks:true}),{
  allowedTags:['p','br','h1','h2','h3','h4','strong','em','del','a','code','pre','blockquote','ul','ol','li','table','thead','tbody','tr','th','td','hr','img'],
  allowedAttributes:{'*':['style'],a:['href','rel'],img:['src','alt','title']},allowedSchemes:['http','https'],allowProtocolRelative:false,
  transformTags:{'*':(tag,attrs)=>{
   const clean={};if(tag==='a'){clean.href=attrs.href;clean.rel='noreferrer';}
   if(tag==='img'){
    const url=attrs.src||'';
    if(!/^\/api\/media\/[a-f0-9-]+(?:\/file)?(?:\?.*)?$/i.test(url)&&!/^https:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i.test(url))return {tagName:'p',attribs:{},text:'[图片尚未导入素材库]'};
    clean.src=resolveImage(url);clean.alt=attrs.alt||'';if(attrs.title)clean.title=attrs.title;
   }
   if(styles[tag])clean.style=styles[tag];return {tagName:tag,attribs:clean};
  }},
 });
 // 右侧排版示例：每个样式加一段可辨识的结构化版头；正式发布草稿不加这段装饰。
 const chrome = !preview ? '' : ({
   clean: `<div data-style="clean" style="border-bottom:1px solid ${style.color};padding-bottom:10px;margin-bottom:18px"><span style="font-size:11px;letter-spacing:2px;color:${style.color}">CLEAN READING · 简洁阅读</span><div style="font-size:12px;color:#7b8b80;margin-top:6px">观点与分享 · 轻量标题</div></div>`,
   magazine: `<div data-style="magazine" style="margin-bottom:20px"><div style="height:112px;border-radius:10px;background:linear-gradient(135deg,${style.color},${style.background});position:relative;overflow:hidden"><span style="position:absolute;left:16px;top:14px;color:#fff;font-size:11px;letter-spacing:2px">封面 / 章节大图</span><i style="position:absolute;left:22%;bottom:-26px;width:120px;height:80px;border-radius:50%;background:#ffffff55"></i><i style="position:absolute;right:16%;bottom:-18px;width:90px;height:60px;border-radius:50%;background:#ffffff40"></i></div><div style="text-align:center;font-size:11px;letter-spacing:3px;color:${style.color};margin-top:8px">MAGAZINE · 杂志图文</div></div>`,
   tutorial: `<div data-style="tutorial" style="background:${style.background};border:1px dashed ${style.color};border-radius:10px;padding:12px;margin-bottom:20px"><span style="font-size:11px;letter-spacing:2px;color:${style.color}">TUTORIAL · 实操教程</span><div style="display:flex;gap:6px;margin-top:9px"><span style="font-size:11px;background:${style.color};color:#fff;border-radius:4px;padding:3px 8px">目标</span><span style="font-size:11px;background:#fff;color:${style.color};border-radius:4px;padding:3px 8px">编号步骤</span><span style="font-size:11px;background:#fff;color:${style.color};border-radius:4px;padding:3px 8px">常见问题</span></div></div>`,
   analysis: `<div data-style="analysis" style="border-left:4px solid ${style.color};background:${style.background};padding:12px 14px;margin-bottom:20px"><span style="font-size:11px;letter-spacing:2px;color:${style.color}">ANALYSIS · 深度分析</span><div style="font-size:12px;color:#5c5478;margin-top:6px">结论摘要 → 证据引用 → 对比表格 → 证据边界</div></div>`,
   news: `<div data-style="news" style="margin-bottom:20px"><span style="font-size:11px;color:${style.color};background:${style.background};border-radius:4px;padding:3px 8px">11 / 11 · 资讯解读</span><div style="display:flex;gap:14px;margin-top:12px;border-bottom:2px solid ${style.color};padding-bottom:9px"><span style="font-size:11px;color:${style.color}">● 背景</span><span style="font-size:11px;color:${style.color}">● 变化</span><span style="font-size:11px;color:${style.color}">● 影响</span></div></div>`,
   story: `<div data-style="story" style="text-align:center;margin-bottom:22px"><div style="font-size:11px;letter-spacing:4px;color:${style.color}">STORY · 故事随笔</div><div style="width:52px;height:1px;background:${style.color};margin:9px auto 0"></div></div>`,
 })[style.id] ?? '';
 const paperClass = preview ? `article-paper paper-${style.id} preview-${previewMode}` : '';
 const padding = previewMode === 'plain' ? '8px 4px' : previewMode === 'desktop' ? '32px 42px' : '22px 24px';
 return `<section${preview ? ` class="${paperClass}"` : ''} style="font-family:${style.id==='story'?'Georgia,serif':'sans-serif'};padding:${preview?padding:'8px 4px'};max-width:${previewMode==='desktop'?'760px':'100%'};margin:0 auto;overflow-wrap:anywhere">${previewMode === 'plain' ? '' : chrome}${html}</section>`;
}
