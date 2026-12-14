import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {randomInt} from 'node:crypto';
import {combineGames,makeArchiveReader,summarize} from './history.mjs';
import {createDashboard,resolveGuest} from './server.mjs';
import {claimNetworkRequest,networkFile,networkModels,networkPath} from '../vm/batch-driver.mjs';

// Some Windows dynamic port ranges include ports that fetch rejects before connecting.
async function listenForTest(server){
  for(let i=0;i<10;i++){
    server.listen(randomInt(20000,49000),'127.0.0.1');
    try{await once(server,'listening');return}
    catch(error){if(!['EADDRINUSE','EACCES'].includes(error.code)||i===9)throw error}
  }
}

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'lushi-dashboard-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));return dir;
}
test('an installed sandbox with the older service restores its deck page before submitting a batch',async t=>{
  const sandbox=await fixture(t),exchange=join(sandbox,'connection');
  await mkdir(join(sandbox,'seed','src'),{recursive:true});
  await mkdir(exchange);
  await writeFile(join(sandbox,'seed','src','sandbox-recovery.mjs'),'fixture');
  let ready=false;
  const calls=[];
  const server=createDashboard({sandbox,runtime:join(sandbox,'runtime'),guest:async(endpoint,body)=>{
    if(endpoint==='/history')return {games:[]};
    if(endpoint==='/status')return {isolated:true,ready,running:false,readinessVersion:1,
      timedBatches:true,strategyVersion:2,readinessCode:ready?'ready':'deck_menu',
      decks:[{id:'12',profile:'priest-shadow',available:true}]};
    calls.push(endpoint);
    if(endpoint==='/launch-game'){
      const file=join(exchange,'launch-'+body.request+'.json');
      assert.equal(JSON.parse(await readFile(file)).recoverDeck,true);
      ready=true;
      await writeFile(file,JSON.stringify({state:'deck_ready'}));
    }
    if(endpoint==='/start')assert.equal(ready,true);
    return {ok:true};
  }});
  await listenForTest(server);
  t.after(()=>{server.close();server.closeAllConnections()});
  const origin='http://127.0.0.1:'+server.address().port;
  const overview=await (await fetch(origin+'/api/overview')).json();
  assert.equal(overview.guest.canRecoverMatch,true);
  const response=await fetch(origin+'/api/start',{method:'POST',headers:{Origin:origin,'X-Lushi-Token':overview.token,
    'Content-Type':'application/json'},body:JSON.stringify({hours:2,deck:'12'})});
  assert.equal(response.status,200);
  assert.deepEqual(calls,['/launch-game','/start']);
});
test('archived duplicate and incomplete games are excluded; draws join the denominator',async t=>{
  const runtime=await fixture(t);
  for(const suffix of ['00','01']){
    const dir=join(runtime,'ranked-2026-12-10-'+suffix);await mkdir(dir);
    await writeFile(join(dir,'status.json'),JSON.stringify({results:[{ordinal:1,result:'Win',since:'2026-12-10T01:01Z',finishedAt:'2026-12-10T01:02Z'},{ordinal:2,result:'Unknown',finishedAt:'2026-12-10T01:03Z'}]}));
    await writeFile(join(dir,'game-0001-Power.log'),'D 09:01:00.1234 GameState.DebugPrintPower() - CREATE_GAME\nGameEntity');
  }
  const games=await makeArchiveReader(runtime)();
  assert.equal(games.length,1);
  const stats=summarize(combineGames(games,[{...games[0],id:'another',result:'Tie'}]));
  assert.deepEqual([stats.games,stats.wins,stats.ties,stats.winRate],[2,1,1,50]);
});
test('file discovery refuses non-private and malformed IPv4 addresses',async t=>{
  const sandbox=await fixture(t);await mkdir(join(sandbox,'connection'));
  for(const address of ['127.0.0.1','8.8.8.8','192.168.1.4@example.com','localhost']){
    await writeFile(join(sandbox,'connection','guest.json'),JSON.stringify({address}));
    await assert.rejects(resolveGuest({},sandbox));
  }
});
test('VMware discovery reads only the configured workspace state directory',async t=>{
  const state=await fixture(t);
  const sandbox=join(state,'sandbox'),vmware=join(state,'vmware');
  for(const directory of [sandbox,vmware]){
    for(const name of ['connection','secret'])await mkdir(join(directory,name),{recursive:true});
    await writeFile(join(directory,'connection','guest.json'),JSON.stringify({address:directory===vmware?'192.168.50.10':'192.168.50.11'}));
    await writeFile(join(directory,'secret','token.txt'),directory===vmware?'vmware-fixture':'sandbox-fixture');
  }
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>Response.json({ready:true}));
  const guest=await resolveGuest({LUSHI_VMWARE_STATE:vmware});
  assert.deepEqual(await guest('/status'),{ready:true});
  assert.equal(fetchMock.mock.calls[0].arguments[0],'http://192.168.50.10:19761/status');
  assert.equal(fetchMock.mock.calls[0].arguments[1].headers.Authorization,'Bearer vmware-fixture');
});
test('history attributes fixed batches and reviewed ordinals while deduplicating the guest cache',async t=>{
  const runtime=await fixture(t),tag='ranked-2026-12-10T01-00-00-000Z',dir=join(runtime,tag);
  await mkdir(dir);await mkdir(join(runtime,'deck-reviews'));
  const rows=[1,2,3].map(n=>({ordinal:n,gameNumber:n,since:'2026-12-10T01:01Z',finishedAt:'2026-12-10T01:02Z',result:'Win'}));
  rows[1].deck='warrior-control';
  await writeFile(join(dir,'status.json'),JSON.stringify({results:rows}));
  const report={version:2,batch:tag,deck:'priest-shadow',results:[{ordinal:1,result:'Win',decisions:3}]};
  await writeFile(join(runtime,'deck-reviews','a'.repeat(64)+'.json'),JSON.stringify(report));
  const history=makeArchiveReader(runtime);
  const games=await history();
  assert.deepEqual(games.map(g=>g.deck),['priest-shadow','warrior-control',undefined]);
  const stale=games.map(({deck,...g})=>({...g,hero:'PRIEST',environment:'guest'}));
  const merged=combineGames(stale,games);
  assert.equal(merged.length,3);assert.deepEqual(merged.map(g=>g.deck),games.map(g=>g.deck));
  await writeFile(join(dir,'status.json'),JSON.stringify({deck:'random',results:rows}));
  const random=await makeArchiveReader(runtime,{metadataOnly:true})();
  assert.deepEqual(random.map(g=>g.deck),[undefined,'warrior-control',undefined]);
});
test('keeps duplicate card instances separate and only trusts complete matching opening receipts',async t=>{
  const runtime=await fixture(t),game=join(runtime,'ranked-2026-12-10-fixture');
  await mkdir(game);
  const choice={type:'MULLIGAN',entities:[{entityId:2,cardId:'NX2_019'},{entityId:3,cardId:'NX2_019'},{entityId:4,name:'The Coin'}]};
  const plan={action:{type:'MULLIGAN',choiceId:1,replace:[2]},state:{choice}};
  const result={ordinal:1,result:'Win',finishedAt:'2026-12-10T01:02Z'};
  await writeFile(join(game,'status.json'),JSON.stringify({results:[result]}));
  async function opening(receipt){
    await writeFile(join(game,'game-0001-decisions.jsonl'),[plan,{state:{mulliganResult:receipt}}].map(x=>JSON.stringify(x)).join('\n'));
    return (await makeArchiveReader(runtime)())[0].mulligan;
  }
  assert.deepEqual((await opening({choiceId:2,complete:true,kept:[3]})).receipt,null);
  assert.deepEqual((await opening({choiceId:1,complete:false,kept:[3]})).receipt,null);
  const recorded=await opening({choiceId:1,complete:true,kept:[2,3]});
  assert.deepEqual(recorded.plan,{keep:['精神灼烧'],replace:['精神灼烧']});
  assert.deepEqual(recorded.receipt,{keep:['精神灼烧','精神灼烧'],replace:[]});
});
test('overview, guest launch and stop, fixed sandbox launcher and cross-origin controls',async t=>{
  const runtime=await fixture(t),calls=[];
  let running=false,isolated=true,launches=0;
  const game={id:'sandbox-one',result:'Win',finishedAt:'2026-12-10T01:01Z'};
  await mkdir(join(runtime,'connection'));await writeFile(join(runtime,'connection','history.json'),JSON.stringify({games:[game]}));
  const guest=async(endpoint,data)=>{
    if(endpoint==='/status')return {isolated,ready:!running,running,strategyVersion:1};
    if(endpoint==='/history')return {games:[game]};
    calls.push([endpoint,data]);running=endpoint==='/start';return {};
  };
  const server=createDashboard({runtime,sandbox:runtime,guest,launch:async()=>{launches++;return '沙盒正在启动'}});
  await listenForTest(server);t.after(()=>{server.closeAllConnections();server.close()});
  const base='http://127.0.0.1:'+server.address().port;
  const data=await (await fetch(base+'/api/overview')).json();
  assert.equal(data.stats.games,1);assert.equal(data.games[0].environment,'guest');
  const post=(endpoint,body,extra={})=>fetch(base+'/api/'+endpoint,{method:'POST',headers:{origin:base,'x-lushi-token':data.token,'content-type':'application/json',...extra},body:JSON.stringify(body)});
  assert.equal((await post('start',{count:2},{origin:'http://evil.example'})).status,403);
  assert.equal((await post('start',{count:2},{'x-lushi-token':'bad'})).status,403);
  assert.equal((await post('start',{count:0})).status,400);
  assert.equal((await post('start',{count:2})).status,200);
  assert.equal((await post('start',{count:2})).status,409);
  assert.equal((await post('stop',{})).status,200);
  isolated=false;assert.equal((await post('start',{count:1})).status,409);
  assert.equal((await post('sandbox/start',{}, {origin:'https://evil.example'})).status,403);
  assert.equal((await post('sandbox/start',{})).status,200);assert.equal(launches,1);
  assert.deepEqual(calls,[['/start',{count:2,deck:'priest-shadow',strategy:data.guide}],['/stop',{}]]);
});

