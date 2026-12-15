// User-authorized unattended ranked batch. Inspect only between games.
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile,appendFile,rename,open,readdir,stat,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import * as win from '../src/win.mjs';
import {queueStopReason,normalBatchEnd} from '../src/batch-limit.mjs';
import {renameWithRetry} from '../src/rename-retry.mjs';
import {acquireRunnerLock} from '../src/runner-lock.mjs';
import {recoverableBatchStops} from '../vm/batch-supervisor.mjs';
import {batchNetwork,claimNetworkRequest,decisionDriver,networkModels,candidateModels,automaticModels,verifyNetwork,networkPath,
 randomTrialModels,trialForBatch,trialDecks,chooseTrialDeck,trialScore} from '../vm/batch-driver.mjs';
const limitArg=process.argv.find(a=>a.startsWith('--games='));
let gameLimit=limitArg?Number(limitArg.slice('--games='.length)):null;
const untilArg=process.argv.find(a=>a.startsWith('--until='));
let deadline=untilArg?Number(untilArg.slice('--until='.length)):null;
if(untilArg&&(limitArg||!Number.isSafeInteger(deadline)||deadline<=0||!Number.isFinite(new Date(deadline).getTime())))
 throw Error('无效的对局截止时间，时长与局数只能选择一种。');
const localDesktop=process.argv.includes('--local-desktop');
const foreground=localDesktop&&process.env.LUSHI_FOREGROUND==='1';
const foregroundStop=foreground?await (await import('../src/foreground.mjs')).configureForeground(process.env):null;
const sandboxDesktop=localDesktop&&!!process.env.LUSHI_EXCHANGE&&
 (process.env.USERNAME==='WDAGUtilityAccount'||process.env.LUSHI_GUEST_KIND==='vmware');
const deckSelection=localDesktop?process.env.LUSHI_GAME_DECK:null;
if(localDesktop)process.env.JEV_REQUIRE_16_9='1';
const resumeArg=process.argv.find(a=>a.startsWith('--resume-game='));
const resumeGame=resumeArg?Number(resumeArg.slice('--resume-game='.length)):null;
if(resumeArg&&(!localDesktop||!Number.isSafeInteger(resumeGame)||resumeGame<1))throw Error('无效的恢复局号。');
if(localDesktop&&!gameLimit&&!untilArg)throw Error('本机连打需要指定局数或截止时间。');
if(gameLimit!==null&&(!Number.isInteger(gameLimit)||gameLimit<1))throw Error('Invalid --games limit');
const winArg=process.argv.find(a=>a.startsWith('--wins='));const winLimit=winArg?Number(winArg.slice('--wins='.length)):null;
// 2026-10-09 batch: a hard-coded default here lagged two versions behind and ran all 50 games on fodder-hold-v1.
const {defaultVersion}=await import('../src/planner-version.mjs');
process.env.JEV_SEARCH_VERSION??=defaultVersion;
if(!foreground)try {process.loadEnvFile('.env.local')} catch(e) {if(e.code!=='ENOENT')throw e}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const supervised=!!process.send&&sandboxDesktop&&deadline!==null;
const managedWindow=sandboxDesktop&&process.env.LUSHI_GUEST_KIND==='vmware'&&!!deckSelection;
const trackQueue=supervised||managedWindow;
if(managedWindow)process.env.JEV_CAPTURE_ROUTINE='0';
const resumeTag=process.argv.find(arg=>arg.startsWith('--resume-batch='))?.slice(15);
if(resumeTag&&(!supervised||!/^ranked-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(resumeTag)))throw Error('无效的恢复批次。');
const checkpoint=resumeTag?JSON.parse(await readFile(join('runtime',resumeTag,'status.json'),'utf8')):null;
if(checkpoint&&(checkpoint.tag!==resumeTag||checkpoint.phase==='stopped'||Date.parse(checkpoint.deadline)!==deadline||
 checkpoint.deckSelection!==deckSelection))throw Error('恢复计划与原批次不一致。');
