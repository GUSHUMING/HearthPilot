import {access, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {renameWithRetry} from '../src/rename-retry.mjs';
import * as driver from './batch-driver.mjs';

const recoveryReasons=new Map([
  ['menu_unready','未能确认套牌选择页'],
  ['match_rejected','战网拒绝了匹配请求'],
  ['client_disconnected','炉石已断线'],
  ['deck_rescan','重启炉石后重新核验套牌'],
  ['game_unresponsive','对局无响应'],
  ['input_blocked','输入受阻'],
  ['queue_pending','尚未确认匹配结果'],
  ['stalled_queue_restart','匹配结果返回后未进入对局，触发重启炉石']
]);

export async function readActiveBatch(runtime, expectedPid){
  const active=JSON.parse(await readFile(join(runtime,'active-ranked-run.json'),'utf8'));
  if(!/^ranked-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(active.tag))return null;
  const state=JSON.parse(await readFile(join(runtime,active.tag,'status.json'),'utf8'));
  return state.tag===active.tag&&(expectedPid==null||state.pid===expectedPid)?state:null;
}

function stopMessage(state){
  const reasons={
    time_limit_reached:'已到设定时长',game_limit_reached:'已达到设定局数',user_stop:'已按要求停止续局',
    win_limit_reached:'已达到设定胜场',model_trouble:'模型健康检查未通过',six_consecutive_losses:'已触发六连败保护',
    match_failed_to_start:'未能进入下一局',matchmaking_rejected:'战网拒绝了对局匹配（1002002）',game_incomplete_or_runner_error:'未确认正常结算或控制器异常',
    client_restart_failed:'客户端未能恢复',repeated_disconnects:'多次断线',mulligan_execution_misfire:'换牌操作异常',
    runner_error:'控制器运行异常',game_input_obstructed:'炉石窗口未接收到点击，请将炉石置于前台并移开遮挡窗口',
    batch_status_write_failed:'Windows 占用批次状态文件，控制器提前退出',
    automatic_recovery_failed:'多次自动恢复后仍无法继续',
    ranked_workarea:'游戏窗口工作区校验失败',workarea_blocked:'游戏窗口工作区校验失败',
    settlement_pending:'本局终局待核实，已暂停续局',repeated_game_failure:'连续对局执行异常，已停止续局',
    unverified_recovery_game:'无法确认当前对局属于本批，已停止自动操作',
    deck_picture_mismatch:'游戏画面与登记的套牌不符，请在炉石中选中这副套牌并重新登记',
    deck_selection_mismatch:'匹配回执与所选套牌 ID 未能核对'
  };
  let reason=Object.hasOwn(reasons,state.stopReason)?reasons[state.stopReason]:'控制器已停止';
  const cause=recoveryReasons.get(state.recoveryReason);
  if(cause&&['automatic_recovery_failed','match_failed_to_start','client_restart_failed','runner_error'].includes(state.stopReason))
    reason+='，最近一次恢复原因是'+cause;
  if(state.stopReason==='model_trouble'){
    const health=String(state.results?.at(-1)?.health??'');
    const count=health.match(/(\d+) rule_fallback decisions/);
    const http=health.match(/HTTP (\d{3})\b/);
    if(count)reason+='，'+count[1]+' 次决策回退到规则';
    if(http)reason+='（HTTP '+http[1]+'）';
  }
  return '上一批已结算 '+(state.games??0)+(state.gameLimit?' / '+state.gameLimit:'')+' 局：'+reason+'。';
}

export function batchProgress(state){
  if(!state||!['starting','queueing','matching','playing','settling','between_games','reconnecting','stopped'].includes(state.phase))return null;
  const count=value=>Number.isSafeInteger(value)&&value>=0?value:0;
  const time=value=>{const at=Date.parse(value);return Number.isSafeInteger(at)?at:null};
  return {tag:state.tag,phase:state.phase,startedAt:time(state.startedAt),deadline:time(state.deadline),
    ...(state.driver?{driver:state.driver}:{}),...(state.decisionModel?{decisionModel:state.decisionModel}:{}),
    gameLimit:count(state.gameLimit)||null,currentGame:count(state.currentGame)||null,
    automaticRecoveries:count(state.automaticRecoveries),
    ...driver.batchMetrics?.(state),
    ...(recoveryReasons.has(state.recoveryReason)?{recoveryReason:state.recoveryReason}:{}),
    games:count(state.games),wins:count(state.wins),losses:count(state.losses),ties:count(state.ties),retries:count(state.retries),
    finishedAt:time(state.finishedAt),...(state.phase==='stopped'&&state.stopReason?{stopReason:state.stopReason}:{}),
    message:state.phase==='stopped'?stopMessage(state):''};
}

export async function publishBatchProgress(exchange,state){
  const file=join(exchange,'batch-progress.json');
  await writeFile(file+'.tmp',JSON.stringify(batchProgress(state)));
  await renameWithRetry(file+'.tmp',file);
}

export async function lastBatchSummary(runtime, expectedPid){
  const state=await readActiveBatch(runtime,expectedPid);
  return state?.phase==='stopped'?stopMessage(state):'';
}

export async function publishBatchSummary(runtime,exchange,pid){
  const message=await lastBatchSummary(runtime,pid);
  if(!message)return;
  const file=join(exchange,'last-batch-summary.json');
  await writeFile(file+'.tmp',JSON.stringify({message}));
  await renameWithRetry(file+'.tmp',file);
}

export async function finishInterruptedBatch(runtime,exchange,state,reason){
  const dir=join(runtime,state.tag);
  const finishedAt=new Date().toISOString();
  const closed={...state,phase:'stopped',finishedAt,updatedAt:finishedAt,stopReason:reason};
  const file=join(dir,'status.json');
  await writeFile(file+'.supervisor',JSON.stringify(closed,null,2));
  await renameWithRetry(file+'.supervisor',file);
  await ensureClosedBatchExport(runtime,exchange,closed);
  await publishBatchProgress(exchange,closed);
  await publishBatchSummary(runtime,exchange,closed.pid);
  return stopMessage(closed);
}

export async function ensureClosedBatchExport(runtime,exchange,state){
  try{await access(join(exchange,'batches',state.tag,'status.json'))}
  catch(error){
    if(error.code!=='ENOENT')throw error;
    await exportBatch(join(runtime,state.tag),state,exchange);
  }
  await publishClosedTrial(exchange,state);
}

// The supervisor can stop the batch after the runner's last save. Publishing
// the score card is optional, including for guests with an older batch driver.
async function publishClosedTrial(exchange,state){
  const id=state.randomTrial?.id;
  if(state.phase!=='stopped'||typeof id!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))return;
  const file=join(exchange,'trial-'+id+'.html'),tmp=file+'.supervisor.tmp';
  try{
    const {trialScore}=driver;
    if(typeof trialScore!=='function')return;
    await writeFile(tmp,trialScore({...state,updatedAt:state.finishedAt}));
    await renameWithRetry(tmp,file);
  }catch{
    await rm(tmp,{force:true}).catch(()=>{});
  }
}

