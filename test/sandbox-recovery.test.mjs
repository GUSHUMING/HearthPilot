import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverSandbox,queueOffsets,safeSettledMenu,safeStalledQueue,queueMatchTimeoutMs,stableDeckRead,previousSessionIdle,safeDeckRescan,
  activeQueueUpdates,queueWaitingDeadline} from '../src/sandbox-recovery.mjs';
import {mkdtemp,writeFile,appendFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('deck recovery rechecks the queue, completed game and fresh client before relaunch or substitution',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-deck-rescan-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const name of ['Decks.log','BattleNet.log'])await writeFile(join(dir,name),'');
  const source=join(dir,'Power.log'),guard={dir,offsets:[0,0]};
  const deps={getSession:async()=>dir,getGame:async()=>({source,state:{status:'COMPLETE',gameNumber:4}}),
    getScene:async()=>'TOURNAMENT',readMenu:async()=>({ready:true}),rejected:async()=>false};
  const batch={currentGame:2,games:1,lastSettled:{number:4,source,offsets:guard.offsets},results:[{ordinal:1,gameNumber:4,result:'Win'}]};
  assert.ok(await safeDeckRescan(batch,guard,deps));
  assert.ok(await safeDeckRescan({games:0},guard,deps));
  assert.ok(await safeDeckRescan(batch,guard,{...deps,getGame:async()=>{throw Error('No Power.log found')},getSession:async()=>dir+'-missing'})===false);
  assert.ok(await safeDeckRescan({...batch,lastSettled:null},guard,{...deps,getGame:async()=>{throw Error('No Power.log found')}}));
  for(const extra of [{rejected:async()=>true},{readMenu:async()=>({ready:true,reconnectAvailable:true})},
    {getScene:async()=>'GAMEPLAY'},{getGame:async()=>({source,state:{status:'RUNNING',gameNumber:5}})}])
    assert.equal(await safeDeckRescan(batch,guard,{...deps,...extra}),false);
  await appendFile(join(dir,'BattleNet.log'),'QueueMatchmakingRequest');
  assert.equal(await safeDeckRescan(batch,guard,deps),false);
});