const heartbeat=()=>{if(process.connected)process.send('batch-heartbeat',()=>{})};
heartbeat();
const startedAt=checkpoint?.startedAt??new Date().toISOString();
const tag=resumeTag??'ranked-'+startedAt.replace(/[:.]/g,'-');
const dir=join('runtime',tag);
const lock='runtime/runner.lock';
await mkdir(dir,{recursive:true});
await acquireRunnerLock(lock,{archive:join(dir,'previous-runner.lock')});
// An already signed-in sandbox keeps its local installation. Load rule updates
// only at the batch boundary, before importing the engine or recording its hashes.
if(localDesktop&&process.env.USERNAME==='WDAGUtilityAccount'&&process.env.LUSHI_EXCHANGE&&process.env.JEV_DECK==='priest-shadow'){
 try{
  for(const file of ['src/ladder-tactics.mjs','src/policy.mjs','src/power.mjs','src/shadow-turn.mjs','src/qwen-decision.mjs','src/model-client.mjs','src/jev-recovery.mjs','src/jev.mjs','src/choose.mjs','src/bridge.mjs','decks/priest-shadow/mulligan.json']){
   const staged=file+'.batch-update';
   await copyFile(join('C:/LushiSeed',file),staged);
   await rename(staged,file);
  }
 }catch(e){await rename(lock,join(dir,'unused-runner.lock'));throw e}
}
const {rankedContentBox}=await import('../src/layout.mjs');
const {inspect}=await import('../src/bridge.mjs');
const {latestLog}=await import('../src/power.mjs');
const {lastGameLog}=await import('../src/game-health.mjs');
const {waitVpn,killClient,restartClient,toDeckScreen,bnetDrops,vpnAgeMs,VPN_RENEW_MS,renewVpn,vpnInUse,ensureHdt,sceneMode,sessionDir,clientRunning,matchRejected}=await import('../src/reconnect.mjs');
const sandboxRecovery=sandboxDesktop?await import('../src/sandbox-recovery.mjs'):null;
const progressPublisher=sandboxDesktop?(await import('../vm/batch-evidence.mjs')).publishBatchProgress:null;
if(localDesktop&&limitArg&&process.env.LUSHI_EXCHANGE&&!process.env.LUSHI_BATCH_STRATEGY){
 try{
  const {claimLegacyPlan}=await import('../vm/legacy-batch-plan.mjs');
  const plan=await claimLegacyPlan('runtime',process.env.LUSHI_EXCHANGE,gameLimit);
  if(plan){gameLimit=plan.count;deadline=plan.deadline}
 }catch(e){await rename(lock,join(dir,'unused-runner.lock'));throw e}
}
if(!checkpoint&&!foreground)await rename('runtime/stop',join(dir,'previous-stop')).catch(e=>{if(e.code!=='ENOENT')throw e});
const hashes={};for(const f of (await readdir('src')).filter(f=>f.endsWith('.mjs')).sort())hashes[f]=createHash('sha256').update(await readFile(join('src',f))).digest('hex');
const priorSnapshot=await readFile('data/opponent-prior.json');
hashes['data/opponent-prior.json']=createHash('sha256').update(priorSnapshot).digest('hex');
await writeFile(join(dir,'opponent-prior-at-launch.json'),priorSnapshot);
const state={tag,pid:process.pid,startedAt,plannerVersion:process.env.JEV_SEARCH_VERSION,gameLimit,phase:'starting',games:0,wins:0,losses:0,ties:0,consecutiveLosses:0,results:[],sourceHashes:hashes};
if(checkpoint){
 Object.assign(state,checkpoint,{pid:process.pid,automaticRecoveries:(checkpoint.automaticRecoveries??0)+1});
 delete state.stopReason;
 delete state.error;
 delete state.disconnectRestartFailed;
 if(process.argv.includes('--after-vm-reboot'))state.vmReboots=1;
}
if(deadline!==null)state.deadline=new Date(deadline).toISOString();
if(deckSelection)state.deckSelection=deckSelection;
if(foreground||process.env.JEV_DECK==='priest-shadow'){
 state.deck=process.env.JEV_DECK;
 if(localDesktop&&process.env.LUSHI_EXCHANGE&&process.env.USERNAME==='WDAGUtilityAccount'&&process.env.LUSHI_BATCH_STRATEGY!=='request'){
  // A running, already signed-in Sandbox can keep its original control service.
  // The dashboard updates its read-only seed before submitting a legacy start.
  await copyFile('C:/LushiSeed/decks/priest-shadow/strategy.md','decks/priest-shadow/strategy.md');
 }
 if(!deckSelection)state.strategySha256=createHash('sha256').update(await readFile(join('decks',state.deck,'strategy.md'))).digest('hex');
}
await writeFile('runtime/active-ranked-run.json',JSON.stringify({tag,dir,pid:process.pid,statusPath:join(dir,'status.json')},null,2));
// 2026-10-10: the Legend promotion went unrecorded because the sidecar had to be started by hand. Launch it with every batch.
if(!process.argv.includes('--no-record')){const out=await open(join(dir,'record-legend.log'),'w');const rec=spawn(process.execPath,['runtime/record-legend.mjs','--active-ranked'],{cwd:process.cwd(),detached:true,windowsHide:true,stdio:['ignore',out.fd,out.fd]});rec.unref();await out.close()}
let lastTrialScore;
async function save(){
 state.updatedAt=new Date().toISOString();
 await writeFile(join(dir,'status.tmp'),JSON.stringify(state,null,2));
 await renameWithRetry(join(dir,'status.tmp'),join(dir,'status.json'));
 heartbeat();
 if(progressPublisher)await progressPublisher(process.env.LUSHI_EXCHANGE,state).catch(()=>{});
 if(state.randomTrial){
  const key=JSON.stringify([state.results.length,state.phase==='stopped',!!state.pendingSettlement,
   state.retries,state.menuWaits,state.inputBlocks,state.clientDisconnects,state.recoveryReason,state.stopReason]);
  if(lastTrialScore!==key){
   const file=join(process.env.LUSHI_EXCHANGE,'trial-'+state.randomTrial.id+'.html');
   try{
    await writeFile(file+'.tmp',trialScore(state));
    await renameWithRetry(file+'.tmp',file);
    lastTrialScore=key;
   }catch{ /* reporting cannot stop the game */ }
  }
 }
}
async function note(s){await appendFile('runtime/batch.txt',`${new Date().toISOString()} | ${tag} | ${s}\n`);console.log(s)}
async function child(file,args=[],{outputFile,timeoutMs,append=false}={}){
 const fd=outputFile?await open(outputFile,append?'a':'w'):null;
 const managed=supervised&&['src/loop.mjs','src/await-game.mjs'].includes(file);
 try{return await new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,[...(managed?['--import','./src/runner-lifecycle.mjs']:[]),file,...args],{
   cwd:process.cwd(),env:process.env,windowsHide:true,stdio:['ignore',fd?.fd??'pipe',fd?.fd??'pipe',...(managed?['ipc']:[])]});
  let text='',timedOut=false;
  const expire=()=>{timedOut=true;p.kill()};
  const timer=timeoutMs?setTimeout(expire,timeoutMs):null;
  const idle=managed&&file==='src/loop.mjs'?setTimeout(expire,240_000):null;
  p.on('message',message=>{
   if(message==='game-progress'){idle?.refresh();heartbeat()}
   if(file==='src/loop.mjs'&&message==='input-blocked')state.inputBlocks=(state.inputBlocks??0)+1;
  });
  if(!fd){p.stdout.on('data',b=>text+=b);p.stderr.on('data',b=>text+=b)}
  p.once('error',reject);
  p.once('close',(code,signal)=>{clearTimeout(timer);clearTimeout(idle);resolve({code,signal,text:text.trim(),timedOut})});
 })}finally{await fd?.close()}
}
async function click(x,y,queue=false){
 await win.focus();const g=await win.geometry();
 if(process.env.JEV_REQUIRE_16_9==='1')rankedContentBox(g.width,g.height);
 if(queue&&await queueStopped())return false;
 await win.click(x*g.width/2560,y*g.height/1440);
 return true;
}
async function stopRequested(){return readFile(foregroundStop??'runtime/stop').then(()=>true,()=>false)}
// The service receives relative hours. The original cut-off must also hold
// after transport latency and every runner recovery.
function queueUntil(){return state.randomTrial?.deadline?Math.min(deadline,state.randomTrial.deadline):deadline}
async function queueStopped(){return queueStopReason(queueUntil(),await stopRequested())}
let deckSignature,gameDeck,catalog,chooseDeck,selectDeck,matchesDeck,latestDeckLog,matchedDeckId;
const networks={};
function useNetwork(profile){
 const network=batchNetwork(profile,state.driver,networks);
 if(state.randomTrial&&profile!=='random'&&!network)throw Error('当前套牌没有试用策略网络，已阻止错误切换。');
 process.env.JEV_FOLLOW_NET=network?'1':'0';
 delete process.env.JEV_NET_MODEL;
 delete state.decisionModel;
 delete state.decisionModelSha256;
 if(network){
  process.env.JEV_NET_MODEL=network.file;
  state.decisionModel=network.model;
  state.decisionModelSha256=network.sha256;
 }
}
const deckLogs=process.env.HEARTHSTONE_LOG_ROOT??'C:/Games/Hearthstone/Logs';
if(deckSelection){
 const collection=await import('../src/game-decks.mjs');
 const {createDeckCatalog,chooseGameDeck}=collection;
 ({latestDeckLog,matchedDeckId}=collection);
 const {selectGameDeck,selectedDeckMatches}=await import('../src/select-game-deck.mjs');
 catalog=createDeckCatalog(deckLogs,join(process.env.LUSHI_EXCHANGE??'runtime','ranked-deck-bindings.json'));
 chooseDeck=chooseGameDeck;selectDeck=selectGameDeck;matchesDeck=selectedDeckMatches;
}
async function fitDeckWindow(allowMove){
 if(!managedWindow)return;
 if(await queueStopped())return;
 if(allowMove&&(state.queuePending||state.trackedGame||state.pendingSettlement||await sceneMode()!=='TOURNAMENT'))
  throw Error('ranked_workarea_unconfirmed_idle');
 const {ensureRankedWorkarea}=await import('../src/ranked-workarea.mjs');
 // A local console can share the desktop with the game. Restore focus
 // only on the verified idle menu before checking the actual input targets.
 if(allowMove)await win.focus();
 const report=await ensureRankedWorkarea(win,{allowMove});
 if(report.moved)await note('已将炉石窗口校准到屏幕工作区，重新核对套牌。');
 state.workarea=report;
}
async function localDeckReady(ordinal,afterBatch=false){
 let transitioning=false;
 for(let i=0;i<12;i++){
  if(!afterBatch&&await queueStopped())return false;
  const menu=sandboxDesktop?await win.rankedMenu().catch(()=>null):await win.rankedMenu();
  if(!menu||menu.reconnectAvailable)return false;
  if(menu.ready){
   if(deckSelection)return true;
   if(!deckSignature){deckSignature=menu.signature;return true}
   const different=menu.signature.filter((v,j)=>Math.abs(v-deckSignature[j])>25).length;
   if(different>menu.signature.length*0.10)throw Error('天梯模式或所选套牌发生变化。');
   return true;
  }
  if(ordinal===1&&!afterBatch)return false;
  if(sandboxDesktop){
   const scene=await sceneMode().catch(()=>null);
   if(scene==='TOURNAMENT'&&ordinal>1&&!state.queuePending&&!state.trackedGame){
    // The scene log changes before the animated deck page is interactive.
    if(!transitioning){state.menuWaits=(state.menuWaits??0)+1;transitioning=true}
    await wait(650);continue;
   }
   if(scene!=='GAMEPLAY'||(await inspect().catch(()=>null))?.state.status!=='COMPLETE')return false;
  }
  // The previous game is confirmed COMPLETE; dismiss only at the bottom result caption.
  await click(1280,1354);await wait(2500);
 }
 return false;
}
async function guardedMenuAction(restart,stuck){
 const key=restart?'menuRestartedFor':'menuDismissedFor';
 if(state[key]===state.games||!await sandboxRecovery.safeSettledMenu(state))return false;
 const stillBlocked=async()=>{
  const menu=await (stuck?win.deckGrid():win.rankedMenu()).catch(()=>null);
  return !!menu&&!menu.reconnectAvailable&&(stuck?stuck(menu):menu.ready===false)&&
    await sandboxRecovery.safeSettledMenu(state)&&!await queueStopped();
 };
 if(!await stillBlocked())return false;
 state[key]=state.games;
 await save();
 if(restart){
  if(!await stillBlocked())return false;
  await note('菜单持续未就绪，已确认上局结算且没有新匹配，重启炉石。');
  win.stop();
  return !!await restartClient({executable:'C:/Program Files (x86)/Battle.net/Battle.net.exe',stopping:queueStopped,limitMs:60000});
 }
 // Bottom centre, clear of Play, the deck carousel, Journal and Back.
 await win.focus();
 const g=await win.geometry();
 rankedContentBox(g.width,g.height);
 if(!await stillBlocked())return false;
 await win.click(g.width/2,1354*g.height/1440);
 await note('已在确认结算后的套牌页尝试关闭遮挡。');
 return true;
}
async function sandboxMatch(mayHaveMatched,reconnectGame=false,reason){
 const stopping=reconnectGame?async()=>false:queueStopped;
 state.phase='reconnecting';
 state.recoveryReason=reason??(reconnectGame?'game_unresponsive':mayHaveMatched?'queue_pending':'menu_unready');
 state.retries=(state.retries??0)+1;
 await save();
 await note(`game ${state.currentGame}: trying sandbox recovery (${state.retries}) ${state.recoveryReason}`);
 const settledMenu=supervised&&deckSelection&&!mayHaveMatched&&!state.queuePending&&state.lastSettled?
  {dismiss:()=>guardedMenuAction(false),restart:()=>guardedMenuAction(true)}:undefined;
 let counted=false,restarted=false;
 const onReason=async value=>{
  if(value==='client_disconnected'&&!counted){
   counted=true;state.clientDisconnects=(state.clientDisconnects??0)+1;
  }
  if(state.recoveryReason!==value){state.recoveryReason=value;await save()}
 };
 if(reason==='client_disconnected')await onReason(reason);
 const result=await sandboxRecovery.recoverSandboxClient({mayHaveMatched,reconnectGame,stopping,settledMenu,onReason,
  onRestart:async()=>{
   restarted=true;
   state.clientRestarts=(state.clientRestarts??0)+1;
   await note('正在重启炉石，保留原批次和截止时间。');
  }});
 state.disconnectRestartFailed=counted&&restarted&&result==='failed';
 return result;
}

