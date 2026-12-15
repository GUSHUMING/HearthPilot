import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {createGuestController} from '../vm/guest-service.mjs';

const ready={ready:true},offline={ready:false,reconnectAvailable:true};

function fixture(overrides={}){
  const done=Promise.withResolvers();
  const calls={menu:0,tags:0,reconnect:0,run:0,saved:0};
  const state={menu:ready,models:[{name:'fixture'}],elapsed:0};
  const control=createGuestController({
    model:'fixture',deck:'priest-shadow',previous:'上一批触发六连败保护。',
    readMenu:async()=>{calls.menu++;return state.menu},
    fetchTags:async()=>{calls.tags++;return Response.json({models:state.models})},
    reconnect:async()=>{calls.reconnect++;return {clicked:true}},
    now:()=>state.elapsed,wait:async ms=>{state.elapsed+=ms},
    saveStrategy:async()=>{calls.saved++},
    runBatch:async({onSpawn})=>{calls.run++;onSpawn();return done.promise},
    signalStop:async()=>{},runProbe:async()=>{},...overrides
  });
  return {control,calls,state,done};
}

test('VMware without the host relay can run a verified fixed deck using local policy only',async()=>{
  let started;
  const {control}=fixture({
    allowNetworkOnly:true,
    fetchTags:async()=>{throw Error('relay unavailable')},
    catalog:async()=>[{id:'1',binding:{},profile:'priest-shadow'}],
    networkReady:async profile=>profile==='priest-shadow',
    runBatch:async request=>{started=request}
  });
  const status=await control.status();
  assert.equal(status.ready,true);
  assert.equal(status.networkOnly,true);
  await assert.rejects(control.start(1,undefined,undefined,'1',undefined,'language'),/主电脑上的语言模型/);
  await assert.rejects(control.start(1,undefined,undefined,'random',undefined,'auto'),/固定套牌/);
  await control.start(1,undefined,undefined,'1',undefined,'auto');
  assert.equal(started.driver,'selfplay');
  assert.equal(started.networkOnly,true);
  assert.equal(started.selection,'1');
});

test('offline auto accepts a fixed discard deck only with verified E420 weights',async()=>{
  let started,verified=false;
  const {control}=fixture({
    allowNetworkOnly:true,fetchTags:async()=>{throw Error('offline')},
    catalog:async()=>[{id:'42',binding:{},profile:'warlock-discard'}],
    candidateReady:async()=>true,
    networkReady:async profile=>profile==='warlock-discard'&&verified,
    runBatch:async request=>{started=request}
  });
  await assert.rejects(control.start(1,undefined,undefined,'42',undefined,'auto'),/固定套牌/);
  verified=true;
  await control.start(1,undefined,undefined,'42',undefined,'auto');
  assert.equal(started.driver,'selfplay');
  assert.equal(started.networkOnly,true);
  await yieldTurn();
  started=null;
  await control.start(undefined,undefined,undefined,'42',undefined,'auto',undefined,undefined,undefined,
    {selection:'42',driver:'auto',deadline:Date.now()+60000});
  assert.equal(started.driver,'selfplay');
  assert.equal(started.networkOnly,true);
});

test('idle status is read-only and reports the current menu independently of previous failures',async()=>{
  const {control,state,calls}=fixture();
  state.menu=offline;
  const [a,b]=await Promise.all([control.status(),control.status()]);
  assert.deepEqual(a,b);
  assert.equal(a.isolated,true);assert.equal(a.readinessVersion,1);
  assert.equal(a.readinessCode,'reconnect');assert.equal(a.ready,false);assert.equal(a.running,false);
  assert.match(a.lastBatch,/六连败/);assert.doesNotMatch(a.reason,/六连败/);
  assert.deepEqual(calls,{menu:1,tags:1,reconnect:0,run:0,saved:0});
  state.menu=ready;
  const restored=await control.status();
  assert.equal(restored.readinessCode,'ready');assert.match(restored.reason,/套牌/);
  assert.equal(restored.lastBatch,a.lastBatch);
});
test('a random batch refreshes each deck prompt in its own profile before running',async()=>{
  const saved=[],started=[];
  const finished=Promise.withResolvers();
  const {control}=fixture({
    catalog:async()=>[{id:'1',profile:'priest-shadow',binding:{}},{id:'2',profile:'warrior-pirate-rage',binding:{}}],
    saveStrategy:async (guide,profile)=>saved.push([profile,guide]),
    runBatch:async ({selection})=>{started.push(selection);await finished.promise}
  });
  await control.start(2,'暗牧的爆发顺序',undefined,'random',undefined,'auto',undefined,'海盗战 2 攻略');
  assert.deepEqual(saved,[['priest-shadow','暗牧的爆发顺序'],['warrior-pirate-rage','海盗战 2 攻略']]);
  assert.deepEqual(started,['random']);
  assert.equal((await control.status()).batchDeck,'random');
  finished.resolve();
  await yieldTurn();
  assert.equal((await control.status()).batchDeck,undefined);
});