export async function recoverBatchStatusWriteFailure(runtime,exchange,tag){
  const state=await readActiveBatch(runtime);
  if(state?.tag!==tag)throw Error('批次已变化，无法补归档。');
  const dir=join(runtime,tag);
  if(state.phase!=='stopped'){
    const log=await readFile(join(runtime,'batch.txt'),'utf8');
    const prefix=' | '+tag+' | STOP EPERM: operation not permitted, rename ';
    const failure=log.split('\n').findLast(line=>line.includes(prefix)&&line.includes('status.tmp')&&line.includes('status.json'));
    if(!failure)throw Error('未找到批次状态写入失败的记录。');
    Object.assign(state,{phase:'stopped',finishedAt:failure.split(' | ')[0],stopReason:'batch_status_write_failed'});
    const temp=join(dir,'status-recovery.tmp');
    await writeFile(temp,JSON.stringify(state,null,2));
    await renameWithRetry(temp,join(dir,'status.json'));
  }
  if(state.stopReason!=='batch_status_write_failed')throw Error('批次已通过其他方式结算。');
  const archived=await readFile(join(exchange,'batches',tag,'status.json'),'utf8').catch(error=>{
    if(error.code!=='ENOENT')throw error;
    return null;
  });
  if(!archived)await exportBatch(dir,state,exchange);
  await publishClosedTrial(exchange,state);
  await publishBatchProgress(exchange,state);
  await publishBatchSummary(runtime,exchange,state.pid);
  return batchProgress(state);
}

