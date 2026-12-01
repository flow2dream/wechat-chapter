import {mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync,unlinkSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const root=()=>resolve(process.env.DATA_DIR||'data','article-media');
const mediaIdPattern=/^[a-f0-9-]{36}$/;
export function saveMedia(buffer,{name='图片',caption='',source='用户上传'}={}) {
 if(!Buffer.isBuffer(buffer)||buffer.length>8*1024*1024||buffer.length<12)throw new Error('图片须为 8MB 以内的 PNG/JPEG');
 const png=buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));const jpeg=buffer[0]===255&&buffer[1]===216&&buffer[2]===255;
 if(!png&&!jpeg)throw new Error('仅接受 PNG/JPEG 图片文件');
 const id=randomUUID(),mime=png?'image/png':'image/jpeg';mkdirSync(root(),{recursive:true});
 const item={id,name:String(name).slice(0,100),caption:String(caption).slice(0,300),source:String(source).slice(0,300),mime,size:buffer.length,url:`/api/media/${id}/file`,createdAt:new Date().toISOString()};
 writeFileSync(resolve(root(),id),buffer);writeFileSync(resolve(root(),id+'.json'),JSON.stringify(item));return item;
}
export function getMedia(id) {if(!mediaIdPattern.test(id))throw new Error('素材 ID 无效');return JSON.parse(readFileSync(resolve(root(),id+'.json'),'utf8'));}
export function readMedia(id){const item=getMedia(id);return {...item,buffer:readFileSync(resolve(root(),id))};}
export function listMedia(){if(!existsSync(root()))return [];return readdirSync(root()).filter(name=>name.endsWith('.json')).map(name=>JSON.parse(readFileSync(resolve(root(),name),'utf8'))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
export function deleteMedia(id){
 if(!mediaIdPattern.test(String(id??'')))throw new Error('素材 ID 无效');
 const meta=resolve(root(),`${id}.json`);
 const file=resolve(root(),id);
 if(!existsSync(meta)&&!existsSync(file))throw new Error('素材不存在');
 const item=existsSync(meta)?JSON.parse(readFileSync(meta,'utf8')):{id};
 if(existsSync(file))unlinkSync(file);
 if(existsSync(meta))unlinkSync(meta);
 return item;
}
/** 只改元数据：名称与图注；不重写图片二进制。 */
export function updateMedia(id,{name,caption}={}){
 if(!mediaIdPattern.test(String(id??'')))throw new Error('素材 ID 无效');
 const meta=resolve(root(),`${id}.json`);
 if(!existsSync(meta))throw new Error('素材不存在');
 const item=JSON.parse(readFileSync(meta,'utf8'));
 const next={
  ...item,
  name:name===undefined?item.name:String(name).slice(0,100),
  caption:caption===undefined?item.caption:String(caption).slice(0,300),
  updatedAt:new Date().toISOString(),
 };
 writeFileSync(meta,JSON.stringify(next));
 return next;
}
/** 从封面引用或正文路径里抽出本机素材 ID。 */
export function extractLocalMediaId(value=''){
 const text=String(value??'').trim();
 if(mediaIdPattern.test(text))return text;
 const match=text.match(/\/api\/media\/([a-f0-9-]{36})(?:\/file)?(?:\?.*)?$/i);
 return match?.[1]||'';
}
export function mediaMarkdown(item){const caption=(item.caption||item.name).replace(/[\[\]\\\r\n]/g,' ');return `![${caption}](${item.url})\n\n*${caption}${item.source?' · '+item.source.replace(/[\[\]\\\r\n]/g,' '):''}*`;}


/**
 * 导入外部图片到本机素材库。
 *
 * 公众号正文只显示微信素材图片，外部 URL 会被过滤。这里只允许公开 https 图片，
 * 逐跳校验重定向目标，拒绝本机/内网地址，下载后按 PNG/JPEG magic 与 8MB 上限校验。
 */
export async function importMediaFromUrl(rawUrl, { name = '网络图片', caption = '', source = '链接导入', fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const validate = value => {
    let url;
    try { url = new URL(String(value ?? '').trim()); } catch { throw new Error('图片地址无效'); }
    if (url.protocol !== 'https:') throw new Error('图片地址必须使用 https');
    if (url.username || url.password) throw new Error('图片地址不允许包含账号信息');
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const privateHost = host === 'localhost' || host.endsWith('.local') || host === '::1'
      || /^(127\.|10\.|192\.168\.|169\.254\.)/.test(host)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
    if (privateHost) throw new Error('不允许导入本机或内网图片');
    return url;
  };
  let current = validate(rawUrl);
  for (let hop = 0; hop < 4; hop += 1) {
    const response = await fetchImpl(current, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'image/png,image/jpeg,image/*' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers?.get('location');
      if (!location) throw new Error('图片跳转缺少目标地址');
      current = validate(new URL(location, current).href);
      continue;
    }
    if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）`);
    const declared = Number(response.headers?.get('content-length') ?? 0);
    if (declared > 8 * 1024 * 1024) throw new Error('图片须为 8MB 以内的 PNG/JPEG');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 8 * 1024 * 1024) throw new Error('图片须为 8MB 以内的 PNG/JPEG');
    return saveMedia(buffer, { name, caption, source: `${source} · ${current.hostname}` });
  }
  throw new Error('图片跳转次数过多，已取消导入');
}