function clearQueue(){
 for(const key of ['queuePending','queueRejected','queueSession','queueOffsets','queueBaseline','queueStartedAt'])
  delete state[key];
}

async function restartStalledQueue(ordinal){
 if(!managedWindow||state.queueRestartedFor===ordinal||await queueStopped()||
    !await sandboxRecovery.safeStalledQueue(state))return 'untouched';
 // Persist the restart limit before closing the client, including across runner retries.
 state.queueRestartedFor=ordinal;
 state.phase='reconnecting';
 state.recoveryReason='stalled_queue_restart';
 await save();
 await note('收到匹配结果后未进入对局，已核对上局结算和当前套牌页，自动重启炉石。');
 win.stop();
 const relaunched=await restartClient({executable:'C:/Program Files (x86)/Battle.net/Battle.net.exe',
  stopping:queueStopped,limitMs:60000,
  canClose:async()=>!await queueStopped()&&await sandboxRecovery.safeStalledQueue(state)});
 if(!relaunched||await sandboxRecovery.recoverSandboxClient({stopping:queueStopped,afterClientRestart:true})!=='ready')
  return 'failed';
 if(await sessionDir()!==relaunched||await sceneMode()!=='TOURNAMENT')return 'failed';
 clearQueue();
 delete state.queueMark;
 await save();
 await note('炉石已重新打开并返回套牌页，继续原批次。');
 return 'restarted';
}

