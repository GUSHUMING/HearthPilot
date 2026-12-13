import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {batchProgress,exportBatch,finishInterruptedBatch,lastBatchSummary,publishBatchSummary,readActiveBatch,recoverBatchStatusWriteFailure} from '../vm/batch-evidence.mjs';
import {createDashboard} from '../dashboard/server.mjs';
import {reviewBatches} from '../dashboard/deck-reviews.mjs';

test('the last batch explains why a click was blocked',()=>{
  const progress=batchProgress({phase:'stopped',games:0,stopReason:'game_input_obstructed'});
  assert.match(progress.message,/0 局.+炉石窗口未接收到点击.+移开遮挡窗口/);
});

test('a mismatched deck image points to registering the current selection',()=>{
  const progress=batchProgress({phase:'stopped',games:0,stopReason:'deck_picture_mismatch'});
  assert.match(progress.message,/0 局.+套牌.+重新登记/);
});

test('the last completed batch reports its own model fallback count and HTTP code',async t=>{
  const runtime=await mkdtemp(join(tmpdir(),'lushi-stop-'));
  t.after(()=>rm(runtime,{force:true,recursive:true}));
  const tag='ranked-2000-02-19T14-36-54-980Z';
  await mkdir(join(runtime,tag));
  await writeFile(join(runtime,'active-ranked-run.json'),JSON.stringify({tag}));
  await writeFile(join(runtime,tag,'status.json'),JSON.stringify({tag,pid:123,phase:'stopped',games:1,gameLimit:2,
    stopReason:'model_trouble',results:[{health:'STOP 13 rule_fallback decisions (last: LLM request failed (HTTP 502))'}]}));
  assert.match(await lastBatchSummary(runtime,123),/1 \/ 2.+13.+HTTP 502/);
  assert.equal(await lastBatchSummary(runtime,456),'');
  await publishBatchSummary(runtime,runtime,123);
  assert.equal(JSON.parse(await readFile(join(runtime,'last-batch-summary.json'))).message,await lastBatchSummary(runtime,123));
});

async function fixture(t) {
  const sandbox=await mkdtemp(join(tmpdir(),'lushi-batch-'));
  t.after(()=>rm(sandbox,{force:true,recursive:true}));
  const tag='ranked-2000-02-16T04-13-32-389Z', dir=join(sandbox,tag);
  const exchange=join(sandbox,'connection'), batches=join(exchange,'batches');
  const state={tag,deck:'priest-shadow',phase:'stopped',finishedAt:'2026-12-10T08:30Z',
    results:[{ordinal:1,result:'Win'},{ordinal:2,result:'Tie'},{ordinal:3,result:'Unknown'}]};
  await mkdir(dir);
  await writeFile(join(dir,'status.json'),JSON.stringify(state));
  for(const stem of ['game-0001','game-0002']){
    for(const suffix of ['.log','-decisions.jsonl','-Power.log'])await writeFile(join(dir,stem+suffix),stem);
  }
  return {sandbox,tag,dir,exchange,batches,state};
}

test('recovery progress exposes known causes and distinguishes trial retries from runner restarts',()=>{
  const input={phase:'reconnecting',games:2,recoveryReason:'menu_unready',retries:5,automaticRecoveries:3};
  const progress=batchProgress(input);
  assert.equal(progress.recoveryReason,'menu_unready');
  assert.equal(progress.retries,5);
  assert.equal(progress.automaticRecoveries,3);
  for(const recoveryReason of ['constructor','private diagnostic','__proto__']){
    const out=batchProgress({...input,recoveryReason,phase:'stopped',stopReason:'automatic_recovery_failed'});
    assert.equal(out.recoveryReason,undefined);
    assert.equal(out.message.includes(recoveryReason),false);
  }
});

