import http from 'node:http';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {access,chmod,readFile,writeFile,rename,open,stat,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import * as win from '../src/win.mjs';
import {makeArchiveReader,combineGames} from '../dashboard/history.mjs';
import {batchLimit,batchDeadline} from '../src/batch-limit.mjs';
import {batchProgress,ensureClosedBatchExport,finishInterruptedBatch,lastBatchSummary,readActiveBatch} from './batch-evidence.mjs';
import {runSupervisedBatch,superviseRunner} from './batch-supervisor.mjs';
import {claimTimedResume,requestTimedReboot} from '../src/timed-recovery.mjs';
import {bindSelectedDeck,createDeckCatalog,gameDeckId} from '../src/game-decks.mjs';
import {decisionDriver,networkModels,candidateModels,pinnedModels,candidateProbe,networkPath} from './batch-driver.mjs';

const exec=promisify(execFile);
export async function replaceStrategy(file,strategy){
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{
    await writeFile(temporary,strategy,{flag:'wx'});
    if(process.platform==='win32'){
      const current=await stat(file).catch(error=>{if(error.code!=='ENOENT')throw error;return null});
      if(current&&!(current.mode&0o200))await chmod(file,current.mode|0o200);
    }
    await rename(temporary,file);
  }finally{await unlink(temporary).catch(()=>{})}
}
export function guestProvider(identity){
  if(/^VMware, Inc\.\|(?:VMware Virtual Platform|VMware[0-9]+,[0-9]+)$/i.test(identity))return 'vmware';
  if(/^(Microsoft Corporation\|Virtual Machine|innotek GmbH\|VirtualBox|QEMU\|.+)$/i.test(identity))return 'other';
  throw Error('当前系统未识别为独立虚拟机，已禁止启动游戏控制器。');
}
export async function assertGuest(){
  if(process.platform!=='win32')throw Error('请先登录虚拟机或沙盒的 Windows 桌面。');
  const query='$m=Get-CimInstance Win32_ComputerSystem -ErrorAction Stop; Write-Output ($m.Manufacturer+"|"+$m.Model)';
  const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],{windowsHide:true});
  return guestProvider(stdout.trim());
}
export function dedicatedVM(provider,exe,exchange){
  return provider==='vmware'&&exe.toLowerCase()==='c:\\lushi\\node.exe'&&
    exchange.toLowerCase()==='\\\\vmware-host\\shared folders\\lushiexchange';
}
async function bootId(){
  const query='(Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).LastBootUpTime.ToUniversalTime().Ticks';
  const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],{windowsHide:true,timeout:10000});
  if(!/^\d{17,19}$/.test(stdout.trim()))throw Error('无法确认虚拟机启动时间');
  return stdout.trim();
}
export function validateStart(body){
  return (body?.deck==='priest-shadow'||body?.deck==='random'||gameDeckId(body?.deck))&&batchLimit(body)!==null&&decisionDriver(body.driver)!==null&&
    [body.strategy,body.warriorStrategy,body.pirateStrategy,body.rageStrategy,body.discardStrategy].every(s=>s===undefined||(typeof s==='string'&&s.trim().length>0&&Buffer.byteLength(s)<=32768));
}
export function guestApi({token,status,start,stop,history,probe,modelRelay,launchGame,bindDeck}){
  const expected=Buffer.from('Bearer '+token);
  return http.createServer(async(req,res)=>{
    const send=(code,data)=>{res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(data))};
    try{
      const auth=Buffer.from(req.headers.authorization??'');
      if(auth.length!==expected.length||!timingSafeEqual(auth,expected))return send(401,{error:'认证失败'});
      if(req.method==='GET'&&req.url==='/status')return send(200,await status());
      if(req.method==='GET'&&req.url==='/history')return send(200,{games:await history()});
      if(req.method==='GET'&&req.url==='/model/claim'&&modelRelay)return send(200,await modelRelay.claim());
      if(req.method!=='POST'||!['/start','/stop','/probe','/model/reply','/launch-game','/deck/bind'].includes(req.url))return send(404,{error:'没有此接口'});
      const chunks=[],limit=req.url==='/model/reply'?256*1024:req.url==='/start'?176*1024:2048;
      let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>limit)return send(413,{error:'请求过大'});chunks.push(chunk)}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return send(400,{error:'JSON 无效'})}
      if(req.url==='/launch-game'){
        if(typeof body?.request!=='string'||!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(body.request))return send(400,{error:'请求编号无效'});
        await launchGame(body.request);return send(202,{accepted:true});
      }
      if(req.url==='/model/reply')return modelRelay?send(200,await modelRelay.reply(body)):send(404,{error:'模型中继未启动'});
      if(req.url==='/probe')return probe?send(200,await probe()):send(404,{error:'未启用诊断'});
      if(req.url==='/stop')return send(200,await stop());
      if(req.url==='/deck/bind'&&bindDeck&&gameDeckId(body?.deck))return send(200,await bindDeck(body.deck));
      if(!validateStart(body))return send(400,{error:'请选择套牌，并填写局数或持续小时数'});
      const extra=[body.pirateStrategy,body.rageStrategy,body.discardStrategy];
      while(extra.length&&extra.at(-1)===undefined)extra.pop();
      return send(202,await start(body.count,body.strategy,body.hours,body.deck,body.warriorStrategy,body.driver,...extra));
    }catch(e){send(409,{error:e.message})}
  });
}

