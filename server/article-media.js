import {mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const root=()=>resolve(process.env.DATA_DIR||'data','article-media');
export function saveMedia(buffer,{name='图片',caption='',source='用户上传'}={}) {
 if(!Buffer.isBuffer(buffer)||buffer.length>8*1024*1024||buffer.length<12)throw new Error('图片须为 8MB 以内的 PNG/JPEG');
 const png=buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));const jpeg=buffer[0]===255&&buffer[1]===216&&buffer[2]===255;
 if(!png&&!jpeg)throw new Error('仅接受 PNG/JPEG 图片文件');
 const id=randomUUID(),mime=png?'image/png':'image/jpeg';mkdirSync(root(),{recursive:true});
 const item={id,name:String(name).slice(0,100),caption:String(caption).slice(0,300),source:String(source).slice(0,300),mime,size:buffer.length,url:`/api/media/${id}/file`,createdAt:new Date().toISOString()};
 writeFileSync(resolve(root(),id),buffer);writeFileSync(resolve(root(),id+'.json'),JSON.stringify(item));return item;
}
export function getMedia(id) {if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('素材 ID 无效');return JSON.parse(readFileSync(resolve(root(),id+'.json'),'utf8'));}
export function readMedia(id){const item=getMedia(id);return {...item,buffer:readFileSync(resolve(root(),id))};}
export function listMedia(){if(!existsSync(root()))return [];return readdirSync(root()).filter(name=>name.endsWith('.json')).map(name=>JSON.parse(readFileSync(resolve(root(),name),'utf8'))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
export function mediaMarkdown(item){const caption=(item.caption||item.name).replace(/[\[\]\\\r\n]/g,' ');return `![${caption}](${item.url})\n\n*${caption}${item.source?' · '+item.source.replace(/[\[\]\\\r\n]/g,' '):''}*`;}
