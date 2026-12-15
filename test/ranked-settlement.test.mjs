import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {interruption,localOutcome,pendingMatches,settleTrackedGame} from '../src/ranked-settlement.mjs';

function fixture(){
  const source='logs/session/Power.log';
  const batch={phase:'playing',games:7,results:[],currentDeck:{id:'1000000001'},
    trackedGame:{source,number:8,deckReceipt:'1000000001',offsets:[420,1310]}};
  const game=(status='RUNNING',playstate='PLAYING')=>({source,
    state:{gameNumber:8,status,turn:status==='COMPLETE'?29:24,me:{playstate}}});
  let now=0,beats=0,saved=[];
  const deps={ordinal:8,failureKind:'input_blocked',now:()=>now,heartbeat:()=>beats++,
    save:async()=>saved.push(structuredClone(batch)),wait:async(path,ms)=>{
      assert.equal(path,source);
      assert.ok(ms<=10000);
      now+=ms;
    },
    inspect:async()=>now>=217000?game('COMPLETE','LOST'):game()};
  return {batch,deps,game,saved,elapsed:()=>now,beats:()=>beats};
}

test('E394: persist before observation, terminal arrives 217s after exit at turn 24, never double count',async()=>{
  const {batch,deps,saved,elapsed,beats}=fixture();
  const out=await settleTrackedGame(batch,{...deps,inspect:async()=>{
    assert.equal(saved.length,1);
    assert.equal(saved[0].phase,'settling');
    assert.ok(pendingMatches(saved[0]));
    return deps.inspect();
  }});
  assert.equal(saved[0].pendingSettlement.failureKind,'input_blocked');
  assert.deepEqual(saved[0].pendingSettlement.offsets,[420,1310]);
  assert.equal(out.snapshot.state.turn,29);
  assert.equal(out.result,'Loss');
  assert.equal(out.failureKind,'input_blocked');
  assert.ok(elapsed()>=217000&&beats()>=22);
  batch.results.push({ordinal:8,gameSource:out.snapshot.source,gameNumber:8,result:out.result});
  assert.equal(pendingMatches(batch),false);
  const duplicate=await settleTrackedGame(batch,{...deps,inspect:()=>assert.fail()});
  assert.equal(duplicate.stopReason,'unverified_recovery_game');
  batch.games=8;
  delete batch.pendingSettlement;
  assert.equal((await settleTrackedGame(batch,{...deps,ordinal:9})).stopReason,'unverified_recovery_game');
});

test('an interrupted settlement retains its original deadline and failure after a restart',async()=>{
  const {batch,deps,elapsed}=fixture();
  await assert.rejects(settleTrackedGame(batch,{...deps,limitMs:12500,wait:async()=>{throw Error('crash')}}),/crash/);
  const restored=structuredClone(batch);
  assert.ok(pendingMatches(restored));
  const out=await settleTrackedGame(restored,{...deps,failureKind:null,inspect:async()=>{throw Error('log unavailable')}});
  assert.equal(out.stopReason,'settlement_pending');
  assert.equal(out.result,undefined);
  assert.equal(elapsed(),12500);
  assert.equal(restored.pendingSettlement.failureKind,'input_blocked');
  assert.ok(pendingMatches(restored));
});

test('pending evidence rejects a changed log, game, queue, deck and ordinal',async()=>{
  for(const change of ['source','number','queue','deck','ordinal']){
    const {batch,deps,game}=fixture();
    const next=game('COMPLETE','WON');
    if(change==='source')next.source='other/Power.log';
    if(change==='number')next.state.gameNumber=9;
    if(change==='queue')batch.queuePending=true;
    if(change==='deck')batch.currentDeck.id='100';
    if(change==='ordinal')deps.ordinal=7;
    const result=await settleTrackedGame(batch,{...deps,inspect:()=>next});
    assert.equal(result.stopReason,'unverified_recovery_game');
    assert.equal(result.result,undefined);
    assert.equal(result.snapshot,undefined);
  }
});

test('a missing local receipt cannot settle from COMPLETE alone or an opponent result',async()=>{
  const {batch,deps,game}=fixture();
  const snapshot=game('COMPLETE');
  snapshot.state.opponent={playstate:'LOST'};
  const out=await settleTrackedGame(batch,{...deps,failureKind:null,limitMs:1000,inspect:()=>snapshot});
  assert.equal(out.stopReason,'settlement_pending');
  assert.equal(out.result,undefined);
  assert.equal(batch.pendingSettlement.failureKind,'missing_terminal');
  const resumed=await settleTrackedGame(batch,{...deps,failureKind:null,inspect:()=>game('COMPLETE','WON')});
  assert.equal(resumed.result,'Win');
  assert.equal(localOutcome(game('COMPLETE','TIED').state),'Tie');
  assert.equal(localOutcome(game('RUNNING','LOST').state),undefined);
});

