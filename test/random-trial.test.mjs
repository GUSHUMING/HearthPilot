import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {checkRandomTrial,randomTrialModels,trialDecks,trialForBatch,trialScore,networkPath} from '../vm/batch-driver.mjs';

test('trial is limited to an explicit auto random request and deadline, retained on supervised recovery',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'trial-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const now=Date.now(),deadline=now+3600000;
  const request={id:randomUUID(),version:'E389',deadline,requestedAt:now,balanced:true};
  const batch={driver:'auto',selection:'random',deadline};
  assert.equal(await trialForBatch(dir,batch,now),null);
  await writeFile(join(dir,'network-trial.json'),JSON.stringify(request));
  assert.equal(await trialForBatch(dir,{...batch,driver:'language'},now),null);
  assert.equal(await trialForBatch(dir,{...batch,selection:'12'},now),null);
  assert.equal(await trialForBatch(dir,batch,now+100),null);
  await assert.rejects(trialForBatch(dir,{...batch,checkpoint:{randomTrial:request}},now+190000));
  const priest={profile:'priest-shadow',binding:{},id:'1'};
  const retired={profile:'warrior-control',binding:{},id:'2'};
  assert.throws(()=>trialDecks([priest,retired]),/指定/);
  assert.throws(()=>trialDecks([priest,retired],'2'),/登记/);
  assert.deepEqual(trialDecks([priest,retired],'1'),[priest]);
});

test('trial report labels legacy random batches separately and reports the final time and verified stop reason',()=>{
  const state={results:[],updatedAt:'2026-12-12T03:48:13Z',randomTrial:{},phase:'reconnecting'};
  const legacy=trialScore(state);
  assert.match(legacy,/每局随机/);
  assert.match(trialScore({...state,recoveryReason:'input_blocked'}),/正在恢复对战（输入受阻）/);
  assert.doesNotMatch(trialScore({...state,recoveryReason:'<script>'}),/<script>/);
  assert.doesNotMatch(legacy,/两局一组|已结束/);
  const closed={...state,phase:'stopped',finishedAt:'2026-12-12T03:51:18Z',randomTrial:{balanced:true},
    stopReason:'automatic_recovery_failed',recoveryReason:'menu_unready'};
  const html=trialScore(closed);
  assert.match(html,/历史双套牌批次/);
  assert.match(html,/11:51:18.*批次已结束.*多次自动恢复.*未能确认套牌选择页/);
  assert.doesNotMatch(html,/每局随机|刷新本页/);
  assert.doesNotMatch(trialScore({...closed,stopReason:'<script>',recoveryReason:'<script>'}),/<script>/);
  assert.doesNotMatch(trialScore({...closed,stopReason:'time_limit_reached'}),/未能确认套牌选择页/);
});

test('only verified priest outcomes count in the archived benchmark',async()=>{
  await checkRandomTrial();
  assert.deepEqual(Object.keys(randomTrialModels),['priest-shadow']);
  const game=async(deck,result)=>{
    const decisionModel=randomTrialModels[deck];
    const decisionModelSha256=createHash('sha256').update(await readFile(networkPath(decisionModel))).digest('hex');
    return {deck,result,decisionModel,decisionModelSha256};
  };
  const a=await game('priest-shadow','Win'),b=await game('priest-shadow','Loss');
  const html=trialScore({results:[a,b,{...a,result:'Unknown'},{...a,decisionModelSha256:'bad'}],updatedAt:Date.now()});
  assert.match(html,/50\.0%/);assert.doesNotMatch(html,/防战/);assert.match(html,/排除 2 局/);
});

test('completion includes unconfirmed and interrupted attempts, distinct from win rate, and requires 100 games',async()=>{
  const {batchMetrics}=await import('../vm/batch-driver.mjs');
  const stats={randomTrial:{stability:2},menuWaits:7,clientDisconnects:1,inputBlocks:3,retries:1,
    results:Array.from({length:98},(_,i)=>({result:'Loss',ordinal:i+1})),phase:'stopped',stopReason:'settlement_pending'};
  stats.results.push({ordinal:99,result:'Win',interrupted:true});
  assert.equal(batchMetrics(stats).autoPassed,undefined);
  assert.match(trialScore(stats),/98\/99.*未满 100 局/);
  stats.results.push({ordinal:100,result:'Unknown'});
  assert.deepEqual(batchMetrics(stats),{menuWaits:7,inputBlocks:3,clientDisconnects:1,interruptedGames:1,pendingGames:1,
    autoTotal:100,autoCompleted:98,autoPassed:false});
  assert.match(trialScore(stats),/待核实 1 局.*局间等待 7 次.*输入受阻 3 次.*客户端断线 1 次.*未达 99%/);
  stats.results[99].result='Tie';
  assert.equal(batchMetrics(stats).autoPassed,true);
  assert.match(trialScore(stats),/99\/100.*达到 99%/);
  assert.doesNotMatch(trialScore({...stats,randomTrial:{},menuWaits:'<script>'}),/自动执行率|<script>/);
});
