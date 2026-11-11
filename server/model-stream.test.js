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
import { extractTopicArray, parseTopicLines } from './model-gateway.js';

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

test('提取失败时说明真实原因并带出模型原文，避免只报一句结论', () => {
  // 纯文本列表（本次线上失败的可疑形态之一）：必须说清楚没有 JSON，并附上原文
  assert.throws(
    () => extractTopicArray('1. 选题一\n2. 选题二'),
    error => /没有找到完整的 JSON 对象/.test(error.message) && /实际返回：1\. 选题一 2\. 选题二/.test(error.message),
  );
  // 顶层数组被截断：不能再报成「缺少 topics 数组」这种不相干的结论
  assert.throws(() => extractTopicArray('[{"title":"A"},'), /顶层数组缺少闭合的 \]|顶层数组解析失败/);
  // 合法 JSON 但不是选题数组：报出实际项数，并附原文
  assert.throws(() => extractTopicArray(JSON.stringify(['选题一', '选题二'])), /顶层数组 2 项都没有可用标题/);
  // 空响应也要能区分
  assert.throws(() => extractTopicArray('   '), /（空响应）/);
});

test('只有标题的数组式响应仍按实际项数提示，不臆造字段', () => {
  const message = (() => { try { extractTopicArray(JSON.stringify([{ 标题: '' }, { 标题: '' }])); } catch (error) { return error.message; } return ''; })();
  assert.match(message, /顶层数组 2 项都没有可用标题/);
});

test('选题生成失败时把模型原文、每次调用结果和真实次数带回', async () => {
  const reports = [];
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => sseResponse('抱歉，我无法按要求输出结构化结果。'),
  });
  await assert.rejects(gateway.generateTopics({ onAttempt: report => reports.push(report) }), error => {
    assert.match(error.message, /没有返回有效选题 JSON/);
    assert.match(error.message, /已连续尝试 4 次/, '最终错误必须说明真实尝试次数（3 次 JSON + 1 次行式兜底）');
    assert.match(error.modelOutput, /抱歉，我无法按要求输出结构化结果/);
    return true;
  });
  assert.equal(reports.length, 4, '3 次 JSON 调用 + 1 次行式兜底都要上报');
  assert.ok(reports.every(report => report.ok === false));
  assert.ok(reports.every(report => report.modelOutput.includes('抱歉')));
  assert.deepEqual(reports.map(report => report.attempt), [1, 2, 3, 4]);
});

test('提前中止时也保留已经收到的散文，供失败界面展示', async () => {
  const run = (text, proseLimit) => streamCompletion({
    baseUrl: 'https://example.test', apiKey: 'test', body: {}, mustStartWith: ['{', '[', '`'], proseLimit,
    fetchImpl: async () => sseResponse(text),
  });
  const prose = '这是一段解释文字。'.repeat(60); // 540 字：介于两个上限之间
  // 默认 1500 字上限放行，400 字上限中止；两者都不该影响正常 JSON
  assert.equal((await run(prose, 1500)).length, prose.length);
  await assert.rejects(run(prose, 400), error => {
    assert.match(error.message, /非 JSON 文本/);
    assert.equal(/准备重试/.test(error.message), false, '不能再承诺尚未发生的事');
    assert.match(error.modelOutput, /这是一段解释文字/, '提前中止必须保留已收到的正文');
    return true;
  });
  assert.equal(await run('{"topics":[]}', 400), '{"topics":[]}');
  assert.equal(await run('以下是 4 个选题建议：\n{"topics":[]}', 400), '以下是 4 个选题建议：\n{"topics":[]}');
});

