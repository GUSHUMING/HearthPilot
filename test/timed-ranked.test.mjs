import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {batchDeadline,batchLimit,normalBatchEnd,queueStopReason} from '../src/batch-limit.mjs';

test('fractional hours use a wall-clock deadline and expiry is a normal boundary stop',()=>{
  assert.deepEqual(batchLimit({hours:0.5}),{hours:0.5});
  assert.equal(batchDeadline(0.5,100),1800100);
  assert.equal(queueStopReason(100,false,99),null);
  assert.equal(queueStopReason(100,false,100),'time_limit_reached');
  assert.equal(queueStopReason(null,true,100),'user_stop');
  assert.ok(normalBatchEnd('time_limit_reached')&&normalBatchEnd('user_stop'));
  assert.equal(normalBatchEnd('model_trouble'),false);
});

for(const [stage,expectedGames,expectedStop='time_limit_reached'] of [
  ['before-click',0],['while-playing',1],['after-seven-losses',7],['resume-active',11],
  ['previous-session',1],['previous-session-race',0,'unverified_recovery_game'],['random-discard',1],
  ['fixed-discard',1],['candidate-discard',1],
  ['mulligan-once',2],['mulligan-repeat',2,'mulligan_execution_misfire'],
  ['mulligan-expired',1],['mulligan-stop',1,'user_stop'],['mulligan-unsafe',1,'game_incomplete_or_runner_error'],
  ['mulligan-other-log',0,'unverified_recovery_game'],['mulligan-other-game',0,'unverified_recovery_game'],
  ['stalled-queue',1,'game_limit_reached']
]){
  test('ranked runner respects '+expectedStop+' boundary: '+stage,async t=>{
    const root=await mkdtemp(join(tmpdir(),'lushi-timer-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    for(const dir of ['runtime','src','data','vm','fixture','decks/fixture'])await mkdir(join(root,dir),{recursive:true});
    for(const file of ['runtime/ranked-continuous.mjs','src/batch-limit.mjs','src/rename-retry.mjs','src/runner-lock.mjs','src/ranked-settlement.mjs','vm/batch-driver.mjs','vm/batch-supervisor.mjs'])
      await copyFile(new URL('../'+file,import.meta.url),join(root,file));
    const files={
      'clock.mjs':"Date.now=()=>globalThis.expired?2000:1000; const real=setTimeout;globalThis.setTimeout=(fn,ms,...args)=>real(fn,ms===20000?0:ms,...args);",
      'data/opponent-prior.json':'{}','runtime/decisions.jsonl':'','runtime/Power.log':'fixture',
      'src/planner-version.mjs':"export const defaultVersion='fixture';",
      'src/layout.mjs':'export function rankedContentBox(){}',
      'src/game-health.mjs':'export const lastGameLog=x=>x;',
      'src/power.mjs':"export async function latestLog(){return {path:'runtime/Power.log'}}",
      'src/bridge.mjs':`import {existsSync} from 'node:fs';
export async function inspect(){
 if(process.env.CLOCK_STAGE.startsWith('previous-session')&&!existsSync('runtime/clicks'))
  return {source:'old/Power.log',state:{status:'RUNNING',gameNumber:10}};
 const resumed=process.env.CLOCK_STAGE==='resume-active';
 const complete=!resumed||existsSync('runtime/complete');
 if(resumed&&complete)globalThis.expired=true;
 const changed=existsSync('runtime/complete')&&process.env.CLOCK_STAGE;
 return {source:changed==='mulligan-other-log'?'other/Power.log':'runtime/Power.log',state:{status:complete?'COMPLETE':'RUNNING',turn:1,gameNumber:resumed?11:changed==='mulligan-other-game'?8:7,
   me:{playstate:process.env.CLOCK_STAGE==='after-seven-losses'?'LOST':'WON'}}};
}`,
      'src/reconnect.mjs':`import {appendFileSync} from 'node:fs';
export function vpnInUse(){return false}
export function matchRejected(){return false}
export function ensureHdt(){return 'failed'}
export function clientRunning(){return true}
let session='runtime';
export async function sessionDir(){return session}
export async function sceneMode(){return 'TOURNAMENT'}
export async function restartClient({canClose}){
 if(!await canClose())throw Error('restart permission was not checked');
 appendFileSync('runtime/clicks','R');session='new-session';return session;
}
export const waitVpn=0,killClient=0,toDeckScreen=0,bnetDrops=0,vpnAgeMs=0,VPN_RENEW_MS=0,renewVpn=0;`,
      'src/win.mjs':`import {appendFileSync} from 'node:fs';
export function stop(){} export async function rankedMenu(){return {ready:true,signature:[0]}} export const deckGrid=rankedMenu; export function focus(){}
export function geometry(){if(process.env.CLOCK_STAGE==='before-click')globalThis.expired=true;return {width:1280,height:720}}
let queued=0;
export function click(){
  appendFileSync('runtime/clicks','Q');
  queued++;
  const stage=process.env.CLOCK_STAGE;
  globalThis.expired=stage==='stalled-queue'?false:stage==='after-seven-losses'?queued>=7:stage.startsWith('mulligan-')&&stage!=='mulligan-expired'?queued>=2:true;
}
`,
      'src/await-game.mjs':"import{readFileSync}from'node:fs';if(process.env.CLOCK_STAGE==='stalled-queue'&&readFileSync('runtime/clicks','utf8')==='Q')process.exitCode=1;",
      'src/loop.mjs':`import{writeFileSync,existsSync}from'node:fs';
const stage=process.env.CLOCK_STAGE;
if(stage==='mulligan-stop')writeFileSync('runtime/stop','');
if(stage==='mulligan-unsafe')process.exitCode=1;
else if(stage.startsWith('mulligan-')&&(!existsSync('runtime/complete')||stage==='mulligan-repeat'))process.exitCode=2;
writeFileSync('runtime/complete','');console.log('completed fixture match');`,
      'src/sandbox-recovery.mjs':`import{appendFileSync}from'node:fs';
export const matchRetries=2;
let idleChecks=0;
export async function previousSessionIdle(){
 const allowed=++idleChecks===1||process.env.CLOCK_STAGE!=='previous-session-race';
 appendFileSync('runtime/idle-checks',allowed?'Y':'N');
 return allowed;
}
export const queueOffsets=async()=>[0,0];
export async function stableDeckRead(read,accept){const menu=await read();if(!accept(menu))throw Error('bad deck');return menu}
export async function safeStalledQueue(state){return state.queuePending&&state.queueSession==='runtime'}
export async function recoverSandboxClient({afterClientRestart}){
 if(afterClientRestart)appendFileSync('runtime/clicks','M');
 return 'ready';
}`,
      'src/game-decks.mjs':"const deck={id:'123',profile:'fixture',name:'Fixture',binding:{}};export const createDeckCatalog=()=>async()=>[deck],chooseGameDeck=()=>deck,latestDeckLog=()=>null,matchedDeckId=()=>deck.id;",
      'src/select-game-deck.mjs':"export const selectGameDeck=async()=>{},selectedDeckMatches=()=>true;",
      'src/ranked-workarea.mjs':"export const ensureRankedWorkarea=async()=>({moved:false});",
      'decks/fixture/strategy.md':'fixture strategy',
      'src/runner-lifecycle.mjs':'',
      'vm/batch-evidence.mjs':'export const publishBatchProgress=async()=>{},exportBatch=async()=>{},publishBatchSummary=async()=>{};',
      'runtime/health.mjs':"console.log('OK');"
    };
    const discard=stage.endsWith('-discard');
    const driver=stage==='candidate-discard'?'candidate':discard?'auto':'language';
    const weight='warlock-discard-0.1.0+'+(driver==='candidate'?'E420':'E415');
    if(discard){
      files['decks/warlock-discard/strategy.md']='discard strategy';
      for(const dir of ['decks/warlock-discard','models/selfplay'])await mkdir(join(root,dir),{recursive:true});
      for(const file of ['decks/warlock-discard/list.json','models/selfplay/'+weight+'.json'])
        await copyFile(new URL('../'+file,import.meta.url),join(root,file));
      files['src/selfplay-net.mjs']='export {loadNet} from '+JSON.stringify(new URL('../src/selfplay-net.mjs',import.meta.url).href);
      files['src/game-decks.mjs']=files['src/game-decks.mjs'].replace("profile:'fixture'","profile:'warlock-discard'");
      files['src/loop.mjs']+="\nwriteFileSync('runtime/model',process.env.JEV_FOLLOW_NET+':'+process.env.JEV_NET_MODEL);";
    }
    await Promise.all(Object.entries(files).map(([name,value])=>writeFile(join(root,name),value)));
    const args=['--import','./clock.mjs','runtime/ranked-continuous.mjs','--local-desktop','--no-record','--until=2000'];
    const env={...process.env,CLOCK_STAGE:stage,JEV_DECK:'fixture',LUSHI_EXCHANGE:'',LUSHI_GAME_DECK:''};
    if(stage==='stalled-queue'){
      args[args.length-1]='--games=1';
      Object.assign(env,{LUSHI_GUEST_KIND:'vmware',LUSHI_EXCHANGE:'fixture',LUSHI_GAME_DECK:'123',
        LUSHI_BATCH_DRIVER:'language',LUSHI_BATCH_STRATEGY:'seed'});
    }
    const resumed=stage==='resume-active';
    if(discard)env.LUSHI_GAME_DECK=stage==='random-discard'?'random':'123';
    if(stage==='fixed-discard')env.JEV_OFFLINE='1';
    if(stage.startsWith('previous-session'))env.LUSHI_GAME_DECK='123';
    if(resumed){
      const tag='ranked-2000-01-11T04-26-13-583Z';
      const dir=join(root,'runtime',tag);
      await mkdir(dir);
      await writeFile(join(dir,'status.json'),JSON.stringify({
        tag,phase:'playing',deadline:new Date(2000).toISOString(),startedAt:'2026-12-10T10:00:00.000Z',
        deckSelection:'',games:10,wins:9,losses:1,ties:0,results:[],currentGameStartedAt:'2026-12-10T12:30:00.000Z',
        trackedGame:{source:'runtime/Power.log',number:11}
      }));
      args.push('--resume-batch='+tag);
    }
    if(resumed||discard||stage.startsWith('mulligan-')||stage.startsWith('previous-session')){
      const child=spawn(process.execPath,args,{cwd:root,timeout:20000,windowsHide:true,
        env:{...env,LUSHI_GUEST_KIND:'vmware',LUSHI_EXCHANGE:'fixture',LUSHI_BATCH_DRIVER:driver},
        stdio:['ignore','ignore','pipe','ipc']});
      let stderr='';
      child.stderr.on('data',data=>{stderr+=data});
      const code=await new Promise(ok=>child.once('exit',ok));
      assert.equal(code,normalBatchEnd(expectedStop)?0:1,stderr||await readFile(join(root,'runtime/batch.txt'),'utf8'));
    }else await promisify(execFile)(process.execPath,args,{cwd:root,env,windowsHide:true,timeout:20000});
    const {tag}=JSON.parse(await readFile(join(root,'runtime','active-ranked-run.json'),'utf8'));
    const state=JSON.parse(await readFile(join(root,'runtime',tag,'status.json'),'utf8'));
    assert.equal(state.stopReason,expectedStop,state.error);
    if(stage.startsWith('mulligan-')){
      const recovered=stage==='mulligan-repeat'?2:stage==='mulligan-unsafe'||!expectedGames?0:1;
      assert.equal(state.results.filter(row=>row.recoveredMulligan).length,recovered);
      assert.equal(state.results.length,expectedGames);
    }
    assert.equal(state.driver,driver);
    if(discard){
      assert.equal(state.results[0]?.decisionModel,weight,state.error);
      assert.equal(await readFile(join(root,'runtime/model'),'utf8'),'1:models/selfplay/'+weight+'.json');
    }
    assert.equal(state.games,expectedGames,state.error);
    if(stage==='after-seven-losses')assert.equal(state.consecutiveLosses,7);
    const clicks=await readFile(join(root,'runtime','clicks'),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e});
    if(stage.startsWith('previous-session'))
      assert.equal(await readFile(join(root,'runtime/idle-checks'),'utf8'),expectedGames?'YY':'YN');
    const queued=stage==='previous-session-race'?0:expectedStop==='unverified_recovery_game'?1:resumed?0:expectedGames;
    if(stage==='stalled-queue'){
      assert.equal(clicks,'QRMQ');
      assert.equal(state.queueRestartedFor,1);
      assert.equal(state.queuePending,undefined);
    }else assert.equal(clicks,'Q'.repeat(queued));
    if(resumed){assert.equal(state.wins,10);assert.equal(state.automaticRecoveries,1)}
  });
}
