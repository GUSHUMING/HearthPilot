import http from 'node:http';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {isIPv4} from 'node:net';
import {randomBytes,randomUUID} from 'node:crypto';
import {access,readFile,mkdir,rename,stat,unlink,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {combineGames,makeArchiveReader,summarize} from './history.mjs';
import {applyReview,reviewBatches} from './deck-reviews.mjs';
import {batchLimit} from '../src/batch-limit.mjs';
import {deckProfiles} from '../src/game-decks.mjs';
import {legacyTimer,legacyDeadline,submitLegacyBatch} from '../vm/legacy-batch-plan.mjs';
import {candidateModels,clearNetworkRequest,decisionDriver,networkFile,networkModel,networkModels,networkPath,stageNetworkRequest} from '../vm/batch-driver.mjs';
import {MODEL_RELAY_VERSION,startHostModelPump} from '../vm/model-relay.mjs';
import {mirrorRoute,mirrorVersion,startMirrorBridge} from './mirror.mjs';

const here=dirname(fileURLToPath(import.meta.url)),root=dirname(here);
const assets=new Map([['/',['index.html','text/html; charset=utf-8']],['/app.js',['app.js','text/javascript; charset=utf-8']],
  ['/app.css',['app.css','text/css; charset=utf-8']],['/benedictus.png',['benedictus.png','image/png']]]);
const failure=(code,message)=>Object.assign(new Error(message),{code});
const run=promisify(execFile);
function legacyMessage(text){
  return text.replace(/宿主机?语言模型/g,'主电脑上的语言模型').replace(/宿主机?/g,'主电脑')
    .replace(/(?:隔离)?来宾机?服务/g,'沙盒控制服务').replace(/(?:隔离)?来宾机?/g,'沙盒');
}
function privateIP(ip){return isIPv4(ip)&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)}
async function powershell(code,timeout){
  const program="[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$ErrorActionPreference='Stop';try{"+code+"}catch{[Console]::Error.WriteLine($_.Exception.Message);exit 1}";
  return run('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{cwd:root,windowsHide:true,timeout,maxBuffer:16384});
}
let rebootCheck=null;
async function offlineReason(){
  if(process.platform!=='win32')return '沙盒尚未连接。';
  if(!rebootCheck||Date.now()-rebootCheck.at>60000){
    const probe=powershell("$h=(Get-CimInstance Win32_ComputerSystem).HypervisorPresent; $pending=Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'; if(-not $h -and $pending){'restart'}",6000)
      .then(({stdout})=>stdout.trim()==='restart'?'Windows 有待完成的重启。请重启后启动沙盒。':'沙盒尚未连接。').catch(()=>'沙盒尚未连接。');
    rebootCheck={at:Date.now(),probe};
  }
  return rebootCheck.probe;
}
async function launchSandbox(){
  if(process.platform!=='win32')throw failure(409,'请在运行 Windows 的主电脑上启动 Windows 沙盒。');
  try{return (await powershell("& './scripts/start-isolated.ps1' -SandboxOnly",180000)).stdout.trim().slice(-300)||'已提交沙盒启动请求。'}
  catch(e){throw failure(409,e.stderr?.trim().replace(/#< CLIXML[\s\S]*/,'').slice(0,300)||'沙盒启动失败，请检查 Windows 虚拟化组件。')}
}
async function restoreLegacyGuest(remote,sandbox,closed){
  const request=randomUUID(),receipt=join(sandbox,'connection','launch-'+request+'.json');
  await writeFile(receipt,JSON.stringify({recoverDeck:true}),{flag:'wx'});
  try{
    await remote('/launch-game',{request});
    const expires=Date.now()+125000;
    while(!closed()&&Date.now()<expires){
      const state=await readFile(receipt,'utf8').then(JSON.parse).catch(()=>null);
      if(state?.state==='deck_ready')return;
      if(state?.state==='error')throw failure(409,String(state.message??'未能恢复炉石套牌页。').slice(0,200));
      await delay(600);
    }
    throw failure(409,'恢复炉石套牌页超时，请检查战网登录和客户端更新。');
  }finally{await unlink(receipt).catch(()=>{})}
}
async function legacyNetworkReady(sandbox){
  const exchange=join(sandbox,'connection'),marker=join(exchange,'batch-driver-version.txt');
  try{
    const [version,prepared,guestInfo]=await Promise.all([
      readFile(marker,'utf8'),stat(marker),stat(join(exchange,'guest.json'))
    ]);
    if(prepared.mtimeMs<guestInfo.mtimeMs)return 0;
    if(version.trim()==='2'){
      await Promise.all(Object.values(networkModels).map(model=>access(join(sandbox,'seed',networkPath(model)))));
      return 2;
    }
    if(version.trim()==='1'){
      await access(join(sandbox,'seed',networkFile));
      return 1;
    }
  }catch{}
  return 0;
}
export async function sharedGuest(exchange,tokenFile,allowAddress=privateIP){
  try{
    const info=JSON.parse((await readFile(join(exchange,'guest.json'),'utf8')).replace(/^\uFEFF/,''));
    if(!privateIP(info.address)||!allowAddress(info.address))throw Error('无效的沙盒私网地址');
    const token=(await readFile(tokenFile,'utf8')).trim();
    return guestConnection({LUSHI_GUEST_URL:'http://'+info.address+':19761',LUSHI_GUEST_TOKEN:token});
  }catch(e){if(e.code==='ENOENT')return null;throw e}
}
function guestConnection(env){
  if(!env.LUSHI_GUEST_URL||!env.LUSHI_GUEST_TOKEN)return null;
  const url=new URL(env.LUSHI_GUEST_URL);
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)
    throw Error('沙盒连接地址格式无效');
  return async(endpoint,body,{timeoutMs=4500}={})=>{
    const res=await fetch(url.href.replace(/\/$/,'')+endpoint,{
      method:body===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),
      headers:{Authorization:'Bearer '+env.LUSHI_GUEST_TOKEN,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(!res.ok){
      let message='沙盒控制服务返回 HTTP '+res.status+'。';
      if((endpoint==='/start'||endpoint==='/deck/bind')&&res.status===409){
        const data=await res.json().catch(()=>null);
        if(typeof data?.error==='string'&&data.error.length<=240&&!/[\r\n]/.test(data.error))
          message=legacyMessage(data.error);
      }
      throw failure(res.status>=400&&res.status<500?res.status:502,message);
    }
    if(res.status===204)return {};
    return await res.json();
  };
}
export async function resolveGuest(env=process.env,sandbox=env.LUSHI_VMWARE_STATE||join(root,'.local','sandbox')){
  return env.LUSHI_GUEST_URL||env.LUSHI_GUEST_TOKEN?guestConnection(env):
    sharedGuest(join(sandbox,'connection'),join(sandbox,'secret','token.txt'));
}
async function body(req){
  let size=0;const parts=[];
  for await(const chunk of req){size+=chunk.length;if(size>2048)throw failure(413,'请求过大');parts.push(chunk)}
  try{return JSON.parse(Buffer.concat(parts).toString('utf8')||'{}')}catch{throw failure(400,'无效的 JSON')}
}
// A host "3d enabled" banner is also present when the guest loaded the
// display-only driver. Use the latest guest initialization in the current log.
export function guest3DFromLog(text){
  let result=null;
  for(const match of text.matchAll(/Guest: vm3d: (?:WDDM Miniport Loading|WDDM 3D is (on|off)\.)/g)){
    result=match[1]?match[1]==='on':null;
  }
  return result;
}
export function vmwareGraphics(machine){
  const file=join(dirname(machine),'vmware.log');
  let signature,value;
  return async()=>{
    try{
      const info=await stat(file);
      const key=[info.ino,info.mtimeMs,info.size].join('/');
      if(key===signature)return value;
      if(info.size>8*1024*1024)return null;
      value=guest3DFromLog(await readFile(file,'utf8'));
      signature=key;
      return value;
    }catch{return null}
  };
}

export function createDashboard({runtime=join(root,'runtime'),sandbox=join(root,'.local','sandbox'),cachePath=join(runtime,'dashboard-guest-history.json'),guest,guestResolver,guestLocal=false,graphics,guestLabel='游戏沙盒',launch=launchSandbox,offline=offlineReason,review=applyReview,selectedModel=async()=>null,vmware=false,mirror,
  activate=async request=>(await import('../launcher/model-settings.mjs')).activateModel(request)}={}){
  const connection=guestResolver??(async()=>guest!==undefined?guest:resolveGuest(process.env,sandbox));
  const token=randomBytes(24).toString('hex'),history=makeArchiveReader(runtime);
  let busy=false,restoreAbort=null,lastRefresh=null,cachedRemote=[],cachedLoaded=false;
  const batchesDir=join(sandbox,'connection','batches'),guidePath=join(root,'decks','priest-shadow','strategy.md');
  const archivedGuest=makeArchiveReader(batchesDir,{metadataOnly:true});
  const warriorGuidePath=join(root,'decks','warrior-control','strategy.md');
  const pirateGuidePath=join(root,'decks','warrior-pirate','strategy.md');
  let reviewState=null;
  let gameOperation=null,gameNotice='';
  async function pendingGameOperation(){
    if(!gameOperation)return null;
    const operation=gameOperation;
    const receipt=await readFile(operation.file,'utf8').then(JSON.parse).catch(()=>null);
    if(!['deck_ready','error','waiting'].includes(receipt?.state)&&Date.now()<operation.expires)return operation;
    if(gameOperation===operation){
      gameNotice=receipt?.message??'等待炉石返回套牌页超时，请查看虚拟机。';
      gameOperation=null;
    }
    await unlink(operation.file).catch(()=>{});
    return null;
  }
  async function requestGameOperation(remote,kind){
    const request=randomUUID(),file=join(sandbox,'connection','launch-'+request+'.json');
    const operation={kind,file,expires:Date.now()+(kind==='opening'?930000:155000)};
    await writeFile(file,JSON.stringify(kind==='opening'?{loginBattleNet:true}:{restartGame:true}),{flag:'wx'});
    gameNotice='';
    gameOperation=operation;
    try{await remote('/launch-game',{request})}
    catch(e){
      if(e.code>=400&&e.code<500){gameOperation=null;await unlink(file).catch(()=>{});throw e}
      // Dispatch may already have reached the VM. Keep the reservation until its receipt.
      return '已提交命令，正在等待虚拟机报告执行结果。';
    }
    return kind==='opening'?'已请求战网打开炉石。':'已请求重启炉石并回到套牌页。';
  }
  async function startReview(tag,profile='priest-shadow'){
    if(reviewState?.running)throw failure(409,'已有复盘正在进行');
    const batches=await reviewBatches(batchesDir);
    if(!deckProfiles.has(profile)||!batches.some(batch=>batch.tag===tag&&batch.profile===profile))throw failure(400,'请选择至少有两局所选套牌结算记录的沙盒批次');
    if(reviewState?.running)throw failure(409,'已有复盘正在进行');
    reviewState={tag,profile,running:true,message:'Codex 正在复盘这个批次…'};
    Promise.resolve().then(()=>review(join(batchesDir,tag),root,profile)).then(result=>{
      reviewState={tag,profile,running:false,message:result.applied
        ? '已根据 '+result.games+' 局对战更新攻略，下批对局将使用新提示词。'
        : '已复核 '+result.games+' 局对战，攻略无需再次更新。'};
    }).catch(error=>{reviewState={tag,profile,running:false,message:'复盘失败。'+error.message}});
  }
  async function remoteHistory(remote){
    if(!cachedLoaded){
      try{cachedRemote=combineGames(JSON.parse(await readFile(cachePath,'utf8')))}catch(e){if(e.code!=='ENOENT')throw e}
      cachedLoaded=true;
    }
    const mapped=await readFile(join(sandbox,'connection','history.json'),'utf8').then(txt=>JSON.parse(txt.replace(/^\uFEFF/,'')).games).catch(e=>{if(e.code==='ENOENT')return [];throw e});
    if(!Array.isArray(mapped))throw Error('无效的沙盒归档');
    let live=[],warning='';
    if(remote){
      try{const data=await remote('/history');if(!Array.isArray(data.games))throw Error();live=data.games}
      catch{warning='沙盒对局记录尚未同步'}
    }
    const merged=combineGames([...live,...mapped].map(row=>({...row,environment:'guest'})),cachedRemote);
    if(JSON.stringify(merged)!==JSON.stringify(cachedRemote)){
      await mkdir(dirname(cachePath),{recursive:true});
      await writeFile(cachePath+'.tmp',JSON.stringify(merged));
      await rename(cachePath+'.tmp',cachePath);
      cachedRemote=merged;
    }
    return {rows:cachedRemote,warning};
  }
  async function status(remote){
    if(!remote)return {configured:false,isolated:false,ready:false,running:false,reason:await offline(),label:guestLabel};
    const s=await remote('/status');
    if(s?.isolated!==true)return {configured:true,isolated:false,ready:false,running:false,reason:'沙盒未通过隔离检查，请从启动器重新连接沙盒。'};
    const ready=s.ready===true,running=s.running===true;
    const modern=s.readinessVersion===1;
    const readinessCode=modern&&typeof s.readinessCode==='string'?s.readinessCode:running?'running':ready?'ready':'unknown';
    let reason=typeof s.reason==='string'?legacyMessage(s.reason.slice(0,200)):'';
    // Older services return the previous batch error in place of today's readiness probe.
    if(!modern&&!running&&(reason.startsWith('沙盒批次提前停止')||ready)){
      reason=ready?'狂野套牌选择界面已就绪。':'打开「显示沙盒窗口」，检查炉石连接并选中狂野暗牧套牌，然后重试。';
    }
    const marker=!s.timedBatches&&!s.strategyVersion&&!process.env.LUSHI_GUEST_URL?await legacyTimer(sandbox):null;
    let lastBatch=s.lastBatch;
    if(marker){
      try{lastBatch=JSON.parse(await readFile(join(sandbox,'connection','last-batch-summary.json'),'utf8')).message}catch{}
    }
    const deadline=marker&&s.running?await legacyDeadline(sandbox,marker):Number.isSafeInteger(s.deadline)?s.deadline:null;
    let batch=s.batch;
    const localExchange=!guestLocal&&!process.env.LUSHI_GUEST_URL;
    if(localExchange){
      const mapped=await readFile(join(sandbox,'connection','batch-progress.json'),'utf8').then(JSON.parse).catch(()=>null);
      if(!running&&mapped?.phase==='stopped'&&mapped.stopReason==='batch_status_write_failed'&&
        lastBatch==='上一批控制器提前退出，未写入本批结算报告。')lastBatch=mapped.message;
      // An old guest service can reuse the runner's compact, atomic export.
      // A recently closed batch must never be shown as the current match.
      if((!batch||batch.tag===mapped?.tag)&&mapped?.phase==='stopped'&&!running&&mapped.message===lastBatch)batch=mapped;
      if((!batch||batch.tag===mapped?.tag)&&mapped&&mapped.phase!=='stopped'&&running&&['running','stopping'].includes(readinessCode)&&
        (deadline===null?mapped.deadline===null:mapped.deadline===deadline))batch=mapped;
    }
    const decisionDriverVersion=[1,2].includes(s.decisionDriverVersion)?s.decisionDriverVersion:0;
    const legacyDriver=decisionDriverVersion<2&&s.strategyVersion>=1&&localExchange?await legacyNetworkReady(sandbox):0;
    const current=decisionDriverVersion===2||legacyDriver===2;
    const selfplayNetwork=!current&&(decisionDriverVersion===1?s.selfplayNetwork===networkModel:legacyDriver===1)?networkModel:null;
    const selfplayNetworks=decisionDriverVersion===2?
      Object.fromEntries(Object.entries(networkModels).filter(([profile,model])=>s.selfplayNetworks?.[profile]===model)):
      legacyDriver===2?networkModels:selfplayNetwork?{'priest-shadow':selfplayNetwork}:{};
    const recoveryInGuest=s.canRecoverMatch===true;
    const canRecoverMatch=recoveryInGuest||(!process.env.LUSHI_GUEST_URL&&
      await access(join(sandbox,'seed','src','sandbox-recovery.mjs')).then(()=>true,()=>false));
    return {configured:true,isolated:true,ready,running,readinessCode,strategyVersion:s.strategyVersion??0,
      modelRelayVersion:Number.isSafeInteger(s.modelRelayVersion)?s.modelRelayVersion:0,
      ...(Array.isArray(s.decks)?{decks:s.decks}:{}),
      decisionDriverVersion,selfplayNetwork,selfplayNetworks,legacyDriver,
      candidateNetworks:decisionDriverVersion===2?Object.fromEntries(Object.entries(candidateModels)
        .filter(([profile,model])=>s.candidateNetworks?.[profile]===model)):{},
      ...(running&&s.batchDriver&&decisionDriver(s.batchDriver)?{batchDriver:s.batchDriver}:{}),
      ...(running&&(s.batchDeck==='random'||(Array.isArray(s.decks)&&s.decks.some(d=>d.id===s.batchDeck)))?{batchDeck:s.batchDeck}:{}),
      ...(batch&&typeof batch==='object'?{batch}:{}),canRecoverMatch,recoveryInGuest,
      timedBatches:s.timedBatches===true||!!marker,deadline,
      ...(s.timedVMRecovery===true?{timedVMRecovery:true,...(running&&s.rebooting===true?{rebooting:true}:{})}:{}),
      lastBatch:typeof lastBatch==='string'?legacyMessage(lastBatch.slice(0,240)):'',reason,label:guestLabel};
  }
  // Reading every legacy Power log on a cold VM can take longer than
  // the page timeout. Share one scan and serve the last complete snapshot.
  let archiveScan,guestGames=[],archiveWarning='';
  async function dashboardHistory(){
    if(!guestLocal)return history();
    if(!archiveScan){
      archiveScan=history().then(rows=>{
        guestGames=rows;
        archiveWarning='';
      },()=>{archiveWarning='历史战绩读取失败，稍后自动重试。'}).finally(()=>{archiveScan=null});
    }
    let timer;
    try{
      await Promise.race([archiveScan,new Promise(done=>{timer=setTimeout(done,350)})]);
    }finally{clearTimeout(timer)}
    return guestGames;
  }
  async function overview(){
    const remote=await connection().catch(()=>null);
    const [local,guide,g,h,batches,warriorGuide,exported]=await Promise.all([dashboardHistory(),readFile(guidePath,'utf8'),
      status(remote).catch(()=>({configured:true,isolated:false,ready:false,running:false,reason:guestLabel+'控制服务未响应，请确认环境已启动。',label:guestLabel})),
      guestLocal?{rows:[]}:remoteHistory(remote).catch(()=>({rows:cachedRemote,warning:'沙盒对局记录尚未同步'})),
      guestLocal?[]:reviewBatches(batchesDir),readFile(warriorGuidePath,'utf8'),guestLocal?[]:archivedGuest()]);
    if(guestLocal)h.warning=archiveWarning||(archiveScan?'正在加载历史战绩…':'');
    const games=combineGames(h.rows,local,exported.map(row=>({...row,environment:'guest'})));
    const pirateGuide=await readFile(pirateGuidePath,'utf8').catch(error=>{
      if(guestLocal&&error.code==='ENOENT')return '此虚拟机尚未安装海盗战。';
      throw error;
    });
    const rageGuide=await readFile(join(root,'decks','warrior-pirate-rage','strategy.md'),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e});
    const discardGuide=await readFile(join(root,'decks','warlock-discard','strategy.md'),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e});
    const guides={'warlock-discard':discardGuide,'warrior-pirate-rage':rageGuide,'priest-shadow':guide,'warrior-control':warriorGuide,'warrior-pirate':pirateGuide};
    const catalog=new Map((g.decks??[]).map(d=>[d.id,d.profile]));
    for(const row of games)if(!row.deck&&catalog.has(row.deckId))row.deck=catalog.get(row.deckId);
    const statsByDeck=Object.fromEntries([...deckProfiles.keys()].map(profile=>[profile,summarize(games.filter(g=>g.deck===profile))]));
    const model=await selectedModel().catch(()=>null);
    if(g.isolated&&graphics){
      const accelerated=await graphics().catch(()=>null);
      if(typeof accelerated==='boolean')g.graphics3D=accelerated;
    }
    const operation=vmware?await pendingGameOperation():null;
    const guestStatus=restoreAbort&&g.isolated?{...g,batch:null,ready:false,running:true,readinessCode:
      restoreAbort.signal.aborted?'stopping':'reconnecting',reason:'正在恢复炉石套牌页。'}:g;
    if(operation&&g.isolated&&!guestStatus.running){
      Object.assign(guestStatus,{ready:false,readinessCode:operation.kind,
        reason:operation.kind==='opening'?'正在打开炉石，请留意战网提示。':'正在重启炉石并返回套牌页。'});
    }
    return {games,stats:summarize(games),statsByDeck,guide,guides,guest:guestStatus,historyWarning:h.warning??'',modelSelectionVersion:1,ollamaRoutingVersion:1,modelRelayVersion:MODEL_RELAY_VERSION,battleControlsVersion:19,guestLocal,
      ...(vmware?{consoleMirrorVersion:mirrorVersion,gameNotice}:{}),
      model:model?{provider:model.provider,name:model.model,...(model.provider==='openai'?{hasApiKey:!!model.apiKey}:{})}:null,batches,review:reviewState,token};
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('Cache-Control','no-store');
    const json=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value))};
    try{
      const port=server.address().port,host=req.headers.host;
      if(host!=='127.0.0.1:'+port&&host!=='localhost:'+port)throw failure(403,'请求来源无效');
      const path=req.url;
      if(req.method==='GET'&&assets.has(path)){
        const [file,type]=assets.get(path);const data=await readFile(join(here,'public',file));
        res.writeHead(200,{'Content-Type':type});res.end(data);return;
      }
      if(mirror&&mirrorRoute(req.method,path)){
        if(req.method==='POST'&&(req.headers.origin!=='http://'+host||
          !/^[0-9a-f]{48}$/.test(req.headers['x-lushi-token']??'')))throw failure(403,'请从当前控制台执行操作');
        if(req.method==='POST'&&req.headers['content-type']?.split(';')[0]!=='application/json')
          throw failure(415,'需要 JSON 请求');
        const data=req.method==='POST'?await body(req):undefined;
        const result=await mirror(req.method,path,req.headers['x-lushi-token'],data);
        if(req.method==='GET'&&result.status===200)result.data.guestLocal=true;
        json(result.status,result.data);return;
      }
      if(mirror){json(404,{error:'页面不存在'});return}
      if(req.method==='GET'&&path==='/api/overview'){
        // An overlapping refresh shares one history write.
        lastRefresh??=overview().finally(()=>{lastRefresh=null});json(200,await lastRefresh);return;
      }
      if(req.method==='POST'&&(mirrorRoute(req.method,path)||path==='/api/model/activate')){
        if(req.headers.origin!=='http://'+host||req.headers['x-lushi-token']!==token)throw failure(403,'请从当前控制台执行操作');
        if(req.headers['content-type']?.split(';')[0]!=='application/json')throw failure(415,'需要 JSON 请求');
        const data=await body(req),start=path==='/api/start';
        if(guestLocal&&path==='/api/model/activate')throw failure(409,'请在主电脑上设置语言模型。');
        if(path==='/api/review'){
          if(guestLocal)throw failure(409,'请在主电脑的控制台发起 Codex 复盘。');
          await startReview(data?.tag,data?.profile);json(202,{ok:true,message:'已提交 Codex 复盘。'});return;
        }
        const limit=start?batchLimit(data):null;
        if(start&&!limit)throw failure(400,'请选择一种对局方式：1 至 100 局，或大于零的小时数。');
        const driver=start?decisionDriver(data?.driver):null;
        if(start&&!driver)throw failure(400,'请选择可用的对战策略。');
        if(path==='/api/stop'&&restoreAbort){restoreAbort.abort();json(200,{ok:true});return}
        if(busy)throw failure(409,'上一条控制命令尚未完成');
        busy=true;
        try{
          if(path==='/api/sandbox/start'&&!vmware){json(200,{ok:true,message:await launch()});return}
          const gameCommand=path==='/api/sandbox/start'||path==='/api/game/restart';
          if(path==='/api/game/restart'&&!vmware)throw failure(404,'当前环境不支持此操作。');
          const operation=vmware?await pendingGameOperation():null;
          if(operation){
            if(gameCommand&&operation.kind===(path==='/api/sandbox/start'?'opening':'restarting')){
              json(202,{ok:true,message:'已提交炉石操作，请等待套牌页就绪。'});return;
            }
            throw failure(409,'炉石启动或重启尚未完成。');
          }
          const remote=await connection();
          if(path==='/api/sandbox/start'&&!remote){json(200,{ok:true,message:await launch()});return}
          if(!remote)throw failure(409,'请先启动沙盒，等沙盒连接后再操作。');
          const g=await status(remote).catch(error=>{if(path==='/api/sandbox/start')return null;throw error});
          if(path==='/api/sandbox/start'&&!g?.isolated){json(200,{ok:true,message:await launch()});return}
          if(gameCommand){
            if(!g.isolated||g.running)throw failure(409,'请等当前对战结算后再操作。');
            if(path==='/api/sandbox/start'&&g.ready){json(200,{ok:true,message:'炉石已登录，套牌页已就绪。'});return}
            if(path==='/api/sandbox/start'&&g.readinessCode!=='game_window')
              throw failure(409,'炉石客户端已打开，请在虚拟机查看当前画面。');
            const kind=path==='/api/sandbox/start'?'opening':'restarting';
            json(202,{ok:true,message:await requestGameOperation(remote,kind)});return;
          }
          if(path==='/api/model/activate'){
            if(!g.isolated||g.running)throw failure(409,'请在沙盒已连接、对局批次结束后切换模型');
            if(typeof data?.request!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data.request))throw failure(400,'模型设置请求编号无效');
            await activate(data.request);json(200,{ok:true});return;
          }
          if(!g.isolated)throw failure(409,g.reason);
          if(path==='/api/deck/bind'){
            if(g.running||!g.ready||!g.decks?.some(d=>d.id===data.deck))throw failure(409,'请在空闲的狂野套牌页登记所选套牌。');
            await remote('/deck/bind',{deck:data.deck});json(200,{ok:true});return;
          }
          if(start&&g.running)throw failure(409,'已有对战在进行，请等待这一批结束。');
          if(start&&!g.ready&&g.readinessCode!=='reconnect'&&!(g.canRecoverMatch&&['deck_menu','game_window'].includes(g.readinessCode)))
            throw failure(409,g.reason||'请确认炉石已连接并进入狂野天梯套牌选择页。');
          if(!start&&!g.running)throw failure(409,'当前没有正在运行的对战。');
          if(start){
            if(limit.hours!==undefined&&!g.timedBatches)throw failure(409,'当前沙盒控制服务需要更新才能按时长对局。');
            const deck=data.deck??(g.decks?g.decks.find(d=>d.available)?.id:'priest-shadow');
            if(g.decks?!g.decks.some(d=>d.available&&(d.id===deck||deck==='random')):deck!=='priest-shadow')
              throw failure(400,'所选套牌当前不可用，请刷新套牌列表。');
            if(driver==='candidate'){
              const profile=g.decks?.find(d=>d.id===deck&&d.available)?.profile;
              if(!profile||!Object.hasOwn(g.candidateNetworks,profile))
                throw failure(409,'请固定选择已安装候选网络的套牌。');
            }
            if(driver==='selfplay'){
              const profile=g.decks?.find(d=>d.id===deck)?.profile;
              if(!profile||g.decisionDriverVersion<2&&g.legacyDriver<2&&profile!=='priest-shadow')
                throw failure(400,'请固定选择与策略网络对应的套牌，随机套牌请用自动匹配。');
              if(!g.selfplayNetworks[profile])throw failure(409,'沙盒尚未安装所选套牌的策略网络。');
            }
            if(driver==='auto'&&g.decisionDriverVersion<2&&g.legacyDriver<2)
              throw failure(409,'请先同步沙盒策略网络，再使用自动匹配。');
            if(!g.ready&&g.canRecoverMatch&&!g.recoveryInGuest){
              const cancel=new AbortController();
              restoreAbort=cancel;
              try{
                await restoreLegacyGuest(remote,sandbox,()=>res.destroyed||cancel.signal.aborted);
              }catch(e){if(cancel.signal.aborted)throw failure(409,'已取消本次启动。');throw e}
              finally{restoreAbort=null}
              const restored=await status(remote);
              if(res.destroyed||cancel.signal.aborted||!restored.ready||restored.running)throw failure(409,restored.reason||'沙盒尚未回到空闲套牌页。');
            }
            const payload={...limit,deck};
            const strategy=await readFile(guidePath,'utf8');
            if(g.strategyVersion>=1){
              payload.strategy=strategy;
              if(g.strategyVersion>=2&&(deck==='random'||g.decks?.some(d=>d.id===deck&&d.profile==='warrior-control')))
                payload.warriorStrategy=await readFile(warriorGuidePath,'utf8');
              if(g.decks?.some(d=>d.profile==='warrior-pirate'&&(deck==='random'||d.id===deck)))
                payload.pirateStrategy=await readFile(pirateGuidePath,'utf8');
              if(g.decks?.some(d=>d.profile==='warlock-discard'&&(deck==='random'||d.id===deck)))
                payload.discardStrategy=await readFile(join(root,'decks','warlock-discard','strategy.md'),'utf8');
              if(g.decks?.some(d=>d.profile==='warrior-pirate-rage'&&(deck==='random'||d.id===deck)))
                payload.rageStrategy=await readFile(join(root,'decks','warrior-pirate-rage','strategy.md'),'utf8');
            }
            else{
              const marker=join(sandbox,'connection','runner-with-evidence.txt');
              if(process.env.LUSHI_GUEST_URL||!(await readFile(marker,'utf8').catch(()=>'')).trim())
                throw failure(409,'请用新版启动器打开沙盒，以同步批次程序和牌组攻略。');
              const seedGuide=join(sandbox,'seed','decks','priest-shadow','strategy.md');
              await writeFile(seedGuide+'.tmp',strategy);await rename(seedGuide+'.tmp',seedGuide);
            }
            const marker=g.strategyVersion===0&&!process.env.LUSHI_GUEST_URL?await legacyTimer(sandbox):null;
            if(g.decisionDriverVersion&&g.legacyDriver!==2)payload.driver=driver;
            if(marker)await submitLegacyBatch(sandbox,marker,limit,payload,remote);
            else{
              const exchange=join(sandbox,'connection');
              // The current guest may still be running its original controller.
              // Clear an unclaimed plan only after observing an idle controller.
              if(g.legacyDriver){
                await clearNetworkRequest(exchange);
                if(driver!=='language')await stageNetworkRequest(exchange,deck,limit,Date.now(),g.legacyDriver===2?driver:undefined);
              }
              try{await remote('/start',payload,{timeoutMs:35000})}
              catch(e){
                if(g.legacyDriver&&driver!=='language'&&e.code>=400&&e.code<500)await clearNetworkRequest(exchange);
                throw e;
              }
            }
          }else await remote('/stop',{});
        }finally{busy=false}
        json(200,{ok:true});return;
      }
      json(404,{error:'页面不存在'});
    }catch(e){json(Number.isInteger(e.code)?e.code:502,{error:Number.isInteger(e.code)?e.message:'控制台未能读取数据或连接沙盒，请刷新状态后重试。'})}
  });
  return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const port=Number(process.env.LUSHI_DASHBOARD_PORT??17842);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('端口无效');
  const {modelSettingsReader}=await import('../launcher/model-settings.mjs');
  const selectedModel=modelSettingsReader();
  const state=process.env.LUSHI_VMWARE_STATE;
  let vmwareLaunch;
  const launch=state?async()=>{
    const machine=process.env.LUSHI_VMWARE_VMX;
    const workStation=process.env.LUSHI_VMWARE_WORKSTATION;
    if(!machine||!workStation)throw failure(409,'尚未配置 VMware 虚拟机。');
    if(vmwareLaunch)return '正在等待虚拟机登录并启动炉石。';
    const encoded=Buffer.from("& './scripts/start-vmware-console.ps1' -LaunchGame -LoginBattleNet",'utf16le').toString('base64');
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',encoded],
      {cwd:root,windowsHide:true,detached:true,stdio:'ignore'});
    vmwareLaunch=child;
    child.once('close',()=>{if(vmwareLaunch===child)vmwareLaunch=null});
    await once(child,'spawn');
    child.unref();
    return '已请求启动虚拟机。登录 Windows 后会继续启动炉石。';
  }:launchSandbox;
  const server=createDashboard({selectedModel,...(state?{
    vmware:true,
    graphics:process.env.LUSHI_VMWARE_VMX?vmwareGraphics(process.env.LUSHI_VMWARE_VMX):undefined,
    sandbox:state,cachePath:join(state,'dashboard-guest-history.json'),guestLabel:'炉石虚拟机',launch,
    offline:async()=> '炉石虚拟机尚未连接。',
  }:{})});
  server.listen(port,'127.0.0.1',()=>{
    if(state){
      const closeMirror=startMirrorBridge({exchange:join(state,'connection'),tokenFile:join(state,'secret','token.txt'),
        origin:'http://127.0.0.1:'+port});
      server.once('close',closeMirror);
    }
    const pump=startHostModelPump(async(endpoint,body)=>{
      const guest=await resolveGuest();
      if(!guest)throw Error('沙盒尚未连接');
      return guest(endpoint,body);
    },{readSettings:selectedModel});
    server.once('close',()=>pump.close());
    console.log('炉石控制台 http://127.0.0.1:'+port);
  });
}
