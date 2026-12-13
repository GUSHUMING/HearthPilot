import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {forwardModelRequest,startGuestModelRelay,startHostModelPump} from '../vm/model-relay.mjs';
import {guestApi} from '../vm/guest-service.mjs';
import {resolveGuest} from '../dashboard/server.mjs';
import {DECISION_TIMEOUT_HEADER,deepSeekRelayTimeout,LOCAL_MODEL} from '../src/model-client.mjs';
import {defaultSettings} from '../launcher/model-settings.mjs';
import http from 'node:http';
import {askChat,modelConfig} from '../src/model-client.mjs';

const warm={model:LOCAL_MODEL,stream:false,keep_alive:'30m'};
const chat={model:LOCAL_MODEL,stream:false,max_tokens:16,messages:[{role:'user',content:'Reply with only OK.'}]};
const json=(url,body)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
async function connect(t,fetchImpl,readSettings=async()=>defaultSettings){
  const relay=await startGuestModelRelay({port:0});
  const token='unit-test-only';
  const server=guestApi({token,modelRelay:relay});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const api='http://127.0.0.1:'+server.address().port;
  const guest=await resolveGuest({LUSHI_GUEST_URL:api,LUSHI_GUEST_TOKEN:token});
  const pump=startHostModelPump(guest,{fetchImpl,readSettings});
  t.after(async()=>{
    const stopping=pump.close();
    await relay.close();
    server.closeAllConnections();await new Promise(r=>server.close(r));await stopping;
  });
  return {relay,guest,api,base:'http://127.0.0.1:'+relay.port};
}

test('authenticated control channel carries only allowed Qwen requests and caps warmup residency',async t=>{
  const requests=[];
  const {api,base}=await connect(t,async(url,opts)=>{
    const body=opts.body?JSON.parse(opts.body):null;
    requests.push([url,body,opts.redirect]);
    const data=url.endsWith('/api/tags')?{models:[{name:LOCAL_MODEL},{name:'private-model'}]}:
      url.endsWith('/api/generate')?{done:true}:{choices:[{message:{content:'OK'}}]};
    return Response.json(data);
  });
  assert.equal((await fetch(api+'/model/claim')).status,401);
  assert.equal((await fetch(base+'/api/tags')).status,200);
  assert.deepEqual((await (await fetch(base+'/api/tags')).json()).models.map(m=>m.name),[LOCAL_MODEL]);
  assert.equal((await json(base+'/api/generate',warm)).status,200);
  assert.equal((await (await json(base+'/v1/chat/completions',chat)).json()).choices[0].message.content,'OK');
  assert.deepEqual(requests.map(([url])=>url),['/api/tags','/api/generate','/v1/chat/completions'].map(path=>'http://127.0.0.1:11435'+path));
  assert.equal(requests[1][1].keep_alive,'2m');
  assert.ok(requests.every(([, ,redirect])=>redirect==='error'));
  assert.equal((await json(base+'/api/pull',warm)).status,404);
  assert.equal((await json(base+'/api/generate',{...warm,prompt:'run'})).status,400);
  assert.equal((await json(base+'/v1/chat/completions',{...chat,stream:true})).status,400);
  assert.equal((await json(base+'/v1/chat/completions',{...chat,model:'other'})).status,400);
  assert.equal((await json(base+'/v1/chat/completions',{...chat,max_tokens:2048})).status,400);
  assert.equal((await json(base+'/v1/chat/completions',{...chat,messages:[{role:'user',content:'a'.repeat(260*1024)}]})).status,413);
  assert.equal((await fetch(base+'/api/tags',{headers:{Origin:'https://example.invalid'}})).status,403);
  assert.equal(requests.length,3);
});

test('Qwen3.5 4B on the selected system port answers a structured guest choice without thinking',async t=>{
  const selected={provider:'ollama',model:'qwen3.5:4b',ollamaPort:11434};
  const seen=[];
  const {base}=await connect(t,async(url,options)=>{
    const path=new URL(url).pathname;
    assert.equal(new URL(url).port,'11434');
    seen.push(path);
    if(path==='/api/tags')return Response.json({models:[{name:selected.model}]});
    const body=JSON.parse(options.body);
    assert.equal(body.model,selected.model);
    if(path==='/api/generate')return Response.json({done:true});
    assert.equal(body.response_format.type,'json_schema');
    assert.equal(body.reasoning_effort,'none');
    return Response.json({choices:[{message:{content:'{"move":{"choice":"A"}}'}}]});
  },()=>selected);
  const tags=await (await fetch(base+'/api/tags')).json();
  assert.deepEqual(tags.models.map(m=>m.name),[LOCAL_MODEL]);
  assert.equal((await json(base+'/api/generate',warm)).status,200);
  const config=modelConfig({LLM_PROVIDER:'ollama',LLM_BASE_URL:base+'/v1'});
  const result=await askChat({}, {move:{type:'choice',instructions:'Choose A',criteria:{A:'A',B:'B'}}},config);
  assert.equal(result.answers.move.choice,'A');
  assert.equal(result.model,selected.model);
  assert.deepEqual(seen,['/api/tags','/api/generate','/v1/chat/completions']);
});