test('an older unfinished log is stale only on a fresh, stable, unqueued deck screen',async t=>{
  const root=await mkdtemp(join(tmpdir(),'lushi-session-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const dir=join(root,'Hearthstone_2026_12_14_01_17_32');
  const source=join(root,'Hearthstone_2026_12_13_20_06_08','Power.log');
  const game={source,state:{status:'RUNNING'}};
  const {mkdir}=await import('node:fs/promises');
  await mkdir(dir);
  let reads=0;
  const check=(batch={},extra={},snapshot=game)=>previousSessionIdle(snapshot,batch,{
    getSession:async()=>dir,getScene:async()=>'TOURNAMENT',delay:async()=>{},
    readMenu:async()=>{reads++;return {ready:true}},...extra});
  assert.equal(await check(),false);
  for(const name of ['Decks.log','BattleNet.log'])await writeFile(join(dir,name),'login');
  assert.equal(await check(),true);
  assert.equal(reads,2);
  for(const batch of [{queuePending:true},{trackedGame:{}},{pendingSettlement:{}}])assert.equal(await check(batch),false);
  for(const extra of [{getScene:async()=>'GAMEPLAY'},{stopping:async()=>true},
    {readMenu:async()=>({ready:true,reconnectAvailable:true})},{readMenu:async()=>({ready:false})}])
    assert.equal(await check({},extra),false);
  for(const other of [dir,join(root,'Hearthstone_2026_12_15_00_00_00'),join(root,'unknown')])
    assert.equal(await check({},{},{...game,source:join(other,'Power.log')}),false);
  for(const [name,text] of [['Decks.log','Finding Game With Deck:'],['BattleNet.log','QueueMatchmakingRequest']]){
    assert.equal(await check({},{delay:()=>appendFile(join(dir,name),text)}),false);
    await writeFile(join(dir,name),'login');
  }
  assert.equal(await check({},{delay:()=>writeFile(join(dir,'Power.log'),'new game')}),false);
});

function run(screens,options={}){
  const actions=[];
  let index=0;
  const result=recoverSandbox({
    observe:async()=>screens[Math.min(index++,screens.length-1)],
    enter:async scene=>actions.push(scene),
    reconnect:async()=>actions.push('reconnect'),
    relaunch:async()=>{actions.push('relaunch');return true},
    stopping:async()=>false,wait:async()=>{},...options
  });
  return {actions,result};
}

test('an idle journal can recover via one restart and confirmed login and hub scenes',async()=>{
  const runState=run([{scene:'JOURNAL'},{scene:'LOGIN'},{scene:'HUB'},{ready:true}]);
  assert.equal(await runState.result,'ready');
  assert.deepEqual(runState.actions,['relaunch','LOGIN','HUB']);
});

test('an already matched game can be resumed only after this runner tried matchmaking',async()=>{
  const screen={scene:'GAMEPLAY',playing:true};
  const pending=run([screen],{mayHaveMatched:true});
  const idle=run([screen]);
  assert.equal(await pending.result,'playing');
  assert.equal(await idle.result,'blocked');
  assert.deepEqual(pending.actions,[]);
});

test('during a confirmed disconnect the current match can rejoin after relaunch',async()=>{
  const game=run([{scene:'GAMEPLAY',playing:true},{scene:'LOGIN'},{scene:'GAMEPLAY',playing:true}],
    {mayHaveMatched:true,reconnectGame:true});
  assert.equal(await game.result,'playing');
  assert.deepEqual(game.actions,['relaunch','LOGIN']);
});

test('recovery never relaunches an ambiguous pending queue and rechecks cancellation',async()=>{
  const pending=run([{scene:'TOURNAMENT'}],{mayHaveMatched:true});
  assert.equal(await pending.result,'failed');
  assert.deepEqual(pending.actions,[]);
  let count=0;
  const cancelled=run([{missing:true}],{stopping:async()=>++count>1});
  assert.equal(await cancelled.result,'stopped');
  assert.deepEqual(cancelled.actions,[]);
});

test('confirmed matchmaking denial takes precedence over the Play button behind its dialog',async()=>{
  const blocked={scene:'TOURNAMENT',ready:true,matchRejected:true};
  const recovered=run([blocked,{scene:'LOGIN'},{ready:true}],{mayHaveMatched:true});
  assert.equal(await recovered.result,'ready');
  assert.deepEqual(recovered.actions,['relaunch','LOGIN']);
  const stillBlocked=run([blocked],{mayHaveMatched:true});
  assert.equal(await stillBlocked.result,'failed');
  assert.deepEqual(stillBlocked.actions,['relaunch']);
});

test('a slow login leaves attempts to open constructed play after reaching the hub',async()=>{
  const screens=Array.from({length:10},()=>({scene:'LOGIN'}));
  const recovered=run([...screens,{scene:'HUB'},{scene:'TOURNAMENT',ready:true}]);
  assert.equal(await recovered.result,'ready');
  assert.deepEqual(recovered.actions,[...Array(8).fill('LOGIN'),'HUB']);
});

test('the launcher restarts an idle client once without touching a pending or active game',async()=>{
  const deck={scene:'TOURNAMENT',ready:true};
  const restarted=run([deck,{scene:'HUB'},deck],{restartIdle:true});
  assert.equal(await restarted.result,'ready');
  assert.deepEqual(restarted.actions,['relaunch','HUB']);
  for(const screen of [{scene:'TOURNAMENT'},{scene:'GAMEPLAY',ready:true},{scene:'GAMEPLAY',playing:true}]){
    const blocked=run([screen],{restartIdle:true});
    assert.equal(await blocked.result,'blocked');
    assert.deepEqual(blocked.actions,[]);
  }
});

test('after a single restart the recovery can navigate back from the journal',async()=>{
  const recovered=run([{scene:'JOURNAL'},{scene:'LOGIN'},{scene:'HUB'},{scene:'JOURNAL'},
    {scene:'HUB'},{scene:'TOURNAMENT',ready:true}],{restartIdle:true});
  assert.equal(await recovered.result,'ready');
  assert.deepEqual(recovered.actions,['relaunch','LOGIN','HUB','JOURNAL','HUB']);
});

test('a missing client can restart even if the previous scene log ends in gameplay',async()=>{
  const recovery=run([{scene:'GAMEPLAY',missing:true},{scene:'TOURNAMENT',ready:true}],{restartIdle:true});
  assert.equal(await recovery.result,'ready');
  assert.deepEqual(recovery.actions,['relaunch']);
});

test('transient Play, capture error and wrong title cannot confirm the next deck',async()=>{
  const ready={ready:true,title:'wanted'};
  const screens=[ready,null,ready,{ready:true,title:'other'},ready,ready];
  const read=async()=>{const screen=screens.shift();if(!screen)throw Error('capture');return screen};
  const accept=m=>m.title==='wanted';
  assert.equal(await stableDeckRead(read,accept,()=>false,async()=>{}),ready);
  assert.equal(screens.length,0);
  await assert.rejects(stableDeckRead(async()=>({ready:true,title:'other'}),accept,()=>false,async()=>{}));
  await assert.rejects(stableDeckRead(async()=>ready,accept,()=>true,async()=>{}));
});

test('only confirmed postgame menus get one dismissal before a bounded restart',async()=>{
  const blocked={scene:'TOURNAMENT',ready:false},ready={scene:'TOURNAMENT',ready:true};
  for(const [screens,pending,expected,actions] of [
    [[blocked,blocked,ready],false,'ready',[]],
    [[blocked,blocked,blocked,ready],false,'ready',['dismiss']],
    [[...Array(6).fill(blocked),{scene:'HUB'},ready],false,'ready',['dismiss','restart']],
    [[blocked],false,'failed',['dismiss','restart']],
    [[blocked],true,'failed',[]],
    [[{scene:'TOURNAMENT'}],false,'failed',[]],
    [[{scene:'GAMEPLAY',playing:true}],false,'blocked',[]]
  ]){
    const events=[];
    const result=run(screens,{mayHaveMatched:pending,settledMenu:{
      dismiss:()=>events.push('dismiss'),restart:()=>events.push('restart')
    }});
    assert.equal(await result.result,expected);
    assert.deepEqual(events,actions);
  }
});

test('postgame intervention requires the same completed game and unchanged queue logs',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'settled-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const decks=join(dir,'Decks.log'),bnet=join(dir,'BattleNet.log');
  await writeFile(decks,'Finding Game With Deck:\n');
  await writeFile(bnet,'QueueMatchmakingRequest\n');
  const source=join(dir,'Power.log'),offsets=await queueOffsets(dir);
  const batch={games:2,currentGame:3,results:[{ordinal:2,result:'Win',gameNumber:9}],lastSettled:{number:9,source,offsets}};
  const deps={getScene:()=> 'TOURNAMENT',getGame:()=>({source,state:{status:'COMPLETE',gameNumber:9}}),getSession:()=>dir};
  assert.equal(await safeSettledMenu(batch,deps),true);
  for(const change of [{queuePending:true},{trackedGame:{}},{currentGame:2},{lastSettled:null}]){
    assert.equal(await safeSettledMenu({...batch,...change},deps),false);
  }
  for(const change of [{getScene:()=> 'GAMEPLAY'},{getGame:()=>({source,state:{status:'RUNNING',gameNumber:9}})},
    {getGame:()=>({source,state:{status:'COMPLETE',gameNumber:10}})}]){
    assert.equal(await safeSettledMenu(batch,{...deps,...change}),false);
  }
  await appendFile(bnet,'unrelated heartbeat\n');
  assert.equal(await safeSettledMenu(batch,deps),true);
  await appendFile(bnet,'QueueMatchmakingRequest\n');
  assert.equal(await safeSettledMenu(batch,deps),false);
  batch.lastSettled.offsets=await queueOffsets(dir);
  await appendFile(decks,'Finding Game With Deck:\n');
  assert.equal(await safeSettledMenu(batch,deps),false);
  await writeFile(decks,'');
  assert.equal(await safeSettledMenu(batch,deps),false);
});

test('stalled matching can close the client only after a result and the same completed game',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'stalled-queue-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const decks=join(dir,'Decks.log'),battleNet=join(dir,'BattleNet.log'),source=join(dir,'Power.log');
  const request='Sending new Blizzard.GameService.Protocol.Matchmaking.V2.Client.QueueMatchmakingRequest\n';
  const notification='Received Blizzard.GameService.Protocol.Matchmaking.V2.Client.MatchmakingResultNotification\n';
  await writeFile(decks,'');
  await writeFile(battleNet,notification);
  const queuedAt=Date.now()-queueMatchTimeoutMs;
  const batch={queuePending:true,queueSession:dir,queueStartedAt:new Date(queuedAt).toISOString(),
    queueBaseline:{source,number:44},queueOffsets:await queueOffsets(dir)};
  const deps={getSession:()=>dir,getScene:()=> 'TOURNAMENT',getMenu:()=>({ready:true}),
    getGame:()=>({source,state:{status:'COMPLETE',gameNumber:44}}),now:()=>queuedAt+queueMatchTimeoutMs};
  await appendFile(decks,'Finding Game With Deck: 1000000001\n');
  await appendFile(battleNet,request);
  assert.equal(await safeStalledQueue(batch,deps),false);
  await appendFile(battleNet,notification);
  assert.equal(await safeStalledQueue(batch,deps),true);
  for(const change of [{getScene:()=> 'GAMEPLAY'},{getSession:()=>dir+'-new'},
    {getMenu:()=>({ready:false})},{getMenu:()=>({ready:true,reconnectAvailable:true})},
    {now:()=>queuedAt+queueMatchTimeoutMs-1},
    {getGame:()=>({source,state:{status:'RUNNING',gameNumber:45}})},
    {getGame:()=>({source,state:{status:'COMPLETE',gameNumber:45}})}]){
    assert.equal(await safeStalledQueue(batch,{...deps,...change}),false);
  }
  assert.equal(await safeStalledQueue({...batch,pendingSettlement:{}},deps),false);
  await appendFile(battleNet,request);
  assert.equal(await safeStalledQueue(batch,deps),false);
});

