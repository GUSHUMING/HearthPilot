// One night only. No in-game polling: wake on a final summary or service restart.
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {watch} from 'node:fs';
import {readFile,stat,writeFile,unlink} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {resolveGuest} from '../dashboard/server.mjs';
import {recoverableBatchStops} from '../vm/batch-supervisor.mjs';
import {randomTrialModels} from '../vm/batch-driver.mjs';

const state=resolve('.local/vmware'),exchange=join(state,'connection');
const read=async file=>JSON.parse(await readFile(join(exchange,file),'utf8'));
const log=(event,details={})=>console.log(JSON.stringify({at:new Date().toISOString(),event,...details}));
const failures=new Set([...recoverableBatchStops,'automatic_recovery_failed','game_input_obstructed',
  'game_incomplete_or_runner_error','repeated_game_failure','mulligan_execution_misfire',
  'ranked_workarea','workarea_blocked','batch_status_write_failed']);

export function validateReceipt(info,until,deck){
  if(!/^\d+$/.test(deck)||typeof deck!=='string'||info.selection!==deck||!info.offline||
    info.model!==randomTrialModels['priest-shadow']||info.first!=='priest-shadow'||info.stability!==2||
    !/^ranked-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(info.tag)||
    !Number.isSafeInteger(until)||!Number.isSafeInteger(info.deadline)||
    Math.abs(info.deadline-until)>35000||info.queueUntil!==Math.min(info.deadline,until))
    throw Error('Unverified priest trial');
  return info;
}

export function recoveryAction(info,progress,serviceRestart,now=Date.now()){
  if(now>=info.queueUntil||progress?.tag!==info.tag||progress.deadline!==info.deadline)return 'exit';
  if(progress.phase==='stopped')return failures.has(progress.stopReason)?'recover':'exit';
  // On service restart, the guest still has to prove the deck screen is idle.
  if(serviceRestart)return 'recover';
  return 'wait';
}

export function guestRecoveryAction(info,progress,status){
  if(!status?.isolated)return 'retry';
  if(!status.running)return 'recover';
  const activeTag=status.batch?.tag;
  if(activeTag&&activeTag!==info.tag)return 'replaced';
  if(progress.phase!=='stopped')return 'wait';
  // The guest publishes the final summary before releasing its reservation.
  // During that gap /status may report busy with no batch details.
  return 'retry';
}

// Wait for a single named receipt. Subscribe before dispatch to avoid missing a fast reply.
async function restore(guest,until,restartGame){
  const id=randomUUID(),name='launch-'+id+'.json',file=join(exchange,name);
  let watcher,timer;
  try{
    await writeFile(file,JSON.stringify({recoverDeck:true,restartGame}),{flag:'wx'});
    const result=new Promise(resolve=>{
      watcher=watch(exchange,async(_,changed)=>{
        if(changed!==name)return;
        const reply=await read(name).catch(()=>null);
        if(reply?.state==='deck_ready')resolve(true);
        if(['error','waiting','setup'].includes(reply?.state))resolve(false);
      });
      watcher.on('error',()=>resolve(false));
      timer=setTimeout(()=>resolve(false),Math.min(300000,until-Date.now()));
    });
    await guest('/launch-game',{request:id});
    return await result;
  }finally{
    watcher?.close();clearTimeout(timer);
    await unlink(file).catch(()=>{});
  }
}

async function guard(id){
  if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Expected trial receipt ID');
  const receipt='trial-ready-'+id+'.json';
  let info=await read(receipt);
  const until=info.queueUntil,deck=info.selection;
  validateReceipt(info,until,deck);
  if(until<=Date.now()||until-Date.now()>86400000)throw Error('Invalid remaining time');
  const lock=join(state,'guard-'+until+'.lock');
  await writeFile(lock,String(process.pid),{flag:'wx'});
  let watcher,expiry,pending,busy=false,closed=false,restarted=false,queued=false;
  const finish=async(reason,details={})=>{
    if(closed)return;
    closed=true;watcher?.close();clearTimeout(expiry);clearTimeout(pending);
    log('finished',{reason,tag:info.tag,...details});
    await unlink(lock).catch(()=>{});
  };
  async function recover(){
    if(closed||busy)return;
    busy=true;
    const serviceRestart=restarted;
    restarted=false;
    try{
      for(let attempt=0;!closed&&Date.now()<until;attempt++){
        if(attempt)await delay(Math.min(until-Date.now(),Math.min(180000,15000*2**Math.min(4,attempt-1))));
        if(closed||Date.now()>=until)return;
        const progress=await read('batch-progress.json').catch(()=>null);
        if(!progress)continue;
        const action=recoveryAction(info,progress,serviceRestart);
        if(action==='exit')return finish('stopped_or_replaced');
        if(action==='wait')return;
        const guest=await resolveGuest({LUSHI_VMWARE_STATE:state}).catch(()=>null);
        const status=await guest?.('/status').catch(()=>null);
        const guestAction=guestRecoveryAction(info,progress,status);
        if(guestAction==='replaced')return finish('another_runner',{activeTag:status.batch.tag});
        if(guestAction==='wait')return;
        if(guestAction==='retry')continue;
        if(!status.ready){
          if(!['reconnect','deck_menu','game_window','window_capture'].includes(status.readinessCode))continue;
          const restart=attempt>0&&progress.phase==='stopped'&&status.readinessCode==='deck_menu';
          if(!await restore(guest,until,restart).catch(()=>false))continue;
        }
        if(closed||Date.now()>=until-30000)return finish('deadline');
        log('resubmitting',{previous:info.tag,reason:progress.stopReason??'service_restart'});
        let output;
        try{
          output=(await promisify(execFile)(process.execPath,['scripts/start-random-trial.mjs',
            '--until='+until,'--priest-only='+deck],{windowsHide:true})).stdout;
        }catch(e){
          // A lost HTTP reply can follow acceptance. Never submit a second time in that case.
          if(e.stdout?.includes('submitting trial'))return finish('ambiguous_submission');
          continue;
        }
        info=validateReceipt(JSON.parse(output.trim().split('\n').at(-1)),until,deck);
        log('restarted',{tag:info.tag,until});
        return;
      }
    }catch{await finish('unverified_recovery')}
    finally{
      busy=false;
      scheduleRecovery();
    }
  }
  function scheduleRecovery(){
    if(closed||busy||pending||!queued)return;
    pending=setTimeout(()=>{
      pending=undefined;
      queued=false;
      void recover();
    },12000);
  }
  function schedule(name){
    if(closed||!['last-batch-summary.json','guest.json'].includes(name))return;
    if(name==='guest.json')restarted=true;
    queued=true;
    scheduleRecovery();
  }
  try{
    watcher=watch(exchange,(_,name)=>schedule(name));
    watcher.on('error',()=>finish('watch_failed'));
    expiry=setTimeout(()=>finish('deadline'),until-Date.now());
    log('armed',{pid:process.pid,tag:info.tag,until,deck});
    const attached=(await stat(join(exchange,receipt))).mtimeMs;
    for(const name of ['last-batch-summary.json','guest.json']){
      if((await stat(join(exchange,name)).catch(()=>null))?.mtimeMs>=attached)schedule(name);
    }
  }catch(e){await finish('registration_failed');throw e}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await guard(process.argv[2]);