test('a supervisor stop closes an already published trial even when the runner cannot write again',async t=>{
  const {sandbox,tag,state,exchange,batches}=await fixture(t);
  const id='f91e3ac6-818e-4bd0-9a3f-3abf7988230a';
  const file=join(exchange,'trial-'+id+'.html');
  await mkdir(exchange);
  await writeFile(file,'pending');
  await writeFile(join(sandbox,'active-ranked-run.json'),JSON.stringify({tag}));
  const failed={...state,phase:'reconnecting',recoveryReason:'menu_unready',games:2,randomTrial:{id},pid:123};
  const message=await finishInterruptedBatch(sandbox,exchange,failed,'automatic_recovery_failed');
  assert.match(message,/未能确认套牌选择页/);
  assert.match(await readFile(file,'utf8'),/批次已结束/);
  const closed=JSON.parse(await readFile(join(batches,tag,'status.json')));
  assert.equal(closed.phase,'stopped');
  assert.equal(closed.updatedAt,closed.finishedAt);
  assert.equal(closed.recoveryReason,'menu_unready');
  assert.equal(JSON.parse(await readFile(join(exchange,'last-batch-summary.json'))).message,message);
});

test('a failed trial page write cannot prevent evidence and summary publication',async t=>{
  const {sandbox,tag,state,exchange,batches}=await fixture(t);
  const id='f91e3ac6-818e-4bd0-9a3f-3abf7988230a';
  await mkdir(join(exchange,'trial-'+id+'.html.supervisor.tmp'),{recursive:true});
  await writeFile(join(sandbox,'active-ranked-run.json'),JSON.stringify({tag}));
  const message=await finishInterruptedBatch(sandbox,exchange,{...state,randomTrial:{id}},'user_stop');
  assert.match(message,/按要求停止/);
  assert.equal(JSON.parse(await readFile(join(batches,tag,'status.json'))).stopReason,'user_stop');
  assert.equal(JSON.parse(await readFile(join(exchange,'batch-progress.json'))).message,message);
});

test('only a closed batch with complete evidence is published, interrupted games stay out',async t=>{
  const {tag,dir,exchange,state,batches}=await fixture(t);
  await writeFile(join(dir,'game-0001-gestures.jsonl'),'{"verdict":"dead"}\n');
  await exportBatch(dir,state,exchange);
  const files=await readdir(join(batches,tag));
  assert.equal(files.length,8);
  assert.equal(await readFile(join(batches,tag,'game-0001-gestures.jsonl'),'utf8'),'{"verdict":"dead"}\n');
  assert.equal(await readFile(join(batches,tag,'game-0002-decisions.jsonl'),'utf8'),'game-0002');
  assert.deepEqual(await reviewBatches(batches),[{tag,profile:'priest-shadow',games:2,finishedAt:state.finishedAt}]);
  await rm(join(dir,'game-0002-decisions.jsonl'));
  const interrupted=join(exchange,'interrupted');
  await assert.rejects(exportBatch(dir,state,interrupted),{code:'ENOENT'});
  assert.deepEqual(await readdir(join(interrupted,'batches')),[]);
});

test('progress is bound to the current runner and retains a failure before game one',async t=>{
  const {dir,sandbox,tag,state}=await fixture(t);
  await writeFile(join(sandbox,'active-ranked-run.json'),JSON.stringify({tag}));
  const queued={...state,pid:4321,phase:'matching',currentGame:1,games:0,retries:1,results:[]};
  const path=join(dir,'status.json');
  await writeFile(path,JSON.stringify(queued));
  assert.equal(await readActiveBatch(sandbox,999),null);
  const current=batchProgress(await readActiveBatch(sandbox,4321));
  assert.equal(current.phase,'matching');
  assert.equal(current.currentGame,1);
  assert.equal(current.retries,1);
  assert.equal(current.results,undefined);
  await writeFile(path,JSON.stringify({...queued,phase:'stopped',stopReason:'match_failed_to_start'}));
  const end=batchProgress(await readActiveBatch(sandbox));
  assert.equal(end.phase,'stopped');
  assert.match(end.message,/0 局.*未能进入下一局/);
});