test('a completed normal match does not acquire a recovery flag',async()=>{
  const {batch,deps,game,saved}=fixture();
  const result=await settleTrackedGame(batch,{...deps,failureKind:null,inspect:()=>game('COMPLETE','WON')});
  assert.equal(result.failureKind,undefined);
  assert.equal(result.result,'Win');
  assert.equal(saved.length,0);
  assert.equal(interruption({code:0}),null);
  assert.equal(interruption({code:2}),null);
  assert.equal(interruption({timedOut:true}),'game_unresponsive');
  assert.equal(interruption({signal:'SIGTERM'}),'game_unresponsive');
  assert.equal(interruption({code:1},'13:43:02 input_target_not_hearthstone (foreground=984592 cursor=65770 game=984592)'),'input_blocked');
  assert.equal(interruption({code:1}),'runner_exit');
});

test('a supervisor restart in settling mode never touches input or starts a new game',async t=>{
  const root=await mkdtemp(join(tmpdir(),'lushi-settle-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const tag='ranked-2000-02-13T22-00-51-613Z';
  for(const dir of ['src','runtime','data','vm','fixture','runtime/'+tag])await mkdir(join(root,dir));
  for(const file of ['runtime/ranked-continuous.mjs','src/batch-limit.mjs','src/policy-models.mjs','src/runner-lock.mjs',
    'src/ranked-settlement.mjs','src/rename-retry.mjs','vm/batch-driver.mjs','vm/batch-supervisor.mjs'])
    await copyFile(new URL('../'+file,import.meta.url),join(root,file));
  const {batch}=fixture();
  batch.trackedGame.source='runtime/Power.log';
  const checkpoint={...batch,tag,phase:'settling',deckSelection:'random',wins:3,losses:4,ties:0,
    startedAt:'2026-12-12T04:34:20.498Z',deadline:new Date(2000).toISOString(),
    currentGameStartedAt:'2026-12-12T05:34:27.208Z',currentGame:8,consecutiveLosses:0,
    pendingSettlement:{...batch.trackedGame,ordinal:8,startedAt:1000,until:900000,failureKind:'input_blocked'}};
  const tripwire="import{writeFileSync}from'node:fs';writeFileSync('touched','unsafe');";
  const files={
    ['runtime/'+tag+'/status.json']:JSON.stringify(checkpoint),'runtime/Power.log':'fixture',
    'data/opponent-prior.json':'{}','runtime/health.mjs':"console.log('OK')",
    'clock.mjs':"Date.now=()=>3000;const real=setTimeout;globalThis.setTimeout=(f,ms,...args)=>real(f,ms===20000?0:ms,...args)",
    'src/layout.mjs':'export function rankedContentBox(){}','src/planner-version.mjs':"export const defaultVersion='fixture'",
    'src/game-health.mjs':'export const lastGameLog=x=>x','src/power.mjs':'export const latestLog=()=>({path:"runtime/Power.log"})',
    'src/win.mjs':"import{writeFileSync}from'node:fs';export function stop(){} export async function rankedMenu(){return {ready:true}} export function click(){writeFileSync('touched','unsafe')}",
    'src/loop.mjs':tripwire,'src/await-game.mjs':tripwire,'src/runner-lifecycle.mjs':'',
    'src/sandbox-recovery.mjs':'export const matchRetries=2','src/select-game-deck.mjs':'',
    'src/game-decks.mjs':"export const createDeckCatalog=()=>()=>[{id:'1000000001',profile:'warrior-control',name:'warrior'}]",
    'src/bridge.mjs':"let n=0;export async function inspect(){const end=++n>=3;return {source:'runtime/Power.log',state:{gameNumber:8,turn:end?29:24,status:end?'COMPLETE':'RUNNING',me:{playstate:end?'LOST':'PLAYING'}}}}",
    'src/reconnect.mjs':"export const sessionDir=async()=>'runtime',ensureHdt=async()=>'failed',vpnInUse=()=>false,clientRunning=async()=>true",
    'vm/batch-evidence.mjs':'export const publishBatchProgress=async()=>{},exportBatch=async()=>{},publishBatchSummary=async()=>{}'
  };
  for(const [name,value] of Object.entries(files))await writeFile(join(root,name),value);
  const child=spawn(process.execPath,['--import','./clock.mjs','runtime/ranked-continuous.mjs','--local-desktop',
    '--no-record','--until=2000','--resume-batch='+tag,'--stalled-runner'],{cwd:root,windowsHide:true,timeout:12000,
    stdio:['ignore','ignore','pipe','ipc'],env:{...process.env,JEV_DECK:'fixture',LUSHI_GAME_DECK:'random',
      LUSHI_EXCHANGE:'fixture',LUSHI_GUEST_KIND:'vmware',LUSHI_BATCH_DRIVER:'language'}});
  let stderr='';
  child.stderr.on('data',d=>stderr+=d);
  const exit=await new Promise(ok=>child.once('exit',ok));
  const state=JSON.parse(await readFile(join(root,'runtime',tag,'status.json'),'utf8'));
  assert.equal(exit,0,stderr||state.error||state.stopReason);
  assert.ok(!(await readdir(root)).includes('touched'));
  assert.equal(state.results.length,1);
  assert.equal(state.games,8);
  assert.equal(state.losses,5);
  assert.equal(state.results[0].failureKind,'input_blocked');
  assert.equal(state.results[0].interrupted,true);
  assert.equal(state.results[0].turn,29);
  assert.equal(state.pendingSettlement,undefined);
  assert.equal(state.stopReason,'time_limit_reached');
});