test('选题提示只有一条系统消息，并把引用字段与重试纠正写进同一条', async () => {
  const bodies = [];
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) return sseResponse('没有 JSON 的散文。');
      return sseResponse(JSON.stringify({ topics: [{ title: '重试成功', hotspotIds: ['h1'], articleIds: ['a1'] }] }));
    },
  });
  const topics = await gateway.generateTopics({
    existingTitles: [],
    evidence: { hotspots: [{ id: 'h1' }], articles: [{ id: 'a1' }], requiresHotspots: true },
  });
  assert.equal(topics.length, 1);
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    const systems = body.messages.filter(message => message.role === 'system');
    assert.equal(systems.length, 1, '只能有一条系统提示，避免两条指令互相牵制');
    assert.match(systems[0].content, /hotspotIds/);
    assert.match(systems[0].content, /articleIds/);
  }
  assert.equal(bodies[0].temperature, 0.3);
  assert.equal(bodies[1].temperature, 0.15, '重试降低随机性');
  assert.match(bodies[1].messages[0].content, /上一次生成未通过/);
  for (const body of bodies) {
    assert.equal(body.response_format.type, 'json_schema', '选题必须用严格 schema，避免报告型外壳');
    const schema = body.response_format.json_schema.schema;
    assert.deepEqual(schema.required, ['topics']);
    assert.deepEqual(schema.properties.topics.items.required, ['title', 'category', 'summary', 'angle', 'tags', 'score', 'reasoningSummary', 'hotspotIds', 'articleIds', 'verificationNotes']);
    assert.match(body.messages[0].content, /preference 只是选题方向约束/, '补充方向必须被当作约束');
    assert.match(body.messages[0].content, /不要输出文章正文/, '明确禁止写文章');
  }
});

test('流式生成过程中通过 onProgress 上报累计正文', async () => {
  const seen = [];
  await streamCompletion({
    baseUrl: 'https://example.test', apiKey: 'test', body: {}, onProgress: text => seen.push(text),
    fetchImpl: async () => new Response(event('{"topics":[') + event('{"title":"A"}]') + event('', 'stop') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
  });
  assert.ok(seen.length >= 3);
  assert.equal(seen.at(-1), '{"topics":[{"title":"A"}]');
});

test('网关内检查引用字段：漏掉阅读样本引用时带原因重试', async () => {
  const bodies = [];
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      const topic = bodies.length === 1
        ? { title: '只引用了热点', category: 'AI', summary: 'S', angle: 'A', tags: [], score: 80, reasoningSummary: 'R', hotspotIds: ['h1'], articleIds: [] }
        : { title: '补齐引用', category: 'AI', summary: 'S', angle: 'A', tags: [], score: 80, reasoningSummary: 'R', hotspotIds: ['h1'], articleIds: ['a1'] };
      return sseResponse(JSON.stringify({ topics: [topic] }));
    },
  });
  const topics = await gateway.generateTopics({ evidence: { hotspots: [{ id: 'h1' }], articles: [{ id: 'a1' }], requiresHotspots: true } });
  assert.equal(bodies.length, 2);
  assert.equal(topics[0].title, '补齐引用');
  assert.match(bodies[1].messages[0].content, /没有引用任何阅读样本/);
});

test('批内个别候选引用不合格时只剔除该条，其余照常返回且不重试', async () => {
  let calls = 0;
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => {
      calls += 1;
      return sseResponse(JSON.stringify({ topics: [
        { title: '合格候选', category: 'AI', summary: 'S', angle: 'A', tags: [], score: 80, reasoningSummary: 'R', hotspotIds: ['h1'], articleIds: ['a1'] },
        { title: '没带热点', category: 'AI', summary: 'S', angle: 'A', tags: [], score: 70, reasoningSummary: 'R', hotspotIds: [], articleIds: ['a1'] },
      ] }));
    },
  });
  const topics = await gateway.generateTopics({ evidence: { hotspots: [{ id: 'h1' }], articles: [{ id: 'a1' }], requiresHotspots: true } });
  assert.equal(calls, 1, '有合格候选时不应重试');
  assert.deepEqual(topics.map(item => item.title), ['合格候选']);
  assert.equal(gateway.lastRejected.length, 1);
  assert.match(gateway.lastRejected[0].reason, /没有引用任何热点/);
});

test('模型把响应包成 {type,content} 时拆开继续解析', async () => {
  const inner = JSON.stringify({ topics: [{ title: '解包后的选题', category: 'AI', summary: 'S', angle: 'A', tags: [], score: 80, reasoningSummary: 'R' }] });
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => sseResponse(JSON.stringify({ type: 'json_object', content: inner })),
  });
  const [topic] = await gateway.generateTopics({});
  assert.equal(topic.title, '解包后的选题');
});

