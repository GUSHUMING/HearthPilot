import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const html=await readFile(new URL('./public/index.html',import.meta.url),'utf8');
const script=await readFile(new URL('./public/app.js',import.meta.url),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const response=(data,ok=true)=>({ok,json:async()=>data});

class Element {
  constructor(tag){this.tag=tag;this.value='';this.textContent='';this.children=[];this.classList={toggle(){}}}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){
    this.replaced=(this.replaced??0)+1;this.children=nodes;
    this.textContent=nodes.map(n=>n.textContent).join('');
    if(this.tag==='select')this.value=nodes[0]?.value??'';
  }
  setAttribute(name,value){this[name]=value}
}

async function dashboard(guest){
  const nodes=new Map();
  for(const match of html.matchAll(/<(\w+)[^<>]*\bid="([^"]+)"[^<>]*>/g)){
    const el=new Element(match[1]);
    el.value=match[0].match(/\bvalue="([^"]*)"/)?.[1]??'';
    nodes.set(match[2],el);
  }
  const get=id=>nodes.get(id);
  get('batch-mode').value='count';
  const requests=[];
  const page={
    data:{guest,games:[],stats:{games:0},guide:'',token:'test',batches:[]},requests,get,
    async overview(){return response(structuredClone(this.data))},
    async post(){return response({ok:true})},
    click:id=>get(id).onclick()
  };
  const doc={getElementById:get,querySelectorAll:()=>[],createElement:tag=>new Element(tag),
    createElementNS:(_ns,tag)=>new Element(tag),createTextNode:value=>({textContent:String(value)})};
  const fetch=async(url,options)=>{
    if(url==='/api/overview')return page.overview();
    requests.push({url,body:JSON.parse(options.body),token:options.headers['X-Lushi-Token']});
    return page.post();
  };
  runInNewContext(script,{document:doc,window:{addEventListener(){},scrollTo(){}},location:{hash:''},fetch,
    requestAnimationFrame:f=>f(),setInterval:f=>{page.poll=f},AbortSignal});
  await tick();
  return page;
}

test('legacy messages use the active environment and identify the main computer',async()=>{
  for(const [label,name] of [['炉石虚拟机','虚拟机'],['游戏沙盒','沙盒']]){
    const app=await dashboard({label,isolated:true,ready:false,running:false,
      reason:'来宾服务未连接，请检查宿主机语言模型。',lastBatch:'隔离来宾机已连接宿主。'});
    assert.equal(app.get('guest-info').textContent,name+'控制服务未连接，请检查主电脑上的语言模型。');
    assert.equal(app.get('batch-result').textContent,name+'已连接主电脑。');
    app.data.guest.reason='来宾批次提前停止';
    await app.poll();await tick();
    assert.doesNotMatch(app.get('guest-info').textContent,/提前停止/);
  }
});

test('offline VMware explains how to restart its guest service',async()=>{
  const app=await dashboard({isolated:false,configured:true,label:'炉石虚拟机',running:false});
  assert.equal(app.get('decktitle').textContent,'等待连接虚拟机');
  assert.equal(app.get('batch-environment').textContent,'虚拟机对战');
  assert.match(app.get('guest-help').textContent,/虚拟机内重启 Windows/);
  assert.equal(app.get('start').disabled,true);
});

test('VMware status separates disconnected, blocked, ready and reconnecting states',async()=>{
  const guest={isolated:true,ready:false,running:false,label:'炉石虚拟机',readinessCode:'reconnect'};
  const app=await dashboard(guest);
  assert.equal(app.get('envpill')['data-tone'],'offline');
  assert.equal(app.get('start').disabled,false);
  assert.match(app.get('guest-info').textContent,/重新连接/);
  assert.equal(app.get('guest-help').hidden,true);
  Object.assign(guest,{readinessCode:'window_capture',reason:'无法读取游戏窗口'});
  app.poll();await tick();
  assert.equal(app.get('envpill')['data-tone'],'warning');
  assert.equal(app.get('start').disabled,true);
  await app.click('start');assert.equal(app.requests.length,0);
  Object.assign(guest,{ready:true,readinessCode:'ready'});
  app.poll();await tick();
  assert.equal(app.get('envpill')['data-tone'],'online');
  assert.equal(app.get('start').disabled,false);
  Object.assign(guest,{ready:false,running:true,readinessCode:'reconnecting',deadline:Date.now()+7200000});
  app.poll();await tick();
  assert.equal(app.get('battle-fields').hidden,true);
  assert.equal(app.get('envpill')['data-tone'],'warning');
  assert.match(app.get('batch-detail').textContent,/剩余 2 小时/);
});