test('after a completed process restart recovery returns from the collection without restarting again',async()=>{
  const deck={scene:'TOURNAMENT',ready:true};
  const {actions,result}=run([{scene:'COLLECTIONMANAGER'},{scene:'HUB'},deck],{afterClientRestart:true});
  assert.equal(await result,'ready');
  assert.deepEqual(actions,['COLLECTIONMANAGER','HUB']);
});

test('only updates for the current uncompleted queue extend the 150 second wait, up to fifteen minutes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'active-queue-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'BattleNet.log');
  const protocol='Blizzard.GameService.Protocol.Matchmaking.V2.Client.';
  const old=protocol+'QueueUpdateNotification\n';
  await writeFile(path,old);
  const offset=Buffer.byteLength(old);
  assert.equal(await activeQueueUpdates(dir,offset),0);
  await appendFile(path,'Sending new '+protocol+'QueueMatchmakingRequest\n'+old+old);
  assert.equal(await activeQueueUpdates(dir,offset),2);
  assert.equal(queueWaitingDeadline(0),150_000);
  assert.equal(queueWaitingDeadline(0,140_000),185_000);
  assert.equal(queueWaitingDeadline(0,890_000),900_000);
  await appendFile(path,protocol+'MatchmakingResultNotification\n');
  assert.equal(await activeQueueUpdates(dir,offset),0);
  await appendFile(path,'Sending new '+protocol+'QueueMatchmakingRequest\n'+old);
  assert.equal(await activeQueueUpdates(dir,offset),0);
});

test('only our idle relaunch can exit the hero collection, once, before returning to the hub',async()=>{
  const gallery={scene:'COLLECTIONMANAGER'};
  const idle=run([{missing:true},gallery,gallery,{scene:'HUB'},{ready:true}]);
  assert.equal(await idle.result,'ready');
  assert.deepEqual(idle.actions,['relaunch','COLLECTIONMANAGER','HUB']);
  for(const mayHaveMatched of [true,false]){
    const manual=run([gallery],{mayHaveMatched});
    assert.equal(await manual.result,'failed');
    assert.deepEqual(manual.actions,[]);
  }
});