test('标题为空时重试，重试成功后才返回可用标题', async () => {
  let calls = 0;
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => {
      calls += 1;
      const title = calls === 1 ? '   ' : '可用标题：用 Python 做一次数据整理';
      return sseResponse(JSON.stringify({ topics: [{ title, category: 'AI', summary: 'S', angle: 'A', tags: [], score: 80, reasoningSummary: 'R' }] }));
    },
  });
  const [topic] = await gateway.generateTopics({});
  assert.equal(calls, 2);
  assert.equal(topic.title, '可用标题：用 Python 做一次数据整理');
});

test('超长标题截断到 100 字，不把整篇句子塞进列表', async () => {
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => sseResponse(JSON.stringify({ topics: [{ title: '标'.repeat(200), category: 'AI', summary: 'S', angle: 'A', tags: [], score: 80, reasoningSummary: 'R' }] })),
  });
  const [topic] = await gateway.generateTopics({});
  assert.equal(topic.title.length, 100);
});

test('网关内检查引用 ID：引用不存在的证据时重试，不进入入库', async () => {
  let calls = 0;
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => {
      calls += 1;
      const articleIds = calls === 1 ? ['不存在-文章'] : ['a1'];
      return sseResponse(JSON.stringify({ topics: [{ title: '引用检查', category: 'AI', summary: 'S', angle: 'A', tags: [], score: 80, reasoningSummary: 'R', hotspotIds: ['h1'], articleIds }] }));
    },
  });
  const topics = await gateway.generateTopics({ evidence: { hotspots: [{ id: 'h1' }], articles: [{ id: 'a1' }], requiresHotspots: true } });
  assert.equal(calls, 2);
  assert.deepEqual(topics[0].articleIds, ['a1']);
});

test('选题数组提取兼容模型自造的报告型结构（本次线上失败的原始形态）', () => {
  const item = { title: 'T', category: 'C', summary: 'S', angle: 'A' };
  const report = {
    accountProfileInference: { positioning: 'AI 工具实操' },
    recommendations: [item, { ...item, title: 'T2' }],
    seriesStructure: { stages: ['入门', '进阶'] },
    avoidListCheck: [],
    cautions: ['不要硬蹭热点'],
    priorityOrder: [{ id: 1, why: '先做能量密度高的' }],
  };
  const topics = extractTopicArray(JSON.stringify(report));
  assert.equal(topics.length, 2);
  assert.equal(topics[0].title, 'T');
  // 键名完全自造时，按「元素像选题」兜底
  assert.equal(extractTopicArray(JSON.stringify({ plan: { bag: [item] } })).length, 1);
  // 只有对象、没有选题数组时仍然报错，并说明每个字段的结构
  assert.throws(
    () => extractTopicArray(JSON.stringify({ precautions: ['x'], priorityOrder: [{ id: 1 }] })),
    /缺少 topics 数组.*precautions\[1\],priorityOrder\[1\]/,
  );
});

const sse = content => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\r\n\r\n`
  + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\r\n\r\ndata: [DONE]\r\n\r\n`;
const sseResponse = text => new Response(sse(text), { headers: { 'Content-Type': 'text/event-stream' } });

test('选题生成容忍字段缺失：只有 title 也能入库，category 走宿主兜底', async () => {
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => sseResponse(JSON.stringify({ topics: [{ title: '只有标题的选题', angle: '角度即摘要' }] })),
  });
  const topics = await gateway.generateTopics({ existingTitles: [] });
  assert.equal(topics.length, 1);
  assert.equal(topics[0].category, '创作灵感');
  assert.equal(topics[0].summary, '角度即摘要');
  assert.equal(topics[0].angle, '角度即摘要');
});

test('选题生成在模型开口就是解释性文字时立刻中止并重试，成功即返回', async () => {
  const bodies = [];
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) return sseResponse('以下是 4 个选题建议：\n\n1. 第一个选题');
      return sseResponse(JSON.stringify({ topics: [{ title: '重试成功的选题', category: 'AI', summary: 'S', angle: 'A' }] }));
    },
  });
  const started = Date.now();
  const topics = await gateway.generateTopics({});
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].stream, true);
  assert.equal(topics[0].title, '重试成功的选题');
  // 首字符就判断出来，不应该等满超时
  assert.ok(Date.now() - started < 10_000);
});