test('deck ID appears in metadata and a running network takes priority over the idle language selection',async()=>{
  const id='1000000001',model='priest-shadow-0.2.0+E421';
  const guest={isolated:true,ready:true,running:false,decisionDriverVersion:2,
    decks:[{id,name:'暗牧 '+id,profile:'priest-shadow',size:30,available:true}],selfplayNetworks:{'priest-shadow':model}};
  const app=await dashboard(guest);
  app.data.model={provider:'openai',name:'deepseek-v4.1-flash'};
  app.poll();await tick();
  app.get('game-driver').value='language';app.get('game-driver').onchange();
  assert.match(app.get('active-model').textContent,/deepseek/);
  Object.assign(guest,{ready:false,running:true,batchDeck:id,batch:{phase:'playing',driver:'auto',decisionModel:model}});
  app.poll();await tick();
  assert.equal(app.get('decktitle').textContent,'暗牧');
  assert.equal(app.get('deck-summary').textContent,'30 张 · ID '+id);
  assert.equal(app.get('active-model').textContent,'策略网络 · '+model);
  assert.match(app.get('active-model').title,/兜底模型.*deepseek/);
});

test('form strip shows the last ten settled results from oldest to newest and opens the correct game',async()=>{
  const app=await dashboard({isolated:true,ready:true});
  app.data.games=Array.from({length:12},(_,i)=>({finishedAt:new Date(Date.now()-i*60000).toISOString(),
    result:i===0?'Tie':i===9?'Loss':'Win',turn:i+1}));
  app.poll();await tick();
  const strip=app.get('form-strip');
  assert.equal(strip.children.length,10);
  assert.equal(strip.children[0].textContent,'负');
  assert.equal(strip.children.at(-1).textContent,'平');
  assert.equal(app.get('form-title').textContent,'近 10 局 · 8 胜');
  app.get('detail').showModal=()=>{};
  strip.children[0].onclick();
  assert.ok(app.get('detail-body').children.some(row=>row.children[0]?.textContent==='结束回合'&&row.children[1].textContent===10));
});

test('game deck dropdown submits a fixed ID or random with the chosen batch limit',async()=>{
  const decks=[{id:'10000000001',name:'暗牧',size:30,profile:'priest-shadow',available:true},{id:'42',name:'战士',size:40,available:true}];
  const app=await dashboard({isolated:true,ready:true,running:false,decks});
  assert.equal(app.get('game-deck').value,decks[0].id);
  await app.click('start');assert.equal(app.requests[0].body.deck,decks[0].id);
  app.get('game-deck').value='random';app.get('game-deck').onchange();
  await app.click('start');assert.equal(app.requests[1].body.deck,'random');
  assert.equal(app.get('decktitle').textContent,'每局随机');
});

test('discard is a fixed-deck candidate and appears in history and guides',async()=>{
  const decks=[{id:'5',name:'弃牌术',size:30,profile:'warlock-discard',available:true}];
  const app=await dashboard({isolated:true,ready:true,running:false,decks,decisionDriverVersion:2,
    candidateNetworks:{'warlock-discard':'warlock-discard-0.1.0+E420'}});
  assert.equal(app.get('candidate-option').textContent,'策略网络 · warlock-discard-0.1.0+E420');
  assert.equal(app.get('candidate-option').disabled,false);
  assert.equal(app.get('selfplay-option').disabled,true);
  assert.equal(html.match(/value="warlock-discard">弃牌术/g)?.length,2);
  app.get('game-driver').value='candidate';
  await app.click('start');
  assert.deepEqual(app.requests[0].body,{count:2,deck:'5',driver:'candidate'});
});
test('trial weights require explicit selection and a fixed supported deck',async()=>{
  const decks=[{id:'1',name:'海盗战',size:30,profile:'warrior-pirate',available:true}];
  const app=await dashboard({isolated:true,ready:true,running:false,decks,decisionDriverVersion:2,
    candidateNetworks:{'warrior-pirate':'warrior-pirate-0.1.0+E435'}});
  assert.equal(app.get('game-driver').value,'auto');
  assert.equal(app.get('candidate-option').disabled,false);
  app.get('game-driver').value='candidate';
  await app.click('start');
  assert.deepEqual(app.requests[0].body,{count:2,deck:'1',driver:'candidate'});
  app.get('game-deck').value='random';app.get('game-deck').onchange();
  assert.equal(app.get('candidate-option').disabled,true);
  assert.equal(app.get('game-driver').value,'auto');
});