test('a sandbox Qwen comparison can return a validated action after five seconds',async t=>{
  const selected={provider:'ollama',model:'qwen3.5:4b',ollamaPort:11435};
  const {base}=await connect(t,async(_url,options)=>{
    const body=JSON.parse(options.body);
    assert.equal(body.reasoning_effort,'low');assert.equal(body.max_tokens,512);
    await new Promise(resolve=>setTimeout(resolve,5150));
    return Response.json({choices:[{message:{reasoning:'private',content:'{"move":{"choice":"A"}}'}}]});
  },()=>selected);
  const cfg=modelConfig({LLM_PROVIDER:'ollama',LUSHI_MODEL_RELAY:'1',LLM_BASE_URL:base+'/v1'});
  const result=await askChat({}, {move:{type:'choice',criteria:{A:'A',B:'B',C:'C'}}},cfg,
    {decisionBudget:()=>({think:true,timeoutMs:12000})});
  assert.equal(result.answers.move.choice,'A');assert.ok(result.latencyMs>=5000);
  assert.doesNotMatch(JSON.stringify(result),/private/);
  assert.equal((await json(base+'/v1/chat/completions',{...chat,reasoning_effort:'high'})).status,400);
});

test('a sandbox DeepSeek decision can return after the old fourteen-second relay limit',async t=>{
  const selected={provider:'openai',model:'deepseek-v4.1-flash',url:'https://model.invalid/v1/chat/completions'};
  const sent=[];
  const {base}=await connect(t,async(_url,{body,signal})=>{
    sent.push({body:JSON.parse(body),signal});
    await new Promise(resolve=>setTimeout(resolve,15000));
    signal.throwIfAborted();
    return Response.json({choices:[{message:{content:'{"move":{"choice":"A"}}'},finish_reason:'stop'}]});
  },()=>selected);
  const offered=new Date();
  const board={me:{current:true},step:'MAIN_ACTION',turnClock:{startedAt:offered.toTimeString().slice(0,8),seconds:60}};
  const cfg=modelConfig({LLM_PROVIDER:'ollama',LUSHI_MODEL_RELAY:'1',LLM_BASE_URL:base+'/v1',LLM_TIMEOUT_MS:'12000'});
  const result=await askChat({board},{move:{type:'choice',criteria:{A:'A',B:'B'}}},cfg);
  assert.equal(result.answers.move.choice,'A');
  assert.ok(result.latencyMs>=15000);
  assert.deepEqual(result.metadata.decisionTiming,{timeoutMs:30000,thinkingRequested:false,fastRetry:false});
  assert.deepEqual(sent.map(x=>x.body.max_tokens),[4096]);
  assert.equal(sent[0].body.reasoning_effort,undefined);
  for(const invalid of ['0','30001','100.5','30000, 20']){
    const res=await fetch(base+'/v1/chat/completions',{method:'POST',
      headers:{'Content-Type':'application/json',[DECISION_TIMEOUT_HEADER]:invalid},body:JSON.stringify(chat)});
    assert.equal(res.status,400);
  }
});

test('DeepSeek caps the budget by turn time and rejects an expired relay job without calling upstream',async()=>{
  const now=new Date(2026,11,11,12,0,0).getTime();
  const board={me:{current:true},step:'MAIN_ACTION',turnClock:{startedAt:'12:00:00',seconds:55}};
  assert.equal(deepSeekRelayTimeout(board,30000,now),30000);
  assert.equal(deepSeekRelayTimeout(board,30000,now+26000),19000);
  assert.equal(deepSeekRelayTimeout(board,30000,now+44000),0);
  assert.equal(deepSeekRelayTimeout({...board,choice:{type:'MULLIGAN'}},30000,now),12000);
  assert.equal(deepSeekRelayTimeout({...board,turnClock:null},30000,now),12000);
  const result=await forwardModelRequest({path:'/v1/chat/completions',body:chat,remainingMs:0},
    ()=>assert.fail('expired relay job sent upstream'),new AbortController().signal,
    ()=>({provider:'openai',model:'deepseek-v4.1-flash'}));
  assert.equal(result.status,504);
});

