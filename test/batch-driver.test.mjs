import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {batchNetwork,claimNetworkRequest,stageNetworkRequest,decisionDriver,networkModels,automaticModels,candidateProbe} from '../vm/batch-driver.mjs';
import {batchDeadline} from '../src/batch-limit.mjs';

test('an existing guest only claims its requested deck and cutoff, once',async t=>{
  const exchange=await mkdtemp(join(tmpdir(),'lushi-network-'));
  t.after(()=>rm(exchange,{recursive:true,force:true}));
  const deck='12345',now=Date.now(),deadline=batchDeadline(4,now+2000);
  await stageNetworkRequest(exchange,deck,{hours:4},now);
  const batch={deck,count:null,deadline};
  assert.equal(await claimNetworkRequest(exchange,{...batch,deck:'42'},now+7000),false);
  assert.equal(await claimNetworkRequest(exchange,{...batch,deadline:batchDeadline(2,now)},now+7000),false);
  assert.equal(await claimNetworkRequest(exchange,batch,now+181000),false);
  assert.equal(await claimNetworkRequest(exchange,batch,now+7000),true);
  assert.equal(await claimNetworkRequest(exchange,batch,now+7000),false);
  await stageNetworkRequest(exchange,deck,{count:3},now);
  assert.equal(await claimNetworkRequest(exchange,{deck,count:1,deadline:null},now+7000),false);
  assert.equal(await claimNetworkRequest(exchange,{deck,count:3,deadline:null},now+7000),true);
});

test('the language model is the default and only named drivers are accepted',()=>{
  assert.equal(decisionDriver(undefined),'language');
  assert.equal(decisionDriver('selfplay'),'selfplay');
  assert.equal(decisionDriver('language'),'language');
  assert.equal(decisionDriver('auto'),'auto');
  assert.equal(decisionDriver('model.json'),null);
});

test('automatic selection uses the current played deck and falls back for missing weights',async t=>{
  assert.deepEqual(automaticModels,networkModels);
  assert.deepEqual(Object.keys(networkModels).sort(),['priest-shadow','warlock-discard','warrior-pirate','warrior-pirate-rage']);
  assert.equal(batchNetwork('warlock-discard','auto',automaticModels),'warlock-discard-0.1.0+E420');
  assert.equal(batchNetwork('warlock-discard','language',automaticModels),null);
  assert.equal(await candidateProbe()('warlock-discard'),true);
  assert.equal(batchNetwork('priest-shadow','auto',networkModels),'priest-shadow-0.2.0+E421');
  assert.equal(batchNetwork('warrior-control','auto',networkModels),null);
  assert.equal(batchNetwork('warrior-control','auto',{}),null);
  assert.equal(batchNetwork('warrior-control','language',networkModels),null);
  const exchange=await mkdtemp(join(tmpdir(),'lushi-network-'));
  t.after(()=>rm(exchange,{recursive:true,force:true}));
  const now=Date.now();
  await stageNetworkRequest(exchange,'random',{count:2},now,'auto');
  const batch={deck:'random',count:2,deadline:null};
  assert.equal(await claimNetworkRequest(exchange,batch,now),'auto');
  assert.equal(await claimNetworkRequest(exchange,batch,now),false);
});
