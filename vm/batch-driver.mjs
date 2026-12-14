import {readFile,stat,unlink,writeFile} from 'node:fs/promises';
import {createHash,randomInt} from 'node:crypto';
import {join} from 'node:path';
import {batchDeadline,batchLimit} from '../src/batch-limit.mjs';

export const networkModel='priest-shadow-0.1.0';
export const networkFile='models/selfplay/'+networkModel+'.json';
export const networkModels=Object.freeze({
  'priest-shadow':'priest-shadow-0.2.0',
  'warrior-control':'warrior-control-0.2.0',
});
// Explicit trial requests remain fixed-deck only.
export const candidateModels=Object.freeze({
  'warlock-discard':'warlock-discard-0.1.0+E420',
  'priest-shadow':'priest-shadow-0.2.0+E421',
  'warrior-control':'warrior-control-0.2.0+E379',
  'warrior-pirate':'warrior-pirate-0.1.0+E404',
  'warrior-pirate-rage':'warrior-pirate-rage-0.1.0+E406'
});
// Only E415 has been opted into auto. Keep production aliases and E389 intact.
export const pinnedModels=Object.freeze({'warlock-discard':'warlock-discard-0.1.0+E415'});
export const automaticModels=Object.freeze({...networkModels,...pinnedModels});
const pinnedDigests={
  'warlock-discard':'dd9a90802c4b8c1cf04fc5a8dd171ebda7cc8cad6922770b20c07d77baab1650'
};
// Opt-in timed random trials use separate, pinned files. No production alias changes.
export const randomTrialModels=Object.freeze({
  'priest-shadow':'priest-shadow-0.2.0+E389',
  'warrior-control':'warrior-control-0.2.0+E389'
});
const trialDigests={
  'priest-shadow':'869d95f7846a15293fba39c18bfa7eb66cad69f00bba8317e8b5bd57431c655a',
  'warrior-control':'324212e2f3c83acb8c6151ec0fa2cf4c64ee4e1bf6b982a6caf8e37a805d1c06'
};
export function trialDecks(catalog,priestId){
  if(priestId!==undefined){
    const deck=catalog.find(d=>d.binding&&d.id===priestId&&d.profile==='priest-shadow');
    if(typeof priestId!=='string'||!/^\d+$/.test(priestId)||!deck)throw Error('没有找到已登记的指定暗牧。');
    return [deck];
  }
  const pool=catalog.filter(d=>d.binding&&Object.hasOwn(randomTrialModels,d.profile));
  if(Object.keys(randomTrialModels).some(profile=>!pool.some(d=>d.profile===profile)))
    throw Error('随机策略试用需同时登记暗牧和防战。');
  return pool;
}

const settledTrialResult=r=>Object.hasOwn(randomTrialModels,r.deck)&&['Win','Loss','Tie','Disconnected'].includes(r.result);

// A failed selection or queue attempt does not consume a turn in the pair.
// Draw a profile first so duplicate native decks never bias the order.
export function chooseTrialDeck(catalog,results,draw=randomInt){
  const pool=trialDecks(catalog),profiles=Object.keys(randomTrialModels);
  const settled=results.filter(settledTrialResult);
  const profile=settled.length%2
    ?profiles.find(p=>p!==settled.at(-1).deck)
    :profiles[draw(profiles.length)];
  return pool.find(d=>d.profile===profile);
}