test('auto is the default and either fixed deck can select its own network',async()=>{
  const decks=[{id:'1',name:'暗牧',size:30,profile:'priest-shadow',available:true},
    {id:'2',name:'海盗战',size:30,profile:'warrior-pirate',available:true}];
  const app=await dashboard({isolated:true,ready:true,running:false,decks,decisionDriverVersion:2,
    selfplayNetworks:{'priest-shadow':'priest-shadow-0.2.0+E421','warrior-pirate':'warrior-pirate-0.1.0+E435'}});
  assert.equal(app.get('game-driver').value,'auto');
  assert.equal(app.get('selfplay-option').disabled,false);
  app.get('game-driver').value='selfplay';
  await app.click('start');
  assert.deepEqual(app.requests[0].body,{count:2,deck:'1',driver:'selfplay'});
  app.get('game-deck').value='2';app.get('game-deck').onchange();
  assert.equal(app.get('selfplay-option').disabled,false);
  assert.match(app.get('selfplay-option').textContent,/warrior-pirate-0\.1\.0\+E435/);
  await app.click('start');
  assert.deepEqual(app.requests[1].body,{count:2,deck:'2',driver:'selfplay'});
  app.get('game-deck').value='random';app.get('game-deck').onchange();
  await app.click('start');
  assert.deepEqual(app.requests[2].body,{count:2,deck:'random',driver:'auto'});
  Object.assign(app.data.guest,{running:true,ready:false,batch:{phase:'playing',driver:'auto',decisionModel:'warrior-pirate-0.1.0+E435'}});
  app.poll();await tick();
  assert.equal(app.get('driver-field').hidden,true);
  assert.match(app.get('batch-detail').textContent,/策略网络 warrior-pirate-0\.1\.0\+E435/);
});

test('the current deck can be registered again after migrating to another desktop',async()=>{
  const decks=[{id:'1',name:'暗牧',size:30,profile:'priest-shadow',available:true}];
  const app=await dashboard({isolated:true,ready:true,running:false,decks});
  assert.equal(app.get('bind-deck').hidden,false);
  assert.equal(app.get('bind-deck').disabled,false);
  assert.match(app.get('bind-deck').textContent,/重新登记/);
  await app.click('bind-deck');
  assert.deepEqual(app.requests[0],{url:'/api/deck/bind',body:{deck:'1'},token:'test'});
});

test('a timed batch shows its cutoff and prevents duplicate stops while a matched game settles',async()=>{
  const guest={isolated:true,running:true,deadline:Date.now()+60000};
  const app=await dashboard(guest);
  assert.match(app.get('batch-deadline').textContent,/停止匹配时间/);
  assert.equal(app.get('batch-mode').hidden,true);
  app.data.guest.decks=[{id:'1',name:'暗牧',size:30,profile:'priest-shadow',available:true}];
  app.poll();await tick();
  assert.equal(app.get('decktitle').textContent,'批次进行中');
  app.data.guest.batchDeck='random';app.poll();await tick();
  assert.equal(app.get('decktitle').textContent,'每局随机');
  for(const update of [{readinessCode:'stopping'}, {readinessCode:'running',deadline:Date.now()-1}]){
    Object.assign(app.data.guest,update);
    app.poll();await tick();
    assert.match(app.get('envpill').textContent,/等待本局结算/);
    assert.equal(app.get('stop').disabled,true);
    assert.equal(app.get('stop-label').textContent,'本局结束后停止');
    assert.match(app.get('guest-info').textContent,/正常结算/);
    await app.click('stop');
    assert.equal(app.requests.length,0);
  }
});

test('history rate uses every settled result for the selected deck and guide selection is independent',async()=>{
  const app=await dashboard({isolated:true,ready:true});
  const priest='priest-shadow',warrior='warrior-pirate';
  const finishedAt='2026-12-10T18:00:00Z';
  app.data.games=['Win','Loss','Tie','Win'].map((result,i)=>({id:String(i),result,finishedAt,deck:i===3?warrior:priest}));
  app.data.statsByDeck={[priest]:{games:3,wins:1,losses:1,ties:1,winRate:33.3},[warrior]:{games:1,wins:1,losses:0,ties:0,winRate:100}};
  app.data.guides={[priest]:'## 暗牧起手',[warrior]:'## 防战清场'};
  app.data.batches=[{tag:'warrior-batch',profile:warrior,games:2,finishedAt}];
  app.poll();await tick();
  function select(id,value){app.get(id).value=value;app.get(id).onchange()}
  select('history-deck',priest);select('filter','Win');
  assert.equal(app.get('records').children.length,1);assert.equal(app.get('history-rate').textContent,'33.3%');
  assert.match(app.get('history-score').textContent,/1 胜 · 1 负 · 1 平/);
  select('guide-deck',warrior);assert.match(app.get('guide-body').textContent,/防战清场/);
  assert.equal(app.get('review-batch').value,'warrior-batch');assert.equal(app.get('history-deck').value,priest);
  await app.click('review-apply');assert.deepEqual(app.requests[0].body,{tag:'warrior-batch',profile:warrior});
  select('guide-deck',priest);assert.match(app.get('guide-body').textContent,/暗牧起手/);assert.equal(app.get('review-apply').disabled,true);
  app.data.games=[];app.data.statsByDeck[warrior]={games:0,winRate:null};
  app.poll();await tick();select('history-deck',warrior);
  assert.equal(app.get('history-rate').textContent,'—');assert.match(app.get('history-score').textContent,/暂无/);
});