async function confirmDeck(deck,queued,rescan=false){
 const tap=async(x,y)=>{const g=await win.geometry();await win.focus();return win.click(x*g.width/900,y*g.height/506)};
 if(!sandboxDesktop){
  await selectDeck(deck,{read:win.deckGrid,stopping:queueStopped,click:tap});
  if(!matchesDeck(await win.deckGrid(),deck.binding))throw Error('开始匹配前未能确认所选套牌。');
  return;
 }
 const stable=accept=>sandboxRecovery.stableDeckRead(win.deckGrid,accept,queueStopped);
 for(let attempt=0;attempt<2;attempt++){
  try{
   await selectDeck(deck,{read:()=>stable(()=>true),stopping:queueStopped,click:tap,rescan});
   await stable(menu=>matchesDeck(menu,deck.binding));
   return;
  }catch(error){
   if(error.message!=='请回到已绑定的狂野天梯套牌选择页。'||await queueStopped())throw error;
   if(attempt||queued||state.queuePending)throw Error('开始匹配前未能确认所选套牌。');
   if(await sandboxMatch(false)!=='ready')throw error;
   state.phase='queueing';await save();
  }
 }
}

async function confirmOrRecoverDeck(deck,queued){
 if(!managedWindow||queued||state.queuePending){await confirmDeck(deck,queued);return deck}
 const dir=await sessionDir();
 const guard=dir?{dir,offsets:await sandboxRecovery.queueOffsets(dir).catch(()=>null)}:null;
 try{await confirmDeck(deck,false);return deck}
 catch(error){
  const {recoverDeckSelection}=await import('../src/select-game-deck.mjs');
  const safe=async()=>!await queueStopped()&&await sandboxRecovery.safeDeckRescan(state,guard);
  return recoverDeckSelection(deck,error,{state,safe,save,note,
   scan:async target=>{
    if(!(await catalog()).some(d=>d.id===target.id&&d.binding&&d.code===target.code))
     throw Error('开始匹配前未能确认所选套牌。');
    await confirmDeck(target,false,true);
    if(!await safe())throw Error('开始匹配前未能确认所选套牌。');
   },
   restart:async()=>{
    state.phase='reconnecting';state.recoveryReason='deck_rescan';
    await save();
    await note('重新扫描仍无法核验套牌，已确认没有匹配，重启炉石后再核验。');
    win.stop();
    const next=await restartClient({executable:'C:/Program Files (x86)/Battle.net/Battle.net.exe',
     stopping:queueStopped,limitMs:60000,canClose:safe});
    if(!next||await sandboxRecovery.recoverSandboxClient({stopping:queueStopped,afterClientRestart:true})!=='ready'||
       await sessionDir()!==next)return false;
    state.clientRestarts=(state.clientRestarts??0)+1;
    state.phase='queueing';delete state.recoveryReason;await save();
    await fitDeckWindow(true);
    return true;
   },
   alternatives:async()=>{
    const pool=(await catalog()).filter(d=>d.binding&&d.id!==deck.id&&!state.skippedDecks?.includes(d.id));
    const ordered=[];
    while(pool.length){
     const next=chooseDeck(pool,'random');ordered.push(next);pool.splice(pool.indexOf(next),1);
    }
    return ordered;
   }});
 }
}
// F-893: loop exit 3 is a Battle.net drop. Wait for the VPN, restart the client, then either play on in
// the game the login offers back, or take the loss and go back to the deck screen for the next one.
async function recover(ordinal){
 state.phase='reconnecting';state.disconnects=(state.disconnects??0)+1;await save();
 await note(`game ${ordinal}: Battle.net dropped (F-893); waiting for the VPN, then restarting the client`);
 await killClient();
 const useVpn=await vpnInUse();
 const vpn=useVpn&&await waitVpn();
 const client=await restartClient();
 await note(`game ${ordinal}: VPN ${!useVpn?'not in use':vpn?'up':'still down after 5 minutes, using Wi-Fi'}; client ${client?'restarted':'did not come back'}`);
 if(!client)return 'failed';
 // The new client writes no Power.log until it is in a game, so a rejoin is the first one to appear.
 const until=Date.now()+90000;
 while(Date.now()<until){
  if(await stat(join(client,'Power.log')).then(()=>true,()=>false)){
   if((await child('src/await-game.mjs',[],{timeoutMs:60000})).code===0){await note(`game ${ordinal}: rejoined`);return 'rejoined'}
   break;
  }
  await wait(3000);
 }
 const deck=await toDeckScreen(click);
 await note(`game ${ordinal}: not rejoined; ${deck?'back on the deck screen':'deck screen not reached'}`);
 return deck?'lost':'failed';
}
await save();await note(`continuous ranked start; ${state.plannerVersion}`);
try {
 if(deckSelection)state.deck=deckSelection==='random'?'random':chooseDeck(await catalog(),deckSelection).profile;
 if(localDesktop){
  const configured=process.env.LUSHI_BATCH_DRIVER;
  const compatible=(configured===undefined||configured==='language')&&sandboxDesktop&&deckSelection&&resumeGame===null&&
   await claimNetworkRequest(process.env.LUSHI_EXCHANGE,{deck:deckSelection,count:gameLimit,deadline});
  const driver=decisionDriver(compatible===true?'selfplay':compatible||configured);
  if(!driver)throw Error('无效的对战策略。');
  state.driver=driver;
  if(driver!=='language'){
   if((!foreground&&(!sandboxDesktop||!deckSelection))||resumeGame!==null||driver!=='auto'&&state.deck==='random')
    throw Error('请选择已登记的套牌，随机套牌请用自动匹配。');
   const {loadNet}=await import('../src/selfplay-net.mjs');
   const trial=supervised&&await trialForBatch(process.env.LUSHI_EXCHANGE,{driver,selection:deckSelection,deadline,checkpoint});
   if(trial){
    const all=catalog;
    catalog=async()=>trialDecks(await all(),trial.priestId);
    await catalog();
    state.randomTrial=trial;
    process.env.JEV_OFFLINE='1';
    await save();
   }
   const registry=trial?randomTrialModels:driver==='candidate'?candidateModels:driver==='auto'?automaticModels:networkModels;
   if(driver!=='auto'&&!Object.hasOwn(registry,state.deck))throw Error('所选套牌没有对应的策略网络。');
   for(const [profile,model] of Object.entries(registry)){
    if(state.deck!=='random'&&state.deck!==profile)continue;
    const file=networkPath(model);
    try{
     const net=loadNet(file);
     const sha256=createHash('sha256').update(await readFile(file)).digest('hex');
     const list=networkModels[profile]===model?null:JSON.parse(await readFile(join('decks',profile,'list.json'),'utf8'));
     verifyNetwork(profile,model,net,sha256,list);
     networks[profile]={model,file,sha256};
    }catch(e){
     if(trial||driver!=='auto'||process.env.JEV_OFFLINE==='1')throw Error('无法加载 '+model+'：'+e.message);
     await note('无法加载 '+model+'，该套牌将交给外部 API。');
    }
   }
  }
  useNetwork(state.deck);
  if(foreground){
   await win.focus();
   await note('主机前台 · '+state.deck+' · '+(state.decisionModel??'外部 API'));
  }
 }
 // A freshly launched client may not create Power.log until its first match.
 // Only that exact missing-log condition is safe to treat as no active game.
 let initialSnapshot;
 try{initialSnapshot=await inspect()}catch(e){if(e.message!=='No Power.log found')throw e}
 const initial=initialSnapshot?.state;
 const tracked=checkpoint?.trackedGame;
 const stalled=checkpoint&&process.argv.includes('--stalled-runner');
 let pendingQueue=checkpoint?.queuePending===true;
 let confirmedIdle=false;
 let resuming=!!tracked&&
  initialSnapshot?.source===tracked.source&&initial?.gameNumber===tracked.number&&['RUNNING','COMPLETE'].includes(initial.status);
 const settlingOnly=!!state.pendingSettlement;
 if(settlingOnly&&(!resuming||pendingQueue||!supervised||!deckSelection||
    state.pendingSettlement.source!==tracked.source||state.pendingSettlement.number!==tracked.number||
    state.pendingSettlement.ordinal!==state.games+1||state.pendingSettlement.deckReceipt!==tracked.deckReceipt))
   state.stopReason='unverified_recovery_game';
 const stalledGame=stalled||checkpoint?.stopReason==='game_unresponsive';
 const activeSession=resuming&&initial.status==='RUNNING'?await sessionDir().catch(()=>null):null;
 if(!settlingOnly&&resuming&&initial.status==='RUNNING'&&(checkpoint?.disconnectRestartFailed||stalledGame||!activeSession||
   resolve(dirname(initialSnapshot.source))!==resolve(activeSession)||!await clientRunning())){
  const recovered=await sandboxMatch(true,stalledGame||!await clientRunning());
  if(recovered==='playing'){
   initialSnapshot=await inspect();
  }else if(recovered==='ready'){
   resuming=false;
   confirmedIdle=true;
   delete state.trackedGame;
  }else{
   state.stopReason='client_restart_failed';
   resuming=false;
  }
 }
 if(resumeGame&&(initial?.gameNumber!==resumeGame||initial.status!=='RUNNING'))throw Error('指定对局已经结束或发生变化。');
 const previousSessionIdle=game=>managedWindow&&sandboxRecovery.previousSessionIdle(game,state,{stopping:queueStopped});
 if(initial?.status==='RUNNING'&&!resumeGame&&!resuming&&!pendingQueue&&!confirmedIdle&&!state.stopReason&&
    await previousSessionIdle(initialSnapshot)){
  confirmedIdle=true;
  await note('旧客户端日志仍显示对局中。已确认本次启动尚未匹配、套牌页就绪，保留旧日志并继续。');
 }
 if(initial?.status==='RUNNING'&&!resumeGame&&!resuming&&!pendingQueue&&!confirmedIdle&&!state.stopReason){
  if(!checkpoint)throw Error('An existing game is running; refusing to queue over it');
  state.stopReason='unverified_recovery_game';
 }
 // A stalled between-game runner must pass the same queue-log and menu
 // guards as an ordinary postgame recovery, even after a supervisor restart.
 if(stalled&&!confirmedIdle&&!tracked&&!pendingQueue&&!state.lastSettled&&!state.stopReason&&!await queueStopped()){
  const current=await inspect().catch(error=>{if(error.message!=='No Power.log found')throw error});
  if(current?.state.status==='RUNNING')state.stopReason='unverified_recovery_game';
  else if(!await restartClient({executable:'C:/Program Files (x86)/Battle.net/Battle.net.exe',stopping:queueStopped,limitMs:60000}))
   state.stopReason=await queueStopped()||'client_restart_failed';
 }
 while(!state.stopReason){
  if(gameLimit!==null&&state.games>=gameLimit){state.stopReason='game_limit_reached';break}
  if(winLimit!==null&&state.wins>=winLimit){state.stopReason='win_limit_reached';break}
  const stop=await queueStopped();
  if(stop&&!resuming){state.stopReason=stop;break}
  const ordinal=state.games+1;state.currentGame=ordinal;state.phase='queueing';await save();
  // The BIG-IP cuts a session at 8 hours; renew it here, between games, once a game could run into that cut.
  if(!foreground&&!resuming&&!pendingQueue){
   const age=await vpnInUse()?await vpnAgeMs():null;
   if(age!=null&&age>VPN_RENEW_MS){
    await note(`game ${ordinal}: VPN session is ${(age/3600000).toFixed(1)} h old; renewing it before queueing`);
    const up=await renewVpn();
    if(!await restartClient()||!await toDeckScreen(click)){state.stopReason='client_restart_failed';break}
    await note(`game ${ordinal}: VPN ${up?'renewed':'not back, using Wi-Fi'}; client back on the deck screen`);
   }
  }
  // F-893, 2026-10-30 drill: a drop between games leaves the client on the deck screen with no dialog,
  // offline, and 開始 does nothing. It never reconnects in place, so any drop it logged means restart first.
  if(!localDesktop&&(await bnetDrops()).count>0){
   await note(`game ${ordinal}: client is offline (Battle.net dropped between games); restarting it`);
   if(await vpnInUse())await waitVpn();
   if(!await restartClient()||!await toDeckScreen(click)){state.stopReason='client_restart_failed';break}
  }
  // F-900: rank, opponent rank, coin and replays come only from HDT. Without it the game still runs.
  const hdt=await ensureHdt();
  if(hdt!=='running')await note(`game ${ordinal}: HDT was not running; ${hdt==='started'?'started it':'could not start it, this game has no rank or replay'}`);
  let started=resuming||ordinal===1&&resumeGame!==null,queuedOnce=pendingQueue,queueMark,deckReceipt,deckMismatch=false,queuedComplete=false;
  gameDeck=undefined;
  if(resuming||pendingQueue){
   if(deckSelection)gameDeck=(await catalog()).find(deck=>deck.id===state.currentDeck?.id);
   if(deckSelection&&!gameDeck){state.stopReason='unverified_recovery_game';break}
   if(gameDeck){process.env.JEV_DECK=gameDeck.profile;useNetwork(gameDeck.profile)}
   queueMark=state.queueMark;
   if(pendingQueue&&!resuming){
    queuedComplete=initial?.status==='COMPLETE'&&state.queueBaseline&&
     (initialSnapshot.source!==state.queueBaseline.source||initial.gameNumber!==state.queueBaseline.number);
    if(queuedComplete)started=true;
    else{
     const recovery=await sandboxMatch(true);
     if(recovery==='playing')started=true;
     else if(recovery!=='ready'){state.stopReason='match_failed_to_start';break}
     else{
      const restart=await restartStalledQueue(ordinal);
      if(restart==='failed'){state.stopReason=await queueStopped()||'client_restart_failed';break}
      if(restart==='restarted'){pendingQueue=false;queuedOnce=false}
     }
    }
   }
  }
  let rejected=state.queueRejected===true;
  const matchAttempts=sandboxDesktop?1+sandboxRecovery.matchRetries:3;
  for(let attempt=1;!started&&attempt<=matchAttempts;attempt++){
   if(await queueStopped())break;
   if(localDesktop){
    if(sandboxDesktop){
     const denied=await matchRejected();
     if(attempt>1||denied||!await localDeckReady(ordinal)){
      const recovered=await sandboxMatch(queuedOnce,false,denied?'match_rejected':undefined);
      if(recovered==='playing'){started=true;break}
      if(recovered!=='ready')break;
      state.phase='queueing';await save();
     }
    }else if(attempt!==1||!(await localDeckReady(ordinal)))break;
    if(deckSelection){
     if(queuedOnce&&trackQueue&&!state.queueRejected){
      // A ready-looking frame alone cannot rule out a pending queue.
      const dir=await sessionDir();
      if(!dir||dir!==state.queueSession||!await sandboxRecovery.noQueueSince(dir,state.queueOffsets).catch(()=>false))break;
     }
     if(!gameDeck){
      const pool=(await catalog()).filter(d=>!state.skippedDecks?.includes(d.id));
      gameDeck=state.plannedDeck?.ordinal===ordinal?chooseDeck(pool,state.plannedDeck.id):
       state.randomTrial?.balanced?chooseTrialDeck(pool,state.results):chooseDeck(pool,deckSelection);
      state.plannedDeck={ordinal,id:gameDeck.id};
      await save();
     }
     if(managedWindow){
      try{await fitDeckWindow(!queuedOnce&&!state.queuePending)}
      catch(error){
       state.stopReason='game_input_obstructed';state.error=error.message;
       await note('工作区检查未通过，未点击开战。'+error.message);break;
      }
     }
     gameDeck=await confirmOrRecoverDeck(gameDeck,queuedOnce);
     process.env.JEV_DECK=gameDeck.profile;
     state.currentDeck={id:gameDeck.id,name:gameDeck.name,profile:gameDeck.profile};
     useNetwork(gameDeck.profile);
     if(deckSelection!=='random')state.strategySha256=createHash('sha256').update(await readFile(join('decks',gameDeck.profile,'strategy.md'))).digest('hex');
     await save();
     queueMark=await latestDeckLog(deckLogs);
    }
   }else if(ordinal>1||attempt>1||process.argv.includes('--dismiss-results')){await click(1267,866);await wait(2000);for(let k=0;k<4;k++){await click(1280,1300);await wait(3000)}}
   if(trackQueue){
    const baseline=await inspect().catch(error=>{if(error.message!=='No Power.log found')throw error});
    if(baseline?.state.status==='RUNNING'&&!await previousSessionIdle(baseline)){
     state.stopReason='unverified_recovery_game';break;
    }
    if(deckSelection){
     const dir=await sessionDir();
     if(queuedOnce&&!state.queueRejected&&(!dir||dir!==state.queueSession||
       !await sandboxRecovery.noQueueSince(dir,state.queueOffsets).catch(()=>false)))break;
     state.queueSession=dir;
     state.queueOffsets=dir?await sandboxRecovery.queueOffsets(dir).catch(()=>null):null;
     if(managedWindow){
      try{await fitDeckWindow(false)}
      catch(error){
       state.stopReason='game_input_obstructed';state.error=error.message;
       await note('选牌后工作区检查未通过，未点击开战。'+error.message);break;
      }
     }
     await sandboxRecovery.stableDeckRead(win.deckGrid,menu=>matchesDeck(menu,gameDeck.binding),queueStopped);
     if(state.randomTrial&&!state.trialReady){
      const receipt={tag,deadline,queueUntil:queueUntil(),stability:state.randomTrial.stability??1,workarea:state.workarea,driver:state.driver,selection:deckSelection,offline:process.env.JEV_OFFLINE==='1',
       networks,first:gameDeck.profile,model:state.decisionModel};
      const path=join(process.env.LUSHI_EXCHANGE,'trial-ready-'+state.randomTrial.id+'.json');
      await writeFile(path+'.tmp',JSON.stringify(receipt));
      await renameWithRetry(path+'.tmp',path);
      state.trialReady=true;
     }
    }
    delete state.queueRejected;
    state.queuePending=true;
    state.queueMark=queueMark??null;
    state.queueBaseline={source:baseline?.source,number:baseline?.state.gameNumber};
    state.queueStartedAt=new Date().toISOString();
    state.phase='matching';await save();
   }
   if(!await click(1867,1174,true))break;
   queuedOnce=true;
   state.phase='matching';await save();
   const waitArgs=sandboxDesktop?['--watch-matchmaking']:[];
   const queueObserved=managedWindow&&state.queueSession&&Number.isSafeInteger(state.queueOffsets?.[1]);
   if(queueObserved)waitArgs.push('--queue-observation='+JSON.stringify({dir:state.queueSession,offset:state.queueOffsets[1]}));
   const ready=await child('src/await-game.mjs',waitArgs,{
    timeoutMs:queueObserved&&sandboxRecovery.queueHardLimitMs?sandboxRecovery.queueHardLimitMs+10_000:
     sandboxRecovery?.queueMatchTimeoutMs??150000});
   if(ready.code===0){started=true;break}
   if(sandboxDesktop&&ready.code===4){
    state.queueRejected=true;
    await note(`game ${ordinal}: 战网拒绝了对局匹配（1002002）`);
    if(rejected)break;
    rejected=true;
   }else if(managedWindow){
    const restart=await restartStalledQueue(ordinal);
    if(restart==='failed'){state.stopReason=await queueStopped()||'client_restart_failed';break}
    if(restart==='restarted'){queuedOnce=false;pendingQueue=false}
   }
  }
  if(!started){state.stopReason??=await queueStopped()||(rejected?'matchmaking_rejected':'match_failed_to_start');break}
  if(gameDeck){
   deckReceipt=resuming?tracked.deckReceipt:await matchedDeckId(deckLogs,queueMark);
   if(deckReceipt!==gameDeck.id){
    deckMismatch=true;
    const actual=deckReceipt&&(await catalog()).find(d=>d.id===deckReceipt);
    if(!actual){state.stopReason='deck_selection_mismatch';await note('匹配回执不属于已支持的暗牧或四十张防战，已停止自动操作。');break}
    gameDeck=actual;
    process.env.JEV_DECK=gameDeck.profile;
    state.currentDeck={id:gameDeck.id,name:gameDeck.name,profile:gameDeck.profile};
    useNetwork(gameDeck.profile);
    await note('本局匹配回执与所选 ID 未能核对，结算后停止续局。');
   }
  }
  const since=resuming?checkpoint.currentGameStartedAt:queuedComplete?checkpoint.queueStartedAt:new Date().toISOString();
  if(supervised){
   const game=await inspect();
   if(resuming&&(game.source!==tracked.source||game.state.gameNumber!==tracked.number)){
    state.stopReason='unverified_recovery_game';break;
   }
   const offsets=deckSelection?(resuming?tracked.offsets:await sandboxRecovery.queueOffsets(dirname(game.source)).catch(()=>null)):null;
   state.trackedGame={source:game.source,number:game.state.gameNumber,deckReceipt,offsets};
  }
  if(trackQueue){clearQueue();delete state.recoveryReason}
  const alreadyComplete=queuedComplete||resuming&&initialSnapshot.state.status==='COMPLETE';
  state.phase=state.pendingSettlement?'settling':'playing';state.currentGameStartedAt=since;await save();await note(`game ${ordinal} ${resuming?'resumed':'started'}`);
  const logPath=join(dir,`game-${String(ordinal).padStart(4,'0')}.log`);
  const independent=supervised&&!!deckSelection;
  const settlement=independent?await import('../src/ranked-settlement.mjs'):null;
  const waiting=independent&&!!state.pendingSettlement;
  if(waiting&&!settlement.pendingMatches(state)){state.stopReason='unverified_recovery_game';break}
  if(alreadyComplete||waiting)await appendFile(logPath,'');
  let run=alreadyComplete||waiting?{code:0}:await child('src/loop.mjs',[],{outputFile:logPath,timeoutMs:48*60000,append:resuming});
  resuming=false;pendingQueue=false;
  if(supervised&&!independent&&(run.timedOut||run.signal)){state.stopReason='game_unresponsive';break}
  let lost=false;
  const sandboxDisconnected=async()=>sandboxDesktop&&(run.code===3||(run.code!==0&&!await clientRunning()));
  if(await sandboxDisconnected()){
   while(sandboxRecovery.reserveReconnect(state,ordinal)){
    const recovered=await sandboxMatch(true,true,'client_disconnected');
    if(supervised&&state.disconnectRestartFailed){
     // Keep the original game receipt until the next process checks for a rejoin.
     state.stopReason=await queueStopped()||'client_restart_failed';break;
    }
    if(recovered!=='playing'){lost=true;break}
    state.phase='playing';await save();
    const again=logPath.replace(/\.log$/,'-rejoin.log');
    run=await child('src/loop.mjs',[],{outputFile:again,timeoutMs:48*60000});
    await appendFile(logPath,await readFile(again));
    if(!await sandboxDisconnected())break;
   }
   if(state.stopReason)break;
   if(await sandboxDisconnected())lost=true;
  }
  if(run.code===3&&!localDesktop){
   await writeFile(join(dir,`game-${String(ordinal).padStart(4,'0')}-Power-before-restart.log`),lastGameLog(await readFile((await latestLog()).path,'utf8')));
   const how=await recover(ordinal);
   if(how==='failed'){state.stopReason='client_restart_failed';break}
   if(how==='rejoined'){const again=logPath.replace(/\.log$/,'-rejoin.log');run=await child('src/loop.mjs',[],{outputFile:again,timeoutMs:48*60000});await appendFile(logPath,await readFile(again))}
   else lost=true;
  }
  const gameOutput=await readFile(logPath,'utf8');
  const failureKind=settlement?.interruption(run,gameOutput);
  // Persist the read-only checkpoint before optional health/rank work or a
  // delay. A restarted runner must not replay the interrupted action.
  const settled=independent&&!lost?await settlement.settleTrackedGame(state,{
    ordinal,failureKind,inspect,save,heartbeat
  }):null;
  state.phase='settling';await save();
  await writeFile('runtime/last-game.log',gameOutput);
  if(!settled?.stopReason)await wait(20000);
  const health=await child('runtime/health.mjs',localDesktop?[since,'--model-only']:[since]);
  const rank=localDesktop&&hdt==='failed'?{text:'本局无 HDT 记录'}:await child('runtime/rank.mjs');
  // Lost to a drop: the new client has no Power.log, and latestLog() would hand back an older session's.
  const finalSnapshot=lost?null:settled?settled.snapshot:await inspect();
  const post=finalSnapshot?.state??{status:'DISCONNECTED'};
  if(supervised&&!independent&&run.code===2&&!lost&&(!state.trackedGame?.source||state.trackedGame.source!==finalSnapshot.source||
    !Number.isSafeInteger(state.trackedGame.number)||state.trackedGame.number!==post.gameNumber)){
   state.stopReason='unverified_recovery_game';
   break;
  }
  if(!lost&&finalSnapshot){
   const power=await readFile(finalSnapshot.source??(await latestLog()).path,'utf8').catch(e=>{
    if(settled?.stopReason&&e.code==='ENOENT')return '';throw e;
   });
   if(power)await writeFile(join(dir,`game-${String(ordinal).padStart(4,'0')}-Power.log`),lastGameLog(power));
  }
  const decisions=await readFile('runtime/decisions.jsonl','utf8').catch(e=>{if(independent&&e.code==='ENOENT')return '';throw e});
  const rows=decisions.split('\n').filter(Boolean).filter(l=>{try{return JSON.parse(l).createdAt>=since}catch{return false}});
  await writeFile(join(dir,`game-${String(ordinal).padStart(4,'0')}-decisions.jsonl`),rows.join('\n')+'\n');
  if(localDesktop&&process.env.LUSHI_EXCHANGE){
   const gestures=await readFile('runtime/gestures.jsonl','utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e});
   const records=gestures.split('\n').filter(line=>{try{return JSON.parse(line).createdAt>=since}catch{return false}});
   await writeFile(join(dir,`game-${String(ordinal).padStart(4,'0')}-gestures.jsonl`),records.join('\n')+(records.length?'\n':''));
  }
  const localResult=post.status==='COMPLETE'?{WON:'Win',LOST:'Loss',TIED:'Tie'}[post.me?.playstate]:null;
  const result=lost?'Disconnected':(settled?settled.result:localDesktop?localResult:/^(Win|Loss|Tie)\b/.exec(health.text)?.[1])??'Unknown';
  const interrupted=settled?.failureKind??state.pendingSettlement?.failureKind;
  const consecutiveFailure=interrupted&&state.results.at(-1)?.interrupted;
  if(independent&&state.results.some(r=>r.ordinal===ordinal||r.gameSource===state.trackedGame.source&&r.gameNumber===state.trackedGame.number)){
   state.stopReason='unverified_recovery_game';break;
  }
  // Exit 2 means loop verified a committed mulligan and played out the actual hand.
  // A supervised timer may absorb one isolated incident, never a stale game receipt.
  const recoveredMulligan=run.code===2&&post.status==='COMPLETE'&&result!=='Unknown';
  const continueAfterMulligan=recoveredMulligan&&supervised&&!state.results.at(-1)?.recoveredMulligan;
  state.results.push({ordinal,since,finishedAt:new Date().toISOString(),result,gameNumber:post.gameNumber??state.trackedGame?.number,turn:post.turn,health:health.text,rank:rank.text,plannerVersion:state.plannerVersion,logPath,
    ...(independent?{gameSource:state.trackedGame.source}:{}),
    ...(interrupted?{interrupted:true,failureKind:interrupted}:{}),
    ...(recoveredMulligan?{recoveredMulligan:true}:{}),
    ...(state.decisionModel?{decisionModel:state.decisionModel,decisionModelSha256:state.decisionModelSha256}:{}),
    ...(gameDeck?{deck:gameDeck.profile,deckId:gameDeck.id,deckName:gameDeck.name,matchedDeckId:deckReceipt}:{})});
  if(localDesktop&&result==='Unknown')state.incomplete=(state.incomplete??0)+1;
  else state.games++;
  if(result==='Win'){state.wins++;state.consecutiveLosses=0}else if(result==='Loss'||result==='Disconnected'){state.losses++;state.consecutiveLosses++}else if(result==='Tie'){state.ties++;state.consecutiveLosses=0}
  if(settled?.stopReason){
   state.stopReason=settled.stopReason;
   await note(`game ${ordinal} | unconfirmed result | ${state.stopReason}`);
   break;
  }
  delete state.pendingSettlement;
  if(supervised&&deckSelection){
   const last=state.trackedGame;
   state.lastSettled=post.status==='COMPLETE'&&last?.source===finalSnapshot?.source&&last?.number===post.gameNumber&&last.offsets?last:null;
   delete state.plannedDeck;
  }
  delete state.trackedGame;
  delete state.queueMark;
  await note(`game ${ordinal} | ${result} | ${health.text} | HDT: ${rank.text} | losses in row ${state.consecutiveLosses}`);
  state.phase='between_games';await save();
  if(deckMismatch){state.stopReason='deck_selection_mismatch';break}
  if(health.code!==0){state.stopReason='model_trouble';break}
  if(interrupted){
   await note(`game ${ordinal} | confirmed after interruption | ${interrupted}`);
   if(consecutiveFailure){state.stopReason='repeated_game_failure';break}
   continue;
  }
  if(continueAfterMulligan){
   await note(`game ${ordinal}: 换牌回执有偏差，已按实际手牌完成并核对结算，按原计划继续。`);
   continue;
  }
  if(recoveredMulligan){state.stopReason='mulligan_execution_misfire';break}
  if(lost){if(state.gameReconnects>=3){state.stopReason='repeated_disconnects';break}}
  else if(run.code!==0||run.timedOut||post.status!=='COMPLETE'||result==='Unknown'){state.stopReason='game_incomplete_or_runner_error';break}
 }
}catch(e){
 const deckMismatch=e.message.startsWith('天梯页未能确认套牌 ')||e.message==='开始匹配前未能确认所选套牌。';
 state.stopReason=await queueStopped()||(deckMismatch?'deck_picture_mismatch':e.message.startsWith('input_target_not_hearthstone')?'game_input_obstructed':'runner_error');
 state.error=e.message;
 await note(`STOP ${e.message}`);
}
finally{
 const retry=supervised&&recoverableBatchStops.has(state.stopReason);
 const last=state.results.at(-1);
 if(!retry&&localDesktop&&state.phase==='between_games'&&last&&['Win','Loss','Tie'].includes(last.result)){
  try{
   const scene=(await inspect()).state;
   if(scene.status==='COMPLETE'&&scene.gameNumber===last.gameNumber)
    await localDeckReady(last.ordinal,true);
  }catch{await note('本批已结束，请手动返回套牌选择界面。')}
 }
 win.stop();
 if(!retry){state.phase='stopped';state.finishedAt=new Date().toISOString()}
 await save();await note(`STOP ${state.stopReason}; ${state.games} games, ${state.wins} wins, ${state.losses} losses, ${state.ties} ties`);
 if(Number(await readFile(lock,'utf8').catch(()=>''))===process.pid)await renameWithRetry(lock,join(dir,'finished-runner.lock'));
 if(!retry&&localDesktop&&process.env.LUSHI_EXCHANGE){
  const {exportBatch,publishBatchSummary}=await import('../vm/batch-evidence.mjs');
  await publishBatchSummary('runtime',process.env.LUSHI_EXCHANGE,process.pid);
  await exportBatch(dir,state,process.env.LUSHI_EXCHANGE);
 }
}
if(localDesktop&&!normalBatchEnd(state.stopReason))process.exitCode=1;
