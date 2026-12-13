import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {DECISION_TIMEOUT_HEADER,DEEPSEEK_RELAY_LIMIT_MS,decisionOutputTokens,deepSeekRetryTokens,isDeepSeek,isQwen35FourB,LOCAL_MODEL} from '../src/model-client.mjs';

export const MODEL_RELAY_VERSION=5;
const TAGS='/api/tags', WARM='/api/generate', CHAT='/v1/chat/completions';
const routes=new Set([TAGS,WARM,CHAT]);
const paths=new Map([[TAGS,'GET'],[WARM,'POST'],[CHAT,'POST']]);
const requestLimit=256*1024, replyLimit=128*1024;
const supportedRoles=new Set(['system','user','assistant']);
const byteLength=value=>Buffer.byteLength(JSON.stringify(value)??'');
const fault=(status,message)=>Object.assign(new Error(message),{status});
const failResult=(status,message)=>({status,data:{error:message}});
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const keysAllowed=(x,keys)=>object(x)&&Object.keys(x).every(k=>keys.includes(k));
const timeoutFor=path=>path===WARM?115000:path===TAGS?4000:14000;
const validDeadline=ms=>Number.isInteger(ms)&&ms>=0&&ms<=DEEPSEEK_RELAY_LIMIT_MS;

function checkJob(path,body){
  if(!routes.has(path))throw fault(404,'不支持的模型接口');
  if(path===TAGS){
    if(body!==null)throw fault(400,'模型列表无需参数');
    return;
  }
  if(!object(body)||body.model!==LOCAL_MODEL||body.stream!==false)throw fault(400,'请使用已配置的模型别名，并关闭流式输出');
  if(byteLength(body)>requestLimit)throw fault(413,'模型请求过大');
  if(path===WARM){
    if(!keysAllowed(body,['model','stream','keep_alive']))throw fault(400,'预热接口仅接受模型加载请求');
    return;
  }
  if(!keysAllowed(body,['model','stream','messages','temperature','max_tokens','response_format','reasoning_effort'])||
      (body.reasoning_effort!==undefined&&body.reasoning_effort!=='low')||
      !Array.isArray(body.messages)||!body.messages.length||body.messages.length>32||
      body.messages.some(m=>!keysAllowed(m,['role','content'])||!supportedRoles.has(m.role)||typeof m.content!=='string')||
      (body.temperature!==undefined&&(!Number.isFinite(body.temperature)||body.temperature<0||body.temperature>2))||
      (body.max_tokens!==undefined&&(!Number.isInteger(body.max_tokens)||body.max_tokens<1||body.max_tokens>512)))
    throw fault(400,'无效的聊天参数');
  if(body.response_format!==undefined){
    const rf=body.response_format;
    if(!object(rf)||!['json_object','json_schema'].includes(rf.type)||
        (rf.type==='json_schema'&&!object(rf.json_schema?.schema)))throw fault(400,'无效的 JSON 输出格式');
  }
}

