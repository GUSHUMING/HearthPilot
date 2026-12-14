import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {requestTimedReboot,claimTimedResume} from '../src/timed-recovery.mjs';
import {createGuestController,dedicatedVM} from '../vm/guest-service.mjs';
import {runSupervisedBatch} from '../vm/batch-supervisor.mjs';
import {recoverSandbox,reserveReconnect} from '../src/sandbox-recovery.mjs';
import {batchProgress} from '../vm/batch-evidence.mjs';

async function fixture(t){
  const runtime=await mkdtemp(join(tmpdir(),'timed-recovery-'));
  t.after(()=>rm(runtime,{force:true,recursive:true}));
  const now=Date.now(),hour=3600000;
  const plan={pid:73,tag:'ranked-2000-02-15T19-43-42-478Z',selection:'2345',driver:'candidate',deadline:now+6*hour};
  const state={...plan,startedAt:new Date(now-6*hour).toISOString(),deadline:new Date(plan.deadline).toISOString(),
    deckSelection:plan.selection,phase:'reconnecting',games:22,wins:12,losses:10,clientRestarts:3,
    stopReason:'match_failed_to_start',recoveryReason:'client_disconnected',disconnectRestartFailed:true};
  return {plan,runtime,state,readState:async()=>state,bootId:async()=>'old',now:()=>now,stopping:()=>false,
    disconnected:()=>true,wait:async()=>{},reboot:async()=>assert.fail('unexpected reboot')};
}

test('confirmed disconnect wins over stale ready/playing pixels and retries are per game',async()=>{
  const state={disconnects:7};
  for(const ordinal of [8,9]){
    for(let i=0;i<3;i++)assert.equal(reserveReconnect(state,ordinal),true);
    assert.equal(reserveReconnect({...state},ordinal),false);
  }
  assert.equal(state.disconnects,13);
  const calls=[];
  const result=await recoverSandbox({observe:async()=>calls.length===2?{ready:true}:{ready:true,playing:true,disconnected:true},
    stopping:()=>false,wait:async()=>{},reconnect:()=>calls.push('reconnect'),relaunch:()=>calls.push('restart')});
  assert.equal(result,'ready');
  assert.deepEqual(calls,['reconnect','restart']);
});

test('only the dedicated VMware installation qualifies',()=>{
  const exe='C:\\Lushi\\node.exe',exchange='\\\\vmware-host\\Shared Folders\\LushiExchange';
  assert.equal(dedicatedVM('vmware',exe,exchange),true);
  assert.equal(dedicatedVM('other',exe,exchange),false);
  assert.equal(dedicatedVM('vmware',exe,'C:\\Exchange'),false);
  assert.equal(dedicatedVM('vmware','D:\\node.exe',exchange),false);
});

test('12 hours, disconnect at hour 6: exhaust retries, reboot once, keep strategy, score and exact deadline',async t=>{
  const f=await fixture(t);
  let calls=0,restored;
  const result=await runSupervisedBatch({...f,deadline:f.plan.deadline,run:async()=>{calls++;return {checkpoint:f.state}}});
  assert.equal(result.reason,'automatic_recovery_failed');
  assert.equal(calls,4);
  await requestTimedReboot({...f,reboot:async()=>{
    assert.equal(await claimTimedResume(f),null);
    const boot={...f,bootId:async()=>'new',now:()=>f.now()+75000};
    restored=await claimTimedResume(boot);
    assert.equal(await claimTimedResume(boot),null);
  }});
  assert.deepEqual(restored.checkpoint,f.state);
  const controller=createGuestController({autoRecover:true,allowNetworkOnly:true,
    fetchTags:async()=>{throw Error('relay offline')},readMenu:async()=>({ready:true}),
    catalog:async()=>[{id:'2345',binding:{},profile:'warlock-discard'}],
    candidateReady:async()=>true,runBatch:async request=>{
      assert.equal(request.driver,'candidate');
      assert.equal(request.selection,'2345');
      assert.equal(request.deadline,f.plan.deadline);
      assert.equal(request.resume.checkpoint.wins,12);
      calls++;
    }});
  await controller.start(undefined,undefined,undefined,restored.selection,undefined,restored.driver,undefined,undefined,undefined,restored);
  assert.equal(calls,5);
  const report=batchProgress({...f.state,vmReboots:1});
  assert.equal(report.vmReboots,1);
  assert.equal(report.clientRestarts,3);
});

test('no reboot for normal stops, ambiguous queues, another runner, model errors, or repeat attempts',async t=>{
  const f=await fixture(t);
  for(const change of [{phase:'stopped'},{driver:'auto'},{pid:98},{stopReason:'user_stop'},{stopReason:'runner_error'},
    {stopReason:'model_trouble'},{queuePending:true},{pendingSettlement:{}},{randomTrial:{}},{vmReboots:1},
    {disconnectRestartFailed:false},{recoveryReason:'match_rejected'},{deckSelection:'777'}]){
    assert.equal(await requestTimedReboot({...f,readState:async()=>({...f.state,...change})}),false);
  }
  for(const change of [{stopping:()=>true},{disconnected:()=>false},{now:()=>f.plan.deadline}]){
    assert.equal(await requestTimedReboot({...f,...change}),false);
  }
  let cancelled=false;
  assert.equal(await requestTimedReboot({...f,wait:async()=>{cancelled=true},stopping:()=>cancelled}),false);
  for(const file of ['stop','runner.lock']){
    await writeFile(join(f.runtime,file),'71');
    assert.equal(await requestTimedReboot(f),false);
    await rm(join(f.runtime,file));
  }
});

test('a stale or expired ticket, changed selection and manual stop cannot start a new run',async t=>{
  for(const change of ['stale','expired','changed','stop']){
    const f=await fixture(t);
    await requestTimedReboot({...f,reboot:async()=>{
      if(change==='changed')f.state.deckSelection='90';
      if(change==='stop')await writeFile(join(f.runtime,'stop'),'dashboard');
      const now=()=>change==='expired'?f.plan.deadline:change==='stale'?f.now()+900000:f.now();
      assert.equal(await claimTimedResume({...f,bootId:async()=>'new',now}),null);
    }});
  }
  const f=await fixture(t);
  await assert.rejects(requestTimedReboot({...f,reboot:()=>{throw Error('veto')}}),/veto/);
  await assert.rejects(readFile(join(f.runtime,'timed-recovery.json')),{code:'ENOENT'});
});

test('only an explicit disconnect or missing game window allows a VM restart',async()=>{
  for(const [screen,expected] of [[{ready:true},false],[{ready:false},false],[{reconnectAvailable:true},true],
    ['hearthstone_not_running',true],['printwindow_failed',false],['ranked_menu_requires_16_9',false]]){
    const control=createGuestController({readMenu:async()=>{
      if(typeof screen==='string')throw Error(screen);
      return screen;
    }});
    assert.equal(await control.confirmDisconnect(),expected);
  }
});
