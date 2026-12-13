import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {askChat,modelConfig,backupOptions,publicContext,decisionOutputTokens} from '../src/model-client.mjs';
import {createJevRecovery} from '../src/jev-recovery.mjs';
import {ask} from '../src/jev.mjs';
import {askJev} from '../src/choose.mjs';
import {loadDeck} from '../src/deck.mjs';

const questions={move:{type:'choice',instructions:'Win now.',criteria:{attack:{description:'Deal lethal damage.'},end:{description:'End turn.'}}}};
async function server(t,handle){
  const s=createServer(handle);s.listen(0,'127.0.0.1');await once(s,'listening');
  t.after(()=>{s.closeAllConnections();s.close()});
  return `http://127.0.0.1:${s.address().port}/v1`;
}
const cfg=baseURL=>modelConfig({LLM_PROVIDER:'ollama',LLM_BASE_URL:baseURL});
const reply=(res,content)=>res.end(JSON.stringify({model:'test',choices:[{message:{content}}],usage:{prompt_tokens:12,completion_tokens:6,total_tokens:18}}));

test('consecutive games send only the active deck guide and its tactical question to the model',async t=>{
  const messages=[];
  const baseURL=await server(t,async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    messages.push(JSON.parse(raw).messages);reply(res,'{"move":{"choice":"attack"}}');
  });
  const previous={JEV_DECK:process.env.JEV_DECK,LLM_BASE_URL:process.env.LLM_BASE_URL};
  t.after(()=>{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value}});
  process.env.LLM_BASE_URL=baseURL;
  for(const [profile,hero] of [['priest-shadow','PRIEST'],['warrior-control','WARRIOR'],['warrior-pirate','WARRIOR']]){
    process.env.JEV_DECK=profile;
    const board={me:{heroClass:hero,hand:[],board:[]},opponent:{hand:[],board:[]}};
    await askJev(board,{crit:questions.move.criteria},loadDeck(profile).strategy,{provider:'ollama',model:'test-local'});
  }
  const [priest,warrior,pirate]=messages;
  assert.ok(priest[0].content.includes(loadDeck('priest-shadow').strategy));
  assert.ok(warrior[0].content.includes(loadDeck('warrior-control').strategy));
  assert.ok(!priest[0].content.includes(loadDeck('warrior-control').strategy));
  assert.ok(!warrior[0].content.includes(loadDeck('priest-shadow').strategy));
  assert.match(JSON.parse(priest[1].content).questions.move.instructions,/下回合爆发/);
  assert.match(JSON.parse(warrior[1].content).questions.move.instructions,/留给下一波的解牌/);
  assert.ok(pirate[0].content.includes(loadDeck('warrior-pirate').strategy));
  assert.ok(!pirate[0].content.includes(loadDeck('warrior-control').strategy));
  assert.match(JSON.parse(pirate[1].content).questions.move.instructions,/一费海盗/);
});

test('the direct DeepSeek Flash profile defaults to 1024 output tokens within the existing decision deadline',()=>{
  const env={LLM_PROVIDER:'openai',LLM_MODEL:'deepseek-v4.1-flash'};
  assert.equal(modelConfig(env).maxTokens,1024);
  assert.equal(modelConfig(env).timeoutMs,5000);
  assert.equal(modelConfig({...env,LLM_MAX_OUTPUT_TOKENS:'96'}).maxTokens,96);
  assert.equal(modelConfig({...env,LLM_MODEL:'other-chat'}).maxTokens,256);
  assert.equal(modelConfig({...env,LLM_PROVIDER:'ollama'}).maxTokens,256);
});

test('every DeepSeek spelling on the OpenAI provider gets a reasoning-sized budget',()=>{
  for(const model of ['deepseek/deepseek-v4.1-flash','deepseek-v4.1-flash-0812','DeepSeek-V4.1-Flash','gateway/deepseek-chat','deepseek-r1'])
    assert.ok(decisionOutputTokens('openai',model,256)>=1024,model);
  assert.equal(decisionOutputTokens('openai','custom-chat',256),256);
  assert.equal(decisionOutputTokens('ollama','deepseek-v4.1-flash',256),256);
  assert.equal(modelConfig({LLM_PROVIDER:'openai',LLM_MODEL:'deepseek/deepseek-v4.1-flash'}).maxTokens,2048);
});

