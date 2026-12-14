import {access,unlink,open,stat} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import * as win from './win.mjs';
import {matchRejected,sceneMode,sessionDir,restartClient,HUB_PLAY} from './reconnect.mjs';
import {snapshot} from './power.mjs';
import {acquireRunnerLock} from './runner-lock.mjs';

export const matchRetries=2;

// Count retries per match. Keep the cumulative counter for diagnostics only.
export function reserveReconnect(state,ordinal){
  if(state.reconnectOrdinal!==ordinal){
    state.reconnectOrdinal=ordinal;
    state.gameReconnects=0;
  }
  if(state.gameReconnects>=3)return false;
  state.gameReconnects++;
  state.disconnects=(state.disconnects??0)+1;
  return true;
}

// Capture offsets only after a confirmed match. A missing/rotated log, a
// different Power session or any new queue request invalidates idle recovery.
const queueLogs=['Decks.log','BattleNet.log'];
export const queueMatchTimeoutMs=150_000;
export const queueHardLimitMs=900_000;
export async function queueOffsets(dir){
  return Promise.all(queueLogs.map(async name=>(await stat(join(dir,name))).size));
}
async function queueLogTail(dir,name,start){
  if(!Number.isSafeInteger(start)||start<0)return null;
  const file=await open(join(dir,name),'r');
  try{
    const length=(await file.stat()).size-start;
    if(length<0||length>8*1024*1024)return null;
    const data=Buffer.alloc(length);
    if(length&&(await file.read(data,0,length,start)).bytesRead!==length)return null;
    return data.toString('utf8');
  }finally{await file.close()}
}
export async function noQueueSince(dir,offsets){
  for(const [index,name] of queueLogs.entries()){
    const tail=await queueLogTail(dir,name,offsets?.[index]);
    if(tail===null||/Finding Game With Deck:|QueueMatchmakingRequest/.test(tail))return false;
  }
  return true;
}

// Before its first match a fresh client may have no Power.log. latestLog()
// then returns a previous process's unfinished game. Never use this exception
// for an owned game, a settlement or a queue whose outcome is unknown.
export async function previousSessionIdle(game,batch,{getSession=sessionDir,getScene=sceneMode,
  readMenu=win.rankedMenu,stopping=async()=>false,delay=wait}={}){
  if(game?.state?.status!=='RUNNING'||!game.source||batch.trackedGame||batch.pendingSettlement||batch.queuePending)return false;
  try{
    const current=await getSession(),previous=dirname(resolve(game.source));
    const session=/^Hearthstone_\d{4}(?:_\d{2}){5}$/;
    if(!current||!session.test(basename(previous))||!session.test(basename(current))||
      basename(game.source)!=='Power.log'||dirname(previous)!==dirname(resolve(current))||
      basename(previous)>=basename(current))return false;
    const idle=async()=>current===await getSession()&&await getScene()==='TOURNAMENT'&&
      await noQueueSince(current,[0,0])&&
      await stat(join(current,'Power.log')).then(()=>false,e=>e.code==='ENOENT');
    if(!await idle())return false;
    await stableDeckRead(readMenu,()=>true,stopping,delay);
    return !await stopping()&&await idle();
  }catch{return false}
}
export async function activeQueueUpdates(dir,offset){
  const tail=await queueLogTail(dir,'BattleNet.log',offset);
  if(tail===null)return 0;
  const request=[...tail.matchAll(/Sending new .*\.QueueMatchmakingRequest\b/g)];
  if(request.length!==1)return 0;
  const after=tail.slice(request[0].index);
  if(/\.MatchmakingResultNotification\b|Games_OnFindGame,\s*\d+/.test(after))return 0;
  return (after.match(/\.QueueUpdateNotification\b/g)??[]).length;
}

export function queueWaitingDeadline(startedAt,lastUpdateAt=null){
  return Math.min(startedAt+queueHardLimitMs,
    Math.max(startedAt+queueMatchTimeoutMs,lastUpdateAt===null?0:lastUpdateAt+45_000));
}

export async function safeStalledQueue(batch,{getSession=sessionDir,getScene=sceneMode,getGame=snapshot,
  getMenu=win.rankedMenu,now=Date.now}={}){
  const queuedAt=Date.parse(batch.queueStartedAt);
  if(!batch.queuePending||batch.trackedGame||batch.pendingSettlement||!batch.queueBaseline?.source||
    !Number.isFinite(queuedAt)||now()-queuedAt<queueMatchTimeoutMs)return false;
  try{
    const dir=await getSession();
    if(!dir||dir!==batch.queueSession||resolve(dir,'Power.log')!==resolve(batch.queueBaseline.source)||
       await getScene()!=='TOURNAMENT')return false;
    const menu=await getMenu();
    if(!menu.ready||menu.reconnectAvailable)return false;
    const decks=await queueLogTail(dir,'Decks.log',batch.queueOffsets?.[0]);
    const battleNet=await queueLogTail(dir,'BattleNet.log',batch.queueOffsets?.[1]);
    if(decks===null||battleNet===null||(decks.match(/Finding Game With Deck:/g)??[]).length!==1)return false;
    const requests=[...battleNet.matchAll(/Sending new .*\.QueueMatchmakingRequest\b/g)];
    const result=battleNet.search(/\.MatchmakingResultNotification\b/);
    if(requests.length!==1||result<=requests[0].index)return false;
    // A result notification is not proof of a playable match. Check Power last
    // in case the client entered or finished a game while the menu was read.
    const game=await getGame();
    return game.source===batch.queueBaseline.source&&game.state.status==='COMPLETE'&&
      game.state.gameNumber===batch.queueBaseline.number&&await getSession()===dir&&await getScene()==='TOURNAMENT';
  }catch{return false}
}