test('a confirmed Windows status write interruption preserves settled games on retry',async t=>{
  const {dir,sandbox,tag,state,exchange,batches}=await fixture(t);
  await writeFile(join(sandbox,'active-ranked-run.json'),JSON.stringify({tag}));
  await writeFile(join(dir,'status.json'),JSON.stringify({...state,phase:'queueing',pid:4321,games:2}));
  const stopped='2026-12-10T08:32:00.000Z';
  await writeFile(join(sandbox,'batch.txt'),stopped+' | '+tag+" | STOP EPERM: operation not permitted, rename 'status.tmp' -> 'status.json'\n");
  const first=await recoverBatchStatusWriteFailure(sandbox,exchange,tag);
  assert.equal(first.games,2);
  assert.equal(first.finishedAt,Date.parse(stopped));
  assert.match(first.message,/Windows 占用批次状态文件/);
  assert.deepEqual(await recoverBatchStatusWriteFailure(sandbox,exchange,tag),first);
  const files=await readdir(join(batches,tag));
  assert.equal(files.filter(file=>/^game-\d+\.log$/.test(file)).length,2);
  const server=createDashboard({runtime:sandbox,sandbox,guest:async path=>path==='/status'?
    {isolated:true,ready:true,running:false,timedBatches:true,lastBatch:'上一批控制器提前退出，未写入本批结算报告。'}:{games:[]}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const overview=await fetch('http://127.0.0.1:'+server.address().port+'/api/overview').then(res=>res.json());
  assert.equal(overview.guest.lastBatch,first.message);
  assert.equal(overview.guest.batch.games,2);
});

test('authenticated dashboard reviews a listed guest batch once and locks model changes during play',async t=>{
  const {sandbox,tag,dir,exchange,state,batches}=await fixture(t);
  await exportBatch(dir,state,exchange);
  let release,started,active=true;
  const wait=new Promise(resolve=>{release=resolve});
  const calls=[];
  const server=createDashboard({runtime:join(sandbox,'runtime'),sandbox,review:async path=>{
    started=path;await wait;return {games:2,applied:true};
  },guest:path=>path==='/status'?{isolated:true,running:active,ready:!active}:{games:[]},activate:id=>{calls.push(id)},
    selectedModel:async()=>({provider:'openai',model:'fixture-id',apiKey:'unit-test-only',url:'private-endpoint'})});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const url='http://127.0.0.1:'+server.address().port;
  const overview=()=>fetch(url+'/api/overview').then(r=>r.json());
  const {token,modelSelectionVersion,model}=await overview();
  assert.equal(modelSelectionVersion,1);
  assert.deepEqual(model,{provider:'openai',name:'fixture-id',hasApiKey:true});
  const post=(action,data,origin=url)=>fetch(url+'/api/'+action,{method:'POST',body:JSON.stringify(data),
    headers:{origin,'content-type':'application/json','x-lushi-token':token}});
  assert.equal((await post('review',{tag},'http://example.invalid')).status,403);
  assert.equal((await post('review',{tag:'../../outside'})).status,400);
  assert.equal((await post('review',{tag})).status,202);
  assert.equal(started,join(batches,tag));
  assert.equal((await post('review',{tag})).status,409);
  release();
  assert.match((await overview()).review.message,/2 局/);
  const request='53a31583-7232-438d-a304-0404a0c2fc69';
  assert.equal((await post('model/activate',{request})).status,409);
  active=false;
  assert.equal((await post('model/activate',{request:'../settings'})).status,400);
  assert.equal((await post('model/activate',{request})).status,200);
  assert.deepEqual(calls,[request]);
  for(const invalid of [{phase:'running'},{deck:'priest-egg'},{results:[{ordinal:1,result:'Win'},{ordinal:1,result:'Win'}]}]){
    await writeFile(join(batches,tag,'status.json'),JSON.stringify({...state,...invalid}));
    assert.deepEqual(await reviewBatches(batches),[]);
  }
});

test('an existing sandbox must have the updated runner before receiving a strategy via its seed',async t=>{
  const {sandbox,exchange}=await fixture(t);
  const deck=join(sandbox,'seed','decks','priest-shadow');
  await mkdir(deck,{recursive:true});
  await mkdir(exchange);
  const calls=[];
  const guest=(path,data)=>{
    if(path==='/status')return {isolated:true,ready:true,running:false,reason:'来宾批次提前停止，请查看来宾 runtime/guest-runner.log'};
    if(path==='/history')return {games:[]};
    calls.push(data);
  };
  const server=createDashboard({runtime:join(sandbox,'runtime'),sandbox,guest});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const url='http://127.0.0.1:'+server.address().port;
  const {token,guide,guest:guestStatus}=await (await fetch(url+'/api/overview')).json();
  assert.match(guestStatus.reason,/套牌选择界面已就绪/);
  const start=()=>fetch(url+'/api/start',{method:'POST',body:JSON.stringify({count:2}),
    headers:{origin:url,'content-type':'application/json','x-lushi-token':token}});
  assert.equal((await start()).status,409);
  await writeFile(join(exchange,'runner-with-evidence.txt'),'installed');
  assert.equal((await start()).status,200);
  assert.equal(await readFile(join(deck,'strategy.md'),'utf8'),guide);
  assert.deepEqual(calls,[{count:2,deck:'priest-shadow'}]);
});

test('a stopped first game remains inspectable without becoming a history entry',async t=>{
  const {dir,tag,state,exchange,batches}=await fixture(t);
  state.results=[{ordinal:1,gameNumber:8,result:'Unknown',failureKind:'input_blocked'}];
  state.pendingSettlement={ordinal:1};
  state.stopReason='settlement_pending';
  await rm(join(dir,'game-0001-Power.log'));
  await writeFile(join(dir,'game-0001-gestures.jsonl'),'blocked');
  await exportBatch(dir,state,exchange);
  await exportBatch(dir,state,exchange);
  await assert.rejects(readdir(batches),{code:'ENOENT'});
  const out=join(exchange,'diagnostics',tag,'game-0001');
  const m=JSON.parse(await readFile(join(out,'manifest.json')));
  assert.equal(m.gameNumber,8);
  assert.equal(m.result,'Unknown');
  assert.equal(m.failureKind,'input_blocked');
  assert.deepEqual(m.files.sort(),['game-0001-gestures.jsonl','game-0001-decisions.jsonl','game-0001.log'].sort());
  assert.equal(await readFile(join(out,'game-0001-gestures.jsonl'),'utf8'),'blocked');
  assert.equal(batchProgress(state).pendingGames,1);
  assert.match(batchProgress(state).message,/待核实/);
});

test('a late confirmed result is retained once but its interrupted decisions are diagnostic only',async t=>{
  const {dir,tag,state,exchange,batches}=await fixture(t);
  state.results=[{ordinal:1,result:'Loss',interrupted:true,failureKind:'input_blocked'}];
  state.pendingSettlement={ordinal:1};
  await writeFile(join(dir,'status.json'),JSON.stringify(state));
  await exportBatch(dir,state,exchange);
  assert.deepEqual((await readdir(join(batches,tag))).sort(),['game-0001-Power.log','status.json']);
  const out=join(exchange,'diagnostics',tag,'game-0001');
  assert.equal(await readFile(join(out,'game-0001-decisions.jsonl'),'utf8'),'game-0001');
  assert.equal(batchProgress(state).interruptedGames,1);
  assert.equal(batchProgress(state).pendingGames,undefined);
});

test('pending supervisor exits preserve per-game files without an outcome row',async t=>{
  const {dir,tag,state,exchange}=await fixture(t);
  state.results=[];
  state.trackedGame={number:8};
  state.currentGame=1;
  await exportBatch(dir,state,exchange);
  const m=JSON.parse(await readFile(join(exchange,'diagnostics',tag,'game-0001','manifest.json')));
  assert.equal(m.gameNumber,8);
  assert.equal(m.result,'Unknown');
  assert.equal(batchProgress(state).pendingGames,1);
  assert.equal(batchProgress({...state,phase:'playing'}).pendingGames,undefined);
});