test('start checks the live sandbox and only lets a supported reconnect dialog through',async t=>{
  const runtime=await fixture(t),starts=[];
  let live={isolated:true,running:false,ready:false,strategyVersion:1,timedBatches:true,
    readinessCode:'reconnect',reason:'来宾批次提前停止，请查看旧日志'};
  const guest=async(path,data,options)=>{
    if(path==='/status')return live;
    if(path==='/history')return {games:[]};
    if(path==='/start'){starts.push({data,options});return {running:true}}
    throw Error('unexpected route');
  };
  const server=createDashboard({runtime,sandbox:runtime,guest});
  await listenForTest(server);
  t.after(()=>{server.closeAllConnections();server.close()});
  const base='http://127.0.0.1:'+server.address().port;
  const overview=async()=>(await fetch(base+'/api/overview')).json();
  const first=await overview();
  const start=()=>fetch(base+'/api/start',{method:'POST',headers:{origin:base,'x-lushi-token':first.token,'content-type':'application/json'},body:JSON.stringify({hours:2})});
  assert.equal(first.guest.readinessCode,'unknown');
  assert.doesNotMatch(first.guest.reason,/来宾|旧日志|提前停止/);
  assert.equal((await start()).status,409);
  live={...live,readinessVersion:1,readinessCode:'model',reason:'来宾服务未连接宿主语言模型。'};
  assert.equal((await overview()).guest.reason,'沙盒控制服务未连接主电脑上的语言模型。');
  live={...live,readinessCode:'menu_required',reason:'打开沙盒窗口并选中狂野暗牧套牌。'};
  assert.equal((await (await start()).json()).error,live.reason);
  live={...live,readinessCode:'reconnect',reason:'炉石已断线，可以重新连接。'};
  assert.equal((await overview()).guest.readinessCode,'reconnect');
  assert.equal((await start()).status,200);
  assert.equal(starts[0].data.hours,2);
  assert.ok(starts[0].options.timeoutMs>=20000);
  live.running=true;
  assert.equal((await start()).status,409);
  assert.equal(starts.length,1);
  live={...live,running:false,ready:true,readinessCode:'ready'};
  assert.equal((await start()).status,200);
  assert.equal(starts.length,2);
});

