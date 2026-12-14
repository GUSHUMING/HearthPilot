import {access,open,readFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

// A private guest-local ticket is tied to one actual runner exit. No shared
// folder message or HTTP request can supply an arbitrary resume command.
const eligible=(state,plan,now)=>!!state&&plan?.tag===state.tag&&plan.pid===state.pid&&
  /^ranked-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(state.tag)&&
  state.phase==='reconnecting'&&state.disconnectRestartFailed===true&&
  ['match_failed_to_start','client_restart_failed'].includes(state.stopReason)&&
  !state.queuePending&&!state.pendingSettlement&&!state.randomTrial&&!state.vmReboots&&
  state.recoveryReason==='client_disconnected'&&
  ['language','selfplay','auto','candidate'].includes(plan.driver)&&state.driver===plan.driver&&
  state.deckSelection===plan.selection&&/^(?:random|\d+)$/.test(plan.selection)&&
  Number.isSafeInteger(plan.deadline)&&plan.deadline===Date.parse(state.deadline)&&now<plan.deadline;

async function exists(file){
  try{await access(file);return true}catch(e){if(e.code==='ENOENT')return false;throw e}
}
const blocked=async runtime=>await exists(join(runtime,'stop'))||await exists(join(runtime,'runner.lock'));
const ticket=runtime=>join(runtime,'timed-recovery.json');

export async function requestTimedReboot({runtime,plan,readState,bootId,disconnected,stopping,reboot,
  now=Date.now,wait=sleep,onPending=()=>{}}){
  const allowed=async()=>eligible(await readState(),plan,now())&&!await blocked(runtime)&&!await stopping();
  if(!await allowed()||!await disconnected())return false;
  onPending();
  await wait(10_000);
  const boot=await bootId();
  if(!boot||!await disconnected()||!await allowed())return false;
  const file=ticket(runtime),handle=await open(file,'wx');
  try{
    try{
      await handle.writeFile(JSON.stringify({...plan,boot,requestedAt:now()}));
      await handle.sync();
    }finally{await handle.close()}
    if(!await allowed())return false;
    await reboot();
    // A normal Windows reboot terminates us here. If an app vetoes shutdown,
    // never leave a ticket that could start a game on some later manual boot.
    await wait(90_000);
    return true;
  }finally{await unlink(file).catch(()=>{})}
}

export async function claimTimedResume({runtime,readState,bootId,now=Date.now}){
  const file=ticket(runtime);
  if(!await exists(file))return null;
  const plan=JSON.parse(await readFile(file,'utf8'));
  const boot=await bootId();
  if(!boot||boot===plan.boot)return null;
  const state=await readState();
  const claimed=join(runtime,'timed-recovery.used.json');
  await rename(file,claimed);
  const age=now()-plan.requestedAt;
  if(!(age>=0&&age<15*60_000)||!eligible(state,plan,now())||await blocked(runtime))return null;
  return {...plan,checkpoint:state};
}
