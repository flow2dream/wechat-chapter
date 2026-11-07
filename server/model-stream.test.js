import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {streamCompletion} from './model-stream.js';
import {ModelGateway} from './model-gateway.js';
const event=(content,finish_reason=null)=>`data: ${JSON.stringify({choices:[{index:0,delta:{content},finish_reason}]})}\r\n\r\n`;
function response(source,bytewise=false){const bytes=new TextEncoder().encode(source);return new Response(new ReadableStream({start(c){if(bytewise)for(const b of bytes)c.enqueue(Uint8Array.of(b));else c.enqueue(bytes);c.close();}}),{headers:{'Content-Type':'text/event-stream'}});}
const request=(source,options={})=>streamCompletion({baseUrl:'https://example.test',apiKey:'test',body:{},fetchImpl:async()=>response(source,true),...options});
test('stream parser handles byte-split Chinese, CRLF, heartbeats, reasoning and usage chunks',async()=>{
 const text='{"title":"中文测试","content":"第一行\\n第二行"}';
 const source=': heartbeat\r\n\r\ndata: {"choices":[{"index":0,"delta":{"reasoning_content":"private"}}]}\r\n\r\n'+[...text].map(c=>event(c)).join('')+event('', 'stop')+'data: {"choices":[],"usage":{}}\n\ndata: [DONE]\n\n';
 assert.equal(await request(source),text);
});
test('partial output, malformed events, errors and output limits fail closed',async()=>{
 await assert.rejects(request(event('valid-looking JSON')+'data: [DONE]\n\n'),/提前中断/);
 await assert.rejects(request(event('text','length')),/未完整结束/);
 await assert.rejects(request('data: broken\n\n'),/格式无效/);
 await assert.rejects(request('data: {"error":{"message":"secret"}}\n\n'),/流式服务返回错误/);
 await assert.rejects(request(event('x'.repeat(1_000_001)),{fetchImpl:async()=>response(event('x'.repeat(1_000_001)))}),/输出过长/);
 assert.equal(await request(event('complete','stop')),'complete');
});
test('stream requests opt in; compatible non-stream JSON still works; HTTP 504 remains explicit',async()=>{
 let sent;
 const content=await streamCompletion({baseUrl:'https://example.test',apiKey:'test',body:{model:'fixture'},fetchImpl:async(_url,init)=>{sent=JSON.parse(init.body);return Response.json({choices:[{message:{content:'result'},finish_reason:'stop'}]});}});
 assert.equal(sent.stream,true);assert.equal(content,'result');
 await assert.rejects(request('',{fetchImpl:async()=>new Response('',{status:504})}),/HTTP 504/);
});
async function withServer(handler,fn){const server=http.createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));try{await fn(`http://127.0.0.1:${server.address().port}`);}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}}
test('idle timer resets while packets arrive beyond one idle period',async()=>{
 await withServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': heartbeat\n\n');let count=0;const timer=setInterval(()=>{res.write(event('中'));if(++count===8){clearInterval(timer);res.end(event('','stop')+'data: [DONE]\n\n');}},30);res.on('close',()=>clearInterval(timer));},async baseUrl=>{
 assert.equal(await streamCompletion({baseUrl,apiKey:'test',body:{},idleMs:180,totalMs:2000}),'中'.repeat(8));
 });
});
test('stalled stream and heartbeat-only endless stream are bounded',async()=>{
 await withServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(event('partial'));},async baseUrl=>{
 await assert.rejects(streamCompletion({baseUrl,apiKey:'test',body:{},idleMs:80,totalMs:2000}),/长时间未返回数据/);
 });
 await withServer((_req,res)=>{res.writeHead(200,{'Content-Type':'text/event-stream'});const timer=setInterval(()=>res.write(': ping\n\n'),10);res.on('close',()=>clearInterval(timer));},async baseUrl=>{
 await assert.rejects(streamCompletion({baseUrl,apiKey:'test',body:{},idleMs:200,totalMs:100}),/最长等待时间/);
 });
});
test('generation, planning and polishing use streamed completions',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);assert.equal(body.stream,true);calls++;const plan=body.messages[0].content.includes('outline 字符串数组');const output=JSON.stringify(plan?{outline:['方法'],imageBriefs:[]}:{title:'标题',digest:'摘要',content:'正文 12 个案例。'});return response(event(output.slice(0,10))+event(output.slice(10),'stop')+'data: [DONE]\n\n');};
 try{const gateway=new ModelGateway({baseUrl:'https://example.test',apiKey:'test',model:'fixture'});const article=await gateway.generateArticle({title:'主题'});assert.equal(article.content,'正文 12 个案例。');assert.deepEqual((await gateway.planArticle({},'',{})).outline,['方法']);assert.equal((await gateway.refineArticle(article,'humanize')).content,article.content);assert.equal(calls,3);}finally{globalThis.fetch=original;}
});

// ---- 选题数组提取容错（模型结构漂移） ----
import { extractTopicArray } from './model-gateway.js';

test('选题数组提取兼容约定结构与常见别名', () => {
  const item = { title: 'T', category: 'C', summary: 'S', angle: 'A' };
  assert.equal(extractTopicArray(JSON.stringify({ topics: [item] })).length, 1);
  assert.equal(extractTopicArray(JSON.stringify({ items: [item] })).length, 1);
  assert.equal(extractTopicArray(JSON.stringify({ data: { topics: [item] } })).length, 1);
  // 顶层直接返回数组
  assert.equal(extractTopicArray(JSON.stringify([item, item])).length, 2);
  // 带 markdown 代码块包裹
  assert.equal(extractTopicArray('```json\n{"topics":[{"title":"T"}]}\n```').length, 1);
});

test('提取失败时报错并带出实际字段，便于区分模型漂移与提示词失效', () => {
  assert.throws(() => extractTopicArray(JSON.stringify({ foo: 1, bar: 2 })), /缺少 topics 数组.*foo,bar/);
  assert.throws(() => extractTopicArray(JSON.stringify({})), /缺少 topics 数组/);
  assert.throws(() => extractTopicArray('not json at all'), /没有返回有效选题 JSON/);
});