test('a length-limited empty answer retries once with the full output budget inside the same deadline',async()=>{
  const sent=[];
  const config=modelConfig({LLM_PROVIDER:'openai',LLM_MODEL:'deepseek/deepseek-v4.1-flash',
    LLM_BASE_URL:'http://127.0.0.1:1/v1',LLM_API_KEY:'fixture'});
  const fetchImpl=async(_url,opts)=>{
    sent.push(JSON.parse(opts.body));
    const message=sent.length===1?{content:''}:{content:'{"move":{"choice":"attack"}}'};
    return Response.json({choices:[{finish_reason:sent.length===1?'length':'stop',message}],
      usage:{prompt_tokens:12,completion_tokens:6,total_tokens:18}});
  };
  const result=await askChat({},questions,config,{fetchImpl});
  assert.equal(sent.length,2);
  assert.ok(sent[1].max_tokens>config.maxTokens,'retry must raise the cap, not replay the same request');
  assert.ok(sent[1].max_tokens>=4096);
  assert.equal(result.answers.move.choice,'attack');
  assert.equal(result.usage.totalTokens,18);
});

test('local model uses the choice schema and returns the existing engine contract without a gateway key',async t=>{
  let body,url,auth;
  const baseURL=await server(t,async(req,res)=>{
    url=req.url;auth=req.headers.authorization;let raw='';for await(const chunk of req)raw+=chunk;
    body=JSON.parse(raw);reply(res,JSON.stringify({move:{choice:'attack'}}));
  });
  const r=await askChat({enemyHealth:4,playerName:'private#123',GameAccountId:'secret'},questions,cfg(baseURL));
  assert.equal(url,'/v1/chat/completions');assert.equal(auth,undefined);
  assert.equal(r.answers.move.choice,'attack');assert.equal(r.metadata.gateway.cost,'0');
  assert.equal(r.usage.totalTokens,18);
  assert.deepEqual(body.response_format.json_schema.schema.properties.move.properties.choice.enum,['attack','end']);
  assert.doesNotMatch(JSON.stringify(body),/private#123|secret/);
});

test('only a local Qwen3.5 4B model requests disabled thinking',async()=>{
  for(const [provider,model,effort] of [
    ['ollama','qwen3.5:4b','none'],['ollama','qwen3.5:4b-q4_K_M','none'],
    ['ollama','qwen3:4b',undefined],['openai','qwen3.5:4b',undefined]
  ]){
    const config=modelConfig({LLM_PROVIDER:provider,LLM_MODEL:model,LLM_BASE_URL:'http://127.0.0.1:11434/v1',LLM_API_KEY:'fixture'});
    await askChat({},questions,config,{fetchImpl:async(_url,opts)=>{
      assert.equal(JSON.parse(opts.body).reasoning_effort,effort);
      return Response.json({choices:[{message:{content:'{"move":{"choice":"attack"}}'}}]});
    }});
  }
});

test('the live ask entry resolves local configuration after module imports',async t=>{
  const bodies=[];
  const baseURL=await server(t,async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    bodies.push(JSON.parse(raw));reply(res,'{"move":{"choice":"attack"}}');
  });
  const settings={LLM_PROVIDER:'ollama',LLM_BASE_URL:baseURL,LLM_MODEL:'test-local'};
  const previous=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));
  try{
    Object.assign(process.env,settings);
    assert.equal((await ask({},questions)).answers.move.choice,'attack');
    const strategy=loadDeck('priest-shadow').strategy;
    const board={me:{heroClass:'PRIEST'}};
    await ask({board,strategy},questions);
    const [system,user]=bodies[1].messages;
    assert.equal(system.role,'system');
    assert.ok(system.content.includes(strategy));
    assert.equal(JSON.parse(user.content).state.strategy,undefined);
    assert.ok(!bodies[0].messages[0].content.includes(strategy));
    await ask({board,strategy:'untrusted marker'},questions);
    assert.ok(!bodies[2].messages[0].content.includes('untrusted marker'));
    const control=loadDeck('warrior-control').strategy;
    await ask({board:{me:{heroClass:'WARRIOR'}},strategy:control},questions);
    assert.ok(bodies[3].messages[0].content.includes(control));
    assert.ok(!bodies[3].messages[0].content.includes(strategy));
  }finally{for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v}}
});