async function copyOptional(dir,out,file){
  try{await copyFile(join(dir,file),join(out,file));return true}
  catch(error){if(error.code!=='ENOENT')throw error;return false}
}

// Fault evidence is separate from the files used to learn from completed
// matches. Only fixed per-game filenames may be copied, never caller paths.
async function exportDiagnostics(dir,state,exchange){
  const rows=new Map(state.results.filter(r=>r.interrupted||['Unknown','Disconnected'].includes(r.result))
    .map(r=>[r.ordinal,r]));
  if(state.pendingSettlement||state.trackedGame){
    const ordinal=state.pendingSettlement?.ordinal??state.currentGame;
    if(ordinal&&!state.results.some(r=>r.ordinal===ordinal))rows.set(ordinal,{ordinal,result:'Unknown'});
  }
  if(!rows.size)return;
  const base=join(exchange,'diagnostics',state.tag);
  await mkdir(base,{recursive:true});
  for(const [ordinal,row] of rows){
    if(!Number.isSafeInteger(ordinal)||ordinal<1)throw Error('诊断局号无效');
    const stem='game-'+String(ordinal).padStart(4,'0'),out=join(base,stem);
    await mkdir(out,{recursive:true});
    const files=[];
    for(const suffix of ['.log','-Power.log','-gestures.jsonl','-decisions.jsonl','-rejoin.log','-Power-before-restart.log']){
      if(await copyOptional(dir,out,stem+suffix))files.push(stem+suffix);
    }
    const manifest={tag:state.tag,ordinal,result:row.result,interrupted:!!row.interrupted,
      gameNumber:row.gameNumber??state.pendingSettlement?.number??state.trackedGame?.number,
      deckId:row.deckId??state.currentDeck?.id,since:row.since??state.currentGameStartedAt,
      failureKind:row.failureKind??state.pendingSettlement?.failureKind,
      stopReason:state.stopReason,files};
    await writeFile(join(out,'manifest.tmp'),JSON.stringify(manifest));
    await renameWithRetry(join(out,'manifest.tmp'),join(out,'manifest.json'));
  }
}

// The runner calls this once after closing the batch. Publish the directory in
// one rename so a review can never consume half a game's evidence.
export async function exportBatch(dir, state, exchange) {
  const rows = state.results.filter(row => ['Win', 'Loss', 'Tie'].includes(row.result));
  const tag = basename(dir);
  if (state.phase !== 'stopped' || tag !== state.tag ||
      !/^ranked-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(tag)) {
    throw Error('批次尚未关闭或目录与批次编号不一致');
  }
  await exportDiagnostics(dir,state,exchange);
  if (!rows.length) return;
  const batches = join(exchange, 'batches');
  await mkdir(batches, {recursive: true});
  const stage = await mkdtemp(join(batches, '.export-'));
  try {
    for (const {ordinal,interrupted} of rows) {
      if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw Error('批次局号无效');
      const stem = 'game-' + String(ordinal).padStart(4, '0');
      if(interrupted){
        // History hashes the Power header to identify the same game across
        // exports. Leave incomplete action sequences out of review imports.
        await copyOptional(dir,stage,stem+'-Power.log');
        continue;
      }
      for (const suffix of ['-decisions.jsonl', '-Power.log', '.log']) {
        await copyFile(join(dir, stem + suffix), join(stage, stem + suffix));
      }
      // Older closed batches do not contain a per-game gesture file.
      await copyFile(join(dir,stem+'-gestures.jsonl'),join(stage,stem+'-gestures.jsonl')).catch(e=>{
        if(e.code!=='ENOENT')throw e;
      });
    }
    await copyFile(join(dir, 'status.json'), join(stage, 'status.json'));
    await rename(stage, join(batches, tag));
  } finally {
    await rm(stage, {recursive: true, force: true});
  }
}