test('offline dashboard can start the sandbox and keeps manual setup instructions beside the active controls',async()=>{
  const app=await dashboard({configured:false,isolated:false,running:false,ready:false,reason:'尚未连接隔离来宾'});
  assert.equal(app.get('start').disabled,true);
  assert.equal(app.get('sandbox').disabled,false);
  assert.match(app.get('guest-help').textContent,/点击“启动沙盒”/);
  assert.equal(app.get('guest-info').textContent,'尚未连接沙盒');
  app.data.guest={isolated:true,ready:false,running:false,reason:'游戏尚未进入套牌选择界面'};
  await app.click('sandbox');
  assert.deepEqual(app.requests.map(r=>r.url),['/api/sandbox/start']);
  assert.equal(app.get('sandbox').hidden,true);
  assert.equal(app.get('start').disabled,false);
  assert.match(app.get('guest-help').textContent,/显示沙盒.*选中要使用的套牌/);
  app.data.guest.reason='模型不可用';
  app.poll();await tick();
  assert.match(app.get('guest-help').textContent,/模型设置/);
});

test('reconnect submits the chosen hours once, an older poll cannot unlock the button and post failure stays visible',async()=>{
  const app=await dashboard({isolated:true,ready:false,running:false,readinessCode:'reconnect',reason:'炉石已掉线',lastBatch:'上一批提前结束'});
  assert.equal(app.get('start-label').textContent,'重新连接并开始');
  const stale=Promise.withResolvers();
  app.overview=()=>stale.promise;
  app.poll();
  app.get('batch-mode').value='hours';app.get('batch-mode').onchange();app.get('hours').value='0.50';
  const pending=Promise.withResolvers();app.post=()=>pending.promise;
  const first=app.click('start');await app.click('start');
  stale.resolve(response({...app.data,guest:{isolated:false,ready:false,running:false}}));
  await tick();
  assert.equal(app.get('start').disabled,true);
  assert.equal(app.get('sandbox').hidden,true);
  assert.match(app.get('feedback').textContent,/正在重新连接/);
  assert.deepEqual(app.requests,[{url:'/api/start',body:{hours:0.5},token:'test'}]);
  app.overview=()=>response(app.data);
  pending.resolve(response({error:'重新连接超时，请在沙盒中检查网络。'},false));await first;
  assert.equal(app.get('start').disabled,false);
  assert.match(app.get('feedback').textContent,/重新连接超时/);
  assert.equal(app.get('batch-result').textContent,'上一批提前结束');
  assert.equal(app.get('hours').value,'0.50');assert.equal(app.get('hours-field').hidden,false);
  app.data.review={running:true,message:'Codex 正在复盘'};
  app.poll();await tick();
  assert.match(app.get('feedback').textContent,/重新连接超时/);
  assert.equal(app.get('start').disabled,false);
});