test('流式 JSON 起点校验容忍前置说明，只在整段散文时中止', async () => {
  const run = (text, mustStartWith) => streamCompletion({
    baseUrl: 'https://example.test', apiKey: 'test', body: {}, mustStartWith,
    fetchImpl: async () => sseResponse(text),
  });
  // 先写一句说明再给 JSON 是常见输出，必须放行（否则会误杀正常结果）
  assert.equal(
    await run('以下是 4 个选题建议：\n{"topics":[]}', ['{', '[', '`']),
    '以下是 4 个选题建议：\n{"topics":[]}',
  );
  assert.equal(await run('```json\n{"topics":[]}\n```', ['{', '[', '`']), '```json\n{"topics":[]}\n```');
  assert.equal(await run('  {"topics":[]}', ['{']), '  {"topics":[]}');
  // 完全没有 JSON 起点的长散文才中止
  await assert.rejects(run('以下是选题说明：' + '这是一段解释文字。'.repeat(200), ['{', '[', '`']), /非 JSON 文本/);
});

test('同一 SSE 事件里塞多个 chunk（实测网关行为）也能完整解析', async () => {
  const event = `data: ${JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: null}]})}\ndata: ${JSON.stringify({choices: [{index: 0, delta: {content: '{"topics":'}, finish_reason: null}]})}\n\n`;
  const rest = `data: ${JSON.stringify({choices: [{index: 0, delta: {content: '[{"title":"T"}]}'}, finish_reason: null}]})}\n\ndata: ${JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`;
  const text = await streamCompletion({
    baseUrl: 'https://example.test', apiKey: 'test', body: {},
    fetchImpl: async () => new Response(event + rest, {headers: {'Content-Type': 'text/event-stream'}}),
  });
  assert.equal(text, '{"topics":[{"title":"T"}]}');
});

test('选题字段支持中文键名（实测模型会把 title 写成「标题」）', async () => {
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async () => sseResponse(JSON.stringify({topics: [{标题: '中文键选题', 分类: 'AI', 摘要: '摘要文字', 角度: '切入角度'}]})),
  });
  const [topic] = await gateway.generateTopics({});
  assert.equal(topic.title, '中文键选题');
  assert.equal(topic.category, 'AI');
  assert.equal(topic.summary, '摘要文字');
  assert.equal(topic.angle, '切入角度');
});

test('JSON 通道全部失效时走行式兜底，并按文字重合度匹配真实证据', async () => {
  const bodies = [];
  const gateway = new ModelGateway({
    baseUrl: 'https://example.test', apiKey: 'test', model: 'fixture',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      const isLineMode = String(body.messages?.[0]?.content ?? '').includes('两个竖线分隔');
      if (isLineMode) {
        return Response.json({ choices: [{ message: { content: '羽绒服比价脚本||AI工具||用Python抓价格||做一个比价小工具\n进博会选题||展会观察||看消费趋势||展会带来的机会' }, finish_reason: 'stop' }] });
      }
      // schema 通道始终返回散文（模拟网关忽略 response_format）
      return sseResponse('下面按你的偏好写一篇成稿：# 深度好文\n\n这是一篇很长的文章正文。');
    },
  });
  const topics = await gateway.generateTopics({
    prompt: 'deepseek harness实战',
    evidence: {
      hotspots: [{ id: 'weibo-1', title: '商场看中羽绒服网上便宜一千' }, { id: 'douyin-13', title: '进博会激活消费新活力' }],
      articles: [{ id: 'a1', title: '用 Python 做比价小工具' }],
      requiresHotspots: true,
    },
  });
  assert.equal(topics.length, 2);
  assert.equal(bodies.some(body => String(body.messages?.[0]?.content ?? '').includes('两个竖线分隔')), true, '必须尝试行式兜底');
  assert.equal(topics[0].hotspotIds.includes('weibo-1'), true, '按标题重合度匹配到羽绒服热点');
  assert.ok(topics.every(topic => topic.articleIds.length > 0), '每个候选都要有阅读样本引用');
  assert.ok(topics.every(topic => topic.title.trim().length > 0));
});

test('行式解析忽略散文与无分隔符行，保留合法选题', () => {
  const topics = parseTopicLines('1. 羽绒服比价||AI||抓价格||小工具\n这是一句没有分隔符的散文\n\n- 热搜日报||自动化||定时抓取||简报');
  assert.deepEqual(topics.map(item => item.title), ['羽绒服比价', '热搜日报']);
});