const condition=(readinessCode,reason)=>({ready:readinessCode==='ready',readinessCode,reason});
const windowUnavailable=()=>condition('window_capture','读取炉石窗口失败。请显示沙盒，将游戏窗口还原并打开套牌页，然后再试。');
async function menuCondition(readMenu){
  try{
    const menu=await readMenu();
    if(menu.reconnectAvailable===true)return condition('reconnect','炉石已断线。点击“重新连接并开始”可在沙盒内重新连接。');
    if(menu.ready===true)return condition('ready','已识别沙盒套牌选择页，可以开始对局。');
    return condition('deck_menu','请显示沙盒，关闭结算或其他弹窗，进入狂野天梯套牌选择页。');
  }catch(e){
    if(e.message==='hearthstone_not_running')return condition('game_window','未找到炉石窗口。请显示沙盒，登录战网并启动炉石。');
    if(e.message==='ranked_menu_requires_16_9')return condition('aspect_ratio','炉石窗口比例不符合要求。请在沙盒游戏设置中选择 16∶9 分辨率，再回到套牌页。');
    return windowUnavailable();
  }
}

// The relay's tags endpoint checks the selected local model (or the configured
// remote alias). The separate decision preflight must pass before starting the runner.
async function modelCondition(fetchTags,model){
  try{
    const response=await fetchTags();
    if(response.ok){
      const data=await response.json();
      if(Array.isArray(data.models)&&data.models.some(entry=>model&&entry?.name===model))return null;
      return condition('model_missing','沙盒找不到所选模型。请打开启动器的模型设置，检查模型名称并测试连接。');
    }
    await response.body?.cancel();
  }catch{}
  return condition('model_connection','沙盒无法连接模型服务。请在启动器的模型设置中测试连接，然后重试。');
}