async function readJson(stream,limit){
  let size=0;const chunks=[];
  for await(const chunk of stream){
    size+=chunk.length;
    if(size>limit)throw fault(413,'模型数据过大');
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
  catch{throw fault(400,'模型数据不是有效 JSON')}
}

// Only the guest's game client connects to this loopback listener. The guest service
// separately exposes claim and reply on its existing authenticated control connection.
export async function startGuestModelRelay({port=11434}={}){
  let active=null,waiting=null,busy=false,closed=false,tags=null;
  function take(){
    if(!active||active.claimed)return {job:null};
    active.claimed=true;
    const {job,deadline}=active;
    return {job:deadline===null?job:{...job,remainingMs:Math.max(0,Math.floor(deadline-performance.now()))}};
  }
  function claim(){
    if(closed)throw fault(503,'模型中继已关闭');
    if(waiting)throw fault(409,'主电脑已在等待模型请求');
    if(active&&!active.claimed)return Promise.resolve(take());
    return new Promise(resolve=>{
      const finish=()=>{
        clearTimeout(timer);waiting=null;resolve(take());
      };
      const timer=setTimeout(finish,2500);
      waiting=finish;
    });
  }
  function reply({id,status,data}={}){
    if(!active?.claimed||id!==active.job.id)return {accepted:false};
    if(!Number.isInteger(status)||(status!==200&&(status<400||status>599))||!object(data)||byteLength(data)>replyLimit)
      throw fault(400,'无效的模型响应');
    if(status===200&&active.job.path===TAGS)tags={data,until:Date.now()+15000};
    active.finish({status,data});
    return {accepted:true};
  }
  function submit(path,body,res,requestedMs){
    return new Promise(resolve=>{
      const job={id:randomUUID(),path,body};
      const cancel=()=>finish(failResult(503,'模型请求已取消'));
      const timer=setTimeout(()=>finish(failResult(504,'主电脑上的模型响应超时')),requestedMs??timeoutFor(path));
      function finish(result){
        clearTimeout(timer);res.off('close',cancel);active=null;resolve(result);
      }
      res.once('close',cancel);
      active={job,claimed:false,finish,deadline:requestedMs===null?null:performance.now()+requestedMs};
      waiting?.();
    });
  }
  const server=http.createServer(async(req,res)=>{
    const send=(status,data)=>{
      if(res.destroyed)return;
      const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
      if(req.url===TAGS)headers[DECISION_TIMEOUT_HEADER]=String(DEEPSEEK_RELAY_LIMIT_MS);
      res.writeHead(status,headers);
      res.end(JSON.stringify(data));
    };
    if(req.headers.origin||req.headers.host!=='127.0.0.1:'+server.address()?.port)return send(403,{error:'仅允许从运行游戏的系统内调用'});
    const path=req.url;
    if(paths.get(path)!==req.method)return send(404,{error:'不支持的模型接口'});
    if(path===TAGS&&tags?.until>Date.now())return send(200,tags.data);
    if(busy||closed)return send(503,{error:'模型中继正忙或已关闭'});
    busy=true;
    try{
      if(path!==TAGS&&!/^application\/json(?:;|$)/i.test(req.headers['content-type']??''))throw fault(415,'需要 application/json');
      if(Number(req.headers['content-length'])>requestLimit)throw fault(413,'模型请求过大');
      const body=path===TAGS?null:await readJson(req,requestLimit);
      checkJob(path,body);
      const rawDeadline=req.headers[DECISION_TIMEOUT_HEADER];
      let requestedMs=null;
      if(rawDeadline!==undefined){
        requestedMs=Number(rawDeadline);
        if(path!==CHAT||!/^\d{1,5}$/.test(rawDeadline)||!validDeadline(requestedMs)||requestedMs<1)
          throw fault(400,'无效的模型决策时限');
      }
      if(closed||res.destroyed)throw fault(503,'模型请求已取消');
      const result=await submit(path,body,res,requestedMs);
      send(result.status,result.data);
    }catch(e){send(e.status??502,{error:e.status?e.message:'模型中继不可用'})}
    finally{busy=false}
  });
  server.maxConnections=8;
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  async function close(){
    closed=true;
    active?.finish(failResult(503,'模型中继已关闭'));waiting?.();
    if(!server.listening)return;
    const stopped=once(server,'close');
    server.close();server.closeAllConnections();await stopped;
  }
  return {port:server.address().port,claim,reply,close};
}

// Validate again on the host; a guest cannot select a host service, model, redirect,
// extra executable tool, or a long model retention time.
export async function forwardModelRequest(job,fetchImpl,signal,readSettings){
  try{
    checkJob(job.path,job.body);
    const settings=await readSettings();
    const external=settings.provider==='openai';
    const deepSeek=isDeepSeek(settings.provider,settings.model);
    const timedDeepSeek=deepSeek&&job.path===CHAT&&validDeadline(job.remainingMs);
    const hostOrigin=settings.ollamaPort===11434?'http://127.0.0.1:11434':'http://127.0.0.1:11435';
    // Existing guests speak Ollama to one fixed alias. A custom chat API has no
    // Ollama routes. Authentication and model availability are tested by a real
    // completion in the launcher preflight and the guest's pre-batch smoke test.
    const alias={name:LOCAL_MODEL,model:LOCAL_MODEL};
    if(external&&job.path===TAGS)return {status:200,data:{models:[alias],
      ...(deepSeek?{lushiRelay:{deepSeekDeadlineMs:DEEPSEEK_RELAY_LIMIT_MS}}:{})}};
    if(external&&job.path===WARM)return {status:200,data:{model:LOCAL_MODEL,done:true}};
    let body=job.body;
    if(job.path===WARM)body={model:settings.model,stream:false,keep_alive:'2m'};
    if(job.path===CHAT){
      // Guests use a local alias. Apply the selected provider's budget on the host.
      // DeepSeek spends most completion tokens on reasoning. With a shared
      // deadline, start with the existing retry allowance to avoid redoing it.
      const maxTokens=timedDeepSeek?4096:decisionOutputTokens(settings.provider,settings.model,body.max_tokens);
      body={...body,model:settings.model,max_tokens:maxTokens};
      // The system prompt already includes the exact schema. Use the portable
      // chat protocol for remote providers that lack strict schema decoding.
      delete body.reasoning_effort;
      if(external)delete body.response_format;
      else if(isQwen35FourB(settings.model))body.reasoning_effort=job.body.reasoning_effort??'none';
    }
    const headers={'Content-Type':'application/json'};
    if(external&&settings.apiKey)headers.Authorization='Bearer '+settings.apiKey;
    // The same deadline covers any output-token retry. Reserve transport time
    // for the reply and release the serial host pump before a new decision.
    const upstreamMs=timedDeepSeek?job.remainingMs-500
      :body?.reasoning_effort==='low'?8000:timeoutFor(job.path)-500;
    if(upstreamMs<1)return failResult(504,'模型未在请求时限内返回。');
    const upstreamSignal=AbortSignal.any([signal,AbortSignal.timeout(upstreamMs)]);
    const request=()=>fetchImpl(external?settings.url:hostOrigin+job.path,{
      method:paths.get(job.path),redirect:'error',
      headers,
      ...(body===null?{}:{body:JSON.stringify(body)}),
      signal:upstreamSignal
    });
    let res=await request();
    if(!res.ok){await res.body?.cancel();return failResult(res.status>=400?res.status:502,'模型服务返回 HTTP '+res.status)}
    let data=await readJson(res.body,replyLimit);
    const retryTokens=job.path===CHAT&&deepSeekRetryTokens(settings.provider,settings.model,body.max_tokens,data);
    if(retryTokens){
      body.max_tokens=retryTokens;
      res=await request();
      if(!res.ok){await res.body?.cancel();return failResult(res.status>=400?res.status:502,'模型服务返回 HTTP '+res.status)}
      data=await readJson(res.body,replyLimit);
    }
    if(job.path===TAGS){
      if(!Array.isArray(data?.models))throw Error('invalid tags');
      return {status:200,data:{models:data.models.some(m=>m.name===settings.model)?[alias]:[]}};
    }
    if(job.path===WARM){
      if(data?.done!==true)throw Error('invalid warmup');
      return {status:200,data:{model:LOCAL_MODEL,done:true}};
    }
    const content=data?.choices?.[0]?.message?.content;
    const clipped=data?.choices?.[0]?.finish_reason==='length';
    if(typeof content!=='string'&&!(clipped&&content==null))throw Error('invalid completion');
    const usage=Object.fromEntries(Object.entries(data.usage??{}).filter(([key,n])=>
      ['prompt_tokens','completion_tokens','total_tokens'].includes(key)&&Number.isSafeInteger(n)&&n>=0));
    return {status:200,data:{choices:[{message:{role:'assistant',content:content??''},...(clipped?{finish_reason:'length'}:{})}],model:settings.model,usage,lushiRelay:{provider:settings.provider}}};
  }catch(e){
    if(e.name==='TimeoutError')return failResult(504,'模型未在请求时限内返回。');
    return failResult(e.status??502,e.status?e.message:'主电脑上的模型未能处理请求');
  }
}

// Only outbound authenticated calls to the guest. One outstanding long poll when
// connected; offline guests back off to a single attempt every 30 s.
export function startHostModelPump(guest,{fetchImpl=fetch,readSettings}={}){
  const stop=new AbortController();
  const task=(async()=>{
    const settings=readSettings??(await import('../launcher/model-settings.mjs')).modelSettingsReader();
    let retryMs=1000;
    while(!stop.signal.aborted){
      try{
        const began=Date.now(),response=await guest('/model/claim');
        if(stop.signal.aborted)break;
        if(!object(response)||!Object.hasOwn(response,'job'))throw Error('invalid relay response');
        const {job}=response;
        if(job){
          if(typeof job.id!=='string'||job.id.length>64)throw Error('invalid request id');
          const result=await forwardModelRequest(job,fetchImpl,stop.signal,settings);
          if(stop.signal.aborted)break;
          await guest('/model/reply',{id:job.id,...result});
        }else if(Date.now()-began<1000){
          await delay(1000-(Date.now()-began),undefined,{signal:stop.signal});
        }
        retryMs=1000;
      }catch{
        if(stop.signal.aborted)break;
        await delay(retryMs,undefined,{signal:stop.signal}).catch(()=>{});
        retryMs=Math.min(retryMs*2,30000);
      }
    }
  })();
  return {async close(){stop.abort();await task}};
}