export async function safeSettledMenu(batch,{getGame=snapshot,getSession=sessionDir,getScene=sceneMode}={}){
  const last=batch.results.at(-1),proof=batch.lastSettled;
  if(!proof||batch.queuePending||batch.trackedGame||!last||!['Win','Loss','Tie'].includes(last.result)||
    last.ordinal!==batch.games||last.gameNumber!==proof.number||batch.currentGame!==last.ordinal+1)return false;
  try{
    const dir=await getSession(),game=await getGame();
    return !!dir&&game.state.status==='COMPLETE'&&game.state.gameNumber===proof.number&&
      game.source===proof.source&&resolve(dir,'Power.log')===resolve(proof.source)&&
      await noQueueSince(dir,proof.offsets)&&await getScene()==='TOURNAMENT';
  }catch{return false}
}

export async function safeDeckRescan(batch,guard,{getSession=sessionDir,getScene=sceneMode,getGame=snapshot,
  readMenu=win.rankedMenu,rejected=matchRejected}={}){
  if(batch.queuePending||batch.trackedGame||batch.pendingSettlement||!guard)return false;
  try{
    const dir=await getSession();
    if(!dir||await getScene()!=='TOURNAMENT'||await rejected())return false;
    const menu=await readMenu();
    if(!menu.ready||menu.reconnectAvailable)return false;
    if(batch.lastSettled&&resolve(dir,'Power.log')===resolve(batch.lastSettled.source))
      return safeSettledMenu(batch,{getSession,getScene,getGame});
    const game=await getGame().catch(e=>{if(e.message!=='No Power.log found')throw e});
    const current=game?.source&&resolve(game.source)===resolve(dir,'Power.log');
    if(current){
      if(game.state.status!=='COMPLETE'||guard.dir!==dir||batch.games>0)return false;
      if(!await noQueueSince(dir,guard.offsets))return false;
    }else{
      // After relaunch the previous Power log can still be the newest file.
      if(!await noQueueSince(dir,[0,0])||!await stat(join(dir,'Power.log')).then(()=>false,e=>e.code==='ENOENT'))return false;
    }
    return dir===await getSession()&&await getScene()==='TOURNAMENT';
  }catch{return false}
}

// A post-game animation can briefly expose Play before the overlay appears.
// Use two matching reads and never fall back to the unconfirmed first frame.
export async function stableDeckRead(read,accept,stopping,delay=wait){
  let valid=false;
  for(let i=0;i<8;i++){
    if(await stopping())throw Error('已请求停止选择套牌');
    const menu=await read().catch(()=>null);
    if(menu?.reconnectAvailable)break;
    if(menu?.ready&&accept(menu)){
      if(valid)return menu;
      valid=true;
    }else valid=false;
    await delay(600);
  }
  throw Error('请回到已绑定的狂野天梯套牌选择页。');
}