export function createGuestController({model,deck,catalog,previous='',saveStrategy,runBatch,signalStop,runProbe,readProgress,autoRecover=false,networkReady=async()=>false,
  candidateReady=async()=>false,pinnedReady=async()=>false,readMenu=win.rankedMenu,reconnect=win.reconnectRankedMenu,
  fetchTags=()=>fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(2200)}),
  allowNetworkOnly=false,now=()=>performance.now(),wait=delay}){
  let phase='idle',stopWanted=false,deadline=null,idleCheck=null,pendingMenu=null;
  let batchDeck=null,batchDriver=null;
  async function observeMenu(timeout=3000){
    // PrintWindow can stall on a hung game. Keep one read in flight, even if a
    // dashboard request times out, instead of filling the input worker's queue.
    pendingMenu??=menuCondition(readMenu).finally(()=>{pendingMenu=null});
    let timer;
    try{
      const expired=new Promise(resolve=>{timer=setTimeout(()=>resolve(windowUnavailable()),timeout)});
      return await Promise.race([pendingMenu,expired]);
    }finally{clearTimeout(timer)}
  }
  async function check(){
    if(!catalog&&deck!=='priest-shadow')return condition('deck_config','沙盒控制器尚未配置可用套牌。');
    const [modelProblem,menu]=await Promise.all([modelCondition(fetchTags,model),observeMenu()]);
    if(allowNetworkOnly&&modelProblem){
      const reason=menu.ready?'暂时连不上主电脑上的语言模型。你可以选用已安装策略网络的固定套牌。':menu.reason;
      return {...menu,reason,networkOnly:true};
    }
    return modelProblem??menu;
  }
  function busyCondition(){
    if(stopWanted)return condition('stopping','正在停止批次。已经开始的对局将在结算后停止。');
    if(phase==='rebooting')return condition('reconnecting','炉石重启后仍断线，准备重启专用虚拟机，保留原截止时间。');
    if(phase==='reconnecting')return condition(phase,'正在沙盒内重新连接炉石并等待套牌页。');
    if(phase==='preparing')return condition(phase,'正在检查沙盒套牌和模型，准备开始对局。');
    if(phase==='probing')return condition(phase,'正在测试沙盒桌面隔离。');
    return condition('running','沙盒正在运行对局批次。');
  }
  async function status(){
    let current;
    if(phase==='idle'){
      // Dashboard windows may refresh together. Do not submit concurrent requests to the model relay.
      idleCheck??=check().finally(()=>{idleCheck=null});
      current=await idleCheck;
    }
    const decks=catalog?(await catalog()).map(({id,name,size,profile,binding})=>({id,name,size,profile,available:!!binding})):null;
    const observedPhase=phase;
    const progress=['idle','running','reconnecting'].includes(observedPhase)?await readProgress?.(observedPhase!=='idle'):null;
    const running=phase!=='idle';
    const batch=progress&&observedPhase===phase&&(running||progress.message===previous)?progress:null;
    const selfplayNetworks=await availableNetworks(networkModels,networkReady);
    const candidateNetworks=await availableNetworks(candidateModels,candidateReady);
    return {isolated:true,...(phase==='rebooting'?{rebooting:true}:{}),readinessVersion:1,strategyVersion:2,decisionDriverVersion:2,selfplayNetworks,candidateNetworks,timedBatches:true,canRecoverMatch:autoRecover,running,...(decks?{decks}:{}),
      deadline:running?deadline:null,...(running&&batchDeck?{batchDeck}:{}),...(batch?{batch}:{}),
      ...(running&&batchDriver?{batchDriver}:{}),
      lastBatch:previous,...(running?busyCondition():current)};
  }
  async function availableNetworks(registry,ready){
    const entries=await Promise.all(Object.entries(registry).map(async ([profile,model])=>
      await ready(profile)?[profile,model]:null));
    return Object.fromEntries(entries.filter(Boolean));
  }
  function checkStop(){if(stopWanted)throw Error('已取消本次启动。')}
  async function recover(){
    phase='reconnecting';
    const retryMessage='请显示沙盒，在游戏中完成重新连接，回到狂野天梯套牌页后重试。';
    let action;
    try{action=await reconnect()}catch{throw Error(retryMessage)}
    checkStop();
    // The click helper revalidates the exact dialog. If it disappeared, only
    // accept a fully ready menu; never click a different screen.
    if(action?.clicked!==true){
      const current=await check();
      if(current.ready)return;
      throw Error(current.readinessCode==='reconnect'?retryMessage:current.reason);
    }
    const until=now()+15000;
    while(now()<until){
      await wait(Math.min(750,until-now()));
      checkStop();
      const menu=await observeMenu(Math.max(1,Math.min(3000,until-now())));
      if(menu.ready){
        const current=await check();
        if(!current.ready)throw Error(current.readinessCode==='reconnect'?retryMessage:current.reason);
        return;
      }
    }
    throw Error('重新连接后尚未进入套牌页。'+retryMessage);
  }
  async function start(count,strategy,hours,selection='priest-shadow',warriorStrategy,requestedDriver,pirateStrategy,rageStrategy,discardStrategy,resume){
    if(phase!=='idle')throw Error('沙盒正在执行任务，请等当前批次或检查结束。');
    const driver=decisionDriver(requestedDriver);
    if(!driver)throw Error('无效的对战策略。');
    phase='preparing';stopWanted=false;batchDeck=null;batchDriver=null;
    deadline=resume?.deadline??(hours===undefined?null:batchDeadline(hours));
    try{
      // Reserve first and wait for any read-only request already using the relay.
      await idleCheck;
      checkStop();
      let current=await check();
      if(resume){
        phase='reconnecting';
        batchDeck=selection;batchDriver=driver;
        const until=Math.min(Date.now()+120000,deadline);
        const localPin=driver==='auto'&&selection!=='random'&&catalog&&
          (await catalog()).some(d=>d.binding&&d.id===selection&&Object.hasOwn(pinnedModels,d.profile));
        const needsRelay=driver==='language'||driver==='auto'&&!localPin;
        while(Date.now()<until&&!stopWanted&&(
          ['game_window','window_capture'].includes(current.readinessCode)||needsRelay&&current.networkOnly||
          !(await catalog()).some(d=>d.binding&&(selection==='random'||d.id===selection)))){
          await wait(3000);
          checkStop();
          current=await check();
        }
        if(Date.now()>=deadline)throw Error('已到原批次截止时间。');
        if(needsRelay&&current.networkOnly)throw Error('原策略依赖的模型服务尚未恢复。');
      }
      checkStop();
      if(current.readinessCode==='reconnect'&&!autoRecover)await recover();
      else if(!current.ready&&!(autoRecover&&['reconnect','deck_menu','game_window'].includes(current.readinessCode)))throw Error(current.reason);
      checkStop();
      const all=catalog?await catalog():null;
      if(all){
        if(selection==='priest-shadow')selection=all.find(d=>d.binding&&d.profile==='priest-shadow')?.id;
        if(!all.some(d=>d.binding&&(selection==='random'||d.id===selection)))throw Error('请选择已经与天梯画面绑定的游戏套牌。');
      }else if(selection!=='priest-shadow')throw Error('当前控制服务不支持切换套牌。');
      if(current.networkOnly&&driver==='language')throw Error('请先连接主电脑上的语言模型。');
      const profile=all?.find(d=>d.id===selection)?.profile;
      const offlineAuto=current.networkOnly&&driver==='auto';
      const usePinned=offlineAuto&&Object.hasOwn(pinnedModels,profile);
      if(driver==='selfplay'||driver==='candidate'||current.networkOnly){
        const [registry,ready]=driver==='candidate'?[candidateModels,candidateReady]:
          usePinned?[pinnedModels,pinnedReady]:[networkModels,networkReady];
        if(!Object.hasOwn(registry,profile)||!await ready(profile))
          throw Error('请选择与已安装策略网络对应的固定套牌。');
      }
      batchDeck=selection;
      // A fixed local model is required when the host model relay is offline.
      batchDriver=offlineAuto&&!usePinned?'selfplay':driver;
      if(strategy!==undefined)await saveStrategy(strategy,'priest-shadow');
      if(warriorStrategy!==undefined)await saveStrategy(warriorStrategy,'warrior-control');
      if(pirateStrategy!==undefined)await saveStrategy(pirateStrategy,'warrior-pirate');
      if(discardStrategy!==undefined)await saveStrategy(discardStrategy,'warlock-discard');
      if(rageStrategy!==undefined)await saveStrategy(rageStrategy,'warrior-pirate-rage');
      checkStop();
      phase='preparing';
      // A cold model can take longer than the HTTP timeout. Keep the reservation
      // until its decision preflight and the entire runner have finished.
      runBatch({count,deadline,driver:batchDriver,networkOnly:current.networkOnly,selection:catalog?selection:null,hasStrategy:strategy!==undefined,checkStop,resume,
        onSpawn:()=>{phase='running'},onRecover:()=>{phase='reconnecting'},onPending:()=>{phase='rebooting'}})
        .then(message=>{previous=message||''},error=>{previous='上一批启动或运行失败。'+error.message})
        .finally(()=>{phase='idle'});
      return {running:true};
    }catch(e){phase='idle';if(resume)previous='重启后未续跑。'+e.message;throw e}
  }
  async function stop(){
    const running=phase!=='idle';
    if(running){stopWanted=true;await signalStop()}
    return {running,stopping:running};
  }
  async function probe(){
    if(phase!=='idle')throw Error('请等当前批次结束后再测试隔离');
    phase='probing';stopWanted=false;deadline=null;batchDeck=null;batchDriver=null;
    try{await idleCheck;return await runProbe()}finally{phase='idle'}
  }
  return {status,start,stop,probe,isBusy:()=>phase!=='idle',
    confirmDisconnect:async()=>['reconnect','game_window'].includes((await observeMenu()).readinessCode),
    shouldSignalStop:()=>['running','reconnecting','rebooting'].includes(phase)&&stopWanted};
}