test('a late mulligan reserves time for input and retries cannot reset its clock',()=>{
  const now=new Date(2026,11,12,9,14,39,669).getTime();
  const board={choice:{type:'MULLIGAN',offeredAt:'09:14:39.6694754'}};
  assert.equal(deepSeekRelayTimeout(board,30000,now+26000),12000);
  assert.equal(deepSeekRelayTimeout(board,5000,now+40000),5000);
  assert.equal(deepSeekRelayTimeout(board,30000,now+54000),6000);
  assert.equal(deepSeekRelayTimeout(board,30000,now+59000),0);
  assert.equal(deepSeekRelayTimeout(board,30000,now+71551),0);
  const midnight=new Date(2026,11,13,0,0,45).getTime();
  assert.equal(deepSeekRelayTimeout({choice:{type:'MULLIGAN',offeredAt:'23:59:50'}},30000,midnight),5000);
});

test('relay distinguishes deadline expiry from an upstream HTTP error',async()=>{
  const forward=fetchImpl=>forwardModelRequest({path:'/v1/chat/completions',body:chat},fetchImpl,new AbortController().signal,()=>defaultSettings);
  assert.equal((await forward(async()=>{throw new DOMException('Deadline','TimeoutError')})).status,504);
  assert.equal((await forward(async()=>new Response('private diagnostic',{status:502}))).status,502);
});

test('the host assigns the DeepSeek Flash budget to guest decisions and launcher preflight',async()=>{
  let sent;
  const fetchImpl=async(_url,options)=>{
    sent=JSON.parse(options.body);
    return Response.json({choices:[{message:{content:'OK'}}]});
  };
  for(const [model,requestLimit,expected] of [
    ['deepseek-v4.1-flash',256,1024],['deepseek-v4.1-flash',64,1024],['custom-chat',64,64]
  ]){
    const job={path:'/v1/chat/completions',body:{...chat,max_tokens:requestLimit}};
    const selected={provider:'openai',model,url:'https://test.invalid/v1/chat/completions'};
    const result=await forwardModelRequest(job,fetchImpl,new AbortController().signal,()=>selected);
    assert.equal(result.status,200);
    assert.equal(sent.model,model);
    assert.equal(sent.max_tokens,expected);
    assert.equal(sent.reasoning_effort,undefined);
  }
});

test('the host retries DeepSeek without asking the guest to submit an oversized Ollama request',async()=>{
  const sent=[];
  const job={path:'/v1/chat/completions',body:chat};
  const result=await forwardModelRequest(job,async(_url,{body,signal})=>{
    sent.push({body:JSON.parse(body),signal});
    return Response.json(sent.length===1
      ? {choices:[{message:{content:''},finish_reason:'length'}]}
      : {choices:[{message:{content:'{"move":{"choice":"o1"}}'},finish_reason:'stop'}]});
  },new AbortController().signal,()=>({provider:'openai',model:'gateway/deepseek-r1',url:'https://model.invalid/v1/chat/completions'}));
  assert.equal(result.status,200);
  assert.deepEqual(sent.map(x=>x.body.max_tokens),[2048,4096]);
  assert.equal(sent[0].signal,sent[1].signal);
  assert.equal(job.body.max_tokens,16);
});