export async function trialForBatch(exchange,{driver,selection,deadline,checkpoint},now=Date.now()){
  if(driver!=='auto'||!Number.isSafeInteger(deadline))return null;
  const matches=plan=>plan.priestId===undefined?selection==='random':
    typeof plan.priestId==='string'&&/^\d+$/.test(plan.priestId)&&plan.priestId===selection&&plan.balanced===false;
  if(checkpoint?.randomTrial){
    if(!matches(checkpoint.randomTrial))throw Error('恢复时的套牌与试用计划不一致。');
    return checkpoint.randomTrial;
  }
  const file=join(exchange,'network-trial.json');
  const raw=await readFile(file,'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e});
  if(!raw)return null;
  const plan=JSON.parse(raw);
  if(!matches(plan)){
    if(plan.priestId!==undefined&&now-plan.requestedAt<=180000)throw Error('指定暗牧与本次请求不符。');
    return null;
  }
  if(!Number.isSafeInteger(plan.requestedAt)||now-plan.requestedAt>180000)return null;
  if(!Number.isSafeInteger(plan.deadline)||Math.abs(deadline-plan.deadline)>35000||
     now<plan.requestedAt-5000||plan.version!=='E389'||!/^[a-f0-9-]{36}$/.test(plan.id))
    throw Error('本批次与随机策略试用请求不匹配。');
  return plan;
}
const candidateDigests={
  'warlock-discard':'305b1d2c08a9c3ff2262263a3d15010c78fa9e673dca8b49257bdb5de0f914e3',
  'warrior-pirate-rage':'710b7eddf73d7ae414cb5d017ed26f587826b4cd7c41aadbe37b861299afc036',
  'priest-shadow':'92012d903a3d13a1bd483fe752be08dc5efba46efff5675090366917aada80cd',
  'warrior-control':'941e7b0c41266e8606492dac0f60a0e158abbdf5b8e74f2873f620f40a525080',
  'warrior-pirate':'7e1e30814ef516f77aec91bc00e4a1f9063f252bbe4c4834ac49dee2df80156e'
};
const candidateLists={
  'warlock-discard':'7ab211ca60e58b7cbc158678cf2d64aa7f2c4978564e79f56e7392e4decd62b0',
  'warrior-pirate-rage':'fbc2768490052b002c2244acd2ebca4471e8eec0c6e4617592a97822f9980cec',
  'priest-shadow':'2b7355c0ccffe4b275a541f42c037f1925f59ad7cb9fd5afb117fc5d34a98b6f',
  'warrior-control':'fb965467de29bedc58356f77e480c2f415b35b20ca36c0e061f81b96954bc4dd',
  'warrior-pirate':'2d15c730b1294a9ab403dcf55eb2a53b5af58a4dbcfcd040012eab67ab7cb7ac'
};
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export function verifyNetwork(profile,model,net,digest,list){
  const trial=Object.hasOwn(randomTrialModels,profile)&&randomTrialModels[profile]===model;
  const pinned=Object.hasOwn(pinnedModels,profile)&&pinnedModels[profile]===model;
  if(trial||pinned||Object.hasOwn(candidateModels,profile)&&candidateModels[profile]===model){
    if(!list?.cards||candidateLists[profile]!==sha256(JSON.stringify(Object.entries(list.cards).sort())))
      throw Error('候选网络与训练牌表不符。');
    if((trial?trialDigests:pinned?pinnedDigests:candidateDigests)[profile]!==digest||net.decks?.[0]!==profile)
      throw Error('候选权重校验失败，请重新同步。');
  }else if(!Object.hasOwn(networkModels,profile)||networkModels[profile]!==model||net.decks?.length!==2||!net.decks.every(deck=>deck===profile)){
    throw Error('权重与套牌不符');
  }
}
export const networkPath=model=>'models/selfplay/'+model+'.json';
// Status runs frequently. Cache only the display result. The runner always verifies again.
export function candidateProbe(root='.',registry=candidateModels){
  const checked=new Map();
  return async profile=>{
    if(!Object.hasOwn(registry,profile))return false;
    const model=registry[profile],file=join(root,networkPath(model)),list=join(root,'decks',profile,'list.json');
    try{
      const info=await Promise.all([stat(file),stat(list)]);
      const key=info.map(x=>[x.size,x.mtimeMs,x.ctimeMs].join('/')).join('|');
      if(checked.get(profile)===key)return true;
      const [bytes,deck]=await Promise.all([readFile(file),readFile(list,'utf8')]);
      verifyNetwork(profile,model,JSON.parse(bytes),sha256(bytes),JSON.parse(deck));
      checked.set(profile,key);
      return true;
    }catch{checked.delete(profile);return false}
  };
}
const positive=value=>Number.isSafeInteger(value)&&value>0?value:0;

// Count outcomes, not queue attempts. A persisted settlement can also have
// an Unknown row, or a final row after a recovery. Never count it twice.
export function batchMetrics(state){
  const metrics={};
  if(state.skippedDecks?.length)metrics.skippedDeckCount=state.skippedDecks.length;
  for(const key of ['menuWaits','inputBlocks','clientDisconnects','clientRestarts','vmReboots']){
    if(positive(state[key]))metrics[key]=state[key];
  }
  const rows=state.results??[];
  const settled=rows.filter(r=>['Win','Loss','Tie','Disconnected'].includes(r.result));
  const pending=new Set(rows.filter(r=>r.result==='Unknown').map(r=>r.ordinal));
  if(state.pendingSettlement||state.phase==='stopped'&&state.trackedGame)
    pending.add(state.pendingSettlement?.ordinal??state.currentGame);
  for(const row of settled)if(row.ordinal!=null)pending.delete(row.ordinal);
  if(pending.size)metrics.pendingGames=pending.size;
  const interrupted=settled.filter(r=>r.interrupted===true||r.result==='Disconnected').length;
  const inputGames=rows.filter(r=>r.failureKind==='input_blocked').length;
  if(inputGames&&!metrics.inputBlocks)metrics.inputGames=inputGames;
  if(interrupted)metrics.interruptedGames=interrupted;
  if(state.randomTrial?.stability===2){
    const total=settled.length+pending.size;
    metrics.autoTotal=total;
    metrics.autoCompleted=settled.length-interrupted;
    if(total>=100)metrics.autoPassed=metrics.autoCompleted*100>=total*99;
  }
  return metrics;
}

function trialDiagnostics(state){
  const m=batchMetrics(state);
  const details=[];
  for(const [n,label,unit] of [
    [m.interruptedGames,'已结算中执行中断','局'],[m.pendingGames,'待核实','局'],
    [m.menuWaits,'局间等待','次'],[m.inputBlocks,'输入受阻','次'],[m.inputGames,'输入受阻','局'],[m.clientDisconnects,'客户端断线','次'],
    [state.retries,'游戏恢复','次'],[state.automaticRecoveries,'控制器重启','次']]){
    if(positive(n))details.push(label+' '+n+' '+unit);
  }
  if(m.autoTotal){
    const verdict=m.autoPassed===undefined?'未满 100 局，暂不判定':m.autoPassed?'达到 99% 目标':'未达 99% 目标';
    details.push('完整自动执行率 '+m.autoCompleted+'/'+m.autoTotal+'（'+
      (100*m.autoCompleted/m.autoTotal).toFixed(2)+'%，'+verdict+'）');
  }
  return details.length?'<p>'+details.join(' · ')+'</p>':'';
}

function trialStatus(state){
  const stops={
    time_limit_reached:'已到截止时间',game_limit_reached:'已达到设定局数',user_stop:'已按要求停止续局',
    win_limit_reached:'已达到设定胜场',six_consecutive_losses:'已触发六连败保护',model_trouble:'模型健康检查未通过',
    automatic_recovery_failed:'多次自动恢复后仍无法继续',match_failed_to_start:'未能进入下一局',
    matchmaking_rejected:'战网拒绝匹配',client_restart_failed:'客户端未能恢复',repeated_disconnects:'多次断线',
    game_input_obstructed:'炉石窗口未接收到点击',unverified_recovery_game:'无法核对在途对局',
    deck_picture_mismatch:'套牌画面与登记不符',deck_selection_mismatch:'匹配回执与所选套牌不符',
    game_incomplete_or_runner_error:'对局未确认结算或控制器异常',mulligan_execution_misfire:'换牌操作异常',
    ranked_workarea:'游戏窗口工作区校验失败',workarea_blocked:'游戏窗口工作区校验失败',
    settlement_pending:'本局终局待核实',repeated_game_failure:'连续对局执行异常，已停止续局',
    runner_error:'控制器运行异常',batch_status_write_failed:'批次状态写入失败'
  };
  const recovery={
    menu_unready:'未能确认套牌选择页',match_rejected:'战网拒绝了匹配请求',client_disconnected:'炉石已断线',
    game_unresponsive:'对局无响应',queue_pending:'尚未确认匹配结果',input_blocked:'输入受阻'
  };
  if(state.phase!=='stopped'){
    if(state.pendingSettlement)return '暂停输入，等待同局终局记录';
    if(state.phase==='reconnecting'&&Object.hasOwn(recovery,state.recoveryReason))
      return '正在恢复对战（'+recovery[state.recoveryReason]+'）';
    return '每局结算后刷新本页查看';
  }
  const reason=Object.hasOwn(stops,state.stopReason)?stops[state.stopReason]:'请查看批次记录';
  const detail=['automatic_recovery_failed','match_failed_to_start','client_restart_failed','runner_error'].includes(state.stopReason)&&
    Object.hasOwn(recovery,state.recoveryReason)
    ?'（'+recovery[state.recoveryReason]+'）':'';
  return '批次已结束 · '+reason+detail;
}

export function trialScore(state){
  const priestId=state.randomTrial?.priestId;
  const rows=state.results.filter(r=>settledTrialResult(r)&&
    (!priestId||r.deck==='priest-shadow'&&r.deckId===priestId&&r.matchedDeckId===priestId)&&
    r.decisionModel===randomTrialModels[r.deck]&&r.decisionModelSha256===trialDigests[r.deck]);
  const at=new Date(state.finishedAt??state.updatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong',hour12:false});
  const order=priestId?'固定暗牧':state.randomTrial?.balanced===true?'每两局一组，暗牧与防战各一局，顺序随机':'每局随机';
  function line(name,profile){
    const games=rows.filter(r=>!profile||r.deck===profile);
    const n=games.length,w=games.filter(r=>r.result==='Win').length,t=games.filter(r=>r.result==='Tie').length;
    return '<tr><th>'+name+'</th><td>'+n+'</td><td>'+w+'</td><td>'+(n-w-t)+'</td><td>'+t+
      '</td><td><b>'+(n?(100*w/n).toFixed(1)+'%':'—')+'</b></td></tr>';
  }
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>新网络 · 狂野天梯胜率</title><style>
body{background:#101820;color:#eff5ef;font:16px/1.6 "Microsoft YaHei",sans-serif;margin:9vh auto;padding:0 4%;max-width:820px}
h1{font-size:clamp(22px,4vw,38px);margin:12px 0}small,p{color:#b3c5cf}table{width:100%;border-collapse:collapse;margin:28px 0;background:#192630}
th,td{padding:18px 1.5%;text-align:right;border-bottom:1px solid #32434e;font-variant-numeric:tabular-nums}th:first-child{text-align:left;padding-left:3%}td:last-child,th:last-child{padding-right:3%}
b,header{color:#8be6c2}thead{font-size:14px;color:#b3c5cf}tbody tr:first-child{font-weight:bold;background:#203a40}</style>
<header>狂野天梯　 /　E389　 /　${order}</header><h1>新策略网络胜率</h1>
<small>香港时间 ${at} 更新 · ${trialStatus(state)}</small>
<table><thead><tr><th>套牌</th><th>局数</th><th>胜</th><th>负</th><th>平</th><th>胜率</th></tr></thead>
<tbody>${priestId?line('暗牧','priest-shadow'):line('合计')+line('暗牧','priest-shadow')+line('40 张防战','warrior-control')}</tbody></table>
${trialDiagnostics(state)}
<p>仅统计本批战绩。胜率按胜局除以计入的局数计算，断线计负。结果未知、套牌不符或权重未通过核验的记录不计入，当前排除 ${state.results.length-rows.length} 局。</p>
<small>${priestId?'暗牧 B':'暗牧 B 与防战 C2'}的第五批续训版 · 规则换牌与斩杀保护 · 语言模型关闭</small></html>`;
}

export async function checkRandomTrial(priestId){
  const {loadNet}=await import('../src/selfplay-net.mjs');
  const {loadList,newGame}=await import('../src/selfplay.mjs');
  for(const [profile,model] of Object.entries(randomTrialModels)){
    if(priestId&&profile!=='priest-shadow')continue;
    const file=networkPath(model),net=loadNet(file),list=loadList(profile);
    verifyNetwork(profile,model,net,sha256(await readFile(file)),list);
    const ranked=net.rank(newGame({lists:[list,list],seed:23}));
    if(!Number.isFinite(ranked.value)||!ranked.steps.length||ranked.steps.some(x=>!Number.isFinite(x.p)))
      throw Error('策略网络试算失败 '+model);
  }
}
const requestFile=exchange=>join(exchange,'batch-network-request.json');
const requestLifetime=180000;

export function decisionDriver(value){
  return value===undefined?'language':['auto','selfplay','language','candidate'].includes(value)?value:null;
}

export function batchNetwork(profile,driver,available){
  return driver==='language'?null:available[profile]??null;
}

export async function stageNetworkRequest(exchange,deck,limit,requestedAt=Date.now(),driver){
  await writeFile(requestFile(exchange),JSON.stringify({deck,...limit,requestedAt,...(driver?{driver}:{})}),{flag:'wx'});
}

export async function clearNetworkRequest(exchange){
  await unlink(requestFile(exchange)).catch(e=>{if(e.code!=='ENOENT')throw e});
}

// The already running sandbox service may omit the driver from the child environment.
export async function pendingNetworkRequest(exchange,now=Date.now()){
  const raw=await readFile(requestFile(exchange),'utf8').catch(e=>{if(e.code==='ENOENT')return null;throw e});
  if(raw===null)return null;
  let request;
  try{request=JSON.parse(raw)}catch{return null}
  const limit=batchLimit(request,now),acceptedAt=request?.requestedAt;
  if(!limit||!Number.isSafeInteger(acceptedAt)||now<acceptedAt-5000||now-acceptedAt>requestLifetime||
    (request.driver!==undefined&&!['selfplay','auto'].includes(request.driver)))return null;
  return {request,limit};
}

export async function claimNetworkRequest(exchange,{deck,count,deadline},now=Date.now()){
  const pending=await pendingNetworkRequest(exchange,now);
  if(!pending||pending.request.deck!==deck)return false;
  const {request,limit}=pending;
  const acceptedAt=request.requestedAt;
  if(limit.count!==undefined?count!==limit.count||deadline!==null:
    count!==null||!Number.isSafeInteger(deadline)||Math.abs(deadline-batchDeadline(limit.hours,acceptedAt))>35000)return false;
  await clearNetworkRequest(exchange);
  return request.driver??true;
}