test('discard guide and fixed candidate stay separate from warrior strategies',async()=>{
  const started=[],saved=[];
  const {control}=fixture({
    catalog:async()=>[{id:'5',profile:'warlock-discard',binding:{}}],
    candidateReady:async profile=>profile==='warlock-discard',
    saveStrategy:async (text,profile)=>saved.push([profile,text]),
    runBatch:async ({selection,driver})=>started.push({selection,driver})
  });
  await control.start(1,undefined,undefined,'5',undefined,'candidate',undefined,undefined,'discard guide');
  assert.deepEqual(saved,[['warlock-discard','discard guide']]);
  assert.deepEqual(started,[{selection:'5',driver:'candidate'}]);
});
test('candidate mode requires its own installed profile and saves the pirate guide separately',async()=>{
  const started=[],saved=[];
  const {control}=fixture({
    catalog:async()=>[{id:'1',profile:'warrior-pirate',binding:{}},{id:'2',profile:'warrior-pirate-rage',binding:{}}],
    candidateReady:async profile=>profile==='warrior-pirate',
    saveStrategy:async (text,profile)=>saved.push([profile,text]),
    runBatch:async ({selection,driver})=>started.push({selection,driver})
  });
  const start=deck=>control.start(1,undefined,undefined,deck,undefined,'candidate','guide');
  assert.deepEqual((await control.status()).candidateNetworks,{'warrior-pirate':'warrior-pirate-0.1.0+E435'});
  await assert.rejects(start('random'),/固定套牌/);
  await assert.rejects(start('2'),/已安装策略网络/);
  await start('1');
  assert.deepEqual(started,[{selection:'1',driver:'candidate'}]);
  assert.deepEqual(saved,[['warrior-pirate','guide']]);
});

test('network batches require the selected deck’s weights and allow automatic random play',async()=>{
  const started=[];
  const finished=Promise.withResolvers();
  let available=false;
  const {control}=fixture({
    catalog:async()=>[{id:'1',profile:'priest-shadow',binding:{}},{id:'2',profile:'warrior-pirate-rage',binding:{}}],
    networkReady:async profile=>available&&profile==='warrior-pirate-rage',
    runBatch:async ({selection,deadline,driver})=>{started.push({selection,deadline,driver});await finished.promise}
  });
  const start=deck=>control.start(undefined,'guide',4,deck,undefined,'selfplay');
  await assert.rejects(start('2'),/已安装策略网络/);
  available=true;
  await assert.rejects(start('1'),/已安装策略网络/);
  await assert.rejects(start('random'),/固定套牌/);
  assert.equal(started.length,0);
  const before=Date.now();
  await start('2');
  assert.equal((await control.status()).batchDriver,'selfplay');
  assert.equal(started[0].driver,'selfplay');
  assert.equal(started[0].selection,'2');
  assert.ok(started[0].deadline>=before+14400000);
  finished.resolve();
  await yieldTurn();
  await control.start(1,'guide',undefined,'random',undefined,'auto');
  assert.equal(started[1].driver,'auto');
});