test('strategy selection validates the deck and forwards the chosen driver to a current guest',async t=>{
  const runtime=await fixture(t),starts=[];
  const decks=[{id:'1',profile:'priest-shadow',available:true},{id:'2',profile:'warrior-control',available:true}];
  const status={isolated:true,ready:true,running:false,strategyVersion:2,decisionDriverVersion:1,
    selfplayNetwork:'priest-shadow-0.1.0',timedBatches:true,decks};
  const guest=async(path,data)=>{
    if(path==='/status')return status;
    if(path==='/history')return {games:[]};
    if(path==='/start'){starts.push(data);return {running:true}}
    throw Error('unexpected route');
  };
  const server=createDashboard({runtime,sandbox:runtime,guest});
  await listenForTest(server);
  t.after(()=>{server.closeAllConnections();server.close()});
  const base='http://127.0.0.1:'+server.address().port;
  const overview=await (await fetch(base+'/api/overview')).json();
  const start=(deck,driver)=>fetch(base+'/api/start',{method:'POST',
    headers:{origin:base,'x-lushi-token':overview.token,'content-type':'application/json'},body:JSON.stringify({hours:4,deck,driver})});
  assert.equal(overview.guest.selfplayNetwork,'priest-shadow-0.1.0');
  assert.equal((await start('2','selfplay')).status,400);
  assert.equal((await start('random','selfplay')).status,400);
  assert.equal((await start('1','other')).status,400);
  assert.equal((await start('1','selfplay')).status,200);
  assert.equal((await start('random')).status,200);
  assert.deepEqual(starts.map(({deck,driver,hours})=>({deck,driver,hours})),[
    {deck:'1',driver:'selfplay',hours:4},{deck:'random',driver:'language',hours:4}
  ]);
  status.selfplayNetwork=null;
  assert.equal((await start('1','selfplay')).status,409);
  decks.push({id:'3',profile:'warrior-pirate',available:true});
  status.candidateNetworks={'warrior-pirate':'warrior-pirate-0.1.0+E380'};
  assert.equal((await start('3','candidate')).status,409);
  status.decisionDriverVersion=2;
  assert.equal((await start('3','candidate')).status,409,'reject a stale E380 guest');
  status.candidateNetworks={'warrior-pirate':'warrior-pirate-0.1.0+E404'};
  assert.equal((await start('random','candidate')).status,409);
  assert.equal((await start('2','candidate')).status,409);
  assert.equal((await start('3','candidate')).status,200);
  assert.equal(starts.at(-1).driver,'candidate');
  assert.match(starts.at(-1).pirateStrategy,/海盗/);
  assert.equal(starts.at(-1).warriorStrategy,undefined);
  decks.push({id:'4',profile:'warrior-pirate-rage',available:true});
  status.candidateNetworks['warrior-pirate-rage']='warrior-pirate-rage-0.1.0+E406';
  assert.equal((await start('4','candidate')).status,200);
  assert.equal(starts.at(-1).pirateStrategy,undefined);
  assert.match(starts.at(-1).rageStrategy,/过载/);
  decks.push({id:'5',profile:'warlock-discard',available:true});
  assert.equal((await start('5','candidate')).status,409);
  status.candidateNetworks['warlock-discard']='warlock-discard-0.1.0+E420';
  assert.equal((await start('5','candidate')).status,200);
  assert.equal(starts.at(-1).rageStrategy,undefined);
  assert.equal(starts.at(-1).discardStrategy,overview.guides['warlock-discard']);
  assert.match(starts.at(-1).discardStrategy,/Soul Barrage/);
});

