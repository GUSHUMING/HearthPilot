import test from 'node:test';
import assert from 'node:assert/strict';
import {run,waitForInputRetry} from '../src/execute.mjs';
import {batchMetrics,chooseTrialDeck} from '../vm/batch-driver.mjs';
import {settleTrackedGame} from '../src/ranked-settlement.mjs';

const steps=[{x:111.3,y:771.1},{x:300.7,y:221.9}],frame={client:{width:1360,height:765}};
const area={...frame.client,focused:true};
const retry={vmware:true,steps,frame,actionType:'PLAY',attempt:1,startedGestures:0};

test('VMware checks both ends before any gesture, and only retries a fresh decision after two clear checks',async t=>{
  const hits=[1,-1,1,-1,-1];
  const win={rankedArea:async()=>area,rankedHits:async(g,p,r)=>{
    assert.equal(g,area);assert.deepEqual(p,[111,771,301,222]);assert.equal(r,3);
    return {blocked:hits.shift()};
  }};
  const env={...process.env,LUSHI_EXCHANGE:'test',LUSHI_GUEST_KIND:'vmware'};
  t.mock.property(process,'env',env);
  await assert.rejects(run(steps,win,{frame,beforeStep:assert.fail}),/ranked_workarea_blocked_1/);
  let waits=0;
  assert.ok(await waitForInputRetry(Error('ranked_workarea_blocked_1'),retry,win,async n=>{
    assert.equal(n,500);waits++;
  }));
  assert.equal(waits,4);
});

test('VMware never retries partial gestures, mulligan, persistent obstruction or lost focus',async()=>{
  const err=Error('ranked_workarea_blocked_0');
  for(const overrides of [{actionType:'MULLIGAN'},{startedGestures:1},{attempt:3}]){
    assert.equal(await waitForInputRetry(err,{...retry,...overrides},{},assert.fail),false);
  }
  assert.equal(await waitForInputRetry(Error('input_target_not_hearthstone'),{...retry,startedGestures:2},{},assert.fail),false);
  for(const focused of [true,false]){
    let waits=0;
    const win={rankedArea:async()=>({...area,focused}),rankedHits:async()=>({blocked:focused?0:-1})};
    assert.equal(await waitForInputRetry(err,retry,win,async()=>{waits++}),false);
    assert.equal(waits,8);
  }
});

test('100 simulated receipts keep paired order and reject all duplicate settlements, including delayed loss',async()=>{
  const pool=['priest-shadow','warrior-control'].map((profile,i)=>({profile,binding:{},id:String(i+1)}));
  const batch={results:[],games:0,randomTrial:{stability:2}};
  for(let i=1;i<=100;i++){
    const deck=chooseTrialDeck(pool,batch.results,()=>Math.floor(i/2)%2);
    if(!(i%2))assert.notEqual(deck.profile,batch.results.at(-1).deck);
    batch.currentDeck=deck;
    batch.trackedGame={source:'Power.log',number:i,deckReceipt:deck.id};
    let ms=0;
    const options={ordinal:i,failureKind:i===8?'input_blocked':null,save:async()=>{},heartbeat:()=>{},
      now:()=>ms,wait:async(_,n)=>{ms+=Math.min(n,217000-ms)},
      inspect:async()=>({source:'Power.log',state:{gameNumber:i,status:i===8&&ms<217000?'RUNNING':'COMPLETE',
        me:{playstate:i===8?'LOST':'WON'}}})};
    const result=await settleTrackedGame(batch,options);
    assert.equal(result.result,i===8?'Loss':'Win');
    if(i===8)assert.equal(ms,217000);
    batch.results.push({deck:deck.profile,ordinal:i,result:result.result,interrupted:!!result.failureKind});
    batch.games++;delete batch.pendingSettlement;
    assert.equal((await settleTrackedGame(batch,options)).stopReason,'unverified_recovery_game');
    if(i<100)assert.equal(batchMetrics(batch).autoPassed,undefined);
  }
  assert.deepEqual(batchMetrics(batch),{interruptedGames:1,autoCompleted:99,autoTotal:100,autoPassed:true});
});
