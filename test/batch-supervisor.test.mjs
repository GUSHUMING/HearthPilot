import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {runSupervisedBatch,superviseRunner} from '../vm/batch-supervisor.mjs';

test('a crashed runner restarts from its checkpoint and keeps the original deadline',async()=>{
  const deadline=900,checkpoint={tag:'original',games:10,wins:9,phase:'matching'};
  const calls=[];
  const result=await runSupervisedBatch({deadline,now:()=>100,stopping:()=>false,wait:async()=>{},
    run:async previous=>{
      calls.push(previous);
      return previous?{code:0,checkpoint:{...previous,games:11,phase:'stopped'}}:{code:1,checkpoint};
    }});
  assert.deepEqual(calls,[undefined,checkpoint]);
  assert.equal(result.checkpoint.games,11);
  assert.equal(result.checkpoint.tag,'original');
});

test('a stop or an expired deadline during recovery prevents another attempt',async()=>{
  for(const expected of ['user_stop','time_limit_reached']){
    let now=0,stopped=false,calls=0;
    const result=await runSupervisedBatch({deadline:2,now:()=>now,stopping:()=>stopped,
      wait:async()=>{if(expected==='user_stop')stopped=true;else now=2},
      run:async()=>{calls++;return {code:1}}});
    assert.equal(result.reason,expected);
    assert.equal(calls,1);
  }
});

test('an intentional batch close is preserved and a repeated crash has a retry limit',async()=>{
  for(const phase of ['stopped','matching']){
    let calls=0;
    const result=await runSupervisedBatch({deadline:500,now:()=>0,stopping:()=>false,wait:async()=>{},
      run:async()=>{calls++;return {code:1,checkpoint:{phase,games:10}}}});
    assert.equal(calls,phase==='stopped'?1:4);
    assert.equal(result.reason,phase==='stopped'?undefined:'automatic_recovery_failed');
  }
});

test('watchdog kills a silent child and detects the exit before recovery',async t=>{
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','ignore','ignore','ipc']});
  t.after(()=>child.kill());
  const result=await superviseRunner(child,{silenceMs:150,checkMs:20});
  assert.equal(result.timedOut,true);
  assert.notEqual(result.code,0);
});

test('an input child exits when its runner IPC channel closes',async t=>{
  const child=spawn(process.execPath,['--import','./src/runner-lifecycle.mjs','-e',
    "process.send('ready');setInterval(()=>{},1000)"],{stdio:['ignore','ignore','ignore','ipc']});
  t.after(()=>child.kill());
  const exited=new Promise(resolve=>child.once('exit',resolve));
  await new Promise(resolve=>child.once('message',resolve));
  child.disconnect();
  assert.equal(await Promise.race([exited,wait(2_000,'timeout',{ref:false})]),1);
});