async function main(){
  const provider=await assertGuest();
  if(provider==='vmware')process.env.LUSHI_GUEST_KIND='vmware';
  else delete process.env.LUSHI_GUEST_KIND;
  const address=process.env.LUSHI_BIND,exchange=process.env.LUSHI_EXCHANGE,secret=process.env.LUSHI_TOKEN_FILE;
  if(!address||!exchange||!secret)throw Error('请先配置网络和共享目录。');
  const dedicated=dedicatedVM(provider,process.execPath,exchange);
  const recovery={runtime:resolve('runtime'),readState:()=>readActiveBatch(resolve('runtime')),bootId};
  const token=(await readFile(secret,'utf8')).trim();
  if(!/^[a-f0-9]{64}$/i.test(token))throw Error('控制台凭据无效');
  const {MODEL_RELAY_VERSION,startGuestModelRelay}=await import('./model-relay.mjs');
  const modelRelay=await startGuestModelRelay();
  const historyFile=join(exchange,'history.json');
  let runner=null;
  const previous=await lastBatchSummary(resolve('runtime')).catch(()=>'');
  async function readProgress(running){
    const pid=runner?.pid;
    if(running&&!pid)return null;
    const state=await readActiveBatch(resolve('runtime'),running?pid:undefined).catch(()=>null);
    if(!state||(running?runner?.pid!==pid:state.phase!=='stopped'))return null;
    return batchProgress(state);
  }
  const readArchive=makeArchiveReader(resolve('runtime'));
  let refresh=null;
  async function refreshHistory(){
    let saved=[];
    try{saved=JSON.parse(await readFile(historyFile,'utf8')).games}catch(e){if(e.code!=='ENOENT')throw e}
    const games=combineGames((await readArchive()).map(row=>({...row,environment:'guest'})),saved);
    if(JSON.stringify(games)!==JSON.stringify(saved)){
      await writeFile(historyFile+'.tmp',JSON.stringify({games}));await rename(historyFile+'.tmp',historyFile);
    }
    return games;
  }
  const history=()=>refresh??=(refreshHistory().finally(()=>{refresh=null}));
  async function saveStrategy(strategy,profile){
    const file=join('decks',profile,'strategy.md');
    try{await replaceStrategy(file,strategy)}
    catch(error){
      if(error.code==='ENOSPC')throw Error('游戏所在磁盘空间不足，未能保存套牌攻略。');
      if(error.code==='EPERM'||error.code==='EACCES')throw Error('未能写入套牌攻略，请检查文件权限或是否被其他程序占用。');
      throw Error('未能保存套牌攻略。'+(error.code?' 错误代码：'+error.code:''));
    }
  }
  async function runBatch({count,deadline,driver,networkOnly,selection,hasStrategy,checkStop,onSpawn,onRecover,onPending,resume:restored}){
    try{
      await exec(process.execPath,['--env-file-if-exists=.env.local','scripts/model-check.mjs'],
        {timeout:150000,windowsHide:true,env:{...process.env,LUSHI_BATCH_DRIVER:driver}});
    }catch{
      throw Error('模型未通过实战决策预检。请在启动器的模型设置中测试所选模型后重试。');
    }
    checkStop();
    try{
      const managed=provider==='vmware'&&deadline!==null;
      const runtime=resolve('runtime');
      const stopping=()=>control.shouldSignalStop();
      if(restored&&Date.now()>=deadline)return finishInterruptedBatch(runtime,exchange,restored.checkpoint,'time_limit_reached');
      let {attempt,checkpoint,reason}=await runSupervisedBatch({deadline:managed?deadline:null,stopping,onRecover,
        run:async(previous,retries,stalled)=>{
        previous??=restored?.checkpoint;
        const log=await open('runtime/guest-runner.log','a');
        const limit=deadline===null?'--games='+count:'--until='+deadline;
        let closed;
        try{
          checkStop();
          const resume=previous?['--resume-batch='+previous.tag,...(stalled?['--stalled-runner']:[])]:[];
          if(restored)resume.push('--after-vm-reboot');
          runner=spawn(process.execPath,['--env-file-if-exists=.env.local',...(managed?['--import','./src/runner-lifecycle.mjs']:[]),
            'runtime/ranked-continuous.mjs','--local-desktop','--no-record',limit,...resume],
            {windowsHide:true,env:{...process.env,...(networkOnly?{JEV_OFFLINE:'1'}:{}),
              ...(selection?{LUSHI_GAME_DECK:selection}:{}),LUSHI_BATCH_DRIVER:driver,LUSHI_BATCH_STRATEGY:hasStrategy?'request':'seed'},
             stdio:['ignore',log.fd,log.fd,...(managed?['ipc']:[])]});
          closed=managed?superviseRunner(runner):new Promise(resolve=>runner.once('close',code=>resolve({code})));
          await new Promise((ok,fail)=>{runner.once('error',fail);runner.once('spawn',ok)});
          win.stop();onSpawn();
        }finally{await log.close().catch(()=>{})}
        const outcome=await closed;
        const current=await readActiveBatch(runtime,runner.pid).catch(()=>null);
        const checked=current??(managed?previous:null);
        return {...outcome,pid:runner.pid,checkpoint:checked};
      }});
      let summary;
      if(dedicated&&managed&&!restored&&reason==='automatic_recovery_failed'&&checkpoint?.disconnectRestartFailed){
        try{
          await requestTimedReboot({...recovery,stopping,onPending,
            plan:{tag:checkpoint.tag,pid:attempt.pid,deadline,selection,driver},
            disconnected:control.confirmDisconnect,
            reboot:async()=>{
              if(!dedicatedVM(await assertGuest(),process.execPath,exchange)||stopping()||Date.now()>=deadline)
                throw Error('虚拟机重启条件已变化。');
              await exec('C:\\Windows\\System32\\shutdown.exe',['/r','/t','0'],{windowsHide:true,timeout:10000});
            }});
        }catch(e){console.error('未能重启虚拟机。',e.message)}
        if(stopping())reason='user_stop';
        else if(Date.now()>=deadline)reason='time_limit_reached';
      }
      if(reason&&checkpoint&&checkpoint.phase!=='stopped'){
        summary=await finishInterruptedBatch(runtime,exchange,checkpoint,reason);
      }else{
        if(managed&&checkpoint?.phase==='stopped')await ensureClosedBatchExport(runtime,exchange,checkpoint);
        summary=await lastBatchSummary(runtime,attempt.pid).catch(()=>'');
      }
      await history().catch(()=>{console.error('本批归档尚未同步。')});
      return summary||(reason==='automatic_recovery_failed'?'多次自动恢复后仍无法启动批次。':
        reason==='user_stop'?'已停止自动恢复。':reason==='time_limit_reached'?'已到设定时长。':
        attempt.code!==0?'上一批控制器提前退出，未写入本批结算报告。':'');
    }catch{
      checkStop();
      throw Error('沙盒控制器启动或归档失败，请检查 runtime/guest-runner.log。');
    }finally{runner=null}
  }
  // The runner archives the previous stop marker while starting. Reissue a pending stop
  // until this batch exits, including if the user requested it during startup.
  const signalStop=()=>runner&&control.shouldSignalStop()?writeFile('runtime/stop','dashboard').catch(()=>{}):undefined;
  setInterval(signalStop,1000).unref();
  setInterval(()=>{if(runner)history().catch(()=>{console.error('对局归档尚未同步。')})},15000).unref();
  async function runProbe(){
      const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        "Add-Type -AssemblyName System.Windows.Forms; $pos=[Windows.Forms.Cursor]::Position; $box=[Windows.Forms.Screen]::PrimaryScreen.Bounds; try { $x=if($pos.X -lt $box.Width/2){$box.Width-80}else{80}; $target=[Drawing.Point]::new($x,[int]($box.Height/2)); [Windows.Forms.Cursor]::Position=$target; Start-Sleep -Milliseconds 700; $p=[Windows.Forms.Cursor]::Position; @{moved=($p -eq $target -and $p -ne $pos);width=$box.Width;height=$box.Height}|ConvertTo-Json -Compress }finally{[Windows.Forms.Cursor]::Position=$pos}"],
        {windowsHide:true,timeout:7000});
      return JSON.parse(stdout);
  }
  const bindingFile=join(exchange,'ranked-deck-bindings.json');
  const catalog=createDeckCatalog(process.env.HEARTHSTONE_LOG_ROOT??'C:/Games/Hearthstone/Logs',bindingFile);
  const sandbox=process.env.USERNAME==='WDAGUtilityAccount';
  const managedGuest=sandbox||provider==='vmware';
  const networkReady=async profile=>managedGuest&&await access(networkPath(networkModels[profile])).then(()=>true,()=>false);
  const control=createGuestController({model:process.env.LLM_MODEL,deck:process.env.JEV_DECK,catalog,
    previous,saveStrategy,runBatch,signalStop,runProbe,readProgress,autoRecover:managedGuest,networkReady,
    allowNetworkOnly:provider==='vmware',
    pinnedReady:managedGuest?candidateProbe('.',pinnedModels):undefined,
    candidateReady:managedGuest?candidateProbe():undefined});
  async function launchGame(request){
    if(control.isBusy())throw Error('沙盒正在执行任务。');
    const seed=sandbox?'C:\\LushiSeed':process.env.LUSHI_SEED;
    if(!seed)throw Error('控制服务的启动目录尚未配置。');
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
      join(seed,'vm','launch-game.ps1'),'-Request',request],{windowsHide:true,stdio:'ignore'});
    await new Promise((ok,fail)=>{child.once('error',fail);child.once('spawn',ok)});
    child.unref();
  }
  let binding=false;
  async function bindDeck(id){
    if(binding||control.isBusy())throw Error('请在批次间登记套牌。');
    binding=true;
    try{await bindSelectedDeck(await catalog(),id,await win.deckGrid(),bindingFile);return {ok:true}}
    finally{binding=false}
  }
  const server=guestApi({token,history,modelRelay,launchGame,...control,bindDeck,
    status:async()=>({...await control.status(),timedVMRecovery:dedicated,modelRelayVersion:MODEL_RELAY_VERSION}),
    start:(...args)=>{if(binding)throw Error('正在登记套牌');return control.start(...args)}});
  server.once('close',()=>modelRelay.close());
  const resume=dedicated?await claimTimedResume(recovery).catch(e=>{console.error('恢复记录不可用。',e.message)}):null;
  server.listen(19761,address,async()=>{
    if(resume)control.start(undefined,undefined,undefined,resume.selection,undefined,resume.driver,undefined,undefined,undefined,resume)
      .catch(e=>console.error('重启后无法续跑。',e.message));
    await writeFile(join(exchange,'guest.json.tmp'),JSON.stringify({address}));
    await rename(join(exchange,'guest.json.tmp'),join(exchange,'guest.json'));
    console.log('控制服务已就绪');
  });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(e=>{console.error(e.message);process.exitCode=1;win.stop()});