// This runs on the runner's single input worker before requesting another match.
// A pending queue with no recognized dialog is ambiguous: leave it alone.
export async function recoverSandbox({observe,reconnect,relaunch,enter,wait,stopping,
  mayHaveMatched=false,reconnectGame=false,restartIdle=false,afterClientRestart=false,report=async()=>{},settledMenu}){
  let relaunched=afterClientRestart,dialogUsed=false,enterAttempts=0,lastScene,unready=0,collectionBack=false;
  for(let attempt=0;attempt<30;attempt++){
    if(await stopping())return 'stopped';
    const state=await observe();
    if(state.scene!==lastScene){enterAttempts=0;lastScene=state.scene}
    if(state.playing&&!state.disconnected&&!reconnectGame)return mayHaveMatched?'playing':'blocked';
    const manualRestart=restartIdle&&!relaunched;
    if(manualRestart&&!state.missing&&(state.scene==='GAMEPLAY'||!(state.disconnected||
      ['LOGIN','HUB','JOURNAL'].includes(state.scene)||state.scene==='TOURNAMENT'&&(state.ready||state.matchRejected))))return 'blocked';
    if(!manualRestart&&state.ready&&!state.disconnected&&!state.matchRejected)return 'ready';
    // Never touch an ambiguous queue or an unreadable client. Only the
    // supervised, just-settled path supplies these guarded actions.
    const postGame=settledMenu&&!mayHaveMatched&&!reconnectGame&&!relaunched&&
      state.scene==='TOURNAMENT'&&state.ready===false&&!state.disconnected&&!state.matchRejected&&!state.missing;
    unready=postGame?unready+1:0;
    if(unready===3||unready===6){
      if(await stopping())return 'stopped';
      if(unready===3)await settledMenu.dismiss();
      else if(await settledMenu.restart())relaunched=true;
      await wait(2000);
      continue;
    }
    if(!manualRestart&&state.disconnected&&!dialogUsed){
      dialogUsed=true;
      await reconnect();
      await wait(3000);
      continue;
    }
    // Require positive evidence before interrupting a possibly queued game.
    const safeToRestart=manualRestart||state.missing||state.disconnected||state.matchRejected||state.scene==='JOURNAL'||
      (reconnectGame&&!dialogUsed);
    if(!relaunched&&safeToRestart){
      if(await stopping())return 'stopped';
      await report();
      relaunched=true;
      if(!await relaunch(state))return await stopping()?'stopped':'failed';
      reconnectGame=false;
    }else if(relaunched&&!mayHaveMatched&&!collectionBack&&state.scene==='COLLECTIONMANAGER'&&
        !state.playing&&!state.disconnected&&!state.missing){
      // A post-login hero reward can open the collection. Navigate Back
      // only once and only after our own idle relaunch, never during a queue.
      if(await stopping())return 'stopped';
      collectionBack=true;
      await enter(state.scene);
    }else if(!state.playing&&!state.disconnected&&
      (state.scene==='LOGIN'||state.scene==='HUB'||relaunched&&state.scene==='JOURNAL')&&enterAttempts<8){
      if(await stopping())return 'stopped';
      enterAttempts++;
      await enter(state.scene);
    }
    if(dialogUsed&&reconnectGame&&!state.disconnected)reconnectGame=false;
    await wait(2000);
  }
  return 'failed';
}

export function recoverSandboxClient({stopping,mayHaveMatched=false,reconnectGame=false,restartIdle=false,
  afterClientRestart=false,settledMenu,onReason,onRestart}){
  return recoverSandbox({
    mayHaveMatched,reconnectGame,restartIdle,afterClientRestart,stopping,wait,settledMenu,
    observe:async()=>{
      const scene=await sceneMode().catch(()=>null);
      const menu=await win.rankedMenu().catch(e=>({missing:e.message==='hearthstone_not_running'}));
      const active=scene==='GAMEPLAY'&&!menu.missing?await snapshot().catch(()=>null):null;
      const dir=active?.state.status==='RUNNING'?await sessionDir().catch(()=>null):null;
      if(menu.reconnectAvailable||menu.missing)await onReason?.('client_disconnected');
      return {scene,ready:menu.ready,disconnected:menu.reconnectAvailable,missing:menu.missing,
        matchRejected:scene==='TOURNAMENT'&&await matchRejected(),
        playing:!!dir&&join(dir,'Power.log').replaceAll('\\','/').toLowerCase()===active.source.replaceAll('\\','/').toLowerCase()};
    },
    reconnect:()=>win.reconnectRankedMenu().catch(()=>false),
    relaunch:async state=>{
      const scene=await sceneMode().catch(()=>null);
      if(restartIdle&&!state.missing){
        if(scene!==state.scene||scene==='GAMEPLAY')return false;
        if(scene==='TOURNAMENT'&&!await matchRejected()&&!(await win.rankedMenu().catch(()=>null))?.ready)return false;
      }
      if(state.matchRejected&&(scene!=='TOURNAMENT'||!await matchRejected()))return false;
      win.stop();
      await onRestart?.();
      return restartClient({executable:'C:/Program Files (x86)/Battle.net/Battle.net.exe',stopping,limitMs:60000});
    },
    enter:async scene=>{
      if(await sceneMode().catch(()=>null)!==scene||await stopping())return;
      // The left side of the welcome button stays clear of the hub's Journal
      // icon if the scene log lags the transition by a frame.
      const [x,y]=scene==='HUB'?HUB_PLAY:scene==='JOURNAL'?[456,1244]:
        scene==='COLLECTIONMANAGER'?[2120,1332]:[1152,1165];
      try{
        await win.focus();
        const frame=await win.geometry();
        if(await sceneMode().catch(()=>null)!==scene||await stopping())return;
        await win.click(x*frame.width/2560,y*frame.height/1440);
      }catch{}
    }
  });
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const receipt=process.argv[2];
  const lock='runtime/runner.lock';
  let locked=false;
  try{
    if(!receipt||(process.env.USERNAME!=='WDAGUtilityAccount'&&process.env.LUSHI_GUEST_KIND!=='vmware'))
      throw Error('Recovery needs a managed guest launch request');
    try{await acquireRunnerLock(lock,{archive:lock+'.previous-recovery'});locked=true}
    catch(error){if(error.code!=='EEXIST')throw error;process.exitCode=3}
    if(locked){
      const result=await recoverSandboxClient({restartIdle:process.argv.includes('--restart-idle'),
        stopping:()=>access(receipt).then(()=>false,()=>true)});
      if(result!=='ready')process.exitCode=result==='blocked'?3:2;
    }
  }finally{
    win.stop();
    if(locked)await unlink(lock);
  }
}