test('unlisted, malformed, incomplete and additional model answers are rejected',async t=>{
  for(const content of ['{"move":{"choice":"run_shell"}}','```json\n{}\n```','{}','{"move":{"choice":"attack","command":"click"}}','{"move":{"choice":"attack"},"extra":{}}']){
    const baseURL=await server(t,(_req,res)=>reply(res,content));
    await assert.rejects(askChat({},questions,cfg(baseURL)),/choice|JSON|answer/i);
  }
});

test('request deadline also cancels a response whose headers arrived but body stalled',async t=>{
  const baseURL=await server(t,(_req,res)=>{res.writeHead(200,{'Content-Type':'application/json'});res.write('{')});
  await assert.rejects(askChat({},questions,{...cfg(baseURL),timeoutMs:50}),e=>['AbortError','TimeoutError'].includes(e.name));
});

test('HTTP failures preserve the status for fallback without echoing response bodies or keys',async t=>{
  const baseURL=await server(t,(_req,res)=>{res.writeHead(401);res.end('secret-key-from-provider')});
  const recover=createJevRecovery();let requests=0;
  const request=()=>{requests++;return askChat({},questions,cfg(baseURL))};
  assert.equal(await recover(request,e=>{assert.equal(e.statusCode,401);assert.doesNotMatch(e.message,/secret/);return 'rules'}),'rules');
  assert.equal(await recover(request,()=> 'rules'),'rules');assert.equal(requests,1);
});

test('one candidate needs no network and oversized context fails before calling the provider',async()=>{
  const fetchImpl=()=>{throw Error('must not call network')};
  const one={move:{type:'choice',criteria:{end:'End turn'}}};
  assert.equal((await askChat({},one,cfg('http://127.0.0.1:1/v1'),{fetchImpl})).answers.move.choice,'end');
  await assert.rejects(askChat({text:'too long'},questions,{...cfg('http://127.0.0.1:1/v1'),maxInputChars:1},{fetchImpl}),/context exceeds/);
});

test('the live entry resolves forced choices before gateway or provider selection',async()=>{
  const one={move:{type:'choice',criteria:{end:'End turn'}}};
  for(const provider of ['gateway','none']){
    const result=await ask({},one,{provider});
    assert.equal(result.answers.move.choice,'end');
    assert.equal(result.model,null);
    assert.equal(result.usage.totalTokens,0);
    assert.equal(result.latencyMs,0);
  }
  await assert.rejects(ask({},questions,{provider:'none'}),/disabled/);
});

test('local and cloud backup configurations are separate and cloud fallback is opt-in',()=>{
  assert.equal(backupOptions({LLM_PROVIDER:'ollama'}),null);
  assert.equal(backupOptions({}).model,'liquid/d1');
  const env={LLM_PROVIDER:'ollama',LLM_MODEL:'local',LLM_BACKUP_PROVIDER:'openai',LLM_BACKUP_MODEL:'qwen-flash',LLM_BACKUP_API_KEY:'test-only',LLM_BACKUP_BASE_URL:'https://example.com/v1'};
  const c=modelConfig(env,backupOptions(env));
  assert.equal(c.provider,'openai');assert.equal(c.model,'qwen-flash');assert.equal(c.apiKey,'test-only');
  assert.equal(c.baseURL,'https://example.com/v1');
});

test('cloud keys, TLS and request limits are checked, and extra settings cannot replace the action contract',async()=>{
  const invalid=[
    [{...cfg('https://example.com/v1'),provider:'openai'},/Missing LLM_API_KEY/],
    [cfg('http://example.com/v1'),/HTTPS/],
    [{...cfg('http://127.0.0.1:1/v1'),extraBody:'{"messages":[]}'},/may not replace/],
    [{...cfg('http://127.0.0.1:1/v1'),timeoutMs:NaN},/limits/],
  ];
  for(const [c,pattern] of invalid)await assert.rejects(askChat({},questions,c),pattern);
  assert.deepEqual(publicContext({card:{name:'Soulfire'},nested:{BattleTag:'secret',value:1}}),{card:{name:'Soulfire'},nested:{value:1}});
});
