import {setTimeout as sleep} from 'node:timers/promises';

export const recoverableBatchStops=new Set([
  'runner_error','match_failed_to_start','matchmaking_rejected','client_restart_failed','repeated_disconnects','game_unresponsive',
]);

export function superviseRunner(child,{silenceMs=360_000,checkMs=5_000,now=Date.now}={}){
  let last=now(),timedOut=false;
  const beat=message=>{if(message==='batch-heartbeat')last=now()};
  child.on('message',beat);
  const watchdog=setInterval(()=>{
    if(now()-last<silenceMs)return;
    timedOut=true;
    child.kill();
  },checkMs);
  watchdog.unref();
  return new Promise(resolve=>child.once('exit',(code,signal)=>{
    clearInterval(watchdog);
    child.off('message',beat);
    resolve({code,signal,timedOut});
  }));
}

export async function runSupervisedBatch({deadline,run,stopping,onRecover=()=>{},now=Date.now,wait=sleep,maxRetries=3}){
  let checkpoint,retries=0,games=0,stalled=false;
  while(true){
    const attempt=await run(checkpoint,retries,stalled);
    checkpoint=attempt.checkpoint;
    stalled=attempt.timedOut===true;
    if(deadline===null||checkpoint?.phase==='stopped')return {attempt,checkpoint};
    if(await stopping())return {attempt,checkpoint,reason:'user_stop'};
    if(now()>=deadline)return {attempt,checkpoint,reason:'time_limit_reached'};
    if((checkpoint?.games??0)>games){games=checkpoint.games;retries=0}
    if(retries>=maxRetries)return {attempt,checkpoint,reason:'automatic_recovery_failed'};
    retries++;
    onRecover();
    await wait(10_000);
    if(await stopping())return {attempt,checkpoint,reason:'user_stop'};
    if(now()>=deadline)return {attempt,checkpoint,reason:'time_limit_reached'};
  }
}