test('one existing guest can switch from another installed tag to a custom API without exposing the key or calling Ollama',async t=>{
  const received=[];
  const api=http.createServer(async(req,res)=>{
    const chunks=[];for await(const part of req)chunks.push(part);
    const body=JSON.parse(Buffer.concat(chunks));
    received.push({path:req.url,authorization:req.headers.authorization,body});
    if(body.model==='missing'){
      res.writeHead(404);res.end('this diagnostic is private');return;
    }
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content:'{"move":{"choice":"A"}}'}}],internal:'private provider notes'}));
  });
  api.listen(0,'127.0.0.1');await once(api,'listening');
  t.after(()=>new Promise(r=>{api.close(r);api.closeAllConnections()}));
  let selected={provider:'ollama',model:'second:tag'};
  let localCalls=0;
  const {base}=await connect(t,async(url,options)=>{
    if(url.startsWith('http://127.0.0.1:11435/')){
      localCalls++;
      if(url.endsWith('tags'))return Response.json({models:[{name:'second:tag'}]});
      assert.equal(JSON.parse(options.body).model,'second:tag');
      return Response.json({done:true});
    }
    return fetch(url,options);
  },()=>selected);
  assert.ok((await (await fetch(base+'/api/tags')).json()).models.some(m=>m.name===LOCAL_MODEL));
  assert.equal((await json(base+'/api/generate',warm)).status,200);
  selected={provider:'openai',model:'custom-chat-v2',url:'http://127.0.0.1:'+api.address().port+'/tenant/v1/chat/completions',apiKey:'fixture'};
  assert.equal((await json(base+'/api/generate',warm)).status,200);
  const config=modelConfig({LLM_PROVIDER:'ollama',LLM_BASE_URL:base+'/v1'});
  const result=await askChat({}, {move:{type:'choice',instructions:'Choose A',criteria:{A:'A',B:'B'}}},config);
  assert.equal(result.model,'custom-chat-v2');assert.equal(result.source,'openai');assert.deepEqual(result.metadata,{provider:'openai'});
  assert.equal(result.answers.move.choice,'A');
  assert.equal(received.length,1);assert.equal(received[0].authorization,'Bearer fixture');
  assert.equal(received[0].body.model,'custom-chat-v2');assert.equal(received[0].path,'/tenant/v1/chat/completions');
  assert.equal(received[0].body.response_format,undefined);
  selected={...selected,model:'missing'};
  const failure=await json(base+'/v1/chat/completions',chat);assert.equal(failure.status,404);
  assert.doesNotMatch(await failure.text(),/fixture|private/);
  assert.equal(localCalls,2);
});

test('one pending job, matching reply id and client disconnect release the guest slot',async t=>{
  const relay=await startGuestModelRelay({port:0});t.after(()=>relay.close());
  const url='http://127.0.0.1:'+relay.port+'/v1/chat/completions';
  const first=json(url,chat);const {job}=await relay.claim();
  assert.equal((await json(url,chat)).status,503);
  assert.equal(relay.reply({id:'wrong',status:200,data:{}}).accepted,false);
  assert.throws(()=>relay.reply({id:job.id,status:200,data:{x:'A'.repeat(130*1024)}}));
  assert.equal(relay.reply({id:job.id,status:200,data:{result:'ok'}}).accepted,true);
  assert.equal((await first).status,200);
  assert.equal(relay.reply({id:job.id,status:200,data:{}}).accepted,false);
  const abort=new AbortController();
  const canceled=fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(chat),signal:abort.signal}).catch(()=>null);
  const next=await relay.claim();abort.abort();await canceled;
  for(let i=0;i<20;i++){
    await new Promise(r=>setTimeout(r,10));
    const retry=json(url,{...chat,stream:true});
    if((await retry).status===400)break;
    if(i===19)assert.fail('slot not released');
  }
  assert.equal(relay.reply({id:next.job.id,status:200,data:{}}).accepted,false);
});

test('host independently rejects a guest attempting to select another destination or model',async()=>{
  let resolveClaim,finish;
  const replies=[];
  const done=new Promise(r=>{finish=r});
  const jobs=[{path:'http://example.invalid',body:null},{path:'/v1/chat/completions',body:{...chat,model:'other'}}];
  let requests=0;
  const pump=startHostModelPump(async(endpoint,body)=>{
    if(endpoint==='/model/reply'){replies.push(body);if(replies.length===2)finish();return {}}
    if(jobs.length)return {job:{id:'job-'+jobs.length,...jobs.shift()}};
    return new Promise(r=>{resolveClaim=r});
  },{fetchImpl:async()=>{requests++;throw Error('unexpected network call')}});
  await done;
  const stopping=pump.close();resolveClaim?.({job:null});await stopping;
  assert.deepEqual(replies.map(r=>r.status),[404,400]);assert.equal(requests,0);
});

test('real host Qwen answers through the guest HTTP relay',{skip:process.env.LUSHI_TEST_REAL_RELAY!=='1',timeout:125000},async t=>{
  const {base}=await connect(t,fetch);
  assert.ok((await (await fetch(base+'/api/tags')).json()).models.some(m=>m.name===LOCAL_MODEL));
  assert.equal((await json(base+'/api/generate',warm)).status,200);
  const res=await json(base+'/v1/chat/completions',chat);assert.equal(res.status,200);
  const result=await res.json();assert.equal(result.model,LOCAL_MODEL);
  assert.match(result.choices[0].message.content,/OK/i);
});