test('ready start and stop, overview outage and guide errors have independent feedback',async()=>{
  const app=await dashboard({isolated:true,ready:true,running:false,reason:'来宾批次提前停止'});
  assert.match(app.get('guest-info').textContent,/可以匹配/);
  app.data.batches=[{tag:'ranked-test',games:3,finishedAt:'2026-12-10T08:00:00Z'}];
  app.poll();await tick();
  const renders=app.get('review-batch').replaced;
  app.get('count').value='4';
  app.post=()=>{app.data.guest={isolated:true,ready:false,running:true};return response({ok:true})};
  await app.click('start');
  assert.deepEqual(app.requests[0].body,{count:4});assert.equal(app.get('stop').hidden,false);
  assert.equal(app.get('start').disabled,true);assert.equal(app.get('count').disabled,true);
  app.post=()=>response({error:'批次报告缺失'},false);await app.click('review-apply');
  assert.match(app.get('review-feedback').textContent,/批次报告缺失/);
  assert.equal(app.get('feedback').hidden,true);
  assert.equal(app.get('review-batch').replaced,renders);
  app.post=()=>{app.data.guest={isolated:true,ready:true,running:false};return response({ok:true})};
  await app.click('stop');assert.equal(app.requests.at(-1).url,'/api/stop');
  app.overview=()=>response({},false);app.poll();await tick();
  assert.equal(app.get('start').disabled,true);assert.match(app.get('connection-warning').textContent,/无法读取/);
  assert.match(app.get('envpill').textContent,/状态未知/);
  app.overview=()=>response(app.data);app.poll();await tick();
  assert.equal(app.get('start').disabled,false);assert.equal(app.get('connection-warning').hidden,true);
  assert.equal(app.get('count').value,'4');
});

test('menu checks do not imply disconnection and recovery totals are separate from runner restarts',async()=>{
  const batch={phase:'reconnecting',currentGame:3,games:2,wins:1,losses:1,retries:5,automaticRecoveries:3,recoveryReason:'menu_unready'};
  const guest={isolated:true,running:true,readinessCode:'reconnecting',reason:'正在重新连接',batch};
  const app=await dashboard(guest);
  assert.match(app.get('batch-stage').textContent,/第 3 局.*套牌选择页/);
  for(const id of ['batch-stage','guest-info','envpill'])assert.doesNotMatch(app.get(id).textContent,/重连|重新连接/);
  assert.match(app.get('batch-detail').textContent,/重试 5 次.*控制器重启 3 次/);
  batch.recoveryReason='client_disconnected';
  app.poll();await tick();
  assert.match(app.get('envpill').textContent,/正在重连/);
  batch.recoveryReason='unknown';
  app.poll();await tick();
  assert.doesNotMatch(app.get('batch-stage').textContent,/重连|unknown/);
  Object.assign(guest,{running:false,ready:true,readinessCode:'ready',lastBatch:'旧批次'});
  Object.assign(batch,{phase:'stopped',message:'上一批已结算 2 局：未能确认套牌选择页。'});
  app.poll();await tick();
  assert.match(app.get('batch-detail').textContent,/套牌选择页.*重试 5 次.*控制器重启 3 次/);
});

test('overview shows the running game, retry and finished receipt without stale start feedback',async()=>{
  const app=await dashboard({isolated:true,ready:true,running:false});
  const deadline=Date.now()+30*60000;
  const batch={phase:'playing',startedAt:deadline-60*60000,deadline,currentGame:3,games:2,wins:1,losses:1,retries:1};
  app.post=()=>{app.data.guest={isolated:true,running:true,deadline,batch};return response({ok:true})};
  await app.click('start');
  assert.equal(app.get('batch-stage').textContent,'第 3 局 · 对战中');
  assert.match(app.get('batch-score').textContent,/2 局.*1 胜 1 负/);
  assert.match(app.get('batch-detail').textContent,/已重试 1 次/);
  assert.ok(app.get('batch-bar').value>=49&&app.get('batch-bar').value<51);
  app.data.guest={isolated:true,ready:false,running:false,lastBatch:'上一批已结算 0 局：未能进入下一局。',
    canRecoverMatch:true,readinessCode:'deck_menu',batch:{...batch,phase:'stopped',games:0,wins:0,losses:0,finishedAt:Date.now()}};
  app.poll();await tick();
  assert.equal(app.get('envpill').textContent,'未在对战');
  assert.equal(app.get('batch-stage').textContent,'本批已结束');
  assert.match(app.get('batch-detail').textContent,/未能进入下一局/);
  assert.equal(app.get('batch-bar').hidden,true);
  assert.equal(app.get('feedback').hidden,true);
  assert.equal(app.get('start-label').textContent,'恢复并开始');
});

test('batch details separate the pending result, interrupted games and input blockers from normal menu waits',async()=>{
  const batch={phase:'settling',currentGame:8,games:7,wins:3,losses:4,menuWaits:7,inputBlocks:3,interruptedGames:1,
    pendingGames:1,autoCompleted:6,autoTotal:8};
  const app=await dashboard({isolated:true,running:true,readinessCode:'running',batch});
  const detail=app.get('batch-detail').textContent;
  assert.match(detail,/执行中断 1 局.*待核实 1 局.*局间等待 7 次.*输入受阻 3 次.*6\/8.*未满 100 局/);
  assert.doesNotMatch(detail,/客户端断线|游戏恢复已重试|达到 99%/);
});
