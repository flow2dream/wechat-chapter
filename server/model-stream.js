// 流式读取模型输出：reasoning 不混入正文；失败时保留已收到的 content 供诊断。
export async function streamCompletion({baseUrl,apiKey,body,fetchImpl=fetch,idleMs=120_000,totalMs=600_000,mustStartWith=null,proseLimit=1500,stream=true,onProgress=null}) {
  const controller=new AbortController();
  let idleTimer,timeoutReason='';
  const abort=reason=>{timeoutReason=reason;controller.abort();};
  const resetIdle=()=>{clearTimeout(idleTimer);idleTimer=setTimeout(()=>abort('模型服务长时间未返回数据，请稍后重试'),idleMs);};
  const totalTimer=setTimeout(()=>abort('模型生成超过最长等待时间，请缩短文章要求后重试'),totalMs);
  // 有些网关（含本项目实测的 relaycore）接受 response_format 却不真正约束结构。
  // 这类漂移往往在第一个字符就能看出来，提前中止比等满超时再报错划算得多。
  let startChecked=!Array.isArray(mustStartWith)||!mustStartWith.length;
  const checkStart=text=>{
    if(startChecked)return;
    const lead=String(text??'').trimStart();
    if(!lead)return;
    // 模型常常先写一句「以下是……」再给 JSON，所以不能只看首字符：
    // 只要在合理篇幅内出现 JSON 起点就继续等，超出篇幅仍没有才判定为散文。
    // 篇幅上限由调用方给：要求短 JSON 的调用可以给得更小，失败得更快。
    if(mustStartWith.some(marker=>lead.includes(marker))){startChecked=true;return;}
    if(lead.length>proseLimit)throw new Error('模型返回了非 JSON 文本');
  };
  let reader;
  // 提前中止也要留下已收到的正文；否则用户只能看到一句格式错误，无法判断模型写了什么。
  let partialContent = '';
  try {
    resetIdle();
    const response=await fetchImpl(`${baseUrl}/chat/completions`,{
      method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json',Accept:'text/event-stream'},
      signal:controller.signal,body:JSON.stringify({...body,stream}),
    });
    if(!response.ok)throw new Error(response.status===504?'模型服务返回 HTTP 504：上游网关等待超时，流式连接尚未建立或已被网关拒绝':`模型服务返回 HTTP ${response.status}`);
    // Some compatible services ignore stream:true and return ordinary JSON.
    if(!response.headers?.get('content-type')?.includes('text/event-stream')){
      const payload=await response.json();
      const choice=payload.choices?.[0];
      if(choice?.finish_reason&&choice.finish_reason!=='stop')throw new Error('模型输出未完整结束，请调整要求后重试');
      if(typeof choice?.message?.content!=='string'||!choice.message.content.trim())throw new Error('模型服务响应缺少文章内容');
      partialContent = choice.message.content;
      checkStart(choice.message.content);
      return choice.message.content;
    }
    if(!response.body)throw new Error('模型服务未返回可读取的数据流');
    reader=response.body.getReader();
    const decoder=new TextDecoder();
    let buffer='',finished=false,done=false;
    function consume(event){
      const lines=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,''));
      if(!lines.length)return;
      // 标准 SSE 一个事件只有一行 data；但实测该网关会把多个 chunk 塞进同一个事件
      // （`data: A\ndata: B\n\n`），拼成一段再解析必然失败。先按整体解析，失败再逐行解析。
      let chunks=[];
      const joined=lines.join('\n');
      if(joined.trim()==='[DONE]'){done=true;return;}
      try{chunks=[JSON.parse(joined)];}
      catch{
        for(const line of lines){
          if(!line.trim())continue;
          if(line.trim()==='[DONE]'){done=true;continue;}
          try{chunks.push(JSON.parse(line));}catch{throw new Error('模型流式数据格式无效，未保存不完整结果');}
        }
      }
      for(const chunk of chunks){
        if(chunk.error)throw new Error('模型流式服务返回错误，未保存不完整结果');
        const choice=chunk.choices?.find(item=>item.index===0)||chunk.choices?.[0];
        if(!choice)continue; // usage-only chunks
        if(choice.finish_reason){
          if(choice.finish_reason!=='stop')throw new Error(`模型输出未完整结束（${choice.finish_reason}），未保存不完整结果`);
          finished=true;
        }
        // Never include reasoning_content/tool deltas in article text.
        if(typeof choice.delta?.content==='string'){partialContent+=choice.delta.content;checkStart(partialContent);if(onProgress)onProgress(partialContent);}
        if(partialContent.length>1_000_000)throw new Error('模型输出过长，已停止接收');
      }
    }
    while(!done){
      const result=await reader.read();
      if(result.done){buffer+=decoder.decode();if(buffer.trim())consume(buffer);break;}
      resetIdle();buffer+=decoder.decode(result.value,{stream:true});
      if(buffer.length>2_000_000)throw new Error('模型流式事件过大，已停止接收');
      let boundary;
      while((boundary=/\r?\n\r?\n/.exec(buffer))){
        const event=buffer.slice(0,boundary.index);buffer=buffer.slice(boundary.index+boundary[0].length);consume(event);if(done)break;
      }
    }
    if(!finished)throw new Error('模型流式连接提前中断，未保存不完整结果，请重试此步骤');
    if(!partialContent.trim())throw new Error('模型服务响应缺少文章内容');
    return partialContent;
  } catch(error){
    const failure = timeoutReason ? new Error(timeoutReason) : error;
    if (!failure.modelOutput && partialContent.trim()) failure.modelOutput = partialContent.slice(0, 12000);
    throw failure;
  } finally {
    clearTimeout(idleTimer);clearTimeout(totalTimer);
    if(reader){try{await reader.cancel();}catch{}reader.releaseLock();}
    controller.abort();
  }
}