test('the installed pre-selector guest gets only the matching one-time network request',async t=>{
  const sandbox=await fixture(t),exchange=join(sandbox,'connection');
  await mkdir(exchange);
  await mkdir(join(sandbox,'seed','models','selfplay'),{recursive:true});
  await writeFile(join(exchange,'guest.json'),'{}');
  await writeFile(join(exchange,'batch-driver-version.txt'),'1');
  await writeFile(join(sandbox,'seed',networkFile),'{}');
  const starts=[];
  const guest=async(path,data)=>{
    if(path==='/status')return {isolated:true,ready:true,strategyVersion:2,timedBatches:true,
      decks:[{id:'1',profile:'priest-shadow',available:true},{id:'2',profile:'warrior-control',available:true}]};
    if(path==='/history')return {games:[]};
    if(path==='/start'){
      assert.equal(data.driver,undefined);
      starts.push(await claimNetworkRequest(exchange,{deck:data.deck,count:data.count,deadline:null}));
      return {running:true};
    }
    throw Error('unexpected route');
  };
  const server=createDashboard({runtime:sandbox,sandbox,guest});
  await listenForTest(server);
  t.after(()=>{server.closeAllConnections();server.close()});
  const base='http://127.0.0.1:'+server.address().port;
  const overview=await (await fetch(base+'/api/overview')).json();
  const start=(driver,deck='1')=>fetch(base+'/api/start',{method:'POST',
    headers:{origin:base,'x-lushi-token':overview.token,'content-type':'application/json'},body:JSON.stringify({count:3,deck,driver})});
  assert.equal(overview.guest.selfplayNetwork,'priest-shadow-0.1.0');
  assert.equal((await start('selfplay')).status,200);
  assert.equal((await start('language')).status,200);
  assert.deepEqual(starts,[true,false]);
  for(const model of Object.values(networkModels))await writeFile(join(sandbox,'seed',networkPath(model)),'{}');
  await writeFile(join(exchange,'batch-driver-version.txt'),'2');
  assert.deepEqual((await (await fetch(base+'/api/overview')).json()).guest.selfplayNetworks,networkModels);
  assert.equal((await start('auto','random')).status,200);
  assert.equal((await start('selfplay','2')).status,200);
  assert.deepEqual(starts,[true,false,'auto','selfplay']);
});
