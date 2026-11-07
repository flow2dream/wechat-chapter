import {marked} from 'marked';
import sanitizeHtml from 'sanitize-html';
import {getArticleStyle} from './article-styles.js';
export function renderArticle(article,{resolveImage=url=>url}={}) {
 const style=getArticleStyle(article.styleId);let content=String(article.content||'');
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
    if(!/^\/api\/media\/[a-f0-9-]+\/file$/.test(url)&&!/^https:\/\/(?:[a-z0-9-]+\.)*qpic\.cn\//i.test(url))return {tagName:'p',attribs:{},text:'[图片尚未导入素材库]'};
    clean.src=resolveImage(url);clean.alt=attrs.alt||'';if(attrs.title)clean.title=attrs.title;
   }
   if(styles[tag])clean.style=styles[tag];return {tagName:tag,attribs:clean};
  }},
 });
 return `<section style="font-family:${style.id==='story'?'Georgia,serif':'sans-serif'};padding:8px 4px;overflow-wrap:anywhere">${html}</section>`;
}