test('a previously ready status never authorizes start if the model, window or deck is now unavailable',async()=>{
  const {control,state,calls}=fixture();
  assert.equal((await control.status()).ready,true);
  state.models=[];
  assert.equal((await control.status()).readinessCode,'model_missing');
  await assert.rejects(control.start(1,'guide'),/模型名称/);
  state.models=[{name:'fixture'}];
  state.menu={ready:false};
  await assert.rejects(control.start(1,'guide'),/天梯套牌选择页/);
  assert.equal(calls.saved+calls.run+calls.reconnect,0);
  for(const [error,code] of [['hearthstone_not_running','game_window'],['ranked_menu_requires_16_9','aspect_ratio'],['printwindow_failed','window_capture']]){
    const {control}=fixture({readMenu:async()=>{throw Error(error)}});
    assert.equal((await control.status()).readinessCode,code);
  }
  const wrongDeck=fixture({deck:'warlock-zoo'});
  await assert.rejects(wrongDeck.control.start(1),/配置可用套牌/);
  assert.equal(wrongDeck.calls.menu+wrongDeck.calls.reconnect+wrongDeck.calls.run,0);
  const unavailable=fixture({fetchTags:async()=>Response.json({},{status:503})});
  assert.equal((await unavailable.control.status()).readinessCode,'model_connection');
});

test('start reserves one batch during reconnect and checks both the model and the recovered menu',async()=>{
  const clickStarted=Promise.withResolvers(),clickDone=Promise.withResolvers();
  let clicks=0;
  const {control,state,calls,done}=fixture({reconnect:async()=>{
    clicks++;clickStarted.resolve();await clickDone.promise;state.menu=ready;return {clicked:true};
  }});
  state.menu=offline;
  const accepted=control.start(2,'guide');
  await clickStarted.promise;
  const busy=await control.status();
  assert.equal(busy.running,true);assert.equal(busy.readinessCode,'reconnecting');
  await assert.rejects(control.start(1),/正在执行任务/);
  await assert.rejects(control.probe(),/批次结束/);
  clickDone.resolve();
  assert.deepEqual(await accepted,{running:true});
  assert.equal(clicks,1);assert.equal(calls.tags,2);assert.equal(calls.menu,3);
  assert.equal(calls.saved,1);assert.equal(calls.run,1);
  assert.equal((await control.status()).readinessCode,'running');
  assert.equal(calls.menu,3);
  done.resolve('本次已结束');await yieldTurn();
  assert.equal((await control.status()).lastBatch,'本次已结束');
});

test('a changed dialog is never clicked again and an unsuccessful reconnect times out without launching',async()=>{
  const gone=fixture({reconnect:async()=>{gone.state.menu={ready:false};return {clicked:false}}});
  gone.state.menu=offline;
  await assert.rejects(gone.control.start(1),/关闭结算或其他弹窗/);
  assert.equal(gone.calls.run,0);
  const {control,state,calls}=fixture();
  state.menu=offline;
  await assert.rejects(control.start(1,'guide'),/回到狂野天梯/);
  assert.equal(calls.reconnect,1);assert.equal(state.elapsed,15000);
  assert.equal(calls.run+calls.saved,0);
  assert.equal((await control.status()).running,false);
});

test('model disappearance or a stop during reconnect prevents a runner launch',async()=>{
  const lost=fixture({reconnect:async()=>{
    lost.state.menu=ready;lost.state.models=[];return {clicked:true};
  }});
  lost.state.menu=offline;
  await assert.rejects(lost.control.start(1,'guide'),/找不到所选模型/);
  assert.equal(lost.calls.run+lost.calls.saved,0);
  const cancelled=fixture({wait:async()=>{await cancelled.control.stop()}});
  cancelled.state.menu=offline;
  await assert.rejects(cancelled.control.start(1,'guide'),/已取消/);
  assert.equal(cancelled.calls.run+cancelled.calls.saved,0);
});

test('preflight failure after acknowledgement is reported with the last batch and frees the reservation',async()=>{
  const preflight=Promise.withResolvers();
  const {control}=fixture({runBatch:async()=>preflight.promise});
  assert.deepEqual(await control.start(1),{running:true});
  assert.equal((await control.status()).readinessCode,'preparing');
  preflight.reject(Error('模型未通过实战决策预检。'));await yieldTurn();
  const result=await control.status();
  assert.equal(result.running,false);assert.equal(result.ready,true);
  assert.match(result.lastBatch,/实战决策预检/);assert.doesNotMatch(result.reason,/预检/);
});
