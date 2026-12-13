// A failed input worker cannot decide the match result. Keep this state in
// the ranked parent so no mouse, queue or game child is needed to settle.
import {watch} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';

const terminal=new Map([['WON','Win'],['LOST','Loss'],['TIED','Tie'],['CONCEDED','Loss']]);
export const localOutcome=state=>state?.status==='COMPLETE'?terminal.get(state.me?.playstate):undefined;

export function interruption(run,log=''){
  if(run.timedOut||run.signal)return 'game_unresponsive';
  if(run.code===0||run.code===2)return null;
  return /input_target_not_hearthstone|ranked_workarea|client_geometry_changed_before_input/.test(log)
    ?'input_blocked':'runner_exit';
}

function isSame(a,b){
  return !!a?.source&&Number.isSafeInteger(a.number)&&a.number>0&&
    a.source===b?.source&&a.number===b.number&&a.deckReceipt===b.deckReceipt;
}

export function pendingMatches(batch){
  const {pendingSettlement:p,trackedGame:g}=batch;
  return isSame(p,g)&&!batch.queuePending&&p.ordinal===batch.games+1&&
    !!g.deckReceipt&&batch.currentDeck?.id===g.deckReceipt&&
    Number.isSafeInteger(p.startedAt)&&Number.isSafeInteger(p.until)&&p.until>=p.startedAt&&
    !batch.results.some(r=>r.ordinal===p.ordinal||r.gameSource===g.source&&r.gameNumber===g.number);
}

// Coalesce bursts. Re-check on the heartbeat even if file-change notifications
// are lost (e.g. a log was renamed as the client shut down).
async function nextChange(file,ms){
  await sleep(Math.min(500,ms));
  if(ms<=500)return;
  await new Promise(resolve=>{
    let watcher;
    const done=()=>{clearTimeout(timer);watcher?.close();resolve()};
    const timer=setTimeout(done,ms-500);
    try{watcher=watch(file,done);watcher.once('error',done)}
    catch{ /* keep deadline and heartbeat alive during a missing log */ }
  });
}

export async function settleTrackedGame(batch,{ordinal,failureKind,inspect,save,heartbeat,
  now=Date.now,wait=nextChange,limitMs=15*60_000}){
  const track=batch.trackedGame;
  const unverified={stopReason:'unverified_recovery_game'};
  if(!track?.source||!track.deckReceipt||track.deckReceipt!==batch.currentDeck?.id||
     batch.queuePending||ordinal!==batch.games+1||batch.results.some(r=>r.ordinal===ordinal||
       r.gameSource===track.source&&r.gameNumber===track.number))return unverified;
  async function mark(kind){
    if(batch.pendingSettlement)return;
    const startedAt=now();
    batch.pendingSettlement={...track,ordinal,startedAt,until:startedAt+limitMs,failureKind:kind};
    batch.phase='settling';
    await save();
  }
  if(failureKind)await mark(failureKind);
  if(batch.pendingSettlement&&!pendingMatches(batch))return unverified;
  for(;;){
    heartbeat();
    let snapshot;
    try{snapshot=await inspect()}catch{ /* no trustworthy outcome yet */ }
    if(snapshot&&(track.source!==snapshot.source||track.number!==snapshot.state?.gameNumber)){
      await mark('identity_changed');
      return unverified;
    }
    const result=localOutcome(snapshot?.state);
    if(result)return {result,snapshot,failureKind:batch.pendingSettlement?.failureKind};
    await mark('missing_terminal');
    const left=batch.pendingSettlement.until-now();
    if(left<=0)return {stopReason:'settlement_pending',snapshot};
    await wait(track.source,Math.min(10_000,left));
  }
}
