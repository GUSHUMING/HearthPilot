import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {trialDecks,trialForBatch,trialScore,randomTrialModels,networkPath} from '../vm/batch-driver.mjs';
import {rehearse} from '../vm/check-trial-decks.mjs';
import {chooseGameDeck} from '../src/game-decks.mjs';

const priestId='1000000001',selection=priestId,driver='auto';
const a=Buffer.alloc(20,0xf0).toString('base64'),b=Buffer.alloc(20,0x0f).toString('base64');
const priest={profile:'priest-shadow',id:priestId,binding:{title:a,mode:a,tile:a}};
const warrior={profile:'warrior-control',id:'1000000002',binding:{title:b,mode:a,tile:b}};

test('fixed E389 stays locked to the native priest ID after a recovery',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'priest-trial-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const requestedAt=Date.now(),deadline=requestedAt+3600000;
  const plan={requestedAt,deadline,id:randomUUID(),version:'E389',balanced:false,stability:2,priestId};
  await writeFile(join(dir,'network-trial.json'),JSON.stringify(plan));
  const batch={driver,selection,deadline};
  assert.deepEqual(await trialForBatch(dir,batch),plan);
  const checkpoint={randomTrial:plan};
  assert.deepEqual(await trialForBatch(dir,{...batch,checkpoint},requestedAt+300000),plan);
  for(const other of [warrior.id,'random']){
    await assert.rejects(trialForBatch(dir,{...batch,selection:other}));
    await assert.rejects(trialForBatch(dir,{...batch,selection:other,checkpoint}));
  }
  const pool=trialDecks([warrior,{...priest,id:'3'},priest],priestId);
  assert.deepEqual(pool,[priest]);
  assert.equal(chooseGameDeck(pool,selection,assert.fail),priest);
  assert.throws(()=>trialDecks([{...warrior,id:priestId}],priestId));
  assert.throws(()=>trialDecks([{...priest,binding:null}],priestId));
});

test('priest-only rehearsal never selects the warrior and needs no warrior binding',async()=>{
  let title=b;
  const taps=[];
  const ids=await rehearse([priest],{priestId,delay:async()=>{},valid:async()=>true,
    read:async()=>({mode:a,title,ready:true,tiles:[b,a]}),
    tap:async(x,y)=>{taps.push([x,y]);title=a}});
  assert.deepEqual(taps,[[339,129]]);
  assert.deepEqual(ids,[priestId]);
});

test('fixed score shows only the verified priest results',async()=>{
  const decisionModel=randomTrialModels[priest.profile];
  const decisionModelSha256=createHash('sha256').update(await readFile(networkPath(decisionModel))).digest('hex');
  const row={deck:priest.profile,deckId:priestId,matchedDeckId:priestId,decisionModel,decisionModelSha256,result:'Win'};
  const html=trialScore({randomTrial:{priestId},updatedAt:Date.now(),results:[
    row,{...row,result:'Loss',matchedDeckId:warrior.id}]});
  assert.match(html,/固定暗牧/);assert.match(html,/100\.0%/);assert.match(html,/排除 1 局/);
  assert.doesNotMatch(html,/随机|防战/);
});
